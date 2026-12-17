import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareNavigationTasks, normalizeSnapshot, standaloneTasks } from '../src/model.mjs';
import { navTasks } from '../src/render.mjs';
import {
  collapseTransition, completedItems, emptyViewState, expandTransition, foldedFromView, hiddenSnapshot,
  loadViewState, saveViewState, setExpanded, switcherItems, syncFoldedRun,
} from '../src/view-state.mjs';
import { createViewerSession, createViewerState } from '../src/viewer-session.mjs';
import { applySwitcherSelection } from '../src/viewer-selection.mjs';
import { failedReadPlaceholder } from '../src/viewer-snapshot.mjs';
import { graphLayoutKey } from '../src/graph.mjs';

const expandedKey = (runId, nodeId) => JSON.stringify([runId, nodeId]);

test('explicit fold preferences survive a reload and malformed keys are ignored', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dag-view-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const stateFile = join(directory, 'session.json');
  const view = { version: 1, sessionId: 's1', expanded: {} };
  setExpanded(view, 'run', 'a', false);
  setExpanded(view, 'run', 'b', true);
  await saveViewState(stateFile, view);
  const loaded = await loadViewState(stateFile, 's1');
  assert.equal(loaded.expanded[expandedKey('run', 'a')], false);
  assert.equal(loaded.expanded[expandedKey('run', 'b')], true);
  assert.deepEqual([...foldedFromView(loaded)], ['a']);
  assert.deepEqual(foldedFromView({
    expanded: {
      notJson: false,
      [JSON.stringify(['run', 42])]: false,
      [JSON.stringify(['run', 'kept'])]: false,
      [JSON.stringify(['run', 'open'])]: true,
    },
  }), new Set(['kept']));
  const crossRun = {
    expanded: {
      [expandedKey('run_a', 'shared')]: false,
      [expandedKey('run_b', 'other')]: false,
    },
  };
  assert.deepEqual([...foldedFromView(crossRun, 'run_a')], ['shared']);
  assert.deepEqual([...foldedFromView(crossRun)], ['shared', 'other']);
});

test('a missing view state starts empty for the requested session', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dag-view-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  assert.deepEqual(await loadViewState(join(directory, 'missing.json'), 's1'), {
    version: 1, sessionId: 's1', expanded: {},
  });
});

test('optional viewLayer round-trips through save/load for agent and dag', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dag-view-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const stateFile = join(directory, 'session.json');
  for (const layer of ['agent', 'dag']) {
    const view = { version: 1, sessionId: 's1', expanded: {}, viewLayer: layer };
    await saveViewState(stateFile, view);
    const loaded = await loadViewState(stateFile, 's1');
    assert.equal(loaded.viewLayer, layer);
    assert.deepEqual(loaded, view);
  }
});

test('missing viewLayer stays absent and emptyViewState keeps its exact shape', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dag-view-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const stateFile = join(directory, 'session.json');
  await saveViewState(stateFile, { version: 1, sessionId: 's1', expanded: {} });
  const loaded = await loadViewState(stateFile, 's1');
  assert.equal(Object.hasOwn(loaded, 'viewLayer'), false);
  assert.deepEqual(loaded, { version: 1, sessionId: 's1', expanded: {} });
  assert.deepEqual(emptyViewState('s1'), { version: 1, sessionId: 's1', expanded: {} });
  assert.deepEqual(emptyViewState(), { version: 1, sessionId: null, expanded: {} });
  assert.equal(Object.hasOwn(emptyViewState('s1'), 'viewLayer'), false);
});

test('invalid viewLayer values throw the exact view preferences error', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dag-view-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const stateFile = join(directory, 'session.json');
  for (const bad of ['task', 'wide', '', null, 1, true]) {
    await saveViewState(stateFile, { version: 1, sessionId: 's1', expanded: {}, viewLayer: bad });
    await assert.rejects(
      () => loadViewState(stateFile, 's1'),
      error => error.message === 'Invalid DAG view preferences.',
      `expected exact error for viewLayer ${JSON.stringify(bad)}`,
    );
  }
});

test('legacy graphPerspective is validated and preserved untouched alongside viewLayer', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dag-view-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const stateFile = join(directory, 'session.json');
  await saveViewState(stateFile, {
    version: 1, sessionId: 's1', expanded: {}, viewLayer: 'dag', graphPerspective: 'agent',
  });
  assert.deepEqual(await loadViewState(stateFile, 's1'), {
    version: 1, sessionId: 's1', expanded: {}, viewLayer: 'dag', graphPerspective: 'agent',
  });
  await saveViewState(stateFile, { version: 1, sessionId: 's1', expanded: {}, graphPerspective: 'agent' });
  const legacyOnly = await loadViewState(stateFile, 's1');
  assert.deepEqual(legacyOnly, { version: 1, sessionId: 's1', expanded: {}, graphPerspective: 'agent' });
  assert.equal(Object.hasOwn(legacyOnly, 'viewLayer'), false);
  await saveViewState(stateFile, {
    version: 1, sessionId: 's1', expanded: {}, viewLayer: 'agent', graphPerspective: 'bogus',
  });
  await assert.rejects(
    () => loadViewState(stateFile, 's1'),
    error => error.message === 'Invalid DAG view preferences.',
  );
});

test('foreign session drops viewLayer and legacy fields and returns the exact empty state', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dag-view-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const stateFile = join(directory, 'session.json');
  await saveViewState(stateFile, {
    version: 1, sessionId: 's1', expanded: {}, viewLayer: 'dag', graphPerspective: 'agent',
  });
  assert.deepEqual(await loadViewState(stateFile, 's2'), { version: 1, sessionId: 's2', expanded: {} });
  assert.deepEqual(await loadViewState(stateFile), { version: 1, sessionId: null, expanded: {} });
  assert.deepEqual(await loadViewState(stateFile, null), { version: 1, sessionId: null, expanded: {} });
});

test('malformed expanded maps are still rejected with or without viewLayer', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dag-view-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const stateFile = join(directory, 'session.json');
  const cases = [
    { version: 1, sessionId: 's1', expanded: [] },
    { version: 1, sessionId: 's1', expanded: null },
    { version: 1, sessionId: 's1', expanded: { folded: 'yes' } },
    { version: 1, sessionId: 's1', expanded: { folded: 0 }, viewLayer: 'dag' },
    { version: 2, sessionId: 's1', expanded: {}, viewLayer: 'agent' },
  ];
  for (const view of cases) {
    await saveViewState(stateFile, view);
    await assert.rejects(
      () => loadViewState(stateFile, 's1'),
      error => error.message === 'Invalid DAG view preferences.',
      `expected rejection for ${JSON.stringify(view)}`,
    );
  }
});

test('graph perspective defaults to task, round-trips, and rejects invalid sidecars', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dag-view-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const stateFile = join(directory, 'session.json');
  await saveViewState(stateFile, { version: 1, sessionId: 's1', expanded: {}, graphPerspective: 'agent' });
  assert.equal((await loadViewState(stateFile, 's1')).graphPerspective, 'agent');
  await saveViewState(stateFile, { version: 1, sessionId: 's1', expanded: {}, graphPerspective: 'wide' });
  await assert.rejects(() => loadViewState(stateFile, 's1'), /Invalid DAG view preferences\./);
});

test('different sessions return an empty task perspective', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dag-view-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const stateFile = join(directory, 'session.json');
  await saveViewState(stateFile, { version: 1, sessionId: 's1', expanded: {}, graphPerspective: 'agent' });
  const loaded = await loadViewState(stateFile, 's2');
  assert.equal(loaded.graphPerspective, undefined);
  assert.deepEqual(loaded, { version: 1, sessionId: 's2', expanded: {} });
});

test('empty sidecars keep the exact legacy shape', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dag-view-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  assert.deepEqual(await loadViewState(join(directory, 'missing.json'), 's1'), {
    version: 1, sessionId: 's1', expanded: {},
  });
});

test('fresh UI defaults to the Agent layer with Agent focus and scroll state', () => {
  const session = createViewerSession();
  assert.equal(session.ui.viewLayer, 'agent');
  assert.equal(session.ui.viewLayerTouched, false);
  assert.deepEqual(session.ui.focusByLayer, { agent: undefined, dag: undefined });
  assert.equal(session.ui.focus, 'agents');
  assert.equal(session.ui.lastFocus, 'agents');
  assert.equal(session.ui.returnFocus, 'agents');
  for (const field of ['agentScroll', 'agentScrollTarget', 'agentTasksScroll', 'agentTasksScrollTarget']) {
    assert.equal(session.ui[field], 0, `${field} starts at zero`);
  }
  for (const legacy of ['graphPerspective', 'graphPerspectiveTouched']) {
    assert.equal(Object.hasOwn(session.ui, legacy), false, `${legacy} is removed`);
  }
});

test('session viewLayer commands preserve navigation state and persist once', async () => {
  const saves = [];
  const session = createViewerSession({
    statePath: '/tmp/preferences', terminalWidth: () => 120,
    saveViewStateFn: async (_path, view) => { saves.push(structuredClone(view)); },
  });
  session.acceptSnapshot({ version: 3, sessionId: 'perspective-session', mode: 'live', connected: true,
    runs: [{ id: 'run', name: 'run', status: 'running', nodes: [{ id: 'node', label: 'node', state: 'running', task_id: 'task' }], edges: [] }],
    tasks: [{ id: 'task', description: 'Task', status: 'running' }] }, { silent: true });
  await session.syncViewState();
  session.ui.selectedNodeId = 'node';
  session.ui.selectedTaskId = 'task';
  session.ui.selectedTaskUnlinked = true;
  session.ui.runPinned = true;
  session.ui.runOverview = false;
  session.ui.graphFilter = 'running';
  session.ui.graphFocus = 'node';
  session.ui.follow = false;
  session.ui.manualScroll = true;
  session.ui.detailsScroll = 7;
  session.ui.detailsScrollTarget = 7;
  session.ui.detailsKey = 'task:task';
  session.ui.folded.add('node');
  session.ui.foldedStations.add('station');
  session.ui.focus = 'agents';
  session.setViewLayer('dag');
  await session.flushPendingWrites();
  assert.equal(session.ui.viewLayer, 'dag');
  assert.equal(session.ui.focus, 'graph');
  assert.equal(session.ui.focusByLayer.agent, 'agents');
  assert.equal(session.ui.selectedNodeId, 'node');
  assert.equal(session.ui.selectedTaskId, 'task');
  assert.equal(session.ui.selectedTaskUnlinked, true);
  assert.equal(session.ui.runPinned, true);
  assert.equal(session.ui.runOverview, false);
  assert.equal(session.ui.graphFilter, 'running');
  assert.equal(session.ui.graphFocus, 'node');
  assert.equal(session.ui.follow, false);
  assert.equal(session.ui.manualScroll, true);
  assert.equal(session.ui.detailsScroll, 7);
  assert.equal(session.ui.detailsScrollTarget, 7);
  assert.equal(session.ui.detailsKey, 'task:task');
  assert.deepEqual([...session.ui.folded], ['node']);
  assert.deepEqual([...session.ui.foldedStations], ['station']);
  assert.equal(saves.length, 1);
  assert.equal(saves[0].viewLayer, 'dag');
  assert.equal(saves[0].sessionId, 'perspective-session');
});

test('invalid viewLayer is rejected while same-layer calls repaint only when changed', () => {
  let repaints = 0;
  const session = createViewerSession({
    terminalWidth: () => 80, terminalHeight: () => 24,
    requestRepaint: () => { repaints++; },
  });
  assert.equal(session.ui.viewLayer, 'agent');
  assert.equal(session.setViewLayer('task', { persist: false }), false);
  assert.equal(session.setViewLayer('bogus', { persist: false }), false);
  assert.equal(session.ui.viewLayer, 'agent');
  assert.equal(repaints, 0);
  assert.equal(session.setViewLayer('agent', { persist: false }), false);
  assert.equal(repaints, 0);
  assert.equal(session.setViewLayer('dag', { persist: false }), true);
  assert.equal(repaints, 1);
  assert.equal(session.ui.focus, 'details', 'DAG narrow defaults to details');
  assert.equal(session.setViewLayer('dag', { persist: false }), false);
  assert.equal(repaints, 1);
});

test('layer switch keeps details focus and restores per-layer focus with fallbacks', () => {
  const session = createViewerSession({ terminalWidth: () => 120, terminalHeight: () => 40 });
  session.ui.focus = 'tasks';
  session.setViewLayer('dag', { persist: false });
  assert.equal(session.ui.focus, 'graph', 'DAG wide defaults to graph');
  assert.equal(session.ui.focusByLayer.agent, 'tasks');
  session.ui.focus = 'graph';
  session.setViewLayer('agent', { persist: false });
  assert.equal(session.ui.focus, 'tasks', 'Agent restores its saved tasks focus');
  assert.equal(session.ui.focusByLayer.dag, 'graph');
  session.ui.focus = 'details';
  session.setViewLayer('dag', { persist: false });
  assert.equal(session.ui.focus, 'details', 'details focus survives a layer switch');
  session.setViewLayer('agent', { persist: false });
  assert.equal(session.ui.focus, 'details');
  const narrow = createViewerSession({ terminalWidth: () => 70, terminalHeight: () => 24 });
  narrow.ui.focusByLayer.agent = 'not-a-region';
  narrow.ui.focusByLayer.dag = 'graph';
  narrow.setViewLayer('dag', { persist: false });
  assert.equal(narrow.ui.focus, 'details', 'DAG narrow falls back to details for a wide-only saved focus');
  narrow.ui.focus = 'agents';
  narrow.setViewLayer('agent', { persist: false });
  assert.equal(narrow.ui.focus, 'agents', 'Agent falls back to the AGENTS workspace for invalid saved focus');
});

test('early toggle before hydration persists after load without being overwritten', async () => {
  let release;
  const loaded = new Promise(resolve => { release = resolve; });
  const saves = [];
  const session = createViewerSession({
    statePath: '/tmp/preferences', terminalWidth: () => 120, terminalHeight: () => 40,
    loadViewStateFn: async () => loaded,
    saveViewStateFn: async (_path, view) => { saves.push(structuredClone(view)); },
  });
  session.acceptSnapshot({ version: 3, sessionId: 'async-session', mode: 'live', connected: true,
    runs: [{ id: 'run', name: 'run', status: 'running', nodes: [], edges: [] }], tasks: [] }, { silent: true });
  const hydration = session.syncViewState();
  session.setViewLayer('dag');
  assert.equal(session.ui.viewLayer, 'dag');
  assert.equal(session.ui.viewLayerTouched, true);
  release({ version: 1, sessionId: 'async-session', expanded: {}, viewLayer: 'agent' });
  await hydration;
  await session.flushPendingWrites();
  assert.equal(session.ui.viewLayer, 'dag', 'hydration never overwrites the early toggle');
  assert.equal(saves.length, 1);
  assert.equal(saves[0].viewLayer, 'dag');
});

test('hydrate then toggle persists the new layer and ignores the loaded value', async () => {
  const saves = [];
  const session = createViewerSession({
    statePath: '/tmp/preferences', terminalWidth: () => 120, terminalHeight: () => 40,
    loadViewStateFn: async (_path, sessionId) => ({ version: 1, sessionId, expanded: {}, viewLayer: 'dag' }),
    saveViewStateFn: async (_path, view) => { saves.push(structuredClone(view)); },
  });
  session.acceptSnapshot({ version: 3, sessionId: 'hydrate-first', mode: 'live', connected: true,
    runs: [{ id: 'run', name: 'run', status: 'running', nodes: [], edges: [] }], tasks: [] }, { silent: true });
  await session.syncViewState();
  assert.equal(session.ui.viewLayer, 'dag');
  session.setViewLayer('agent');
  await session.flushPendingWrites();
  assert.equal(session.ui.viewLayer, 'agent');
  assert.equal(saves.length, 1);
  assert.equal(saves[0].viewLayer, 'agent');
});

test('demo, no-statePath, and pending sessions never write viewLayer', async () => {
  const writes = [];
  const snapshot = { version: 3, sessionId: 'demo-session', mode: 'demo', connected: true,
    runs: [{ id: 'run', name: 'run', status: 'running', nodes: [], edges: [] }], tasks: [] };
  const demo = createViewerSession({
    statePath: '/tmp/demo-preferences',
    loadViewStateFn: async (_path, sessionId) => ({ version: 1, sessionId, expanded: {} }),
    saveViewStateFn: async (_path, view) => writes.push(['demo', view]),
  });
  demo.acceptSnapshot(snapshot, { silent: true });
  await demo.syncViewState();
  demo.setViewLayer('dag');
  const noPath = createViewerSession({
    loadViewStateFn: async (_path, sessionId) => ({ version: 1, sessionId, expanded: {} }),
    saveViewStateFn: async (_path, view) => writes.push(['no-path', view]),
  });
  noPath.acceptSnapshot({ ...snapshot, mode: 'live', sessionId: 'live-session' }, { silent: true });
  await noPath.syncViewState();
  noPath.setViewLayer('dag');
  const pending = createViewerSession({
    statePath: '/tmp/pending-preferences',
    loadViewStateFn: async (_path, sessionId) => ({ version: 1, sessionId, expanded: {} }),
    saveViewStateFn: async (_path, view) => writes.push(['pending', view]),
  });
  pending.acceptSnapshot({ ...snapshot, mode: 'live', sessionId: 'pending' }, { silent: true });
  await pending.syncViewState();
  pending.setViewLayer('dag');
  await demo.flushPendingWrites();
  await noPath.flushPendingWrites();
  await pending.flushPendingWrites();
  assert.deepEqual(writes, []);
});

test('legacy graphPerspective is ignored for hydration and preserved on viewLayer save', async () => {
  const saves = [];
  const session = createViewerSession({
    statePath: '/tmp/preferences', terminalWidth: () => 120, terminalHeight: () => 40,
    loadViewStateFn: async (_path, sessionId) => ({
      version: 1, sessionId, expanded: {}, graphPerspective: 'agent',
    }),
    saveViewStateFn: async (_path, view) => { saves.push(structuredClone(view)); },
  });
  session.acceptSnapshot({ version: 3, sessionId: 'legacy-session', mode: 'live', connected: true,
    runs: [{ id: 'run', name: 'run', status: 'running', nodes: [], edges: [] }], tasks: [] }, { silent: true });
  await session.syncViewState();
  assert.equal(session.ui.viewLayer, 'agent', 'legacy graphPerspective never sets the layer');
  session.setViewLayer('dag');
  await session.flushPendingWrites();
  assert.equal(saves.length, 1);
  assert.equal(saves[0].viewLayer, 'dag');
  assert.equal(saves[0].graphPerspective, 'agent', 'legacy field is preserved untouched');
});

test('session isolation keeps viewLayer sidecars per session', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dag-view-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const stateFile = join(directory, 'session.json');
  await saveViewState(stateFile, { version: 1, sessionId: 'session-a', expanded: {}, viewLayer: 'dag' });
  const session = createViewerSession({
    statePath: stateFile, terminalWidth: () => 120, terminalHeight: () => 40,
  });
  session.acceptSnapshot({ version: 3, sessionId: 'session-a', mode: 'live', connected: true,
    runs: [{ id: 'run', name: 'run', status: 'running', nodes: [], edges: [] }], tasks: [] }, { silent: true });
  await session.syncViewState();
  assert.equal(session.ui.viewLayer, 'dag');
  session.acceptSnapshot({ version: 3, sessionId: 'session-b', mode: 'live', connected: true,
    runs: [{ id: 'run', name: 'run', status: 'running', nodes: [], edges: [] }], tasks: [] }, { silent: true });
  await session.syncViewState();
  assert.equal(session.ui.viewLayer, 'agent', 'session-b defaults to Agent instead of inheriting session-a');
  const fresh = createViewerSession({ statePath: stateFile, terminalWidth: () => 120, terminalHeight: () => 40 });
  fresh.acceptSnapshot({ version: 3, sessionId: 'session-b', mode: 'live', connected: true,
    runs: [{ id: 'run', name: 'run', status: 'running', nodes: [], edges: [] }], tasks: [] }, { silent: true });
  await fresh.syncViewState();
  assert.equal(fresh.ui.viewLayer, 'agent', 'session-b does not inherit session-a viewLayer');
});

test('graph layout cache identity changes with perspective', () => {
  const run = { id: 'run', nodes: [{ id: 'a' }], edges: [] };
  assert.notEqual(
    graphLayoutKey(run, 80, { perspective: 'task' }),
    graphLayoutKey(run, 80, { perspective: 'agent' }),
  );
});

test('graphLayoutInfo uses Agent and DAG layout rects and never reuses a stale layer layout', () => {
  const session = createViewerSession({ terminalWidth: () => 121, terminalHeight: () => 40 });
  session.acceptSnapshot({ version: 3, sessionId: 'layout-session', mode: 'live', connected: true,
    runs: [{ id: 'run', name: 'run', status: 'running', nodes: [
      { id: 'n1', label: 'node one', state: 'running', agent: 'alpha', task_id: 't1' },
      { id: 'n2', label: 'node two', state: 'pending', agent: 'beta', task_id: 't2' },
      { id: 'n3', label: 'node three', state: 'pending', agent: 'gamma', task_id: 't3' },
    ], edges: [{ from: 'n1', to: 'n2' }] }],
    tasks: [
      { id: 't1', description: 'A', status: 'running' },
      { id: 't2', description: 'B', status: 'pending' },
      { id: 't3', description: 'C', status: 'pending' },
    ] }, { silent: true });
  const agent = session.graphLayoutInfo();
  assert.equal(agent.width, 52, 'Agent content width is agents.w - 4');
  assert.equal(agent.height, 31, 'Agent content height is agents.h - 4');
  assert.equal(agent.layout.perspective, 'agent');
  session.ui.graphFocus = 'n1';
  const focused = session.graphLayoutInfo();
  assert.notEqual(focused.layout.key, agent.layout.key, 'focus subgraph changes the Agent scene key');
  session.ui.graphFocus = undefined;
  const baseline = session.graphLayoutInfo();
  const before = session.graphLayoutCacheStats;
  assert.equal(session.graphLayoutInfo().layout, baseline.layout, 'same layer/width/run hits the cache');
  assert.equal(session.graphLayoutCacheStats.hits, before.hits + 1);
  const agentBuilds = session.graphLayoutCacheStats.builds;
  session.setViewLayer('dag', { persist: false });
  const dag = session.graphLayoutInfo();
  assert.equal(dag.width, 52, 'DAG content width is graph.w - 4 at the same frame width');
  assert.equal(dag.layout.perspective, 'task');
  assert.notEqual(dag.layout.key, baseline.layout.key, 'same width/run layer switch must not reuse the Agent layout');
  assert.equal(session.graphLayoutCacheStats.builds, agentBuilds + 1);
  assert.equal(session.graphLayoutCacheStats.size, 1, 'single-entry cache keeps one layout');
  const folded = session.graphLayoutInfo();
  session.ui.folded.add('n1');
  const foldedLayout = session.graphLayoutInfo();
  assert.notEqual(foldedLayout.layout.key, folded.layout.key, 'fold changes the layout key');
  const narrow = createViewerSession({ terminalWidth: () => 70, terminalHeight: () => 24 });
  narrow.acceptSnapshot({ version: 3, sessionId: 'narrow-layout', mode: 'live', connected: true,
    runs: [{ id: 'run', name: 'run', status: 'running', nodes: [{ id: 'n1', agent: 'alpha', state: 'running' }], edges: [] }], tasks: [] }, { silent: true });
  assert.equal(narrow.graphMetrics(), null, 'Agent narrow has no graph layout metrics');
  assert.equal(narrow.graphLayoutInfo(), null);
  narrow.setViewLayer('dag', { persist: false });
  assert.equal(narrow.graphLayoutInfo(), null, 'DAG narrow has no graph layout metrics');
});

test('write failures toast and close flushes the pending preference write', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const session = createViewerSession({
    statePath: '/tmp/preferences',
    saveViewStateFn: () => pending,
  });
  session.acceptSnapshot({ version: 3, sessionId: 'failure-session', mode: 'live', connected: true,
    runs: [{ id: 'run', name: 'run', status: 'running', nodes: [], edges: [] }], tasks: [] }, { silent: true });
  await session.syncViewState();
  session.setViewLayer('dag');
  assert.equal(session.ui.toasts.length, 0);
  release();
  await session.flushPendingWrites();
  assert.equal(session.ui.toasts.length, 0);

  const failed = createViewerSession({
    statePath: '/tmp/preferences',
    saveViewStateFn: async () => { throw new Error('disk full'); },
  });
  failed.acceptSnapshot({ version: 3, sessionId: 'failed-session', mode: 'live', connected: true,
    runs: [{ id: 'run', name: 'run', status: 'running', nodes: [], edges: [] }], tasks: [] }, { silent: true });
  await failed.syncViewState();
  failed.setViewLayer('dag');
  await failed.flushPendingWrites();
  assert.match(failed.ui.toasts.at(-1)?.text ?? '', /view preferences/);
});

test('a different session does not inherit view preferences', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dag-view-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const stateFile = join(directory, 'session.json');
  const view = { version: 1, sessionId: 's1', expanded: {} };
  setExpanded(view, 'run', 'a', false);
  await saveViewState(stateFile, view);
  const loaded = await loadViewState(stateFile, 's2');
  assert.deepEqual(loaded.expanded, {});
});

test('expanding from details, runs, or cells restores that focus', () => {
  for (const focus of ['details', 'runs', 'cells']) {
    const ui = { focus, lastFocus: 'graph', expanded: false, follow: true, returnFocus: 'graph' };
    const expanded = expandTransition(ui);
    assert.deepEqual(expanded, {
      expanded: true, focus: 'details', lastFocus: focus, returnFocus: focus, follow: false,
    });
    assert.deepEqual(collapseTransition({ ...ui, ...expanded }), {
      expanded: false, focus,
    });
  }
});

test('graph and task expansion keeps the existing owner contract', () => {
  assert.deepEqual(expandTransition({ focus: 'graph', lastFocus: 'graph', expanded: false }), {
    expanded: true, focus: 'details', lastFocus: 'graph', returnFocus: 'graph', follow: false,
  });
  assert.deepEqual(expandTransition({ focus: 'tasks', lastFocus: 'tasks', expanded: false }), {
    expanded: true, focus: 'details', lastFocus: 'tasks', returnFocus: 'tasks', follow: false,
  });
  assert.equal(expandTransition({ expanded: false }).returnFocus, 'graph');
  assert.equal(collapseTransition({ expanded: false }), null);
  assert.deepEqual(
    collapseTransition({ expanded: true, returnFocus: 'bogus', lastFocus: 'tasks' }),
    { expanded: false, focus: 'tasks' },
  );
});

test('description-less tasks sort by id instead of throwing', () => {
  const snapshot = {
    runs: [],
    tasks: [
      { id: 'b', status: 'pending' },
      { id: 'r', status: 'running' },
      { id: 'a', status: 'pending' },
      { id: 'z', status: 'completed', description: 'alpha' },
    ],
  };
  const items = switcherItems(snapshot, null);
  assert.deepEqual(items.map(item => item.id), ['r', 'a', 'z', 'b']);
});

test('F-53 fold state follows the selected run instead of leaking node ids', () => {
  const view = { expanded: {} };
  setExpanded(view, 'run_a', 'shared', false);

  // The viewer loads one persisted set per visible run.
  const ui = {
    folded: new Set(foldedFromView(view, 'run_a')),
    foldedRunId: 'run_a',
    foldedByRun: new Map([
      ['run_a', foldedFromView(view, 'run_a')],
      ['run_b', foldedFromView(view, 'run_b')],
    ]),
  };
  assert.deepEqual([...ui.folded], ['shared']);

  // run_b has a node with the same id, but it was never folded there.
  syncFoldedRun(ui, 'run_b');
  assert.deepEqual([...ui.folded], []);

  ui.folded.add('other');
  syncFoldedRun(ui, 'run_a');
  assert.deepEqual([...ui.folded], ['shared']);
  syncFoldedRun(ui, 'run_b');
  assert.deepEqual([...ui.folded], ['other']);

  // Folds toggled before a view file exists are parked and restored too.
  const bare = { folded: new Set(), foldedRunId: undefined, foldedByRun: new Map() };
  syncFoldedRun(bare, 'run_a');
  bare.folded.add('shared');
  syncFoldedRun(bare, 'run_b');
  assert.equal(bare.folded.size, 0);
  syncFoldedRun(bare, 'run_a');
  assert.deepEqual([...bare.folded], ['shared']);
});

test('F-52 sidebar, switcher, and standalone tasks share one navigation order', () => {
  const tasks = [
    { id: 'st_b', status: 'pending', description: 'alpha' },
    { id: 'st_a', status: 'pending', description: 'alpha' },
    { id: 'st_r', status: 'running', description: 'zeta' },
    { id: 'st_missing', status: 'pending' },
  ];
  const snapshot = { runs: [], tasks };
  const expected = [...tasks].sort(compareNavigationTasks).map(task => task.id);
  assert.deepEqual(expected, ['st_r', 'st_a', 'st_b', 'st_missing']);
  assert.deepEqual(navTasks(snapshot).map(task => task.id), expected);
  assert.deepEqual(
    switcherItems(snapshot, null).filter(item => item.kind === 'task').map(item => item.id),
    expected,
  );
  assert.deepEqual(standaloneTasks(snapshot).map(task => task.id), expected);
});

test('switcher uses canonical task order and excludes child tasks', () => {
  const snapshot = {
    runs: [],
    tasks: [
      { id: 'child', parentTaskId: 'root', status: 'running', description: 'child' },
      { id: 'root', status: 'pending', description: 'zeta' },
      { id: 'alpha', status: 'pending', description: 'alpha' },
    ],
  };
  assert.deepEqual(
    switcherItems(snapshot, null).filter(item => item.kind === 'task').map(item => item.id),
    ['alpha', 'root'],
  );
});

test('old finished runs and tasks, including cancelled, can be hidden without deleting the snapshot', () => {
  const state = {
    runs: [
      { id: 'done', status: 'completed', nodes: [{ taskId: 'done_task' }] },
      { id: 'failed', status: 'failed', nodes: [{ taskId: 'failed_task' }] },
      { id: 'cancelled', status: 'cancelled', nodes: [{ taskId: 'cancelled_task' }] },
      { id: 'live', status: 'running', nodes: [{ taskId: 'live_task' }] },
    ],
    tasks: [
      { id: 'done_task', status: 'completed' },
      { id: 'failed_task', status: 'failed' },
      { id: 'cancelled_task', status: 'cancelled' },
      { id: 'live_task', status: 'running' },
    ],
  };
  const completed = completedItems(state);
  assert.deepEqual(completed.runs.map(run => run.id), ['done', 'failed', 'cancelled']);
  assert.deepEqual(completed.tasks.map(task => task.id), ['done_task', 'failed_task', 'cancelled_task']);
  const visible = hiddenSnapshot(state, { runIds: new Set(['done', 'failed', 'cancelled']) });
  assert.deepEqual(visible.runs.map(run => run.id), ['live']);
  assert.deepEqual(visible.tasks.map(task => task.id), ['live_task']);
  assert.equal(state.runs.length, 4);
  assert.equal(state.tasks.length, 4);
  assert.equal(hiddenSnapshot(state, {}), state);
});

test('x clear keeps running and recently finished subjects', () => {
  const now = Date.parse('2026-11-11T12:00:00.000Z');
  const recent = new Date(now - 60_000).toISOString();
  const old = new Date(now - 10 * 60_000).toISOString();
  const state = {
    runs: [
      { id: 'live', status: 'running', updatedAt: recent },
      { id: 'recent-completed', status: 'completed', updatedAt: recent },
      { id: 'recent-failed', status: 'failed', updatedAt: recent },
      { id: 'recent-cancelled', status: 'cancelled', updatedAt: recent },
      { id: 'old-completed', status: 'completed', updatedAt: old },
      { id: 'old-failed', status: 'failed', updatedAt: old },
      { id: 'old-cancelled', status: 'cancelled', updatedAt: old },
      { id: 'untimed-completed', status: 'completed' },
    ],
    tasks: [
      { id: 'live-task', status: 'running', updatedAt: recent },
      { id: 'recent-task', status: 'completed', completedAt: recent },
      { id: 'recent-cancel-task', status: 'cancelled', updatedAt: recent },
      { id: 'old-task', status: 'completed', completedAt: old },
      { id: 'old-cancel-task', status: 'cancelled', updatedAt: old },
      { id: 'untimed-task', status: 'failed' },
    ],
  };
  const items = completedItems(state, { now });
  assert.deepEqual(items.runs.map(run => run.id), [
    'old-completed', 'old-failed', 'old-cancelled', 'untimed-completed',
  ]);
  assert.deepEqual(items.tasks.map(task => task.id), ['old-task', 'old-cancel-task', 'untimed-task']);
  assert.ok(items.runs.every(run => !['live', 'recent-completed', 'recent-failed', 'recent-cancelled'].includes(run.id)));
  assert.ok(items.tasks.every(task => !['live-task', 'recent-task', 'recent-cancel-task'].includes(task.id)));
});

test('clearing a cancelled run keeps its queued linked tasks visible', () => {
  const state = {
    runs: [{
      id: 'cancelled',
      status: 'cancelled',
      nodes: [
        { taskId: 'done_task' },
        { taskId: 'queued_task' },
        { taskId: 'blocked_task' },
        { taskId: 'scheduled_task' },
        { taskId: 'running_task' },
        { taskId: 'paused_task' },
      ],
    }],
    tasks: [
      { id: 'done_task', status: 'completed' },
      { id: 'queued_task', status: 'pending' },
      { id: 'blocked_task', status: 'blocked' },
      { id: 'scheduled_task', status: 'scheduled' },
      { id: 'running_task', status: 'running' },
      { id: 'paused_task', status: 'paused' },
    ],
  };
  const items = completedItems(state);
  assert.deepEqual(items.runs.map(run => run.id), ['cancelled']);
  assert.deepEqual(items.tasks.map(task => task.id), ['done_task']);
  const visible = hiddenSnapshot(state, { runIds: new Set(items.runs.map(run => run.id)) });
  assert.deepEqual(
    visible.tasks.map(task => task.id),
    ['queued_task', 'blocked_task', 'scheduled_task', 'running_task', 'paused_task'],
  );
});

test('run switching, overview and follow focus the layer and layout region', () => {
  const snapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'run-focus',
    runs: [
      { id: 'run_a', name: 'run_a', status: 'running', nodes: [{ id: 'a0', label: 'a0', state: 'running', agent: 'forge', task_id: 'ta' }], edges: [] },
      { id: 'run_b', name: 'run_b', status: 'running', nodes: [{ id: 'b0', label: 'b0', state: 'running', agent: 'probe', task_id: 'tb' }], edges: [] },
    ],
    tasks: [
      { id: 'ta', description: 'A', status: 'running', agent: 'forge' },
      { id: 'tb', description: 'B', status: 'running', agent: 'probe' },
    ],
  });
  const agentWide = createViewerSession({ terminalWidth: () => 120, terminalHeight: () => 40 });
  agentWide.acceptSnapshot(snapshot, { silent: true });
  agentWide.switchRun(1);
  assert.equal(agentWide.ui.focus, 'agents', 'Agent switchRun focuses AGENTS');
  agentWide.showRunOverview();
  assert.equal(agentWide.ui.runOverview, true);
  assert.equal(agentWide.ui.focus, 'details', 'Agent run overview focuses details');
  agentWide.ui.follow = true;
  agentWide.ui.graphFilter = 'failed';
  agentWide.ui.runPinned = true;
  agentWide.follow();
  assert.equal(agentWide.ui.focus, 'agents', 'Agent follow keeps AGENTS focused');
  assert.equal(agentWide.ui.graphFilter, 'failed', 'follow preserves the active filter');
  assert.equal(agentWide.ui.runPinned, true, 'follow preserves the pinned run');

  const dagWide = createViewerSession({ terminalWidth: () => 120, terminalHeight: () => 40 });
  dagWide.setViewLayer('dag', { persist: false });
  dagWide.acceptSnapshot(snapshot, { silent: true });
  dagWide.switchRun(1);
  assert.equal(dagWide.ui.focus, 'graph', 'DAG wide switchRun focuses the graph');
  dagWide.showRunOverview();
  assert.equal(dagWide.ui.focus, 'details', 'DAG run overview focuses details');
  dagWide.ui.follow = true;
  dagWide.ui.graphFilter = 'failed';
  dagWide.follow();
  assert.equal(dagWide.ui.focus, 'graph', 'DAG wide follow focuses the graph');
  assert.equal(dagWide.ui.graphFilter, 'failed', 'DAG follow preserves the active filter');

  const dagNarrow = createViewerSession({ terminalWidth: () => 70, terminalHeight: () => 24 });
  dagNarrow.setViewLayer('dag', { persist: false });
  dagNarrow.acceptSnapshot(snapshot, { silent: true });
  dagNarrow.switchRun(1);
  assert.equal(dagNarrow.ui.focus, 'cells', 'DAG narrow switchRun lands on cells');
  dagNarrow.showRunOverview();
  assert.equal(dagNarrow.ui.focus, 'details');
});

test('production source has no graphPerspective reads outside legacy validation', async () => {
  const root = fileURLToPath(new URL('../src/', import.meta.url));
  const files = (await readdir(root)).filter(name => name.endsWith('.mjs')).sort();
  const hits = [];
  for (const name of files) {
    const lines = (await readFile(join(root, name), 'utf8')).split('\n');
    lines.forEach((line, index) => {
      if (line.includes('graphPerspective')) hits.push({ file: name, line: index + 1, text: line.trim() });
    });
  }
  assert.ok(hits.length > 0, 'the legacy validation remains present');
  assert.deepEqual([...new Set(hits.map(hit => hit.file))], ['view-state.mjs']);
  for (const hit of hits) {
    assert.ok(
      hit.text.startsWith('//') || hit.text.includes("hasOwn(saved, 'graphPerspective')"),
      `unexpected production read at ${hit.file}:${hit.line}: ${hit.text}`,
    );
  }
});

test('malformed sidecar JSON throws the exact view preferences error', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dag-view-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const stateFile = join(directory, 'session.json');
  for (const raw of ['{not json', '', '[1,']) {
    writeFileSync(`${stateFile}.view.json`, raw);
    await assert.rejects(
      () => loadViewState(stateFile, 's1'),
      error => error.message === 'Invalid DAG view preferences.',
      `expected exact error for malformed JSON ${JSON.stringify(raw)}`,
    );
  }
});

test('installPlaceholder is atomic: snapshot, reconcile, invalidation, repaint, baseline reset', async () => {
  let repaints = 0;
  let loads = 0;
  const session = createViewerSession({
    statePath: '/tmp/placeholder-seam',
    terminalWidth: () => 120,
    terminalHeight: () => 40,
    requestRepaint: () => { repaints++; },
    loadViewStateFn: async (_path, sessionId) => {
      loads++;
      return { version: 1, sessionId, expanded: {} };
    },
    saveViewStateFn: async () => {},
  });
  session.ui.follow = false;
  const running = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'placeholder-session',
    runs: [{ id: 'run', name: 'run', status: 'running', nodes: [{ id: 'n1', label: 'n1', state: 'running', task_id: 't1' }], edges: [] }],
    tasks: [{ id: 't1', description: 'Task', status: 'running' }],
  });
  session.acceptSnapshot(running, { silent: true });
  await session.syncViewState();
  assert.equal(loads, 1);
  session.ui.selectedNodeId = 'n1';
  session.ui.selectedTaskId = 't1';
  const placeholder = {
    ...failedReadPlaceholder('/tmp/state.json', new Error('ENOENT: no such file'), { view: 'watch' }),
    sessionId: 'placeholder-session',
  };
  const repaintsBefore = repaints;
  session.installPlaceholder(placeholder);
  assert.equal(session.snapshot, placeholder);
  assert.equal(session.fullSnapshot, placeholder);
  assert.equal(session.vm.snapshot, placeholder);
  assert.equal(session.ui.selectedRunId, undefined, 'reconcile dropped the stale run subject');
  assert.equal(session.ui.selectedNodeId, undefined, 'reconcile dropped the stale node subject');
  assert.equal(session.ui.selectedTaskId, undefined, 'reconcile dropped the stale task subject');
  assert.ok(repaints > repaintsBefore, 'placement requests a repaint');
  await session.syncViewState();
  assert.equal(loads, 2, 'placeholder installation invalidated the hydrated view state');

  session.ui.toasts = [];
  const completed = normalizeSnapshot({
    ...running,
    runs: [{ id: 'run', name: 'run', status: 'completed', nodes: [{ id: 'n1', label: 'n1', state: 'completed', task_id: 't1' }], edges: [] }],
    tasks: [{ id: 't1', description: 'Task', status: 'completed' }],
  });
  session.acceptSnapshot(completed, { silent: false });
  assert.deepEqual(session.ui.toasts, [], 'the post-placeholder snapshot is a fresh baseline');
});

test('fresh follow resets scroll offsets and fold scope to the fresh run', () => {
  const session = createViewerSession({ terminalWidth: () => 120, terminalHeight: () => 40 });
  session.ui.follow = true;
  const oldSnapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'fresh-follow',
    runs: [{ id: 'run_old', name: 'old', status: 'running', nodes: [{ id: 'old_node', label: 'old', state: 'running' }], edges: [] }],
    tasks: [],
  });
  const nextSnapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'fresh-follow',
    runs: [
      { id: 'run_old', name: 'old', status: 'running', nodes: [{ id: 'old_node', label: 'old', state: 'running' }], edges: [] },
      { id: 'run_new', name: 'new', status: 'running', nodes: [{ id: 'collect', label: 'collect', state: 'running' }], edges: [] },
    ],
    tasks: [],
  });
  session.acceptSnapshot(oldSnapshot, { silent: true });
  session.ui.folded = new Set(['old_node']);
  session.ui.foldedRunId = 'run_old';
  session.ui.foldedByRun = new Map([['run_old', new Set(['old_node'])]]);
  session.ui.foldedStations = new Set(['station:old']);
  session.ui.foldedStationsRunId = 'run_old';
  session.ui.foldedStationsByRun = new Map([['run_old', new Set(['station:old'])]]);
  session.ui.graphScroll = 3;
  session.ui.graphScrollTarget = 3;
  session.ui.cellsScroll = 4;
  session.ui.cellsScrollTarget = 4;
  session.ui.manualScroll = true;

  session.acceptSnapshot(nextSnapshot, { silent: true });
  assert.equal(session.ui.selectedRunId, 'run_new');
  assert.equal(session.ui.selectedNodeId, 'collect');
  assert.equal(session.ui.graphScroll, 0);
  assert.equal(session.ui.graphScrollTarget, 0);
  assert.equal(session.ui.cellsScroll, 0);
  assert.equal(session.ui.cellsScrollTarget, 0);
  assert.equal(session.ui.manualScroll, false);
  assert.equal(session.ui.follow, true, 'fresh follow keeps follow enabled');
  assert.equal(session.ui.followTarget?.runId, 'run_new');
  assert.equal(session.ui.foldedRunId, 'run_new');
  assert.deepEqual([...session.ui.folded], []);
  assert.deepEqual([...session.ui.foldedByRun.get('run_old')], ['old_node'], 'old run folds were parked');
  assert.equal(session.ui.foldedStationsRunId, 'run_new');
  assert.deepEqual([...session.ui.foldedStations], []);
  assert.deepEqual([...session.ui.foldedStationsByRun.get('run_old')], ['station:old']);
});

test('demo sessions never persist DAG fold preferences', async () => {
  const writes = [];
  const session = createViewerSession({
    statePath: '/tmp/demo-fold',
    loadViewStateFn: async (_path, sessionId) => ({ version: 1, sessionId, expanded: {} }),
    saveViewStateFn: async (_path, view) => { writes.push(structuredClone(view)); },
  });
  session.ui.follow = false;
  session.acceptSnapshot({
    version: 3, sessionId: 'demo-fold', mode: 'demo', connected: true,
    runs: [{ id: 'run', name: 'run', status: 'running', nodes: [{ id: 'n1', label: 'n1', state: 'running' }], edges: [] }],
    tasks: [],
  }, { silent: true });
  await session.syncViewState();
  session.setViewLayer('dag', { persist: false });
  session.ui.selectedNodeId = 'n1';
  session.ui.focus = 'graph';
  session.foldSelectedNode();
  await session.flushPendingWrites();
  assert.deepEqual(writes, []);
});

test('acceptSnapshot emits transition toasts through the shared state keys', () => {
  const session = createViewerSession();
  session.ui.follow = false;
  const base = {
    version: 3, mode: 'live', connected: true, sessionId: 'transition-toast',
    runs: [{
      id: 'run_toast', name: 'Toast run', status: 'running',
      nodes: [{ id: 'n1', label: 'Node one', state: 'running', task_id: 't1' }],
      edges: [],
    }],
    tasks: [{ id: 't1', description: 'Task one', status: 'running' }],
  };
  session.acceptSnapshot(normalizeSnapshot(base), { silent: true });
  assert.deepEqual(session.ui.toasts, []);
  const completed = normalizeSnapshot({
    ...base,
    runs: [{
      id: 'run_toast', name: 'Toast run', status: 'completed',
      nodes: [{ id: 'n1', label: 'Node one', state: 'completed', task_id: 't1' }],
      edges: [],
    }],
    tasks: [{ id: 't1', description: 'Task one', status: 'completed' }],
  });
  session.acceptSnapshot(completed);
  const texts = session.ui.toasts.map(toast => toast.text).join(' | ');
  assert.match(texts, /Node one/);
  assert.match(texts, /Task one/);
  assert.equal(session.ui.toasts.length, 2);
});

test('switcher node selection uses the shared layer and structural focus helper', () => {
  const snapshot = normalizeSnapshot({
    version: 3, sessionId: 'switcher-node-focus',
    runs: [{ id: 'run_a', status: 'running', nodes: [{ id: 'n1', label: 'n1', state: 'running' }], edges: [] }],
    tasks: [],
  });
  const item = switcherItems(snapshot, null).find(entry => entry.kind === 'node' && entry.id === 'n1');
  assert.ok(item);
  const cases = [
    [{ viewLayer: 'agent' }, 'duty', 'agents', undefined],
    [{ viewLayer: 'agent' }, 'investigation', 'agents', undefined],
    [{ viewLayer: 'dag' }, 'duty', 'cells', undefined],
    [{ viewLayer: 'dag' }, 'investigation', 'graph', undefined],
    [{ viewLayer: 'agent', expanded: true }, 'expanded', 'details', 'agents'],
    [{ viewLayer: 'dag', expanded: true }, 'expanded', 'details', 'graph'],
  ];
  for (const [overrides, structural, focus, lastFocus] of cases) {
    const ui = createViewerState(overrides);
    const result = applySwitcherSelection(ui, snapshot, item, {}, { structural });
    assert.equal(result.handled, true, `${JSON.stringify(overrides)}/${structural} handles the node`);
    assert.equal(ui.focus, focus, `${JSON.stringify(overrides)}/${structural} focus`);
    if (lastFocus) {
      assert.equal(ui.lastFocus, lastFocus, `${JSON.stringify(overrides)}/${structural} lastFocus`);
    }
  }
});
