import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isVirtualRun, nodeForTask, normalizeSnapshot } from '../src/model.mjs';
import { renderApp } from '../src/render.mjs';
import { attachFrame, buildViewModel, hitTargetAt } from '../src/view-model.mjs';
import { createViewerSession } from '../src/viewer-session.mjs';
import {
  agentRosterLayout, agentTaskListLayout, taskAtPoint, taskListLayout,
} from '../src/render-view.mjs';
import { buildGraphOverlay, fullStationRoster, stationTaskRows } from '../src/graph-scene.mjs';
import { ensureSelectionState } from '../src/viewer-selection.mjs';
import { createViewer } from '../src/viewer.mjs';
import { scrollbarDragOffset, scrollbarOffsetAt } from '../src/scroll.mjs';
import { advanceScroll } from '../src/view-model.mjs';
import { press, themeFor } from './helpers.mjs';

const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);
const { palette, theme } = themeFor(0);
const STARTED = '2026-12-16T11:59:00.000Z';

test('scrollbar drag math preserves mid-offset and zero delta', () => {
  const bar = { y: 5, h: 30, thumbH: 14, maxOffset: 16 };
  assert.equal(scrollbarDragOffset({ bar, startY: 12, startOffset: 4, y: 12 }), 4);
  assert.ok(scrollbarDragOffset({ bar, startY: 12, startOffset: 4, y: 20 }) > 4);
});

test('Agent scroll settles rendered offset and thumb from agent target', () => {
  const ui = { agentScroll: 0, agentScrollTarget: 12 };
  advanceScroll(ui, 'agents', 24, 10_000, false);
  assert.equal(ui.agentScroll, 12);
  const thumb = 5 + Math.floor(((33 - 4) * ui.agentScroll) / 24);
  assert.equal(thumb, 19);
});

test('movement normalization accepts application cursor sequences', async () => {
  const { movementKey } = await import('../src/viewer-keymap.mjs');
  assert.equal(movementKey('\x1bOB'), 'down');
  assert.equal(movementKey('\x1bOC'), 'right');
  assert.equal(movementKey('\x1bOD'), 'left');
  assert.equal(movementKey('\x1bOH'), 'home');
  assert.equal(movementKey('\x1bOF'), 'end');
});

test('session close helper clears Help/Settings and redraws once', async () => {
  let draws = 0;
  const session = createViewerSession({
    draw: () => { draws += 1; },
    terminalWidth: () => 120,
    terminalHeight: () => 40,
  });
  session.helpFrameDrawn = true;
  session.ui.help = true;
  session.ui.helpScroll = 3;
  assert.equal(session.closeHelpOrSettings(), true);
  assert.equal(session.ui.help, false);
  assert.equal(session.ui.settingsMenu, false);
  assert.equal(session.ui.helpScroll, 0);
  assert.equal(draws, 1);
  assert.equal(session.helpFrameDrawn, false);
});

test('active modal ownership follows the declared precedence table', async () => {
  const { activeModal } = await import('../src/viewer-keymap.mjs');
  assert.equal(activeModal({ switcher: {}, palette: true, tour: 1, help: true, settingsMenu: true }).id, 'switcher');
  assert.equal(activeModal({ palette: true, tour: 1, help: true, settingsMenu: true }).id, 'palette');
  assert.equal(activeModal({ tour: 1, help: true, settingsMenu: true }).id, 'tour');
  assert.equal(activeModal({ help: true, settingsMenu: true }).id, 'help');
  assert.equal(activeModal({ settingsMenu: true }).id, 'settings');
  assert.equal(activeModal({}), null);
});

test('production AGENTS wheel and scrollbar paths update rendered offset and thumb', async () => {
  for (const [width, height] of [[140, 42], [90, 30]]) {
    const snapshot = multiRunSnapshot();
    snapshot.runs[0].nodes.push(...Array.from({ length: 240 }, (_, index) =>
      node(`extra-${index}`, 'pending', `extra-task-${index}`, `agent-extra-${index}`, { percent: 0 })));
    snapshot.tasks.push(...Array.from({ length: 240 }, (_, index) =>
      task(`extra-task-${index}`, `Extra task ${index}`, 'pending', `agent-extra-${index}`)));
    const viewer = await makeViewer({ width, height, viewLayer: 'agent', snapshot });
    viewer.ui.follow = false;
    viewer.draw();
    viewer.draw();
    const initial = viewer.lastRender.scroll.agents;
    assert.ok(initial.bar, `${width}x${height} renders an AGENTS scrollbar`);
    assert.equal(initial.offset, 0);
    assert.equal(initial.bar.offset, 0);
    const initialThumb = initial.bar.thumbTop;
    const body = viewer.lastRender.hitboxes.regions.get('agents');
    for (let wheel = 0; wheel < 200; wheel += 1) {
      viewer.onMouseEvent({ button: 65, x: body.x + 1, y: body.y + 1, release: false });
    }
    for (let frame = 0; frame < 40; frame += 1) viewer.draw();
    assert.ok(viewer.ui.agentScrollTarget > 0, `${width}x${height} body wheel increases target`);
    assert.ok(viewer.lastRender.scroll.agents.offset > 0, `${width}x${height} body wheel renders offset`);
    if (width === 140 && viewer.lastRender.scroll.agents.bar.h > viewer.lastRender.scroll.agents.bar.thumbH) {
      assert.ok(viewer.lastRender.scroll.agents.bar.thumbTop > initialThumb, `${width}x${height} body wheel moves thumb`);
    }
    const trackBar = viewer.lastRender.scroll.agents.bar;
    viewer.ui.agentScrollTarget = 0;
    viewer.ui.agentScroll = 0;
    viewer.draw();
    viewer.draw();
    const resetBar = viewer.lastRender.scroll.agents.bar;
    const trackY = resetBar.y + Math.floor(resetBar.h / 2);
    const outsideThumb = trackY < resetBar.thumbTop || trackY >= resetBar.thumbTop + resetBar.thumbH;
    assert.ok(outsideThumb, `${width}x${height} midpoint track is outside thumb`);
    assert.notEqual(trackY, null, `${width}x${height} scrollbar track has clickable non-thumb space`);
    viewer.onMouseEvent({ button: 0, x: resetBar.x, y: trackY, release: false });
    viewer.draw();
    viewer.draw();
    const bar = viewer.lastRender.scroll.agents.bar;
    const expectedTrackOffset = scrollbarOffsetAt(bar, trackY);
    assert.equal(viewer.ui.agentScrollTarget, expectedTrackOffset, `${width}x${height} track click maps to position`);
    assert.equal(viewer.lastRender.scroll.agents.bar.offset, viewer.lastRender.scroll.agents.offset);
    viewer.ui.agentScrollTarget = viewer.lastRender.scroll.agents.offset;
    const beforeDrag = viewer.ui.agentScrollTarget;
    const pressY = bar.thumbTop + Math.floor(bar.thumbH / 2);
    viewer.onMouseEvent({ button: 0, x: bar.x, y: pressY, release: false });
    viewer.onMouseEvent({ button: 32, x: bar.x, y: pressY, release: false });
    assert.equal(viewer.ui.agentScrollTarget, beforeDrag, `${width}x${height} drag zero-delta stable`);
    const moveY = Math.min(bar.y + bar.h - 1, pressY + Math.max(1, Math.floor((bar.h - bar.thumbH) / 4)));
    viewer.onMouseEvent({ button: 32, x: bar.x, y: moveY, release: false });
    assert.ok(viewer.ui.agentScrollTarget > beforeDrag, `${width}x${height} drag increases target`);
    viewer.onMouseEvent({ button: 0, x: bar.x, y: moveY, release: true });
    const released = viewer.ui.agentScrollTarget;
    viewer.onMouseEvent({ button: 32, x: bar.x, y: Math.min(bar.y + bar.h - 1, moveY + 10), release: false });
    assert.equal(viewer.ui.agentScrollTarget, released, `${width}x${height} release freezes drag`);
    viewer.draw();
    viewer.draw();
    assert.ok(viewer.lastRender.scroll.agents.offset > 0);
    assert.equal(viewer.lastRender.scroll.agents.bar.offset, viewer.lastRender.scroll.agents.offset);
  }
});

const node = (id, state, taskId, agent, extra = {}) => ({
  id, label: `${id} label`, state, agent, ...(taskId ? { task_id: taskId } : {}), ...extra,
});
const task = (id, description, status, agent, extra = {}) => ({
  id, description, status, agent, ...extra,
});

const multiRunSnapshot = () => normalizeSnapshot({
  version: 3,
  mode: 'live',
  connected: true,
  sessionId: 'agent-interactions',
  updatedAt: '2026-12-16T12:00:00.000Z',
  runs: [
    {
      id: 'run_current',
      name: 'Current run',
      status: 'running',
      createdAt: '2026-12-16T11:00:00.000Z',
      updatedAt: '2026-12-16T12:00:00.000Z',
      nodes: [
        node('n1', 'running', 't1', 'alpha', { startedAt: STARTED, percent: 60 }),
        node('n2', 'pending', 't2', 'alpha', { percent: 0 }),
        node('n3', 'running', 't3', 'beta', { startedAt: STARTED, percent: 30 }),
        node('n4', 'pending', 't4', 'beta', { percent: 0 }),
        node('n5', 'pending', 't5', 'gamma', { percent: 0 }),
      ],
      edges: [
        { from: 'n1', to: 'n2' },
        { from: 'n2', to: 'n3' },
        { from: 'n3', to: 'n4' },
        { from: 'n4', to: 'n5' },
      ],
    },
    {
      id: 'run_old',
      name: 'Old run',
      status: 'completed',
      createdAt: '2026-12-15T10:00:00.000Z',
      updatedAt: '2026-12-15T11:00:00.000Z',
      nodes: [
        node('old1', 'completed', 'ot1', 'gamma', { percent: 100, completedAt: '2026-12-15T11:00:00.000Z' }),
        node('old2', 'completed', 'ot2', 'gamma', { percent: 100, completedAt: '2026-12-15T11:05:00.000Z' }),
      ],
      edges: [{ from: 'old1', to: 'old2' }],
    },
  ],
  tasks: [
    task('t1', 'Alpha one', 'running', 'alpha', { percent: 60 }),
    task('t2', 'Alpha two', 'pending', 'alpha', { percent: 0 }),
    task('t3', 'Beta one', 'running', 'beta', { percent: 30 }),
    task('t4', 'Beta two', 'pending', 'beta', { percent: 0 }),
    task('t5', 'Gamma one', 'pending', 'gamma', { percent: 0 }),
    task('ot1', 'Old task one', 'completed', 'gamma', { percent: 100 }),
    task('ot2', 'Old task two', 'completed', 'gamma', { percent: 100 }),
  ],
});

const orphanInDisplaySnapshot = () => normalizeSnapshot({
  version: 3,
  mode: 'live',
  connected: true,
  sessionId: 'virtual-in-display',
  updatedAt: '2026-12-16T12:00:00.000Z',
  runs: [],
  tasks: [
    task('st_a', 'Orphan A', 'running', 'alpha', { percent: 40 }),
    task('st_b', 'Orphan B', 'pending', 'beta'),
  ],
});

const cappedOrphanSnapshot = () => {
  const tasks = Array.from({ length: 4096 }, (_, index) => task(
    `a${index}`, `A${String(index).padStart(4, '0')}`, 'running', 'A', { percent: 50 },
  ));
  tasks.push(
    task('b4096', 'Zeta', 'pending', 'B'),
    task('b4097', 'Beta', 'running', 'B', { percent: 10 }),
    task('b4098', 'Alpha', 'running', 'B', { percent: 20 }),
    task('b4099', 'Delta', 'completed', 'B'),
  );
  return normalizeSnapshot({
    version: 3,
    mode: 'live',
    connected: true,
    sessionId: 'virtual-beyond-cap',
    updatedAt: '2026-12-16T12:00:00.000Z',
    runs: [],
    tasks,
  });
};

const duplicateSnapshot = () => normalizeSnapshot({
  version: 3,
  mode: 'live',
  connected: true,
  sessionId: 'duplicate-task',
  updatedAt: '2026-12-16T12:00:00.000Z',
  runs: [
    {
      id: 'run_active', name: 'Active run', status: 'running',
      createdAt: '2026-12-16T11:00:00.000Z',
      nodes: [node('active_node', 'running', 'st_dup', 'alpha', { percent: 50 })],
      edges: [],
    },
    {
      id: 'run_old_dup', name: 'Old duplicate run', status: 'completed',
      createdAt: '2026-12-15T11:00:00.000Z',
      nodes: [node('old_node', 'completed', 'st_dup', 'alpha', { percent: 100 })],
      edges: [],
    },
  ],
  tasks: [task('st_dup', 'Duplicate task', 'running', 'alpha', { percent: 50 })],
});

const nodeOnlySnapshot = () => normalizeSnapshot({
  version: 3,
  mode: 'live',
  connected: true,
  sessionId: 'node-only',
  updatedAt: '2026-12-16T12:00:00.000Z',
  runs: [{
    id: 'run_node_only', name: 'Node only run', status: 'pending',
    createdAt: '2026-12-16T11:00:00.000Z',
    nodes: [node('node_only', 'pending', null, 'alpha', { percent: 0 })],
    edges: [],
  }],
  tasks: [],
});

const noop = () => {};
function sessionFor({ width = 140, height = 42 } = {}) {
  const session = createViewerSession({
    terminalWidth: () => width,
    terminalHeight: () => height,
    requestRepaint: noop,
    draw: noop,
  });
  session.ui.follow = false;
  return session;
}

function paint(session, { width = 140, height = 42 } = {}) {
  const frame = renderApp(session.vm, { width, height, time: 0, now: NOW, palette, theme });
  attachFrame(session.vm, frame);
  return frame;
}

function targetAt(session, x, y) {
  return hitTargetAt(session.vm, x, y);
}

function dispatchTarget(session, target) {
  if (!target) return false;
  if (target.kind === 'station') {
    return session.selectStationFromPointer(target.nodeId, {
      taskId: target.taskId, stationKey: target.stationKey,
    });
  }
  if (target.kind === 'agent-task') return session.selectAgentTask(target);
  return false;
}

function stationRowPoint(frame, session, stationKey) {
  const run = session.snapshot.runs[session.ui.runIndex];
  const roster = fullStationRoster(run);
  const rect = frame.layout.agents;
  const geometry = agentRosterLayout(rect, roster.stations, {
    scroll: session.ui.agentScroll ?? session.ui.agentScrollTarget,
  });
  const index = geometry.visible.findIndex(station => station.key === stationKey);
  assert.ok(index >= 0, `station ${stationKey} is painted in the roster`);
  return {
    x: rect.x + 2,
    y: geometry.contentTop + index,
  };
}

function taskRowPoint(session, frame, stationKey, rowKey) {
  const run = session.snapshot.runs[session.ui.runIndex];
  const rows = stationTaskRows(run, stationKey, {
    selectedNodeId: session.ui.selectedNodeId,
    selectedTaskId: session.ui.selectedTaskId,
    graphFilter: session.ui.graphFilter ?? 'all',
  });
  const layout = frame.layout.taskList;
  const compact = frame.layout.layout !== 'investigation';
  const geometry = agentTaskListLayout(layout, rows, {
    scroll: session.ui.agentTasksScroll ?? session.ui.agentTasksScrollTarget,
    compact,
  });
  const index = geometry.visible.findIndex(row => row.key === rowKey);
  assert.ok(index >= 0, `task row ${rowKey} is painted`);
  return {
    x: geometry.contentX + 1,
    y: geometry.contentTop + index * geometry.rowHeight + 1,
  };
}

function rowsFor(session, stationKey) {
  const run = session.snapshot.runs[session.ui.runIndex];
  return stationTaskRows(run, stationKey, {
    selectedNodeId: session.ui.selectedNodeId,
    selectedTaskId: session.ui.selectedTaskId,
    graphFilter: session.ui.graphFilter ?? 'all',
  });
}

function stationKeyFor(session, agent) {
  const run = session.snapshot.runs[session.ui.runIndex];
  return fullStationRoster(run).stations.find(station => station.agent === agent)?.key;
}

async function makeViewer({
  width = 140, height = 42, snapshot = multiRunSnapshot(), viewLayer = 'agent', columns = width, rows = height,
} = {}) {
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
  viewer.ui.viewLayer = viewLayer;
  if (snapshot) viewer.acceptSnapshot(snapshot, { silent: true });
  viewer.draw();
  return viewer;
}

// ---------------------------------------------------------------------------
// selectAgentTask transition table (a)-(e)
// ---------------------------------------------------------------------------

test('selectAgentTask (a) real task row with node selects exact node and task subject', () => {
  const session = sessionFor();
  session.acceptSnapshot(multiRunSnapshot(), { silent: true });
  session.setViewLayer('agent', { persist: false });
  let frame = paint(session);
  const alpha = stationKeyFor(session, 'alpha');
  const alphaRect = frame.hitboxes.stations.get(alpha);
  assert.ok(alphaRect);
  assert.equal(dispatchTarget(session, targetAt(session, alphaRect.x + 1, alphaRect.y + 1)), true);
  assert.equal(session.ui.selectedNodeId, 'n1');
  assert.equal(session.ui.selectedTaskId, 't1');
  assert.equal(session.ui.focus, 'agents');

  frame = paint(session);
  const point = taskRowPoint(session, frame, alpha, 'node:run_current:n2');
  const target = targetAt(session, point.x, point.y);
  assert.equal(target.kind, 'agent-task');
  assert.equal(target.taskId, 't2');
  assert.equal(target.nodeId, 'n2');
  assert.equal(target.stationKey, alpha);
  assert.equal(dispatchTarget(session, target), true);

  assert.equal(session.ui.runIndex, 0);
  assert.equal(session.ui.selectedRunId, 'run_current');
  assert.equal(session.ui.selectedNodeId, 'n2');
  assert.equal(session.ui.selectedTaskId, 't2');
  assert.equal(session.ui.selectedTaskUnlinked, false);
  assert.equal(session.ui.focus, 'tasks');
  frame = paint(session);
  assert.equal(frame.detailsKey, 'task:t2');
  assert.match(frame.text, /TASK · t2/);
  assert.match(frame.text, /AGENT TASKS · @alpha/);
  const overlay = buildGraphOverlay(
    { stations: fullStationRoster(session.snapshot.runs[0]).stations },
    { selectedNodeId: session.ui.selectedNodeId, selectedTaskId: session.ui.selectedTaskId },
  );
  assert.equal(overlay.selectedStationKey, alpha);
});

test('selectAgentTask (b) real node-only row keeps the node subject and clears task id', () => {
  const session = sessionFor();
  session.acceptSnapshot(nodeOnlySnapshot(), { silent: true });
  session.setViewLayer('agent', { persist: false });
  session.ui.selectedNodeId = 'node_only';
  session.ui.selectedTaskId = 'stale_missing_task';
  session.ui.focus = 'agents';
  const frame = paint(session);
  const alpha = stationKeyFor(session, 'alpha');
  const rows = rowsFor(session, alpha);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].taskId, null);
  const point = taskRowPoint(session, frame, alpha, 'node:run_node_only:node_only');
  const n2Point = { x: point.x, y: point.y };
  // The selected node makes the station current before the row click.
  session.ui.selectedTaskId = undefined;
  const target = targetAt(session, n2Point.x, n2Point.y);
  assert.equal(target.kind, 'agent-task');
  assert.equal(target.taskId, null);
  assert.equal(target.nodeId, 'node_only');
  session.ui.selectedTaskId = 'stale_missing_task';

  assert.equal(dispatchTarget(session, target), true);
  assert.equal(session.ui.selectedNodeId, 'node_only');
  assert.equal(session.ui.selectedTaskId, undefined);
  assert.equal(session.ui.selectedTaskUnlinked, false);
  assert.equal(session.ui.focus, 'tasks');

  ensureSelectionState(session.ui, session.snapshot);
  assert.equal(session.ui.selectedNodeId, 'node_only', 'Agent tasks focus owns the clicked node');
  assert.equal(session.ui.selectedTaskId, undefined);
  const after = paint(session);
  assert.equal(after.detailsKey, 'node:run_node_only:node_only');
  assert.match(after.text, /NODE · node_only/);
});

test('selectAgentTask duplicate task ids stay on the exact clicked node in both directions', () => {
  const snapshot = duplicateSnapshot();
  const session = sessionFor();
  session.acceptSnapshot(snapshot, { silent: true });
  session.setViewLayer('agent', { persist: false });
  assert.equal(nodeForTask(session.snapshot, 'st_dup').node.id, 'active_node');

  assert.equal(session.switchRun(1), undefined);
  const oldIndex = session.snapshot.runs.findIndex(run => run.id === 'run_old_dup');
  assert.equal(session.ui.selectedRunId, 'run_old_dup');
  let frame = paint(session);
  const alpha = stationKeyFor(session, 'alpha');
  const oldPoint = taskRowPoint(session, frame, alpha, `node:run_old_dup:old_node`);
  const oldTarget = targetAt(session, oldPoint.x, oldPoint.y);
  assert.equal(oldTarget.kind, 'agent-task');
  assert.equal(oldTarget.nodeId, 'old_node');
  assert.equal(dispatchTarget(session, oldTarget), true);
  assert.equal(session.ui.runIndex, oldIndex);
  assert.equal(session.ui.selectedRunId, 'run_old_dup');
  assert.equal(session.ui.selectedNodeId, 'old_node');
  assert.equal(session.ui.selectedTaskId, 'st_dup');
  assert.equal(session.ui.selectedTaskUnlinked, false);
  assert.equal(session.ui.focus, 'tasks');
  ensureSelectionState(session.ui, snapshot);
  assert.equal(session.ui.selectedNodeId, 'old_node', 'reconcile never remaps to nodeForTask first match');
  frame = paint(session);
  assert.equal(frame.detailsKey, 'task:st_dup');
  assert.equal(frame.run.id, 'run_old_dup');

  // Duplicate task id within one station: two distinct node-keyed rows.
  const sameRun = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'dup-same-run',
    runs: [{
      id: 'run_same', name: 'Same run', status: 'running',
      createdAt: '2026-12-16T11:00:00.000Z',
      nodes: [
        node('dup1', 'pending', 'st_same', 'alpha', { label: 'Dup first', percent: 0 }),
        node('dup2', 'running', 'st_same', 'alpha', { label: 'Dup second', percent: 50 }),
      ],
      edges: [],
    }],
    tasks: [task('st_same', 'Same task', 'running', 'alpha', { percent: 50 })],
  });
  const same = sessionFor();
  same.acceptSnapshot(sameRun, { silent: true });
  same.setViewLayer('agent', { persist: false });
  frame = paint(same);
  const sameAlpha = stationKeyFor(same, 'alpha');
  const rows = rowsFor(same, sameAlpha);
  assert.deepEqual(rows.map(row => row.nodeId).sort(), ['dup1', 'dup2']);
  const firstPoint = taskRowPoint(same, frame, sameAlpha, 'node:run_same:dup2');
  const firstTarget = targetAt(same, firstPoint.x, firstPoint.y);
  assert.equal(firstTarget.nodeId, 'dup2');
  assert.equal(dispatchTarget(same, firstTarget), true);
  assert.equal(same.ui.selectedNodeId, 'dup2');
  assert.equal(same.ui.selectedTaskId, 'st_same');
  ensureSelectionState(same.ui, sameRun);
  assert.equal(same.ui.selectedNodeId, 'dup2');
  assert.equal(nodeForTask(sameRun, 'st_same').node.id, 'dup1');
});

test('selectAgentTask (c) virtual in-display member selects its actual run node and task', () => {
  const session = sessionFor();
  session.acceptSnapshot(orphanInDisplaySnapshot(), { silent: true });
  session.setViewLayer('agent', { persist: false });
  let frame = paint(session);
  const alpha = stationKeyFor(session, 'alpha');
  const stationRect = frame.hitboxes.stations.get(alpha);
  assert.ok(stationRect);
  assert.equal(dispatchTarget(session, targetAt(session, stationRect.x + 1, stationRect.y + 1)), true);
  assert.equal(session.ui.selectedNodeId, 'st_a');
  frame = paint(session);
  const point = taskRowPoint(session, frame, alpha, 'node:orphan:tasks:st_a');
  const target = targetAt(session, point.x, point.y);
  assert.equal(target.kind, 'agent-task');
  assert.equal(target.nodeId, 'st_a');
  assert.equal(target.taskId, 'st_a');
  assert.equal(dispatchTarget(session, target), true);
  assert.equal(session.ui.selectedNodeId, 'st_a');
  assert.equal(session.ui.selectedTaskId, 'st_a');
  assert.equal(session.ui.selectedTaskUnlinked, false);
  assert.equal(session.ui.focus, 'tasks');
  assert.equal(isVirtualRun(session.snapshot.runs[session.ui.runIndex]), true);
  ensureSelectionState(session.ui, session.snapshot);
  assert.equal(session.ui.selectedNodeId, 'st_a');
  assert.equal(session.ui.selectedTaskId, 'st_a');
  assert.equal(session.ui.selectedTaskUnlinked, false);
  frame = paint(session);
  assert.equal(frame.detailsKey, 'task:st_a');
  assert.match(frame.text, /TASK · st_a/);
  const overlay = buildGraphOverlay(
    { stations: fullStationRoster(session.snapshot.runs[0]).stations },
    { selectedNodeId: session.ui.selectedNodeId, selectedTaskId: session.ui.selectedTaskId },
  );
  assert.equal(overlay.selectedStationKey, alpha);
});

test('selectAgentTask (d) virtual beyond-cap task row selects an unlinked task and keeps the station list visible', () => {
  const snapshot = cappedOrphanSnapshot();
  const session = sessionFor({ width: 70, height: 24 });
  session.acceptSnapshot(snapshot, { silent: true });
  session.setViewLayer('agent', { persist: false });
  const virtualIndex = session.snapshot.runs.findIndex(isVirtualRun);
  assert.ok(virtualIndex >= 0);
  assert.equal(session.snapshot.runs[virtualIndex].nodes.length, 4096);
  const run = session.snapshot.runs[virtualIndex];
  const roster = fullStationRoster(run);
  const stationB = roster.stations.find(station => station.agent === 'B');
  assert.ok(stationB);
  assert.equal(stationB.members.length, 4);
  assert.equal(stationB.members.every(member => member.nodeId == null), true);

  let frame = paint(session, { width: 70, height: 24 });
  const rosterPoint = stationRowPoint(frame, session, stationB.key);
  const stationTarget = targetAt(session, rosterPoint.x, rosterPoint.y);
  assert.deepEqual(stationTarget, {
    kind: 'station', stationKey: stationB.key, nodeId: null, taskId: stationB.primaryNode.taskId,
  });
  assert.equal(stationTarget.taskId, 'b4098');
  assert.equal(dispatchTarget(session, stationTarget), true);
  assert.equal(session.ui.runIndex, virtualIndex);
  assert.equal(session.ui.selectedNodeId, undefined);
  assert.equal(session.ui.selectedTaskId, 'b4098', 'task-backed station selects its first task row');
  assert.equal(session.ui.selectedTaskUnlinked, true);
  assert.equal(session.ui.focus, 'agents');
  assert.equal(session.ui.agentTasksScrollTarget, 0, 'station selection does not use the task reveal target');

  frame = paint(session, { width: 70, height: 24 });
  assert.equal(frame.scroll.agentTasks.contentH, 4, 'post-4096 station task list stays visible');
  assert.match(frame.text, /AGENT TASKS · @B/);
  assert.match(frame.text, /Alpha/);
  assert.match(frame.text, /Beta/);

  const point = taskRowPoint(session, frame, stationB.key, 'task:b4097');
  const target = targetAt(session, point.x, point.y);
  assert.equal(target.kind, 'agent-task');
  assert.equal(target.nodeId, null);
  assert.equal(target.taskId, 'b4097');
  assert.equal(target.rowKey, 'task:b4097');
  assert.equal(dispatchTarget(session, target), true);
  assert.equal(session.ui.runIndex, virtualIndex, 'keeps the current virtual run index');
  assert.equal(session.ui.selectedRunId, run.id);
  assert.equal(session.ui.selectedNodeId, undefined, 'beyond-cap rows never map to a wrong node');
  assert.equal(session.ui.selectedTaskId, 'b4097');
  assert.equal(session.ui.selectedTaskUnlinked, true);
  assert.equal(session.ui.focus, 'tasks');
  ensureSelectionState(session.ui, session.snapshot);
  assert.equal(session.ui.selectedNodeId, undefined);
  assert.equal(session.ui.selectedTaskId, 'b4097');
  assert.equal(session.ui.selectedTaskUnlinked, true);
  frame = paint(session, { width: 70, height: 24 });
  assert.equal(frame.detailsKey, 'task:b4097');
  assert.match(frame.text, /TASK · b4097/);
  assert.equal(frame.scroll.agentTasks.contentH, 4, 'the post-4096 station rows remain derivable');
  const selectedRows = stationTaskRows(run, stationB.key, {
    selectedNodeId: session.ui.selectedNodeId,
    selectedTaskId: session.ui.selectedTaskId,
  });
  assert.equal(selectedRows.find(row => row.taskId === 'b4097').selected, true);
  const stationBAfter = fullStationRoster(run).stations.find(station => station.key === stationB.key);
  assert.equal(stationBAfter.members.some(member => member.taskId === session.ui.selectedTaskId), true);
});

test('selectAgentTask (e) run overview clears the station/task subject and paints RUN SUMMARY', () => {
  for (const [width, height] of [[140, 42], [70, 24]]) {
    const session = sessionFor({ width, height });
    session.acceptSnapshot(multiRunSnapshot(), { silent: true });
    session.setViewLayer('agent', { persist: false });
    let frame = paint(session, { width, height });
    const alpha = stationKeyFor(session, 'alpha');
    const stationRows = rowsFor(session, alpha);
    const rowTarget = {
      kind: 'agent-task', runId: 'run_current', stationKey: alpha,
      nodeId: stationRows[0].nodeId, taskId: stationRows[0].taskId, rowKey: stationRows[0].key,
    };
    assert.equal(session.selectAgentTask(rowTarget), true);
    assert.equal(session.ui.selectedTaskId, stationRows[0].taskId);

    session.selectRunFromPointer('run_current');
    assert.equal(session.ui.runOverview, true);
    assert.equal(session.ui.selectedNodeId, undefined);
    assert.equal(session.ui.selectedTaskId, undefined);
    assert.equal(session.ui.selectedTaskUnlinked, false);
    assert.equal(session.ui.focus, 'details');
    assert.equal(session.selectAgentTask(rowTarget), false, 'overview rejects a task subject');
    assert.equal(session.ui.selectedNodeId, undefined);
    assert.equal(session.ui.selectedTaskId, undefined);
    frame = paint(session, { width, height });
    assert.equal(frame.detailsKey, 'run:run_current');
    assert.equal(frame.scroll.agentTasks.contentH, 0, 'run overview paints the empty AGENT TASKS state');
    if (width >= 112) assert.match(frame.text, /RUN SUMMARY/);
    else assert.match(frame.text, /RUN ·/);
  }
});

// ---------------------------------------------------------------------------
// station click, task list visibility, focus ownership and reveal
// ---------------------------------------------------------------------------

test('clicking a station selects its displayed/primary member, focuses agents and shows every task row', () => {
  for (const [width, height] of [[140, 42], [111, 40], [70, 24]]) {
    const session = sessionFor({ width, height });
    session.acceptSnapshot(multiRunSnapshot(), { silent: true });
    session.setViewLayer('agent', { persist: false });
    let frame = paint(session, { width, height });
    const alpha = stationKeyFor(session, 'alpha');
    const station = fullStationRoster(session.snapshot.runs[0]).stations.find(item => item.key === alpha);
    let point;
    if (width >= 112) {
      const rect = frame.hitboxes.stations.get(alpha);
      assert.ok(rect);
      point = { x: rect.x + 1, y: rect.y + 1 };
    } else {
      point = stationRowPoint(frame, session, alpha);
    }
    const target = targetAt(session, point.x, point.y);
    assert.equal(target.kind, 'station');
    assert.equal(target.stationKey, alpha);
    assert.equal(target.nodeId, station.primaryNode.nodeId);
    assert.equal(dispatchTarget(session, target), true);
    assert.equal(session.ui.selectedNodeId, station.primaryNode.nodeId);
    assert.equal(session.ui.selectedTaskId, station.primaryNode.taskId);
    assert.equal(session.ui.selectedTaskUnlinked, false);
    assert.equal(session.ui.focus, 'agents');
    frame = paint(session, { width, height });
    assert.equal(frame.scroll.agentTasks.contentH, 2, `${width}: full station task list`);
    assert.match(frame.text, /AGENT TASKS · @alpha/);
    assert.match(frame.text, /Alpha one/);
    assert.match(frame.text, /Alpha two/);
  }
});

test('real viewer pointer routing dispatches station and agent-task hits to the session commands', async () => {
  for (const [width, height] of [[140, 42], [70, 24]]) {
    const viewer = await makeViewer({ width, height });
    const alpha = stationKeyFor(viewer, 'alpha');
    const run = viewer.snapshot.runs[viewer.ui.runIndex];
    let frame = viewer.lastRender;
    let point;
    if (width >= 112) {
      const rect = frame.hitboxes.stations.get(alpha);
      assert.ok(rect);
      point = { x: rect.x + 1, y: rect.y + 1 };
    } else {
      const geometry = agentRosterLayout(frame.layout.agents, fullStationRoster(run).stations, {
        scroll: viewer.ui.agentScroll ?? viewer.ui.agentScrollTarget,
      });
      const index = geometry.visible.findIndex(station => station.key === alpha);
      point = { x: frame.layout.agents.x + 2, y: geometry.contentTop + index };
    }
    viewer.selectAt(point.x, point.y);
    assert.equal(viewer.ui.focus, 'agents');
    assert.equal(viewer.ui.selectedNodeId, 'n1');
    assert.equal(viewer.ui.selectedTaskId, 't1');
    viewer.draw();
    frame = viewer.lastRender;
    const rows = stationTaskRows(run, alpha, {
      selectedNodeId: viewer.ui.selectedNodeId,
      selectedTaskId: viewer.ui.selectedTaskId,
    });
    const geometry = agentTaskListLayout(frame.layout.taskList, rows, {
      scroll: viewer.ui.agentTasksScroll ?? viewer.ui.agentTasksScrollTarget,
      compact: frame.layout.layout !== 'investigation',
    });
    const rowIndex = geometry.visible.findIndex(row => row.nodeId === 'n2');
    assert.ok(rowIndex >= 0);
    viewer.selectAt(geometry.contentX + 1, geometry.contentTop + rowIndex * geometry.rowHeight + 1);
    assert.equal(viewer.ui.focus, 'tasks');
    assert.equal(viewer.ui.selectedNodeId, 'n2');
    assert.equal(viewer.ui.selectedTaskId, 't2');
    viewer.draw();
    assert.equal(viewer.lastRender.detailsKey, 'task:t2');
  }
});

test('Agent focus ownership keeps node-only and duplicate task rows on their clicked node', () => {
  const snapshot = duplicateSnapshot();
  const ui = {
    viewLayer: 'agent', runIndex: 0, selectedRunId: 'run_active',
    selectedNodeId: 'active_node', selectedTaskId: 'missing_id',
    selectedTaskUnlinked: false, focus: 'agents', lastFocus: 'agents',
    runOverview: false, folded: new Set(), foldedByRun: new Map(),
    foldedStations: new Set(), foldedStationsByRun: new Map(),
  };
  ensureSelectionState(ui, snapshot);
  assert.equal(ui.selectedNodeId, 'active_node', 'agents focus owns the node subject');
  assert.equal(ui.selectedTaskId, undefined);
  assert.equal(ui.selectedTaskUnlinked, false);

  const nodeOnly = nodeOnlySnapshot();
  const nodeOnlyUi = {
    viewLayer: 'agent', runIndex: 0, selectedRunId: 'run_node_only',
    selectedNodeId: 'node_only', selectedTaskId: undefined,
    selectedTaskUnlinked: false, focus: 'tasks', lastFocus: 'tasks',
    runOverview: false, folded: new Set(), foldedByRun: new Map(),
    foldedStations: new Set(), foldedStationsByRun: new Map(),
  };
  ensureSelectionState(nodeOnlyUi, nodeOnly);
  assert.equal(nodeOnlyUi.selectedNodeId, 'node_only');
  assert.equal(nodeOnlyUi.selectedTaskId, undefined);
  assert.equal(nodeOnlyUi.focus, 'tasks');
});

test('selectAgentTask and cycle reveal the selected agent task row into agentTasksScrollTarget', () => {
  const tasks = Array.from({ length: 12 }, (_, index) => task(
    `t${index}`, `Task ${String(index).padStart(2, '0')}`, index === 0 ? 'running' : 'pending', 'alpha',
    { percent: index * 5 },
  ));
  const snapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'reveal-agent-tasks',
    runs: [{
      id: 'run_reveal', name: 'Reveal run', status: 'running',
      createdAt: '2026-12-16T11:00:00Z',
      nodes: tasks.map((item, index) => node(
        `n${index}`, index === 0 ? 'running' : 'pending', item.id, 'alpha', { startedAt: STARTED },
      )),
      edges: [],
    }],
    tasks,
  });
  const session = sessionFor();
  session.acceptSnapshot(snapshot, { silent: true });
  session.setViewLayer('agent', { persist: false });
  let frame = paint(session);
  const alpha = stationKeyFor(session, 'alpha');
  const station = fullStationRoster(session.snapshot.runs[0]).stations[0];
  assert.equal(dispatchTarget(session, {
    kind: 'station', stationKey: alpha, nodeId: station.primaryNode.nodeId,
  }), true);
  frame = paint(session);
  const rows = rowsFor(session, alpha);
  assert.equal(rows.length, 12);
  const geometry = agentTaskListLayout(frame.layout.taskList, rows, {
    scroll: session.ui.agentTasksScrollTarget,
    compact: false,
  });
  assert.ok(geometry.viewportRows > 0 && geometry.viewportRows < rows.length);
  const last = rows.at(-1);
  const target = {
    kind: 'agent-task', runId: 'run_reveal', stationKey: alpha,
    nodeId: last.nodeId, taskId: last.taskId, rowKey: last.key,
  };
  assert.equal(session.selectAgentTask(target), true);
  assert.ok(session.ui.agentTasksScrollTarget > 0, 'row selection reveals a row below the viewport');
  const revealedIndex = rows.findIndex(row => row.key === last.key);
  assert.ok(session.ui.agentTasksScrollTarget <= revealedIndex);
  assert.ok(revealedIndex < session.ui.agentTasksScrollTarget + geometry.viewportRows);
  assert.equal(session.ui.agentTasksScroll, session.ui.agentTasksScrollTarget);

  // Tab wraps through task rows and keeps revealing the selected row.
  session.ui.agentTasksScrollTarget = 0;
  session.ui.agentTasksScroll = 0;
  session.ui.focus = 'tasks';
  for (let step = 0; step < rows.length; step += 1) session.cycle(1);
  assert.equal(session.ui.focus, 'tasks');
  assert.equal(session.ui.selectedTaskId, last.taskId);
  assert.ok(session.ui.agentTasksScrollTarget > 0, 'cycle selection reveals the wrapped row');
});

// ---------------------------------------------------------------------------
// Tab, n/N, folds, filter, z, follow, history and overview
// ---------------------------------------------------------------------------

test('Tab and n/N walk stations and task rows in Agent wide and narrow layers', async () => {
  for (const [width, height] of [[140, 42], [70, 24]]) {
    const viewer = await makeViewer({ width, height });
    viewer.ui.focus = 'agents';
    viewer.ui.selectedNodeId = 'n1';
    viewer.ui.selectedTaskId = 't1';
    viewer.ensureSelection();
    viewer.draw();

    // Hardcoded reading order: alpha(n1/t1) -> beta(n3/t3) -> gamma(n5/t5) -> wrap.
    press(viewer, 'Tab', 'tab');
    assert.equal(viewer.ui.focus, 'agents');
    assert.equal(viewer.ui.selectedNodeId, 'n3', `${width}: Tab next station node`);
    assert.equal(viewer.ui.selectedTaskId, 't3', `${width}: Tab next station task`);
    press(viewer, 'Tab', 'tab');
    assert.equal(viewer.ui.selectedNodeId, 'n5', `${width}: Tab advances to gamma`);
    assert.equal(viewer.ui.selectedTaskId, 't5');
    viewer.handleKey('Tab', { sequence: 'Tab', name: 'tab', shift: true });
    assert.equal(viewer.ui.selectedNodeId, 'n3', `${width}: Shift+Tab prev station`);
    assert.equal(viewer.ui.selectedTaskId, 't3');

    // n/N follow the same hardcoded station order and keep agents focus.
    press(viewer, 'N');
    assert.equal(viewer.ui.focus, 'agents');
    assert.equal(viewer.ui.selectedNodeId, 'n1', `${width}: N previous station`);
    assert.equal(viewer.ui.selectedTaskId, 't1');
    press(viewer, 'n');
    assert.equal(viewer.ui.selectedNodeId, 'n3', `${width}: n next station`);
    assert.equal(viewer.ui.selectedTaskId, 't3');
    press(viewer, 'n');
    assert.equal(viewer.ui.selectedNodeId, 'n5', `${width}: n advances to gamma`);
    assert.equal(viewer.ui.selectedTaskId, 't5');
    press(viewer, 'N');
    assert.equal(viewer.ui.selectedNodeId, 'n3', `${width}: N steps back`);
    assert.equal(viewer.ui.selectedTaskId, 't3');
    press(viewer, 'N');
    assert.equal(viewer.ui.selectedNodeId, 'n1', `${width}: N wraps to alpha`);
    assert.equal(viewer.ui.selectedTaskId, 't1');

    // Focus tasks: alpha rows are hardcoded [n1/t1, n2/t2], wrapping both ways.
    viewer.ui.selectedNodeId = 'n1';
    viewer.ui.selectedTaskId = 't1';
    viewer.ui.focus = 'tasks';
    viewer.ensureSelection();
    viewer.draw();
    press(viewer, 'Tab', 'tab');
    assert.equal(viewer.ui.focus, 'tasks');
    assert.equal(viewer.ui.selectedNodeId, 'n2', `${width}: Tab next task row node`);
    assert.equal(viewer.ui.selectedTaskId, 't2', `${width}: Tab next task row task`);
    press(viewer, 'Tab', 'tab');
    assert.equal(viewer.ui.selectedNodeId, 'n1', `${width}: Tab wraps task rows`);
    assert.equal(viewer.ui.selectedTaskId, 't1');
    press(viewer, 'n');
    assert.equal(viewer.ui.focus, 'tasks');
    assert.equal(viewer.ui.selectedNodeId, 'n2', `${width}: n next task row node`);
    assert.equal(viewer.ui.selectedTaskId, 't2');
    press(viewer, 'n');
    assert.equal(viewer.ui.selectedNodeId, 'n1', `${width}: n wraps task rows`);
    assert.equal(viewer.ui.selectedTaskId, 't1');
    press(viewer, 'N');
    assert.equal(viewer.ui.selectedNodeId, 'n2', `${width}: N previous task row node`);
    assert.equal(viewer.ui.selectedTaskId, 't2');
    viewer.draw();
    assert.equal(viewer.lastRender.detailsKey, 'task:t2');
  }
});

test('Agent station fold resolves duplicate task ids by selected-node station', async () => {
  const snapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'dup-station-fold',
    updatedAt: '2026-12-16T12:00:00Z',
    runs: [{
      id: 'run_dup_fold', name: 'Dup fold', status: 'running',
      createdAt: '2026-12-16T11:00:00Z',
      nodes: [
        node('a1', 'running', 'shared', 'alpha', { startedAt: STARTED, percent: 50 }),
        node('b1', 'running', 'shared', 'beta', { startedAt: STARTED, percent: 50 }),
      ],
      edges: [],
    }],
    tasks: [task('shared', 'Shared task', 'running', 'alpha', { percent: 50 })],
  });
  const alphaKey = JSON.stringify(['agent', 'alpha']);
  const betaKey = JSON.stringify(['agent', 'beta']);
  assert.equal(fullStationRoster(snapshot.runs[0]).stations.find(s => s.key === betaKey).members[0].taskId, 'shared');

  const session = sessionFor();
  session.acceptSnapshot(snapshot, { silent: true });
  session.setViewLayer('agent', { persist: false });
  let frame = paint(session);
  const betaRect = frame.hitboxes.stations.get(betaKey);
  assert.ok(betaRect);
  const stationHit = targetAt(session, betaRect.x + 1, betaRect.y + 1);
  assert.equal(stationHit.stationKey, betaKey);
  assert.equal(stationHit.nodeId, 'b1');
  assert.equal(dispatchTarget(session, stationHit), true);
  assert.equal(session.ui.selectedNodeId, 'b1');
  assert.equal(session.ui.selectedTaskId, 'shared');
  assert.equal(session.ui.focus, 'agents');
  session.foldSelectedNode();
  assert.deepEqual([...session.ui.foldedStations], [betaKey], 'beta folds, never earlier alpha');
  assert.equal(session.ui.foldedStations.has(alphaKey), false);
  session.foldSelectedNode();
  assert.equal(session.ui.foldedStations.size, 0, 'second fold unfolds beta');

  assert.equal(session.selectAgentTask({
    kind: 'agent-task', runId: 'run_dup_fold', stationKey: betaKey,
    nodeId: 'b1', taskId: 'shared', rowKey: 'node:run_dup_fold:b1',
  }), true);
  assert.equal(session.ui.selectedNodeId, 'b1');
  assert.equal(session.ui.focus, 'tasks');
  session.foldSelectedNode();
  assert.deepEqual([...session.ui.foldedStations], [betaKey], 'exact b1 row folds beta');
  session.foldSelectedNode();
  assert.equal(session.ui.foldedStations.size, 0);

  const viewer = await makeViewer({ snapshot });
  const viewerBeta = viewer.lastRender.hitboxes.stations.get(betaKey);
  assert.ok(viewerBeta);
  viewer.selectAt(viewerBeta.x + 1, viewerBeta.y + 1);
  viewer.draw();
  assert.equal(viewer.ui.selectedNodeId, 'b1');
  assert.equal(viewer.ui.selectedTaskId, 'shared');
  press(viewer, ' ', ' ');
  assert.deepEqual([...viewer.ui.foldedStations], [betaKey], 'Space folds the selected beta station');
  press(viewer, '\r', 'return');
  assert.equal(viewer.ui.foldedStations.size, 0, 'Enter unfolds beta');
});

test('Enter/Space folds stations session-only in Agent while DAG node folds persist only in DAG', async () => {
  const saves = [];
  const bound = createViewerSession({
    statePath: '/tmp/agent-fold-sidecar',
    loadViewStateFn: async (_path, sessionId) => ({ version: 1, sessionId, expanded: {}, viewLayer: 'agent' }),
    saveViewStateFn: async (_path, view) => { saves.push(structuredClone(view)); },
    requestRepaint: noop,
    draw: noop,
  });
  bound.ui.follow = false;
  bound.acceptSnapshot(multiRunSnapshot(), { silent: true });
  await bound.syncViewState();
  bound.setViewLayer('agent', { persist: false });
  const alpha = stationKeyFor(bound, 'alpha');
  const station = fullStationRoster(bound.snapshot.runs[0]).stations.find(item => item.key === alpha);
  bound.ui.selectedNodeId = station.primaryNode.nodeId;
  bound.ui.selectedTaskId = station.primaryNode.taskId;
  bound.ui.focus = 'agents';
  const savesBefore = saves.length;
  bound.foldSelectedNode();
  assert.equal(bound.ui.foldedStations.has(alpha), true, 'Space/Enter folds the selected station in Agent');
  assert.equal(saves.length, savesBefore, 'Agent station fold never persists');
  assert.equal([...bound.ui.foldedStations].some(key => key.includes('alpha')), true);
  bound.foldSelectedNode();
  assert.equal(bound.ui.foldedStations.has(alpha), false);
  assert.equal(saves.length, savesBefore);

  // DAG layer folds the selected node and writes the view sidecar.
  bound.setViewLayer('dag', { persist: false });
  bound.ui.selectedNodeId = 'n1';
  bound.ui.selectedTaskId = 't1';
  bound.ui.focus = 'graph';
  bound.foldSelectedNode();
  await bound.flushPendingWrites();
  assert.equal(bound.ui.folded.has('n1'), true, 'DAG fold writes the task node fold');
  assert.equal(saves.length, savesBefore + 1, 'DAG node fold persists');
  assert.equal(saves.at(-1).expanded[JSON.stringify(['run_current', 'n1'])], false);
  assert.equal(bound.ui.foldedStations.has(alpha), false, 'station folds stay session-only');

  const viewer = await makeViewer();
  viewer.ui.selectedNodeId = 'n1';
  viewer.ui.selectedTaskId = 't1';
  viewer.ui.focus = 'agents';
  viewer.draw();
  press(viewer, ' ', ' ');
  assert.equal(viewer.ui.foldedStations.size, 1, 'Space in the viewer folds the station');
  press(viewer, '\r', 'return');
  assert.equal(viewer.ui.foldedStations.size, 0, 'Enter unfolds the station');
});

test('filter and fold never change station task membership while z/follow/filter stay shared', async () => {
  const session = sessionFor();
  session.acceptSnapshot(multiRunSnapshot(), { silent: true });
  session.setViewLayer('agent', { persist: false });
  let frame = paint(session);
  const alpha = stationKeyFor(session, 'alpha');
  const station = fullStationRoster(session.snapshot.runs[0]).stations.find(item => item.key === alpha);
  session.ui.selectedNodeId = station.primaryNode.nodeId;
  session.ui.selectedTaskId = station.primaryNode.taskId;
  session.ui.focus = 'agents';
  session.ui.graphFilter = 'failed';
  session.ensureSelection();
  frame = paint(session);
  assert.equal(frame.scroll.agentTasks.contentH, 2, 'filter does not drop station task rows');
  const filteredRows = stationTaskRows(session.snapshot.runs[0], alpha, {
    selectedNodeId: session.ui.selectedNodeId,
    selectedTaskId: session.ui.selectedTaskId,
    graphFilter: 'failed',
  });
  assert.equal(filteredRows.length, 2);
  assert.equal(filteredRows.every(row => row.matched === false), true);

  session.foldSelectedNode();
  assert.equal(session.ui.foldedStations.has(alpha), true);
  frame = paint(session);
  assert.equal(frame.scroll.agentTasks.contentH, 2, 'fold does not drop station task rows');
  assert.equal(frame.graph.layout.boxes.get(alpha).h, 3, 'folded station card is compact');
  session.ui.graphFilter = 'all';
  session.foldSelectedNode();

  // z focuses the task-level subgraph in the Agent layer.
  session.ui.selectedNodeId = 'n3';
  session.ui.selectedTaskId = 't3';
  session.ui.focus = 'agents';
  session.ensureSelection();
  frame = paint(session);
  const gamma = stationKeyFor(session, 'gamma');
  session.focusGraphNode();
  assert.equal(session.ui.graphFocus, 'n3');
  session.ensureSelection();
  frame = paint(session);
  assert.equal(frame.layout?.layer, 'agent');
  assert.equal(frame.graph.layout.boxes.has(gamma), false, 'z excludes stations outside the focused subgraph');
  assert.equal(frame.graph.layout.boxes.size, 2);
  session.ui.graphFilter = 'running';
  frame = paint(session);
  assert.equal(frame.scroll.agentTasks.contentH, 2, 'task rows stay complete under z + filter');

  // follow moves the subject to the running target, focuses agents and keeps
  // the shared task-level filter.
  session.ui.follow = true;
  session.ui.followTarget = { kind: 'node', runId: 'run_current', nodeId: 'n1', taskId: 't1' };
  session.follow();
  assert.equal(session.ui.selectedNodeId, 'n1');
  assert.equal(session.ui.selectedTaskId, 't1');
  assert.equal(session.ui.focus, 'agents');
  assert.equal(session.ui.graphFilter, 'running');
  frame = paint(session);
  assert.equal(frame.detailsKey, 'node:run_current:n1');
  assert.match(frame.text, /AGENT TASKS · @alpha/);

  // Narrow duty keeps an explicit RUNS focus during follow while moving the
  // subject; task focus moves to agents in the Agent layer.
  const narrow = sessionFor({ width: 70, height: 24 });
  narrow.acceptSnapshot(multiRunSnapshot(), { silent: true });
  narrow.setViewLayer('agent', { persist: false });
  narrow.ui.follow = true;
  narrow.ui.followTarget = { kind: 'node', runId: 'run_current', nodeId: 'n3', taskId: 't3' };
  narrow.ui.focus = 'runs';
  narrow.follow();
  assert.equal(narrow.ui.selectedNodeId, 'n3');
  assert.equal(narrow.ui.focus, 'runs');
  narrow.ui.focus = 'tasks';
  narrow.follow();
  assert.equal(narrow.ui.focus, 'agents', 'Agent follow lands on agents from task focus');
});

test('historical run switch and run overview update the station/task list/details and survive w round-trips', async () => {
  for (const [width, height] of [[140, 42], [70, 24]]) {
    const viewer = await makeViewer({ width, height });
    viewer.ui.follow = false;
    viewer.ui.selectedNodeId = 'n1';
    viewer.ui.selectedTaskId = 't1';
    viewer.ui.focus = 'agents';
    viewer.ensureSelection();
    viewer.draw();

    press(viewer, '\x1b[C', 'right');
    assert.equal(viewer.ui.selectedRunId, 'run_old');
    assert.equal(viewer.ui.selectedNodeId, 'old1');
    assert.equal(viewer.ui.focus, 'agents');
    viewer.draw();
    assert.match(viewer.lastRender.text, /AGENT TASKS · @gamma/);
    assert.match(viewer.lastRender.text, /Old task one/);
    assert.match(viewer.lastRender.text, /Old task two/);
    assert.equal(viewer.lastRender.detailsKey, 'node:run_old:old1');

    // Clicking the historical RUNS row opens its run overview and empty task list.
    const oldRect = viewer.lastRender.hitboxes.runs.get('run_old');
    assert.ok(oldRect);
    viewer.selectAt(oldRect.x + 1, oldRect.y);
    assert.equal(viewer.ui.runOverview, true);
    assert.equal(viewer.ui.selectedRunId, 'run_old');
    assert.equal(viewer.ui.selectedNodeId, undefined);
    assert.equal(viewer.ui.selectedTaskId, undefined);
    assert.equal(viewer.ui.focus, 'details');
    viewer.draw();
    assert.equal(viewer.lastRender.detailsKey, 'run:run_old');
    assert.equal(viewer.lastRender.scroll.agentTasks.contentH, 0, 'run overview paints the empty AGENT TASKS state');
    if (width >= 112) assert.match(viewer.lastRender.text, /RUN SUMMARY/);

    // w round-trip preserves the historical overview, selection and details.
    press(viewer, 'w');
    assert.equal(viewer.ui.viewLayer, 'dag');
    assert.equal(viewer.ui.runOverview, true);
    assert.equal(viewer.ui.focus, 'details');
    viewer.draw();
    assert.equal(viewer.lastRender.detailsKey, 'run:run_old');
    if (width >= 112) assert.match(viewer.lastRender.text, /RUN SUMMARY/);
    assert.equal(viewer.lastRender.hitboxes.stations.size, 0);
    press(viewer, 'w');
    assert.equal(viewer.ui.viewLayer, 'agent');
    assert.equal(viewer.ui.runOverview, true);
    assert.equal(viewer.ui.focus, 'details');
    viewer.draw();
    assert.equal(viewer.lastRender.detailsKey, 'run:run_old');
    assert.equal(viewer.lastRender.scroll.agentTasks.contentH, 0);

    // Backspace shows the run overview from a node subject; clicking RUNS
    // switches to another historical overview and updates details.
    viewer.ui.runOverview = false;
    viewer.ui.focus = 'agents';
    viewer.ui.selectedNodeId = 'old1';
    viewer.ui.selectedTaskId = 'ot1';
    viewer.ensureSelection();
    viewer.draw();
    press(viewer, '\x7f', 'backspace');
    assert.equal(viewer.ui.runOverview, true);
    assert.equal(viewer.ui.selectedRunId, 'run_old');
    assert.equal(viewer.ui.focus, 'details');
    const currentRunIndex = viewer.snapshot.runs.findIndex(run => run.id === 'run_current');
    viewer.ui.runsScroll = currentRunIndex;
    viewer.ui.runsScrollTarget = currentRunIndex;
    viewer.draw();
    assert.equal(viewer.lastRender.detailsKey, 'run:run_old');
    const currentRect = viewer.lastRender.hitboxes.runs.get('run_current');
    assert.ok(currentRect);
    viewer.selectAt(currentRect.x + 1, currentRect.y);
    viewer.draw();
    assert.equal(viewer.ui.selectedRunId, 'run_current');
    assert.equal(viewer.lastRender.detailsKey, 'run:run_current');
    assert.equal(viewer.lastRender.scroll.agentTasks.contentH, 0);
    viewer.ui.runOverview = false;
    viewer.ui.focus = 'agents';
    viewer.ui.selectedNodeId = 'n1';
    viewer.ui.selectedTaskId = 't1';
    viewer.ensureSelection();
    viewer.draw();
    press(viewer, '\x1b[C', 'right');
    viewer.draw();
    assert.equal(viewer.lastRender.run.id, 'run_old');
    assert.equal(viewer.lastRender.detailsKey, 'node:run_old:old1');
    assert.match(viewer.lastRender.text, /AGENT TASKS · @gamma/);
  }
});

// ---------------------------------------------------------------------------
// stale hits, DAG parity and source guard
// ---------------------------------------------------------------------------

test('stale station, task and roster hits after reorder are rejected without wrong-subject fallback', () => {
  const snapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'stale-hits',
    runs: [{
      id: 'run_stale', name: 'Stale run', status: 'running',
      createdAt: '2026-12-16T11:00:00Z',
      nodes: [
        node('n1', 'running', 't1', 'alpha', { startedAt: STARTED }),
        node('n2', 'pending', 't2', 'alpha'),
        node('n3', 'pending', 't3', 'beta'),
      ],
      edges: [],
    }],
    tasks: [
      task('t1', 'Alpha one', 'running', 'alpha'),
      task('t2', 'Alpha two', 'pending', 'alpha'),
      task('t3', 'Beta one', 'pending', 'beta'),
    ],
  });
  const ui = {
    viewLayer: 'agent', runIndex: 0, selectedRunId: 'run_stale',
    selectedNodeId: 'n1', selectedTaskId: 't1', selectedTaskUnlinked: false,
    focus: 'agents', follow: false, language: 'en', graphFilter: 'all',
    folded: new Set(), foldedByRun: new Map(),
    foldedStations: new Set(), foldedStationsByRun: new Map(),
    runOverview: false, expanded: false, sidebar: true,
  };
  const vm = buildViewModel(snapshot, ui);
  const frame = renderApp(vm, { width: 140, height: 42, time: 0, now: NOW, palette, theme });
  attachFrame(vm, frame);
  const alpha = fullStationRoster(snapshot.runs[0]).stations.find(station => station.agent === 'alpha').key;
  const staleRect = frame.hitboxes.stations.get(alpha);
  assert.ok(staleRect);
  // Add a same-coordinate node hitbox: a stale station fallthrough would select it.
  const staleNode = { x: staleRect.x, y: staleRect.y, w: staleRect.w, h: staleRect.h };
  frame.hitboxes.nodes.set('n1', staleNode);

  const moved = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'stale-hits',
    runs: [{
      id: 'run_stale', name: 'Stale run', status: 'running',
      createdAt: '2026-12-16T11:00:00Z',
      nodes: [
        node('n1', 'running', 't1', 'changed', { startedAt: STARTED }),
        node('n2', 'pending', 't2', 'alpha'),
        node('n3', 'pending', 't3', 'beta'),
      ],
      edges: [],
    }],
    tasks: snapshot.tasks,
  });
  vm.snapshot = moved;
  assert.equal(hitTargetAt(vm, staleRect.x + 1, staleRect.y + 1), null,
    'a stale station member never falls through to a node hit');

  // Stale task row target: station key survives but the row key is gone.
  const session = sessionFor();
  session.acceptSnapshot(snapshot, { silent: true });
  session.setViewLayer('agent', { persist: false });
  session.ui.selectedNodeId = 'n2';
  session.ui.selectedTaskId = 't2';
  session.ui.focus = 'agents';
  let painted = paint(session);
  const alphaKey = stationKeyFor(session, 'alpha');
  const point = taskRowPoint(session, painted, alphaKey, 'node:run_stale:n1');
  const before = {
    nodeId: session.ui.selectedNodeId,
    taskId: session.ui.selectedTaskId,
    focus: session.ui.focus,
  };
  assert.equal(session.selectAgentTask({
    kind: 'agent-task', runId: 'run_stale', stationKey: alphaKey,
    nodeId: 'n1', taskId: 't1', rowKey: 'node:run_stale:removed',
  }), false);
  assert.deepEqual({
    nodeId: session.ui.selectedNodeId,
    taskId: session.ui.selectedTaskId,
    focus: session.ui.focus,
  }, before, 'a stale row key never selects another subject');

  // Reorder on the snapshot: the same pixels now resolve the fresh row there.
  const reordered = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'stale-hits',
    runs: [{
      id: 'run_stale', name: 'Stale run', status: 'running',
      createdAt: '2026-12-16T11:00:00Z',
      nodes: [
        node('n1', 'pending', 't1', 'alpha'),
        node('n2', 'running', 't2', 'alpha', { startedAt: STARTED }),
        node('n3', 'pending', 't3', 'beta'),
      ],
      edges: [],
    }],
    tasks: [
      task('t2', 'Alpha two', 'running', 'alpha'),
      task('t1', 'Alpha one', 'pending', 'alpha'),
      task('t3', 'Beta one', 'pending', 'beta'),
    ],
  });
  session.acceptSnapshot(reordered, { silent: true });
  session.ui.selectedNodeId = 'n1';
  session.ui.selectedTaskId = 't1';
  session.ui.focus = 'agents';
  painted = paint(session);
  const freshRows = rowsFor(session, alphaKey);
  const freshIndex = freshRows.findIndex(row => row.nodeId === 'n1');
  const freshGeometry = agentTaskListLayout(painted.layout.taskList, freshRows, {
    scroll: session.ui.agentTasksScroll ?? session.ui.agentTasksScrollTarget,
    compact: false,
  });
  const freshRow = freshGeometry.visible[freshIndex];
  assert.equal(freshRow?.nodeId, 'n1');
  const freshY = freshGeometry.contentTop + freshIndex * freshGeometry.rowHeight + 1;
  const freshTarget = hitTargetAt(session.vm, freshGeometry.contentX + 1, freshY);
  assert.equal(freshTarget.kind, 'agent-task');
  assert.equal(freshTarget.nodeId, freshRow.nodeId, 'fresh geometry wins over the stale hitbox');
  assert.equal(freshTarget.taskId, freshRow.taskId);

  // Wide displayed-member reorder inside one station rejects the stale member.
  const displaySnapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'stale-hits',
    runs: [{
      id: 'run_stale', name: 'Stale run', status: 'running',
      createdAt: '2026-12-16T11:00:00Z',
      nodes: [
        node('n1', 'pending', 't1', 'alpha'),
        node('n2', 'running', 't2', 'alpha', { startedAt: STARTED }),
        node('n3', 'running', 't3', 'beta', { startedAt: STARTED }),
      ],
      edges: [],
    }],
    tasks: snapshot.tasks,
  });
  const displayUi = {
    ...ui, viewLayer: 'agent', selectedNodeId: 'n3', selectedTaskId: 't3', focus: 'agents',
  };
  const displayVm = buildViewModel(displaySnapshot, displayUi);
  const displayFrame = renderApp(displayVm, { width: 140, height: 42, time: 0, now: NOW, palette, theme });
  attachFrame(displayVm, displayFrame);
  const oldAlphaRect = displayFrame.hitboxes.stations.get(alphaKey);
  assert.equal(oldAlphaRect.nodeId, 'n2');
  displayVm.snapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'stale-hits',
    runs: [{
      id: 'run_stale', name: 'Stale run', status: 'running',
      createdAt: '2026-12-16T11:00:00Z',
      nodes: [
        node('n1', 'running', 't1', 'alpha', { startedAt: STARTED }),
        node('n2', 'pending', 't2', 'alpha'),
        node('n3', 'running', 't3', 'beta', { startedAt: STARTED }),
      ],
      edges: [],
    }],
    tasks: snapshot.tasks,
  });
  assert.equal(hitTargetAt(displayVm, oldAlphaRect.x + 1, oldAlphaRect.y + 1), null,
    'a stale displayed station member is rejected even while still a member');

  // Narrow roster reorder: the old beta row coordinates now resolve alpha
  // through the current full station order, never the stale beta station key.
  const narrow = sessionFor({ width: 70, height: 24 });
  narrow.acceptSnapshot(snapshot, { silent: true });
  narrow.setViewLayer('agent', { persist: false });
  const narrowFrame = paint(narrow, { width: 70, height: 24 });
  const beta = stationKeyFor(narrow, 'beta');
  const rosterRow = stationRowPoint(narrowFrame, narrow, beta);
  const narrowTarget = targetAt(narrow, rosterRow.x, rosterRow.y);
  assert.equal(narrowTarget.kind, 'station');
  assert.equal(narrowTarget.stationKey, beta);
  const reorderedNarrow = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'stale-hits',
    runs: [{
      id: 'run_stale', name: 'Stale run', status: 'running',
      createdAt: '2026-12-16T11:00:00Z',
      nodes: [
        node('n1', 'pending', 't1', 'beta'),
        node('n2', 'running', 't2', 'alpha', { startedAt: STARTED }),
        node('n3', 'pending', 't3', 'beta'),
      ],
      edges: [],
    }],
    tasks: snapshot.tasks,
  });
  narrow.acceptSnapshot(reorderedNarrow, { silent: true });
  narrow.ui.runOverview = false;
  const alphaNow = stationKeyFor(narrow, 'alpha');
  const staleRowHit = hitTargetAt(narrow.vm, rosterRow.x, rosterRow.y);
  assert.equal(staleRowHit.kind, 'station');
  assert.equal(staleRowHit.stationKey, alphaNow, 'the old beta row coordinates resolve the current alpha row');
  assert.notEqual(staleRowHit.stationKey, beta);
  assert.equal(staleRowHit.nodeId, 'n2');
  assert.equal(narrow.selectStationFromPointer('missing_node', { stationKey: alphaNow }), false);
});

test('DAG layer hits and selection stay unchanged', () => {
  const snapshot = multiRunSnapshot();
  const ui = {
    viewLayer: 'dag', runIndex: 0, selectedRunId: 'run_current',
    selectedNodeId: 'n1', selectedTaskId: 't1', selectedTaskUnlinked: false,
    focus: 'graph', follow: false, language: 'en', graphFilter: 'all',
    folded: new Set(), foldedByRun: new Map(),
    foldedStations: new Set(), foldedStationsByRun: new Map(),
    runOverview: false, expanded: false, sidebar: true, tasksScroll: 0, tasksScrollTarget: 0,
  };
  const vm = buildViewModel(snapshot, ui);
  const frame = renderApp(vm, { width: 140, height: 42, time: 0, now: NOW, palette, theme });
  attachFrame(vm, frame);
  assert.equal(frame.hitboxes.graphTabs, undefined);
  assert.equal(frame.hitboxes.stations.size, 0);
  const nodeRect = frame.hitboxes.nodes.get('n1');
  assert.ok(nodeRect);
  assert.deepEqual(hitTargetAt(vm, nodeRect.x + 1, nodeRect.y), { kind: 'node', id: 'n1' });
  // DAG sidebar task rows remain geometry-based.
  const geometry = taskListLayout(frame.layout.sidebar, snapshot, ui);
  assert.ok(geometry);
  const row = geometry.visible.find(task => task.id === 't1');
  assert.ok(row);
  const rowIndex = geometry.visible.indexOf(row);
  const rowY = geometry.tasksY + rowIndex * 2;
  assert.equal(taskAtPoint(frame.layout.sidebar, snapshot, ui, geometry.x + 1, rowY)?.id, 't1');
  assert.deepEqual(hitTargetAt(vm, geometry.x + 1, rowY), { kind: 'task', id: 't1' });

  for (const [width, height, expectedFocus] of [[140, 42, 'graph'], [70, 24, 'cells']]) {
    const session = sessionFor({ width, height });
    session.acceptSnapshot(multiRunSnapshot(), { silent: true });
    session.setViewLayer('dag', { persist: false });
    session.ui.selectedNodeId = 'n1';
    session.ui.selectedTaskId = 't1';
    session.ui.focus = 'runs';
    paint(session, { width, height });
    assert.equal(session.selectStationFromPointer('n1'), true);
    assert.equal(session.ui.selectedNodeId, 'n1');
    assert.equal(session.ui.focus, expectedFocus, `${width}: DAG station node focuses ${expectedFocus}`);
    session.ui.focus = 'runs';
    assert.equal(session.selectStationFromPointer('missing_node'), false);
    assert.equal(session.ui.focus, 'runs', 'a stale DAG node leaves focus untouched');
  }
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
  assert.ok(hits.length > 0, 'legacy validation remains');
  assert.deepEqual([...new Set(hits.map(hit => hit.file))], ['view-state.mjs']);
  for (const hit of hits) {
    assert.ok(
      hit.text.startsWith('//') || hit.text.includes("hasOwn(saved, 'graphPerspective')"),
      `unexpected production read at ${hit.file}:${hit.line}: ${hit.text}`,
    );
  }
});
