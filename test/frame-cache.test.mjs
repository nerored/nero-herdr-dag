import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  derivedCacheCounts, memoLinkedRunTaskIds, memoLinkedTaskIds, resetDerivedCacheCounts,
} from '../src/derived-cache.mjs';
import { createFrameBuffers } from '../src/frame-primitives.mjs';
import { computeLayout, graphLayoutKey, graphLayoutMatches } from '../src/graph.mjs';
import { graphScene } from '../src/graph-scene.mjs';
import { normalizeSnapshot, runStats } from '../src/model.mjs';
import { navTasks, progressCounts, renderApp } from '../src/render.mjs';
import { agentDashboardLayout, dashboardLayout } from '../src/render-view.mjs';
import { runSummary } from '../src/run-summary.mjs';
import { hiddenSnapshot } from '../src/view-state.mjs';
import {
  compareFrame, FRAME_HEIGHTS, FRAME_LANGUAGES, FRAME_SURFACES, FRAME_WIDTHS, FIXED_NOW,
  FIXED_TIME, frameFixturePath, frameSnapshot, agentFrameSnapshot, frameUi, serializeFrame,
} from './frame-fixtures.mjs';
import { baseUi, themeFor } from './helpers.mjs';

// A run-overview frame uses both runSummary call sites: the graph badge and the
// details RUN SUMMARY. Counter assertions therefore prove the two sites share
// one computation instead of merely counting one call.
function renderOverview(snapshot, ui = {}, options = {}) {
  const { palette, theme } = themeFor(0);
  return renderApp(snapshot, baseUi({
    language: 'en',
    motion: false,
    focus: 'graph',
    selectedNodeId: undefined,
    selectedTaskId: undefined,
    ...ui,
  }), {
    width: 120,
    height: 40,
    time: FIXED_TIME,
    now: FIXED_NOW,
    palette,
    theme,
    ...options,
  });
}

test('one frame computes navigation and run summary once per snapshot object', () => {
  const snapshot = frameSnapshot();
  resetDerivedCacheCounts();
  const first = renderOverview(snapshot);
  assert.match(first.text, /RUN SUMMARY/);
  const cold = derivedCacheCounts();
  assert.equal(cold.navTasks, 1, 'all navigation readers share one sorted list');
  assert.equal(cold.runSummary, 1, 'the graph badge and RUN SUMMARY share one aggregation');
  assert.equal(cold.runStats, snapshot.runs.length, 'one stats computation per run, not per row');

  // A selection/scroll-only change does not change the derived inputs: the
  // next frame reuses the same snapshot entry.
  const second = renderOverview(snapshot, { detailsScroll: 3 }, { time: 90 });
  assert.match(second.text, /RUN SUMMARY/);
  assert.deepEqual(derivedCacheCounts(), cold, 'a ui-only state change reuses the snapshot entry');
});

test('linked-id memo views isolate mutations and preserve Set iteration semantics', () => {
  const snapshot = frameSnapshot();
  const run = snapshot.runs[0];
  const linkedTaskIds = new Set(['st_api', 'st_tests']);
  const linkedRunTaskIds = new Set(['st_api']);
  const tasks = memoLinkedTaskIds(snapshot, () => {
    linkedTaskIds.add('compute-only');
    return linkedTaskIds;
  });
  const runs = memoLinkedRunTaskIds(run, () => linkedRunTaskIds);

  assert.deepEqual([...tasks], ['st_api', 'st_tests', 'compute-only']);
  assert.equal(tasks.size, 3);
  assert.equal(tasks.has('st_api'), true);
  assert.deepEqual([...tasks.keys()], [...tasks]);
  assert.deepEqual([...tasks.values()], [...tasks]);
  assert.deepEqual([...tasks.entries()], [...tasks].map(value => [value, value]));
  const seen = [];
  tasks.forEach((value, key, view) => seen.push([value, key, view]));
  assert.deepEqual(seen.map(([value, key]) => [value, key]), [...tasks].map(value => [value, value]));
  assert.ok(seen.every(([, , view]) => view === tasks));
  assert.throws(() => tasks.add('caller-mutation'), TypeError);
  assert.throws(() => tasks.delete('st_api'), TypeError);
  assert.throws(() => tasks.clear(), TypeError);
  assert.equal(tasks.has('caller-mutation'), false);
  assert.equal(memoLinkedTaskIds(snapshot, () => new Set()), tasks);
  assert.equal(runs.has('st_api'), true);
  assert.throws(() => runs.add('caller-mutation'), TypeError);
});

// A live run whose summary wall time is exactly the supplied clock offset:
// the run starts at T0, one node is still running, so wallMs = now - T0.
function clockedRun(t0) {
  return {
    id: 'run_clock',
    createdAt: new Date(t0).toISOString(),
    updatedAt: new Date(t0 + 500).toISOString(),
    status: 'running',
    nodes: [{
      id: 'live',
      label: 'live',
      state: 'running',
      startedAt: new Date(t0 + 100).toISOString(),
    }],
    edges: [],
  };
}

test('run summary cache keys on the resolved clock and reuses equal clocks', () => {
  const t0 = Date.parse('2026-11-11T12:00:00.000Z');
  const run = clockedRun(t0);
  resetDerivedCacheCounts();

  const first = runSummary(run, { now: t0 + 1_000 });
  const sameClock = runSummary(run, { now: t0 + 1_000 });
  assert.equal(sameClock, first, 'an equal resolved clock returns the cached object');
  assert.equal(first.wallMs, 1_000);
  assert.deepEqual(derivedCacheCounts().runSummary, 1, 'an equal clock does not recompute');

  const later = runSummary(run, { now: t0 + 2_000 });
  assert.notEqual(later, first, 'a changed wall time is a different summary object');
  assert.equal(later.wallMs, 2_000, 'the changed clock is reflected, not served stale');
  assert.deepEqual(derivedCacheCounts().runSummary, 2, 'a changed clock increments the counter');

  const freshRun = clockedRun(t0);
  const fresh = runSummary(freshRun, { now: t0 + 2_000 });
  assert.notEqual(fresh, later, 'a new run object recomputes even at the same clock');
  assert.deepEqual(fresh, later, 'the recomputed summary is the same honest result');
  assert.deepEqual(derivedCacheCounts().runSummary, 3);
});

test('the run summary ring bounds retained clocks and recomputes an evicted one', () => {
  const t0 = Date.parse('2026-11-11T12:00:00.000Z');
  const run = clockedRun(t0);
  const offsets = [1_000, 2_000, 3_000, 4_000];
  resetDerivedCacheCounts();

  const retained = offsets.map(offset => runSummary(run, { now: t0 + offset }));
  assert.deepEqual(derivedCacheCounts().runSummary, 4, 'the ring keeps all four clocks');

  // A fifth distinct clock can only be retained by evicting the oldest entry.
  const fifth = runSummary(run, { now: t0 + 5_000 });
  assert.equal(fifth.wallMs, 5_000);
  assert.deepEqual(derivedCacheCounts().runSummary, 5);

  // The newest retained clock is still a hit; the oldest was evicted.
  const newest = runSummary(run, { now: t0 + 4_000 });
  assert.equal(newest, retained[3], 'the newest retained clock is reused');
  assert.deepEqual(derivedCacheCounts().runSummary, 5);

  const evicted = runSummary(run, { now: t0 + offsets[0] });
  assert.notEqual(evicted, retained[0], 'the evicted clock recomputes a fresh object');
  assert.equal(evicted.wallMs, offsets[0],
    'the recomputed summary reflects its own clock instead of stale data');
  assert.deepEqual(derivedCacheCounts().runSummary, 6, 'the evicted clock recomputes once');
});

test('memoized run stats and progress counts are read-only for every caller', () => {
  const snapshot = frameSnapshot();
  const run = snapshot.runs[0];
  const task = snapshot.tasks.find(item => item.id === 'st_api');

  const stats = runStats(run);
  assert.equal(runStats(run), stats, 'a run reuses its computed stats object');
  assert.ok(Object.isFrozen(stats), 'a shared stats object must not be mutable');
  assert.ok(Object.isFrozen(stats.counts), 'the counts bucket must not be mutable either');
  assert.throws(() => { stats.total = 99; }, TypeError);
  assert.throws(() => { stats.counts.failed = 99; }, TypeError);

  const counts = progressCounts(snapshot, task, run);
  assert.equal(progressCounts(snapshot, task, run), counts, 'a snapshot reuses its progress counts');
  assert.ok(Object.isFrozen(counts), 'shared progress counts must not be mutable');
  assert.throws(() => { counts.done = 4; }, TypeError);
});

test('a new snapshot object forces recomputation even when the content is equal', () => {
  const snapshot = frameSnapshot();
  resetDerivedCacheCounts();
  renderOverview(snapshot);
  const cold = derivedCacheCounts();
  renderOverview(frameSnapshot());
  const warm = derivedCacheCounts();
  assert.equal(warm.navTasks, cold.navTasks + 1, 'a new snapshot identity is a cache miss');
  assert.equal(warm.runSummary, cold.runSummary + 1);
  assert.equal(warm.runStats, cold.runStats + snapshot.runs.length);
});

test('a state-only snapshot change invalidates the derived data', () => {
  const source = frameSnapshot();
  resetDerivedCacheCounts();
  renderOverview(source);
  const before = derivedCacheCounts();
  // A status change is a new snapshot object; the run that owns the node is a
  // new object too, while the untouched second run keeps its cached stats.
  const changed = {
    ...source,
    runs: source.runs.map((run, index) => (index === 0
      ? {
        ...run,
        nodes: run.nodes.map(node => (node.id === 'api' ? { ...node, state: 'failed' } : node)),
      }
      : run)),
    tasks: source.tasks.map(task => (task.id === 'st_api' ? { ...task, status: 'failed' } : task)),
  };
  assert.notEqual(changed, source);
  renderOverview(changed);
  const after = derivedCacheCounts();
  assert.equal(after.navTasks, before.navTasks + 1, 'the reordered navigation list is rebuilt');
  assert.equal(after.runStats, before.runStats + 1, 'only the changed run is re-aggregated');
  assert.equal(after.runSummary, before.runSummary + 1, 'the selected run is re-summarized');
});

test('a live hidden-subject overlay invalidates the snapshot-derived entry', () => {
  const source = frameSnapshot();
  resetDerivedCacheCounts();
  renderOverview(source);
  const before = derivedCacheCounts();
  const overlaid = hiddenSnapshot(source, { taskIds: new Set(['st_tests']) });
  assert.notEqual(overlaid, source, 'the overlay produces a new snapshot object');
  assert.equal(overlaid.runs[0], source.runs[0], 'run objects are shared, so run-level entries stay valid');
  assert.equal(overlaid.runs[1], source.runs[1], 'run objects are shared, so run-level entries stay valid');
  renderOverview(overlaid);
  const after = derivedCacheCounts();
  assert.equal(after.navTasks, before.navTasks + 1, 'the visible navigation list changed');
  assert.equal(after.runStats, before.runStats, 'unchanged run objects reuse their stats');
  assert.deepEqual(navTasks(overlaid).map(task => task.id), navTasks(source).map(task => task.id).filter(id => id !== 'st_tests'));
});

test('memoized navigation arrays are read-only for every caller', () => {
  const tasks = navTasks(frameSnapshot());
  assert.ok(Object.isFrozen(tasks), 'a shared list must not be mutable');
  assert.throws(() => tasks.push({ id: 'st_injected' }), TypeError);
});

test('cold and warm snapshot caches paint byte-identical golden frames', () => {
  const { palette, theme } = themeFor(0);
  for (const surface of FRAME_SURFACES) {
    for (const width of FRAME_WIDTHS) {
      const height = FRAME_HEIGHTS[width];
      for (const language of FRAME_LANGUAGES) {
        const snapshot = surface === 'agent' ? agentFrameSnapshot() : frameSnapshot();
        const options = {
          width, height, time: FIXED_TIME, now: FIXED_NOW, palette, theme,
        };
        const cold = renderApp(snapshot, frameUi(surface, language), options);
        const warm = renderApp(snapshot, frameUi(surface, language), options);
        const meta = { surface, language, width, height };
        assert.deepEqual(serializeFrame(warm, meta), serializeFrame(cold, meta),
          `${surface} ${width}x${height} ${language}: cached frame differs from its cold frame`);
        const fixture = JSON.parse(readFileSync(frameFixturePath(surface, language, width, height), 'utf8'));
        assert.equal(compareFrame(fixture, cold), null,
          `${surface} ${width}x${height} ${language}: cold frame differs from the golden fixture`);
        assert.equal(compareFrame(fixture, warm), null,
          `${surface} ${width}x${height} ${language}: warm frame differs from the golden fixture`);
      }
    }
  }
});

function cloneSnapshotForRefresh(snapshot) {
  return {
    ...snapshot,
    runs: snapshot.runs.map(run => ({
      ...run,
      nodes: run.nodes.map(node => ({ ...node })),
      edges: run.edges.map(edge => ({ ...edge })),
    })),
  };
}

function geometrySignature(layout) {
  return JSON.stringify({
    width: layout.width,
    height: layout.height,
    key: layout.key,
    boxes: [...layout.boxes].map(([key, box]) => [key, {
      x: box.x, y: box.y, w: box.w, h: box.h, stationKey: box.stationKey,
      station: box.station?.key, node: box.node?.id,
    }]),
    edges: layout.edges.map(edge => ({
      from: edge.from, to: edge.to, points: edge.points,
      fallback: edge.fallback, unrouted: edge.unrouted, count: edge.count,
    })),
  });
}

test('snapshot refresh rebinds fresh node and station objects without mutating cached geometry', () => {
  const { palette, theme } = themeFor(0);
  const snapshotA = agentFrameSnapshot();
  const snapshotB = cloneSnapshotForRefresh(snapshotA);
  const runA = snapshotA.runs[0];
  const runB = snapshotB.runs[0];
  assert.notEqual(runB, runA);
  assert.notEqual(runB.nodes[0], runA.nodes[0]);
  const width = 120;
  const height = 40;

  const agentRect = agentDashboardLayout(width, height, { sidebar: true, expanded: false });
  const agentWidth = Math.max(8, agentRect.agents.w - 4);
  const sceneA = graphScene(runA, 'agent');
  const sceneB = graphScene(runB, 'agent');
  assert.notEqual(sceneA, sceneB, 'a refreshed run builds a fresh scene');
  assert.equal(graphScene(runB, 'agent'), sceneB, 'the refreshed scene is a WeakMap entry');
  const cachedAgent = computeLayout(runA, agentWidth, { perspective: 'agent', scene: sceneA });
  const agentGeometryBefore = geometrySignature(cachedAgent);
  const uiAgent = baseUi({
    motion: false, viewLayer: 'agent', focus: 'agents', selectedNodeId: runA.nodes[0].id, sidebar: true,
  });
  const firstAgent = renderApp(snapshotA, uiAgent, {
    width, height, time: FIXED_TIME, now: FIXED_NOW, palette, theme, graphLayout: cachedAgent,
  });
  const stationKey = cachedAgent.boxes.keys().next().value;
  const oldStation = sceneA.stations.find(station => station.key === stationKey);
  assert.equal(firstAgent.graph.layout.boxes.get(stationKey).station, oldStation);
  assert.equal(geometrySignature(cachedAgent), agentGeometryBefore, 'first bind never mutates cached geometry');
  assert.equal(
    graphLayoutMatches(cachedAgent, runB, agentWidth, new Set(), { perspective: 'agent', foldedStations: new Set(), scene: sceneB }),
    true,
    'the refreshed snapshot reuses the geometry key',
  );
  const secondAgent = renderApp(snapshotB, uiAgent, {
    width, height, time: FIXED_TIME, now: FIXED_NOW, palette, theme, graphLayout: cachedAgent,
  });
  const freshStation = sceneB.stations.find(station => station.key === stationKey);
  assert.notEqual(freshStation, oldStation);
  assert.equal(secondAgent.graph.layout.boxes.get(stationKey).station, freshStation, 'rebound boxes point at fresh station objects');
  assert.equal(firstAgent.graph.layout.boxes.get(stationKey).station, oldStation, 'the previous frame keeps its own station binding');
  assert.equal(cachedAgent.boxes.get(stationKey).station, undefined, 'cached geometry never gains live station objects');
  assert.equal(geometrySignature(cachedAgent), agentGeometryBefore, 'snapshot refresh leaves cached geometry unchanged');

  // The DAG task layout needs an acyclic run; agentFrameSnapshot carries a
  // deliberate agent-layer cycle, so use the acyclic frame snapshot here.
  const dagSnapshotA = frameSnapshot();
  const dagSnapshotB = cloneSnapshotForRefresh(dagSnapshotA);
  const dagRunA = dagSnapshotA.runs[0];
  const dagRunB = dagSnapshotB.runs[0];
  const dagRect = dashboardLayout(width, height, { sidebar: true, expanded: false });
  const dagWidth = Math.max(8, dagRect.graph.w - 4);
  const cachedDag = computeLayout(dagRunA, dagWidth, { perspective: 'task' });
  const dagGeometryBefore = geometrySignature(cachedDag);
  const uiDag = baseUi({
    motion: false, viewLayer: 'dag', focus: 'graph', selectedNodeId: dagRunA.nodes[0].id, sidebar: true,
  });
  const firstDag = renderApp(dagSnapshotA, uiDag, {
    width, height, time: FIXED_TIME, now: FIXED_NOW, palette, theme, graphLayout: cachedDag,
  });
  assert.equal(firstDag.graph.layout, cachedDag, 'same node identities keep the cached layout object');
  assert.equal(geometrySignature(cachedDag), dagGeometryBefore);
  assert.equal(graphLayoutMatches(cachedDag, dagRunB, dagWidth, new Set(), { perspective: 'task' }), true);
  const secondDag = renderApp(dagSnapshotB, uiDag, {
    width, height, time: FIXED_TIME, now: FIXED_NOW, palette, theme, graphLayout: cachedDag,
  });
  const boxId = cachedDag.boxes.keys().next().value;
  const oldNode = dagRunA.nodes.find(node => node.id === boxId);
  const freshNode = dagRunB.nodes.find(node => node.id === boxId);
  assert.notEqual(freshNode, oldNode);
  assert.notEqual(secondDag.graph.layout, cachedDag, 'rebound DAG layout is a new wrapper');
  assert.equal(secondDag.graph.layout.boxes.get(boxId).node, freshNode, 'rebound DAG boxes point at fresh node objects');
  assert.equal(cachedDag.boxes.get(boxId).node, oldNode, 'cached DAG geometry keeps the original node reference');
  assert.equal(geometrySignature(cachedDag), dagGeometryBefore, 'cached DAG geometry is never mutated');
  assert.equal(graphLayoutKey(dagRunA, dagWidth), graphLayoutKey(dagRunB, dagWidth));
});

const stressMedian = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

const sampleWarmMs = (render, { warmup = 3, samples = 7 } = {}) => {
  for (let index = 0; index < warmup; index += 1) render();
  const times = Array.from({ length: samples }, () => {
    const start = performance.now();
    render();
    return performance.now() - start;
  });
  return stressMedian(times);
};

const STRESS_LAYOUT_BUDGET_MS = 200;
const STRESS_WARM_BUDGET_MS = 8;

test('256 runs, 100+ stations, and long CJK fixtures stay inside published frame and layout budgets', { timeout: 30_000 }, () => {
  const { palette, theme } = themeFor(0);
  const now = FIXED_NOW;
  const buffers = createFrameBuffers();
  const renderOptions = (width, height, graphLayout) => ({
    width, height, time: 0, now, palette, theme, graphLayout, buffers,
  });

  // 100+ stations in the Agent layer: layout and warm frame stay inside the
  // published 200ms layout and 8ms warm-frame gates.
  const stationNodes = Array.from({ length: 240 }, (_, index) => ({
    id: `s${index}`, label: `Station task ${index}`, agent: `agent-${Math.floor(index / 2)}`,
    state: index % 3 === 0 ? 'running' : 'completed', percent: index % 3 === 0 ? 40 : 100,
  }));
  const stationEdges = [];
  for (let index = 1; index < 120; index += 1) stationEdges.push({ from: `s${index * 2 - 2}`, to: `s${index * 2}` });
  const stationSnapshot = normalizeSnapshot({
    version: 3,
    mode: 'live',
    connected: true,
    sessionId: 'stress-stations',
    generatedAt: '2026-11-16T12:00:00.000Z',
    provenance: { origin: 'bench', capturedAt: '2026-11-16T12:00:00.000Z' },
    runs: [{
      id: 'run_stations', name: 'stations', status: 'running',
      createdAt: '2026-11-16T12:00:00.000Z', updatedAt: '2026-11-16T12:00:00.000Z',
      nodes: stationNodes, edges: stationEdges,
    }],
    tasks: [],
  });
  const stationRun = stationSnapshot.runs[0];
  const stationRect = agentDashboardLayout(160, 50, { sidebar: true, expanded: false });
  const stationWidth = Math.max(8, stationRect.agents.w - 4);
  const layoutSamples = Array.from({ length: 3 }, () => {
    const start = performance.now();
    const layout = computeLayout(stationRun, stationWidth, { perspective: 'agent' });
    return { layout, ms: performance.now() - start };
  });
  const stationLayout = layoutSamples[0].layout;
  const stationLayoutMs = stressMedian(layoutSamples.map(sample => sample.ms));
  assert.ok(stationLayoutMs <= STRESS_LAYOUT_BUDGET_MS,
    `120-station agent layout ${stationLayoutMs.toFixed(2)}ms > ${STRESS_LAYOUT_BUDGET_MS}ms`);
  assert.equal(stationLayout.boxes.size, 120);
  assert.equal(stationLayout.boxes.size + stationLayout.hiddenStations, graphScene(stationRun, 'agent').stations.length);
  assert.equal(stationLayout.coveredNodes + stationLayout.hiddenNodes, stationNodes.length);
  const stationUi = baseUi({ motion: false, viewLayer: 'agent', focus: 'agents', selectedNodeId: stationNodes[0].id });
  const stationWarmMs = sampleWarmMs(() => renderApp(stationSnapshot, stationUi, renderOptions(160, 50, stationLayout)));
  assert.ok(stationWarmMs <= STRESS_WARM_BUDGET_MS,
    `120-station agent frame ${stationWarmMs.toFixed(2)}ms > ${STRESS_WARM_BUDGET_MS}ms`);

  // 256 runs: the history rail slices its visible window and both layers stay
  // inside the 8ms warm-frame budget.
  const runs = Array.from({ length: 256 }, (_, index) => ({
    id: `run_${index}`, name: `Run ${index}`, status: index % 2 ? 'completed' : 'running',
    createdAt: '2026-11-16T11:00:00.000Z', updatedAt: '2026-11-16T12:00:00.000Z',
    nodes: [
      { id: `r${index}a`, label: 'A', agent: 'alpha', state: index % 2 ? 'completed' : 'running' },
      { id: `r${index}b`, label: 'B', agent: 'beta', state: 'pending' },
    ],
    edges: [{ from: `r${index}a`, to: `r${index}b` }],
  }));
  const runsSnapshot = normalizeSnapshot({
    version: 3,
    mode: 'live',
    connected: true,
    sessionId: 'stress-runs',
    generatedAt: '2026-11-16T12:00:00.000Z',
    provenance: { origin: 'bench', capturedAt: '2026-11-16T12:00:00.000Z' },
    runs,
    tasks: [],
  });
  assert.equal(runsSnapshot.runs.length, 256);
  const runsAgentUi = baseUi({ motion: false, viewLayer: 'agent', focus: 'runs', runIndex: 0 });
  const runsAgentWarmMs = sampleWarmMs(() => renderApp(runsSnapshot, runsAgentUi, renderOptions(160, 50, undefined)));
  assert.ok(runsAgentWarmMs <= STRESS_WARM_BUDGET_MS,
    `256-run agent frame ${runsAgentWarmMs.toFixed(2)}ms > ${STRESS_WARM_BUDGET_MS}ms`);
  const runsDagUi = baseUi({ motion: false, viewLayer: 'dag', focus: 'graph', runIndex: 0 });
  const runsDagWarmMs = sampleWarmMs(() => renderApp(runsSnapshot, runsDagUi, renderOptions(120, 40, undefined)));
  assert.ok(runsDagWarmMs <= STRESS_WARM_BUDGET_MS,
    `256-run DAG frame ${runsDagWarmMs.toFixed(2)}ms > ${STRESS_WARM_BUDGET_MS}ms`);
  const runsFrame = renderApp(runsSnapshot, runsAgentUi, renderOptions(160, 50, undefined));
  assert.equal(runsFrame.scroll.runs.contentH, 256);

  // Long CJK content in both layers and the narrow agent stack.
  const cjk = '这是一个非常长的中文任务描述用于测试文本测量与截断性能，保持列宽稳定并且不产生异常增长。'.repeat(12);
  const cjkSnapshot = normalizeSnapshot({
    version: 3,
    mode: 'live',
    connected: true,
    sessionId: 'stress-cjk',
    generatedAt: '2026-11-16T12:00:00.000Z',
    provenance: { origin: 'bench', capturedAt: '2026-11-16T12:00:00.000Z' },
    runs: [{
      id: 'run_cjk', name: cjk, status: 'running',
      createdAt: '2026-11-16T12:00:00.000Z', updatedAt: '2026-11-16T12:00:00.000Z',
      nodes: [
        { id: 'c1', label: cjk, agent: '代理甲', state: 'running', percent: 40, taskId: 't1' },
        { id: 'c2', label: cjk, agent: '代理乙', state: 'completed', percent: 100, taskId: 't2' },
      ],
      edges: [{ from: 'c1', to: 'c2' }],
    }],
    tasks: [
      { id: 't1', description: cjk, status: 'running', agent: '代理甲' },
      { id: 't2', description: cjk, status: 'completed', agent: '代理乙' },
    ],
  });
  const cjkAgentUi = baseUi({ motion: false, viewLayer: 'agent', focus: 'agents', language: 'zh', selectedNodeId: 'c1' });
  const cjkAgentWarmMs = sampleWarmMs(() => renderApp(cjkSnapshot, cjkAgentUi, renderOptions(120, 40, undefined)));
  assert.ok(cjkAgentWarmMs <= STRESS_WARM_BUDGET_MS,
    `long CJK agent frame ${cjkAgentWarmMs.toFixed(2)}ms > ${STRESS_WARM_BUDGET_MS}ms`);
  const cjkDagUi = baseUi({ motion: false, viewLayer: 'dag', focus: 'graph', language: 'zh', selectedNodeId: 'c1' });
  const cjkDagWarmMs = sampleWarmMs(() => renderApp(cjkSnapshot, cjkDagUi, renderOptions(120, 40, undefined)));
  assert.ok(cjkDagWarmMs <= STRESS_WARM_BUDGET_MS,
    `long CJK DAG frame ${cjkDagWarmMs.toFixed(2)}ms > ${STRESS_WARM_BUDGET_MS}ms`);
  const cjkNarrowWarmMs = sampleWarmMs(() => renderApp(cjkSnapshot, cjkAgentUi, renderOptions(70, 24, undefined)));
  assert.ok(cjkNarrowWarmMs <= STRESS_WARM_BUDGET_MS,
    `long CJK narrow frame ${cjkNarrowWarmMs.toFixed(2)}ms > ${STRESS_WARM_BUDGET_MS}ms`);
  const cjkDagRect = dashboardLayout(120, 40, { sidebar: true, expanded: false });
  const cjkDagWidth = Math.max(8, cjkDagRect.graph.w - 4);
  const cjkLayoutSamples = Array.from({ length: 3 }, () => {
    const start = performance.now();
    computeLayout(cjkSnapshot.runs[0], cjkDagWidth, { perspective: 'task' });
    return performance.now() - start;
  });
  const cjkLayoutMs = stressMedian(cjkLayoutSamples);
  assert.ok(cjkLayoutMs <= STRESS_LAYOUT_BUDGET_MS,
    `long CJK DAG layout ${cjkLayoutMs.toFixed(2)}ms > ${STRESS_LAYOUT_BUDGET_MS}ms`);
});
