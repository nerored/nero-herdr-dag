import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareNavigationTasks, standaloneTasks } from '../src/model.mjs';
import { navTasks } from '../src/render.mjs';
import {
  collapseTransition, completedItems, emptyViewState, expandTransition, foldedFromView, hiddenSnapshot,
  loadViewState, saveViewState, setExpanded, switcherItems, syncFoldedRun,
} from '../src/view-state.mjs';
import { createViewerSession } from '../src/viewer-session.mjs';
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

test('session perspective commands preserve navigation state and persist once', async () => {
  const saves = [];
  const session = createViewerSession({
    statePath: '/tmp/preferences', terminalWidth: () => 120,
    saveViewStateFn: async (_path, view) => { saves.push(view); },
  });
  session.acceptSnapshot({ version: 3, sessionId: 'perspective-session', mode: 'live', connected: true,
    runs: [{ id: 'run', name: 'run', status: 'running', nodes: [{ id: 'node', label: 'node', state: 'running' }], edges: [] }], tasks: [] }, { silent: true });
  await session.syncViewState();
  session.ui.selectedNodeId = 'node';
  session.ui.selectedTaskId = 'task';
  session.ui.graphFilter = 'running';
  session.ui.graphFocus = 'node';
  session.ui.follow = false;
  session.ui.manualScroll = true;
  session.setGraphPerspective('agent');
  await session.flushPendingWrites();
  assert.equal(session.ui.graphPerspective, 'agent');
  assert.equal(session.ui.selectedNodeId, 'node');
  assert.equal(session.ui.selectedTaskId, 'task');
  assert.equal(session.ui.graphFilter, 'running');
  assert.equal(session.ui.graphFocus, 'node');
  assert.equal(session.ui.follow, false);
  assert.equal(session.ui.manualScroll, true);
  assert.equal(saves.length, 1);
  assert.equal(saves[0].graphPerspective, 'agent');
});

test('hydration cannot overwrite a user toggle made before load completes', async () => {
  let release;
  const loaded = new Promise(resolve => { release = resolve; });
  const session = createViewerSession({
    statePath: '/tmp/preferences',
    loadViewStateFn: async () => loaded,
  });
  session.acceptSnapshot({ version: 3, sessionId: 'async-session', mode: 'live', connected: true,
    runs: [{ id: 'run', name: 'run', status: 'running', nodes: [], edges: [] }], tasks: [] }, { silent: true });
  const hydration = session.syncViewState();
  session.setGraphPerspective('agent', { persist: false });
  release({ version: 1, sessionId: 'async-session', expanded: {}, graphPerspective: 'task' });
  await hydration;
  assert.equal(session.ui.graphPerspective, 'agent');
});

test('graph layout cache identity changes with perspective', () => {
  const run = { id: 'run', nodes: [{ id: 'a' }], edges: [] };
  assert.notEqual(
    graphLayoutKey(run, 80, { perspective: 'task' }),
    graphLayoutKey(run, 80, { perspective: 'agent' }),
  );
});

test('session layout cache rebuilds when perspective switches', () => {
  const session = createViewerSession({ terminalWidth: () => 120, terminalHeight: () => 40 });
  session.acceptSnapshot({ version: 3, sessionId: 'layout-session', mode: 'live', connected: true,
    runs: [{ id: 'run', name: 'run', status: 'running', nodes: [{ id: 'node', label: 'node', state: 'running' }], edges: [] }], tasks: [] }, { silent: true });
  const before = session.graphLayoutInfo();
  session.setGraphPerspective('agent', { persist: false });
  const after = session.graphLayoutInfo();
  assert.notEqual(after.layout.key, before.layout.key);
  assert.match(after.layout.key, /\"agent\"/);
});

test('demo sessions and sessions without a state path never write preferences', async () => {
  const writes = [];
  const snapshot = { version: 3, sessionId: 'demo-session', mode: 'demo', connected: true,
    runs: [{ id: 'run', name: 'run', status: 'running', nodes: [], edges: [] }], tasks: [] };
  const demo = createViewerSession({
    statePath: '/tmp/demo-preferences',
    loadViewStateFn: async (_path, sessionId) => ({ version: 1, sessionId, expanded: {} }),
    saveViewStateFn: async () => writes.push('demo'),
  });
  demo.acceptSnapshot(snapshot, { silent: true });
  await demo.syncViewState();
  demo.setGraphPerspective('agent');
  const noPath = createViewerSession({ saveViewStateFn: async () => writes.push('no-path') });
  noPath.acceptSnapshot({ ...snapshot, mode: 'live', sessionId: 'live-session' }, { silent: true });
  noPath.setGraphPerspective('agent');
  await demo.flushPendingWrites();
  await noPath.flushPendingWrites();
  assert.deepEqual(writes, []);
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
  session.setGraphPerspective('agent');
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
  failed.setGraphPerspective('agent');
  await failed.flushPendingWrites();
  assert.match(failed.ui.toasts.at(-1)?.text ?? '', /view preferences/);
});

test('invalid session perspective is rejected and duty mode reports wide-only storage', () => {
  const session = createViewerSession({ terminalWidth: () => 80 });
  assert.equal(session.ui.graphPerspective, 'task');
  assert.equal(session.setGraphPerspective('bogus'), false);
  assert.equal(session.ui.graphPerspective, 'task');
  session.setGraphPerspective('agent', { persist: false });
  assert.equal(session.ui.graphPerspective, 'agent');
  assert.match(session.ui.toasts.at(-1)?.text ?? '', /graph view is stored/);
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
