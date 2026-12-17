import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeSnapshot } from '../src/model.mjs';
import {
  agentDashboardLayout,
  agentHistoryLayout,
  agentRosterAtPoint,
  agentRosterLayout,
  agentRosterRowView,
  agentRosterState,
  agentRunRowView,
  agentStationName,
  agentTaskAtPoint,
  agentTaskListLayout,
  agentTaskPanelState,
  agentTaskRowHeight,
  agentTaskRowView,
  graphFilterContext,
  selectedAgentStationKey,
} from '../src/render-view.mjs';
import { INVESTIGATION_MIN_WIDTH } from '../src/view-state.mjs';

const rows = Array.from({ length: 8 }, (_, id) => ({ id }));
const stations = Array.from({ length: 8 }, (_, id) => ({ id }));
const runs = Array.from({ length: 10 }, (_, id) => ({ id }));

test('agent dashboard precedence, wide widths, splits, and duty matrix', () => {
  const expanded = agentDashboardLayout(111, 20, { expanded: true });
  assert.equal(expanded.layout, 'expanded');
  assert.equal(expanded.mode, 'single');
  assert.equal(expanded.layer, 'agent');
  assert.equal(expanded.tiny, false);
  assert.deepEqual(expanded.header, { x: 0, y: 0, w: 111, h: 3 });
  assert.deepEqual(expanded.footer, { x: 0, y: 18, w: 111, h: 2 });
  assert.deepEqual(expanded.body, { x: 0, y: 3, w: 111, h: 15 });
  assert.deepEqual(expanded.details, { x: 0, y: 3, w: 111, h: 15 });
  assert.equal(expanded.runs, null);
  assert.equal(expanded.agents, null);
  assert.equal(expanded.taskList, null);
  assert.equal(expanded.graph, null);
  assert.equal(expanded.sidebar, null);
  for (const wideExpanded of [agentDashboardLayout(112, 40, { expanded: true }), agentDashboardLayout(120, 40, { expanded: true })]) {
    assert.equal(wideExpanded.layout, 'expanded');
    assert.equal(wideExpanded.mode, 'columns');
    assert.deepEqual(wideExpanded.details, wideExpanded.body);
    assert.equal(wideExpanded.runs, null);
    assert.equal(wideExpanded.agents, null);
    assert.equal(wideExpanded.taskList, null);
    assert.equal(wideExpanded.graph, null);
    assert.equal(wideExpanded.sidebar, null);
  }
  const investigation = agentDashboardLayout(112, 12);
  assert.equal(investigation.layout, 'investigation');
  assert.equal(investigation.mode, 'columns');
  assert.equal(investigation.layer, 'agent');
  assert.equal(investigation.tiny, false);
  assert.deepEqual(investigation.header, { x: 0, y: 0, w: 112, h: 3 });
  assert.deepEqual(investigation.footer, { x: 0, y: 10, w: 112, h: 2 });
  assert.deepEqual(investigation.body, { x: 0, y: 3, w: 112, h: 7 });
  assert.deepEqual(investigation.taskList, { x: 74, y: 3, w: 38, h: 7 });
  assert.deepEqual(investigation.details, { x: 74, y: 10, w: 38, h: 0 });
  assert.equal(investigation.graph, null);
  assert.equal(investigation.sidebar, null);
  const investigationNoSidebar = agentDashboardLayout(120, 40, { sidebar: false });
  assert.equal(investigationNoSidebar.graph, null);
  assert.equal(investigationNoSidebar.sidebar, null);
  for (const [width, leftW, inspectorW, agentsW] of [[112, 20, 38, 52], [120, 22, 41, 55], [140, 25, 48, 65], [160, 28, 50, 80]]) {
    const layout = agentDashboardLayout(width, 40);
    assert.equal(layout.runs.w, leftW);
    assert.deepEqual(layout.runs, { x: 0, y: 3, w: leftW, h: 35 });
    assert.equal(layout.details.w, inspectorW);
    assert.deepEqual(layout.agents, { x: leftW + 1, y: 3, w: agentsW, h: 35 });
    assert.equal(layout.runs.h, layout.body.h);
    assert.equal(layout.agents.h, layout.body.h);
    assert.equal(layout.runs.y, layout.body.y);
    assert.equal(layout.agents.y, layout.body.y);
  }
  const hidden = agentDashboardLayout(120, 40, { sidebar: false });
  assert.equal(hidden.runs, null);
  assert.equal(hidden.agents.w, 78);
  assert.deepEqual(hidden.agents, { x: 0, y: 3, w: 78, h: 35 });
  assert.equal(hidden.agents.h, hidden.body.h);
  assert.equal(hidden.agents.y, hidden.body.y);
  assert.equal(hidden.agents.w + 1 + hidden.details.w, 120);
  for (const [width, height, values] of [[54, 21, [3, 4, 5, 4]], [70, 24, [3, 4, 7, 5]], [54, 25, [3, 5, 7, 5]], [54, 29, [3, 6, 9, 6]], [90, 30, [4, 5, 9, 7]], [111, 40, [5, 8, 13, 9]], [54, 42, [5, 9, 13, 10]], [54, 50, [5, 11, 17, 12]], [54, 55, [5, 12, 21, 12]]]) {
    const layout = agentDashboardLayout(width, height);
    assert.deepEqual([layout.runs.h, layout.agents.h, layout.taskList.h, layout.details.h], values);
    assert.equal(layout.runs.h + layout.agents.h + layout.taskList.h + layout.details.h, layout.body.h);
    for (const rect of [layout.runs, layout.agents, layout.taskList, layout.details]) {
      assert.equal(rect.x, 0);
      assert.equal(rect.w, layout.body.w);
    }
    assert.equal(layout.graph, null);
    assert.equal(layout.sidebar, null);
  }
  for (const [width, height] of [[20, 12], [54, 20]]) {
    const layout = agentDashboardLayout(width, height);
    assert.equal(layout.layout, 'tiny');
    assert.equal(layout.mode, 'single');
    assert.equal(layout.layer, 'agent');
    assert.equal(layout.tiny, true);
    assert.deepEqual(layout.header, { x: 0, y: 0, w: width, h: 3 });
    assert.deepEqual(layout.footer, { x: 0, y: height - 2, w: width, h: 2 });
    assert.deepEqual(layout.body, { x: 0, y: 3, w: width, h: height - 5 });
    assert.deepEqual(layout.details, { x: 0, y: 3, w: width, h: height - 5 });
    assert.equal(layout.runs, null);
    assert.equal(layout.agents, null);
    assert.equal(layout.taskList, null);
    assert.equal(layout.graph, null);
    assert.equal(layout.sidebar, null);
  }
  const duty = agentDashboardLayout(54, 21);
  assert.equal(duty.layout, 'duty');
  assert.equal(duty.mode, 'single');
  assert.equal(duty.layer, 'agent');
  assert.equal(duty.tiny, false);
  assert.equal(duty.graph, null);
  assert.equal(duty.sidebar, null);
  assert.deepEqual(duty.header, { x: 0, y: 0, w: 54, h: 3 });
  assert.deepEqual(duty.footer, { x: 0, y: 19, w: 54, h: 2 });
  assert.deepEqual(duty.body, { x: 0, y: 3, w: 54, h: 16 });
  assert.equal(agentDashboardLayout(112, 40).taskList.h, 15);
  assert.equal(agentDashboardLayout(112, 40).details.h, 20);
  assert.equal(agentDashboardLayout(112, 30).taskList.h, 11);
  assert.equal(agentDashboardLayout(112, 30).details.h, 14);
  assert.equal(agentDashboardLayout(112, 45).taskList.h, 18);
  assert.equal(agentDashboardLayout(112, 45).details.h, 22);
  assert.equal(agentDashboardLayout(112, 50).taskList.h, 18);
  assert.equal(agentDashboardLayout(112, 50).details.h, 27);
});

test('agent dashboard sweep preserves rectangles and duty minima', () => {
  for (let width = 40; width <= 220; width++) for (let height = 8; height <= 70; height++) {
    const layout = agentDashboardLayout(width, height);
    for (const rect of [layout.header, layout.footer, layout.body, layout.runs, layout.agents, layout.taskList, layout.details]) {
      if (rect) assert.ok(rect.w >= 0 && rect.h >= 0);
    }
    if (layout.layout === 'duty') {
      assert.equal(layout.runs.h + layout.agents.h + layout.taskList.h + layout.details.h, layout.body.h);
      assert.ok(layout.runs.h >= 3 && layout.agents.h >= 3 && layout.taskList.h >= 4 && layout.details.h >= 3);
      assert.equal(layout.runs.y, layout.body.y);
      assert.equal(layout.agents.y, layout.runs.y + layout.runs.h);
      assert.equal(layout.taskList.y, layout.agents.y + layout.agents.h);
      assert.equal(layout.details.y, layout.taskList.y + layout.taskList.h);
      assert.equal(layout.details.y + layout.details.h, layout.body.y + layout.body.h);
      for (const rect of [layout.runs, layout.agents, layout.taskList, layout.details]) {
        assert.equal(rect.x, 0);
        assert.equal(rect.w, layout.body.w);
        assert.ok(rect.y >= layout.body.y && rect.y + rect.h <= layout.body.y + layout.body.h);
      }
    }
    if (layout.layout === 'investigation') {
      assert.equal(layout.agents.x + layout.agents.w + 1 + layout.details.w, width);
      if (layout.runs) assert.equal(layout.runs.w + 1 + layout.agents.w + 1 + layout.details.w, width);
      for (const rect of [layout.taskList, layout.details]) assert.ok(rect.y + rect.h <= layout.body.y + layout.body.h);
    }
  }
});

test('agent panel regions and bars stay inside panel interiors', () => {
  const panels = [
    ...[agentDashboardLayout(54, 21), agentDashboardLayout(70, 24), agentDashboardLayout(112, 40), agentDashboardLayout(20, 12)]
      .flatMap(layout => [layout.runs, layout.agents, layout.taskList, layout.details]),
    { x: 0, y: 0, w: 44, h: 19 }, { x: 3, y: 7, w: 34, h: 11 }, { x: 0, y: 0, w: 20, h: 6 },
  ].filter(Boolean);
  for (const rect of panels) {
    const task = agentTaskListLayout(rect, rows);
    const roster = agentRosterLayout(rect, stations);
    for (const geometry of [task, roster]) {
      if (geometry.region) {
        assert.ok(geometry.region.y >= rect.y + 1);
        assert.ok(geometry.region.y + geometry.region.h <= rect.y + rect.h - 1);
        assert.ok(geometry.region.x >= rect.x + 1);
        assert.ok(geometry.region.x + geometry.region.w <= rect.x + rect.w - 1);
      }
      if (geometry.bar) {
        assert.ok(geometry.bar.x >= rect.x + 1);
        assert.ok(geometry.bar.x + geometry.bar.w <= rect.x + rect.w - 1);
        assert.ok(geometry.bar.y >= rect.y + 1);
        assert.ok(geometry.bar.y + geometry.bar.h <= rect.y + rect.h - 1);
      }
    }
  }
});

test('task and roster row geometry uses literal fixture expectations', () => {
  assert.equal(agentTaskRowHeight(40), 5);
  assert.equal(agentTaskRowHeight(39), 4);
  assert.equal(agentTaskRowHeight(28), 4);
  assert.equal(agentTaskRowHeight(27), 3);
  assert.equal(agentTaskRowHeight(0), 3);
  assert.equal(agentTaskRowHeight(0, { compact: true }), 2);
  const task = agentTaskListLayout({ x: 0, y: 10, w: 44, h: 19 }, rows, { scroll: 2 });
  assert.deepEqual(task, {
    rowHeight: 5, viewportRows: 3, offset: 2, maxScroll: 5, visible: [{ id: 2 }, { id: 3 }, { id: 4 }],
    contentX: 2, contentW: 40, contentTop: 12,
    bar: { x: 42, w: 1, y: 12, h: 15, thumbTop: 12, thumbH: 5, maxOffset: 5, offset: 2 },
    region: { x: 2, y: 12, w: 40, h: 15 },
  });
  const compact = agentTaskListLayout({ x: 3, y: 7, w: 34, h: 11 }, rows, { scroll: 2.4, compact: true });
  assert.deepEqual(compact, {
    rowHeight: 2, viewportRows: 4, offset: 2, maxScroll: 4, visible: [{ id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }],
    contentX: 5, contentW: 30, contentTop: 8,
    bar: { x: 35, w: 1, y: 8, h: 8, thumbTop: 10, thumbH: 4, maxOffset: 4, offset: 2 },
    region: { x: 5, y: 8, w: 30, h: 8 },
  });
  assert.equal(agentTaskListLayout({ x: 0, y: 0, w: 44, h: 17 }, rows).viewportRows, 2);
  for (const [rect, compactFlag] of [[{ x: 0, y: 0, w: 20, h: 3 }, false], [{ x: 0, y: 0, w: 20, h: 2 }, true]]) {
    const zero = agentTaskListLayout(rect, rows, { compact: compactFlag, scroll: 2.4 });
    assert.equal(zero.viewportRows, 0);
    assert.equal(zero.offset, 0);
    assert.deepEqual(zero.visible, []);
    assert.equal(zero.bar, null);
    assert.equal(zero.region, null);
    assert.equal(agentTaskAtPoint(rect, rows, { compact: compactFlag, scroll: 2.4 }, rect.x + 2, rect.y + 1), undefined);
  }
  for (const [rect, scroll] of [[{ x: 0, y: 0, w: 20, h: 2 }, 3], [{ x: 0, y: 0, w: 20, h: 1 }, 3], [{ x: 0, y: 0, w: 20, h: 0 }, 3]]) {
    const zero = agentRosterLayout(rect, stations, { scroll });
    assert.equal(zero.viewport, 0);
    assert.equal(zero.offset, 3);
    assert.equal(zero.maxScroll, 8);
    assert.deepEqual(zero.visible, []);
    assert.equal(zero.bar, null);
    assert.equal(zero.region, null);
    assert.equal(agentRosterAtPoint(rect, stations, { scroll }, rect.x + 1, rect.y + 1), undefined);
  }
  const roster = agentRosterLayout({ x: 0, y: 0, w: 20, h: 6 }, stations, { scroll: 2 });
  assert.deepEqual(roster, {
    viewport: 4, offset: 2, maxScroll: 4, contentH: 8, visible: [{ id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }], contentTop: 1,
    bar: { x: 18, w: 1, y: 1, h: 4, thumbTop: 2, thumbH: 2, maxOffset: 4, offset: 2 },
    region: { x: 1, y: 1, w: 18, h: 4 },
  });
  assert.deepEqual(agentTaskAtPoint({ x: 0, y: 10, w: 44, h: 19 }, rows, { scroll: 2 }, 41, 12), { id: 2 });
  assert.equal(agentTaskAtPoint({ x: 0, y: 10, w: 44, h: 19 }, rows, { scroll: 2 }, 42, 12), undefined);
  assert.deepEqual(agentRosterAtPoint({ x: 0, y: 0, w: 20, h: 6 }, stations, { scroll: 2 }, 17, 1), { id: 2 });
  assert.equal(agentRosterAtPoint({ x: 0, y: 0, w: 20, h: 6 }, stations, { scroll: 2 }, 18, 1), undefined);
  assert.equal(agentRosterAtPoint({ x: 0, y: 0, w: 20, h: 2 }, stations, { scroll: 3 }, 17, 1), undefined);
});

test('history geometry and zero viewport are safe', () => {
  const history = agentHistoryLayout({ x: 0, y: 0, w: 20, h: 12 }, { runs }, { runsScroll: 2 });
  assert.deepEqual(history, { offset: 2, maxScroll: 6, viewportH: 4, contentH: 10, visible: runs.slice(2, 6), bar: { x: 18, w: 1, y: 2, h: 8, thumbTop: 4, thumbH: 2, maxOffset: 6, offset: 2 }, region: { x: 1, y: 2, w: 18, h: 8 } });
  assert.deepEqual(agentHistoryLayout({ x: 0, y: 0, w: 20, h: 4 }, { runs }), { offset: 0, maxScroll: 10, viewportH: 0, contentH: 10, visible: [], bar: null, region: null });
});

test('hit helpers reject borders, title, gaps, scrollbar, and invalid points', () => {
  const rect = { x: 0, y: 10, w: 44, h: 19 };
  assert.deepEqual(agentTaskAtPoint(rect, rows, { scroll: 2 }, 2, 12), { id: 2 });
  for (const point of [[2, 10], [2, 11], [2, 28], [42, 12], [43, 12], [1, 12], [2, 27], [2, Number.NaN]]) assert.equal(agentTaskAtPoint(rect, rows, { scroll: 2 }, ...point), undefined);
  const compact = { x: 3, y: 7, w: 34, h: 11 };
  for (const point of [[5, 7], [5, 17], [5, 16], [35, 8], [4, 8], [5, Number.POSITIVE_INFINITY]]) assert.equal(agentTaskAtPoint(compact, rows, { compact: true }, ...point), undefined);
  assert.deepEqual(agentRosterAtPoint({ x: 0, y: 0, w: 20, h: 6 }, stations, { scroll: 2 }, 1, 1), { id: 2 });
  for (const point of [[0, 1], [18, 1], [19, 1], [1, 0], [1, 5], [1, 6], [1, Number.NaN]]) assert.equal(agentRosterAtPoint({ x: 0, y: 0, w: 20, h: 6 }, stations, { scroll: 2 }, ...point), undefined);
});

test('dimension sanitization and degenerate scrollbar invariants are literal', () => {
  assert.deepEqual(agentDashboardLayout('120.9', '20.9').header, { x: 0, y: 0, w: 120, h: 3 });
  assert.deepEqual(agentDashboardLayout('120.9', '20.9').body, { x: 0, y: 3, w: 120, h: 15 });
  for (const [width, height] of [[-5, -2], [Number.NaN, undefined], [undefined, Number.NaN], [20.9, 12.9]]) {
    const layout = agentDashboardLayout(width, height);
    for (const rect of [layout.header, layout.footer, layout.body, layout.details]) assert.ok(rect.w >= 0 && rect.h >= 0);
  }
  assert.deepEqual(agentDashboardLayout(-5, 12).header, { x: 0, y: 0, w: 0, h: 3 });
  assert.deepEqual(agentDashboardLayout(-5, 12).body, { x: 0, y: 3, w: 0, h: 7 });
  assert.deepEqual(agentDashboardLayout(120, -5), {
    header: { x: 0, y: 0, w: 120, h: 3 }, footer: { x: 0, y: -2, w: 120, h: 2 },
    body: { x: 0, y: 3, w: 120, h: 0 }, sidebar: null, graph: null,
    runs: { x: 0, y: 3, w: 22, h: 0 }, agents: { x: 23, y: 3, w: 55, h: 0 },
    taskList: { x: 79, y: 3, w: 41, h: 0 }, details: { x: 79, y: 3, w: 41, h: 0 },
    layout: 'investigation', mode: 'columns', layer: 'agent', tiny: false,
  });
  assert.deepEqual(agentDashboardLayout(54, -2), {
    header: { x: 0, y: 0, w: 54, h: 3 }, footer: { x: 0, y: -2, w: 54, h: 2 },
    body: { x: 0, y: 3, w: 54, h: 0 }, sidebar: null, graph: null,
    runs: null, agents: null, taskList: null, details: { x: 0, y: 3, w: 54, h: 0 },
    layout: 'tiny', mode: 'single', layer: 'agent', tiny: true,
  });
  const degenerate = agentTaskListLayout({ x: 0, y: 0, w: 2, h: 19 }, rows);
  assert.ok(degenerate.bar);
  assert.equal(degenerate.contentX + degenerate.contentW, degenerate.bar.x);
});

test('Agent wide/narrow pure helpers share identity, selection, rows, titles, and run formatting', () => {
  const snapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'agent-helpers',
    runs: [{
      id: 'run_helpers', name: 'Helper run', status: 'running',
      nodes: [
        { id: 'n1', label: 'alpha', state: 'running', agent: 'forge', task_id: 't1', percent: 50 },
        { id: 'n2', label: 'beta', state: 'failed', agent: 'reviewer', task_id: 't2', percent: 100 },
      ],
      edges: [{ from: 'n1', to: 'n2' }],
    }],
    tasks: [
      { id: 't1', description: 'Alpha task', status: 'running', percent: 50, agent: 'forge' },
      { id: 't2', description: 'Beta task', status: 'failed', percent: 100, agent: 'reviewer' },
    ],
  });
  const run = snapshot.runs[0];
  assert.equal(INVESTIGATION_MIN_WIDTH, 112);

  const roster = agentRosterState(run, { selectedNodeId: 'n1' });
  assert.equal(roster.stations.length, 2);
  assert.ok(roster.selectedKey);
  assert.equal(selectedAgentStationKey(roster.stations, { selectedTaskId: 't2' }), JSON.stringify(['agent', 'reviewer']));
  const forge = roster.stations.find(station => station.agent === 'forge');
  const rowView = agentRosterRowView(forge, {
    snapshot, run, language: 'en', filter: 'failed', criticalIds: new Set(['n2']),
  });
  assert.equal(agentStationName(forge, 'en'), '@forge');
  assert.equal(rowView.name, '@forge');
  assert.equal(rowView.state, 'running');
  assert.equal(rowView.statusText, 'Running');
  assert.equal(rowView.taskLabel, 'alpha');
  assert.equal(rowView.matched, false);
  const reviewer = roster.stations.find(station => station.agent === 'reviewer');
  assert.equal(agentRosterRowView(reviewer, {
    snapshot, run, language: 'en', filter: 'failed', criticalIds: new Set(['n2']),
  }).matched, true);
  assert.match(agentStationName({ key: JSON.stringify(['unassigned']), agent: 'Unassigned' }, 'en'), /^\? /);

  const runView = agentRunRowView(run, { language: 'en' });
  assert.deepEqual([runView.name, runView.state, runView.virtual, runView.percent, runView.percentKnown, runView.done, runView.total],
    ['Helper run', 'running', false, '75%', true, 0, 2]);

  const panel = agentTaskPanelState(run, {
    selectedNodeId: 'n1', selectedTaskId: 't1', graphFilter: 'all',
  }, { language: 'en' });
  assert.equal(panel.rows.length, 1);
  assert.equal(panel.selectedKey, JSON.stringify(['agent', 'forge']));
  assert.equal(panel.title, 'AGENT TASKS · @forge');
  assert.deepEqual([panel.rows[0].taskId, panel.rows[0].selected], ['t1', true]);
  const taskView = agentTaskRowView(panel.rows[0], { snapshot, run, language: 'en' });
  assert.deepEqual([taskView.label, taskView.state, taskView.percent, taskView.selected],
    ['Alpha task', 'running', '50%', true]);

  const agentContext = graphFilterContext(run, { graphFilter: 'failed', selectedNodeId: 'n2' }, {
    perspective: 'agent', now: 1_000, viewNow: 1_000,
  });
  assert.equal(agentContext.filter, 'failed');
  assert.equal(agentContext.filterCounts.failed, 1);
  assert.ok(agentContext.scene?.stations?.length);
  assert.ok(agentContext.overlay?.selectedStationKey);
  assert.equal(agentContext.filteredIds, undefined);
  const taskContext = graphFilterContext(run, { graphFilter: 'failed' }, {
    perspective: 'task', now: 1_000, viewNow: 1_000,
  });
  assert.ok(taskContext.filteredIds.has('n2'));
  assert.equal(taskContext.filteredIds.has('n1'), false);
});

test('helpers do not mutate input collections or rectangles', () => {
  const rect = Object.freeze({ x: 0, y: 0, w: 20, h: 6 });
  const input = Object.freeze(stations.map(station => Object.freeze({ ...station })));
  agentRosterLayout(rect, input, { scroll: 2 });
  agentRosterAtPoint(rect, input, { scroll: 2 }, 1, 1);
  const dashboardOptions = Object.freeze({ sidebar: false, expanded: false });
  const taskRect = Object.freeze({ x: 0, y: 10, w: 44, h: 19 });
  const taskRows = Object.freeze(rows.map(row => Object.freeze({ ...row })));
  const taskOptions = Object.freeze({ scroll: 2, compact: false });
  const historyRect = Object.freeze({ x: 0, y: 0, w: 20, h: 12 });
  const historySnapshot = Object.freeze({ runs: Object.freeze(runs.map(run => Object.freeze({ ...run }))) });
  const historyUi = Object.freeze({ runsScroll: 2 });
  agentDashboardLayout(120, 40, dashboardOptions);
  agentTaskListLayout(taskRect, taskRows, taskOptions);
  agentTaskAtPoint(taskRect, taskRows, taskOptions, 2, 12);
  agentTaskRowHeight(40, Object.freeze({ compact: false }));
  agentHistoryLayout(historyRect, historySnapshot, historyUi);
  assert.deepEqual(dashboardOptions, { sidebar: false, expanded: false });
  assert.deepEqual(taskRect, { x: 0, y: 10, w: 44, h: 19 });
  assert.deepEqual(taskRows, rows);
  assert.deepEqual(taskOptions, { scroll: 2, compact: false });
  assert.deepEqual(historyRect, { x: 0, y: 0, w: 20, h: 12 });
  assert.deepEqual(historySnapshot, { runs });
  assert.deepEqual(historyUi, { runsScroll: 2 });
  assert.deepEqual(input, stations);
  assert.deepEqual(rect, { x: 0, y: 0, w: 20, h: 6 });
});
