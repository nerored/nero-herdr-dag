import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BoundedCache, BoundedKeySet, SingleEntryCache } from '../src/bounded-cache.mjs';
import { createFrameBuffers } from '../src/frame-primitives.mjs';
import {
  computeLayout, graphLayoutKey, graphLayoutMatches, MAX_LAYOUT_ROWS, resetWireRaster, wireRasterStats,
} from '../src/graph.mjs';
import {
  buildAgentScene, fullStationRoster, graphScene, stationTaskRows, stationTaskRowsStats,
} from '../src/graph-scene.mjs';
import { normalizeSnapshot } from '../src/model.mjs';
import { buildOrphanRun, withOrphanRun } from '../src/orphan-run.mjs';
import {
  renderApp, selectionResolution, SUBJECT_RESOLUTION_LIMIT, subjectResolutionStats,
} from '../src/render.mjs';
import { agentDashboardLayout, agentTaskListLayout, dashboardLayout } from '../src/render-view.mjs';
import { TASK_DATA_LIMITS, TaskData, legacyProbeStats, resolveTaskStateDirs } from '../src/task-data.mjs';
import { SNAPSHOT_LIMITS } from '../src/viewer-snapshot.mjs';
import { charWidth, clean, segments, textCacheStats, width } from '../src/text.mjs';
import { HEX_CACHE_LIMIT, parseHex, themeCacheStats } from '../src/theme.mjs';
import { createViewer } from '../src/viewer.mjs';
import { baseUi, themeFor } from './helpers.mjs';

// Every cache on the frame/session path has a documented cap and one eviction
// test here. The 2x-limit stress proves the cap is the configured limit, not a
// luck-of-the-input number, and the product tests prove the wiring uses it.
test('BoundedCache evicts the least recently used entry at its cap', () => {
  const cache = new BoundedCache(3, { name: 'unit' });
  cache.set('a', 1);
  cache.set('b', 2);
  cache.set('c', 3);
  assert.equal(cache.get('a'), 1, 'a hit returns the stored value');

  cache.set('d', 4);
  assert.equal(cache.size, 3, 'the cap is exact');
  assert.equal(cache.has('b'), false, 'the least recently used key is evicted');
  assert.deepEqual([...cache.keys()], ['c', 'a', 'd'], 'insertion order reflects recency');
  assert.equal(cache.stats().evictions, 1);
  assert.equal(cache.stats().limit, 3);
});

test('a cache configured at twice its product limit never exceeds that configured cap', () => {
  for (const base of [SUBJECT_RESOLUTION_LIMIT, TASK_DATA_LIMITS.rateTaskIds, HEX_CACHE_LIMIT]) {
    const limit = base * 2;
    const cache = new BoundedCache(limit, { name: `stress-${limit}` });
    for (let index = 0; index < limit * 2; index++) cache.set(`key-${index}`, index);
    assert.equal(cache.size, limit, `${limit}: a 2x limit still caps the cache`);
    assert.equal(cache.stats().evictions, limit, `${limit}: every insert past the cap evicts one entry`);
    assert.equal(cache.has('key-0'), false, `${limit}: the oldest key is gone`);
    assert.equal(cache.get(`key-${limit}`), limit, `${limit}: retained keys keep their values`);
  }
});

test('BoundedKeySet evicts the oldest key at its cap', () => {
  const set = new BoundedKeySet(2, { name: 'unit-set' });
  set.add('a');
  set.add('b');
  set.add('c');
  assert.equal(set.size, 2);
  assert.equal(set.has('a'), false, 'the oldest key is evicted');
  assert.equal(set.has('b'), true);
  assert.equal(set.has('c'), true);
  assert.equal(set.stats().evictions, 1);
});

test('subject resolution keeps at most its cap per snapshot and recomputes an evicted key', () => {
  const snapshot = {
    version: 3,
    mode: 'demo',
    provenance: { origin: 'demo-engine' },
    runs: [{ id: 'run_mem', status: 'running', nodes: [{ id: 'node_mem', state: 'running' }], edges: [] }],
    tasks: [],
    sources: [],
  };
  const run = snapshot.runs[0];
  const args = { snapshot, run, node: run.nodes[0], subject: 'node' };
  assert.equal(SUBJECT_RESOLUTION_LIMIT, 8, 'the subject resolution cap is the documented 8');
  const before = subjectResolutionStats();
  assert.equal(before.limit, 8);
  for (let index = 0; index < SUBJECT_RESOLUTION_LIMIT + 2; index++) {
    selectionResolution(snapshot, args, `subject-${index}`);
  }
  const filled = subjectResolutionStats();
  assert.ok(filled.maxEntries <= SUBJECT_RESOLUTION_LIMIT,
    `subject cache observed ${filled.maxEntries} entries, limit ${SUBJECT_RESOLUTION_LIMIT}`);
  assert.equal(filled.maxEntries, SUBJECT_RESOLUTION_LIMIT, 'the filled cache reaches exactly its limit');
  assert.equal(filled.misses - before.misses, SUBJECT_RESOLUTION_LIMIT + 2,
    'each distinct subject is resolved once');
  assert.equal(filled.evictions - before.evictions, 2, 'two inserts past the cap evicted two entries');

  // The first subject was evicted; selecting it again must resolve, not serve
  // a stale entry from a cleared table.
  const again = selectionResolution(snapshot, args, 'subject-0');
  assert.ok(again && typeof again === 'object');
  const after = subjectResolutionStats();
  assert.equal(after.misses - filled.misses, 1, 'the evicted subject recomputes');
  assert.equal(after.hits - filled.hits, 0, 'no hit is claimed for an evicted key');
  assert.ok(after.maxEntries <= SUBJECT_RESOLUTION_LIMIT);
});

test('task-store caps match the snapshot limits they backstop', () => {
  assert.equal(TASK_DATA_LIMITS.cacheEntries, SNAPSHOT_LIMITS.tasks,
    'a restored cache must not evict a task the accepted snapshot can contain');
  assert.equal(TASK_DATA_LIMITS.liveEntries, SNAPSHOT_LIMITS.tasks,
    'a live overlay must not evict a task the accepted snapshot can contain');
  assert.equal(TASK_DATA_LIMITS.rateTaskIds, SNAPSHOT_LIMITS.tasks,
    'rate state covers every task id a snapshot can carry');
  assert.equal(TASK_DATA_LIMITS.rateSamples, SNAPSHOT_LIMITS.rateSamples,
    'one rate-series length is shared by the snapshot bound and the store');
});

test('task-store rate maps and restored cache stop at their documented caps', () => {
  const data = new TaskData({
    sessionId: 'session-memory',
    stateDirs: [{ root: '/tmp/dag-memory-bounds', origin: 'in-project', label: 'test store' }],
    notify: () => {},
  });
  const cap = TASK_DATA_LIMITS.rateTaskIds;
  for (let index = 0; index <= cap; index++) {
    const id = `st_rate_${index}`;
    data.rateHistory.set(id, []);
    data.rateSeen.set(id, { at: undefined, rate: 1, wall: index });
    data.rateSources.set(id, 'live');
  }
  for (const map of [data.rateHistory, data.rateSeen, data.rateSources]) {
    assert.equal(map.size, cap, 'a rate map never exceeds its cap');
    assert.equal(map.has('st_rate_0'), false, 'the oldest rate id is evicted');
    assert.equal(map.has(`st_rate_${cap}`), true, 'the newest rate id is retained');
    assert.equal(map.limit, cap, 'the documented limit is the configured limit');
  }

  const restored = Array.from({ length: TASK_DATA_LIMITS.cacheEntries + 5 }, (_, index) => ({
    id: `st_cache_${index}`,
    description: `restored ${index}`,
    status: 'completed',
  }));
  data.restore(restored);
  assert.equal(data.cache.size, TASK_DATA_LIMITS.cacheEntries);
  assert.equal(data.cache.has('st_cache_0'), false, 'the oldest restored task is evicted');
  assert.equal(data.cache.has(`st_cache_${TASK_DATA_LIMITS.cacheEntries + 4}`), true);

  for (let index = 0; index <= TASK_DATA_LIMITS.liveEntries; index++) {
    data.live.set(`st_live_${index}`, { task: { id: `st_live_${index}` }, source: 'live' });
  }
  assert.equal(data.live.size, TASK_DATA_LIMITS.liveEntries, 'the live overlay cache never exceeds its cap');
  assert.equal(data.live.has('st_live_0'), false, 'the oldest live overlay is evicted');
  assert.equal(data.live.has(`st_live_${TASK_DATA_LIMITS.liveEntries}`), true);

  const stats = data.memoryStats();
  for (const name of ['cache', 'live', 'rateHistory', 'rateSeen', 'rateSources', 'warnings']) {
    assert.ok(stats[name].size <= stats[name].limit, `${name} reports size <= limit`);
  }
});

test('the legacy root probe cache stops at its documented cap', () => {
  const env = { OMO_CODING_AGENT_DIR: '/tmp/dag-memory-bounds-agent' };
  const before = legacyProbeStats();
  for (let index = 0; index < TASK_DATA_LIMITS.legacyProbes + 10; index++) {
    resolveTaskStateDirs({ cwd: '/tmp/dag-memory-bounds-cwd', sessionId: `session-${index}`, env });
  }
  const stats = legacyProbeStats();
  assert.equal(stats.limit, TASK_DATA_LIMITS.legacyProbes);
  assert.equal(stats.size, TASK_DATA_LIMITS.legacyProbes, 'the probe cache is full but never over its cap');
  assert.ok(stats.evictions >= before.evictions + 10, 'each probe past the cap evicted one entry');
});

test('warning coalescing keeps its cap and can re-notify an evicted key', () => {
  const messages = [];
  const data = new TaskData({
    sessionId: 'session-memory',
    stateDirs: [{ root: '/tmp/dag-memory-bounds', origin: 'in-project', label: 'test store' }],
    notify: message => messages.push(message),
  });
  const cap = TASK_DATA_LIMITS.warnings;
  for (let index = 0; index < cap + 10; index++) data.warnOnce(`warning-${index}`, `message-${index}`);
  assert.equal(data.warnings.size, cap, 'the dedupe set never exceeds its cap');
  assert.equal(messages.length, cap + 10, 'every first-seen key notifies once');

  // The first key was evicted, so the same failure notifies once more instead
  // of being silently suppressed for the rest of the session.
  data.warnOnce('warning-0', 'message-0 again');
  assert.equal(messages.length, cap + 11);
  assert.equal(data.warnings.size, cap);
  assert.equal(data.warnings.has('warning-0'), true);
  assert.equal(data.warnings.has(`warning-${cap + 9}`), true);
});

test('text caches drop entries at their documented caps', () => {
  const textLimit = textCacheStats().limits.clean;
  for (let index = 0; index < textLimit + 100; index++) {
    width(`memory-bounds-${index}`);
  }
  // charWidth has its own smaller cap; unique graphemes exercise it directly.
  for (let index = 0; index < textCacheStats().limits.charWidth + 100; index++) {
    charWidth(String.fromCodePoint(0x4e00 + index));
  }
  const stats = textCacheStats();
  for (const [kind, size] of Object.entries(stats.sizes)) {
    assert.ok(size <= stats.limits[kind], `${kind} cache ${size} exceeds ${stats.limits[kind]}`);
  }
  assert.equal(stats.sizes.clean, textLimit, 'the clean cache reached its cap and stopped growing');
  assert.equal(stats.sizes.charWidth, stats.limits.charWidth, 'the char-width cache reached its cap');
  assert.ok(clean('memory-bounds-0').startsWith('memory-bounds-'));
  assert.ok(segments('memory-bounds-0').length > 0);
});

test('the hex color cache drops entries at its documented cap', () => {
  for (let index = 0; index < HEX_CACHE_LIMIT + 100; index++) {
    parseHex(`#${index.toString(16).padStart(6, '0')}`);
  }
  const stats = themeCacheStats();
  assert.equal(stats.size, HEX_CACHE_LIMIT, 'the hex cache reached its cap and stopped growing');
  assert.equal(stats.limit, HEX_CACHE_LIMIT);
});

test('the wire raster reports its one-entry cap and never retains more', () => {
  const stats = wireRasterStats();
  assert.equal(stats.capacity, 1, 'task 33 single-entry semantics are explicit');
  assert.ok(stats.retained <= stats.capacity, 'the retained raster count never exceeds one');
});

test('SingleEntryCache replaces its single entry and counts the eviction', () => {
  const cache = new SingleEntryCache('layout');
  let builds = 0;
  const build = () => ++builds;
  assert.equal(cache.get('a', build), 1);
  assert.equal(cache.get('a', build), 1, 'the same key reuses the built value');
  assert.equal(builds, 1, 'a hit does not rebuild');
  assert.equal(cache.get('b', build), 2);
  assert.equal(cache.size, 1, 'replacement keeps exactly one entry');
  assert.equal(cache.has('a'), false, 'the previous key was evicted');
  assert.equal(cache.has('b'), true);
  assert.equal(cache.stats().evictions, 1);
  cache.clear();
  assert.equal(cache.size, 0);
});

test('SingleEntryCache retains the previous entry when replacement build throws', () => {
  const cache = new SingleEntryCache('transactional');
  const first = cache.get('a', () => ({ value: 1 }));
  const before = cache.stats();
  assert.throws(() => cache.get('b', () => { throw new Error('build failed'); }), /build failed/);
  assert.equal(cache.has('a'), true);
  assert.equal(cache.has('b'), false);
  assert.equal(cache.get('a', () => { throw new Error('must not rebuild'); }), first);
  assert.deepEqual(cache.stats(), { ...before, hits: before.hits + 1 });

  const empty = new SingleEntryCache('empty-transactional');
  const emptyBefore = empty.stats();
  assert.throws(() => empty.get('a', () => { throw new Error('empty failure'); }), /empty failure/);
  assert.equal(empty.size, 0);
  assert.equal(empty.has('a'), false);
  assert.deepEqual(empty.stats(), emptyBefore);
});

test('the viewer keeps one graph layout and replaces it when the run changes', async () => {
  const viewer = await createViewer(
    { noColor: true, noMotion: true, fps: 10 },
    {
      loadConfig: async () => ({ language: 'en' }),
      loadOmoTheme: async () => 'system',
      loadOmoAppearance: async () => ({}),
      columns: 120,
      rows: 40,
      write: () => {},
      // close() calls exitFn; the default is process.exit, which would kill the
      // test runner. The viewer contract only needs the cleanup to run.
      exit: () => {},
    },
  );
  const at = '2026-11-10T00:00:00.000Z';
  const snapshotFor = (runId, nodes) => normalizeSnapshot({
    version: 3,
    mode: 'demo',
    connected: true,
    sessionId: 'session-memory',
    generatedAt: at,
    provenance: { origin: 'demo-engine', capturedAt: at },
    runs: [{
      id: runId,
      name: runId,
      status: 'running',
      createdAt: at,
      updatedAt: at,
      nodes: nodes.map((id, index) => ({ id, label: id, state: index ? 'completed' : 'running', startedAt: at })),
      edges: nodes.slice(1).map((id, index) => ({ from: nodes[index], to: id })),
    }],
    tasks: [],
  });

  viewer.acceptSnapshot(snapshotFor('run_a', ['a1', 'a2']), { silent: true });
  viewer.draw();
  const first = viewer.graphLayoutCacheStats;
  assert.equal(first.limit, 1, 'the layout cache is documented as one entry');
  assert.equal(first.size, 1);

  viewer.acceptSnapshot(snapshotFor('run_b', ['b1', 'b2', 'b3']), { silent: true });
  viewer.draw();
  const second = viewer.graphLayoutCacheStats;
  assert.equal(second.size, 1, 'a different run replaces the retained layout');
  assert.equal(second.evictions, first.evictions + 1, 'the previous run layout was evicted');
  assert.ok(second.builds > first.builds, 'the new run was laid out');
  await viewer.close();
});

const CACHE_TEST_NOW = 1_000_000;

function largeVirtualAgentFixture() {
  const tasks = Array.from({ length: 4096 }, (_, index) => ({
    id: `a${index}`, description: `A${String(index).padStart(4, '0')}`,
    status: 'running', agent: 'A', startedAt: '2026-01-01T00:00:00Z',
  }));
  tasks.push(
    { id: 'b4096', description: 'Zeta', status: 'pending', agent: 'B' },
    { id: 'b4097', description: 'Beta', status: 'running', agent: 'B', startedAt: '2026-01-01T00:00:02Z' },
    { id: 'b4098', description: 'Alpha', status: 'running', agent: 'B', startedAt: '2026-01-01T00:00:01Z' },
    { id: 'b4099', description: 'Delta', status: 'completed', agent: 'B', completedAt: '2026-01-05T00:00:00Z' },
  );
  return { tasks, run: buildOrphanRun({ runs: [], tasks }) };
}

test('full virtual station membership and task rows memoize once per run and station', () => {
  const { run } = largeVirtualAgentFixture();
  assert.equal(run.nodes.length, 4096);
  assert.equal(run.virtual.omittedNodes, 4);
  assert.equal(run.virtual.memberTaskIds.length, 4100);
  const roster = fullStationRoster(run);
  assert.equal(fullStationRoster(run), roster, 'the full roster is a per-run WeakMap entry');
  const stationA = roster.stations.find(station => station.agent === 'A');
  const stationB = roster.stations.find(station => station.agent === 'B');
  assert.equal(stationA.members.length, 4096);
  assert.equal(stationB.members.length, 4, 'the post-4096 station keeps full membership');
  assert.equal(stationB.firstIndex, 4096);
  assert.deepEqual(stationB.members.map(member => member.taskId), ['b4098', 'b4097', 'b4099', 'b4096']);
  assert.equal(stationB.members.every(member => member.nodeId === null && member.node === undefined), true);

  const before = stationTaskRowsStats();
  const rowsB = stationTaskRows(run, stationB.key, { selectedTaskId: 'b4098' });
  const builtB = stationTaskRowsStats();
  assert.deepEqual(rowsB.map(row => row.taskId), ['b4098', 'b4097', 'b4099', 'b4096']);
  assert.deepEqual(rowsB.filter(row => row.selected).map(row => row.taskId), ['b4098']);
  assert.deepEqual(rowsB.filter(row => row.primary).map(row => row.taskId), ['b4097']);
  assert.equal(builtB.builds - before.builds, 1, 'one full-membership projection for the station');
  assert.equal(builtB.projectedRows - before.projectedRows, 4);

  const nativeStringify = JSON.stringify;
  let stringifyCalls = 0;
  try {
    JSON.stringify = (...args) => { stringifyCalls += 1; return nativeStringify(...args); };
    for (let frame = 0; frame < 100; frame += 1) {
      const rows = stationTaskRows(run, stationB.key, {
        selectedTaskId: frame % 2 ? 'b4097' : 'b4098',
        graphFilter: frame % 3 === 0 ? 'running' : 'all',
      });
      assert.equal(rows, rowsB, 'option changes reuse the full membership array');
    }
  } finally {
    JSON.stringify = nativeStringify;
  }
  assert.equal(stringifyCalls, 0, 'per-frame row projection never stringifies row arrays');
  const finalRows = stationTaskRows(run, stationB.key, { selectedTaskId: 'b4098', graphFilter: 'all' });
  assert.equal(finalRows, rowsB);
  assert.equal(finalRows.every(row => row.matched), true, 'returning to all restores every matched flag');
  assert.deepEqual(finalRows.filter(row => row.selected).map(row => row.taskId), ['b4098']);
  const repeated = stationTaskRowsStats();
  assert.equal(repeated.builds - before.builds, 1, 'repeated frames never rebuild the projection');
  assert.equal(repeated.projectedRows - before.projectedRows, 4);
  assert.equal(repeated.hits - before.hits, 101);

  const rowsA = stationTaskRows(run, stationA.key, { selectedNodeId: 'a4095' });
  const builtA = stationTaskRowsStats();
  assert.equal(rowsA.length, 4096);
  assert.equal(builtA.builds - repeated.builds, 1);
  assert.equal(builtA.projectedRows - repeated.projectedRows, 4096);
  assert.equal(rowsA.find(row => row.selected)?.nodeId, 'a4095');
  const rowsA0 = stationTaskRows(run, stationA.key, { selectedNodeId: 'a0' });
  assert.equal(rowsA0, rowsA, 'one run/station keeps one row array');
  assert.equal(rowsA.find(row => row.nodeId === 'a4095').selected, false, 'previous selection clears');
  assert.equal(rowsA.find(row => row.nodeId === 'a0').selected, true);
  assert.equal(stationTaskRowsStats().builds - builtA.builds, 0, 'selection changes do not rebuild');

  const layout = agentTaskListLayout({ x: 0, y: 0, w: 64, h: 22 }, rowsA, { compact: false });
  assert.ok(layout.viewportRows > 0 && layout.viewportRows < rowsA.length);
  assert.equal(layout.visible.length, layout.viewportRows, 'only the visible window is sliced for paint');
  assert.equal(layout.visible[0], rowsA[0]);
});

test('geometry keys include layer scene, width and folds but no selection, filter or rows', () => {
  const run = { id: 'geometry-keys', nodes: [
    { id: 'n1', label: 'n1', state: 'running', agent: 'alpha', taskId: 't1' },
    { id: 'n2', label: 'n2', state: 'pending', agent: 'alpha', taskId: 't2' },
    { id: 'n3', label: 'n3', state: 'pending', agent: 'beta', taskId: 't3' },
  ], edges: [{ from: 'n1', to: 'n2' }, { from: 'n1', to: 'n3' }] };
  const agentBase = graphLayoutKey(run, 76, { perspective: 'agent' });
  const taskBase = graphLayoutKey(run, 76);
  assert.equal(graphLayoutKey(run, 76, {
    perspective: 'agent', selectedNodeId: 'n1', selectedTaskId: 't1', graphFilter: 'failed',
  }), agentBase, 'agent key excludes selection and filter');
  assert.equal(graphLayoutKey(run, 76, {
    selectedNodeId: 'n1', selectedTaskId: 't1', graphFilter: 'failed',
  }), taskBase, 'task key excludes selection and filter');
  assert.equal(graphLayoutKey(run, 76, { perspective: 'agent' }), agentBase);
  assert.notEqual(agentBase, graphLayoutKey(run, 77, { perspective: 'agent' }), 'layer rect width is keyed');
  assert.notEqual(agentBase, graphLayoutKey(run, 76, { perspective: 'task' }), 'layer perspective is keyed at the same width/run');
  assert.notEqual(taskBase, graphLayoutKey(run, 76, { folded: new Set(['n2']) }), 'node folds are keyed');
  assert.notEqual(agentBase, graphLayoutKey(run, 76, { perspective: 'agent', folded: new Set(['n2']) }), 'agent folded input is keyed');
  const stationKey = graphScene(run, 'agent').stations[0].key;
  assert.notEqual(agentBase, graphLayoutKey(run, 76, { perspective: 'agent', foldedStations: new Set([stationKey]) }), 'station folds are keyed');
  const regrouped = { ...run, nodes: [{ ...run.nodes[0], agent: 'gamma' }, run.nodes[1], run.nodes[2]] };
  assert.notEqual(agentBase, graphLayoutKey(regrouped, 76, { perspective: 'agent' }), 'agent scene grouping is keyed');
  const rewired = { ...run, edges: [{ from: 'n1', to: 'n2' }] };
  assert.notEqual(agentBase, graphLayoutKey(rewired, 76, { perspective: 'agent' }), 'agent scene handoffs are keyed');

  const agentRect = agentDashboardLayout(160, 50, { sidebar: true, expanded: false });
  const dagRect = dashboardLayout(160, 50, { sidebar: true, expanded: false });
  const agentWidth = Math.max(8, agentRect.agents.w - 4);
  const dagWidth = Math.max(8, dagRect.graph.w - 4);
  assert.equal(agentWidth, dagWidth, 'fixture puts both layer panes at the same content width');
  assert.equal(agentWidth, 76);
  const agentLayout = computeLayout(run, agentWidth, { perspective: 'agent' });
  const dagLayout = computeLayout(run, dagWidth, { perspective: 'task' });
  assert.equal(agentLayout.key, agentBase);
  assert.equal(dagLayout.key, taskBase);
  assert.notEqual(agentLayout.key, dagLayout.key);
  assert.equal(graphLayoutMatches(agentLayout, run, dagWidth, new Set(), { perspective: 'task' }), false);
  assert.equal(graphLayoutMatches(dagLayout, run, agentWidth, new Set(), { perspective: 'agent' }), false);
  assert.equal(graphLayoutMatches(agentLayout, run, agentWidth, new Set(), { perspective: 'agent' }), true);
  const foldedStationLayout = computeLayout(run, agentWidth, { perspective: 'agent', foldedStations: new Set([stationKey]) });
  assert.equal(graphLayoutMatches(foldedStationLayout, run, agentWidth, new Set(), { perspective: 'agent' }), false, 'a fold change rejects the cached layout');
  assert.equal(graphLayoutMatches(agentLayout, regrouped, agentWidth, new Set(), { perspective: 'agent' }), false, 'a scene change rejects the cached layout');
  assert.equal(graphLayoutMatches(agentLayout, run, agentWidth + 1, new Set(), { perspective: 'agent' }), false, 'a width change rejects the cached layout');
});

test('the viewer layout cache stays at cap 1 across layer and run switches', async () => {
  const viewer = await createViewer(
    { noColor: true, noMotion: true, fps: 10 },
    {
      loadConfig: async () => ({ language: 'en' }),
      loadOmoTheme: async () => 'system',
      loadOmoAppearance: async () => ({}),
      columns: 160,
      rows: 50,
      write: () => {},
      exit: () => {},
    },
  );
  const at = '2026-11-10T00:00:00.000Z';
  const snapshotFor = (runId, agents) => normalizeSnapshot({
    version: 3,
    mode: 'demo',
    connected: true,
    sessionId: 'session-layout-switch',
    generatedAt: at,
    provenance: { origin: 'demo-engine', capturedAt: at },
    runs: [{
      id: runId,
      name: runId,
      status: 'running',
      createdAt: at,
      updatedAt: at,
      nodes: agents.map((agent, index) => ({
        id: `${runId}-n${index}`, label: `${agent}-${index}`, state: index ? 'completed' : 'running', agent, startedAt: at,
      })),
      edges: agents.slice(1).map((_, index) => ({ from: `${runId}-n${index}`, to: `${runId}-n${index + 1}` })),
    }],
    tasks: [],
  });
  viewer.acceptSnapshot(snapshotFor('run_a', ['alpha', 'beta']), { silent: true });
  viewer.draw();
  const agentFrame = viewer.lastRender;
  assert.equal(agentFrame.graph.layout.perspective, 'agent');
  const first = viewer.graphLayoutCacheStats;
  assert.equal(first.limit, 1);
  assert.equal(first.size, 1);
  viewer.draw();
  const warm = viewer.graphLayoutCacheStats;
  assert.equal(warm.builds, first.builds, 'same layer/frame reuses the layout');
  assert.ok(warm.hits > first.hits);
  viewer.handleKey('w', { sequence: 'w', name: 'w' });
  viewer.draw();
  const dagFrame = viewer.lastRender;
  assert.equal(dagFrame.graph.layout.perspective, 'task');
  assert.notEqual(dagFrame.graph.layout, agentFrame.graph.layout, 'layer switch builds a fresh layout');
  const dagStats = viewer.graphLayoutCacheStats;
  assert.equal(dagStats.size, 1, 'layer switch keeps exactly one layout');
  assert.equal(dagStats.evictions, first.evictions + 1, 'agent layout was evicted by DAG layer');
  assert.ok(dagStats.builds > warm.builds);
  viewer.handleKey('w', { sequence: 'w', name: 'w' });
  viewer.draw();
  const backFrame = viewer.lastRender;
  assert.equal(backFrame.graph.layout.perspective, 'agent');
  assert.notEqual(backFrame.graph.layout, dagFrame.graph.layout, 'switching back rebuilds, not stale');
  const backStats = viewer.graphLayoutCacheStats;
  assert.equal(backStats.size, 1);
  assert.equal(backStats.evictions, dagStats.evictions + 1);
  viewer.acceptSnapshot(snapshotFor('run_b', ['alpha', 'gamma', 'beta']), { silent: true });
  viewer.draw();
  const runStats = viewer.graphLayoutCacheStats;
  assert.equal(runStats.size, 1);
  assert.equal(runStats.evictions, backStats.evictions + 1);
  assert.notEqual(viewer.lastRender.graph.layout.key, backFrame.graph.layout.key, 'run switch replaces the layout key');
  await viewer.close();
});

test('the wire raster keeps one retained entry across layer, run, and viewport changes', () => {
  const { palette, theme } = themeFor(0);
  resetWireRaster();
  try {
    const snapshotFor = (runId, count) => normalizeSnapshot({
      version: 3,
      mode: 'demo',
      connected: true,
      sessionId: `wire-${runId}`,
      generatedAt: '2026-11-10T00:00:00.000Z',
      provenance: { origin: 'demo-engine', capturedAt: '2026-11-10T00:00:00.000Z' },
      runs: [{
        id: runId,
        name: runId,
        status: 'running',
        createdAt: '2026-11-10T00:00:00.000Z',
        updatedAt: '2026-11-10T00:00:00.000Z',
        nodes: Array.from({ length: count }, (_, index) => ({
          id: `n${index}`, label: `n${index}`, agent: ['alpha', 'beta', 'gamma'][index % 3],
          state: index === 0 ? 'running' : 'pending',
        })),
        edges: Array.from({ length: count - 1 }, (_, index) => ({ from: `n${index}`, to: `n${index + 1}` })),
      }],
      tasks: [],
    });
    const snapA = snapshotFor('run_wire_a', 12);
    const snapB = snapshotFor('run_wire_b', 9);
    const render = (snapshot, ui, width = 120, height = 40) => renderApp(snapshot, ui, {
      width, height, time: 0, now: CACHE_TEST_NOW, palette, theme,
    });
    const agentUi = baseUi({ motion: false, viewLayer: 'agent', focus: 'agents', selectedNodeId: 'n0' });
    render(snapA, agentUi, 160, 50);
    let stats = wireRasterStats();
    assert.equal(stats.capacity, 1);
    assert.equal(stats.retained, 1);
    const agentBuilds = stats.builds;
    render(snapA, agentUi, 160, 50);
    stats = wireRasterStats();
    assert.equal(stats.builds, agentBuilds, 'same layout reuses the single raster');
    assert.equal(stats.retained, 1);
    const dagUi = baseUi({ motion: false, viewLayer: 'dag', focus: 'graph', selectedNodeId: 'n0' });
    render(snapA, dagUi, 120, 40);
    stats = wireRasterStats();
    assert.equal(stats.retained, 1);
    assert.ok(stats.builds > agentBuilds, 'layer switch replaces the raster');
    const dagBuilds = stats.builds;
    render(snapB, dagUi, 120, 40);
    stats = wireRasterStats();
    assert.equal(stats.retained, 1);
    assert.ok(stats.builds > dagBuilds, 'run switch replaces the raster');
    const scrolledUi = baseUi({ motion: false, viewLayer: 'dag', focus: 'graph', selectedNodeId: 'n0', graphScroll: 3 });
    const beforeScroll = stats.builds;
    render(snapB, scrolledUi, 120, 40);
    stats = wireRasterStats();
    assert.equal(stats.retained, 1);
    assert.equal(stats.top, 3, 'the scrolled viewport window is the retained raster');
    assert.ok(stats.builds > beforeScroll, 'viewport window change replaces the raster');
    assert.equal(stats.cells, stats.width * stats.rows, 'the retained raster owns exactly its window cells');
    assert.ok(stats.rows <= 40, 'the retained raster stays bounded to the viewport');
  } finally {
    resetWireRaster();
  }
});

test('hitboxes and frame buffers are replaced per frame and caller buffers reset', () => {
  const { palette, theme } = themeFor(0);
  const snapshot = normalizeSnapshot({
    version: 3,
    mode: 'demo',
    connected: true,
    sessionId: 'frame-buffers',
    generatedAt: '2026-11-10T00:00:00.000Z',
    provenance: { origin: 'demo-engine', capturedAt: '2026-11-10T00:00:00.000Z' },
    runs: [{
      id: 'run_buf',
      name: 'buffers',
      status: 'running',
      createdAt: '2026-11-10T00:00:00.000Z',
      updatedAt: '2026-11-10T00:00:00.000Z',
      nodes: [
        { id: 'n1', label: 'one', agent: 'alpha', state: 'running' },
        { id: 'n2', label: 'two', agent: 'beta', state: 'pending' },
      ],
      edges: [{ from: 'n1', to: 'n2' }],
    }],
    tasks: [],
  });
  const ui = baseUi({ motion: false, viewLayer: 'agent', focus: 'agents', selectedNodeId: 'n1' });
  const options = { width: 120, height: 40, time: 0, now: CACHE_TEST_NOW, palette, theme };
  const first = renderApp(snapshot, ui, options);
  assert.equal(first.hitboxes.stations.size, 2);
  assert.equal(first.hitboxes.stations.has(graphScene(snapshot.runs[0], 'agent').stations[0].key), true);
  const firstStations = first.hitboxes.stations;
  const firstEntries = [...firstStations.entries()].map(([key, rect]) => [key, { ...rect }]);
  const second = renderApp(snapshot, ui, options);
  assert.notEqual(first.hitboxes, second.hitboxes, 'each frame owns new hitboxes');
  assert.notEqual(firstStations, second.hitboxes.stations, 'station map is not shared across frames');
  assert.notEqual(first.canvas, second.canvas, 'default frame canvas is not retained');
  assert.deepEqual([...firstStations.entries()].map(([key, rect]) => [key, { ...rect }]), firstEntries, 'the previous frame hitboxes stay unchanged');
  assert.equal(second.hitboxes.stations.size, 2);
  const buffers = createFrameBuffers();
  const buffered = renderApp(snapshot, ui, { ...options, buffers });
  const firstGraphCanvas = buffers.graph;
  assert.ok(firstGraphCanvas);
  const bufferedAgain = renderApp(snapshot, ui, { ...options, buffers });
  assert.equal(buffers.graph, firstGraphCanvas, 'a caller-owned handle reuses one grid');
  assert.notEqual(buffered.canvas, bufferedAgain.canvas);
  buffers.reset();
  assert.equal(buffers.graph, undefined);
  assert.equal(buffers.body, undefined);
  assert.equal(buffers.inner, undefined);
});

test('orphan projection WeakMap reuses one projection per snapshot identity', () => {
  const raw = id => normalizeSnapshot({
    version: 3,
    mode: 'live',
    connected: true,
    sessionId: `orphan-memo-${id}`,
    runs: [],
    tasks: [{ id: `o1-${id}`, description: 'One', status: 'pending' }],
  });
  const snapshot = raw('a');
  const projected = withOrphanRun(snapshot);
  assert.notEqual(projected, snapshot);
  assert.equal(projected.runs.length, 1);
  assert.equal(withOrphanRun(snapshot), projected, 'same snapshot identity returns the memoized projection');
  assert.equal(withOrphanRun(projected), projected, 'projected snapshot is idempotent');
  const clone = { ...snapshot, tasks: [...snapshot.tasks] };
  assert.notEqual(withOrphanRun(clone), projected, 'a new snapshot identity projects again');
  const changed = raw('b');
  assert.notEqual(withOrphanRun(changed), projected);
});

test('agent and DAG cap accounting counts every hidden station, node, and wire exactly', () => {
  const nodes = Array.from({ length: 500 }, (_, index) => ({ id: `cap-${index}`, label: `cap-${index}`, state: 'pending' }));
  const edges = nodes.slice(1).map((node, index) => ({ from: nodes[index].id, to: node.id }));
  const dagRun = { id: 'cap-dag', nodes, edges };
  const dagLayout = computeLayout(dagRun, 52);
  assert.equal(MAX_LAYOUT_ROWS, 4096);
  assert.equal(dagLayout.height, MAX_LAYOUT_ROWS);
  assert.equal(dagLayout.capped, true);
  assert.equal(dagLayout.boxes.size + dagLayout.hiddenNodes, nodes.length);
  assert.equal(dagLayout.hiddenNodes, nodes.length - dagLayout.boxes.size);
  assert.equal(dagLayout.boxes.size, 342);
  assert.equal(dagLayout.hiddenNodes, 158);
  assert.equal(
    dagLayout.edges.length,
    edges.filter(edge => dagLayout.boxes.has(edge.from) && dagLayout.boxes.has(edge.to)).length,
    'every laid edge connects two laid boxes',
  );
  assert.equal(dagLayout.edges.length, 341, 'hidden wires are never counted as laid wires');
  assert.equal(dagLayout.boxes.has('cap-499'), false, 'hidden nodes have no box');
  assert.equal(graphLayoutMatches(dagLayout, dagRun, 52, new Set()), true);

  const agentNodes = Array.from({ length: 500 }, (_, index) => ({ id: `a-${index}`, agent: `agent-${index}`, state: 'pending' }));
  const agentEdges = [{ from: 'a-0', to: 'a-1' }, { from: 'a-499', to: 'a-0' }];
  const agentRun = { id: 'cap-agent', nodes: agentNodes, edges: agentEdges };
  const agentScene = buildAgentScene(agentRun);
  const agentLayout = computeLayout(agentRun, 34, { perspective: 'agent', scene: agentScene });
  assert.equal(agentLayout.capped, true);
  assert.equal(agentLayout.boxes.size + agentLayout.hiddenStations, agentScene.stations.length);
  assert.equal(agentLayout.hiddenStations, agentScene.stations.length - agentLayout.boxes.size);
  assert.equal(agentLayout.coveredNodes + agentLayout.hiddenNodes, agentNodes.length);
  assert.ok(agentLayout.hiddenStations > 0 && agentLayout.hiddenNodes > 0);
  assert.equal(agentLayout.edges.length, 1, 'only the handoff between laid stations is routed');
  assert.equal(agentLayout.edges[0].from, agentScene.stations[0].key);
  assert.equal(agentLayout.fallbackEdges, agentLayout.edges.filter(edge => edge.fallback).length);
  assert.equal(agentLayout.unroutedEdges, agentLayout.edges.filter(edge => edge.unrouted).length);

  const cappedTasks = Array.from({ length: 4096 }, (_, index) => ({
    id: `v${index}`, description: `V${index}`, status: 'pending', agent: `agent-${index % 400}`,
  }));
  cappedTasks.push(
    { id: 'v4096', description: 'Zeta', status: 'pending', agent: 'post-cap' },
    { id: 'v4097', description: 'Zulu', status: 'pending', agent: 'post-cap' },
    { id: 'v4098', description: 'ZzzAlpha', status: 'pending', agent: 'post-cap' },
    { id: 'v4099', description: 'ZzzDelta', status: 'pending', agent: 'post-cap' },
  );
  const virtualRun = buildOrphanRun({ runs: [], tasks: cappedTasks });
  const roster = fullStationRoster(virtualRun);
  assert.equal(virtualRun.nodes.length, 4096);
  assert.equal(virtualRun.virtual.omittedNodes, 4);
  assert.equal(roster.stations.length, 401);
  const postCap = roster.stations.find(station => station.agent === 'post-cap');
  assert.equal(postCap.members.length, 4);
  assert.equal(postCap.members.every(member => member.nodeId === null), true);
  const virtualLayout = computeLayout(virtualRun, 34, { perspective: 'agent', scene: roster });
  const laidKeys = new Set(virtualLayout.boxes.keys());
  assert.equal(laidKeys.has(postCap.key), false, 'the post-cap station is hidden by the row cap');
  assert.equal(virtualLayout.boxes.size + virtualLayout.hiddenStations, roster.stations.length);
  const expectedCovered = new Set();
  const expectedHidden = new Set();
  for (const station of roster.stations) {
    for (const member of station.members) {
      if (member.nodeId == null) continue;
      (laidKeys.has(station.key) ? expectedCovered : expectedHidden).add(member.nodeId);
    }
  }
  assert.equal(virtualLayout.coveredNodes, expectedCovered.size);
  assert.equal(virtualLayout.hiddenNodes, expectedHidden.size);
  assert.equal(virtualLayout.coveredNodes + virtualLayout.hiddenNodes, virtualRun.nodes.length, 'task-backed post-4096 members never inflate node counts');
  assert.equal(virtualLayout.boxes.size, 341);
  assert.equal(virtualLayout.hiddenStations, 60);
  assert.equal(virtualLayout.hiddenNodes, 590);
  assert.equal(graphLayoutMatches(virtualLayout, virtualRun, 34, new Set(), { perspective: 'agent', scene: roster }), true);
});

test('a 10,000-frame refresh loop keeps retained heap growth within 4MB', { timeout: 30_000 }, () => {
  const gc = () => { if (typeof Bun !== 'undefined' && typeof Bun.gc === 'function') Bun.gc(true); };
  const snapshot = normalizeSnapshot({
    version: 3,
    mode: 'live',
    connected: true,
    sessionId: 'frame-loop-memory',
    generatedAt: '2026-11-10T00:00:00.000Z',
    provenance: { origin: 'controller', capturedAt: '2026-11-10T00:00:00.000Z' },
    runs: [{
      id: 'run_loop',
      name: 'loop',
      status: 'running',
      createdAt: '2026-11-10T00:00:00.000Z',
      updatedAt: '2026-11-10T00:00:00.000Z',
      nodes: [
        { id: 'n1', label: 'one', agent: 'alpha', state: 'running', taskId: 't1' },
        { id: 'n2', label: 'two', agent: 'alpha', state: 'pending', taskId: 't2' },
        { id: 'n3', label: 'three', agent: 'alpha', state: 'completed', taskId: 't3' },
        { id: 'n4', label: 'four', agent: 'alpha', state: 'pending', taskId: 't4' },
      ],
      edges: [{ from: 'n1', to: 'n2' }, { from: 'n2', to: 'n3' }, { from: 'n3', to: 'n4' }],
    }],
    tasks: [
      { id: 't1', description: 'one', status: 'running', agent: 'alpha' },
      { id: 't2', description: 'two', status: 'pending', agent: 'alpha' },
      { id: 't3', description: 'three', status: 'completed', agent: 'alpha' },
      { id: 't4', description: 'four', status: 'pending', agent: 'alpha' },
    ],
  });
  const { palette, theme } = themeFor(0);
  const ui = baseUi({ motion: false, viewLayer: 'agent', focus: 'agents', selectedNodeId: 'n1' });
  const buffers = createFrameBuffers();
  const options = { width: 80, height: 24, time: 0, now: CACHE_TEST_NOW, palette, theme, buffers };
  const freshView = () => ({
    ...snapshot,
    runs: snapshot.runs.map(run => ({
      ...run,
      nodes: run.nodes.map(node => ({ ...node })),
      edges: run.edges.map(edge => ({ ...edge })),
    })),
  });
  for (let index = 0; index < 500; index += 1) renderApp(freshView(), ui, options);
  gc();
  const before = process.memoryUsage().heapUsed;
  const frames = 10_000;
  for (let index = 0; index < frames; index += 1) {
    renderApp(freshView(), ui, options);
    if ((index + 1) % 1_000 === 0) gc();
  }
  gc();
  const after = process.memoryUsage().heapUsed;
  const growthMb = (after - before) / (1024 * 1024);
  assert.ok(growthMb <= 4, `10,000-frame loop heap grew ${growthMb.toFixed(2)}MB > 4MB`);
});
