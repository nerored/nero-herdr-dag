import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeLayout, nodeScrollTarget } from '../src/graph.mjs';
import { isVirtualRun, nodeForTask, normalizeSnapshot } from '../src/model.mjs';
import { withOrphanRun } from '../src/orphan-run.mjs';
import { navTasks, renderApp, taskAtPoint, taskListLayout } from '../src/render.mjs';
import {
  createViewer, ensureSelectionState, selectRunById, selectTaskAtPoint, selectTaskHit,
  selectionScrollTarget, setNodeSubject,
} from '../src/viewer.mjs';
import { baseUi as makeBaseUi, themeFor } from './helpers.mjs';
import { createViewerSession } from '../src/viewer-session.mjs';
import { hitTargetAt } from '../src/view-model.mjs';
import { buildAgentScene, buildGraphOverlay, fullStationRoster, stationTaskRows } from '../src/graph-scene.mjs';
import { agentTaskListLayout } from '../src/render-view.mjs';

const now = 1_000_000;
const { palette, theme } = themeFor(0);
const renderOptions = { width: 140, height: 42, time: 0, now, palette, theme };

const node = (id, state, taskId, label = id) => ({
  id, label, state, ...(taskId ? { task_id: taskId } : {}),
});

const chain = (prefix, state, taskId, count = 6) => {
  const nodes = Array.from({ length: count }, (_, index) => node(
    `${prefix}${index}`,
    state,
    index === count - 1 ? taskId : undefined,
    `${prefix} node ${index}`,
  ));
  return { nodes, edges: nodes.slice(1).map((item, index) => ({ from: nodes[index].id, to: item.id })) };
};

// run_a is the active run (ordered first); run_b is a completed run with a
// deeper layout so its linked node has a non-zero recenter target.
const fixture = () => normalizeSnapshot({
  version: 2,
  sessionId: 's',
  connected: true,
  runs: [
    {
      id: 'run_a', name: 'Run A', status: 'running', createdAt: '2026-11-10T00:00:00Z',
      nodes: [node('a0', 'running', 'st_a', 'A node')], edges: [],
    },
    {
      id: 'run_b', name: 'Run B', status: 'completed', createdAt: '2026-11-10T00:05:00Z',
      ...chain('b', 'completed', 'st_b'),
    },
  ],
  tasks: [
    { id: 'st_a', description: 'Alpha task', status: 'running' },
    { id: 'st_b', description: 'Beta task', status: 'completed' },
    { id: 'st_free', description: 'Free task', status: 'running' },
  ],
});

const baseUi = (overrides = {}) => makeBaseUi({
  selectedRunId: 'run_a',
  runPinned: true,
  selectedNodeId: 'a0',
  selectedTaskId: 'st_a',
  selectedTaskUnlinked: false,
  followTarget: undefined,
  tasksScroll: 0,
  tasksScrollTarget: 0,
  detailsScroll: 0,
  detailsScrollTarget: 0,
  detailsKey: undefined,
  taskRevealKey: undefined,
  ...overrides,
});

test('a linked click in another run switches run, node, and details subject', () => {
  const snapshot = fixture();
  const ui = baseUi();
  const crossRun = snapshot.runs.findIndex(run => run.id === 'run_b');
  assert.ok(crossRun >= 0);

  const clicked = selectTaskHit(ui, snapshot, 'st_b');
  assert.equal(clicked.handled, true);
  assert.equal(clicked.linked.run.id, 'run_b');
  assert.equal(clicked.linked.node.id, 'b5');
  assert.equal(ui.runIndex, crossRun);
  assert.equal(ui.selectedRunId, 'run_b');
  assert.equal(ui.selectedNodeId, 'b5');
  assert.equal(ui.selectedTaskId, 'st_b');
  assert.equal(ui.selectedTaskUnlinked, false);
  assert.equal(ui.focus, 'tasks');
  assert.equal(ui.follow, false);
  assert.equal(ui.followTarget, undefined);
  assert.equal(ui.manualScroll, false);
  assert.equal(ui.runPinned, true);
  assert.equal(ui.graphScroll, 0);
  assert.equal(ui.graphScrollTarget, 0);

  // The next frame keeps the node and re-centers it.
  ensureSelectionState(ui, snapshot);
  assert.equal(ui.selectedNodeId, 'b5');
  const run = snapshot.runs[ui.runIndex];
  const layout = computeLayout(run, 60, { folded: ui.folded });
  const viewportH = 4;
  const expected = nodeScrollTarget(layout, 'b5', viewportH);
  assert.ok(expected > 0, `expected a non-zero recenter target, got ${expected}`);
  assert.equal(selectionScrollTarget(ui, snapshot, layout, viewportH), expected);

  const rendered = renderApp(snapshot, ui, renderOptions);
  assert.equal(rendered.run.id, 'run_b');
  assert.equal(rendered.selectedNode?.id, 'b5');
  assert.equal(rendered.detailsKey, 'task:st_b');
  assert.match(rendered.text, /TASK · st_b/);
});

test('run selection focuses the graph and node details, then task selection returns to task details', () => {
  const snapshot = fixture();
  const ui = baseUi({ focus: 'tasks', selectedTaskId: 'st_b', selectedNodeId: 'b5' });

  assert.equal(selectRunById(ui, snapshot, 'run_b'), true);
  assert.equal(ui.focus, 'graph');
  assert.equal(ui.selectedRunId, 'run_b');
  assert.equal(ui.selectedNodeId, 'b0');

  const nodeFrame = renderApp(snapshot, ui, renderOptions);
  assert.equal(nodeFrame.detailsKey, 'node:run_b:b0');
  assert.match(nodeFrame.text, /NODE · b node 0/);

  const clicked = selectTaskHit(ui, snapshot, 'st_b');
  assert.equal(clicked.handled, true);
  assert.equal(ui.focus, 'tasks');
  assert.equal(ui.runIndex, snapshot.runs.findIndex(run => run.id === 'run_b'));
  assert.equal(ui.selectedNodeId, 'b5');
  assert.equal(ui.selectedTaskId, 'st_b');
  const taskFrame = renderApp(snapshot, ui, renderOptions);
  assert.equal(taskFrame.detailsKey, 'task:st_b');
  assert.match(taskFrame.text, /TASK · st_b/);
});

test('an unlinked task paints a useful task overview in the graph area', () => {
  const snapshot = fixture();
  const ui = baseUi();
  const clicked = selectTaskHit(ui, snapshot, 'st_free');
  assert.equal(clicked.handled, true);
  assert.equal(ui.selectedTaskUnlinked, true);

  const rendered = renderApp(snapshot, ui, renderOptions);
  assert.match(rendered.text, /TASK OVERVIEW/);
  assert.match(rendered.text, /no node/);
  assert.match(rendered.text, /Free task/);
  assert.equal(rendered.graph.layout, null);
  assert.equal(rendered.hitboxes.nodes.size, 0);
});

test('station hit resolution and session helper select the displayed node and details', () => {
  const snapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'station-click',
    runs: [{ id: 'run_station', status: 'running', nodes: [
      { id: 'n1', state: 'running', agent: 'alpha', task_id: 't1' },
      { id: 'n2', state: 'pending', agent: 'alpha', task_id: 't2' },
    ], edges: [] }],
    tasks: [
      { id: 't1', description: 'One', status: 'running' },
      { id: 't2', description: 'Two', status: 'pending' },
    ],
  });
  const session = createViewerSession({ requestRepaint: () => {}, draw: () => {} });
  session.ui.follow = false;
  session.acceptSnapshot(snapshot, { silent: true });
  session.vm.frame = { run: session.snapshot.runs[0], layout: { layout: 'investigation' } };
  session.selectStationFromPointer('n2');
  assert.equal(session.ui.selectedNodeId, 'n2');
  assert.equal(session.ui.selectedTaskId, 't2');
  assert.equal(session.ui.focus, 'agents');
  assert.equal(session.ui.manualScroll, true);
  const scene = buildAgentScene(session.snapshot.runs[0]);
  const overlay = buildGraphOverlay(scene, { selectedTaskId: 't2' });
  assert.equal(overlay.selectedStationKey, scene.stations[0].key);
});

test('session navigation follows displayed stations and stays inside graph focus', () => {
  const snapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'station-nav',
    runs: [{ id: 'run_nav', status: 'running', nodes: [
      { id: 'n1', state: 'failed', agent: 'alpha', task_id: 't1' },
      { id: 'n2', state: 'running', agent: 'beta', task_id: 't2' },
      { id: 'n3', state: 'pending', agent: 'gamma', task_id: 't3' },
    ], edges: [{ from: 'n1', to: 'n2' }, { from: 'n2', to: 'n3' }] }],
    tasks: [
      { id: 't1', description: 'One', status: 'failed' },
      { id: 't2', description: 'Two', status: 'running' },
      { id: 't3', description: 'Three', status: 'pending' },
    ],
  });
  const session = createViewerSession({ terminalWidth: () => 140, terminalHeight: () => 42 });
  session.ui.follow = false;
  session.acceptSnapshot(snapshot, { silent: true });
  session.setViewLayer('agent', { persist: false });
  session.graphLayoutInfo();
  session.vm.frame = { ...session.vm.frame, graph: { layout: { ...session.graphLayoutInfo().layout, boxes: new Map([...session.graphLayoutInfo().layout.boxes].map(([key, box]) => [key, { ...box, node: undefined }])) } } };
  session.ui.selectedNodeId = 'n1';
  session.ui.selectedTaskId = 't1';
  session.stepGraphNode(1);
  assert.equal(session.ui.selectedNodeId, 'n2');
  session.ui.graphFocus = 'n2';
  session.stepGraphNode(1);
  assert.equal(session.ui.selectedNodeId, 'n3', 'focused subgraph includes the direct successor only');
});

test('agent station folds park by run, never persist, and reject virtual runs', async () => {
  const saves = [];
  const snapshot = normalizeSnapshot({ version: 3, mode: 'live', connected: true, sessionId: 'fold-parking', runs: [
    { id: 'run_a', status: 'running', nodes: [{ id: 'a', agent: 'alpha', state: 'running', task_id: 'ta' }], edges: [] },
    { id: 'run_b', status: 'running', nodes: [{ id: 'b', agent: 'beta', state: 'running', task_id: 'tb' }], edges: [] },
  ], tasks: [{ id: 'ta', description: 'A', status: 'running' }, { id: 'tb', description: 'B', status: 'running' }] });
  const session = createViewerSession({ statePath: '/tmp/fold-sidecar', saveViewStateFn: async (_p, view) => saves.push(view) });
  session.acceptSnapshot(snapshot, { silent: true });
  await session.syncViewState();
  session.ui.viewLayer = 'dag';
  session.ui.selectedNodeId = 'a'; session.ui.focus = 'graph';
  session.foldSelectedNode();
  await session.flushPendingWrites();
  assert.equal(saves.length, 1);
  assert.equal(Object.keys(saves[0].expanded).some(key => key.includes('a')), true);
  const taskSaveCount = saves.length;
  session.ui.viewLayer = 'agent';
  session.ui.selectedNodeId = 'a'; session.ui.focus = 'graph';
  session.foldSelectedNode();
  const stationKey = buildAgentScene(session.snapshot.runs[0]).stations[0].key;
  assert.deepEqual([...session.ui.foldedStations], [stationKey]);
  session.switchRun(1);
  assert.deepEqual([...session.ui.foldedStations], []);
  session.switchRun(-1);
  assert.deepEqual([...session.ui.foldedStations], [stationKey]);
  await session.flushPendingWrites();
  assert.equal(saves.length, taskSaveCount);
  assert.equal(session.ui.foldedStations.has(stationKey), true);
  assert.equal(JSON.stringify(saves).includes(stationKey), false);
  const virtual = withOrphanRun(normalizeSnapshot({ version: 3, mode: 'live', connected: true, sessionId: 'virtual-fold-agent', runs: [], tasks: [{ id: 'orphan', description: 'Orphan', status: 'running' }] })).runs.at(-1);
  const virtualSession = createViewerSession();
  virtualSession.acceptSnapshot({ version: 3, mode: 'live', connected: true, sessionId: 'virtual-fold-agent', runs: [], tasks: [{ id: 'orphan', description: 'Orphan', status: 'running' }] }, { silent: true });
  virtualSession.ui.viewLayer = 'agent';
  virtualSession.ui.selectedNodeId = virtual.nodes[0].id; virtualSession.ui.focus = 'graph';
  virtualSession.foldSelectedNode();
  assert.equal(virtualSession.ui.foldedStations.size, 0);
});

test('wide layers paint no perspective tabs and resolve DAG node and Agent station hits', () => {
  const snapshot = fixture();
  for (const language of ['en', 'zh']) {
    const dagUi = baseUi({ language, viewLayer: 'dag' });
    const dagFrame = renderApp(snapshot, dagUi, renderOptions);
    assert.equal(dagFrame.hitboxes.graphTabs, undefined, `${language} DAG paints no graph tabs`);
    assert.equal(dagFrame.hitboxes.stations.size, 0, `${language} DAG paints no station hits`);
    const nodeRect = dagFrame.hitboxes.nodes.get('a0');
    assert.ok(nodeRect, `${language} DAG paints node hits`);
    const dagVm = { snapshot, ui: dagUi, frame: dagFrame };
    assert.deepEqual(hitTargetAt(dagVm, nodeRect.x, nodeRect.y), { kind: 'node', id: 'a0' });

    const agentUi = baseUi({ language, viewLayer: 'agent' });
    const agentFrame = renderApp(snapshot, agentUi, renderOptions);
    assert.equal(agentFrame.hitboxes.graphTabs, undefined, `${language} Agent paints no graph tabs`);
    const station = [...agentFrame.hitboxes.stations.entries()].find(([, rect]) => rect.nodeId);
    assert.ok(station, `${language} Agent paints station hits`);
    const [stationKey, rect] = station;
    const agentVm = { snapshot, ui: agentUi, frame: agentFrame };
    assert.deepEqual(hitTargetAt(agentVm, rect.x, rect.y), {
      kind: 'station', stationKey, nodeId: rect.nodeId,
    });
  }
});

test('task selection highlights its owning station without changing task-level filtering', () => {
  const snapshot = fixture();
  const scene = buildAgentScene(snapshot.runs[0]);
  const overlay = buildGraphOverlay(scene, { selectedTaskId: 'st_a', graphFilter: 'failed' });
  assert.equal(overlay.selectedStationKey, scene.stations.find(station => station.members.some(member => member.taskId === 'st_a')).key);
  assert.equal(overlay.matchCounts.get(overlay.selectedStationKey).matched, 0);
});

test('session follow centers the owning station box, distinct from selection scroll', () => {
  const snapshot = normalizeSnapshot({ version: 3, mode: 'live', connected: true, sessionId: 'follow-lower', runs: [{ id: 'run_follow', status: 'running', nodes: Array.from({ length: 16 }, (_, i) => ({ id: `n${i}`, agent: `agent-${i}`, state: i === 15 ? 'running' : 'completed', task_id: `t${i}` })), edges: [] }], tasks: Array.from({ length: 16 }, (_, i) => ({ id: `t${i}`, description: `Task ${i}`, status: i === 15 ? 'running' : 'completed' })) });
  const session = createViewerSession({ terminalWidth: () => 140, terminalHeight: () => 42 });
  session.acceptSnapshot(snapshot, { silent: true });
  const stationNode = snapshot.runs[0].nodes[15];
  session.ui.follow = true;
  session.ui.followTarget = { kind: 'node', runId: 'run_follow', nodeId: stationNode.id };
  session.ui.selectedNodeId = snapshot.runs[0].nodes[0].id;
  session.ui.followTarget = { kind: 'node', runId: 'run_follow', nodeId: stationNode.id };
  session.follow();
  const info = session.graphLayoutInfo();
  const followStation = info.layout.nodeToStation.get(stationNode.id);
  const followBox = info.layout.boxes.get(followStation);
  const expected = Math.max(0, Math.min(
    Math.max(0, info.layout.height - info.height),
    followBox.y + Math.floor(followBox.h / 2) - Math.floor(info.height / 2),
  ));
  assert.equal(session.ui.selectedNodeId, stationNode.id);
  session.ui.selectedNodeId = snapshot.runs[0].nodes[0].id;
  session.ui.follow = true;
  session.scrollSelectedIntoView(info);
  assert.equal(session.ui.agentScrollTarget, expected);
  assert.equal(session.ui.graphScrollTarget, 0, 'Agent selection scroll never writes the DAG graph target');
  assert.ok(expected > 0);
});

test('an unlinked click clears the graph subject and keeps task details', () => {
  const snapshot = fixture();
  const ui = baseUi();

  const clicked = selectTaskHit(ui, snapshot, 'st_free');
  assert.equal(clicked.handled, true);
  assert.equal(clicked.linked, undefined);
  assert.equal(ui.selectedTaskId, 'st_free');
  assert.equal(ui.selectedNodeId, undefined);
  assert.equal(ui.selectedTaskUnlinked, true);
  assert.equal(ui.focus, 'tasks');
  assert.equal(ui.manualScroll, false);
  assert.equal(ui.graphScroll, 0);
  assert.equal(ui.graphScrollTarget, 0);
  // The run context stays; only the unrelated node highlight is dropped.
  assert.equal(ui.selectedRunId, 'run_a');
  assert.equal(ui.runIndex, 0);

  // ensureSelection must not immediately re-pick the first/top node.
  ensureSelectionState(ui, snapshot);
  assert.equal(ui.selectedNodeId, undefined);
  assert.equal(ui.selectedTaskUnlinked, true);

  // Leaving and re-entering task focus must not resurrect a graph highlight.
  ui.focus = 'graph';
  ensureSelectionState(ui, snapshot);
  assert.notEqual(ui.selectedNodeId, undefined);
  ui.focus = 'tasks';
  ensureSelectionState(ui, snapshot);
  assert.equal(ui.selectedNodeId, undefined);
  assert.equal(ui.selectedTaskUnlinked, true);

  const run = snapshot.runs[ui.runIndex];
  const layout = computeLayout(run, 60, { folded: ui.folded });
  assert.equal(selectionScrollTarget(ui, snapshot, layout, 4), 0);

  const rendered = renderApp(snapshot, ui, renderOptions);
  assert.equal(rendered.selectedNode, undefined);
  assert.equal(rendered.detailsKey, 'task:st_free');
  assert.match(rendered.text, /TASK · st_free/);
  assert.match(rendered.text, /Free task/);
});

test('an explicit virtual node is a node subject and never owns the task', () => {
  const snapshot = withOrphanRun(normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'virtual-node',
    runs: [{
      id: 'run_real', name: 'real', status: 'running',
      nodes: [{ id: 'n', state: 'running', task_id: 'st_linked' }], edges: [],
    }],
    tasks: [
      { id: 'st_linked', description: 'Linked', status: 'running' },
      { id: 'st_orphan', description: 'Orphan', status: 'running' },
    ],
  }));
  const virtual = snapshot.runs.find(isVirtualRun);
  assert.ok(virtual);
  const ui = baseUi({
    runIndex: snapshot.runs.indexOf(virtual),
    selectedRunId: virtual.id,
    selectedTaskId: 'st_orphan',
    selectedTaskUnlinked: true,
    selectedNodeId: undefined,
    focus: 'graph',
    foldedRunId: virtual.id,
    foldedByRun: new Map(),
    folded: new Set(),
  });

  const applied = setNodeSubject(ui, snapshot, 'st_orphan', { runId: virtual.id });
  assert.equal(applied.run.id, virtual.id);
  assert.equal(ui.selectedNodeId, 'st_orphan', 'the virtual display node becomes the node subject');
  assert.equal(ui.selectedTaskId, 'st_orphan');
  assert.equal(ui.selectedTaskUnlinked, true, 'the task is still unlinked');
  assert.equal(nodeForTask(snapshot, 'st_orphan'), undefined);
  assert.equal(nodeForTask(snapshot, 'st_orphan', { includeVirtual: true }).node.id, 'st_orphan');

  ensureSelectionState(ui, snapshot);
  assert.equal(ui.selectedNodeId, 'st_orphan', 'the explicit node survives reconciliation');
  assert.equal(ui.selectedTaskUnlinked, true);
});

test('an explicit virtual node survives an accept while details is focused', () => {
  const raw = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'virtual-node-persist',
    runs: [],
    tasks: [
      { id: 'st_alpha', description: 'Alpha', status: 'running' },
      { id: 'st_beta', description: 'Beta', status: 'pending' },
    ],
  });
  const session = createViewerSession({ requestRepaint: () => {}, draw: () => {} });
  session.ui.follow = false;
  session.acceptSnapshot(raw, { silent: true });
  const virtual = session.snapshot.runs.find(isVirtualRun);
  assert.ok(virtual);
  session.vm.frame = { run: virtual, layout: { layout: 'investigation' } };

  // Click the display node from the default state (no task subject), then move
  // focus into details; the next accept must keep that explicit node.
  session.selectNodeFromPointer('st_alpha');
  assert.equal(session.ui.selectedNodeId, 'st_alpha');
  assert.equal(session.ui.selectedTaskId, undefined);
  assert.equal(session.ui.selectedTaskUnlinked, false);
  session.expandDetails();
  assert.equal(session.ui.focus, 'details');
  assert.equal(session.ui.lastFocus, 'agents');

  session.acceptSnapshot(raw, { silent: true });
  assert.equal(session.ui.selectedNodeId, 'st_alpha', 'the explicit node survives a details-focused accept');
  assert.equal(session.ui.selectedTaskId, undefined, 'TASKS still has no synthesized row');
  assert.equal(session.ui.selectedTaskUnlinked, false, 'a display node never becomes task ownership');
  assert.equal(nodeForTask(session.snapshot, 'st_alpha'), undefined);
  assert.ok(session.snapshot.runs.find(isVirtualRun).nodes.some(candidate => candidate.id === 'st_alpha'));

  // Only a vanished node loses the subject.
  session.acceptSnapshot(normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'virtual-node-persist',
    runs: [],
    tasks: [{ id: 'st_beta', description: 'Beta', status: 'pending' }],
  }), { silent: true });
  assert.equal(session.ui.selectedNodeId, undefined, 'a removed virtual node is cleared');
});

test('a stale task hitbox is ignored instead of selecting the old subject', () => {
  const run = {
    id: 'run_a', name: 'Run A', status: 'completed', createdAt: '2026-11-10T00:00:00Z',
    nodes: [node('a0', 'completed', 'st_a', 'A node')], edges: [],
  };
  const withAlpha = normalizeSnapshot({
    version: 2, sessionId: 's', connected: true, runs: [run],
    tasks: [
      { id: 'st_alpha', description: 'Alpha', status: 'completed' },
      { id: 'st_beta', description: 'Beta', status: 'completed' },
      { id: 'st_gamma', description: 'Gamma', status: 'completed' },
    ],
  });
  // The snapshot update removes Alpha; the previously painted row is now Beta.
  const withoutAlpha = normalizeSnapshot({
    version: 2, sessionId: 's', connected: true, runs: [run],
    tasks: [
      { id: 'st_beta', description: 'Beta', status: 'completed' },
      { id: 'st_gamma', description: 'Gamma', status: 'completed' },
    ],
  });
  const ui = baseUi({ selectedTaskId: 'st_beta', selectedNodeId: 'a0', completedCollapsed: false, taskScope: 'all' });

  const painted = renderApp(withAlpha, ui, renderOptions);
  const paintedGeometry = taskListLayout(painted.layout.sidebar, withAlpha, ui);
  const staleRect = { x: paintedGeometry.x, y: paintedGeometry.tasksY, w: paintedGeometry.contentW, h: 2 };
  assert.equal(paintedGeometry.visible[0]?.id, 'st_alpha', 'the first frame paints the row that is about to disappear');
  assert.equal(painted.hitboxes.tasks.size, 0, 'task rows are geometry, not hitboxes');

  const nextFrame = renderApp(withoutAlpha, ui, renderOptions);
  const freshTask = taskAtPoint(nextFrame.layout.sidebar, withoutAlpha, ui, staleRect.x + 1, staleRect.y);
  assert.equal(freshTask?.id, 'st_beta', 'the stale coordinates now point at a different task');
  assert.equal(nextFrame.hitboxes.tasks.size, 0, 'the next frame still emits no task hitboxes');

  const stale = selectTaskHit(ui, withoutAlpha, 'st_alpha');
  assert.deepEqual(stale, { handled: false, linked: undefined });
  assert.equal(ui.selectedTaskId, 'st_beta', 'the stale id does not replace the subject');
  assert.equal(ui.selectedNodeId, 'a0');
  assert.equal(ui.selectedTaskUnlinked, false);

  // Clicking the id actually painted at those coordinates still works.
  const fresh = selectTaskHit(ui, withoutAlpha, freshTask.id);
  assert.equal(fresh.handled, true);
  assert.equal(ui.selectedTaskId, 'st_beta');
});

test('a duplicate task id selects the run the user is viewing', () => {
  const snapshot = normalizeSnapshot({
    version: 2,
    sessionId: 's',
    connected: true,
    runs: [
      {
        id: 'run_active', name: 'Active run', status: 'running',
        createdAt: '2026-11-10T00:10:00Z',
        nodes: [node('active_node', 'running', 'st_dup', 'Active node')], edges: [],
      },
      {
        id: 'run_old', name: 'Old run', status: 'completed',
        createdAt: '2026-11-10T00:00:00Z',
        nodes: [node('old_node', 'completed', 'st_dup', 'Old node')], edges: [],
      },
    ],
    tasks: [{ id: 'st_dup', description: 'Duplicate task', status: 'running' }],
  });
  // Display order puts the active run first; the inverse lookup without a
  // preference therefore lands there, which makes the viewed-run case real.
  assert.equal(snapshot.runs[0].id, 'run_active');
  assert.equal(nodeForTask(snapshot, 'st_dup').run.id, 'run_active');
  const oldIndex = snapshot.runs.findIndex(run => run.id === 'run_old');
  assert.ok(oldIndex > 0);

  const ui = baseUi({
    runIndex: oldIndex,
    selectedRunId: 'run_old',
    selectedNodeId: 'old_node',
    selectedTaskId: 'st_dup',
  });
  // Render-level probe: the viewed frame is the old run before the click.
  const before = renderApp(snapshot, ui, renderOptions);
  assert.equal(before.run.id, 'run_old');
  assert.equal(before.selectedNode?.id, 'old_node');

  const clicked = selectTaskHit(ui, snapshot, 'st_dup');
  assert.equal(clicked.handled, true);
  assert.equal(clicked.linked.run.id, 'run_old');
  assert.equal(clicked.linked.node.id, 'old_node');
  assert.equal(ui.runIndex, oldIndex);
  assert.equal(ui.selectedRunId, 'run_old');
  assert.equal(ui.selectedNodeId, 'old_node');
  assert.equal(ui.selectedTaskUnlinked, false);

  const after = renderApp(snapshot, ui, renderOptions);
  assert.equal(after.run.id, 'run_old');
  assert.equal(after.selectedNode?.id, 'old_node');
  assert.equal(after.detailsKey, 'task:st_dup');
});

test('a reordered row resolves the task under the pointer from the current snapshot', () => {
  const alphaNode = node('a0', 'completed', 'st_alpha', 'Alpha node');
  const betaNode = node('b0', 'running', 'st_beta', 'Beta node');
  const run = {
    id: 'run_a', name: 'Run A', status: 'running', createdAt: '2026-11-10T00:00:00Z',
    nodes: [alphaNode, betaNode], edges: [],
  };
  const snapshotFor = (alphaStatus, betaStatus) => normalizeSnapshot({
    version: 2,
    sessionId: 's',
    connected: true,
    runs: [run],
    tasks: [
      { id: 'st_alpha', description: 'Alpha', status: alphaStatus },
      { id: 'st_beta', description: 'Beta', status: betaStatus },
    ],
  });
  const before = snapshotFor('running', 'completed');
  const afterSwap = snapshotFor('completed', 'running');
  assert.deepEqual(navTasks(before).map(task => task.id), ['st_alpha', 'st_beta']);
  assert.deepEqual(navTasks(afterSwap).map(task => task.id), ['st_beta', 'st_alpha']);

  const ui = baseUi({ selectedTaskId: 'st_alpha', selectedNodeId: 'a0', completedCollapsed: false, taskScope: 'all' });
  const painted = renderApp(before, ui, renderOptions);
  const geometry = taskListLayout(painted.layout.sidebar, before, ui);
  const oldAlphaRect = { x: geometry.x, y: geometry.tasksY, w: geometry.contentW, h: 2 };
  assert.equal(geometry.visible[0]?.id, 'st_alpha', 'the first frame paints Alpha at the row about to move');
  assert.equal(painted.hitboxes.tasks.size, 0, 'task rows are geometry, not hitboxes');

  // The pure helper agrees with the painted rows and resolves each row.
  assert.deepEqual(geometry.visible.slice(0, 2).map(task => task.id), ['st_alpha', 'st_beta']);
  for (const [index, task] of geometry.visible.entries()) {
    const rowY = geometry.tasksY + index * 2;
    assert.equal(taskAtPoint(painted.layout.sidebar, before, ui, geometry.x + 1, rowY)?.id, task.id);
  }

  // Both ids survive the reorder; only their rows swap. Resolving the click
  // from the old hitbox id would still select Alpha under Beta's pixels.
  assert.ok(afterSwap.tasks.some(task => task.id === 'st_alpha'));
  const oldIdClick = selectTaskHit(baseUi(), afterSwap, 'st_alpha');
  assert.equal(oldIdClick.handled, true);

  const nextFrame = renderApp(afterSwap, ui, renderOptions);
  const freshTask = taskAtPoint(nextFrame.layout.sidebar, afterSwap, ui, oldAlphaRect.x + 1, oldAlphaRect.y);
  assert.equal(freshTask?.id, 'st_beta', 'the current frame paints Beta under the old Alpha rect');

  // The click path uses the current snapshot and current row geometry.
  const resolved = taskAtPoint(painted.layout.sidebar, afterSwap, ui, oldAlphaRect.x, oldAlphaRect.y);
  assert.equal(resolved?.id, 'st_beta');
  const clicked = selectTaskAtPoint(ui, afterSwap, painted.layout.sidebar, oldAlphaRect.x, oldAlphaRect.y);
  assert.equal(clicked.handled, true);
  assert.equal(clicked.linked.run.id, 'run_a');
  assert.equal(clicked.linked.node.id, 'b0');
  assert.equal(ui.selectedTaskId, 'st_beta');
  assert.equal(ui.selectedNodeId, 'b0');
  assert.equal(ui.selectedTaskUnlinked, false);

  const selectedFrame = renderApp(afterSwap, ui, renderOptions);
  assert.equal(selectedFrame.selectedNode?.id, 'b0');
  assert.equal(selectedFrame.detailsKey, 'task:st_beta');
  assert.match(selectedFrame.text, /TASK · st_beta/);

  // The same resolution rejects a row that no longer exists at all.
  const reduced = { ...afterSwap, tasks: afterSwap.tasks.filter(task => task.id !== 'st_beta') };
  assert.equal(taskAtPoint(painted.layout.sidebar, reduced, ui, oldAlphaRect.x, oldAlphaRect.y)?.id, 'st_alpha');
  const staleUi = baseUi({ completedCollapsed: false, taskScope: 'all' });
  const staleClick = selectTaskAtPoint(staleUi, reduced, painted.layout.sidebar, oldAlphaRect.x, oldAlphaRect.y);
  assert.equal(staleClick.handled, true);
  assert.equal(staleUi.selectedTaskId, 'st_alpha');
});

test('agent station click keeps the full task list and a row hit selects the exact member', () => {
  const snapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'agent-row-click',
    runs: [{ id: 'run_rows', name: 'Rows', status: 'running', createdAt: '2026-12-16T11:00:00Z', nodes: [
      { id: 'n1', state: 'running', agent: 'alpha', task_id: 't1', percent: 50 },
      { id: 'n2', state: 'pending', agent: 'alpha', task_id: 't2' },
    ], edges: [] }],
    tasks: [
      { id: 't1', description: 'Alpha one', status: 'running', agent: 'alpha', percent: 50 },
      { id: 't2', description: 'Alpha two', status: 'pending', agent: 'alpha' },
    ],
  });
  const session = createViewerSession({ terminalWidth: () => 140, terminalHeight: () => 42 });
  session.ui.follow = false;
  session.acceptSnapshot(snapshot, { silent: true });
  session.setViewLayer('agent', { persist: false });
  const paint = () => {
    const frame = renderApp(session.vm, { ...renderOptions, width: 140, height: 42 });
    session.vm.frame = frame;
    return frame;
  };
  let frame = paint();
  const alpha = fullStationRoster(snapshot.runs[0]).stations.find(station => station.agent === 'alpha');
  const rect = frame.hitboxes.stations.get(alpha.key);
  assert.ok(rect);
  const stationHit = hitTargetAt(session.vm, rect.x + 1, rect.y + 1);
  assert.equal(stationHit.kind, 'station');
  session.selectStationFromPointer(stationHit.nodeId, { taskId: stationHit.taskId, stationKey: stationHit.stationKey });
  frame = paint();
  assert.equal(frame.scroll.agentTasks.contentH, 2, 'station click shows every member task row');
  assert.match(frame.text, /Alpha one/);
  assert.match(frame.text, /Alpha two/);
  const rows = stationTaskRows(snapshot.runs[0], alpha.key, {
    selectedNodeId: session.ui.selectedNodeId, selectedTaskId: session.ui.selectedTaskId,
  });
  const geometry = agentTaskListLayout(frame.layout.taskList, rows, {
    scroll: session.ui.agentTasksScroll ?? session.ui.agentTasksScrollTarget, compact: false,
  });
  const rowIndex = geometry.visible.findIndex(row => row.nodeId === 'n2');
  assert.ok(rowIndex >= 0);
  const rowHit = hitTargetAt(session.vm, geometry.contentX + 1, geometry.contentTop + rowIndex * geometry.rowHeight + 1);
  assert.equal(rowHit.kind, 'agent-task');
  assert.equal(rowHit.nodeId, 'n2');
  assert.equal(rowHit.taskId, 't2');
  assert.equal(session.selectAgentTask(rowHit), true);
  assert.equal(session.ui.selectedNodeId, 'n2');
  assert.equal(session.ui.selectedTaskId, 't2');
  assert.equal(session.ui.focus, 'tasks');
  frame = paint();
  assert.equal(frame.detailsKey, 'task:t2');
});

// --- phase 4 regressions (xf-input) ---------------------------------------

const ESC = String.fromCharCode(27);

const makeInputViewer = async ({ columns = 140, rows = 42 } = {}) => {
  const viewer = await createViewer(
    { noColor: true, noMotion: true, fps: 10 },
    {
      loadConfig: async () => ({ language: 'en' }),
      loadOmoTheme: async () => 'system',
      loadOmoAppearance: async () => ({}),
      columns,
      rows,
      write: () => {},
    },
  );
  viewer.ui.follow = false;
  viewer.ui.viewLayer = 'dag';
  return viewer;
};

test('F-30 raw stdin chunks keep X10 bytes above 0x7f intact', async () => {
  // A short terminal leaves the Help list scrollable, so the wheel has an
  // observable effect.
  const viewer = await makeInputViewer({ rows: 20 });
  viewer.acceptSnapshot(fixture(), { silent: true });
  viewer.draw();
  viewer.handleKey('?');
  assert.equal(viewer.ui.help, true);
  const before = viewer.ui.helpScroll;
  // Wheel down (button byte 0x61) with an x byte of 0xe1: decoding stdin as
  // UTF-8 first would replace that byte with U+FFFD and lose the report.
  viewer.onRawInput(Buffer.from([0x1b, 0x5b, 0x4d, 0x61, 0xe1, 0x27]));
  assert.ok(
    viewer.ui.helpScroll > before,
    `Help should scroll from the byte-accurate report (was ${before}, now ${viewer.ui.helpScroll})`,
  );
});

test('F-31 a split mouse report does not dispatch its digits as keys', async () => {
  const viewer = await makeInputViewer();
  viewer.acceptSnapshot(fixture(), { silent: true });
  viewer.ui.completedCollapsed = false;
  viewer.ui.taskScope = 'all';
  viewer.draw();
  // Control: the digits really are duty focus hotkeys in this layout.
  viewer.handleKey('1', { sequence: '1', name: '1' });
  assert.notEqual(viewer.ui.focus, 'details');
  viewer.handleKey('3', { sequence: '3', name: '3' });
  assert.equal(viewer.ui.focus, 'details');

  const geometry = taskListLayout(viewer.lastRender.layout.sidebar, viewer.snapshot, viewer.ui);
  assert.ok(geometry, 'the sidebar task list is painted');
  const target = geometry.visible
    .map((task, index) => ({ task, x: geometry.x + 1, y: geometry.tasksY + index * 2 + 1 }))
    .find(entry => entry.task.id !== viewer.ui.selectedTaskId && /[123]/.test(`${entry.x}${entry.y}`));
  assert.ok(target, 'a sidebar task row carrying a duty digit is painted');
  const { task: targetTask, x, y } = target;

  const partial = `${ESC}[<0;${x};`;
  viewer.onRawInput(partial);
  // readline emits the fragment as one CSI key plus one key per byte.
  for (const key of ['\x1b[<', ...partial.slice(3)]) viewer.handleKey(key, { sequence: key });
  assert.equal(viewer.ui.focus, 'details', 'fragment digits must not move focus');
  assert.notEqual(viewer.ui.selectedTaskId, targetTask.id, 'the click has not happened yet');

  viewer.onRawInput(`${y}M`);
  assert.equal(viewer.ui.selectedTaskId, targetTask.id, 'the completed report is applied once');
});

test('F-122 motion reports never select or dismiss a modal', async () => {
  const viewer = await makeInputViewer();
  viewer.acceptSnapshot(fixture(), { silent: true });
  viewer.draw();
  viewer.handleKey('?');
  assert.equal(viewer.ui.help, true);
  viewer.onMouseEvent({ button: 32, x: 5, y: 5, release: false });
  assert.equal(viewer.ui.help, true, 'motion is not a click');
  viewer.onMouseEvent({ button: 33, x: 5, y: 5, release: false });
  assert.equal(viewer.ui.help, true, 'drag is not a click');
  viewer.onMouseEvent({ button: 0, x: 5, y: 5, release: false });
  assert.equal(viewer.ui.help, false, 'a real click still dismisses Help');
});

test('a cell click keeps its node when tasks are loaded or foreign', async () => {
  const raw = {
    version: 3, mode: 'live', connected: true,
    runs: [{ id: 'r', status: 'completed', nodes: [
      { id: 'a', label: 'A', state: 'completed', taskId: 'st_a' },
      { id: 'b', label: 'B', state: 'completed', taskId: 'st_b' },
    ], edges: [] }],
    tasks: [
      { id: 'st_a', status: 'completed', description: 'A task' },
      { id: 'st_b', status: 'completed', description: 'B task' },
    ],
  };
  const snapshots = [
    ['loaded', normalizeSnapshot(raw), 'st_b'],
    ['foreign', normalizeSnapshot({ ...raw, tasks: [] }), undefined],
  ];
  for (const [kind, snapshot, expectedTask] of snapshots) {
    for (const [width, focus] of [[140, 'graph'], [59, 'cells']]) {
      const viewer = await makeInputViewer({ columns: width, rows: 40 });
      viewer.acceptSnapshot(snapshot, { silent: true });
      viewer.ui.runIndex = 0;
      viewer.ui.selectedRunId = 'r';
      viewer.ui.selectedNodeId = 'a';
      viewer.ui.selectedTaskId = 'st_a';
      viewer.draw();
      const hit = [...viewer.lastRender.hitboxes.nodes].find(([id]) => id === 'b');
      assert.ok(hit, `node b is painted at ${width} columns with ${kind} tasks`);
      viewer.selectAt(hit[1].x + 2, hit[1].y);
      viewer.draw();
      assert.equal(viewer.ui.selectedNodeId, 'b', `clicked node survives the next draw at ${width} with ${kind} tasks`);
      assert.equal(viewer.ui.selectedTaskId, expectedTask, `clicked node task at ${width} with ${kind} tasks`);
      assert.equal(viewer.ui.focus, focus, `clicked node focus at ${width} with ${kind} tasks`);
    }
  }
});

test('the footer separator shows the installed generation', async () => {
  const viewer = await makeInputViewer({ columns: 59, rows: 40 });
  viewer.acceptSnapshot(fixture(), { silent: true });
  viewer.ui.installVersion = 'generation-000042';
  viewer.draw();
  const lines = viewer.lastRender.text.split('\n');
  assert.match(lines.at(-2), / generation-000042 /);
  assert.doesNotMatch(lines.at(-2), /─generation-000042/);
  assert.doesNotMatch(lines.at(-1), /generation-000042/);
});

test('x keeps running and recent terminal subjects and hides expired ones', async () => {
  const now = Date.now();
  const recent = new Date(now - 60_000).toISOString();
  const old = new Date(now - 10 * 60_000).toISOString();
  const snapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true,
    runs: [
      { id: 'live', status: 'running', updatedAt: recent, nodes: [], edges: [] },
      { id: 'recent-completed', status: 'completed', updatedAt: recent, nodes: [], edges: [] },
      { id: 'recent-failed', status: 'failed', updatedAt: recent, nodes: [], edges: [] },
      { id: 'recent-cancelled', status: 'cancelled', updatedAt: recent, nodes: [], edges: [] },
      { id: 'old-completed', status: 'completed', updatedAt: old, nodes: [], edges: [] },
      { id: 'old-failed', status: 'failed', updatedAt: old, nodes: [], edges: [] },
      { id: 'old-cancelled', status: 'cancelled', updatedAt: old, nodes: [], edges: [] },
    ],
    tasks: [
      { id: 'live-task', status: 'running', updatedAt: recent },
      { id: 'recent-task', status: 'completed', completedAt: recent },
      { id: 'recent-cancel-task', status: 'cancelled', updatedAt: recent },
      { id: 'old-task', status: 'completed', completedAt: old },
      { id: 'old-cancel-task', status: 'cancelled', updatedAt: old },
    ],
  });
  const viewer = await makeInputViewer({ columns: 140, rows: 42 });
  viewer.acceptSnapshot(snapshot, { silent: true });
  viewer.handleKey('x');
  assert.deepEqual([...viewer.ui.hiddenRunIds].sort(), ['old-cancelled', 'old-completed', 'old-failed']);
  assert.deepEqual([...viewer.ui.hiddenTaskIds].sort(), ['old-cancel-task', 'old-task']);
  assert.ok(viewer.snapshot.runs.some(run => run.id === 'live'));
  assert.ok(viewer.snapshot.runs.some(run => run.id === 'recent-cancelled'));
  assert.ok(!viewer.snapshot.runs.some(run => run.id === 'old-failed'));
  assert.ok(viewer.snapshot.tasks.some(task => task.id === 'recent-cancel-task'));
  assert.ok(!viewer.snapshot.tasks.some(task => task.id === 'old-cancel-task'));
});
