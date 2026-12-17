import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findRunningTarget, normalizeSnapshot } from '../src/model.mjs';
import { width as textWidth } from '../src/text.mjs';
import {
  advanceRunSelection, collapseTransition, expandTransition, followTargetForRun, holdsPendingRun,
  newlyObservedRun, reconcileRunSelection,
} from '../src/view-state.mjs';
import {
  applyFocusRequest, applyHelpScroll, createViewer, createViewerState,
  dutyFocusForKey, focusForStructural, helpKeyAction, helpScrollForKey, nodeStateKey,
  scrollStepFor, taskStateKey, transitionChanges,
} from '../src/viewer.mjs';
import { t } from '../src/i18n.mjs';
import { GLOBAL_KEYMAP, resolveKey } from '../src/viewer-keymap.mjs';
import { selectionScrollTarget } from '../src/viewer-selection.mjs';
import { keyboardScrollTarget } from '../src/scroll.mjs';
import { buildAgentScene, buildGraphOverlay } from '../src/graph-scene.mjs';
import { focusSubgraph } from '../src/cockpit.mjs';
import { createViewerSession } from '../src/viewer-session.mjs';
import { attachFrame, buildViewModel } from '../src/view-model.mjs';
import { renderApp } from '../src/render.mjs';
import { themeFor } from './helpers.mjs';

const { palette, theme } = themeFor(0);

const at = minute => new Date(Date.UTC(2026, 10, 10, 10, minute)).toISOString();
const run = (id, createdAt, nodes) => ({
  id, name: id, status: 'running', createdAt, nodes, edges: [],
});
const node = (id, state) => ({ id, label: id, state });

const oldRun = run('run_old', at(0), [node('build', 'running')]);
const freshPending = run('run_new', at(5), [node('collect', 'pending')]);
const freshRunning = run('run_new', at(5), [node('collect', 'running')]);

const normalize = runs => normalizeSnapshot({ sessionId: 's', connected: true, runs, tasks: [] });
const idsOf = snapshot => new Set(snapshot.runs.map(item => item.id));

test('a freshly observed pending run is selected and held beside an old running run', () => {
  const previous = normalize([oldRun]);
  const previousIds = idsOf(previous);
  const next = normalize([oldRun, freshPending]);
  const advanced = advanceRunSelection(next.runs, {
    previousRunIds: idsOf(previous),
    hadRuns: true,
    follow: true,
    runIndex: previous.runs.findIndex(item => item.id === 'run_old'),
    selectedRunId: 'run_old',
    followTarget: { kind: 'node', runId: 'run_old', nodeId: 'build' },
  });

  assert.equal(advanced.fresh.id, 'run_new');
  assert.equal(next.runs[advanced.index].id, 'run_new');
  assert.equal(advanced.selectedRunId, 'run_new');
  assert.deepEqual(advanced.followTarget, { kind: 'run', runId: 'run_new' });
  assert.equal(holdsPendingRun(advanced.followTarget, next.runs[advanced.index]), true);
  assert.ok(previousIds.has('run_old'));
});

test('the held run upgrades to its running node once it starts', () => {
  const previous = normalize([oldRun, freshPending]);
  const next = normalize([oldRun, freshRunning]);
  const advanced = advanceRunSelection(next.runs, {
    previousRunIds: idsOf(previous),
    hadRuns: true,
    follow: true,
    runIndex: 0,
    selectedRunId: 'run_new',
    followTarget: { kind: 'run', runId: 'run_new' },
  });

  const current = next.runs[advanced.index];
  assert.equal(current.id, 'run_new');
  assert.equal(advanced.fresh, undefined);
  assert.equal(holdsPendingRun(advanced.followTarget, current), false);
  const upgraded = followTargetForRun(current);
  assert.equal(upgraded.kind, 'node');
  assert.equal(upgraded.nodeId, 'collect');
  const target = findRunningTarget(next, upgraded);
  assert.equal(target.runId, 'run_new');
  assert.equal(target.nodeId, 'collect');
});

test('an explicit pinned selection is preserved when a newer run appears', () => {
  const runA = run('run_a', at(0), [node('a', 'running')]);
  const runB = run('run_b', at(5), [node('b', 'running')]);
  const runC = run('run_c', at(9), [node('c', 'running')]);
  const previous = normalize([runA, runB]);
  const next = normalize([runA, runB, runC]);
  const pinned = advanceRunSelection(next.runs, {
    previousRunIds: idsOf(previous),
    hadRuns: true,
    follow: true,
    pinned: true,
    runIndex: previous.runs.findIndex(item => item.id === 'run_a'),
    selectedRunId: 'run_a',
  });

  assert.equal(pinned.fresh, undefined);
  assert.equal(pinned.selectedRunId, 'run_a');
  assert.equal(next.runs[pinned.index].id, 'run_a');

  const following = advanceRunSelection(next.runs, {
    previousRunIds: idsOf(previous),
    hadRuns: true,
    follow: true,
    runIndex: previous.runs.findIndex(item => item.id === 'run_a'),
    selectedRunId: 'run_a',
  });
  assert.equal(following.selectedRunId, 'run_c');
  assert.equal(following.fresh.id, 'run_c');
});

test('first load does not treat existing runs as fresh', () => {
  const first = normalize([oldRun]);
  const advanced = advanceRunSelection(first.runs, {
    previousRunIds: new Set(),
    hadRuns: false,
    follow: true,
    runIndex: 0,
  });
  assert.equal(advanced.fresh, undefined);
  assert.equal(advanced.index, 0);
  assert.equal(advanced.selectedRunId, 'run_old');
});

test('selection remaps by identity and clamps when the id disappears', () => {
  const runs = [
    { id: 'a', nodes: [] },
    { id: 'b', nodes: [] },
    { id: 'c', nodes: [] },
  ];
  assert.deepEqual(reconcileRunSelection(runs, { runIndex: 1, selectedRunId: 'c' }), {
    index: 2, selectedRunId: 'c',
  });
  assert.deepEqual(reconcileRunSelection(runs, { runIndex: 2, selectedRunId: 'gone' }), {
    index: 2, selectedRunId: 'c',
  });
  assert.deepEqual(reconcileRunSelection(runs, { runIndex: 99, selectedRunId: undefined }), {
    index: 2, selectedRunId: 'c',
  });
});

test('fresh-run detection is a set difference and follow targets track run state', () => {
  const snapshot = normalize([oldRun, freshPending]);
  assert.equal(newlyObservedRun(snapshot.runs, new Set(['run_old']))?.id, 'run_new');
  assert.equal(newlyObservedRun(snapshot.runs, new Set(['run_old', 'run_new'])), undefined);

  const pending = snapshot.runs.find(item => item.id === 'run_new');
  assert.deepEqual(followTargetForRun(pending), { kind: 'run', runId: 'run_new' });
  assert.equal(holdsPendingRun(followTargetForRun(pending), pending), true);
  assert.equal(holdsPendingRun({ kind: 'run', runId: 'run_old' }, pending), false);
  assert.deepEqual(followTargetForRun(snapshot.runs.find(item => item.id === 'run_old')), {
    kind: 'node', runId: 'run_old', nodeId: 'build', taskId: undefined,
  });
});

// --- phase 3 regressions (ui-viewer-a) -------------------------------------

const makeFocusViewer = async ({ columns = 140, rows = 42 } = {}) => {
  const writes = [];
  const viewer = await createViewer(
    { noColor: true, noMotion: true, fps: 10 },
    {
      loadConfig: async () => ({ language: 'en' }),
      loadOmoTheme: async () => 'system',
      loadOmoAppearance: async () => ({}),
      columns,
      rows,
      write: text => writes.push(text),
    },
  );
  viewer.ui.follow = false;
  viewer.writes = writes;
  return viewer;
};

const focusSnapshot = () => normalizeSnapshot({
  version: 2, sessionId: 's', connected: true,
  runs: [run('run_a', at(0), [node('n0', 'running'), node('n1', 'pending'), node('n2', 'pending')])],
  tasks: [],
});

test('first-seen nodes and tasks are a baseline, not transitions', () => {
  const previous = new Map([['run_old:build', 'running'], ['task:st_old', 'running']]);
  const baseline = normalizeSnapshot({
    version: 2, sessionId: 's', connected: true,
    runs: [run('run_new', at(5), [node('collect', 'completed'), node('other', 'failed')])],
    tasks: [{ id: 'st_new', description: 'Imported task', status: 'completed' }],
  });
  assert.deepEqual(transitionChanges(new Map(), baseline), []);
  assert.deepEqual(transitionChanges(previous, baseline), []);

  const changed = normalizeSnapshot({
    version: 2, sessionId: 's', connected: true,
    runs: [run('run_old', at(0), [node('build', 'completed')])],
    tasks: [{ id: 'st_old', description: 'Old task', status: 'failed' }],
  });
  const transitions = transitionChanges(previous, changed);
  assert.deepEqual(transitions.map(change => [change.key, change.state]), [
    ['run_old:build', 'completed'],
    ['task:st_old', 'failed'],
  ]);
});

test('Help scroll accepts application-cursor sequences and key names', () => {
  const viewport = 5;
  const metrics = { viewport, rows: 22 };
  assert.equal(helpScrollForKey('\x1bOB', { name: 'down' }, metrics), 1);
  assert.equal(helpScrollForKey('\x1bOA', { name: 'up' }, metrics), -1);
  assert.equal(helpScrollForKey('\x1bOH', { name: 'home' }, metrics), -17);
  assert.equal(helpScrollForKey('\x1bOF', { name: 'end' }, metrics), 17);
  assert.equal(helpScrollForKey('x', { name: 'pagedown' }, metrics), 4);
  assert.equal(helpKeyAction('\x1bOB', { name: 'down' }, metrics), 'scroll');
  assert.equal(helpKeyAction('x', { name: 'up' }, metrics), 'scroll');
});

test('focus falls back when the requested region is not painted', () => {
  const unpaintedDuty = { runs: { viewportH: 0 }, cells: { viewportH: 0 }, details: { viewportH: 10 } };
  assert.equal(focusForStructural('runs', 'duty', unpaintedDuty), 'details');
  assert.equal(focusForStructural('cells', 'duty', unpaintedDuty), 'details');
  assert.equal(focusForStructural('runs', 'duty'), 'runs');

  const hiddenTasks = { tasks: { viewportH: 0 }, graph: { viewportH: 10 }, details: { viewportH: 10 } };
  assert.equal(focusForStructural('tasks', 'investigation', hiddenTasks), 'graph');
  assert.equal(focusForStructural('tasks', 'investigation', {
    tasks: { viewportH: 3 }, graph: { viewportH: 10 },
  }), 'tasks');

  const ui = createViewerState({ focus: 'runs' });
  applyFocusRequest(ui, 'runs', 'duty', unpaintedDuty);
  assert.equal(ui.focus, 'details');
});

test('agent selection scroll resolves canonical nodes through station boxes', () => {
  const layout = {
    perspective: 'agent',
    height: 30,
    nodeToStation: new Map([['n1', 'station:alpha']]),
    boxes: new Map([
      ['station:alpha', { x: 0, y: 18, w: 22, h: 8 }],
    ]),
  };
  const ui = createViewerState({
    selectedNodeId: 'n1',
    selectedTaskId: 't1',
    manualScroll: false,
  });
  assert.equal(selectionScrollTarget(ui, { connected: true }, layout, 10), 17);
});

test('agent n/N steps painted critical-filter station display, not the station primary', () => {
  const criticalRun = {
    id: 'agent-critical', name: 'agent critical', status: 'running', createdAt: at(0),
    nodes: [
      { id: 'a1', label: 'a1', state: 'running', agent: 'alpha', task_id: 'ta1' },
      { id: 'b1', label: 'b1', state: 'running', agent: 'beta', task_id: 'tb1' },
      { id: 'b2', label: 'b2', state: 'completed', agent: 'beta', task_id: 'tb2', startedAt: at(1), completedAt: at(9) },
    ],
    edges: [{ from: 'a1', to: 'b2' }],
  };
  const session = createViewerSession({ terminalWidth: () => 140, terminalHeight: () => 42 });
  session.acceptSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'focus-critical',
    provenance: { origin: 'controller', capturedAt: new Date().toISOString() },
    runs: [criticalRun],
    tasks: [
      { id: 'ta1', description: 'A1', status: 'running' },
      { id: 'tb1', description: 'B1', status: 'running' },
      { id: 'tb2', description: 'B2', status: 'completed' },
    ],
  }, { silent: true });
  session.ui.graphFilter = 'critical';
  session.ui.selectedNodeId = 'a1';
  session.ui.selectedTaskId = 'ta1';
  session.ui.follow = false;
  const paintedRun = session.snapshot.runs[0];
  const vm = buildViewModel({ ...session.snapshot, runs: [paintedRun] }, session.ui);
  const frame = renderApp(vm, {
    width: 140, height: 42, time: 0, now: Date.UTC(2026, 11, 15, 12, 0, 0), palette, theme,
  });
  attachFrame(vm, frame);
  const betaKey = JSON.stringify(['agent', 'beta']);
  const betaRect = frame.hitboxes.stations.get(betaKey);
  assert.ok(betaRect);
  assert.equal(betaRect.nodeId, 'b2', 'painted critical station displays the critical non-primary member');
  session.vm.frame = { graph: { layout: frame.graph.layout }, run: paintedRun };
  session.stepGraphNode(1);
  assert.equal(session.ui.selectedNodeId, betaRect.nodeId, 'n steps to the painted station node');
});

test('agent session render and navigation stay inside focused subgraph', () => {
  const run = {
    id: 'agent-filter',
    nodes: [
      { id: 'a', agent: 'alpha', state: 'failed', task_id: 'ta' },
      { id: 'b', agent: 'beta', state: 'running', task_id: 'tb' },
      { id: 'c', agent: 'gamma', state: 'pending', task_id: 'tc' },
      { id: 'd', agent: 'delta', state: 'pending', task_id: 'td' },
    ],
    edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'd' }],
  };
  const focused = focusSubgraph(run, 'b');
  assert.deepEqual(focused.nodes.map(node => node.id), ['a', 'b', 'c']);
  const session = createViewerSession({ terminalWidth: () => 140, terminalHeight: () => 42 });
  session.acceptSnapshot({ version: 3, mode: 'live', connected: true, sessionId: 'focus-agent', runs: [run], tasks: [
    { id: 'ta', description: 'A', status: 'failed' }, { id: 'tb', description: 'B', status: 'running' }, { id: 'tc', description: 'C', status: 'pending' }, { id: 'td', description: 'D', status: 'pending' },
  ] }, { silent: true });
  session.ui.selectedNodeId = 'b'; session.ui.selectedTaskId = 'tb'; session.ui.graphFocus = 'b'; session.ui.graphFilter = 'failed';
  const focusedRun = focusSubgraph(run, 'b');
  const focusedVm = buildViewModel({ ...session.snapshot, runs: [focusedRun] }, session.ui);
  const frame = renderApp(focusedVm, { width: 140, height: 42, time: 0, now: 1_000_000, palette, theme });
  attachFrame(focusedVm, frame);
  assert.equal(frame.graph.layout.stationOrder.includes(JSON.stringify(['agent', 'delta'])), false);
  assert.equal(frame.graph.layout.nodeToStation.has('d'), false);
  const info = session.graphLayoutInfo();
  session.vm.frame = { graph: { layout: frame.graph.layout }, run: focusedRun };
  assert.deepEqual(focusSubgraph(session.snapshot.runs[0], session.ui.graphFocus).nodes.map(node => node.id), ['a', 'b', 'c']);
  assert.equal(frame.hitboxes.stations.has(JSON.stringify(['agent', 'delta'])), false);
  assert.deepEqual(focused.nodes.map(node => node.id), ['a', 'b', 'c']);
  const scene = buildAgentScene(focused);
  const overlay = buildGraphOverlay(scene, { selectedNodeId: 'b', selectedTaskId: 'tb', graphFilter: 'failed' });
  assert.equal(overlay.selectedStationKey, scene.stations.find(s => s.agent === 'beta').key);
  assert.equal(overlay.matchCounts.get(overlay.selectedStationKey).matched, 0);
  session.vm.frame = { ...session.vm.frame, graph: { layout: { ...info.layout, boxes: new Map([...info.layout.boxes].map(([key, box]) => [key, { ...box, node: undefined }])) } } };
  session.ui.selectedNodeId = 'c';
  session.stepGraphNode(1);
  assert.equal(session.ui.selectedNodeId, 'a');
});

test('a duty focus key does not stick to an unpainted RUNS pane', async () => {
  const viewer = await makeFocusViewer({ columns: 54, rows: 16 });
  viewer.acceptSnapshot(focusSnapshot(), { silent: true });
  viewer.draw();
  assert.equal(viewer.lastRender.scroll.runs.viewportH, 0);

  viewer.handleKey('1', { sequence: '1', name: '1' });

  assert.equal(viewer.ui.focus, 'details');
});

test('the wheel scrolls Help while the overlay is open', async () => {
  const viewer = await makeFocusViewer({ columns: 80, rows: 20 });
  viewer.acceptSnapshot(focusSnapshot(), { silent: true });
  viewer.draw();
  viewer.handleKey('?', { sequence: '?', name: '?' });
  viewer.draw();
  assert.equal(viewer.ui.help, true);
  assert.equal(viewer.ui.helpScroll, 0);

  viewer.onMouseEvent({ button: 65, x: 5, y: 5, release: false });

  assert.equal(viewer.ui.help, true, 'wheel never closes Help');
  assert.equal(viewer.ui.helpScroll, 12);
  assert.equal(Object.hasOwn(viewer.ui, 'helpScrollTarget'), false);

  viewer.onMouseEvent({ button: 64, x: 5, y: 5, release: false });
  assert.equal(viewer.ui.helpScroll, 0);
});

test('production scrollbar track and thumb interactions preserve selection and focus', async () => {
  const runs = Array.from({ length: 60 }, (_, index) => ({
    id: `run-${index}`, name: `Run ${index}`, status: 'completed',
    createdAt: at(index), nodes: [{ id: `node-${index}`, label: `Node ${index}`, state: 'completed' }], edges: [],
  }));
  const tasks = runs.map((item, index) => ({ id: `task-${index}`, description: `Task ${index}`, status: 'completed' }));
  const viewer = await createViewer(
    { noColor: true, noMotion: true, fps: 10 },
    { loadConfig: async () => ({ language: 'en' }), loadOmoTheme: async () => 'system',
      loadOmoAppearance: async () => ({}), columns: 140, rows: 42, write: () => {} },
  );
  viewer.ui.follow = false;
  viewer.acceptSnapshot(normalizeSnapshot({ version: 3, mode: 'live', connected: true, sessionId: 'scrollbar-prod', runs, tasks }), { silent: true });
  viewer.draw();
  const beforeSelection = { runIndex: viewer.ui.runIndex, focus: viewer.ui.focus };
  const bar = viewer.lastRender.scroll.runs.bar;
  assert.ok(bar, 'RUNS scrollbar is rendered');
  const initialTarget = viewer.ui.runsScrollTarget;
  const initialRendered = viewer.lastRender.scroll.runs.offset;
  viewer.onMouseEvent({ button: 0, x: bar.x, y: bar.y + bar.thumbH + 1, release: false });
  assert.ok(viewer.ui.runsScrollTarget > initialTarget, 'track click increases target offset');
  for (let frame = 0; frame < 20; frame += 1) viewer.draw();
  assert.ok(viewer.lastRender.scroll.runs.offset > initialRendered, 'track click changes rendered offset');
  const dragged = viewer.lastRender.scroll.runs.bar;
  viewer.ui.runsScrollTarget = viewer.lastRender.scroll.runs.offset;
  const grabY = dragged.thumbTop + Math.floor(dragged.thumbH / 2);
  viewer.onMouseEvent({ button: 0, x: dragged.x, y: grabY, release: false });
  const start = viewer.ui.runsScrollTarget;
  viewer.onMouseEvent({ button: 32, x: dragged.x, y: grabY, release: false });
  assert.equal(viewer.ui.runsScrollTarget, start, 'thumb zero-delta preserves target');
  viewer.onMouseEvent({ button: 32, x: dragged.x, y: Math.min(dragged.y + dragged.h - 1, dragged.thumbTop + dragged.thumbH + 4), release: false });
  const moved = viewer.ui.runsScrollTarget;
  assert.ok(moved > start, 'thumb motion down increases target proportionally');
  viewer.onMouseEvent({ button: 0, x: dragged.x, y: dragged.thumbTop + dragged.thumbH + 4, release: true });
  const released = viewer.ui.runsScrollTarget;
  viewer.onMouseEvent({ button: 32, x: dragged.x, y: dragged.thumbTop + 20, release: false });
  assert.equal(viewer.ui.runsScrollTarget, released, 'motion after release does not drag');
  assert.deepEqual({ runIndex: viewer.ui.runIndex, focus: viewer.ui.focus }, beforeSelection);

  viewer.ui.focus = 'details';
  viewer.draw();
  const detailsBar = viewer.lastRender.scroll.details.bar;
  if (detailsBar && detailsBar.thumbH > 1) {
    const detailsStart = viewer.ui.detailsScrollTarget;
    viewer.onMouseEvent({ button: 0, x: detailsBar.x, y: detailsBar.thumbTop + 1, release: false });
    viewer.onMouseEvent({ button: 32, x: detailsBar.x, y: detailsBar.thumbTop + 1, release: false });
    assert.equal(viewer.ui.detailsScrollTarget, detailsStart, 'tall details thumb zero-delta does not jump');
  }
});

test('production modal wheel ownership isolates the background and tour clicks', async () => {
  const viewer = await createViewer(
    { noColor: true, noMotion: true, fps: 10 },
    { loadConfig: async () => ({ language: 'en' }), loadOmoTheme: async () => 'system',
      loadOmoAppearance: async () => ({}), columns: 140, rows: 42, write: () => {} },
  );
  viewer.ui.follow = false;
  viewer.acceptSnapshot(normalizeSnapshot({ version: 3, mode: 'live', connected: true, sessionId: 'modal-prod', runs: Array.from({ length: 16 }, (_, i) => ({
    id: `run-${i}`, name: `Run ${i}`, status: 'completed', createdAt: at(i), nodes: [], edges: [],
  })), tasks: [] }), { silent: true });
  viewer.draw();
  const background = { x: viewer.lastRender.layout.details.x + 1, y: viewer.lastRender.layout.details.y + 2 };
  const selected = { node: viewer.ui.selectedNodeId, task: viewer.ui.selectedTaskId, focus: viewer.ui.focus };
  const initial = { target: viewer.ui.runsScrollTarget, offset: viewer.lastRender.scroll.runs.offset,
    thumb: viewer.lastRender.scroll.runs.bar?.thumbTop };
  for (const open of [
    () => { viewer.ui.palette = true; },
    () => { viewer.ui.tour = 1; },
    () => { viewer.ui.help = true; },
    () => { viewer.ui.settingsMenu = true; },
    () => { viewer.openSwitcher(); },
  ]) {
    viewer.ui.palette = false; viewer.ui.tour = 0; viewer.ui.help = false; viewer.ui.settingsMenu = false; viewer.ui.switcher = null;
    open(); viewer.draw();
    const modalFrame = viewer.lastRender;
    viewer.onMouseEvent({ button: 65, ...background, release: false });
    assert.equal(viewer.ui.runsScrollTarget, initial.target);
    assert.equal(viewer.lastRender.scroll.runs.offset, initial.offset);
    assert.equal(viewer.lastRender.scroll.runs.bar?.thumbTop, initial.thumb);
    assert.deepEqual({ node: viewer.ui.selectedNodeId, task: viewer.ui.selectedTaskId, focus: viewer.ui.focus }, selected);
    if (viewer.ui.switcher) assert.ok(viewer.ui.switcher.activeKey, 'switcher wheel keeps a real selection');
    if (viewer.ui.help) assert.ok(viewer.ui.helpScroll > 0, 'Help wheel scrolls Help only');
    assert.ok(viewer.ui.palette || viewer.ui.tour || viewer.ui.help || viewer.ui.settingsMenu || viewer.ui.switcher);
  }
  viewer.ui.switcher = null;
  viewer.ui.palette = false; viewer.ui.help = false; viewer.ui.settingsMenu = false; viewer.ui.tour = 1; viewer.draw();
  const panel = viewer.lastRender.hitboxes.tourPanel;
  viewer.onMouseEvent({ button: 0, x: panel.x, y: panel.y, release: false });
  assert.equal(viewer.ui.tour, 1, 'tour panel consumes background click');
  assert.deepEqual({ node: viewer.ui.selectedNodeId, task: viewer.ui.selectedTaskId, focus: viewer.ui.focus }, selected);
  viewer.onMouseEvent({ button: 0, x: 1, y: viewer.lastRender.layout.details.y, release: false });
  assert.equal(viewer.ui.tour, 0, 'tour backdrop closes without selecting background');
  assert.deepEqual({ node: viewer.ui.selectedNodeId, task: viewer.ui.selectedTaskId, focus: viewer.ui.focus }, selected);
});

test('production DECCKM sequences and close helper reach viewer paths', async () => {
  let writes = 0;
  const viewer = await createViewer(
    { noColor: true, noMotion: true, fps: 10 },
    { loadConfig: async () => ({ language: 'en' }), loadOmoTheme: async () => 'system',
      loadOmoAppearance: async () => ({}), columns: 140, rows: 42, write: () => { writes += 1; } },
  );
  viewer.ui.follow = false;
  viewer.acceptSnapshot(normalizeSnapshot({ version: 3, mode: 'live', connected: true, sessionId: 'decckm-prod', runs: [
    { id: 'run', name: 'Run', status: 'running', createdAt: at(0), nodes: [], edges: [] },
    { id: 'run-2', name: 'Run 2', status: 'completed', createdAt: at(1), nodes: [], edges: [] },
  ], tasks: [] }), { silent: true });
  viewer.draw();
  viewer.ui.focus = 'details';
  viewer.ui.detailsScrollTarget = 0;
  viewer.handleKey('\x1bOB', { sequence: '\x1bOB', name: 'down' });
  assert.ok(viewer.ui.detailsScrollTarget > 0, 'DECCKM down changes details target');
  viewer.handleKey('\x1b[A', { sequence: '\x1b[A', name: 'up' });
  assert.equal(viewer.ui.detailsScrollTarget, 0, 'CSI up reverses details target');
  viewer.handleKey('\x1b[B', { sequence: '\x1b[B', name: 'down' });
  assert.ok(viewer.ui.detailsScrollTarget > 0, 'CSI down changes details target');
  viewer.ui.settingsMenu = true;
  const index = viewer.ui.settingsIndex;
  viewer.handleKey('\x1bOC', { sequence: '\x1bOC', name: 'right' });
  assert.equal(viewer.ui.settingsIndex, (index + 1) % 3);
  viewer.handleKey('\x1bOD', { sequence: '\x1bOD', name: 'left' });
  assert.equal(viewer.ui.settingsIndex, index);
  viewer.handleKey('right', { name: 'right' });
  assert.equal(viewer.ui.settingsIndex, (index + 1) % 3, 'pressed.name fallback cycles settings');
  viewer.ui.settingsMenu = false;
  viewer.ui.runIndex = 0;
  viewer.ui.selectedRunId = 'run';
  viewer.handleKey('\x1bOC', { sequence: '\x1bOC', name: 'right' });
  assert.equal(viewer.ui.runIndex, 1);
  assert.equal(viewer.ui.selectedRunId, 'run-2');
  viewer.handleKey('\x1bOD', { sequence: '\x1bOD', name: 'left' });
  assert.equal(viewer.ui.runIndex, 0);
  viewer.handleKey('right', { name: 'right' });
  assert.equal(viewer.ui.runIndex, 1, 'pressed.name fallback switches runs');
  assert.equal(keyboardScrollTarget('\x1bOB', 'details', { maxScroll: 10 }).delta, 1);
  assert.equal(keyboardScrollTarget('\x1bOA', 'details', { maxScroll: 10 }).delta, -1);
  assert.equal(keyboardScrollTarget('\x1b[6~', 'details', { pageSize: 4 }).delta, 4);
  viewer.ui.help = true;
  viewer.ui.helpScroll = 3;
  const beforeCloseWrites = writes;
  viewer.handleKey('s', { sequence: 's', name: 's' });
  assert.equal(viewer.ui.help, true, 's is not a Help close key');
  viewer.handleKey('\x1b', { sequence: '\x1b', name: 'escape' });
  assert.equal(viewer.ui.help, false, 'early Esc closes Help through helper');
  assert.ok(writes > beforeCloseWrites, 'early Esc redraws through close helper');
  viewer.ui.settingsMenu = true;
  const settingsWrites = writes;
  viewer.handleKey('s', { sequence: 's', name: 's' });
  assert.equal(viewer.ui.settingsMenu, false, 'direct s closes Settings through helper');
  assert.ok(writes > settingsWrites, 'settings close redraws');
  viewer.ui.help = true;
  viewer.draw();
  const helpBackdrop = viewer.lastRender.hitboxes.helpPanel;
  viewer.onMouseEvent({ button: 0, x: helpBackdrop.x - 1, y: helpBackdrop.y - 1, release: false });
  assert.equal(viewer.ui.help, false, 'Help backdrop closes through helper');
  viewer.ui.settingsMenu = true;
  viewer.draw();
  viewer.onMouseEvent({ button: 0, x: 1, y: viewer.lastRender.layout.details.y, release: false });
  assert.equal(viewer.ui.settingsMenu, false, 'Settings backdrop closes through helper');
});

test('help scroll is immediate and has no write-only target', () => {
  const state = createViewerState();
  assert.equal(Object.hasOwn(state, 'helpScrollTarget'), false);
  assert.equal(applyHelpScroll(state, 'j', {}, { viewport: 5, rows: 22 }), true);
  assert.equal(state.helpScroll, 1);
  assert.equal(Object.hasOwn(state, 'helpScrollTarget'), false);
});

test('--once uses the documented frame while watch mode follows the pane', async () => {
  const frame = async (options, { columns, rows }) => {
    const writes = [];
    const viewer = await createViewer(
      { noColor: true, noMotion: true, ...options },
      {
        loadConfig: async () => ({ language: 'en' }),
        loadOmoTheme: async () => 'system',
        loadOmoAppearance: async () => ({}),
        columns,
        rows,
        write: text => writes.push(text),
      },
    );
    viewer.ui.follow = false;
    viewer.acceptSnapshot(focusSnapshot(), { silent: true });
    viewer.draw();
    return viewer.lastRender.text.split('\n');
  };

  const onceDefault = await frame({ once: true }, { columns: 54, rows: 20 });
  assert.equal(textWidth(onceDefault[0]), 120);
  assert.equal(onceDefault.length, 40);

  const onceSized = await frame({ once: true, width: 54, height: 20 }, { columns: 120, rows: 40 });
  assert.equal(textWidth(onceSized[0]), 54);
  assert.equal(onceSized.length, 20);

  // --width widens only the --once frame; watch mode keeps the pane width.
  const watch = await frame({ width: 40 }, { columns: 100, rows: 30 });
  assert.equal(textWidth(watch[0]), 100);
});

test('Agent and DAG focus contracts are layer-aware at wide and narrow widths', () => {
  const info = {
    runs: { viewportH: 3, maxScroll: 6 },
    agents: { viewportH: 4, maxScroll: 8 },
    agentTasks: { viewportH: 4, maxScroll: 5 },
    cells: { viewportH: 3, maxScroll: 2 },
    tasks: { viewportH: 4, maxScroll: 4 },
    graph: { viewportH: 10, maxScroll: 20 },
    details: { viewportH: 8, maxScroll: 10 },
  };
  for (const structural of ['duty', 'investigation']) {
    assert.equal(focusForStructural('runs', structural, info, { viewLayer: 'agent' }), 'runs');
    assert.equal(focusForStructural('agents', structural, info, { viewLayer: 'agent' }), 'agents');
    assert.equal(focusForStructural('tasks', structural, info, { viewLayer: 'agent' }), 'tasks');
    assert.equal(focusForStructural('details', structural, info, { viewLayer: 'agent' }), 'details');
    assert.equal(focusForStructural('graph', structural, info, { viewLayer: 'agent' }), 'agents');
    assert.equal(focusForStructural('cells', structural, info, { viewLayer: 'agent' }), 'agents');
    assert.equal(focusForStructural(undefined, structural, info, { viewLayer: 'agent' }), 'agents');
    assert.equal(focusForStructural('tasks', structural, { ...info, agentTasks: { viewportH: 0 } }, { viewLayer: 'agent' }), 'details');
  }
  assert.equal(focusForStructural('runs', 'investigation', info, { viewLayer: 'dag' }), 'tasks');
  assert.equal(focusForStructural('cells', 'investigation', info, { viewLayer: 'dag' }), 'graph');
  assert.equal(focusForStructural('tasks', 'investigation', info, { viewLayer: 'dag' }), 'tasks');
  assert.equal(focusForStructural('details', 'investigation', info, { viewLayer: 'dag' }), 'details');
  assert.equal(focusForStructural('graph', 'investigation', info, { viewLayer: 'dag' }), 'graph');
  assert.equal(focusForStructural('runs', 'duty', info, { viewLayer: 'dag' }), 'runs');
  assert.equal(focusForStructural('cells', 'duty', info, { viewLayer: 'dag' }), 'cells');
  assert.equal(focusForStructural('tasks', 'duty', info, { viewLayer: 'dag' }), 'tasks');
  assert.equal(focusForStructural('details', 'duty', info, { viewLayer: 'dag' }), 'details');
  assert.equal(focusForStructural('agents', 'duty', info, { viewLayer: 'dag' }), 'details');

  const legacy = createViewerState({ focus: 'graph' });
  assert.equal(legacy.focus, 'agents', 'legacy focus normalizes through the Agent contract');
  const dagState = createViewerState({ viewLayer: 'dag', focus: 'agents' });
  assert.equal(dagState.focus, 'graph', 'DAG state normalizes a legacy agents focus');

  assert.deepEqual(
    expandTransition({ focus: 'agents', lastFocus: 'agents', expanded: false, viewLayer: 'agent' }),
    { expanded: true, focus: 'details', lastFocus: 'agents', returnFocus: 'agents', follow: false },
  );
  assert.deepEqual(
    collapseTransition({ expanded: true, returnFocus: 'agents', lastFocus: 'agents', viewLayer: 'agent' }),
    { expanded: false, focus: 'agents' },
  );
  assert.equal(expandTransition({ expanded: false, viewLayer: 'agent' }).returnFocus, 'agents');
});

test('dutyFocusForKey and GLOBAL_KEYMAP map keys per layer', () => {
  assert.deepEqual(
    ['1', '2', '3', '4'].map(key => dutyFocusForKey(key, { viewLayer: 'agent' })),
    ['runs', 'agents', 'tasks', 'details'],
  );
  assert.deepEqual(
    ['1', '2', '3', '4'].map(key => dutyFocusForKey(key)),
    ['runs', 'cells', 'details', 'tasks'],
  );
  assert.deepEqual(
    ['1', '2', '3', '4'].map(key => dutyFocusForKey(key, { viewLayer: 'dag' })),
    ['runs', 'cells', 'details', 'tasks'],
  );
  for (const [key, focus] of [['1', 'runs'], ['2', 'agents'], ['3', 'tasks'], ['4', 'details']]) {
    assert.deepEqual(
      resolveKey(GLOBAL_KEYMAP, key, undefined, { ui: { viewLayer: 'agent', focus: 'agents' }, context: {} }),
      { id: 'dutyFocus', value: { focus } },
    );
  }
  assert.deepEqual(
    resolveKey(GLOBAL_KEYMAP, '2', undefined, { ui: { viewLayer: 'dag', focus: 'graph' }, context: {} }),
    { id: 'dutyFocus', value: { focus: 'cells' } },
  );
  for (const focus of ['agents', 'tasks']) {
    assert.deepEqual(
      resolveKey(GLOBAL_KEYMAP, 'n', undefined, { ui: { viewLayer: 'agent', focus }, context: {} }),
      { id: 'stepNode', value: 1 },
    );
    assert.deepEqual(
      resolveKey(GLOBAL_KEYMAP, 'N', undefined, { ui: { viewLayer: 'agent', focus }, context: {} }),
      { id: 'stepNode', value: -1 },
    );
  }
  assert.equal(
    resolveKey(GLOBAL_KEYMAP, 'n', undefined, { ui: { viewLayer: 'dag', focus: 'tasks' }, context: {} })?.id,
    'keyboardScroll',
    'DAG focus tasks keeps the scroll fallback, not station/task stepping',
  );
  assert.equal(
    resolveKey(GLOBAL_KEYMAP, 'n', undefined, { ui: { viewLayer: 'dag', focus: 'graph' }, context: {} })?.id,
    'stepNode',
  );
});

test('viewer duty keys reach Agent and DAG regions at 70x24 and 111x40', async () => {
  const snapshot = normalizeSnapshot({
    version: 3, sessionId: 'keys', connected: true, mode: 'live',
    runs: [{
      id: 'run_a', name: 'run_a', status: 'running', createdAt: at(0),
      nodes: [
        { id: 'n0', label: 'alpha', state: 'running', agent: 'forge', task_id: 't0' },
        { id: 'n1', label: 'beta', state: 'pending', agent: 'probe', task_id: 't1' },
      ], edges: [],
    }],
    tasks: [
      { id: 't0', description: 'Task zero', status: 'running', agent: 'forge' },
      { id: 't1', description: 'Task one', status: 'pending', agent: 'probe' },
      { id: 'orphan', description: 'Orphan task', status: 'running' },
    ],
  });
  for (const [columns, rows] of [[70, 24], [111, 40]]) {
    const agentViewer = await makeFocusViewer({ columns, rows });
    agentViewer.ui.follow = false;
    agentViewer.acceptSnapshot(snapshot, { silent: true });
    agentViewer.draw();
    const expectedAgent = { 1: 'runs', 2: 'agents', 3: 'tasks', 4: 'details' };
    for (const key of ['1', '2', '3', '4']) {
      agentViewer.handleKey(key, { sequence: key, name: key });
      assert.equal(agentViewer.ui.focus, expectedAgent[key], `${columns}x${rows} Agent key ${key}`);
    }
    const dagViewer = await makeFocusViewer({ columns, rows });
    dagViewer.ui.follow = false;
    dagViewer.ui.viewLayer = 'dag';
    dagViewer.ui.focus = 'details';
    dagViewer.acceptSnapshot(snapshot, { silent: true });
    dagViewer.draw();
    const expectedDag = { 1: 'runs', 2: 'cells', 3: 'details', 4: 'tasks' };
    for (const key of ['1', '2', '3', '4']) {
      dagViewer.handleKey(key, { sequence: key, name: key });
      assert.equal(dagViewer.ui.focus, expectedDag[key], `${columns}x${rows} DAG key ${key}`);
    }
  }
});

test('viewer instances never share navigation state', async () => {
  const fresh = createViewerState();
  fresh.selectedNodeId = 'mutated';
  fresh.folded.add('node');
  assert.equal(createViewerState().selectedNodeId, undefined);
  assert.equal(createViewerState().folded.size, 0);

  const first = await makeFocusViewer({ columns: 54, rows: 24 });
  const second = await makeFocusViewer({ columns: 54, rows: 24 });
  first.acceptSnapshot(focusSnapshot(), { silent: true });
  second.acceptSnapshot(normalizeSnapshot({
    version: 2, sessionId: 's', connected: true,
    runs: [run('run_b', at(9), [node('m0', 'running')])], tasks: [],
  }), { silent: true });

  assert.notEqual(first.ui, second.ui);
  assert.notEqual(first.snapshot, second.snapshot);
  first.handleKey('?', { sequence: '?', name: '?' });
  assert.equal(first.ui.help, true);
  assert.equal(second.ui.help, false);
  assert.equal(second.ui.selectedNodeId, 'm0');
});

test('transition key helpers and scrollStepFor are the single shared rules', () => {
  assert.equal(nodeStateKey('run_old', 'build'), 'run_old:build');
  assert.equal(taskStateKey('st_old'), 'task:st_old');
  const previous = new Map([
    [nodeStateKey('run_old', 'build'), 'running'],
    [taskStateKey('st_old'), 'running'],
  ]);
  const changed = normalizeSnapshot({
    version: 2, sessionId: 's', connected: true,
    runs: [run('run_old', at(0), [node('build', 'completed')])],
    tasks: [{ id: 'st_old', description: 'Old task', status: 'failed' }],
  });
  const transitions = transitionChanges(previous, changed);
  assert.deepEqual(transitions.map(change => change.key), [
    nodeStateKey('run_old', 'build'), taskStateKey('st_old'),
  ]);

  assert.equal(scrollStepFor('graph', { viewportH: 10 }, 5), 6);
  assert.equal(scrollStepFor('agents', { viewportH: 4 }, 5), 2);
  assert.equal(scrollStepFor('tasks', { viewportH: 9 }, 5), 4);
  assert.equal(scrollStepFor('details', { viewportH: 1 }, 5), 1);
  assert.equal(scrollStepFor('tasks', undefined, 7), 7);
  assert.equal(scrollStepFor('graph', { viewportH: NaN }, 9), 9);
});

test('tiny frames normalize to duty for compatibility, keyboard scroll, and verbose guards', () => {
  const session = createViewerSession({ terminalWidth: () => 70, terminalHeight: () => 18 });
  session.ui.follow = false;
  const snapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'tiny-frame',
    runs: [{
      id: 'run', name: 'run', status: 'running',
      nodes: [{ id: 'n1', label: 'n1', state: 'running', task_id: 'linked' }],
      edges: [],
    }],
    tasks: [
      { id: 'linked', description: 'Linked', status: 'running' },
      { id: 'orphan', description: 'Orphan', status: 'running' },
    ],
  });
  session.acceptSnapshot(snapshot, { silent: true });
  const scroll = {
    tasks: { viewportH: 2, maxScroll: 4 },
    details: { viewportH: 10, maxScroll: 20 },
    agentTasks: { viewportH: 2, maxScroll: 4 },
  };
  session.vm.frame = { layout: { layer: 'agent', layout: 'tiny' }, scroll };

  const compatible = session.frameCompatibility('agent', 'duty');
  assert.equal(compatible.layer, 'agent');
  assert.equal(compatible.structural, 'duty');
  assert.equal(compatible.focusScroll, scroll);
  assert.equal(session.frameCompatibility('dag', 'duty').focusScroll, undefined);
  assert.equal(session.frameCompatibility('agent', 'investigation').focusScroll, undefined);

  session.ui.focus = 'tasks';
  session.dispatchKeyboardScroll('j', { name: 'down' });
  assert.equal(session.ui.selectedTaskId, 'orphan', 'tiny frame uses the duty task-selection path');

  session.ui.verbose = false;
  session.toggleVerbose();
  assert.equal(session.ui.verbose, false);
  assert.equal(session.ui.toasts.at(-1)?.text, t('en', 'toastDetailsWideOnly'));
});
