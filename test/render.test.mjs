import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DemoEngine } from '../src/demo.mjs';
import { BOLD, Canvas, DIM } from '../src/canvas.mjs';
import { createFrameBuffers, graphCanvasFor } from '../src/frame-primitives.mjs';
import { normalizeSnapshot, modeFor } from '../src/model.mjs';
import { diagnosisFor } from '../src/diagnosis.mjs';
import {
  contrastRatio, dashboardLayout, detailsSubjectKey, navTasks, pillForeground, recordForSelection,
  renderApp, runListLayout, snapshotFreshness, taskAtPoint, taskListLayout,
} from '../src/render.mjs';
import { computeLayout, resetWireRaster, wireRasterStats } from '../src/graph.mjs';
import { regionAt } from '../src/scroll.mjs';
import {
  contrastRatio as themeContrastRatio, createTheme, paletteAt, paletteFor,
} from '../src/theme.mjs';
import { charWidth, segments, sparkline, width } from '../src/text.mjs';
import { withOrphanRun } from '../src/orphan-run.mjs';
import { invalidateOverlayHitboxes, modalFrame, modalListFrame } from '../src/render-overlays.mjs';
import { renderDuty } from '../src/render-duty.mjs';
import { t } from '../src/i18n.mjs';
import {
  agentSelectionFlowPhase, agentSelectionRainbowColor, kaomojiFrame, spinnerFrame,
} from '../src/graph-cells.mjs';
import { stationMemberMatchesFilter } from '../src/graph-scene.mjs';
import { renderNarrowAgentTasks } from '../src/render-agent.mjs';
import { renderFixtureFrame } from './frame-fixtures.mjs';

const now = 1_000_000;
const frameLines = result => result.text.split('\n');
const snapshot = normalizeSnapshot(new DemoEngine({ now, startOffset: 32_000 }).snapshot(now));
const palette = paletteAt(0);
const theme = createTheme({ palette, color: false });
const themeFor = () => ({ palette, theme });
const ui = {
  runIndex: 0, focus: 'graph', selectedNodeId: 'api', selectedTaskId: 'st_index',
  follow: false, motion: true, help: false, verbose: false, folded: new Set(),
  graphScroll: 0, graphScrollTarget: 0, manualScroll: false, paletteIndex: 0,
  sidebar: true, fps: 12, toasts: [], viewLayer: 'dag',
};

test('overlay modal scaffolding shares frame, count, filter, selection, and hitbox ownership', () => {
  const canvas = new Canvas(80, 24, { fg: palette.text, bg: palette.bg });
  const hitboxes = {};
  const frame = modalListFrame(canvas, 80, 24, {
    palette, time: 0, motion: false, title: 'Modal', w: 40, h: 12,
    hitboxes, panelKey: 'panel', count: 3, listHitboxKey: 'list',
    filter: { hitboxKey: 'filter', parts: [[' / query', { fg: palette.text }]] },
  });
  assert.deepEqual({ x: frame.x, y: frame.y, w: frame.w, h: frame.h }, { x: 20, y: 6, w: 40, h: 12 });
  assert.deepEqual(hitboxes.panel, { x: 20, y: 6, w: 40, h: 12 });
  assert.deepEqual(hitboxes.filter, { x: 21, y: 7, w: 38, h: 1 });
  assert.deepEqual([frame.listTop, frame.listBottom, frame.viewport], [8, 16, 8]);
  assert.equal(frame.selectRow(9), palette.selection);
  assert.equal(canvas.cell(21, 9).bg, palette.selection);
  frame.rowHitbox('row-1', 10);
  assert.deepEqual(hitboxes.list.get('row-1'), { x: 21, y: 10, w: 38, h: 1 });
  assert.match(canvas.toString(theme), / 3 /);

  const staticCanvas = new Canvas(80, 24, { fg: palette.text, bg: palette.bg });
  modalFrame(staticCanvas, 80, 24, {
    palette, time: 0, motion: true, title: 'Tour', w: 20, h: 6, staticBorder: true,
    hitboxes, hitboxKey: 'tour',
  });
  modalFrame(staticCanvas, 80, 24, {
    palette, time: 900, motion: true, title: 'Tour', w: 20, h: 6, staticBorder: true,
    hitboxes, hitboxKey: 'tour',
  });
  assert.equal(staticCanvas.cell(hitboxes.tour.x, hitboxes.tour.y).fg, palette.accent);
});

test('tour overlay keeps its static accent border while motion is enabled', () => {
  const first = renderApp(snapshot, { ...ui, tour: 2 }, {
    width: 120, height: 40, time: 0, now, palette, theme,
  });
  const later = renderApp(snapshot, { ...ui, tour: 2 }, {
    width: 120, height: 40, time: 900, now, palette, theme,
  });
  const rect = first.hitboxes.tourPanel;
  assert.equal(first.canvas.cell(rect.x, rect.y).fg, palette.accent);
  assert.equal(later.canvas.cell(rect.x, rect.y).fg, palette.accent);
});

test('details and duty paint their panel frame once', () => {
  const originalFrame = Canvas.prototype.frame;
  let titles = [];
  Canvas.prototype.frame = function patchedFrame(x, y, w, h, options = {}) {
    if (options.title) titles.push(options.title);
    return originalFrame.call(this, x, y, w, h, options);
  };
  try {
    renderApp(snapshot, { ...ui, viewLayer: 'dag', focus: 'details' }, {
      width: 120, height: 40, time: 0, now, palette, theme,
    });
    assert.equal(titles.length, 3, 'sidebar, graph, and details titles each paint once');
    assert.equal(new Set(titles).size, titles.length, `panel titles are not double-painted: ${titles.join(' | ')}`);
    titles = [];
    renderDuty(new Canvas(54, 20), { x: 0, y: 0, w: 54, h: 20 }, snapshot, ui, {
      now, time: 0, motion: false, palette, language: 'en', buffers: createFrameBuffers(),
    });
    assert.equal(titles.length, 1, 'duty paints its panel title once');
  } finally {
    Canvas.prototype.frame = originalFrame;
  }
});

test('the dashboard fills the requested frame without horizontal overflow', () => {
  for (const [columns, rows] of [[120, 40], [90, 30], [70, 24]]) {
    const result = renderApp(snapshot, ui, {
      width: columns, height: rows, time: 1000, now, palette, theme,
    });
    const lines = result.text.split('\n');
    assert.equal(lines.length, rows, `${columns}x${rows} line count`);
    for (const line of lines) assert.equal(width(line), columns, `${columns}x${rows} width ${width(line)}`);
    assert.match(result.text, /DAG STUDIO/);
    if (columns >= 112) assert.match(result.text, /GRAPH/);
    else assert.match(result.text, /CURRENT NODE/);
    assert.match(result.text, /build-api/);
  }
});

test('filtered task cells retain a literal marker without color', () => {
  const filteredSnapshot = normalizeSnapshot({
    ...snapshot,
    runs: [{
      ...snapshot.runs[0],
      id: 'filter-marker',
      nodes: [
        { id: 'failed-filter', label: 'failed', state: 'failed', percent: 100 },
        { id: 'plain-filter', label: 'plain', state: 'completed', percent: 100 },
      ],
      edges: [],
    }],
  });
  const result = renderApp(filteredSnapshot, { ...ui, runIndex: 0, graphFilter: 'failed', selectedNodeId: undefined }, {
    width: 120, height: 40, time: 0, now, palette, theme,
  });
  const node = filteredSnapshot.runs[0].nodes.find(candidate => candidate.id === 'plain-filter');
  const rect = result.hitboxes.nodes.get(node.id);
  assert.ok(rect);
  const cellRows = result.text.split('\n').slice(rect.y, rect.y + rect.h)
    .map(line => line.slice(rect.x, rect.x + rect.w)).join('\n');
  assert.match(cellRows, /~/);
  assert.match(cellRows, /plain/);
  const failedRect = result.hitboxes.nodes.get('failed-filter');
  const failedRows = result.text.split('\n').slice(failedRect.y, failedRect.y + failedRect.h)
    .map(line => line.slice(failedRect.x, failedRect.x + failedRect.w)).join('\n');
  assert.doesNotMatch(failedRows, /~/);

  const all = renderApp(filteredSnapshot, { ...ui, runIndex: 0, graphFilter: 'all', selectedNodeId: undefined }, {
    width: 120, height: 40, time: 0, now, palette, theme,
  });
  for (const id of ['failed-filter', 'plain-filter']) {
    const box = all.hitboxes.nodes.get(id);
    const rows = all.text.split('\n').slice(box.y, box.y + box.h)
      .map(line => line.slice(box.x, box.x + box.w)).join('\n');
    assert.doesNotMatch(rows, /~/);
  }
});

test('Agent wide paints stations, fresh station hitboxes, AGENT TASKS, and no graph tabs or task node hits', () => {
  const agent = normalizeSnapshot({ ...snapshot, runs: [{ ...snapshot.runs[0], nodes: [
    { id: 'a', label: 'alpha', state: 'running', agent: 'forge', model: 'acme/code', category: 'builder', percent: 50, task_id: 'st_api', activity: { phase: 'tool', tool: 'bash' } },
    { id: 'b', label: 'beta', state: 'pending', agent: 'reviewer', percent: 0, task_id: 'st_tests' },
  ], edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }] }] });
  const result = renderApp(agent, { ...ui, viewLayer: 'agent', selectedNodeId: 'a', graphFilter: 'all', motion: false }, { width: 120, height: 40, now, palette, theme });
  assert.match(result.text, /@forge/);
  assert.match(result.text, /@review/);
  assert.match(result.text, /AGENT TASKS/);
  assert.match(result.text, /AGENTS/);
  assert.doesNotMatch(result.text, /▸ GRAPH/);
  assert.equal(result.hitboxes.graphTabs, undefined);
  assert.equal(result.hitboxes.nodes.size, 0);
  assert.equal(result.hitboxes.stations.size, 2);
  assert.equal(result.hitboxes.stations.get(JSON.stringify(['agent', 'forge']))?.nodeId, 'a');
  assert.equal(result.hitboxes.stations.get(JSON.stringify(['agent', 'reviewer']))?.nodeId, 'b');
  assert.equal(result.graph.stationRects.size, 2);
  assert.match(result.text, /50%/);
  assert.match(result.text, /⇄/);
  assert.equal(kaomojiFrame({ state: 'running', time: 1000, motion: false }), kaomojiFrame({ state: 'running', time: 0, motion: false }));
});

test('wide Agent station activity uses injected capture time, not wall clock', () => {
  const activity = { phase: 'tool', tool: 'bash', since: now - 3000, lastAt: now - 1000 };
  const snapshot = normalizeSnapshot({ version: 3, mode: 'live', connected: true, updatedAt: new Date(now).toISOString(), runs: [{ id: 'clock-agent', name: 'clock agent', status: 'running', updatedAt: new Date(now).toISOString(), nodes: [{ id: 'n', label: 'job', state: 'running', agent: 'forge', task_id: 't', activity }], edges: [] }], tasks: [{ id: 't', description: 'job', status: 'running', agent: 'forge', activity }] });
  const result = renderApp(snapshot, { ...ui, viewLayer: 'agent', selectedNodeId: 'n', selectedTaskId: 't', motion: false }, { width: 120, height: 40, now, palette, theme });
  assert.match(result.text, /bash running 3s/);
  const shifted = renderApp(snapshot, { ...ui, viewLayer: 'agent', selectedNodeId: 'n', selectedTaskId: 't', motion: false }, { width: 120, height: 40, now: now + 7000, palette, theme });
  assert.match(shifted.text, /bash running 10s/);
  assert.doesNotMatch(shifted.text, /714h/);
});

test('DAG wide graph has no graph tabs or station hitboxes', () => {
  const result = renderApp(snapshot, { ...ui, viewLayer: 'dag', motion: false }, { width: 120, height: 40, now, palette, theme });
  assert.equal(result.hitboxes.graphTabs, undefined);
  assert.equal(result.hitboxes.stations.size, 0);
  assert.equal(result.hitboxes.nodes.size > 0, true);
  assert.equal(result.graph.layout.perspective, 'task');
  assert.doesNotMatch(result.text, /AGENT TASKS|@forge/);
});

test('same-key agent refresh binds changed station node state and percentage', () => {
  const base = normalizeSnapshot({ ...snapshot, runs: [{ ...snapshot.runs[0], nodes: [
    { id: 'a', label: 'alpha', state: 'running', agent: 'forge', percent: 27, task_id: 'st_api' },
  ], edges: [] }] });
  const next = normalizeSnapshot({ ...base, runs: [{ ...base.runs[0], nodes: [
    { ...base.runs[0].nodes[0], state: 'failed', percent: 100, updatedAt: '2026-11-16T12:01:00Z' },
  ] }] });
  const options = { width: 120, height: 40, now, palette, theme, graphLayout: undefined };
  const first = renderApp(base, { ...ui, viewLayer: 'agent', motion: false }, options);
  const second = renderApp(next, { ...ui, viewLayer: 'agent', motion: false }, { ...options, graphLayout: first.graph.layout });
  assert.match(first.text, /Running/); assert.match(first.text, /27%/);
  assert.match(second.text, /Failed/); assert.match(second.text, /100%/);
  assert.notEqual(second.graph.layout.boxes.get(JSON.stringify(['agent', 'forge']))?.node, first.graph.layout.boxes.get(JSON.stringify(['agent', 'forge']))?.node);
});

test('overlay invalidation clears agent-only hitboxes', () => {
  const hitboxes = { nodes: new Map([['n', {}]]), stations: new Map([['s', {}]]), runs: new Map(), regions: new Map(), scrollbars: new Map(), context: {} };
  invalidateOverlayHitboxes(hitboxes);
  assert.equal(hitboxes.stations.size, 0);
  assert.equal(hitboxes.nodes.size, 0);
  assert.equal(hitboxes.graphTabs, undefined);
});

test('Agent cockpit is safe without a run and has no perspective tabs', () => {
  for (const language of ['en', 'zh']) for (const width of [112, 120, 140, 160]) {
    const empty = { ...snapshot, runs: [] };
    const result = renderApp(empty, { ...ui, viewLayer: 'agent', language, motion: false }, { width, height: 40, now, palette, theme });
    assert.equal(result.hitboxes.graphTabs, undefined);
    assert.equal(result.hitboxes.stations.size, 0);
  }
});

test('focused long badge keeps the warning marker in the DAG graph header', () => {
  const warningRun = warningsFixture(Array.from({ length: 8 }, (_, index) => ({ id: `extra-${index}`, label: 'bad', state: 'succeeded' })));
  assert.equal(warningRun.runs[0].warningCount, 9);
  for (const language of ['en', 'zh']) for (const width of [112, 120, 140, 160]) {
    const result = renderApp(warningRun, { ...ui, viewLayer: 'dag', language, focus: 'graph', motion: false }, { width, height: 40, now, palette, theme });
    assert.equal(result.hitboxes.graphTabs, undefined);
    assert.equal(result.hitboxes.stations.size, 0);
    assert.match(result.text, /⚠|GRAPH/);
  }
});

test('Agent wide selected station ring carries a visible moving rainbow band', () => {
  const agentUi = { ...ui, viewLayer: 'agent', focus: 'agents', selectedNodeId: 'api', motion: true };
  const first = renderApp(snapshot, agentUi, { width: 120, height: 40, time: 0, now, palette, theme });
  const later = renderApp(snapshot, agentUi, { width: 120, height: 40, time: 1000, now, palette, theme });
  const rect = first.hitboxes.stations.get(JSON.stringify(['agent', 'forge']));
  assert.ok(rect, 'selected forge station rect exists');
  assert.ok((first.canvas.cell(rect.x, rect.y).flags & BOLD) !== 0, 'selected station ring is bold');
  assert.equal(first.canvas.cell(rect.x, rect.y).flags & DIM, 0);
  assert.ok((later.canvas.cell(rect.x, rect.y).flags & BOLD) !== 0);
  assert.notEqual(first.canvas.cell(rect.x, rect.y).fg, later.canvas.cell(rect.x, rect.y).fg, 'top-left ring color changes by 1s');
  let moved = 0;
  for (let y = rect.y; y < rect.y + rect.h; y += 1) {
    for (let x = rect.x; x < rect.x + rect.w; x += 1) {
      const a = first.canvas.cell(x, y);
      const b = later.canvas.cell(x, y);
      if (a.ch === b.ch && a.bg === b.bg && a.fg !== b.fg) moved += 1;
    }
  }
  assert.ok(moved > 0, 'rendered selected ring colors change over time');
});

test('agent selection, filtering, and badge units are rendered explicitly', () => {
  const agent = normalizeSnapshot({ ...snapshot, runs: [{ ...snapshot.runs[0], nodes: [
    { id: 'a', label: 'alpha', state: 'running', agent: 'same', percent: 27, task_id: 'shared' },
    { id: 'b', label: 'beta', state: 'pending', agent: 'same', percent: 0, task_id: 'shared' },
    { id: 'c', label: 'gamma', state: 'failed', agent: 'other', percent: 100, task_id: 'other' },
  ], edges: [{ from: 'a', to: 'c' }, { from: 'b', to: 'c' }, { from: 'c', to: 'a' }, { from: 'c', to: 'b' }] }] });
  const result = renderApp(agent, { ...ui, viewLayer: 'agent', selectedNodeId: 'a', graphFilter: 'failed', motion: false }, { width: 120, height: 40, now, palette, theme });
  assert.match(result.text, /AGENTS[^\n]*2 · 3 · 4/);
  const agentsRect = result.layout.agents;
  assert.match(result.text.split('\n')[agentsRect.y + agentsRect.h - 1].slice(agentsRect.x, agentsRect.x + agentsRect.w), /^╰─+╯$/, 'AGENTS panel keeps an intact bottom border');
  assert.match(result.text, /AGENT TASKS · @same/);
  assert.match(result.text, /~0\/2 tasks/);
  const selected = [...result.hitboxes.stations.values()].find(rect => rect.nodeId === 'a');
  assert.ok(selected);
  const region = result.text.split('\n').slice(selected.y, selected.y + selected.h).join('\n');
  assert.match(region, /▶/);
  assert.match(region, /┏|┓/, 'selected station uses a bold heavy single-line rainbow ring');
  assert.doesNotMatch(region, /╔|╗|╚|╝|═|║/, 'selected station no longer uses a double-line border');
  const taskRegion = regionText(result, result.layout.taskList);
  assert.match(taskRegion, /▸ ~/, 'selected non-matching task row carries literal selected and filter markers under NO_COLOR');
  assert.equal(result.text.includes('\x1b['), false, 'NO_COLOR frame carries no ANSI');
});

test('a run todo title is the primary displayed run title', () => {
  const withTodo = {
    ...snapshot,
    runs: snapshot.runs.map((run, index) => index === 0
      ? { ...run, name: 'producer-only title', todoTitle: 'adjust metric layout' }
      : run),
  };
  const result = renderApp(withTodo, { ...ui, runIndex: 0 }, {
    width: 120, height: 40, time: 1000, now, palette, theme,
  });
  assert.match(result.text, /adjust metric layout/);
  assert.doesNotMatch(result.text, /producer-only title/);
});

test('the three-pane layout exposes navigation, graph, and node details', () => {
  const result = renderApp(snapshot, { ...ui, taskScope: 'all', completedCollapsed: false }, {
    width: 140, height: 42, time: 1000, now, palette, theme,
  });
  assert.match(result.text, /NAVIGATION/);
  assert.match(result.text, /NODE · build-api/);
  assert.match(result.text, /METRICS/);
  assert.match(result.text, /CONNECTIONS/);
  assert.match(result.text, /FOLLOW/);
  assert.equal(result.layout.mode, 'columns');
  assert.ok(result.hitboxes.nodes.size > 0);
  assert.equal(result.hitboxes.runs.size, 4);
  assert.equal(result.hitboxes.tasks.size, 0);
  assert.ok(result.scroll.tasks.contentH >= 8);
});

test('the sidebar toggle reclaims the left column on wide screens', () => {
  const result = renderApp(snapshot, { ...ui, sidebar: false }, {
    width: 140, height: 42, time: 1000, now, palette, theme,
  });
  assert.equal(result.layout.mode, 'columns');
  assert.equal(result.layout.sidebar, null);
  assert.equal(result.layout.graph.x, 0);

  const compact = renderApp(snapshot, { ...ui, sidebar: false }, {
    width: 120, height: 40, time: 1000, now, palette, theme,
  });
  assert.equal(compact.layout.mode, 'columns');
  assert.equal(compact.layout.sidebar, null);
  assert.equal(compact.layout.graph.x, 0);
});

test('narrow layouts become one duty panel with no graph canvas', () => {
  for (const width of [90, 70]) {
    const result = renderApp(snapshot, ui, { width, height: 30, time: 1000, now, palette, theme });
    assert.equal(result.layout.mode, 'single');
    assert.equal(result.layout.layout, 'duty');
    assert.equal(result.layout.sidebar, null);
    assert.equal(result.layout.graph, null);
    assert.deepEqual(result.layout.details, {
      x: 0, y: 3, w: width, h: 30 - 3 - 2,
    });
    assert.equal(result.graph.layout, null);
  }
});

const overlaps = (a, b) => Boolean(a && b) && a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

function rectLines(result, rect) {
  return result.text.split('\n').slice(rect.y, rect.y + rect.h);
}

function rectText(result, rect) {
  return rectLines(result, rect).join('\n');
}

function visualSlice(text, startColumn, columns) {
  let column = 0;
  let out = '';
  for (const segment of segments(text)) {
    const size = charWidth(segment);
    if (column >= startColumn && column < startColumn + columns) out += segment;
    column += size;
    if (column >= startColumn + columns) break;
  }
  return out;
}

function assertPanelBorders(result, rect, label) {
  const lines = result.text.split('\n');
  const top = visualSlice(lines[rect.y], rect.x, rect.w);
  const bottom = visualSlice(lines[rect.y + rect.h - 1], rect.x, rect.w);
  assert.ok(top.startsWith('╭') && top.endsWith('╮'), `${label} top border integrity: ${top}`);
  assert.match(bottom, /^╰─*╯$/, `${label} bottom border integrity: ${bottom}`);
  for (let y = rect.y + 1; y < rect.y + rect.h - 1; y += 1) {
    const row = visualSlice(lines[y], rect.x, rect.w);
    assert.ok(row.startsWith('│') && row.endsWith('│'), `${label} interior border row ${y}: ${row}`);
  }
}

function assertNarrowPanels(result) {
  const panels = [result.layout.runs, result.layout.agents, result.layout.taskList, result.layout.details];
  assertPanelBorders(result, panels[0], 'RUNS');
  assertPanelBorders(result, panels[1], 'AGENTS');
  assertPanelBorders(result, panels[2], 'AGENT TASKS');
  assertPanelBorders(result, panels[3], 'DETAILS');
  const lines = result.text.split('\n');
  const taskRect = result.layout.taskList;
  const borderRows = [visualSlice(lines[taskRect.y], taskRect.x, taskRect.w), visualSlice(lines[taskRect.y + taskRect.h - 1], taskRect.x, taskRect.w)];
  for (const row of borderRows) {
    for (const label of ['primary', 'secondary', 'failed', 'task fallback']) {
      assert.ok(!row.includes(label), `task border row must not contain task label ${label}: ${row}`);
    }
  }
}

test('narrow Agent layout paints stacked runs agents tasks and details', () => {
  const palette = paletteAt(0);
  const theme = createTheme({ palette, color: false });
  const snapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'narrow-agent',
    runs: [{ id: 'run-agent', name: 'agent run', status: 'running', nodes: [
      { id: 'node-agent', label: 'primary task', state: 'running', agent: 'alpha', task_id: 'task-agent', percent: 42 },
    ], edges: [] }],
    tasks: [{ id: 'task-agent', description: 'primary task', status: 'running', percent: 42, tokensIn: 3, turns: 2, toolCalls: 1 }],
  });
  for (const [widthValue, height] of [[111, 40], [90, 30], [70, 24], [54, 42]]) {
    const frame = renderApp(snapshot, { runIndex: 0, selectedNodeId: 'node-agent', selectedTaskId: 'task-agent', viewLayer: 'agent', focus: 'details', language: 'en', motion: false, sidebar: true }, { width: widthValue, height, now: 1_000_000, palette, theme });
    assertNarrowPanels(frame);
    assert.match(frame.text, /RUNS/);
    assert.match(frame.text, /AGENTS/);
    assert.match(frame.text, /AGENT TASKS/);
    assert.ok(frame.hitboxes.regions.has('runs'));
    assert.ok(frame.hitboxes.regions.has('agents'));
    assert.ok(frame.hitboxes.regions.has('agentTasks'));
    assert.ok(frame.hitboxes.regions.has('details'));
    for (const rect of [frame.layout.runs, frame.layout.agents, frame.layout.taskList, frame.layout.details]) {
      assert.ok(rect.y >= 3 && rect.y + rect.h <= height - 2);
    }
    assert.equal(frame.graph.layout, null);
  }
});

test('narrow Agent tiny layout falls back to compact details without overflow', () => {
  const palette = paletteAt(0);
  const theme = createTheme({ palette, color: false });
  const snapshot = normalizeSnapshot({ version: 3, mode: 'live', connected: true, runs: [], tasks: [] });
  const frame = renderApp(snapshot, { viewLayer: 'agent', focus: 'details', language: 'en', motion: false, sidebar: true }, { width: 70, height: 20, now: 1_000_000, palette, theme });
  assert.equal(frame.layout.tiny, true);
  assert.doesNotMatch(frame.text, /AGENT TASKS/);
  assert.ok(frame.text.split('\n').every(line => width(line) === 70));
});

test('narrow Agent height boundary is tiny at body 15 and stacked panels at body 16', () => {
  const palette = paletteAt(0);
  const theme = createTheme({ palette, color: false });
  const snapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true,
    runs: [{ id: 'r', name: 'run', status: 'running', nodes: [{ id: 'n', label: 'edge task', state: 'running', agent: 'alpha', task_id: 't' }], edges: [] }],
    tasks: [{ id: 't', description: 'edge task', status: 'running', percent: 25 }],
  });
  const ui = { viewLayer: 'agent', language: 'en', sidebar: true, runIndex: 0, selectedNodeId: 'n', selectedTaskId: 't', focus: 'details', motion: false };
  const tiny = renderApp(snapshot, ui, { width: 70, height: 20, now, palette, theme });
  assert.equal(tiny.layout.body.h, 15);
  assert.equal(tiny.layout.tiny, true);
  assert.equal(tiny.layout.layout, 'tiny');
  assert.doesNotMatch(tiny.text, /AGENT TASKS/);
  assert.ok(tiny.text.split('\n').every(line => width(line) === 70));
  const edge = renderApp(snapshot, ui, { width: 70, height: 21, now, palette, theme });
  assert.equal(edge.layout.body.h, 16);
  assert.equal(edge.layout.tiny, false);
  assert.equal(edge.layout.layout, 'duty');
  const rects = [edge.layout.runs, edge.layout.agents, edge.layout.taskList, edge.layout.details];
  for (const rect of rects) {
    assert.ok(rect.h > 0);
    assert.ok(rect.y >= 3 && rect.y + rect.h <= 21 - 2);
  }
  for (let index = 1; index < rects.length; index += 1) {
    assert.ok(rects[index].y >= rects[index - 1].y + rects[index - 1].h, `stacked panel ${index} must follow the previous panel`);
  }
  for (const id of ['runs', 'agents', 'agentTasks', 'details']) assert.ok(edge.hitboxes.regions.has(id), `region ${id}`);
  assertNarrowPanels(edge);
});

test('Agent narrow overlays paint visible content and hitboxes over panels', () => {
  const snapshot = normalizeSnapshot({ version: 3, mode: 'live', connected: true, runs: [{ id: 'r', name: 'run', status: 'running', nodes: [{ id: 'n', label: 'task', state: 'running', agent: 'a', task_id: 't' }], edges: [] }], tasks: [{ id: 't', description: 'task', status: 'running' }] });
  const palette = paletteAt(0);
  const theme = createTheme({ palette, color: false });
  const baseUi = { viewLayer: 'agent', language: 'en', motion: false, sidebar: true, runIndex: 0, selectedNodeId: 'n', selectedTaskId: 't' };
  const options = { width: 70, height: 24, now: 1_000_000, palette, theme };
  const checkOverlay = (name, overlay, verify) => {
    const frame = renderApp(snapshot, { ...baseUi, ...overlay }, options);
    assert.equal(frame.layout.layout, 'duty');
    assert.ok(frame.layout.agents && frame.layout.taskList, `${name} keeps Agent layer layout`);
    for (const line of frame.text.split('\n')) assert.equal(width(line), 70, `${name} line width`);
    verify(frame, frame.text.split('\n'));
  };
  checkOverlay('help', { help: true }, (frame, lines) => {
    const panel = frame.hitboxes.helpPanel;
    assert.ok(panel, 'help panel hitbox');
    assert.ok(overlaps(panel, frame.layout.agents) || overlaps(panel, frame.layout.taskList), 'help panel covers Agent panels');
    assert.ok(lines[panel.y].slice(panel.x, panel.x + panel.w).includes('HELP'), 'help title painted on panel');
    assert.ok(frame.text.includes('HELP · KEY BINDINGS'));
  });
  checkOverlay('palette', { palette: true }, (frame, lines) => {
    const panel = frame.hitboxes.palettePanel;
    assert.ok(panel && frame.hitboxes.paletteFilter, 'palette panel and filter hitboxes');
    assert.ok(overlaps(panel, frame.layout.agents) || overlaps(panel, frame.layout.taskList), 'palette panel covers Agent panels');
    assert.ok(lines[panel.y].slice(panel.x, panel.x + panel.w).includes('COMMANDS'), 'palette title painted');
    assert.ok(lines[frame.hitboxes.paletteFilter.y].includes('type a command'), 'palette filter painted');
    assert.ok(frame.hitboxes.palette instanceof Map && frame.hitboxes.palette.size > 0, 'palette item hitboxes');
  });
  checkOverlay('switcher', { switcher: { query: '' } }, (frame, lines) => {
    const panel = frame.hitboxes.switcherPanel;
    assert.ok(panel && frame.hitboxes.switcherFilter, 'switcher panel and filter hitboxes');
    assert.ok(overlaps(panel, frame.layout.agents) || overlaps(panel, frame.layout.taskList), 'switcher panel covers Agent panels');
    assert.ok(lines[panel.y].slice(panel.x, panel.x + panel.w).includes('FIND'), 'switcher title painted');
    assert.ok(lines[frame.hitboxes.switcherFilter.y].includes('/ filter'), 'switcher filter row painted');
    assert.ok(frame.hitboxes.switcher instanceof Map && frame.hitboxes.switcher.size > 0, 'switcher row hitboxes');
  });
  checkOverlay('settings', { settingsMenu: true, settingsIndex: 0 }, (frame, lines) => {
    const optionsMap = frame.hitboxes.settingsOptions;
    assert.deepEqual([...optionsMap.keys()], ['theme', 'animation', 'language']);
    assert.ok(frame.text.includes('SETTINGS'));
    for (const [key, label] of [['theme', 'Theme:'], ['animation', 'Animation:'], ['language', 'Language:']]) {
      const rect = optionsMap.get(key);
      assert.ok(overlaps(rect, frame.layout.agents) || overlaps(rect, frame.layout.taskList), `settings ${key} row covers Agent panels`);
      assert.ok(lines[rect.y].includes(label), `settings ${key} label painted`);
    }
    const themeRow = optionsMap.get('theme');
    assert.ok(lines[themeRow.y - 3].includes('SETTINGS'), 'settings title row painted');
  });
  checkOverlay('tour', { tour: 3 }, (frame, lines) => {
    const panel = frame.hitboxes.tourPanel;
    assert.ok(panel, 'tour panel hitbox');
    assert.ok(overlaps(panel, frame.layout.agents) || overlaps(panel, frame.layout.taskList), 'tour panel covers Agent panels');
    assert.ok(lines[panel.y].slice(panel.x, panel.x + panel.w).includes('TOUR'), 'tour title painted');
    assert.ok(frame.text.includes('3/5'), 'tour step text painted');
    assert.ok(frame.text.includes('searches'), 'tour body copy painted');
  });
});

test('narrow Agent task rows use task children and honest telemetry', () => {
  const palette = paletteAt(0); const theme = createTheme({ palette, color: false });
  const snapshot = normalizeSnapshot({ version: 3, mode: 'saved', connected: false, runs: [{ id: 'r', name: 'run', status: 'completed', nodes: [{ id: 'n', label: '', state: 'completed', agent: 'a', task_id: 't' }], edges: [] }], tasks: [{ id: 't', description: 'task fallback', status: 'completed', tokensIn: 4, turns: 2, toolCalls: 1, children: [{ id: 'c1', description: 'child one', status: 'completed' }, { id: 'c2', description: 'child two', status: 'failed' }] }] });
  const frame = renderApp(snapshot, { viewLayer: 'agent', language: 'en', motion: false, sidebar: true, runIndex: 0, selectedNodeId: 'n', selectedTaskId: 't', focus: 'agentTasks' }, { width: 111, height: 40, now: 1_000_000, palette, theme });
  assert.match(frame.text, /task fallback/);
  assert.match(frame.text, /Completed/);
  const tasks = rectText(frame, frame.layout.taskList);
  assert.doesNotMatch(tasks, /no live activity/);
  assert.ok(tasks.includes('4/—tok') || tasks.includes('4tok') || tasks.includes('—/'), 'tokens cue visible');
  assert.match(tasks, /↳2/);
  assert.match(tasks, /1tools/);
  assert.match(tasks, /2t/);
});

test('narrow Agent contract matrix covers dimensions languages borders and semantic panels', () => {
  const palette = paletteAt(0); const theme = createTheme({ palette, color: false });
  const matrix = [[111, 40], [90, 30], [70, 24], [54, 42]];
  const snap = normalizeSnapshot({ version: 3, mode: 'live', connected: true, runs: [{ id: 'r', name: 'run', status: 'running', nodes: [
    { id: 'n1', label: 'primary', state: 'running', agent: 'alpha', task_id: 't1' },
    { id: 'n2', label: 'secondary', state: 'pending', agent: 'alpha', task_id: 't2' },
    { id: 'n3', label: 'failed', state: 'failed', agent: 'beta', task_id: 't3' },
  ], edges: [{ from: 'n1', to: 'n2' }] }], tasks: [
    { id: 't1', description: 'primary', status: 'running', percent: 42, tokensIn: 8, tokensOut: 3, turns: 2, toolCalls: 1, retries: 1, children: [{ id: 'c1', description: 'child one', status: 'failed' }] },
    { id: 't2', description: 'secondary', status: 'pending' }, { id: 't3', description: 'failed', status: 'failed', error: 'permission denied' },
  ] });
  for (const language of ['en', 'zh']) for (const [widthValue, height] of matrix) {
    const frame = renderApp(snap, { viewLayer: 'agent', language, sidebar: true, runIndex: 0, selectedNodeId: 'n1', selectedTaskId: 't1', focus: 'details', motion: false }, { width: widthValue, height, now, palette, theme });
    assertNarrowPanels(frame);
    const lines = frame.text.split('\n');
    const titles = language === 'zh'
      ? { runs: '运行', agents: '代理', taskList: '代理任务', details: '当前节点' }
      : { runs: 'RUNS', agents: 'AGENTS', taskList: 'AGENT TASKS', details: 'CURRENT NODE' };
    for (const [panel, title] of Object.entries(titles)) {
      const rect = frame.layout[panel];
      assert.ok(lines[rect.y].includes(title), `${language} ${widthValue}x${height} ${panel} missing ${title}: ${lines[rect.y]}`);
    }
    for (const rect of [frame.layout.runs, frame.layout.agents, frame.layout.taskList, frame.layout.details]) {
      assert.ok(rect.y >= 3 && rect.y + rect.h <= height - 2);
    }
    for (const line of lines) assert.equal(width(line), widthValue);
    assert.ok(frame.hitboxes.regions.has('runs') && frame.hitboxes.regions.has('agents') && frame.hitboxes.regions.has('agentTasks') && frame.hitboxes.regions.has('details'));
    assert.ok(frame.text.includes('▸') && frame.text.includes('42%'));
    const taskText = rectText(frame, frame.layout.taskList);
    assert.ok(taskText.includes('primary') && taskText.includes('secondary'), `${language} ${widthValue}x${height} keeps every task row`);
    assert.ok(taskText.includes(language === 'zh' ? '运行中' : 'Running'), `${language} ${widthValue}x${height} paints task status`);
    assert.ok(taskText.includes(language === 'zh' ? '无实时活动' : 'no live activity'), `${language} ${widthValue}x${height} paints task activity`);
    if (language === 'en' && widthValue === 111) {
      for (const cue of ['8/3tok', '2t', '1tools', '↻1', '↳1', '←0→1']) {
        assert.ok(taskText.includes(cue), `narrow task line2 at 111x40 includes ${cue}`);
      }
    }
  }
  const failed = renderApp(snap, { viewLayer: 'agent', language: 'en', sidebar: true, runIndex: 0, selectedNodeId: 'n1', selectedTaskId: 't1', graphFilter: 'failed', focus: 'agents', motion: false }, { width: 70, height: 24, now, palette, theme });
  assert.match(failed.text, /~/);
  assert.match(failed.text, /@beta Failed 1 task/);
  const narrowFrame = renderApp(snap, { viewLayer: 'agent', language: 'en', sidebar: true, runIndex: 0, selectedNodeId: 'n1', selectedTaskId: 't1', focus: 'agentTasks', motion: false }, { width: 111, height: 40, now, palette, theme });
  const narrowTaskText = rectText(narrowFrame, narrowFrame.layout.taskList);
  assert.match(narrowTaskText, /secondary/);
  assert.match(narrowTaskText, /Running/);
  assert.match(narrowTaskText, /Pending/);
  assert.match(narrowTaskText, /42%/);
  assert.match(narrowTaskText, /primary/);
  assert.match(narrowTaskText, /8\/3tok/);
  assert.match(narrowTaskText, /←0→1/);
  for (const [language, empty] of [['en', 'Select an agent station to inspect its tasks.'], ['zh', '选择代理工作站以查看任务。']]) {
    const overview = renderApp(snap, { viewLayer: 'agent', language, sidebar: true, runIndex: 0, runOverview: true, focus: 'agentTasks', motion: false }, { width: 70, height: 24, now, palette, theme });
    assert.ok(overview.text.includes(empty), `${language} runOverview paints exact agentTasksEmpty`);
  }
  const dag = renderApp(snap, { viewLayer: 'dag', language: 'en', sidebar: true, runIndex: 0, selectedNodeId: 'n1', selectedTaskId: 't1', focus: 'runs', motion: false }, { width: 70, height: 24, now, palette, theme });
  assert.match(dag.text, /RUNS/); assert.doesNotMatch(dag.text, /AGENTS/); assert.match(dag.text, /CELLS/);
  const defaultAgent = renderApp(snap, { language: 'en', sidebar: true, runIndex: 0, selectedNodeId: 'n1', selectedTaskId: 't1', motion: false }, { width: 70, height: 24, now, palette, theme });
  assert.match(defaultAgent.text, /AGENTS/);
  assertNarrowPanels(defaultAgent);
  const postCapTasks = Array.from({ length: 4101 }, (_, index) => ({ id: `p${index}`, description: `PostCap ${index}`, status: 'pending', agent: index === 4100 ? 'post-cap' : `agent-${index}` }));
  const postCap = normalizeSnapshot({ version: 3, mode: 'live', connected: true, runs: [{ id: 'cap', name: 'cap', status: 'running', nodes: postCapTasks.map((task, index) => ({ id: `n${index}`, label: task.description, state: 'pending', agent: task.agent, task_id: task.id })), edges: [] }], tasks: postCapTasks });
  const postFrame = renderApp(postCap, { viewLayer: 'agent', language: 'en', sidebar: true, runIndex: 0, selectedTaskId: 'p4100', focus: 'agents', agentScroll: 4100, motion: false }, { width: 111, height: 40, now, palette, theme });
  assert.match(postFrame.text, /post-cap/); assert.ok([...postFrame.hitboxes.stations.keys()].some(key => key.includes('post-cap')));
});

test('narrow Agent roster keeps 62% at 54x42 in en and zh with compact/full kaomoji by room', () => {
  for (const [widthValue, height] of [[54, 42], [70, 24], [90, 30], [111, 40]]) {
    const tier = widthValue >= 72 ? 'full' : 'compact';
    const face = kaomojiFrame({ state: 'running', tier, motion: false });
    for (const language of ['en', 'zh']) {
      const frame = renderFixtureFrame('agent', language, widthValue, height);
      const agentsRect = frame.layout.agents;
      const row = frame.text.split('\n')[agentsRect.y + 1];
      assert.ok(row.includes('62%'), `${language} ${widthValue}x${height} roster keeps 62%: ${row}`);
      assert.ok(row.includes(`${face} @forge`), `${language} ${widthValue}x${height} roster uses expected kaomoji tier`);
      if (widthValue === 54) {
        const content = visualSlice(row, agentsRect.x + 1, agentsRect.w - 3);
        assert.ok(content.endsWith('● 62%'), `${language} 54x42 roster right-aligns suffix: ${content}`);
      }
    }
  }
});

test('narrow Agent selected roster row flows 7-color rainbow only for working or waiting stations', () => {
  const darkPalette = paletteFor('dark');
  const darkTheme = createTheme({ palette: darkPalette, color: true, truecolor: true });
  const snap = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'narrow-rainbow',
    runs: [{ id: 'r', name: 'rainbow run', status: 'running', nodes: [
      { id: 'nr', label: 'working task', state: 'running', agent: 'worker', task_id: 'tr' },
      { id: 'nw', label: 'waiting task', state: 'pending', agent: 'idle', task_id: 'tw' },
      { id: 'ns', label: 'done task', state: 'completed', agent: 'done', task_id: 'ts' },
    ], edges: [] }],
    tasks: [
      { id: 'tr', description: 'working task', status: 'running', percent: 50 },
      { id: 'tw', description: 'waiting task', status: 'pending' },
      { id: 'ts', description: 'done task', status: 'completed', percent: 100 },
    ],
  });
  const render = (nodeId, { time = 0, ui = {}, palette = darkPalette, theme = darkTheme, snapshot = snap } = {}) => renderApp(snapshot, {
    viewLayer: 'agent', language: 'en', sidebar: true, runIndex: 0,
    selectedNodeId: nodeId, focus: 'agents', motion: true, ...ui,
  }, { width: 70, height: 30, time, now, palette, theme });
  const rowAt = (frame, needle) => {
    const rect = frame.layout.agents;
    return frame.text.split('\n').findIndex((line, index) => index > rect.y && index < rect.y + rect.h - 1 && line.includes(needle));
  };
  const rowCells = (frame, row) => {
    const rect = frame.layout.agents;
    return Array.from({ length: rect.w - 3 }, (_, offset) => frame.canvas.cell(rect.x + 1 + offset, row));
  };

  const shared = (nodeId, time, extra = {}) => {
    const frame = render(nodeId, { time, ...extra });
    const row = rowAt(frame, '▸');
    assert.ok(row > frame.layout.agents.y, `${nodeId} selected roster row painted`);
    return { frame, row, cells: rowCells(frame, row) };
  };
  const contentW = render('nr').layout.agents.w - 3;
  const expectedBg = (state, index, time, palette = darkPalette) =>
    agentSelectionRainbowColor(index, contentW, palette, { phase: agentSelectionFlowPhase(state, time, { motion: true }) });

  const assertRowBg = (cells, state, time) => {
    let headBg;
    for (let index = 0; index < contentW; index += 1) {
      if (cells[index].cont) {
        assert.equal(cells[index].bg, headBg, `${state} rainbow continuation cell ${index}`);
      } else {
        headBg = expectedBg(state, index, time);
        assert.equal(cells[index].bg, headBg, `${state} rainbow cell ${index} at t=${time}`);
      }
    }
  };

  const running = shared('nr', 0);
  const runningBgs = running.cells.map(cell => cell.bg);
  assert.equal(new Set(runningBgs).size >= 7, true, 'selected row background spans the 7-color rainbow');
  assert.equal(runningBgs.includes(darkPalette.selection), false, 'selected roster row no longer uses the flat selection fill');
  assertRowBg(running.cells, 'running', 0);
  for (const cell of running.cells) {
    if (cell.ch.trim()) assert.ok(themeContrastRatio(cell.fg, cell.bg) >= 4.5,
      `selected row text contrast ${cell.fg} on ${cell.bg}`);
  }
  const unselectedRow = rowAt(running.frame, '@idle');
  assert.ok(unselectedRow > running.frame.layout.agents.y, 'unselected roster row painted');
  for (const cell of rowCells(running.frame, unselectedRow)) {
    assert.equal(cell.bg, darkPalette.panel, 'unselected roster row keeps the panel background');
  }

  for (const [state, nodeId] of [['running', 'nr'], ['pending', 'nw']]) {
    const baseline = state === 'running' ? running : shared(nodeId, 0);
    const later = shared(nodeId, 250);
    assertRowBg(later.cells, state, 250);
    assert.notDeepEqual(later.cells.map(cell => cell.bg), baseline.cells.map(cell => cell.bg),
      `${state} selected row background flows over live time`);
    const frozen = shared(nodeId, 500, { ui: { motion: false } });
    const frozen0 = shared(nodeId, 0, { ui: { motion: false } });
    assert.deepEqual(frozen.cells, frozen0.cells, `${state} no-motion freezes the rainbow flow`);
    const saved = shared(nodeId, 500, { snapshot: { ...snap, mode: 'saved', connected: false } });
    const saved0 = shared(nodeId, 0, { snapshot: { ...snap, mode: 'saved', connected: false } });
    assert.deepEqual(saved.cells, saved0.cells, `${state} saved snapshot freezes the rainbow flow`);
  }

  const stopped = shared('ns', 0);
  for (const cell of stopped.cells) {
    assert.equal(cell.bg, darkPalette.selection, 'stopped selected row keeps the flat selection background');
  }
  const stoppedLater = shared('ns', 250);
  assert.deepEqual(stoppedLater.cells.map(cell => cell.bg), stopped.cells.map(cell => cell.bg),
    'stopped selected row background does not flow');
  const stoppedName = stopped.cells.find(cell => cell.ch === '@');
  assert.ok(stoppedName, 'stopped selected row paints the station name');
  assert.equal(stoppedName.fg, darkPalette.white, 'stopped selected row keeps the previous white selected text');
  assert.ok(stoppedName.flags & BOLD, 'stopped selected row keeps the previous bold selected text');

  for (const name of ['light', 'system']) {
    const palette = paletteFor(name);
    const theme = createTheme({ palette, color: true, truecolor: true });
    const frame = render('nr', { time: 250, palette, theme });
    const row = rowAt(frame, '▸');
    for (const cell of rowCells(frame, row)) {
      if (cell.ch.trim()) assert.ok(themeContrastRatio(cell.fg, cell.bg) >= 4.5,
        `${name} selected row text contrast ${cell.fg} on ${cell.bg}`);
    }
  }
});

test('narrow Agent task line1 right-aligns percent at the content edge', () => {
  const palette = paletteAt(0); const theme = createTheme({ palette, color: false });
  const snap = normalizeSnapshot({ version: 3, mode: 'live', connected: true, runs: [{ id: 'r', name: 'run', status: 'running', nodes: [
    { id: 'n1', label: 'primary', state: 'running', agent: 'alpha', task_id: 't1', percent: 42 },
  ], edges: [] }], tasks: [{ id: 't1', description: 'primary', status: 'running', percent: 42 }] });
  const frame = renderApp(snap, { viewLayer: 'agent', language: 'en', sidebar: true, runIndex: 0, selectedNodeId: 'n1', selectedTaskId: 't1', focus: 'agentTasks', motion: false }, { width: 111, height: 40, now, palette, theme });
  const rect = frame.layout.taskList;
  const lines = frame.text.split('\n');
  const rowIndex = lines.findIndex((line, index) => index > rect.y && index < rect.y + rect.h && line.includes('primary'));
  assert.ok(rowIndex > rect.y, 'primary row found');
  const contentW = rect.w - 4;
  const content = lines[rowIndex].slice(rect.x + 2, rect.x + 2 + contentW);
  assert.equal(width(content), contentW);
  assert.ok(content.endsWith('42%'), `task line1 percent sits at right edge: ${content}`);
  assert.ok(content.endsWith(' 42%'), `task line1 leaves a gap before percent: ${content}`);
});

test('narrow Agent motion renders live activity and spinner only on live frames', () => {
  const palette = paletteAt(0); const theme = createTheme({ palette, color: false });
  const activity = { phase: 'tool', tool: 'bash', since: now - 3000, lastAt: now - 1000 };
  const liveSnap = normalizeSnapshot({ version: 3, mode: 'live', connected: true, sessionId: 'motion', runs: [{ id: 'r', name: 'run', status: 'running', nodes: [
    { id: 'n', label: 'live task', state: 'running', agent: 'alpha', task_id: 't', activity },
  ], edges: [] }], tasks: [{ id: 't', description: 'live task', status: 'running', percent: 50 }] });
  const ui = { viewLayer: 'agent', language: 'en', sidebar: true, runIndex: 0, selectedNodeId: 'n', selectedTaskId: 't', focus: 'agentTasks', motion: true };
  const opts = { width: 111, height: 40, time: 900, now, palette, theme };
  const live = renderApp(liveSnap, ui, opts);
  const liveTaskText = rectText(live, live.layout.taskList);
  const liveAgentsText = rectText(live, live.layout.agents);
  assert.ok(liveTaskText.includes('▶ bash running 3s'), 'live activity mark rendered from real task activity');
  assert.ok(liveTaskText.includes(spinnerFrame(900, true)), 'live spinner rendered in task row');
  assert.ok(liveAgentsText.includes('(๑•̀д•́๑)✒_~✧'), 'live roster shows the fourth running frame at 900 ms');
  const saved = renderApp({ ...liveSnap, connected: false, mode: 'saved' }, ui, opts);
  const savedTaskText = rectText(saved, saved.layout.taskList);
  const savedAgentsText = rectText(saved, saved.layout.agents);
  assert.notEqual(savedTaskText, liveTaskText);
  assert.notEqual(savedAgentsText, liveAgentsText);
  assert.ok(!savedTaskText.includes('▶'), 'saved frame shows no live activity mark');
  assert.ok(!savedTaskText.includes(spinnerFrame(900, true)), 'saved frame shows no live spinner');
  assert.ok(savedAgentsText.includes('(๑•̀ω•́๑)✎_'), 'saved roster freezes on the first running frame');
  assert.ok(savedTaskText.includes('no live activity'), 'saved frame states no live activity');
  assert.ok(live.text.length > 0);
});

test('narrow Agent telemetry shows tokens turns tools retries children deps and omits missing fields', () => {
  const palette = paletteAt(0); const theme = createTheme({ palette, color: false });
  const snap = normalizeSnapshot({ version: 3, mode: 'live', connected: true, runs: [{ id: 'r', name: 'run', status: 'running', nodes: [
    { id: 'n1', label: 'primary', state: 'running', agent: 'alpha', task_id: 't1' },
    { id: 'n2', label: 'secondary', state: 'pending', agent: 'alpha', task_id: 't2' },
  ], edges: [{ from: 'n1', to: 'n2' }] }], tasks: [
    { id: 't1', description: 'primary', status: 'running', percent: 42, tokensIn: 8, tokensOut: 3, turns: 2, toolCalls: 1, retries: 1, children: [{ id: 'c1', description: 'child one', status: 'failed' }] },
    { id: 't2', description: 'secondary', status: 'pending' },
  ] });
  const frame = renderApp(snap, { viewLayer: 'agent', language: 'en', sidebar: true, runIndex: 0, selectedNodeId: 'n1', selectedTaskId: 't1', focus: 'agentTasks', motion: false }, { width: 111, height: 40, now, palette, theme });
  const taskLines = rectLines(frame, frame.layout.taskList);
  const taskText = taskLines.join('\n');
  for (const cue of ['8/3tok', '2t', '1tools', '↻1', '↳1', '←0→1']) assert.ok(taskText.includes(cue), `telemetry cue ${cue} visible: ${taskText}`);
  const secondaryIndex = taskLines.findIndex(line => line.includes('secondary'));
  assert.ok(secondaryIndex >= 0 && secondaryIndex + 1 < taskLines.length, 'secondary rows present');
  const secondaryLine2 = taskLines[secondaryIndex + 1];
  assert.doesNotMatch(secondaryLine2, /tok|tools|↻|↳|undefined|NaN/);
  assert.ok(secondaryLine2.includes('←1→0'), `secondary deps visible: ${secondaryLine2}`);
  const orphanSnap = withOrphanRun(normalizeSnapshot({ version: 3, mode: 'live', connected: true, sessionId: 'virtual-deps', runs: [], tasks: [
    { id: 'orphan1', description: 'orphan task', status: 'pending', agent: 'alpha' },
  ] }));
  const orphanFrame = renderApp(orphanSnap, { viewLayer: 'agent', language: 'en', sidebar: true, runIndex: 0, selectedTaskId: 'orphan1', focus: 'agentTasks', motion: false }, { width: 111, height: 40, now, palette, theme });
  const orphanLines = rectLines(orphanFrame, orphanFrame.layout.taskList);
  const orphanIndex = orphanLines.findIndex(line => line.includes('orphan task'));
  assert.ok(orphanIndex >= 0 && orphanIndex + 1 < orphanLines.length, 'virtual task row present');
  assert.match(orphanLines[orphanIndex + 1], /· —\s*│?\s*$/, `virtual row deps are em dash: ${orphanLines[orphanIndex + 1]}`);
  assert.ok(!orphanLines[orphanIndex + 1].includes('←'), 'virtual deps omit arrow counts');
  assert.equal(stationMemberMatchesFilter({ taskId: 'tp', task: { id: 'tp', status: 'paused' } }, 'blocked'), true);
  assert.equal(stationMemberMatchesFilter({ taskId: 'tr', task: { id: 'tr', status: 'running' } }, 'blocked'), false);
});

test('narrow Agent filter and fold keep roster and task rows with mismatch markers', () => {
  const palette = paletteAt(0); const theme = createTheme({ palette, color: false });
  const snap = normalizeSnapshot({ version: 3, mode: 'live', connected: true, runs: [{ id: 'r', name: 'run', status: 'running', nodes: [
    { id: 'n1', label: 'primary', state: 'running', agent: 'alpha', task_id: 't1' },
    { id: 'n2', label: 'secondary', state: 'pending', agent: 'alpha', task_id: 't2' },
    { id: 'n3', label: 'failed', state: 'failed', agent: 'beta', task_id: 't3' },
  ], edges: [{ from: 'n1', to: 'n2' }] }], tasks: [
    { id: 't1', description: 'primary', status: 'running', percent: 42 },
    { id: 't2', description: 'secondary', status: 'pending' },
    { id: 't3', description: 'failed', status: 'failed', error: 'permission denied' },
  ] });
  const filtered = renderApp(snap, { viewLayer: 'agent', language: 'en', sidebar: true, runIndex: 0, selectedNodeId: 'n1', selectedTaskId: 't1', graphFilter: 'failed', focus: 'agentTasks', motion: false }, { width: 111, height: 40, now, palette, theme });
  assert.equal(filtered.scroll.agentTasks.contentH, 2);
  const filteredTasks = rectText(filtered, filtered.layout.taskList);
  assert.ok(filteredTasks.includes('primary') && filteredTasks.includes('secondary'));
  assert.equal((filteredTasks.match(/~/g) ?? []).length >= 2, true, 'both non-matching task rows keep ~ markers');
  const folded = renderApp(snap, {
    viewLayer: 'agent', language: 'en', sidebar: true, runIndex: 0, selectedNodeId: 'n1', selectedTaskId: 't1', focus: 'agentTasks', motion: false,
    folded: new Set(['n1']), foldedStationsByRun: new Map([['r', new Set([JSON.stringify(['agent', 'alpha'])])]]),
  }, { width: 111, height: 40, now, palette, theme });
  assert.equal(folded.scroll.agentTasks.contentH, 2);
  assert.ok(rectText(folded, folded.layout.taskList).includes('primary'));
  assert.ok(rectText(folded, folded.layout.taskList).includes('secondary'));
  const rosterText = rectText(folded, folded.layout.agents);
  assert.ok(rosterText.includes('@alpha') && rosterText.includes('@beta'), 'narrow roster never hides folded stations');
});

test('narrow Agent critical and paused filters keep roster and task rows consistent', () => {
  const palette = paletteAt(0); const theme = createTheme({ palette, color: false });
  const criticalSnap = normalizeSnapshot({ version: 3, mode: 'live', connected: true, runs: [{ id: 'r', name: 'run', status: 'completed', nodes: [
    { id: 'n1', label: 'first', state: 'completed', agent: 'alpha', task_id: 't1', startedAt: '2026-12-16T00:00:00.000Z', completedAt: '2026-12-16T00:00:10.000Z' },
    { id: 'n2', label: 'second', state: 'completed', agent: 'alpha', task_id: 't2', startedAt: '2026-12-16T00:00:10.000Z', completedAt: '2026-12-16T00:00:15.000Z' },
    { id: 'n3', label: 'side', state: 'failed', agent: 'beta', task_id: 't3', startedAt: '2026-12-16T00:00:00.000Z', completedAt: '2026-12-16T00:00:01.000Z' },
  ], edges: [{ from: 'n1', to: 'n2' }] }], tasks: [
    { id: 't1', description: 'first', status: 'completed' },
    { id: 't2', description: 'second', status: 'completed' },
    { id: 't3', description: 'side', status: 'failed' },
  ] });
  const criticalNow = Date.parse('2026-12-16T00:01:00.000Z');
  const critical = renderApp(criticalSnap, { viewLayer: 'agent', language: 'en', sidebar: true, runIndex: 0, selectedNodeId: 'n1', selectedTaskId: 't1', graphFilter: 'critical', focus: 'agentTasks', motion: false }, { width: 111, height: 40, now: criticalNow, palette, theme });
  const criticalLines = critical.text.split('\n');
  const agentsRows = criticalLines.slice(critical.layout.agents.y + 1, critical.layout.agents.y + critical.layout.agents.h - 2);
  const alphaRow = agentsRows.find(line => line.includes('@alpha'));
  const betaRow = agentsRows.find(line => line.includes('@beta'));
  assert.ok(alphaRow && !alphaRow.includes('~'), `critical station alpha matches: ${alphaRow}`);
  assert.ok(betaRow && betaRow.includes('~'), `critical station beta is marked unmatched: ${betaRow}`);
  const alphaTasks = rectText(critical, critical.layout.taskList);
  assert.ok(alphaTasks.includes('first') && alphaTasks.includes('second'));
  assert.ok(!alphaTasks.includes('~'), 'critical-matching task rows carry no ~');
  const criticalBeta = renderApp(criticalSnap, { viewLayer: 'agent', language: 'en', sidebar: true, runIndex: 0, selectedNodeId: 'n3', selectedTaskId: 't3', graphFilter: 'critical', focus: 'agentTasks', motion: false }, { width: 111, height: 40, now: criticalNow, palette, theme });
  const betaTasks = rectText(criticalBeta, criticalBeta.layout.taskList);
  assert.ok(betaTasks.includes('side') && betaTasks.includes('~'), 'non-critical task row keeps ~ marker');
  const pausedSnap = normalizeSnapshot({ version: 3, mode: 'live', connected: true, runs: [{ id: 'r', name: 'run', status: 'running', nodes: [
    { id: 'p1', label: 'paused task', state: 'paused', agent: 'alpha', task_id: 'tp1' },
    { id: 'p2', label: 'running task', state: 'running', agent: 'beta', task_id: 'tp2' },
  ], edges: [] }], tasks: [
    { id: 'tp1', description: 'paused task', status: 'paused' },
    { id: 'tp2', description: 'running task', status: 'running' },
  ] });
  const paused = renderApp(pausedSnap, { viewLayer: 'agent', language: 'en', sidebar: true, runIndex: 0, selectedNodeId: 'p1', selectedTaskId: 'tp1', graphFilter: 'blocked', focus: 'agentTasks', motion: false }, { width: 111, height: 40, now, palette, theme });
  const pausedLines = paused.text.split('\n');
  const pausedAgents = pausedLines.slice(paused.layout.agents.y + 1, paused.layout.agents.y + paused.layout.agents.h - 2);
  const pausedAlpha = pausedAgents.find(line => line.includes('@alpha'));
  const pausedBeta = pausedAgents.find(line => line.includes('@beta'));
  assert.ok(pausedAlpha && !pausedAlpha.includes('~'), `paused station matches blocked filter: ${pausedAlpha}`);
  assert.ok(pausedBeta && pausedBeta.includes('~'), `running station is unmatched under blocked: ${pausedBeta}`);
  const pausedTasks = rectText(paused, paused.layout.taskList);
  assert.ok(pausedTasks.includes('paused task') && !pausedTasks.includes('~'), 'paused task row matches blocked filter');
  assert.equal(stationMemberMatchesFilter({ taskId: 'tp', task: { id: 'tp', status: 'paused' } }, 'blocked'), true);
});

test('narrow Agent zh localizes the unassigned AGENT TASKS title', () => {
  const palette = paletteAt(0); const theme = createTheme({ palette, color: false });
  const snap = normalizeSnapshot({ version: 3, mode: 'live', connected: true, runs: [{ id: 'r', name: 'run', status: 'pending', nodes: [
    { id: 'n', label: 'orphan work', state: 'pending', task_id: 't' },
  ], edges: [] }], tasks: [{ id: 't', description: 'orphan work', status: 'pending' }] });
  const frame = renderApp(snap, { viewLayer: 'agent', language: 'zh', sidebar: true, runIndex: 0, selectedNodeId: 'n', selectedTaskId: 't', focus: 'agentTasks', motion: false }, { width: 70, height: 24, now, palette, theme });
  assert.ok(frame.text.includes('代理任务 · ? 未分配'), 'zh unassigned task panel title uses stationName');
  assert.ok(rectText(frame, frame.layout.agents).includes('? 未分配'), 'zh roster names the unassigned station');
});

test('narrow Agent RUNS paints localized virtual badge and noWorkflow empty state', () => {
  const palette = paletteAt(0); const theme = createTheme({ palette, color: false });
  const virtualSnap = withOrphanRun(normalizeSnapshot({ version: 3, mode: 'live', connected: true, sessionId: 'virtual-runs', runs: [], tasks: [
    { id: 'orphan1', description: 'orphan one', status: 'pending', agent: 'alpha' },
  ] }));
  for (const [language, runLabel, badge] of [['en', 'UNATTACHED TASKS', 'UNATTACHED'], ['zh', '未归属任务', '未归属']]) {
    const frame = renderApp(virtualSnap, { viewLayer: 'agent', language, sidebar: true, runIndex: 0, selectedTaskId: 'orphan1', focus: 'runs', motion: false }, { width: 111, height: 40, now, palette, theme });
    const rect = frame.layout.runs;
    const line = frame.text.split('\n')[rect.y + 1];
    const inner = line.slice(rect.x + 1, rect.x + rect.w - 1);
    assert.ok(inner.startsWith('▸   '), `${language} virtual run leaves the status icon blank: ${inner}`);
    assert.ok(inner.includes(runLabel), `${language} virtual run keeps label: ${inner}`);
    const afterName = inner.slice(inner.indexOf(runLabel) + runLabel.length);
    assert.ok(afterName.trimStart().startsWith(badge), `${language} virtual run paints explicit badge: ${inner}`);
    const badgeOffset = inner.lastIndexOf(badge);
    const absoluteCol = rect.x + 1 + width(inner.slice(0, badgeOffset));
    assert.equal(frame.canvas.cells[rect.y + 1][absoluteCol].fg, palette.accent2, `${language} virtual badge uses accent2: ${inner}`);
  }
  for (const [language, empty] of [['en', 'No workflow yet.'], ['zh', '暂无 workflow。']]) {
    const emptySnap = normalizeSnapshot({ version: 3, mode: 'live', connected: true, runs: [], tasks: [] });
    const frame = renderApp(emptySnap, { viewLayer: 'agent', language, sidebar: true, runIndex: 0, focus: 'runs', motion: false }, { width: 70, height: 24, now, palette, theme });
    assert.ok(rectText(frame, frame.layout.runs).includes(empty), `${language} empty RUNS paints noWorkflow`);
  }
});

test('narrow Agent task painter draws zero rows for a two-row or one-row viewport without border writes', () => {
  const palette = paletteAt(0); const theme = createTheme({ palette, color: false });
  const snap = normalizeSnapshot({ version: 3, mode: 'live', connected: true, runs: [{ id: 'r', name: 'run', status: 'running', nodes: [{ id: 'n', label: 'primary', state: 'running', agent: 'alpha', task_id: 't' }], edges: [] }], tasks: [{ id: 't', description: 'primary', status: 'running', percent: 42 }] });
  const run = snap.runs[0];
  for (const height of [2, 1]) {
    const canvas = new Canvas(70, 4);
    const rect = { x: 0, y: 1, w: 70, h: height };
    const result = renderNarrowAgentTasks(canvas, rect, run, snap, {
      runIndex: 0, selectedNodeId: 'n', selectedTaskId: 't', focus: 'agentTasks', graphFilter: 'all', motion: false,
    }, { palette, language: 'en', time: 0, now, motion: false, criticalIds: new Set() });
    assert.equal(result.layout.viewportRows, 0);
    assert.equal(result.viewportH, 0);
    assert.equal(result.layout.visible.length, 0);
    assert.equal(result.region, null);
    assert.equal(result.bar, null);
    assert.equal(result.scroll, 0);
    const lines = canvas.toString(theme).split('\n');
    assert.ok(!lines.join('\n').includes('primary'), 'no task row painted into a zero-row viewport');
    if (height === 2) {
      assert.match(lines[rect.y + rect.h - 1], /^╰─*╯$/, 'bottom border row untouched by zero-row task painter');
      assert.equal(lines[rect.y + rect.h].trim(), '', 'rows below the panel stay untouched');
    }
  }
});

test('narrow Agent details bar and viewport stay strictly inside the small details rect', () => {
  const palette = paletteAt(0); const theme = createTheme({ palette, color: false });
  const longSnap = normalizeSnapshot({ version: 3, mode: 'live', connected: true, runs: [{ id: 'r', name: 'run', status: 'running', nodes: [
    { id: 'n', label: 'long subject', state: 'running', agent: 'alpha', task_id: 't' },
  ], edges: [] }], tasks: [{
    id: 't', description: 'long subject', status: 'running', percent: 33,
    summary: 'summary '.repeat(40),
    children: Array.from({ length: 12 }, (_, index) => ({ id: `c${index}`, description: `child ${index}`, status: index % 2 ? 'running' : 'completed' })),
    logs: Array.from({ length: 20 }, (_, index) => `log ${index}`),
    tokenRate: Array.from({ length: 20 }, (_, index) => index),
  }] });
  const ui = { viewLayer: 'agent', language: 'en', sidebar: true, runIndex: 0, selectedNodeId: 'n', selectedTaskId: 't', focus: 'details', motion: false };
  const opts = { width: 54, height: 42, now, palette, theme };
  const frame = renderApp(longSnap, ui, opts);
  const rect = frame.layout.details;
  const details = frame.scroll.details;
  assert.ok(details, 'details scroll bucket exists');
  assert.ok(details.maxScroll > 0, 'long details content scrolls');
  assert.ok(details.contentH > details.viewportH);
  assert.ok(details.viewportH <= rect.h - 2, 'details viewport excludes both border rows');
  assert.ok(details.bar, 'details scrollbar present');
  assert.ok(details.bar.x > rect.x && details.bar.x + details.bar.w < rect.x + rect.w, `details bar x strictly inside: ${JSON.stringify(details.bar)} rect ${JSON.stringify(rect)}`);
  assert.ok(details.bar.y > rect.y && details.bar.y + details.bar.h < rect.y + rect.h, `details bar y strictly inside: ${JSON.stringify(details.bar)} rect ${JSON.stringify(rect)}`);
  assert.ok(rect.y + rect.h <= 42 - 2, 'details rect ends above the footer');
  const lines = frame.text.split('\n');
  const footer = lines.slice(40);
  assert.equal(footer.length, 2);
  for (const line of footer) assert.equal(width(line), 54);
  assert.match(footer.join('\n'), /Help/);
  const scrolled = renderApp(longSnap, { ...ui, detailsScroll: 999 }, opts);
  assert.deepEqual(scrolled.text.split('\n').slice(40), footer, 'scrolling details never touches the footer');
  assert.ok(!footer.join('\n').includes('long subject'), 'details content never leaks into footer');
});
test('graph cell borders stay on their declared column and row', () => {
  for (const [columns, rows] of [[120, 40], [112, 36]]) {
    const result = renderApp(snapshot, { ...ui, graphScroll: 0, graphScrollTarget: 0, selectedNodeId: 'api' }, {
      width: columns, height: rows, time: 0, now, palette, theme,
    });
    const graphRect = result.layout.graph;
    const graph = result.graph;
    assert.ok(graph.layout);
    const innerX = graphRect.x + 2;
    const innerY = graphRect.y + 1;
    const offset = graph.layout.height <= graph.viewportH
      ? Math.floor((graph.viewportH - graph.layout.height) / 2)
      : -graph.scroll;
    const cells = result.canvas.cells;
    for (const box of graph.layout.boxes.values()) {
      const top = innerY + offset + box.y;
      if (top < innerY || top + box.h > innerY + graph.viewportH) continue;
      const left = innerX + box.x;
      assert.ok(['╭', '╔'].includes(cells[top][left].ch), `${columns} ${box.node.id} tl`);
      assert.ok(['╮', '╗'].includes(cells[top][left + box.w - 1].ch), `${columns} ${box.node.id} tr`);
      assert.ok(['╰', '╚'].includes(cells[top + box.h - 1][left].ch), `${columns} ${box.node.id} bl`);
      assert.ok(['╯', '╝'].includes(cells[top + box.h - 1][left + box.w - 1].ch), `${columns} ${box.node.id} br`);
      for (let row = 1; row < box.h - 1; row++) {
        assert.ok(['│', '║'].includes(cells[top + row][left].ch), `${columns} ${box.node.id} left ${row}`);
        assert.ok(['│', '║'].includes(cells[top + row][left + box.w - 1].ch), `${columns} ${box.node.id} right ${row}`);
      }
    }
  }
});

test('the graph keeps a clean border with no side scrollbar overlay', () => {
  const result = renderApp(snapshot, { ...ui, graphScroll: 20 }, {
    width: 120, height: 40, time: 0, now, palette, theme,
  });
  const graph = result.layout.graph;
  const x = graph.x + graph.w - 1;
  for (let y = graph.y + 1; y < graph.y + graph.h - 1; y++) {
    assert.equal(result.canvas.cells[y][x].ch, '│', `graph border row ${y}`);
  }
});

test('verbose details stay inside their panel and toasts do not overlay panels', () => {
  const toast = { id: 1, text: 'build-api completed', kind: 'completed', at: now };
  const result = renderApp(snapshot, {
    ...ui, verbose: true, selectedNodeId: 'api', toasts: [toast],
  }, { width: 70, height: 24, time: 0, now, palette, theme });
  const lines = result.text.split('\n');
  const footer = lines.at(-1);
  assert.match(footer, /build-api completed/);
  assert.equal(lines.filter(line => line.includes('build-api completed')).length, 1);
  assert.doesNotMatch(footer, /METRICS|RECENT LOG|ACTIVITY|──/);
  assert.match(footer, /●run.*◌wait.*\? Help/);
  assert.ok(result.hitboxes.helpHint.x > 1);
  const compact = renderApp(snapshot, { ...ui, verbose: false, selectedNodeId: 'api' }, {
    width: 140, height: 42, time: 0, now, palette, theme,
  });
  const verbose = renderApp(snapshot, {
    ...ui, verbose: true, selectedNodeId: 'api', detailsScroll: 999,
  }, {
    width: 140, height: 42, time: 0, now, palette, theme,
  });
  assert.doesNotMatch(compact.text, /RECENT LOG/);
  assert.match(verbose.text, /RECENT LOG/);
  assert.match(verbose.text, /reading src\/api\/schema/);
  const compactSmall = renderApp(snapshot, { ...ui, verbose: false, selectedNodeId: 'api' }, {
    width: 120, height: 40, time: 0, now, palette, theme,
  });
  const verboseSmall = renderApp(snapshot, {
    ...ui, verbose: true, selectedNodeId: 'api', detailsScroll: 999,
  }, {
    width: 120, height: 42, time: 0, now, palette, theme,
  });
  assert.doesNotMatch(compactSmall.text, /RECENT LOG/);
  assert.match(verboseSmall.text, /RECENT LOG/);
  assert.match(verboseSmall.text, /\[00:/);
});

test('a cycle is reported inside the graph instead of throwing', () => {
  const cyclic = normalizeSnapshot({
    sessionId: 's', tasks: [], runs: [{
      id: 'cycle', name: 'cycle', status: 'running',
      nodes: [{ id: 'a', label: 'a', state: 'pending' }, { id: 'b', label: 'b', state: 'pending' }],
      edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }],
    }],
  });
  const result = renderApp(cyclic, { ...ui, selectedNodeId: 'a' }, {
    width: 120, height: 40, time: 0, now, palette, theme,
  });
  assert.match(result.text, /Graph error/);
  assert.match(result.text, /cycle/i);
});

test('a precomputed graph layout is painted instead of recomputed', () => {
  const first = renderApp(snapshot, ui, {
    width: 140, height: 42, time: 1000, now, palette, theme,
  });
  assert.ok(first.graph.layout);
  // Shift every cached box right without changing the node set. A renderer
  // that silently recomputes would put the boxes back at their computed x, so
  // the shifted hitboxes prove the supplied geometry is the one painted.
  const boxes = new Map([...first.graph.layout.boxes].map(([id, box]) => [
    id, { ...box, x: box.x + 4 },
  ]));
  const cached = { ...first.graph.layout, boxes };
  const reused = renderApp(snapshot, ui, {
    width: 140, height: 42, time: 1000, now, palette, theme, graphLayout: cached,
  });
  assert.ok(first.hitboxes.nodes.size > 0, 'the fixture paints clickable nodes');
  for (const [id, rect] of first.hitboxes.nodes) {
    const moved = reused.hitboxes.nodes.get(id);
    assert.ok(moved, `${id} stays clickable through the cached layout`);
    assert.equal(moved.x, rect.x + 4, `${id} keeps the cached x offset`);
    assert.equal(moved.y, rect.y, `${id} keeps the cached y`);
    assert.equal(moved.w, rect.w, `${id} keeps the cached width`);
    assert.equal(moved.h, rect.h, `${id} keeps the cached height`);
  }
  assert.notEqual(reused.text, first.text, 'the cached geometry is what gets painted');
});

test('rebinding a supplied layout leaves the cached geometry and boxes untouched', () => {
  const edges = [{ from: 'a', to: 'b' }];
  const before = ghostSnapshot([
    { id: 'a', label: 'a', state: 'running', percent: 30 },
    { id: 'b', label: 'b', state: 'pending', percent: 0 },
  ], edges);
  const cached = computeLayout(before.runs[0], 52);
  assert.equal('rows' in cached, false, 'the layout publishes no secondary row map');
  const originalBoxes = new Map(cached.boxes);
  const originalNodes = new Map([...cached.boxes].map(([id, box]) => [id, box.node]));

  const after = ghostSnapshot([
    { id: 'a', label: 'a', state: 'completed', percent: 100 },
    { id: 'b', label: 'b', state: 'pending', percent: 0 },
  ], edges);
  const result = renderApp(after, ui, {
    width: 120, height: 40, time: 0, now, palette, theme, graphLayout: cached,
  });

  assert.notEqual(result.graph.layout, cached, 'a node rebind returns a derived layout');
  assert.equal('rows' in result.graph.layout, false);
  assert.equal(result.graph.layout.key, cached.key, 'rebinding does not change geometry identity');
  assert.equal(cached.boxes.size, originalBoxes.size);
  for (const [id, box] of cached.boxes) {
    assert.equal(box, originalBoxes.get(id), `${id}: the supplied box object is untouched`);
    assert.equal(box.node, originalNodes.get(id), `${id}: the supplied node binding is untouched`);
  }
  assert.equal(result.graph.layout.boxes.get('a').node.state, 'completed', 'the frame uses the current node');
});

test('the cached wire raster paints the identical full frame as a cold build', () => {
  for (const [label, options] of [
    ['120x40 en animated', { width: 120, height: 40, language: 'en', motion: true, time: 750 }],
    ['120x40 zh animated', { width: 120, height: 40, language: 'zh', motion: true, time: 1000 }],
    ['140x42 en animated', { width: 140, height: 42, language: 'en', motion: true, time: 500 }],
  ]) {
    const variant = { ...ui, language: options.language, motion: options.motion };
    const frame = {
      width: options.width, height: options.height, time: options.time, now, palette, theme,
    };
    const seed = renderApp(snapshot, variant, frame);
    assert.ok(seed.graph.layout, `${label}: the graph pane paints`);
    const graphLayout = seed.graph.layout;

    resetWireRaster();
    const cold = renderApp(snapshot, variant, { ...frame, graphLayout });
    assert.equal(wireRasterStats().builds, 1, `${label}: the cold frame builds one raster`);
    const warm = renderApp(snapshot, variant, { ...frame, graphLayout });
    assert.equal(wireRasterStats().builds, 1, `${label}: the warm frame reuses the static raster`);
    assert.equal(wireRasterStats().hits, 1, `${label}: the warm frame is a cache hit`);
    assert.equal(warm.text, cold.text, `${label}: ANSI text differs between cached and cold`);
    assert.deepEqual(warm.canvas.cells, cold.canvas.cells, `${label}: cell grid differs`);
    assert.deepEqual([...warm.hitboxes.nodes], [...cold.hitboxes.nodes], `${label}: node hitboxes differ`);
  }
});

// The graph canvas is as tall as the layout (thousands of rows for a capped
// chain) while the pane shows a few dozen. These witnesses count the source
// rows each step actually touches, so a regression back to a full-height
// clear or blit fails here instead of only showing up as a slower frame.
function rowAccessSpy(canvas) {
  const rows = new Set();
  canvas.cells = new Proxy(canvas.cells, {
    get(target, key) {
      if (typeof key === 'string' && /^\d+$/.test(key)) rows.add(Number(key));
      return target[key];
    },
  });
  return rows;
}

function tallChainSnapshot(nodes) {
  const id = index => `n${String(index).padStart(4, '0')}`;
  return ghostSnapshot(
    Array.from({ length: nodes }, (_, index) => ({
      id: id(index),
      label: `task-${String(index + 1).padStart(3, '0')}`,
      state: index === nodes - 1 ? 'running' : 'completed',
      percent: index === nodes - 1 ? 50 : 100,
    })),
    Array.from({ length: nodes - 1 }, (_, index) => ({ from: id(index), to: id(index + 1) })),
  );
}

test('blit reads only the source rows its destination clip can show', () => {
  const source = new Canvas(20, 900);
  const destination = new Canvas(20, 12);
  const rows = rowAccessSpy(source);
  destination.blit(source, 0, -400, { x: 0, y: 3, w: 20, h: 10 });
  assert.deepEqual(
    [...rows].sort((a, b) => a - b),
    Array.from({ length: 10 }, (_, index) => 403 + index),
    'the blit must read only the visible source window',
  );
});

test('a reused graph canvas clears only the viewport rows', () => {
  const buffers = createFrameBuffers();
  const height = 4096;
  const canvas = graphCanvasFor(buffers, 52, height, palette, { top: 0, bottom: 33 });
  const rows = rowAccessSpy(canvas);
  assert.equal(graphCanvasFor(buffers, 52, height, palette, { top: 17, bottom: 50 }), canvas);
  assert.deepEqual(
    [...rows].sort((a, b) => a - b),
    Array.from({ length: 33 }, (_, index) => 17 + index),
    'the clear must touch only the clipped viewport rows',
  );
  assert.equal(canvas.height, height, 'the full layout grid keeps its dimensions');
});

test('a new graph canvas is blank without a clear pass', () => {
  const buffers = createFrameBuffers();
  const first = graphCanvasFor(buffers, 52, 40, palette, { top: 0, bottom: 40 });
  const rows = rowAccessSpy(first);
  const fresh = graphCanvasFor(buffers, 52, 12, palette, { top: 0, bottom: 12 });
  assert.notEqual(fresh, first);
  assert.equal(rows.size, 0, 'the old grid is not cleared when a new one is allocated');
  assert.ok(fresh.cells.every(row => row.every(cell => cell.ch === ' ' && cell.cont === false &&
    cell.width === 1 && cell.flags === 0 && cell.fg === palette.text && cell.bg === palette.panel)));
});

test('a reused graph frame touches viewport rows and matches fresh buffers', () => {
  const tall = tallChainSnapshot(100);
  const variant = { ...ui, selectedNodeId: 'n0000' };
  const buffers = createFrameBuffers();
  const frame = { width: 120, height: 40, time: 0, now, palette, theme, buffers };
  const seed = renderApp(tall, variant, frame);
  const layout = seed.graph.layout;
  assert.ok(layout, 'the tall graph paints');
  assert.ok(layout.height > seed.graph.viewportH * 10, 'the layout is much taller than the viewport');
  const rows = rowAccessSpy(buffers.graph);
  const reused = renderApp(tall, variant, { ...frame, graphLayout: layout });
  const fresh = renderApp(tall, variant, {
    ...frame, buffers: createFrameBuffers(), graphLayout: layout,
  });
  const bound = seed.graph.viewportH + 12;
  assert.ok(rows.size <= bound,
    `reused canvas touched ${rows.size} rows, expected <= ${bound} (viewport ${seed.graph.viewportH})`);
  assert.ok(rows.size < layout.height / 10,
    `row work ${rows.size} must not scale with layout height ${layout.height}`);
  assert.equal(reused.text, fresh.text, 'ANSI text differs between reused and fresh canvases');
  assert.deepEqual(reused.canvas.cells, fresh.canvas.cells, 'cell grid differs between reused and fresh canvases');
  assert.deepEqual([...reused.hitboxes.nodes], [...fresh.hitboxes.nodes], 'node hitboxes differ');
});

test('scrolled reuse repaints the whole graph viewport identically', () => {
  const tall = tallChainSnapshot(100);
  const variant = { ...ui, selectedNodeId: 'n0000' };
  const buffers = createFrameBuffers();
  const frame = { width: 120, height: 40, time: 0, now, palette, theme, buffers };
  const seed = renderApp(tall, variant, frame);
  const layout = seed.graph.layout;
  assert.ok(seed.graph.maxScroll > 100, 'the tall graph scrolls');
  for (const graphScroll of [0, 37, 400, 0]) {
    const reused = renderApp(tall, { ...variant, graphScroll }, { ...frame, graphLayout: layout });
    const fresh = renderApp(tall, { ...variant, graphScroll }, {
      ...frame, buffers: createFrameBuffers(), graphLayout: layout,
    });
    assert.equal(reused.text, fresh.text, `scroll ${graphScroll}: ANSI text differs`);
    assert.deepEqual(reused.canvas.cells, fresh.canvas.cells, `scroll ${graphScroll}: cell grid differs`);
    assert.deepEqual([...reused.hitboxes.nodes], [...fresh.hitboxes.nodes],
      `scroll ${graphScroll}: node hitboxes differ`);
  }
});

test('default-color page surfaces keep the terminal background transparent', () => {
  const system = paletteFor('system', { appearance: 'dark' });
  const colored = createTheme({ palette: system, color: true, truecolor: true });
  const canvas = new Canvas(4, 2, { fg: system.text, bg: system.bg });
  canvas.fill(0, 0, 4, 2, { fg: system.text, bg: system.bg });
  canvas.put(0, 0, 'ok', { fg: system.accent, bg: system.bg });
  const text = canvas.toString(colored);
  assert.ok(text.includes('\x1b[49m'));
  assert.ok(text.includes('\x1b[39m'));
  assert.ok(!text.includes('48;2;'));
  canvas.fadeRect(0, 0, 4, 2, 0.58, '');
  assert.equal(canvas.cell(0, 0).bg, '');
  assert.ok(canvas.cell(0, 0).flags & 2);
});

test('truecolor themes emit ANSI and no-color themes do not', () => {
  const colored = createTheme({ palette, color: true, truecolor: true });
  const withColor = renderApp(snapshot, ui, { width: 120, height: 40, time: 0, now, palette, theme: colored });
  assert.ok(withColor.text.includes('\x1b[38;2;'));
  const plain = renderApp(snapshot, ui, { width: 120, height: 40, time: 0, now, palette, theme });
  assert.ok(!plain.text.includes('\x1b[38'));
});

test('Chinese chrome translates labels and exposes the footer settings button', () => {
  const result = renderApp(snapshot, { ...ui, language: 'zh', selectedNodeId: 'intake' }, {
    width: 140, height: 42, time: 0, now, palette, theme,
  });
  assert.match(result.text, /导航/);
  assert.match(result.text, /图谱/);
  assert.match(result.text, /设置/);
  assert.match(result.text, /指标/);
  assert.match(result.text, /连接/);
  assert.match(result.text, /\? 帮助/);
  assert.match(result.text, /思考/);
  assert.doesNotMatch(result.text, /回复/);
  assert.match(result.text, /刚刚/);
  assert.doesNotMatch(result.text, /图谱连线/);
  assert.doesNotMatch(result.text, /最近日志/);
  assert.doesNotMatch(result.text, /NAVIGATION|METRICS|RECENT LOG|SETTINGS|GRAPH LINKS/);
  assert.ok(result.hitboxes.settings);
  assert.ok(result.hitboxes.settings.y > result.layout.sidebar.y);
  assert.equal(result.hitboxes.settings.x + result.hitboxes.settings.w, 139);
});

test('the settings menu exposes theme, animation, language, and hitboxes', () => {
  const result = renderApp(snapshot, {
    ...ui, language: 'en', settingsMenu: true, settingsIndex: 0,
  }, { width: 120, height: 40, time: 0, now, palette, theme });
  assert.match(result.text, /SETTINGS/);
  assert.match(result.text, /Theme/);
  assert.match(result.text, /Animation/);
  assert.match(result.text, /Animation: ON \(this session\)/);
  assert.match(result.text, /Language/);
  assert.match(result.text, /English/);
  assert.deepEqual([...result.hitboxes.settingsOptions.keys()], ['theme', 'animation', 'language']);
  assert.ok(result.hitboxes.helpHint);
  const zh = renderApp(snapshot, {
    ...ui, language: 'zh', settingsMenu: true, settingsIndex: 2,
  }, { width: 120, height: 40, time: 0, now, palette, theme });
  assert.match(zh.text, /设置/);
  assert.match(zh.text, /主题/);
  assert.match(zh.text, /动画/);
  assert.match(zh.text, /本会话/);
  assert.match(zh.text, /中文/);
});

test('wheel regions cover exactly the three panes and exclude chrome', () => {
  const result = renderApp(snapshot, ui, { width: 120, height: 40, time: 0, now, palette, theme });
  const regions = result.hitboxes.regions;
  assert.deepEqual([...regions.keys()], ['graph', 'tasks', 'details']);
  assert.deepEqual(regions.get('graph'), result.layout.graph);
  assert.deepEqual(regions.get('details'), result.layout.details);
  assert.deepEqual(regions.get('tasks'), { x: 1, y: 15, w: 24, h: 22 });

  const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w &&
    a.y < b.y + b.h && b.y < a.y + a.h;
  const rects = [...regions.values()];
  for (let index = 0; index < rects.length; index++) {
    for (let other = index + 1; other < rects.length; other++) {
      assert.ok(!overlaps(rects[index], rects[other]), `region overlap ${index}/${other}`);
    }
  }

  const center = rect => [rect.x + Math.floor(rect.w / 2), rect.y + Math.floor(rect.h / 2)];
  for (const [id, rect] of regions) {
    assert.equal(regionAt(...center(rect), regions), id, `center of ${id}`);
  }
  const outside = [
    [0, 0], [0, 39],
    [25, 20], [1, 4], [1, 14], [1, 38], [1, 39],
    [83, 20],
  ];
  for (const [x, y] of outside) {
    assert.equal(regionAt(x, y, regions), null, `outside cell ${x},${y}`);
  }
});

test('duty exposes runs, cells, orphan tasks, and details scroll regions', () => {
  const result = renderApp(snapshot, { ...ui, focus: 'tasks' }, {
    width: 70, height: 24, time: 0, now, palette, theme,
  });
  const regions = result.hitboxes.regions;
  assert.deepEqual([...regions.keys()], ['runs', 'cells', 'tasks', 'details']);
  assert.ok(result.scroll.tasks.viewportH > 0);
  assert.ok(result.scroll.tasks.bar);
  assert.equal(result.scroll.graph.viewportH, 0);
  const detailsRegion = regions.get('details');
  assert.ok(detailsRegion);
  assert.equal(regionAt(35, detailsRegion.y + 1, regions), 'details');
  assert.equal(regionAt(35, 0, regions), null);
  assert.equal(regionAt(35, 22, regions), null);
});

test('graph scrollbar uses the last interior column and tracks the offset', () => {
  const top = renderApp(snapshot, ui, { width: 120, height: 40, time: 0, now, palette, theme });
  const graph = top.layout.graph;
  const bar = top.scroll.graph.bar;
  assert.ok(bar);
  assert.equal(bar.x, graph.x + graph.w - 2);
  assert.equal(bar.w, 1);
  assert.equal(bar.y, graph.y + 1);
  assert.equal(bar.h, top.scroll.graph.viewportH);
  assert.deepEqual(top.hitboxes.scrollbars.get('graph'), bar);
  assert.equal(top.canvas.cells[bar.y][graph.x + graph.w - 1].ch, '│');
  assert.equal(top.canvas.cells[bar.y][bar.x].ch, '█');
  assert.equal(top.canvas.cells[bar.y + bar.thumbH][bar.x].ch, '░');

  const bottom = renderApp(snapshot, { ...ui, graphScroll: 47 }, {
    width: 120, height: 40, time: 0, now, palette, theme,
  });
  assert.equal(bottom.scroll.graph.offset, 47);
  const bottomBar = bottom.scroll.graph.bar;
  assert.equal(bottom.scroll.graph.maxScroll, 54);
  assert.equal(bottom.scroll.graph.offset, 47);
  const maxed = renderApp(snapshot, { ...ui, graphScroll: 999 }, {
    width: 120, height: 40, time: 0, now, palette, theme,
  });
  assert.equal(maxed.scroll.graph.offset, 54);
  assert.equal(maxed.scroll.graph.bar.thumbTop + maxed.scroll.graph.bar.thumbH,
    maxed.scroll.graph.bar.y + maxed.scroll.graph.bar.h);
  assert.equal(bottom.canvas.cells[bottomBar.y][bottomBar.x].ch, '░');
  assert.equal(bottom.canvas.cells[bottomBar.y + bottomBar.h - 1][bottomBar.x].ch, '░');

  const tall = renderApp(snapshot, ui, { width: 120, height: 100, time: 0, now, palette, theme });
  assert.equal(tall.scroll.graph.maxScroll, 0);
  assert.equal(tall.scroll.graph.bar, null);
  const column = tall.layout.graph.x + tall.layout.graph.w - 2;
  for (let y = tall.layout.graph.y + 1; y < tall.layout.graph.y + tall.layout.graph.h - 1; y++) {
    assert.ok(!['░', '█'].includes(tall.canvas.cells[y][column].ch), `rail at ${column},${y}`);
  }
});

test('navigation tasks scroll by items with a reserved bar column', () => {
  const tasks = navTasks(snapshot);
  assert.equal(tasks.length, 43);
  const fullList = { ...ui, taskScope: 'all', completedCollapsed: false };

  const top = renderApp(snapshot, fullList, { width: 120, height: 40, time: 0, now, palette, theme });
  assert.equal(top.scroll.tasks.contentH, 43);
  assert.equal(top.scroll.tasks.viewportH, 11);
  assert.equal(top.scroll.tasks.maxScroll, 32);
  assert.equal(top.scroll.tasks.offset, 0);
  assert.deepEqual(
    [top.scroll.tasks.bar.x, top.scroll.tasks.bar.y, top.scroll.tasks.bar.h, top.scroll.tasks.bar.w],
    [24, 15, 22, 1],
  );
  assert.equal(top.hitboxes.tasks.size, 0);
  const topGeometry = taskListLayout(top.layout.sidebar, snapshot, fullList);
  assert.deepEqual(topGeometry.visible.map(task => task.id), tasks.slice(0, 11).map(task => task.id));
  assert.equal(topGeometry.x, 1);
  assert.equal(topGeometry.contentW, 23);
  assert.equal(topGeometry.x + topGeometry.contentW, top.scroll.tasks.bar.x);
  assert.equal(
    taskAtPoint(top.layout.sidebar, snapshot, fullList, 24, topGeometry.tasksY), undefined,
    'bar column is not clickable',
  );
  assert.equal(top.canvas.cells[top.scroll.tasks.bar.y][24].ch, '█');
  assert.equal(top.canvas.cells[top.scroll.tasks.bar.y][25].ch, '│');

  const bottom = renderApp(snapshot, { ...fullList, tasksScroll: 33 }, {
    width: 120, height: 40, time: 0, now, palette, theme,
  });
  assert.equal(bottom.scroll.tasks.offset, 32);
  assert.equal(bottom.hitboxes.tasks.size, 0);
  assert.deepEqual(
    taskListLayout(bottom.layout.sidebar, snapshot, { ...fullList, tasksScroll: 33 }).visible.map(task => task.id),
    tasks.slice(32).map(task => task.id),
  );
  const bottomBar = bottom.scroll.tasks.bar;
  assert.equal(bottomBar.thumbTop + bottomBar.thumbH, bottomBar.y + bottomBar.h);

  const small = renderApp(snapshot, { ...fullList, tasksScroll: 35 }, {
    width: 112, height: 36, time: 0, now, palette, theme,
  });
  assert.equal(small.scroll.tasks.viewportH, 9);
  assert.equal(small.scroll.tasks.maxScroll, 34);
  assert.equal(small.scroll.tasks.offset, 34);
  assert.deepEqual(
    taskListLayout(small.layout.sidebar, snapshot, { ...fullList, tasksScroll: 35 }).visible.map(task => task.id),
    tasks.slice(34).map(task => task.id),
  );
  assert.equal(small.scroll.tasks.bar.thumbTop, 31);
  assert.equal(small.scroll.tasks.bar.thumbH, 2);

  const short = renderApp(snapshot, fullList, { width: 140, height: 24, time: 0, now, palette, theme });
  assert.equal(short.scroll.tasks.viewportH, 4);
  assert.equal(short.scroll.tasks.maxScroll, 39);
  assert.equal(short.hitboxes.regions.get('tasks').h, 8);
  assert.doesNotMatch(short.text, /\+39 more/);

  const roots = snapshot.tasks.filter(task => !task.parentTaskId).slice(0, 3);
  const few = { ...snapshot, runs: [], tasks: roots };
  const fit = renderApp(few, { ...ui, completedCollapsed: false, selectedTaskId: roots[0].id }, {
    width: 120, height: 40, time: 0, now, palette, theme,
  });
  assert.equal(fit.scroll.tasks.contentH, 3);
  assert.equal(fit.scroll.tasks.maxScroll, 0);
  assert.equal(fit.scroll.tasks.bar, null);
  assert.equal(fit.hitboxes.tasks.size, 0);
  assert.deepEqual(
    taskListLayout(fit.layout.sidebar, few, { ...ui, completedCollapsed: false, selectedTaskId: roots[0].id })
      .visible.map(task => task.id),
    navTasks(few).map(task => task.id),
  );
});

test('details measure scrollable content and clip above the viewport', () => {
  const verbose = { ...ui, verbose: true, selectedNodeId: 'api' };
  const top = renderApp(snapshot, verbose, { width: 120, height: 40, time: 0, now, palette, theme });
  assert.equal(top.scroll.details.contentH, 52);
  assert.equal(top.scroll.details.viewportH, 32);
  assert.equal(top.scroll.details.maxScroll, 20);
  const bar = top.scroll.details.bar;
  assert.deepEqual([bar.x, bar.y, bar.h, bar.w], [118, 5, 32, 1]);
  assert.deepEqual(top.hitboxes.scrollbars.get('details'), bar);
  assert.equal(top.canvas.cells[bar.y][119].ch, '│');
  assert.equal(top.canvas.cells[bar.y][bar.x].ch, '█');

  const bottom = renderApp(snapshot, { ...verbose, detailsScroll: 5 }, {
    width: 120, height: 40, time: 0, now, palette, theme,
  });
  assert.equal(bottom.scroll.details.offset, 5);
  assert.notEqual(bottom.text, top.text);
  assert.match(top.text, /NODE · build-api/);
  assert.match(bottom.text, /NODE · build-api/);

  const rect = top.layout.details;
  for (const result of [top, bottom]) {
    for (let x = rect.x + 1; x <= rect.x + rect.w - 2; x++) {
      assert.equal(result.canvas.cells[rect.y + 1][x].ch, ' ', `clip row ${x}`);
    }
    let content = 0;
    for (let x = rect.x + 1; x <= rect.x + rect.w - 2; x++) {
      if (result.canvas.cells[rect.y + 2][x].ch !== ' ') content++;
    }
    assert.ok(content > 0, 'first content row is populated');
  }

  for (let y = 0; y < 40; y++) {
    for (let x = 0; x < 120; x++) {
      const inDetails = x >= rect.x && x < rect.x + rect.w &&
        y >= rect.y && y < rect.y + rect.h;
      if (!inDetails) {
        assert.equal(bottom.canvas.cells[y][x].ch, top.canvas.cells[y][x].ch, `${x},${y}`);
      }
    }
  }

  const compact = renderApp(snapshot, ui, { width: 120, height: 40, time: 0, now, palette, theme });
  assert.equal(compact.scroll.details.contentH, 33);
  assert.equal(compact.scroll.details.viewportH, 32);
  assert.equal(compact.scroll.details.maxScroll, 1);
  assert.ok(compact.scroll.details.bar);

  const mid = renderApp(snapshot, ui, { width: 112, height: 36, time: 0, now, palette, theme });
  assert.equal(mid.scroll.details.contentH, 33);
  assert.equal(mid.scroll.details.viewportH, 28);
  assert.equal(mid.scroll.details.maxScroll, 5);
  assert.deepEqual([mid.scroll.details.bar.x, mid.scroll.details.bar.y, mid.scroll.details.bar.h], [110, 5, 28]);
  assert.equal(mid.scroll.details.offset, 0);
});

test('partially visible node hitboxes clamp to the graph viewport', () => {
  const result = renderApp(snapshot, { ...ui, graphScroll: 3 }, {
    width: 120, height: 40, time: 0, now, palette, theme,
  });
  assert.equal(result.scroll.graph.offset, 3);
  assert.deepEqual(result.hitboxes.nodes.get('intake'), { x: 42, y: 4, w: 25, h: 6 });
  assert.equal(result.hitboxes.nodes.has('security'), false);
  const graph = result.layout.graph;
  for (const [id, rect] of result.hitboxes.nodes) {
    assert.ok(rect.y >= graph.y + 1, `${id} top`);
    assert.ok(rect.y + rect.h <= graph.y + 1 + result.graph.viewportH, `${id} bottom`);
    assert.ok(rect.x >= graph.x + 2, `${id} left`);
    assert.ok(rect.x + rect.w <= graph.x + graph.w - 2, `${id} right`);
  }
});

test('details subject key changes only when the subject changes', () => {
  const node = detailsSubjectKey(snapshot, { ...ui, focus: 'graph', selectedNodeId: 'api' });
  const otherNode = detailsSubjectKey(snapshot, { ...ui, focus: 'graph', selectedNodeId: 'intake' });
  const task = detailsSubjectKey(snapshot, { ...ui, focus: 'tasks', selectedTaskId: 'st_index' });
  const run = detailsSubjectKey(snapshot, { ...ui, focus: 'graph', selectedNodeId: undefined });
  assert.match(node, /^node:.*:api$/);
  assert.match(task, /^task:/);
  assert.match(run, /^run:/);
  assert.notEqual(node, otherNode);
  assert.equal(node, detailsSubjectKey(snapshot, {
    ...ui, focus: 'graph', selectedNodeId: 'api', detailsScroll: 5, tasksScroll: 4, graphScroll: 20,
  }));
});

test('narrow duty clamps out-of-range run selection and renders status-only nodes', () => {
  const base = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'duty-clamp',
    provenance: {
      origin: 'controller', statePath: '/tmp/duty-clamp.json', capturedAt: '2026-11-10T00:00:00Z',
    },
    runs: [
      {
        id: 'run_a', name: 'first run', status: 'completed',
        nodes: [{ id: 'n_a', label: 'Node A', state: 'completed', task_id: 'st_a' }], edges: [],
      },
      {
        id: 'run_b', name: 'last run', status: 'running',
        nodes: [{ id: 'n_b', label: 'Status Node', state: 'running', task_id: 'st_b' }], edges: [],
      },
    ],
    tasks: [
      { id: 'st_a', description: 'Task A', status: 'completed' },
      { id: 'st_b', description: 'Task B', status: 'running' },
    ],
  });
  const clampedRun = base.runs.at(-1);
  const clampedNode = clampedRun.nodes[0];
  const statusOnly = {
    ...base,
    runs: base.runs.map(run => run.id !== clampedRun.id ? run : {
      ...run,
      nodes: run.nodes.map(node => ({
        ...node, label: 'Status Node', state: undefined, status: 'running', percent: undefined,
      })),
    }),
  };
  const result = renderApp(statusOnly, {
    ...ui, runIndex: 999, selectedNodeId: clampedNode.id, selectedTaskId: undefined,
  }, { width: 54, height: 42, time: 0, now, palette, theme });
  assert.equal(result.layout.layout, 'duty');
  const runRect = result.hitboxes.runs.get(clampedRun.id);
  assert.ok(runRect, 'clamped last run is painted');
  const runRow = frameLines(result)[runRect.y].slice(runRect.x, runRect.x + runRect.w);
  assert.match(runRow, /▸/, 'clamped last run is selected');
  assert.ok(result.text.includes(`CELLS · ${clampedRun.name}`));
  const nodeRect = result.hitboxes.nodes.get(clampedNode.id);
  assert.ok(nodeRect);
  const nodeRow = frameLines(result)[nodeRect.y].slice(nodeRect.x, nodeRect.x + nodeRect.w);
  assert.match(nodeRow, /Status Node/);
  assert.match(nodeRow, /Running/, 'status-only node renders its status');
  assert.equal(result.hitboxes.tasks.size, 0, 'narrow TASKS remains keyboard-only');
});

test('duty names its subject and renders focus as a visible glyph', () => {
  const at = (focus, overrides = {}) => renderApp(snapshot, { ...ui, focus, ...overrides }, {
    width: 54, height: 42, time: 0, now, palette, theme,
  });
  const frames = {
    graph: at('graph'), runs: at('runs'), cells: at('cells'),
    details: at('details'), duty: at('duty'),
  };
  assert.match(frames.graph.text, /CURRENT NODE · build-api/);
  assert.doesNotMatch(frames.graph.text, /DUTY/);
  assert.match(frames.runs.text, /▸ RUNS/);
  assert.match(frames.cells.text, /▸ CELLS · integration review/);
  assert.match(frames.details.text, /▸ CURRENT NODE · build-api/);
  assert.match(frames.duty.text, /▸ CURRENT NODE · build-api/);
  assert.doesNotMatch(frames.graph.text, /▸ RUNS|▸ CELLS|▸ CURRENT NODE/);
  assert.notEqual(frames.graph.text, frames.details.text);
  assert.notEqual(frames.runs.text, frames.graph.text);
  assert.notEqual(frames.cells.text, frames.graph.text);
  assert.notEqual(frames.details.text, frames.runs.text);
  assert.equal(frames.duty.text, frames.details.text);

  const zh = at('details', { language: 'zh' });
  assert.match(zh.text, /▸ 当前节点 · build-api/);
  assert.doesNotMatch(zh.text, /任务面板/);
});

test('selected narrow run and cell rows keep a row-level marker without color', () => {
  const runs = renderApp(snapshot, { ...ui, runIndex: 2, focus: 'runs' }, {
    width: 54, height: 42, time: 0, now, palette, theme,
  });
  const selectedRun = frameLines(runs).find(line => /^│/.test(line) && line.includes('release audit'));
  assert.ok(selectedRun, 'selected third run row is painted');
  assert.match(selectedRun, /^│ ▸ /, 'selected non-first run carries the row marker');
  const otherRun = frameLines(runs).find(line => /^│/.test(line) && line.includes('integration review'));
  assert.ok(otherRun, 'unselected first run row is painted');
  assert.match(otherRun, /^│   /, 'unselected run keeps the marker column blank');
  assert.doesNotMatch(otherRun, /▸/);

  const cells = renderApp(snapshot, {
    ...ui, runIndex: 0, focus: 'cells', selectedNodeId: 'api',
  }, { width: 54, height: 42, time: 0, now, palette, theme });
  const selectedCell = frameLines(cells).find(line => /^│/.test(line) && line.includes('build-api'));
  assert.ok(selectedCell, 'selected third cell row is painted');
  assert.match(selectedCell, /^│ ▸ /, 'selected non-first cell carries the row marker');
  const otherCell = frameLines(cells).find(line => /^│/.test(line) && line.includes('intake'));
  assert.ok(otherCell, 'unselected first cell row is painted');
  assert.match(otherCell, /^│   /, 'unselected cell keeps the marker column blank');
  assert.doesNotMatch(otherCell, /▸/);
});

test('help scrolls to every documented key at 54x20 with the data line pinned', () => {
  const help = (helpScroll, width = 54, height = 20) => renderApp(snapshot, {
    ...ui, help: true, helpScroll,
  }, { width, height, time: 0, now, palette, theme });
  const top = help(0);
  const end = help(999);
  assert.equal(top.help.total, 33);
  assert.equal(top.help.scroll, 0);
  assert.ok(top.help.maxScroll > 0);
  assert.equal(end.help.scroll, end.help.maxScroll);
  assert.match(top.text, /Click/);
  assert.match(top.text, /PgUp \/ PgDn/);
  assert.match(top.text, /g \/ G  Home\/End/);
  assert.match(end.text, /q\s+quit \(close Help first\)/, 'Help says it must close before quitting');
  assert.match(end.text, /\? \/ Esc/);
  assert.match(end.text, /\bs\s+open settings/);
  assert.match(end.text, /\bx \/ X \/ u\s+x clears/);
  assert.match(end.text, /\br\s+restart demo cycle/);
  assert.match(end.text, /1 \/ 2 \/ 3 \/ 4\s+1 runs · 2 cells/, 'Help lists the layer-selected duty focus row');
  const all = top.text + end.text;
  for (const key of ['s', 'r', '? / Esc', 'q', 'g / G', 'Home/End']) {
    assert.ok(all.includes(key), `help key missing ${key}`);
  }
  const topData = frameLines(top).find(line => line.includes('Demo data:'));
  const endData = frameLines(end).find(line => line.includes('Demo data:'));
  assert.ok(topData);
  assert.equal(endData, topData);
  assert.match(top.text, /\d+-\d+\/33/);
  assert.match(end.text, /21-33\/33/);
  let sawGraphView = false;
  for (let offset = 0; offset <= end.help.maxScroll; offset++) {
    const row = help(offset);
    assert.equal(row.help.scroll, offset, `Help reaches scroll offset ${offset} at 54x20`);
    if (/\bw\s+switch UI layer/.test(row.text)) sawGraphView = true;
  }
  assert.ok(sawGraphView, 'Help scrolls to the w layer-switch row at 54x20');

  const roomy = help(0, 54, 42);
  assert.equal(roomy.help.maxScroll, 1);
  assert.equal(roomy.help.visibleRows, 32);
  assert.doesNotMatch(roomy.text, /\d+-\d+\/22/);
  const wide = help(0, 120, 40);
  assert.equal(wide.help.maxScroll, 1);
});

test('help w row and duty focus row follow the active layer in both languages', () => {
  for (const language of ['en', 'zh']) {
    const layerRows = {
      agent: language === 'en' ? '1 runs · 2 agents · 3 tasks · 4 details' : '1 运行 · 2 代理 · 3 任务 · 4 详情',
      dag: language === 'en' ? '1 runs · 2 cells · 3 details · 4 tasks' : '1 运行 · 2 节点 · 3 详情 · 4 任务',
    };
    for (const viewLayer of ['agent', 'dag']) {
      const frame = renderApp(snapshot, { ...ui, language, viewLayer, help: true, helpScroll: 0 }, {
        width: 120, height: 40, time: 0, now, palette, theme,
      });
      assert.equal(frame.help.total, 33, `${language} ${viewLayer} help keeps 33 rows`);
      const lines = frameLines(frame);
      const dutyRow = lines.find(line => line.includes('1 / 2 / 3 / 4'));
      assert.ok(dutyRow, `${language} ${viewLayer}: duty focus row is painted`);
      assert.ok(dutyRow.includes(layerRows[viewLayer]), `${language} ${viewLayer}: layer duty copy ${dutyRow}`);
      const otherLayer = viewLayer === 'agent' ? layerRows.dag : layerRows.agent;
      assert.ok(!dutyRow.includes(otherLayer), `${language} ${viewLayer}: other layer copy stays hidden`);
      const wRow = lines.find(line => /\bw\s+/.test(line) && line.includes(t(language, 'helpGraphView')));
      assert.ok(wRow, `${language} ${viewLayer}: w row paints ${t(language, 'helpGraphView')}`);
      assert.match(wRow, language === 'en' ? /Agent.*DAG/ : /代理.*DAG/, `${language} ${viewLayer}: w row names both layers`);
    }
  }
});

test('footer hints mention the w layer switch in every layer and focus state', () => {
  const states = [
    { viewLayer: 'agent', focus: 'agents', key: 'footerAgentsHint' },
    { viewLayer: 'agent', focus: 'tasks', key: 'footerAgentTasksHint' },
    { viewLayer: 'agent', focus: 'agentTasks', key: 'footerAgentTasksHint' },
    { viewLayer: 'agent', focus: 'runs', key: 'footerRunsHint' },
    { viewLayer: 'agent', focus: 'details', key: 'footerDetailsHint' },
    { viewLayer: 'agent', focus: 'agents', runOverview: true, key: 'footerOverviewHint' },
    { viewLayer: 'dag', focus: 'graph', key: 'footerGraphHint' },
    { viewLayer: 'dag', focus: 'cells', key: 'footerGraphHint' },
    { viewLayer: 'dag', focus: 'tasks', key: 'footerTasksHint' },
    { viewLayer: 'dag', focus: 'details', key: 'footerDetailsHint' },
    { viewLayer: 'dag', focus: 'runs', key: 'footerRunsHint' },
    { viewLayer: 'dag', focus: 'graph', runOverview: true, key: 'footerOverviewHint' },
  ];
  for (const language of ['en', 'zh']) {
    for (const state of states) {
      const frame = renderApp(snapshot, {
        ...ui, language, motion: false, runOverview: false, ...state,
      }, { width: 160, height: 40, time: 0, now, palette, theme });
      const footer = frameLines(frame).at(-1);
      const label = `${language} ${state.viewLayer} ${state.focus}${state.runOverview ? ' overview' : ''}`;
      assert.ok(footer.includes(t(language, state.key)), `${label}: footer uses ${state.key}: ${footer}`);
      const marker = language === 'en' ? /\bw layer\b/ : /\bw 界面/;
      assert.match(footer, marker, `${label}: footer mentions the w layer switch`);
    }
  }
});

test('footer names actions in both languages and keeps m/x hitboxes inside 54 columns', () => {
  const foot = (language = 'en', width = 54) => renderApp(snapshot, {
    ...ui, language,
  }, { width, height: 42, time: 0, now, palette, theme });
  const en = foot('en');
  const footer = frameLines(en).at(-1);
  assert.match(footer, /● ✓ × ◌/);
  assert.match(footer, /\? Help m select x clear/);
  assert.match(footer, /⚙ SETTINGS/);
  assert.doesNotMatch(footer, /…/);
  for (const key of ['helpHint', 'selectHint', 'clearHint', 'settings']) {
    const rect = en.hitboxes[key];
    assert.ok(rect, `${key} hitbox`);
    assert.ok(rect.x >= 0 && rect.x + rect.w <= 54, `${key} inside 0-53`);
    assert.equal(rect.y, 41);
  }
  assert.ok(en.hitboxes.settings.x + en.hitboxes.settings.w <= 54);

  const zh = foot('zh');
  const zhFooter = frameLines(zh).at(-1);
  assert.match(zhFooter, /m 选区/);
  assert.match(zhFooter, /x 清除/);
  assert.match(zhFooter, /⚙ 设置/);
  for (const key of ['selectHint', 'clearHint']) {
    const rect = zh.hitboxes[key];
    assert.ok(rect, `zh ${key} hitbox`);
    assert.ok(rect.x + rect.w <= 54);
  }
  assert.equal(zh.hitboxes.settings.x + zh.hitboxes.settings.w, 53);

  const wide = renderApp(snapshot, ui, {
    width: 120, height: 40, time: 0, now, palette, theme,
  });
  const wideFooter = frameLines(wide).at(-1);
  assert.match(wideFooter, /●run ✓done ×fail ◌wait/);
  assert.match(wideFooter, /m select x clear/);
  assert.equal(wide.hitboxes.settings.x + wide.hitboxes.settings.w, 119);
  assert.ok(wide.hitboxes.selectHint && wide.hitboxes.clearHint);

  for (const language of ['en', 'zh']) {
    const at160 = renderApp(snapshot, { ...ui, language }, {
      width: 160, height: 40, time: 0, now, palette, theme,
    });
    const footerLine = frameLines(at160).at(-1);
    assert.match(footerLine, language === 'en' ? /w layer/ : /w 界面/);
    for (const columns of [54, 112, 120]) {
      const result = renderApp(snapshot, { ...ui, language }, {
        width: columns, height: 40, time: 0, now, palette, theme,
      });
      const settings = result.hitboxes.settings;
      assert.equal(settings.x + settings.w, columns - 1, `${language} settings right at ${columns}`);
      assert.ok(settings.x >= 0 && settings.w > 0, `${language} settings inside ${columns}`);
      assert.ok(result.hitboxes.selectHint, `${language} select hint at ${columns}`);
      assert.ok(result.hitboxes.clearHint, `${language} clear hint at ${columns}`);
      assert.ok(result.hitboxes.selectHint.x + result.hitboxes.selectHint.w <= columns);
      assert.ok(result.hitboxes.clearHint.x + result.hitboxes.clearHint.w <= columns);
    }
  }

  for (const columns of [40, 51, 54, 60, 64, 71, 84, 120]) {
    const result = renderApp(snapshot, ui, {
      width: columns, height: 42, time: 0, now, palette, theme,
    });
    const settings = result.hitboxes.settings;
    assert.equal(settings.x + settings.w, columns - 1, `settings right at ${columns}`);
    assert.ok(settings.x >= 0 && settings.w > 0, `settings inside ${columns}`);
    assert.ok(result.hitboxes.selectHint, `select hint at ${columns}`);
    assert.ok(result.hitboxes.clearHint, `clear hint at ${columns}`);
    assert.ok(result.hitboxes.selectHint.x + result.hitboxes.selectHint.w <= columns);
    assert.ok(result.hitboxes.clearHint.x + result.hitboxes.clearHint.w <= columns);
  }
});

// A stale capture keeps its last recorded activity as evidence, but it is no
// longer live work: the graph and navigation must freeze that activity age and
// every spinner/shimmer at the capture instant while the header keeps growing.
function staleCaptureFixture() {
  const capturedAt = Date.UTC(2026, 10, 10, 12, 0, 0);
  const startedAt = new Date(capturedAt - 60_000).toISOString();
  const snap = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'stale-graph',
    provenance: {
      origin: 'controller', statePath: '/tmp/herdr-dag/state.json',
      capturedAt: new Date(capturedAt).toISOString(),
    },
    runs: [{
      id: 'run_stale', name: 'Stale run', status: 'running',
      createdAt: new Date(capturedAt - 3600_000).toISOString(),
      updatedAt: new Date(capturedAt).toISOString(),
      nodes: [
        {
          id: 'stale_node', label: 'stale probe', state: 'running', task_id: 'st_stale',
          startedAt, percent: 40,
          activity: { phase: 'tool', tool: 'rg', since: capturedAt - 5000, lastAt: capturedAt - 1000 },
        },
        {
          id: 'stale_done', label: 'stale done', state: 'completed', task_id: 'st_stale_done',
          startedAt: new Date(capturedAt - 120_000).toISOString(), percent: 100,
          completedAt: new Date(capturedAt - 10_000).toISOString(),
        },
      ],
      edges: [{ from: 'stale_node', to: 'stale_done' }],
    }],
    tasks: [
      { id: 'st_stale', description: 'stale probe task', status: 'running', startedAt },
      {
        id: 'st_stale_done', description: 'stale finished task', status: 'completed',
        startedAt: new Date(capturedAt - 120_000).toISOString(),
        completedAt: new Date(capturedAt - 10_000).toISOString(),
      },
    ],
  });
  return { snap, capturedAt };
}

const regionCells = (result, rect) => {
  const rows = [];
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    rows.push(result.canvas.cells[y].slice(rect.x, rect.x + rect.w));
  }
  return rows;
};
const regionText = (result, rect) => regionCells(result, rect)
  .map(row => row.map(cell => cell.ch).join('')).join('\n');
const regionSignature = (result, rect) => regionCells(result, rect)
  .map(row => row.map(cell => `${cell.ch}\u0000${cell.fg}\u0000${cell.bg}\u0000${cell.flags}`).join('\u0001'))
  .join('\n');

test('a stale capture freezes graph and sidebar activity age and animation', () => {
  const { snap, capturedAt } = staleCaptureFixture();
  const staleUi = {
    ...ui, runIndex: 0, focus: 'graph', selectedNodeId: 'stale_node', selectedTaskId: 'st_stale',
  };
  const frame = (timeValue, frameNow, motion = true) => renderApp(snap, { ...staleUi, motion }, {
    width: 140, height: 42, time: timeValue, now: frameNow, palette, theme,
  });

  const atCapture = frame(0, capturedAt + 120_000);
  assert.match(atCapture.text, /▲ STALE/, 'the fixture renders as stale');
  const graph = regionText(atCapture, atCapture.layout.graph);
  assert.match(graph, /rg running 5s/, 'graph activity is measured to the capture instant');
  assert.doesNotMatch(graph, /running 8h/, 'graph activity does not include time after capture');

  const twoMinutesLater = frame(0, capturedAt + 240_000);
  assert.equal(
    regionText(twoMinutesLater, twoMinutesLater.layout.graph), graph,
    'stale graph activity age does not grow with the wall clock',
  );
  assert.equal(
    regionText(twoMinutesLater, twoMinutesLater.layout.sidebar),
    regionText(atCapture, atCapture.layout.sidebar),
    'stale sidebar rows do not change with the wall clock',
  );

  const animated = frame(360, capturedAt + 120_000);
  assert.equal(
    regionSignature(animated, animated.layout.graph), regionSignature(atCapture, atCapture.layout.graph),
    'stale graph spinner and wire shimmer are frozen',
  );
  assert.equal(
    regionSignature(animated, animated.layout.sidebar), regionSignature(atCapture, atCapture.layout.sidebar),
    'stale sidebar spinner and indeterminate bar are frozen',
  );

  // Control: a fresh capture of the same origin keeps aging and animating, so
  // the freeze applies to staleness only.
  const freshNow = capturedAt + 5000;
  const freshUi = { ...staleUi, staleAfterMs: 600_000 };
  const freshFrame = (timeValue, frameNow, motion = true) => renderApp(snap, { ...freshUi, motion }, {
    width: 140, height: 42, time: timeValue, now: frameNow, palette, theme,
  });
  const live = freshFrame(0, freshNow);
  assert.match(live.text, /● LIVE/, 'the control capture is live');
  const liveGraph = regionText(live, live.layout.graph);
  assert.match(liveGraph, /rg running 10s/);
  const liveLater = freshFrame(0, freshNow + 120_000);
  assert.match(
    regionText(liveLater, liveLater.layout.graph), /rg running 2m 10s/,
    'a live capture keeps aging with the wall clock',
  );
  const liveAnimated = freshFrame(360, freshNow);
  assert.notEqual(
    regionSignature(liveAnimated, liveAnimated.layout.graph), regionSignature(live, live.layout.graph),
    'a live capture keeps animating',
  );
});

// A completed node linked to a task that is still running is finished work:
// the graph box and details pane must show completion evidence, never the
// task's live "bash running" line. A running node sharing the task still does.
test('a completed node linked to a running task shows completion, not live activity', () => {
  const activity = { phase: 'tool', tool: 'bash', since: 1000, lastAt: 2000 };
  const snap = normalizeSnapshot({
    version: 3, mode: 'live', connected: true,
    runs: [{
      id: 'run_residual', name: 'residual activity', status: 'running',
      nodes: [
        { id: 'done', label: 'done node', state: 'completed', task_id: 'st_live' },
        { id: 'live', label: 'live node', state: 'running', task_id: 'st_live' },
      ],
      edges: [],
    }],
    tasks: [{ id: 'st_live', description: 'live task', status: 'running', activity }],
  });
  const frame = selectedNodeId => renderApp(snap, {
    ...ui, runIndex: 0, selectedNodeId, selectedTaskId: 'st_live', motion: false,
  }, { width: 140, height: 42, time: 0, now: 6000, palette, theme });

  const done = frame('done');
  const doneGraph = regionText(done, done.hitboxes.nodes.get('done'));
  assert.match(doneGraph, /evidence captured/, 'the completed node keeps completion evidence');
  assert.doesNotMatch(doneGraph, /bash running/, 'the completed node inherits no live activity');
  assert.doesNotMatch(regionText(done, done.layout.details), /bash running/,
    'the completed node details pane shows no live activity');

  const live = frame('live');
  assert.match(regionText(live, live.hitboxes.nodes.get('live')), /bash running/,
    'the running node linked to the same task still shows live activity');
  assert.match(regionText(live, live.layout.details), /bash running/,
    'the running node details pane still shows live activity');
});

test('live fresh --no-motion keeps now and live activity while spinner/kaomoji/wire stay frozen', () => {
  const activity = { phase: 'tool', tool: 'bash', since: now - 3000, lastAt: now - 1000 };
  const liveSnapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'no-motion-fresh',
    provenance: {
      origin: 'controller', statePath: '/tmp/herdr-dag/state.json',
      capturedAt: new Date(now - 5000).toISOString(),
    },
    runs: [{
      id: 'run_live', name: 'live run', status: 'running',
      createdAt: new Date(now - 60_000).toISOString(), updatedAt: new Date(now).toISOString(),
      nodes: [{
        id: 'live', label: 'live-job', state: 'running', task_id: 'st_live',
        agent: 'forge', percent: 50, activity,
      }],
      edges: [],
    }],
    tasks: [{ id: 'st_live', description: 'live task', status: 'running', activity }],
  });
  const liveUi = {
    ...ui, viewLayer: 'agent', graphFilter: 'all',
    selectedNodeId: 'live', selectedTaskId: 'st_live', motion: false,
  };
  const options = { width: 120, height: 40, now, palette, theme };
  const first = renderApp(liveSnapshot, liveUi, { ...options, time: 0 });
  const later = renderApp(liveSnapshot, liveUi, { ...options, time: 360 });
  const rect = first.hitboxes.stations.get(JSON.stringify(['agent', 'forge']));
  assert.ok(rect);
  const region = regionText(first, rect);
  assert.match(region, /now ● live-job/, 'live fresh no-motion keeps the now tag');
  assert.match(region, /bash running 3s/, 'live fresh no-motion keeps live activity');
  assert.equal(regionSignature(first, rect), regionSignature(later, rect),
    'spinner, kaomoji and border stay frozen under no-motion');
  assert.equal(
    regionSignature(first, first.layout.agents), regionSignature(later, later.layout.agents),
    'wire shimmer stays frozen under no-motion',
  );
  const animatedUi = { ...liveUi, motion: true };
  const animated0 = renderApp(liveSnapshot, animatedUi, { ...options, time: 0 });
  const animated360 = renderApp(liveSnapshot, animatedUi, { ...options, time: 360 });
  assert.notEqual(
    regionSignature(animated0, animated0.layout.agents), regionSignature(animated360, animated360.layout.agents),
    'motion on still animates the fresh frame',
  );
});

test('stale, saved and disconnected agent stations show seen without live activity', () => {
  const activity = { phase: 'tool', tool: 'bash', since: now - 3000, lastAt: now - 1000 };
  const make = ({ mode = 'live', connected = true, capturedAt = now - 5000 } = {}) => normalizeSnapshot({
    version: 3, mode, connected, sessionId: `mode-${mode}-${connected}`,
    provenance: {
      origin: 'controller', statePath: '/tmp/herdr-dag/state.json',
      capturedAt: new Date(capturedAt).toISOString(),
    },
    runs: [{
      id: 'run_mode', name: 'mode run', status: 'running',
      createdAt: new Date(now - 60_000).toISOString(), updatedAt: new Date(now).toISOString(),
      nodes: [{
        id: 'live', label: 'live-job', state: 'running', task_id: 'st_live',
        agent: 'forge', percent: 50, activity,
      }],
      edges: [],
    }],
    tasks: [{ id: 'st_live', description: 'live task', status: 'running', activity }],
  });
  const cases = [
    ['stale', make({ capturedAt: now - 8 * 3600_000 })],
    ['saved', make({ mode: 'saved', capturedAt: now - 1000 })],
    ['disconnected', make({ connected: false, capturedAt: now - 1000 })],
  ];
  for (const [label, snapshot] of cases) {
    const result = renderApp(snapshot, {
      ...ui, viewLayer: 'agent', graphFilter: 'all',
      selectedNodeId: 'live', selectedTaskId: 'st_live', motion: false,
    }, { width: 120, height: 40, time: 0, now, palette, theme });
    const rect = result.hitboxes.stations.get(JSON.stringify(['agent', 'forge']));
    assert.ok(rect, label);
    const region = regionText(result, rect);
    assert.match(region, /seen ● live-job/, label);
    assert.match(region, /no live activity/, label);
    assert.doesNotMatch(region, /bash running/, label);
  }
});

test('render surfaces recorded node error and completion age in task and station cells', () => {
  const stamp = ms => new Date(ms).toISOString();
  const snap = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'recorded-activity',
    provenance: {
      origin: 'controller', statePath: '/tmp/herdr-dag/state.json', capturedAt: stamp(now),
    },
    runs: [{
      id: 'run_recorded', name: 'recorded activity', status: 'running',
      nodes: [
        {
          id: 'failed', label: 'failed-node', state: 'failed', task_id: 'st_failed',
          agent: 'forge', error: 'boom: compiler crashed', percent: 100,
        },
        {
          id: 'done', label: 'done-node', state: 'completed', task_id: 'st_done',
          agent: 'probe', percent: 100, completedAt: stamp(now - 125_000),
        },
      ],
      edges: [],
    }],
    tasks: [
      { id: 'st_failed', description: 'failed task', status: 'failed', error: 'boom: compiler crashed' },
      { id: 'st_done', description: 'done task', status: 'completed', completedAt: stamp(now - 125_000) },
    ],
  });
  const taskView = renderApp(snap, {
    ...ui, viewLayer: 'dag', sidebar: false, graphFilter: 'all', focus: 'graph',
    selectedNodeId: 'failed', motion: false,
  }, { width: 140, height: 42, time: 0, now, palette, theme });
  const failedRect = taskView.hitboxes.nodes.get('failed');
  assert.ok(failedRect);
  assert.match(regionText(taskView, failedRect), /boom: compiler/, 'task card shows recorded error');
  const doneRect = taskView.hitboxes.nodes.get('done');
  assert.ok(doneRect);
  const doneText = regionText(taskView, doneRect);
  assert.match(doneText, /evidence captured/, 'task card shows completion evidence');
  assert.match(doneText, /2m ago/, 'task card shows recorded completion age');
  const agentView = renderApp(snap, {
    ...ui, viewLayer: 'agent', sidebar: false, graphFilter: 'all', selectedNodeId: 'failed', motion: false,
  }, { width: 140, height: 42, time: 0, now, palette, theme });
  const forgeRect = agentView.hitboxes.stations.get(JSON.stringify(['agent', 'forge']));
  assert.ok(forgeRect);
  assert.match(regionText(agentView, forgeRect), /boom: compiler/, 'station shows displayed recorded error');
  const probeRect = agentView.hitboxes.stations.get(JSON.stringify(['agent', 'probe']));
  assert.ok(probeRect);
  const probeText = regionText(agentView, probeRect);
  assert.match(probeText, /evidence captured/, 'station shows completion evidence');
  assert.match(probeText, /2m ago/, 'station shows recorded completion age');
});

test('folded filtered agent station shows ~ and matched/total without color', () => {
  const snap = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'folded-filter',
    provenance: {
      origin: 'controller', statePath: '/tmp/herdr-dag/state.json', capturedAt: new Date(now).toISOString(),
    },
    runs: [{
      id: 'run_fold', name: 'folded filter', status: 'running',
      nodes: [
        { id: 'a', label: 'alpha', state: 'running', task_id: 'st_a', agent: 'forge', percent: 50 },
        { id: 'b', label: 'beta', state: 'completed', task_id: 'st_b', agent: 'forge', percent: 100 },
        { id: 'c', label: 'gamma', state: 'running', task_id: 'st_c', agent: 'other', percent: 20 },
      ],
      edges: [],
    }],
    tasks: [
      { id: 'st_a', description: 'alpha', status: 'running' },
      { id: 'st_b', description: 'beta', status: 'completed' },
      { id: 'st_c', description: 'gamma', status: 'running' },
    ],
  });
  const stationKey = JSON.stringify(['agent', 'forge']);
  const result = renderApp(snap, {
    ...ui, viewLayer: 'agent', graphFilter: 'failed',
    selectedNodeId: undefined, motion: false,
    foldedStationsByRun: new Map([['run_fold', new Set([stationKey])]]),
  }, { width: 120, height: 40, time: 0, now, palette, theme });
  const rect = result.hitboxes.stations.get(stationKey);
  assert.ok(rect);
  assert.equal(rect.h, 3, 'station is folded');
  const region = regionText(result, rect);
  assert.doesNotMatch(result.text, /\x1b\[/, 'NO_COLOR frame has no ANSI escapes');
  assert.match(region, /~/);
  assert.match(region, /0\/2/);
  assert.equal(width(region.split('\n')[0]), rect.w, 'folded row keeps exact width');
  assert.match(region, /[╭╮]/);
});

// ---- Phase 3 regressions (ui-render-a) ----

function emptySourceSnapshot({ capturedAt, sources = [] }) {
  return normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'empty-audit',
    provenance: {
      origin: 'controller', statePath: '/tmp/herdr-dag/state.json',
      capturedAt: new Date(capturedAt).toISOString(),
    },
    sources,
    runs: [], tasks: [],
  });
}

const auditSource = (status = 'unreadable') => ({
  id: 'store', label: 'repo store', root: '/tmp/senorepo', status,
  tasks: { files: 3, accepted: 12, foreign: 0, invalid: 1 },
  runs: { files: 4, accepted: 3, foreign: 1, invalid: 0 },
  scannedAt: new Date(now - 5000).toISOString(),
  ...(status === 'unreadable' ? { error: 'EACCES: permission denied' } : {}),
});

// A stale live capture owns the empty body but must not claim CONNECTED.
test('a stale empty capture renders STALE, not CONNECTED', () => {
  const captured = now - 8 * 3600_000;
  const snap = emptySourceSnapshot({ capturedAt: captured, sources: [auditSource('ok')] });
  for (const [columns, rows] of [[120, 40], [54, 42]]) {
    const result = renderApp(snap, ui, { width: columns, height: rows, time: 0, now, palette, theme });
    assert.match(result.text, /▲ STALE/, `header STALE at ${columns}`);
    assert.match(result.text, /STALE · No workflow yet\./, `empty STALE headline at ${columns}`);
    assert.doesNotMatch(result.text, /CONNECTED · NO WORKFLOW YET/, `no CONNECTED claim at ${columns}`);
    assert.match(result.text, /captured 8h ago/, `captured age at ${columns}`);
    assert.match(result.text, /check the path and retry/, `stale next step at ${columns}`);
    assert.doesNotMatch(result.text, /wait for the producer/, `no live-wait copy at ${columns}`);
  }
  const zh = renderApp(snap, { ...ui, language: 'zh' }, {
    width: 120, height: 40, time: 0, now, palette, theme,
  });
  assert.match(zh.text, /已过期 · 暂无 workflow/);
  assert.doesNotMatch(zh.text, /已连接/);

  // Control: a fresh connected capture still says CONNECTED.
  const fresh = emptySourceSnapshot({ capturedAt: now - 3000, sources: [auditSource('ok')] });
  const freshFrame = renderApp(fresh, ui, {
    width: 120, height: 40, time: 0, now, palette, theme,
  });
  assert.match(freshFrame.text, /CONNECTED · NO WORKFLOW YET/);
  assert.doesNotMatch(freshFrame.text, /STALE · No workflow yet\./);
});

// The header and the details empty state must read the same capture
// age, so crossing a unit threshold changes both labels together.
test('header and details capture age agree across thresholds', () => {
  const cases = [
    [0, 'captured now'],
    [1499, 'captured now'],
    [1500, 'captured 1s ago'],
    [59_000, 'captured 59s ago'],
    [60_000, 'captured 1m ago'],
    [3_599_000, 'captured 59m ago'],
    [3_600_000, 'captured 1h ago'],
  ];
  for (const [ageMs, expected] of cases) {
    const snap = emptySourceSnapshot({ capturedAt: now - ageMs, sources: [auditSource('ok')] });
    const result = renderApp(snap, ui, { width: 120, height: 40, time: 0, now, palette, theme });
    const header = result.text.split('\n')[0];
    const details = regionText(result, result.layout.graph);
    assert.ok(header.includes(expected), `header at ${ageMs}ms shows ${expected}: ${header}`);
    assert.ok(details.includes(expected), `details at ${ageMs}ms show ${expected}: ${details}`);
  }
});

// Source health is bounded by the empty-state bottom, never the border.
test('source health cannot paint over the graph box at minimum heights', () => {
  const snap = emptySourceSnapshot({ capturedAt: now - 3000, sources: [auditSource()] });
  for (let height = 12; height <= 18; height++) {
    const result = renderApp(snap, { ...ui, staleAfterMs: 60 * 60_000 }, {
      width: 120, height, time: 0, now, palette, theme,
    });
    const rect = result.layout.graph;
    const rows = regionText(result, rect).split('\n');
    assert.match(rows.at(-1), /^╰─+╯$/, `graph bottom border at height ${height}`);
    if (height === 12) {
      // No heading-plus-one-row room: the block is skipped entirely.
      assert.doesNotMatch(rows.join('\n'), /\bSOURCE\b/, 'no orphan source heading');
      assert.doesNotMatch(rows.join('\n'), /EACCES/, 'no health row over the border');
    }
  }
});

// The health block translates its status tokens and count vocabulary,
// not only the section heading and the tasks/runs panel words.
test('source health status and counts are translated while English stays stable', () => {
  const zhStatus = { ok: '正常', missing: '缺失', empty: '空', unreadable: '不可读' };
  for (const status of Object.keys(zhStatus)) {
    const snap = emptySourceSnapshot({ capturedAt: now - 3000, sources: [auditSource(status)] });
    const zh = renderApp(snap, { ...ui, language: 'zh' }, {
      width: 120, height: 40, time: 0, now, palette, theme,
    });
    assert.match(zh.text, /来源/);
    assert.match(zh.text, new RegExp(`repo store ${zhStatus[status]}`), `zh ${status} token`);
    assert.match(zh.text, /任务 12 已接受 · 0 外来 · 1 无效/, 'zh task counts');
    assert.match(zh.text, /运行 3\/1\/0/, 'zh run counts keep their numeric form');
    assert.doesNotMatch(zh.text, /accepted|foreign|invalid/, 'no English count vocabulary in zh');

    const en = renderApp(snap, { ...ui, language: 'en' }, {
      width: 120, height: 40, time: 0, now, palette, theme,
    });
    assert.match(en.text, new RegExp(`repo store ${status}`), `en ${status} token`);
    assert.match(en.text, /tasks 12 accepted · 0 foreign · 1 invalid/, 'en task counts');
    assert.match(en.text, /runs 3\/1\/0/, 'en run counts');
  }
});

// The exported layout helper returns safe degenerate rectangles.
test('dashboardLayout clamps degenerate frames instead of overlapping or negating', () => {
  const tiny = dashboardLayout(8, 8);
  assert.equal(tiny.body.h, 3);
  assert.equal(tiny.body.y + tiny.body.h, tiny.footer.y, 'body stops above the footer');
  assert.equal(tiny.mode, 'single');

  const degenerate = dashboardLayout(-10, 4);
  for (const [name, rect] of Object.entries({
    header: degenerate.header, body: degenerate.body,
    footer: degenerate.footer, details: degenerate.details,
  })) {
    assert.ok(rect.w >= 0 && rect.h >= 0, `${name} is non-negative`);
  }
  assert.equal(degenerate.sidebar, null);
  assert.equal(degenerate.graph, null);
});

// Painting and focus predicates both come from structuralFor.
test('the investigation breakpoint is shared at 111/112 columns', () => {
  assert.equal(dashboardLayout(111, 40).layout, 'duty');
  assert.equal(dashboardLayout(111, 40).mode, 'single');
  assert.equal(dashboardLayout(112, 40).layout, 'investigation');
  assert.equal(dashboardLayout(112, 40).mode, 'columns');
  assert.equal(dashboardLayout(111, 40, { expanded: true }).mode, 'single');
  assert.equal(dashboardLayout(112, 40, { expanded: true }).mode, 'columns');
});

function ghostSnapshot(nodes, edges = []) {
  return normalizeSnapshot({
    version: 2, sessionId: 'ghost-audit', tasks: [],
    runs: [{ id: 'ghost', name: 'ghost', status: 'running', nodes, edges }],
  });
}

// A cached layout is only reused for the identical node set.
test('a cached graph layout cannot leak nodes absent from the current run', () => {
  const a = { id: 'ghost-a', label: 'ghost-a', state: 'pending' };
  const b = { id: 'ghost-b', label: 'ghost-b', state: 'pending' };
  const cached = computeLayout(ghostSnapshot([a, b], [{ from: 'ghost-a', to: 'ghost-b' }]).runs[0], 60);

  const single = renderApp(ghostSnapshot([a]), {
    ...ui, selectedNodeId: 'ghost-a', graphLayout: cached,
  }, { width: 120, height: 40, time: 0, now, palette, theme });
  assert.deepEqual([...single.hitboxes.nodes.keys()], ['ghost-a']);
  assert.doesNotMatch(single.text, /ghost-b/);
  assert.equal(single.graph.layout.boxes.size, 1);

  const empty = renderApp(ghostSnapshot([]), {
    ...ui, selectedNodeId: undefined, graphLayout: cached,
  }, { width: 120, height: 40, time: 0, now, palette, theme });
  assert.equal(empty.hitboxes.nodes.size, 0);
  assert.doesNotMatch(empty.text, /\bghost-a\b|\bghost-b\b/);
  assert.equal(empty.graph.layout.boxes.size, 0);
});

// Sub-one rates and near-million counts keep their magnitude.
test('token rates keep decimals and near-million counts round to m', () => {
  const snap = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'rate-audit', tasks: [],
    runs: [{
      id: 'rate', name: 'rate', status: 'running', edges: [],
      nodes: [{
        id: 'n', label: 'rate node', state: 'running',
        tokenRate: [0.4], tokenRateKind: 'instant', tokensIn: 1, tokensOut: 999_999,
      }],
    }],
  });
  const result = renderApp(snap, { ...ui, selectedNodeId: 'n', motion: false }, {
    width: 140, height: 42, time: 0, now, palette, theme,
  });
  assert.match(result.text, /0\.4\/s/);
  assert.doesNotMatch(result.text, / 0\/s/);
  assert.match(result.text, /1 in \/ 1\.0m out/);
  assert.doesNotMatch(result.text, /1000\.0k/);
});

// Painter and hit-test share one run-block geometry.
test('the run block has one geometry source for painting and task rows', () => {
  for (const [columns, rows] of [[120, 40], [140, 24], [112, 36]]) {
    const result = renderApp(snapshot, ui, {
      width: columns, height: rows, time: 0, now, palette, theme,
    });
    const rect = result.layout.sidebar;
    const runs = runListLayout(rect, snapshot);
    const tasks = taskListLayout(rect, snapshot, ui);
    assert.equal(tasks.tasksY, runs.tasksY, `tasksY at ${columns}x${rows}`);
    const rowText = y => result.canvas.cells[y].slice(rect.x, rect.x + rect.w)
      .map(cell => cell.ch).join('');
    assert.match(rowText(runs.headingY), /RUNS/, `runs heading at ${columns}x${rows}`);
    assert.match(rowText(runs.tasksY - 1), /TASKS/, `tasks heading at ${columns}x${rows}`);
  }
});

// Non-finite scroll offsets fall back to the top instead of NaN slicing.
test('NaN and string scroll offsets fall back to a finite top-of-list frame', () => {
  const result = renderApp(snapshot, {
    ...ui, taskScope: 'all', completedCollapsed: false,
    graphScroll: NaN, tasksScroll: 'x', detailsScroll: NaN,
    runsScroll: NaN, cellsScroll: -4,
  }, { width: 120, height: 40, time: 0, now, palette, theme });
  assert.equal(result.scroll.graph.offset, 0);
  assert.equal(result.scroll.tasks.offset, 0);
  assert.equal(result.scroll.details.offset, 0);
  assert.equal(result.hitboxes.tasks.size, 0);
  assert.equal(
    taskListLayout(result.layout.sidebar, snapshot, { ...ui, taskScope: 'all', completedCollapsed: false })
      .visible[0]?.id,
    navTasks(snapshot)[0].id,
  );
  for (const rect of result.hitboxes.nodes.values()) {
    for (const value of [rect.x, rect.y, rect.w, rect.h]) {
      assert.ok(Number.isFinite(value), 'node hitbox stays finite');
    }
  }
  const narrow = renderApp(snapshot, {
    ...ui, runsScroll: NaN, cellsScroll: 'x', detailsScroll: NaN,
  }, { width: 70, height: 24, time: 0, now, palette, theme });
  assert.equal(narrow.scroll.runs.offset, 0);
  assert.equal(narrow.scroll.cells.offset, 0);
  assert.equal(narrow.scroll.details.offset, 0);
});

// Render re-exports theme's WCAG helpers instead of a divergent copy.
test('contrast helpers are theme helpers with the same invalid-color fallback', () => {
  for (const [foreground, background] of [
    ['#ffffff', '#000000'], ['#585858', '#363636'], ['#22c55e', '#0b1220'],
  ]) {
    assert.equal(contrastRatio(foreground, background), themeContrastRatio(foreground, background));
  }
  assert.equal(contrastRatio('', '#ffffff'), null);
  assert.equal(contrastRatio('not-a-color', '#ffffff'), null);
  assert.equal(pillForeground('#ffffff'), '#000000');
  assert.equal(pillForeground('#000000'), '#ffffff');
  assert.equal(pillForeground(''), '#ffffff');
});

// The header freshness, the record action, and the diagnosis card all
// take their mode from model.modeFor instead of keeping separate derivations.
test('render freshness and record mode use the shared modeFor answer', () => {
  const snapshots = [
    { demo: { cycle: 1 } },
    { mode: 'live', connected: false },
    { mode: 'saved', connected: true },
    { connected: false },
  ];
  for (const candidate of snapshots) {
    assert.equal(snapshotFreshness(candidate).mode, modeFor(candidate));
  }
  assert.equal(snapshotFreshness({ demo: { cycle: 1 } }).mode, 'demo');
  assert.equal(snapshotFreshness({ mode: 'live', connected: false }).mode, 'live');

  const demo = normalizeSnapshot({
    version: 3,
    mode: 'demo',
    runs: [{
      id: 'r', status: 'failed',
      nodes: [{ id: 'n', label: 'n', state: 'failed', task_id: 'st_demo_fail' }], edges: [],
    }],
    tasks: [{ id: 'st_demo_fail', description: 'demo failure', status: 'failed', error: 'boom' }],
  });
  const record = recordForSelection(demo, {
    ...ui, focus: 'tasks', lastFocus: 'tasks', selectedTaskId: 'st_demo_fail',
  });
  assert.equal(record.mode, modeFor(demo));
  assert.equal(record.mode, 'demo');

  const diagnosis = diagnosisFor({ snapshot: demo, task: demo.tasks[0], subject: 'task' });
  assert.equal(diagnosis.mode, modeFor(demo));
  assert.equal(diagnosis.simulated, true);
});

const iso = ms => new Date(ms).toISOString();

function runSummaryFixture(raw) {
  return normalizeSnapshot({
    version: 3,
    mode: 'live',
    connected: true,
    sessionId: 'run-summary',
    updatedAt: iso(now),
    tasks: [],
    ...raw,
  });
}

function selectRun(resultUi = ui) {
  return {
    ...resultUi,
    focus: 'details',
    lastFocus: 'graph',
    selectedNodeId: undefined,
    selectedTaskId: undefined,
  };
}

function detailLines(result) {
  const { x, y, w, h } = result.layout.details;
  return result.text.split('\n').slice(y, y + h).map(line => line.slice(x, x + w));
}

test('the run overview summarizes a run with one aligned value column', () => {
  const result = renderApp(snapshot, selectRun(), {
    width: 140, height: 42, time: 1000, now, palette, theme,
  });
  assert.match(result.text, /RUN SUMMARY/);
  const lines = detailLines(result);
  const labels = ['tokens', 'retries', 'wall', 'critical', 'parallel', 'nodes'];
  const columns = [];
  for (const label of labels) {
    const line = lines.find(candidate => candidate.includes(label));
    assert.ok(line, `missing ${label} row`);
    let index = line.indexOf(label) + label.length;
    while (line[index] === ' ') index++;
    columns.push(index);
  }
  assert.equal(new Set(columns).size, 1, `value columns: ${columns.join(',')}`);
  assert.match(result.text, /→/);

  const duty = renderApp(snapshot, selectRun(), {
    width: 90, height: 30, time: 1000, now, palette, theme,
  });
  assert.match(duty.text, /RUN SUMMARY/, 'the duty run body carries the same summary');
});

test('run summary marks partial evidence and lower bounds', () => {
  const runAt = now;
  const snap = runSummaryFixture({
    runs: [{
      id: 'run_partial',
      name: 'partial run',
      status: 'completed',
      createdAt: iso(runAt - 10_000),
      updatedAt: iso(runAt),
      nodes: [
        {
          id: 'a', label: 'alpha', state: 'completed', task_id: 'st_a',
          startedAt: iso(runAt - 9_000), completedAt: iso(runAt - 7_000),
          tokensIn: 100, tokensOut: 50,
          costUsd: 0.5, costStatus: 'reported',
          cacheReadTokens: 100, totalTokens: 200,
          retries: 1, turns: 2, toolCalls: 3,
        },
        {
          id: 'b', label: 'beta', state: 'completed', task_id: 'st_b',
          startedAt: iso(runAt - 8_000), completedAt: iso(runAt - 6_000),
          costUsd: 0.2, costStatus: 'estimated', turns: 1,
        },
      ],
      edges: [{ from: 'a', to: 'b' }],
    }],
    tasks: [
      { id: 'st_a', status: 'completed', description: 'alpha' },
      { id: 'st_b', status: 'completed', description: 'beta' },
    ],
  });
  const result = renderApp(snap, selectRun({ ...ui }), {
    width: 140, height: 42, time: 1000, now: runAt, palette, theme,
  });
  assert.match(result.text, /100 in \/ 50 out 1\/2/);
  assert.match(result.text, /≥\$0\.50 1\/2/);
  assert.match(result.text, /50\.0% \(100\/200\) 1\/2/);
  assert.match(result.text, /alpha → beta/);
});

test('a run with only queued nodes invents no metric rows', () => {
  const snap = runSummaryFixture({
    runs: [{
      id: 'run_queued',
      name: 'queued run',
      status: 'pending',
      createdAt: iso(now - 5_000),
      updatedAt: iso(now),
      nodes: [
        { id: 'a', label: 'alpha', state: 'pending', task_id: 'st_a' },
        { id: 'b', label: 'beta', state: 'blocked', task_id: 'st_b' },
      ],
      edges: [{ from: 'a', to: 'b' }],
    }],
    tasks: [
      { id: 'st_a', status: 'pending', description: 'alpha' },
      { id: 'st_b', status: 'blocked', description: 'beta' },
    ],
  });
  const result = renderApp(snap, selectRun({ ...ui }), {
    width: 140, height: 42, time: 1000, now, palette, theme,
  });
  const details = detailLines(result).join('\n');
  assert.match(details, /RUN SUMMARY/);
  assert.match(details, /\bnodes\b/);
  assert.doesNotMatch(details, /\btokens\b/);
  assert.doesNotMatch(details, /\bcost\b/);
  assert.doesNotMatch(details, /\bhit\b/);
  assert.doesNotMatch(details, /\$\d/);
});

function warningsFixture(extraDropped = []) {
  return normalizeSnapshot({
    version: 3, mode: 'saved', connected: false, sessionId: 'warnings',
    generatedAt: iso(now - 10_000), updatedAt: iso(now - 10_000),
    runs: [{
      id: 'run_warn', name: 'warning run', status: 'running',
      createdAt: iso(now - 20_000), updatedAt: iso(now - 10_000),
      nodes: [
        { id: 'kept', label: 'kept node', state: 'running', task_id: 'st_kept', percent: 40 },
        { id: 'dropped', label: 'bad node', state: 'succeeded' },
        ...extraDropped,
      ],
      edges: [],
    }],
    tasks: [{ id: 'st_kept', description: 'kept task', status: 'running', percent: 40 }],
  });
}

test('dropped nodes render a bounded warning reason in node, task and run details', () => {
  const snap = warningsFixture();
  const nodeUi = {
    ...ui, runIndex: 0, focus: 'graph', selectedNodeId: 'kept', selectedTaskId: 'st_kept',
  };
  const frame = (frameUi, width, height, language = 'en') => renderApp(snap, {
    ...frameUi, language, runIndex: 0,
  }, { width, height, time: 0, now, palette, theme });

  const wide = frame(nodeUi, 120, 40);
  const wideDetails = regionText(wide, wide.layout.details);
  assert.match(wideDetails, /WARNINGS 1/, 'wide node details name the dropped count');
  assert.match(wideDetails, /unknown state "succeeded"/, 'the reason is bounded, not raw');
  assert.doesNotMatch(wideDetails, /bad node/, 'a dropped node is never painted as live work');

  const narrow = frame(nodeUi, 70, 24);
  const narrowDetails = regionText(narrow, narrow.layout.details);
  assert.match(narrowDetails, /WARNINGS 1/, '70-column duty names the dropped count');
  assert.match(narrowDetails, /unknown state "succeeded"/, '70-column duty names the reason');
  assert.match(narrowDetails, /node dropped/, '70-column duty names the dropped node');

  const taskUi = {
    ...ui, runIndex: 0, focus: 'tasks', lastFocus: 'tasks', selectedTaskId: 'st_kept',
  };
  const task = frame(taskUi, 120, 40);
  assert.match(regionText(task, task.layout.details), /WARNINGS 1/, 'task details carry the owning run warning');

  const run = frame(selectRun(), 120, 40);
  const runDetails = detailLines(run).join('\n');
  assert.match(runDetails, /WARNINGS 1/, 'run details name the dropped count');
  assert.match(runDetails, /unknown state "succeeded"/, 'run details name the reason');

  const zh = frame(nodeUi, 120, 40, 'zh');
  const zhDetails = regionText(zh, zh.layout.details);
  assert.match(zhDetails, /警告 1/, 'Chinese details localize the warning heading');
  assert.match(zhDetails, /未知状态“succeeded”/, 'Chinese details localize the reason');
});

test('a clean snapshot paints no warning block or badge', () => {
  const clean = renderApp(snapshot, ui, {
    width: 120, height: 40, time: 0, now, palette, theme,
  });
  assert.doesNotMatch(clean.text, /WARNINGS/);
  assert.doesNotMatch(clean.text, /⚠ \d+ dropped/);
  const zh = renderApp(snapshot, { ...ui, language: 'zh' }, {
    width: 120, height: 40, time: 0, now, palette, theme,
  });
  assert.doesNotMatch(zh.text, /警告/);
});

test('the graph badge counts dropped records and never paints the raw warnings', () => {
  const snap = warningsFixture();
  const result = renderApp(snap, {
    ...ui, runIndex: 0, focus: 'graph', selectedNodeId: 'kept', selectedTaskId: 'st_kept',
  }, { width: 140, height: 42, time: 0, now, palette, theme });
  const graph = regionText(result, result.layout.graph);
  assert.match(graph, /⚠ 1 dropped/, 'the graph badge carries the dropped count');
  assert.doesNotMatch(graph, /unknown state|invalid record|succeeded|self edge/,
    'raw warning reasons stay off the graph canvas');
});

test('a long warning list stays bounded while naming the remainder', () => {
  const extraDropped = [1, 2, 3, 4, 5].map(index => ({
    id: `bad${index}`, label: `bad ${index}`, state: `s${index}`,
  }));
  const snap = warningsFixture(extraDropped);
  const result = renderApp(snap, {
    ...ui, runIndex: 0, focus: 'graph', selectedNodeId: 'kept', selectedTaskId: 'st_kept',
  }, { width: 120, height: 40, time: 0, now, palette, theme });
  const details = regionText(result, result.layout.details);
  assert.match(details, /WARNINGS 6/, 'the heading counts every dropped record');
  assert.match(details, /unknown state "s1"/);
  assert.match(details, /unknown state "s2"/);
  assert.doesNotMatch(details, /unknown state "s3"/, 'only the bounded rows are painted');
  assert.match(details, /\+3 more/, 'the hidden remainder stays named');
});

test('dropped edges render their endpoints and a bounded reason', () => {
  const snap = normalizeSnapshot({
    version: 3, mode: 'saved', connected: false, sessionId: 'edge-warnings',
    generatedAt: iso(now - 10_000), updatedAt: iso(now - 10_000),
    runs: [{
      id: 'run_edge', name: 'edge warning run', status: 'running',
      createdAt: iso(now - 20_000), updatedAt: iso(now - 10_000),
      nodes: [{ id: 'kept', label: 'kept node', state: 'running', task_id: 'st_kept', percent: 40 }],
      edges: [{ from: 'kept', to: 'ghost' }],
    }],
    tasks: [{ id: 'st_kept', description: 'kept task', status: 'running', percent: 40 }],
  });
  assert.equal(snap.runs[0].warningCount, 1);
  const result = renderApp(snap, {
    ...ui, runIndex: 0, focus: 'graph', selectedNodeId: 'kept', selectedTaskId: 'st_kept',
  }, { width: 70, height: 24, time: 0, now, palette, theme });
  const details = regionText(result, result.layout.details);
  assert.match(details, /WARNINGS 1/);
  assert.match(details, /unknown node · edge kept → ghost dropped/);
});

test('Agent wide task rows paint dependency counts and subtask progress/failure cues', () => {
  const rowSnapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'agent-row-cues',
    updatedAt: iso(now), generatedAt: iso(now),
    runs: [{
      id: 'run_row_cues', name: 'row cues', status: 'running',
      createdAt: iso(now - 10_000), updatedAt: iso(now),
      nodes: [
        { id: 'up', label: 'upstream', state: 'completed', agent: 'forge', task_id: 't_up', percent: 100 },
        { id: 'mid', label: 'middle', state: 'running', agent: 'forge', task_id: 't_mid', percent: 50, model: 'm/x', tokensIn: 10, tokensOut: 2, turns: 2, toolCalls: 1, retries: 1 },
        { id: 'down', label: 'downstream', state: 'pending', agent: 'other', task_id: 't_down' },
      ],
      edges: [{ from: 'up', to: 'mid' }, { from: 'mid', to: 'down' }],
    }],
    tasks: [
      { id: 't_up', description: 'up task', status: 'completed', percent: 100 },
      { id: 't_mid', description: 'middle task', status: 'running', percent: 50, agent: 'forge', model: 'm/x', tokensIn: 10, tokensOut: 2, turns: 2, toolCalls: 1, retries: 1,
        children: [{ id: 'c1', description: 'child one', status: 'completed' }, { id: 'c2', description: 'child two', status: 'failed' }] },
      { id: 't_down', description: 'down task', status: 'pending' },
    ],
  });
  const result = renderApp(rowSnapshot, { ...ui, viewLayer: 'agent', focus: 'agents', runIndex: 0, selectedNodeId: 'mid', selectedTaskId: 't_mid', graphFilter: 'all' }, {
    width: 140, height: 42, time: 0, now, palette, theme,
  });
  const tasks = regionText(result, result.layout.taskList);
  assert.match(tasks, /middle task/);
  assert.match(tasks, /←1 →1 · 2\/2 subtasks ×/, 'Agent task rows carry dependency counts and subtask progress/failure cues');
});

test('Agent wide badge parity surfaces dropped warning count', () => {
  const snap = warningsFixture();
  const result = renderApp(snap, { ...ui, viewLayer: 'agent', focus: 'agents', runIndex: 0, selectedNodeId: 'kept', selectedTaskId: 'st_kept' }, {
    width: 120, height: 40, time: 0, now, palette, theme,
  });
  const agents = regionText(result, result.layout.agents);
  assert.match(agents, /AGENTS/);
  assert.match(agents, /⚠ 1 dropped/, 'Agent workspace badge carries parity warning count');
});

test('Agent wide defaults when viewLayer is missing and fits every wide width in en and zh', () => {
  const { palette, theme } = themeFor(0);
  const plainUi = { ...ui };
  delete plainUi.viewLayer;
  for (const width of [112, 120, 140, 160]) {
    for (const language of ['en', 'zh']) {
      const frame = renderApp(snapshot, {
        ...plainUi, language, focus: 'agents', selectedNodeId: 'api', selectedTaskId: 'st_index', motion: false,
      }, { width, height: 40, now, palette, theme });
      assert.equal(frame.layout.layout, 'investigation');
      assert.equal(frame.hitboxes.graphTabs, undefined);
      assert.ok(frame.hitboxes.stations.size > 0, `${width} ${language}: Agent stations painted by default`);
      assert.match(frame.text, language === 'zh' ? /代理/ : /AGENTS/);
      assert.match(frame.text, language === 'zh' ? /代理任务/ : /AGENT TASKS/);
      const { runs, agents, taskList, details, body } = frame.layout;
      assert.ok(runs && agents && taskList && details && body);
      for (const rect of [runs, agents, taskList, details]) {
        assert.ok(rect.x >= body.x && rect.y >= body.y, `${width} ${language}: panel starts inside body`);
        assert.ok(rect.x + rect.w <= body.x + body.w, `${width} ${language}: panel fits width`);
        assert.ok(rect.y + rect.h <= body.y + body.h, `${width} ${language}: panel fits height`);
      }
      assert.ok(runs.x + runs.w < agents.x);
      assert.ok(agents.x + agents.w < taskList.x);
      assert.equal(taskList.x, details.x);
      assert.ok(taskList.y + taskList.h <= details.y);
      const rows = frameLines(frame);
      for (const rect of [runs, agents, taskList, details]) {
        assert.match(rows[rect.y + rect.h - 1].slice(rect.x, rect.x + rect.w), /^╰─+╯$/, `${width} ${language}: panel bottom border intact`);
      }
      if (width === 120) {
        const help = renderApp(snapshot, { ...plainUi, language, focus: 'agents', help: true, motion: false }, { width, height: 40, now, palette, theme });
        assert.match(help.text, language === 'zh' ? /帮助/ : /HELP/);
        const paletteFrame = renderApp(snapshot, { ...plainUi, language, palette: true, paletteIndex: 0, motion: false }, { width, height: 40, now, palette, theme });
        assert.match(paletteFrame.text, /COMMANDS|命令/i);
      }
    }
  }
});

test('Agent tasks panel honors runOverview, missing stations and empty runs', () => {
  const { palette, theme } = themeFor(0);
  for (const width of [140, 160]) {
    const overview = renderApp(snapshot, {
      ...ui, viewLayer: 'agent', runOverview: true, selectedNodeId: 'api', selectedTaskId: 'st_index', focus: 'agents', motion: false,
    }, { width, height: 40, now, palette, theme });
    const tasks = regionText(overview, overview.layout.taskList);
    assert.match(tasks, /Select an agent station to inspect/);
    assert.doesNotMatch(tasks, /AGENT TASKS · @/, 'run overview never shows a station task list');
  }
  const empty = normalizeSnapshot({ version: 3, mode: 'live', connected: true, sessionId: 'empty-agent', runs: [], tasks: [] });
  const frame = renderApp(empty, { ...ui, viewLayer: 'agent', motion: false }, { width: 160, height: 40, now, palette, theme });
  assert.match(regionText(frame, frame.layout.taskList), /Select an agent station to inspect/);
});

test('Agent task rows keep derived percent, completion age, waiting copy, done/total and recorded sparkline', () => {
  const { palette, theme } = themeFor(0);
  const at = ms => new Date(ms).toISOString();
  const activity = { phase: 'tool', tool: 'bash', since: now - 3000, lastAt: now - 1000 };
  const richSnapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'rich-rows', updatedAt: at(now), generatedAt: at(now),
    runs: [{
      id: 'run_rich', name: 'rich run', status: 'running', createdAt: at(now - 60_000), updatedAt: at(now),
      nodes: [
        { id: 'done', label: 'done job', state: 'completed', agent: 'crew', task_id: 't_done', completedAt: at(now - 120_000) },
        { id: 'wait', label: 'wait job', state: 'pending', agent: 'crew', task_id: 't_wait', percent: 0 },
        { id: 'fail', label: 'fail job', state: 'failed', agent: 'crew', task_id: 't_fail', error: 'boom error' },
        { id: 'run', label: 'run job', state: 'running', agent: 'crew', task_id: 't_run', percent: 40, model: 'm/x', tokensIn: 10, tokensOut: 2, turns: 2, toolCalls: 3, retries: 1, tokenRate: [1, 2, 3, 4], activity },
      ],
      edges: [],
    }],
    tasks: [
      { id: 't_done', description: 'done task', status: 'completed', completedAt: at(now - 120_000) },
      { id: 't_wait', description: 'wait task', status: 'pending', percent: 0 },
      { id: 't_fail', description: 'fail task', status: 'failed', error: 'boom error' },
      { id: 't_run', description: 'run task', status: 'running', percent: 40, model: 'm/x', tokensIn: 10, tokensOut: 2, turns: 2, toolCalls: 3, retries: 1, tokenRate: [1, 2, 3, 4], activity,
        children: [{ id: 'c1', description: 'child one', status: 'completed' }, { id: 'c2', description: 'child two', status: 'pending' }] },
    ],
  });
  const result = renderApp(richSnapshot, {
    ...ui, viewLayer: 'agent', focus: 'agents', runIndex: 0, selectedNodeId: 'run', selectedTaskId: 't_run', graphFilter: 'all', motion: false,
  }, { width: 160, height: 100, time: 0, now, palette, theme });
  const tasks = regionText(result, result.layout.taskList);
  assert.match(tasks, /100% \(derived from completed status\)/, 'completed task without recorded percent shows derived status label');
  assert.match(tasks, /evidence captured · 2m ago/, 'completed task row shows completion age');
  assert.match(tasks, /boom error/, 'failed task row surfaces recorded error');
  assert.match(tasks, /▶ bash running 3s/, 'fresh running task row shows live activity');
  assert.match(tasks, /Running 1\/2/, 'status label and done/total fit the progress line');
  assert.match(tasks, /←0 →0 · 1\/2 subtasks/, 'dependency and subtask cues are painted');
  const expectedSpark = sparkline([1, 2, 3, 4], 8);
  assert.ok(tasks.includes(expectedSpark), 'recorded token-rate sparkline is painted');
  assert.doesNotMatch(tasks, /done task[^◀▸]*▶/);
  const scrolled = renderApp(richSnapshot, {
    ...ui, viewLayer: 'agent', focus: 'agents', runIndex: 0, selectedNodeId: 'run', selectedTaskId: 't_run', graphFilter: 'all', motion: false, agentTasksScroll: 1,
  }, { width: 160, height: 100, time: 0, now, palette, theme });
  assert.match(regionText(scrolled, scrolled.layout.taskList), /queued/, 'pending task row uses queued waiting copy');
});

test('saved and disconnected Agent task rows never paint live activity', () => {
  const { palette, theme } = themeFor(0);
  const at = ms => new Date(ms).toISOString();
  const activity = { phase: 'tool', tool: 'bash', since: now - 3000, lastAt: now - 1000 };
  for (const variant of [{ mode: 'saved', connected: false }, { mode: 'live', connected: false }]) {
    const snap = normalizeSnapshot({
      version: 3, mode: variant.mode, connected: variant.connected, sessionId: `saved-${variant.mode}`, generatedAt: at(now - 5000), updatedAt: at(now - 5000),
      provenance: { origin: 'controller', statePath: '/tmp/herdr-dag/state.json', capturedAt: at(now - 5000) },
      runs: [{ id: 'run_saved', name: 'saved run', status: 'running', createdAt: at(now - 60_000), updatedAt: at(now - 5000),
        nodes: [{ id: 'live', label: 'live-job', state: 'running', agent: 'forge', task_id: 'st_live', percent: 50, activity }], edges: [] }],
      tasks: [{ id: 'st_live', description: 'live task', status: 'running', activity }],
    });
    const frame = renderApp(snap, { ...ui, viewLayer: 'agent', focus: 'agents', runIndex: 0, selectedNodeId: 'live', selectedTaskId: 'st_live', motion: false }, { width: 120, height: 40, time: 0, now, palette, theme });
    const tasks = regionText(frame, frame.layout.taskList);
    assert.doesNotMatch(tasks, /bash running/, `${variant.mode}/${variant.connected}: saved Agent task row is not live`);
    assert.match(tasks, /no live activity/i, `${variant.mode}/${variant.connected}: saved Agent task row shows no live activity`);
    const station = frame.hitboxes.stations.get(JSON.stringify(['agent', 'forge']));
    assert.ok(station);
    assert.doesNotMatch(regionText(frame, station), /bash running/, `${variant.mode}/${variant.connected}: station is not live`);
  }
});

test('Agent workspace badge parity renders capped, fallback, unrouted, capped-station and virtual badges', () => {
  const { palette, theme } = themeFor(0);
  const first = renderApp(snapshot, { ...ui, viewLayer: 'agent', focus: 'agents', selectedNodeId: 'api', selectedTaskId: 'st_index', motion: false }, { width: 140, height: 42, now, palette, theme });
  const base = first.graph.layout;
  const stationCount = base.boxes.size + base.hiddenStations;
  const cappedLayout = { ...base, capped: true, hiddenNodes: 7, coveredNodes: base.coveredNodes - 7 };
  const cappedStationLayout = { ...base, boxes: new Map([...base.boxes].slice(0, Math.max(0, stationCount - 3))), hiddenStations: 3 };
  const cases = [
    [cappedLayout, '⚠ capped · 7 hidden'],
    [{ ...base, fallbackEdges: 2 }, '⚠ 2 fallback wires'],
    [{ ...base, unroutedEdges: 5 }, '⚠ 5 unrouted wires'],
    [cappedStationLayout, '⚠ 3 stations hidden'],
  ];
  for (const [layout, badge] of cases) {
    const frame = renderApp(snapshot, { ...ui, viewLayer: 'agent', focus: 'agents', selectedNodeId: 'api', selectedTaskId: 'st_index', motion: false }, { width: 140, height: 42, now, palette, theme, graphLayout: layout });
    assert.ok(frame.text.includes(badge), `Agent workspace paints badge ${badge}`);
  }
  const zh = renderApp(snapshot, { ...ui, viewLayer: 'agent', language: 'zh', focus: 'agents', selectedNodeId: 'api', selectedTaskId: 'st_index', motion: false }, { width: 140, height: 42, now, palette, theme, graphLayout: cappedLayout });
  assert.match(zh.text, /⚠ 已达上限 · 隐藏 7/);
  const tasks = [];
  for (let index = 0; index < 4096; index += 1) tasks.push({ id: `a${index}`, description: `Task A${index}`, status: 'pending', agent: 'A' });
  for (let index = 4096; index < 4100; index += 1) tasks.push({ id: `b${index}`, description: `PostCap B${index}`, status: 'pending', agent: 'B' });
  const projected = withOrphanRun(normalizeSnapshot({ version: 3, mode: 'live', connected: true, sessionId: 'virtual-paint', runs: [], tasks }));
  const virtualFrame = renderApp(projected, {
    ...ui, viewLayer: 'agent', focus: 'agents', runIndex: 0, selectedNodeId: undefined, selectedTaskId: 'b4097', motion: false,
  }, { width: 160, height: 60, now, palette, theme });
  assert.match(virtualFrame.text, /4096\/4100/, 'virtual station badge reports nodes/members');
  assert.match(virtualFrame.text, /o4/, 'virtual station badge reports omitted post-cap count');
  const virtualLayout = virtualFrame.graph.layout;
  const hiddenVirtual = { ...virtualLayout, hiddenNodes: 5, coveredNodes: virtualLayout.coveredNodes - 5 };
  const hiddenFrame = renderApp(projected, {
    ...ui, viewLayer: 'agent', focus: 'agents', runIndex: 0, selectedNodeId: undefined, selectedTaskId: 'b4097', motion: false,
  }, { width: 160, height: 60, now, palette, theme, graphLayout: hiddenVirtual });
  assert.match(hiddenFrame.text, /h5/, 'virtual station badge reports hidden layout nodes');
  const painted = regionText(virtualFrame, virtualFrame.layout.taskList);
  assert.match(painted, /PostCap B4096/, 'post-4096 virtual station task rows paint when selected');
  assert.match(painted, /PostCap B4098/);
});

test('Agent wide returns separate agents and agentTasks scroll buckets with zero graph and tasks', () => {
  const result = renderApp(snapshot, { ...ui, viewLayer: 'agent', focus: 'agents', selectedNodeId: 'api', selectedTaskId: 'st_index', motion: false }, { width: 120, height: 40, now, palette, theme });
  const empty = { viewportH: 0, contentH: 0, offset: 0, maxScroll: 0, bar: null };
  assert.deepEqual(result.scroll.graph, empty);
  assert.deepEqual(result.scroll.tasks, empty);
  assert.equal(typeof result.scroll.agents.viewportH, 'number');
  assert.equal(typeof result.scroll.agentTasks.viewportH, 'number');
  assert.notEqual(result.layout.sidebar, result.layout.runs, 'Agent layout is not mutated to alias sidebar to runs');
  assert.notEqual(result.layout.graph, result.layout.agents, 'Agent layout is not mutated to alias graph to agents');
  assert.equal(result.graph.bar, null, 'Agent graph return never aliases the agents scrollbar');
  assert.equal(result.hitboxes.scrollbars.has('graph'), false, 'Agent scrollbars never alias agents as graph');
  assert.equal([...result.hitboxes.scrollbars.keys()].every(key => ['runs', 'agents', 'agentTasks', 'details'].includes(key)), true);
});

test('tiny Agent returns standard empty tasks/graph buckets and no details shape leak', () => {
  const result = renderApp(snapshot, { ...ui, viewLayer: 'agent', motion: false }, {
    width: 54, height: 20, now, palette, theme,
  });
  assert.equal(result.layout.layout, 'tiny');
  const empty = { viewportH: 0, contentH: 0, offset: 0, maxScroll: 0, bar: null };
  assert.deepEqual(result.scroll.tasks, empty);
  assert.deepEqual(result.scroll.graph, empty);
  assert.deepEqual(result.scroll.runs, empty);
  assert.deepEqual(result.scroll.agents, empty);
  assert.deepEqual(result.scroll.agentTasks, empty);
  assert.ok(result.scroll.details.viewportH > 0);
});

test('wide and narrow Agent hitboxes register the same station, run, region, and scrollbar keys', () => {
  const forgeNodes = Array.from({ length: 20 }, (_, index) => ({
    id: `forge_${index}`, label: `forge ${index}`, state: 'running', percent: 50,
    agent: 'forge', task_id: `ft_${index}`,
  }));
  const otherNodes = Array.from({ length: 40 }, (_, index) => ({
    id: `other_${index}`, label: `other ${index}`, state: 'pending', percent: 0,
    agent: `agent-${index}`, task_id: `ot_${index}`,
  }));
  const manyTasks = [
    ...forgeNodes.map((node, index) => ({
      id: node.task_id, description: `Forge task ${index}`, status: 'running', percent: 50, agent: 'forge',
      ...(index === 0 ? {
        summary: 'Detailed selected task summary '.repeat(6),
        children: Array.from({ length: 8 }, (_, child) => ({ id: `child_${child}`, description: `child ${child}`, status: 'running' })),
        logs: Array.from({ length: 12 }, (_, line) => `log line ${line}`),
      } : {}),
    })),
    ...otherNodes.map((node, index) => ({ id: node.task_id, description: `Other task ${index}`, status: 'pending', agent: `agent-${index}` })),
  ];
  const overflow = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, updatedAt: new Date(now).toISOString(), sessionId: 'agent-hitboxes',
    runs: Array.from({ length: 40 }, (_, index) => ({
      id: `run_${index}`, name: `Run ${index}`, status: index === 0 ? 'running' : 'completed',
      nodes: index === 0 ? [...forgeNodes, ...otherNodes] : [{ id: `n_${index}`, label: `n_${index}`, state: 'completed', agent: 'solo', task_id: `solo_${index}` }],
      edges: [],
    })),
    tasks: manyTasks,
  });
  const frames = [[120, 40], [90, 30]].map(([width, height]) => renderApp(overflow, {
    ...ui, viewLayer: 'agent', focus: 'agents', selectedNodeId: 'forge_0', selectedTaskId: 'ft_0', motion: false,
  }, { width, height, now, palette, theme }));
  for (const frame of frames) {
    assert.ok(frame.hitboxes.stations.has(JSON.stringify(['agent', 'forge'])));
    assert.ok(frame.hitboxes.runs.has('run_0'));
    assert.deepEqual([...frame.hitboxes.regions.keys()].sort(), ['agentTasks', 'agents', 'details', 'runs']);
    for (const key of ['runs', 'agents', 'agentTasks']) assert.ok(frame.hitboxes.scrollbars.has(key));
    assert.equal(frame.hitboxes.scrollbars.has('details'), Boolean(frame.scroll.details.bar));
    if (frame.scroll.details.bar) {
      assert.deepEqual(frame.hitboxes.scrollbars.get('details'), frame.scroll.details.bar);
    }
  }
  assert.deepEqual(
    ['runs', 'agents', 'agentTasks'].filter(key => frames[0].hitboxes.scrollbars.has(key)),
    ['runs', 'agents', 'agentTasks'].filter(key => frames[1].hitboxes.scrollbars.has(key)),
  );
});

test('DAG graph result carries no Agent station rects or station hitboxes', () => {
  const result = renderApp(snapshot, { ...ui, viewLayer: 'dag', motion: false }, {
    width: 120, height: 40, now, palette, theme,
  });
  assert.equal(result.graph.stationRects, undefined);
  assert.equal(result.hitboxes.stations.size, 0);
  assert.ok(result.hitboxes.nodes.size > 0);
});

test('Agent workspace preserves filter fade for non-matching stations', () => {
  const { palette, theme } = themeFor(0);
  const filtered = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'agent-fade', runs: [{ id: 'run_fade', name: 'fade', status: 'running', nodes: [
      { id: 'ok', label: 'ok', state: 'running', agent: 'keep', task_id: 't_ok' },
      { id: 'bad', label: 'bad', state: 'failed', agent: 'drop', task_id: 't_bad' },
    ], edges: [] }], tasks: [{ id: 't_ok', description: 'ok task', status: 'running' }, { id: 't_bad', description: 'bad task', status: 'failed' }],
  });
  const all = renderApp(filtered, { ...ui, viewLayer: 'agent', focus: 'agents', runIndex: 0, graphFilter: 'all', motion: false }, { width: 120, height: 40, now, palette, theme });
  const fail = renderApp(filtered, { ...ui, viewLayer: 'agent', focus: 'agents', runIndex: 0, graphFilter: 'failed', motion: false }, { width: 120, height: 40, now, palette, theme });
  const keepKey = JSON.stringify(['agent', 'keep']);
  const rect = fail.hitboxes.stations.get(keepKey);
  assert.ok(rect, 'filtered-out station still has a hitbox');
  const changed = [];
  for (let y = rect.y; y < rect.y + rect.h; y += 1) {
    for (let x = rect.x; x < rect.x + rect.w; x += 1) {
      const before = all.canvas.cell(x, y);
      const after = fail.canvas.cell(x, y);
      if (before && after && (before.fg !== after.fg || before.bg !== after.bg || before.flags !== after.flags)) changed.push([x, y]);
    }
  }
  assert.ok(changed.length > 0, 'non-matching station cells are faded under a non-all filter');
});
