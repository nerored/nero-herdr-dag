// Pure view helpers shared by the renderer and its painters. This module owns
// layout/view geometry, freshness and display labels, selection and record
// resolution, and the navigation re-exports. It must never import render.mjs or
// any render-* painter, and it holds no mutable module state, input, or
// terminal: subject-resolution memoization and counters live in derived-cache.
// 中文说明：纯视图辅助模块不得导入渲染器或持有可变模块状态；快照级 memo 与计数在 derived-cache；
// 布局、坐标与命中测试几何以这里的纯函数为单一来源。
import { criticalNodeIds, filterCounts, focusSubgraph, nodeMatchesFilter } from './cockpit.mjs';
import { DEFAULT_STALE_AFTER_MS } from './config.mjs';
import { memoNavTasks, memoProgressCounts, memoSubjectResolution } from './derived-cache.mjs';
export { SUBJECT_RESOLUTION_LIMIT, subjectResolutionStats } from './derived-cache.mjs';
import { diagnosisFor } from './diagnosis.mjs';
import { drawScrollbar, graphCanvasFor, rich } from './frame-primitives.mjs';
import { computeLayout, drawGraph, graphLayoutMatches } from './graph.mjs';
import {
  buildGraphOverlay, fullStationRoster, graphScene, stationMemberMatchesFilter, stationTaskRows,
} from './graph-scene.mjs';
import { statusLabel, t } from './i18n.mjs';
import {
  entityState, incoming, isVirtualRun, linkedTaskIdsForRun, modeFor, navTasks as pureNavTasks, nodeForTask,
  nodeMap, orphanNavTasks, outgoing, percentFor, isUnsuccessfulState, PROVENANCE_KINDS, runStats,
  TERMINAL, UNASSIGNED_KEY,
} from './model.mjs';
import { recordTargetFor } from './records.mjs';
import { runWarningCount } from './render-summary.mjs';
import { runSummary } from './run-summary.mjs';
import { scrollbarGeometry } from './scroll.mjs';
import { pulse } from './theme.mjs';
import { clamp, clean, compactAge } from './text.mjs';
export { compactAge } from './text.mjs';
import { INVESTIGATION_MIN_WIDTH, structuralFor } from './view-state.mjs';
export { entityState };

export const HEADER_H = 3;
export const FOOTER_H = 2;

const agentRect = (x, y, w, h) => ({ x, y, w: Math.max(0, w), h: Math.max(0, h) });

export function agentDashboardLayout(width, height, { sidebar = true, expanded = false } = {}) {
  const W = Math.max(0, Math.floor(Number(width) || 0));
  const H = Math.max(0, Math.floor(Number(height) || 0));
  const header = agentRect(0, 0, W, 3);
  const footer = agentRect(0, H - 2, W, 2);
  const body = agentRect(0, 3, W, H - 5);
  const base = { header, footer, body, sidebar: null, graph: null, runs: null, agents: null, taskList: null, details: body, layer: 'agent', tiny: false };
  if (expanded) return { ...base, details: body, layout: 'expanded', mode: W >= INVESTIGATION_MIN_WIDTH ? 'columns' : 'single' };
  if (W >= INVESTIGATION_MIN_WIDTH) {
    const leftW = Math.min(28, Math.max(20, Math.round(W * 0.18)));
    const inspectorW = Math.min(50, Math.max(38, Math.round(W * 0.34)));
    const ix = W - inspectorW;
    const taskListH = Math.min(18, Math.max(9, Math.round(body.h * 0.44)));
    const split = Math.min(taskListH, body.h);
    const details = agentRect(ix, body.y + split, inspectorW, body.h - split);
    const runs = sidebar ? agentRect(0, body.y, leftW, body.h) : null;
    const agents = sidebar
      ? agentRect(leftW + 1, body.y, W - leftW - inspectorW - 2, body.h)
      : agentRect(0, body.y, W - inspectorW - 1, body.h);
    return {
      ...base,
      runs,
      agents,
      taskList: agentRect(ix, body.y, inspectorW, split),
      details,
      layout: 'investigation',
      mode: 'columns',
    };
  }
  if (body.h < 16) return { ...base, tiny: true, layout: 'tiny', mode: 'single', details: body };
  const runsH = Math.min(5, Math.max(3, Math.floor(body.h * 0.16)));
  const detailsH = Math.min(12, Math.max(4, Math.floor(body.h * 0.28)));
  const remaining = body.h - runsH - detailsH;
  let agentsH = Math.min(12, Math.max(4, Math.floor(remaining * 0.42)));
  if (remaining - agentsH < 4) agentsH = Math.max(3, remaining - 4);
  const tasksH = remaining - agentsH;
  const runs = agentRect(0, body.y, body.w, runsH);
  const agents = agentRect(0, runs.y + runs.h, body.w, agentsH);
  const taskList = agentRect(0, agents.y + agents.h, body.w, tasksH);
  const details = agentRect(0, taskList.y + taskList.h, body.w, detailsH);
  return { ...base, runs, agents, taskList, details, layout: 'duty', mode: 'single' };
}

// Wide and narrow Agent views share these pure identity/selection/row helpers.
// Each painter keeps its layout-specific rows and intentional field choices.
export function agentStationName(station, language) {
  const unassigned = t(language, 'graphUnassignedAgent');
  return station?.key === UNASSIGNED_KEY
    ? `? ${unassigned}`
    : `@${station?.agent ?? unassigned}`;
}

export function selectedAgentStationKey(stations, ui = {}) {
  if (ui.runOverview) return undefined;
  const matches = ui.selectedNodeId != null
    ? station => station.members.some(member => member.nodeId === ui.selectedNodeId)
    : station => station.members.some(member => member.taskId === ui.selectedTaskId);
  return stations.find(matches)?.key;
}

export function agentStationPrimary(station) {
  const primary = station.primaryNode?.node ?? station.primaryNode?.task
    ?? station.members[0]?.node ?? station.members[0]?.task;
  const subject = (primary?.task ?? primary?.description)
    ? primary
    : station.members.find(member => member.task)?.task;
  const percentEntity = primary?.node ? primary.node : (subject ?? primary);
  return { primary, subject, percentEntity };
}

export function agentRosterState(run, ui = {}) {
  const roster = fullStationRoster(run);
  const stations = roster.stations;
  const selectedKey = selectedAgentStationKey(stations, ui);
  return { roster, stations, selectedKey };
}

export function agentTaskPanelState(run, ui = {}, { criticalIds = new Set(), language = 'en' } = {}) {
  const roster = fullStationRoster(run);
  const selectedKey = selectedAgentStationKey(roster.stations, ui);
  const selectedStation = selectedKey
    ? roster.stations.find(station => station.key === selectedKey)
    : undefined;
  const filter = ui.graphFilter ?? 'all';
  const rows = selectedKey
    ? stationTaskRows(run, selectedKey, {
      selectedNodeId: ui.selectedNodeId, selectedTaskId: ui.selectedTaskId,
      graphFilter: filter, criticalIds,
    })
    : [];
  const title = selectedStation
    ? `${t(language, 'agentTasksTitle')} · ${agentStationName(selectedStation, language)}`
    : t(language, 'agentTasksTitle');
  return { roster, selectedKey, selectedStation, filter, rows, title };
}

export function agentTaskRowView(row, { snapshot, run, language = 'en' } = {}) {
  const entity = row.node ?? row.task ?? {};
  const info = row.node ?? row.task;
  const state = entityState(entity, 'unknown');
  const counts = progressCounts(snapshot, row.task, run);
  const progress = percentInfo(info, language, counts);
  const percent = progress.known ? progress.label : '—';
  const label = row.task?.description ?? row.node?.label ?? row.node?.id ?? row.taskId ?? '—';
  return {
    entity, info, state, counts, progress, percent, label,
    selected: Boolean(row.selected),
  };
}

export function agentRunRowView(run, { language = 'en' } = {}) {
  const stats = runStats(run);
  const virtual = isVirtualRun(run);
  const state = run?.status ?? 'unknown';
  const percent = stats.percentKnown
    ? `${stats.percent}%`
    : (stats.counts?.running ?? 0) === 0 && (stats.counts?.suspended ?? 0) > 0
      ? t(language, 'suspendedCount', { count: stats.counts.suspended })
      : t(language, 'runningCount', { count: stats.counts?.running ?? 0 });
  return {
    id: run?.id,
    state,
    virtual,
    stats,
    name: displayRunName(run, language),
    percent,
    percentKnown: stats.percentKnown,
    percentValue: stats.percent,
    done: stats.done,
    total: stats.total,
    badge: virtual ? t(language, 'virtualRunBadge') : '',
  };
}

export function agentRosterRowView(station, {
  snapshot, run, language = 'en', filter = 'all', criticalIds = new Set(),
} = {}) {
  const { primary, subject, percentEntity } = agentStationPrimary(station);
  const percent = percentInfo(percentEntity, language, progressCounts(snapshot, subject, run));
  const state = station?.aggregateState ?? 'unknown';
  const matched = filter === 'all'
    || station.members.some(member => stationMemberMatchesFilter(member, filter, criticalIds));
  const countLabel = t(language, station.members.length === 1 ? 'graphStationTaskCount' : 'graphStationTasksCount', {
    count: station.members.length,
  });
  const taskLabel = primary?.label ?? primary?.description ?? subject?.description ?? t(language, 'notLinked');
  return {
    state, primary, subject, percentEntity, percent,
    percentText: percent.known ? percent.label : '—',
    matched, countLabel, taskLabel,
    name: agentStationName(station, language),
    statusText: statusLabel(language, state),
  };
}

export function agentHistoryLayout(rect, snapshot, ui = {}) {
  const runs = snapshot?.runs ?? [];
  const viewportH = Math.max(0, Math.floor((rect.h - 4) / 2));
  const contentTop = rect.y + 2;
  const maxScroll = Math.max(0, runs.length - viewportH);
  const offset = scrollOffset(ui.runsScroll, maxScroll);
  const visible = runs.slice(offset, offset + viewportH);
  const geometry = scrollbarGeometry({ y: contentTop, trackHeight: viewportH * 2, viewport: viewportH, content: runs.length, offset, unitHeight: 2 });
  const bar = geometry ? { x: rect.x + rect.w - 2, w: 1, ...geometry } : null;
  const region = viewportH > 0 ? { x: rect.x + 1, y: contentTop, w: Math.max(0, rect.w - 2), h: viewportH * 2 } : null;
  return { offset, maxScroll, viewportH, contentH: runs.length, visible, bar, region };
}

export function agentTaskRowHeight(contentWidth, { compact = false } = {}) {
  if (compact) return 2;
  return contentWidth >= 40 ? 5 : contentWidth >= 28 ? 4 : 3;
}

export function agentTaskListLayout(rect, rows, { scroll = 0, compact = false } = {}) {
  const list = rows ?? [];
  const contentX = rect.x + 2;
  const contentW = Math.max(0, rect.w - 4);
  const contentTop = rect.y + (compact ? 1 : 2);
  const available = Math.max(0, rect.h - (compact ? 2 : 3));
  const rowHeight = agentTaskRowHeight(contentW, { compact });
  const viewportRows = Math.max(0, Math.floor(available / rowHeight));
  const maxScroll = Math.max(0, list.length - viewportRows);
  const offset = viewportRows > 0 ? scrollOffset(scroll, maxScroll) : 0;
  const visible = list.slice(offset, offset + viewportRows);
  const geometry = scrollbarGeometry({ y: contentTop, trackHeight: viewportRows * rowHeight, viewport: viewportRows, content: list.length, offset, unitHeight: rowHeight });
  const bar = geometry ? { x: Math.max(contentX + contentW, rect.x + rect.w - 2), w: 1, ...geometry } : null;
  const region = viewportRows > 0 ? { x: contentX, y: contentTop, w: contentW, h: viewportRows * rowHeight } : null;
  return { rowHeight, viewportRows, offset, maxScroll, visible, contentX, contentW, contentTop, bar, region };
}

export function agentTaskAtPoint(rect, rows, options, x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
  const geometry = agentTaskListLayout(rect, rows, options);
  if (!geometry.viewportRows || x < geometry.contentX || x >= geometry.contentX + geometry.contentW ||
      (geometry.bar && x >= geometry.bar.x) || y < geometry.contentTop ||
      y >= geometry.contentTop + geometry.viewportRows * geometry.rowHeight) return undefined;
  return geometry.visible[Math.floor((y - geometry.contentTop) / geometry.rowHeight)];
}

export function agentRosterLayout(rect, stations, { scroll = 0 } = {}) {
  const list = stations ?? [];
  const contentTop = rect.y + 1;
  const viewport = Math.max(0, rect.h - 2);
  const maxScroll = Math.max(0, list.length - viewport);
  const offset = scrollOffset(scroll, maxScroll);
  const visible = list.slice(offset, offset + viewport);
  const geometry = scrollbarGeometry({ y: contentTop, trackHeight: viewport, viewport, content: list.length, offset });
  const bar = geometry ? { x: rect.x + rect.w - 2, w: 1, ...geometry } : null;
  const region = viewport > 0 ? { x: rect.x + 1, y: contentTop, w: Math.max(0, rect.w - 2), h: viewport } : null;
  return { offset, maxScroll, viewport, contentH: list.length, visible, contentTop, bar, region };
}

export function agentRosterAtPoint(rect, stations, options, x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
  const geometry = agentRosterLayout(rect, stations, options);
  if (!geometry.viewport || x < rect.x + 1 || x >= rect.x + rect.w - 2 ||
      y < geometry.contentTop || y >= geometry.contentTop + geometry.viewport) return undefined;
  return geometry.visible[y - geometry.contentTop];
}

// A connected capture older than this is no longer evidence of live work. The
// threshold is shared with the viewer so direct render calls and `--help`
// cannot disagree; callers may override it per frame through `ui.staleAfterMs`.
export { DEFAULT_STALE_AFTER_MS };
export const isFailureState = state => isUnsuccessfulState(state);
export const displayRunName = (run, language = 'en') => isVirtualRun(run)
  ? t(language, 'virtualRunLabel')
  : run?.todoTitle || run?.name || '';

// Tasks shown in the navigation panel. Unlike standaloneTasks(), linked tasks
// are included: in real OmO sessions every root task may belong to a DAG node,
// so filtering linked tasks makes the navigation list permanently empty.
export function navTasks(snapshot) {
  return memoNavTasks(snapshot, pureNavTasks);
}

// Navigation tasks that no loaded run links to a node. The narrow duty pane
// paints this list because the wide task sidebar is not available there; a
// task-only snapshot is the whole surface, not an empty workflow.
export { orphanNavTasks };

// Caller-supplied scroll offsets are untrusted input: NaN, numeric strings,
// and negatives must fall back to the top instead of poisoning slicing,
// blitting, and hitboxes with NaN coordinates.
export function scrollOffset(value, maxScroll) {
  const numeric = typeof value === 'number' ? value : Number(value);
  return clamp(Number.isFinite(numeric) ? Math.round(numeric) : 0, 0, maxScroll);
}

// Run-block geometry shared by the painter and taskListLayout. Both used to
// recompute the heading offset, runHeight formula, two-row step, more-row, and
// bottom clamp independently, so a change to one silently shifted the other.
export function runListLayout(rect, snapshot) {
  const runs = snapshot?.runs ?? [];
  const runHeight = Math.min(
    Math.max(3, Math.floor((rect.h - 4) * 0.46)),
    runs.length * 2 + 2,
  );
  const headingY = rect.y + 1;
  const runsY = rect.y + 2;
  let y = runsY;
  let used = 0;
  for (let index = 0; index < runs.length && y + 1 < rect.y + runHeight; index++) {
    y += 2;
    used++;
  }
  if (used < runs.length) y++;
  const blockBottom = Math.max(y + 1, rect.y + runHeight + 1);
  return { headingY, runsY, runHeight, used, blockBottom, tasksY: blockBottom + 1, viewportH: used, contentH: runs.length, maxScroll: Math.max(0, runs.length - used) };
}

// Pure navigation-task geometry shared by the painter and the pointer handler.
// The task viewport starts below the run block; each row is two lines high and
// a scrollbar reserves the last column. A click resolves the row from the
// current snapshot through this helper instead of trusting a previous frame's
// hitbox id, which goes stale when a status reorder moves the rows.
export function taskListLayout(rect, snapshot, ui) {
  if (!rect) return null;
  const x = rect.x + 1;
  const w = rect.w - 2;
  const bottom = rect.y + rect.h - 1;
  const runGeometry = runListLayout(rect, snapshot);
  if (runGeometry.blockBottom >= bottom - 2) return null;
  const tasksY = runGeometry.tasksY;
  const available = bottom - tasksY;
  const taskRows = Math.max(0, Math.floor(available / 2));
  const allTasks = navTasks(snapshot);
  const run = snapshot?.runs?.[ui?.runIndex];
  const linked = run
    ? allTasks.filter(task => linkedTaskIdsForRun(run).has(task.id))
    : [];
  const scoped = isVirtualRun(run) ? allTasks.filter(task => linkedTaskIdsForRun(run).has(task.id))
    : ui?.taskScope === 'all' || !run || !linked.length ? allTasks : linked;
  const scope = isVirtualRun(run) ? 'unattached' : !run || !linked.length ? 'all' : ui.taskScope;
  const completed = scoped.filter(task => task.status === 'completed');
  const completedCollapsed = ui?.completedCollapsed !== false;
  const tasks = completedCollapsed
    ? scoped.filter(task => task.status !== 'completed' || task.id === ui?.selectedTaskId)
    : scoped;
  const contentH = tasks.length;
  const maxScroll = Math.max(0, contentH - taskRows);
  const offset = scrollOffset(ui?.tasksScroll, maxScroll);
  const visible = tasks.slice(offset, offset + taskRows);
  const barGeometry = scrollbarGeometry({
    y: tasksY,
    trackHeight: taskRows * 2,
    viewport: taskRows,
    content: contentH,
    offset,
    unitHeight: 2,
  });
  const bar = barGeometry ? { x: rect.x + rect.w - 2, w: 1, ...barGeometry } : null;
  return {
    x,
    w,
    bottom,
    tasksY,
    taskRows,
    tasks,
    allTasks,
    scopeCount: scoped.length,
    scope,
    completedCount: completed.length,
    completedCollapsed,
    contentH,
    maxScroll,
    offset,
    visible,
    bar,
    contentW: bar ? w - 1 : w,
    region: taskRows > 0 ? { x, y: tasksY, w, h: taskRows * 2 } : null,
  };
}

// The navigation task painted at a cell in the current snapshot/frame geometry.
// Returns undefined for the scrollbar column, the run block, or empty space.
export function taskAtPoint(rect, snapshot, ui, x, y) {
  const geometry = taskListLayout(rect, snapshot, ui);
  if (!geometry?.taskRows) return undefined;
  if (x < geometry.x || x >= geometry.x + geometry.contentW) return undefined;
  if (y < geometry.tasksY || y >= geometry.tasksY + geometry.taskRows * 2) return undefined;
  const row = Math.floor((y - geometry.tasksY) / 2);
  return geometry.visible[row];
}

// Details are reset only when their subject changes. The key covers task focus,
// run identity, and node identity, so telemetry on the same subject keeps the
// user's scroll offset.
export function detailsSubjectKey(snapshot, ui) {
  const { kind, run, task, node } = resolveSelection(snapshot, ui, { allowRunFallback: true });
  if (kind === 'task') return `task:${task.id}`;
  if (kind === 'node') return `node:${run?.id ?? ''}:${node.id}`;
  if (kind === 'run') return `run:${run.id}`;
  return 'none';
}

export function dashboardLayout(width, height, { sidebar = true, expanded = false } = {}) {
  // Degenerate frames still return non-negative boxes. The 20x12 minimum in
  // renderApp is painting policy; this exported helper must not emit negative
  // rectangles or a body taller than the space between header and footer.
  const frameWidth = Math.max(0, Math.floor(Number(width) || 0));
  const frameHeight = Math.max(0, Math.floor(Number(height) || 0));
  const structural = structuralFor(frameWidth, { expanded });
  const header = { x: 0, y: 0, w: frameWidth, h: HEADER_H };
  const footer = { x: 0, y: frameHeight - FOOTER_H, w: frameWidth, h: FOOTER_H };
  const body = {
    x: 0, y: HEADER_H, w: frameWidth, h: Math.max(0, frameHeight - HEADER_H - FOOTER_H),
  };
  if (structural === 'expanded') {
    return {
      header,
      footer,
      body,
      sidebar: null,
      graph: null,
      details: { x: 0, y: body.y, w: frameWidth, h: body.h },
      // The overlay always owns the body; its column mode still follows the
      // same investigation breakpoint structuralFor owns.
      mode: structuralFor(frameWidth) === 'investigation' ? 'columns' : 'single',
      layout: structural,
    };
  }
  if (structural === 'investigation') {
    const sidebarW = clamp(Math.round(frameWidth * 0.22), 26, 34);
    const detailsW = clamp(Math.round(frameWidth * 0.30), 34, 44);
    const gap = 1;
    if (!sidebar) {
      const graphW = frameWidth - detailsW - gap;
      return {
        header,
        footer,
        body,
        sidebar: null,
        graph: { x: 0, y: body.y, w: graphW, h: body.h },
        details: { x: graphW + gap, y: body.y, w: detailsW, h: body.h },
        mode: 'columns',
        layout: structural,
      };
    }
    const graphW = frameWidth - sidebarW - detailsW - gap * 2;
    return {
      header,
      footer,
      body,
      sidebar: { x: 0, y: body.y, w: sidebarW, h: body.h },
      graph: { x: sidebarW + gap, y: body.y, w: graphW, h: body.h },
      details: { x: sidebarW + gap + graphW + gap, y: body.y, w: detailsW, h: body.h },
      mode: 'columns',
      layout: structural,
    };
  }
  // Duty: one subject-first panel. Below the investigation breakpoint the
  // graph canvas is omitted instead of squeezed into ten rows; the same
  // details offset and subject key survive a resize across the boundary.
  return {
    header,
    footer,
    body,
    sidebar: null,
    graph: null,
    details: { x: 0, y: body.y, w: frameWidth, h: body.h },
    mode: 'single',
    layout: structural,
  };
}

// A cached layout keeps its geometry between snapshots, but every box must
// point at the current run's node object. Rebuild the map with shallow-copied
// boxes so the caller's cache is never mutated.
export function bindGraphLayout(layout, run, { perspective = 'task', scene, overlay } = {}) {
  if (perspective === 'agent') {
    const stations = new Map((scene?.stations ?? []).map(station => [station.key, station]));
    const boxes = new Map();
    for (const [key, box] of layout.boxes) {
      const station = stations.get(key);
      if (!station) continue;
      boxes.set(key, {
        ...box,
        station,
        node: overlay?.displayByStation?.get(key),
        members: station.members,
      });
    }
    return {
      ...layout,
      boxes,
      nodeToStation: new Map(layout.nodeToStation ?? []),
    };
  }
  const nodes = new Map((run?.nodes ?? []).map(node => [node.id, node]));
  const boxes = new Map();
  let rebound = false;
  for (const [id, box] of layout.boxes) {
    const node = nodes.get(id);
    if (!node) continue;
    if (node === box.node) {
      boxes.set(id, box);
      continue;
    }
    rebound = true;
    boxes.set(id, { ...box, node });
  }
  return rebound ? { ...layout, boxes } : layout;
}

// Shared graph filter/scene/overlay context for the DAG and Agent viewports.
// One owner computes the summary, critical ids, filtered nodes, folded station
// set, scene, overlay, and filter counts so both perspectives cannot drift.
export function graphFilterContext(run, ui = {}, {
  now = Date.now(), viewNow = now, perspective = 'task', graphRun,
} = {}) {
  const filter = ui.graphFilter ?? 'all';
  const summary = filter === 'all' ? undefined : runSummary(run, { now: viewNow });
  const criticalIds = filter === 'all' ? undefined : criticalNodeIds(summary);
  const focused = graphRun === undefined ? focusSubgraph(run, ui.graphFocus) : graphRun;
  const foldedStations = perspective === 'agent'
    ? (ui.foldedStationsByRun?.get(run?.id) ?? new Set())
    : new Set();
  const scene = focused ? graphScene(focused, perspective) : null;
  const overlay = perspective === 'agent' && scene
    ? buildGraphOverlay(scene, {
      selectedNodeId: ui.selectedNodeId,
      selectedTaskId: ui.selectedTaskId,
      graphFilter: filter,
      criticalIds,
      foldedStations,
    })
    : null;
  const filteredIds = perspective === 'task' && focused
    ? new Set((focused.nodes ?? [])
      .filter(node => nodeMatchesFilter(node, filter, criticalIds))
      .map(node => node.id))
    : undefined;
  return {
    filter, graphSummary: summary, criticalIds, graphRun: focused, scene, overlay,
    foldedStations, filteredIds,
    filterCounts: filter === 'all' ? undefined : filterCounts(run?.nodes ?? [], summary),
  };
}

function graphBadgeText(run, layout, { language = 'en', baseText } = {}) {
  const warningCount = runWarningCount(run);
  const parts = [];
  if (warningCount) parts.push(t(language, 'warningsBadge', { count: warningCount }));
  if (layout?.capped && !isVirtualRun(run)) parts.push(t(language, 'graphCapped', { count: layout.hiddenNodes }));
  if (layout?.fallbackEdges) parts.push(t(language, 'graphFallbackWires', { count: layout.fallbackEdges }));
  if (layout?.unroutedEdges) parts.push(t(language, 'graphUnroutedWires', { count: layout.unroutedEdges }));
  if (layout?.hiddenStations) parts.push(t(language, 'graphCappedStations', { count: layout.hiddenStations }));
  if (isVirtualRun(run)) {
    parts.push(t(language, 'virtualGraphNodes', {
      nodes: run.nodes.length,
      members: run.virtual?.memberTaskIds?.length ?? run.virtual?.count ?? run.nodes.length,
    }));
    if (run.virtual?.omittedNodes) parts.push(t(language, 'virtualGraphOmitted', { count: run.virtual.omittedNodes }));
    if (layout?.hiddenNodes) parts.push(t(language, 'virtualGraphHidden', { count: layout.hiddenNodes }));
  }
  if (baseText) parts.push(baseText);
  return parts.join(' · ');
}

function graphContextLine({
  run, ui, language, perspective, filter, graphSummary, filterCountsMap, stats, layout,
  scene, overlay, selected,
}) {
  let line;
  if (isVirtualRun(run)) {
    line = [
      t(language, 'virtualGraphNodes', {
        nodes: run.nodes.length,
        members: run.virtual?.memberTaskIds?.length ?? run.virtual?.count ?? run.nodes.length,
      }),
      run.virtual?.omittedNodes ? t(language, 'virtualGraphOmitted', { count: run.virtual.omittedNodes }) : null,
      layout?.hiddenNodes ? t(language, 'virtualGraphHidden', { count: layout.hiddenNodes }) : null,
    ].filter(Boolean).join(' · ');
  } else {
    line = t(language, 'edgesNodes', {
      edges: (run?.edges ?? []).length,
      nodes: stats?.total ?? 0,
    });
  }
  if (ui.graphFocus && ui.selectedNodeId) {
    const focusNode = (run?.nodes ?? []).find(node => node.id === ui.graphFocus);
    line = t(language, 'graphFocusHint', { name: focusNode?.label ?? ui.graphFocus });
  } else if (filter === 'critical' && graphSummary?.critical?.labels?.length) {
    line = `${t(language, 'pathShort')}: ${graphSummary.critical.labels.join(' → ')}`;
  } else if (filter !== 'all') {
    const count = filterCountsMap?.[filter] ?? 0;
    const label = filter === 'failed' ? statusLabel(language, 'failed')
      : filter === 'blocked' ? statusLabel(language, 'blocked')
        : statusLabel(language, 'running');
    line = `${t(language, 'switcherFilter')}: ${label} ${count}`;
  } else if (perspective === 'agent' && overlay?.selectedStationKey) {
    const station = scene?.stations?.find(item => item.key === overlay.selectedStationKey);
    const taskCount = new Set((station?.members ?? []).map(member => member.taskId).filter(Boolean)).size;
    line = t(language, 'graphStationTasksLine', {
      tasksLabel: `${taskCount} ${taskCount === 1 ? t(language, 'graphTaskUnit') : t(language, 'graphTaskUnits')}`,
      handoffs: (station?.inCount ?? 0) + (station?.outCount ?? 0),
    });
  } else if (perspective !== 'agent' && selected) {
    const names = id => nodeMap(run).get(id)?.label ?? id;
    const from = incoming(run, selected.id).map(names);
    const to = outgoing(run, selected.id).map(names);
    line = t(language, 'depsLine', {
      from: from.length ? from.join(', ') : t(language, 'start'),
      to: to.length ? to.join(', ') : t(language, 'end'),
    });
  }
  return line;
}

// One graph viewport orchestrator for DAG task cards and Agent stations: layout
// resolve/bind, scene/overlay/filter/criticalIds, badge assembly, canvas
// draw/fade/blit, visible rects, context line, and scrollbar. Perspective and
// card/station painter callbacks supply only the intentional differences.
export function renderGraphViewport(canvas, rect, {
  snapshot, run, ui = {}, now = Date.now(), viewNow = now, time = 0, motion = true,
  palette, language = 'en', graphLayout, buffers, perspective = 'task', freshness,
  scroll: scrollValue, baseBadge,
  paintPanel, onLayoutError, paintCards, fadeBox, collectRect,
} = {}) {
  const context = graphFilterContext(run, ui, { now, viewNow, perspective });
  const stats = run ? runStats(run) : null;
  const contentW = Math.max(8, rect.w - 4);
  const contentTop = perspective === 'agent' ? rect.y + 2 : rect.y + 1;
  const viewportH = Math.max(perspective === 'agent' ? 0 : 3, rect.h - 4);
  const badgeBase = typeof baseBadge === 'function'
    ? baseBadge({ scene: context.scene, run, stats, context })
    : baseBadge;
  const emptyResult = () => ({
    layout: null, scroll: 0, maxScroll: 0, viewportH, contentH: 0, bar: null,
    scene: context.scene, overlay: context.overlay, criticalIds: context.criticalIds,
    graphSummary: context.graphSummary, filter: context.filter,
    ...(perspective === 'agent' ? { stationRects: new Map() } : { nodeRects: new Map() }),
  });
  if (!context.graphRun || (perspective === 'agent' && !context.scene)) {
    const badge = graphBadgeText(run, null, { language, baseText: badgeBase });
    paintPanel?.(badge, { layout: null, scene: context.scene, overlay: context.overlay, context, stats });
    return emptyResult();
  }
  const folded = ui.folded ?? new Set();
  let layout;
  try {
    const computed = !ui.graphFocus && graphLayout
      && graphLayoutMatches(graphLayout, context.graphRun, contentW, folded, {
        perspective, foldedStations: context.foldedStations, scene: context.scene,
      })
      ? graphLayout
      : computeLayout(context.graphRun, contentW, {
        folded, perspective, foldedStations: context.foldedStations, scene: context.scene,
      });
    // 中文说明：新算出的布局也绑定当前 scene/overlay，让 paintCards 与 resolveEdgeStatuses 都拿到最新的站点对象。
    layout = bindGraphLayout(computed, context.graphRun, {
      perspective, scene: context.scene, overlay: context.overlay,
    });
  } catch (error) {
    if (onLayoutError) {
      const badge = graphBadgeText(run, null, { language, baseText: badgeBase });
      const result = onLayoutError(error, { badge, context, stats, viewportH });
      if (result !== undefined) return result;
    }
    throw error;
  }
  const badge = graphBadgeText(run, layout, { language, baseText: badgeBase });
  paintPanel?.(badge, { layout, scene: context.scene, overlay: context.overlay, context, stats });

  const maxScroll = Math.max(0, layout.height - viewportH);
  const rawScroll = scrollValue !== undefined
    ? scrollValue
    : perspective === 'agent'
      ? (ui.agentScroll ?? ui.agentScrollTarget)
      : ui.graphScroll;
  const scroll = scrollOffset(rawScroll, maxScroll);
  const centered = perspective === 'task' && layout.height <= viewportH;
  const clipTop = centered ? 0 : scroll;
  const clipBottom = centered ? layout.height : Math.min(layout.height, scroll + viewportH);
  const offset = centered ? Math.floor((viewportH - layout.height) / 2) : -scroll;
  const viewportClip = { top: clipTop, bottom: clipBottom };
  const contentX = rect.x + 2;
  const connected = isActiveSnapshot(snapshot);
  const fresh = connected && !freshness?.stale;
  const graphCanvas = graphCanvasFor(buffers, layout.width, layout.height, palette, viewportClip);
  drawGraph(graphCanvas, layout, {
    time, motion, palette,
    selectedId: ui.selectedNodeId,
    folded: ui.folded,
    now: viewNow,
    connected,
    fresh,
    language,
    filteredIds: context.filteredIds,
    clip: viewportClip,
  });
  paintCards?.(graphCanvas, layout, {
    scene: context.scene, overlay: context.overlay, filter: context.filter,
    foldedStations: context.foldedStations, viewportClip, clipTop, clipBottom,
    connected, fresh, viewNow, time, motion, palette, language,
  });
  if (context.filter !== 'all') {
    for (const box of layout.boxes.values()) {
      if (box.y + box.h <= clipTop || box.y >= clipBottom) continue;
      const shouldFade = fadeBox
        ? fadeBox(box, context)
        : perspective === 'task' && !context.filteredIds?.has(box.node?.id);
      if (!shouldFade) continue;
      graphCanvas.fadeRect(box.x, box.y, box.w, box.h, 0.64, palette.bg);
    }
  }
  canvas.blit(graphCanvas, contentX, contentTop + offset, {
    x: contentX, y: contentTop, w: contentW, h: viewportH,
  });
  const rects = new Map();
  for (const box of layout.boxes.values()) {
    const top = contentTop + offset + box.y;
    const bottom = Math.min(contentTop + viewportH, top + box.h);
    const visibleTop = Math.max(contentTop, top);
    if (bottom <= visibleTop) continue;
    const visibleRect = { x: contentX + box.x, y: visibleTop, w: box.w, h: bottom - visibleTop };
    const entry = collectRect
      ? collectRect(box, visibleRect, { scene: context.scene, overlay: context.overlay })
      : [box.node?.id, visibleRect];
    if (entry && entry[0] !== undefined) rects.set(entry[0], entry[1]);
  }
  const selected = perspective === 'agent'
    ? context.scene?.stations?.find(station => station.key === context.overlay?.selectedStationKey)
    : run?.nodes?.find(node => node.id === ui.selectedNodeId);
  const line = graphContextLine({
    run, ui, language, perspective, filter: context.filter, graphSummary: context.graphSummary,
    filterCountsMap: context.filterCounts, stats, layout, scene: context.scene,
    overlay: context.overlay, selected,
  });
  const separatorY = rect.y + rect.h - 3;
  if (perspective !== 'agent' || separatorY > rect.y) {
    canvas.hline(rect.x + 1, separatorY, rect.w - 2, { fg: palette.border, bg: palette.panel });
    rich(canvas, rect.x + 2, separatorY + 1, rect.w - 4, [[line, {
      fg: selected ? palette.accent : palette.faint,
      ...(perspective === 'task' ? { dim: !selected } : {}),
    }]], palette, palette.panel);
  }
  const barGeometry = scrollbarGeometry({
    y: contentTop, trackHeight: viewportH, viewport: viewportH,
    content: layout.height, offset: scroll,
  });
  const bar = barGeometry ? { x: rect.x + rect.w - 2, w: 1, ...barGeometry } : null;
  if (bar) drawScrollbar(canvas, bar, palette);
  return {
    layout, scroll, maxScroll, viewportH, contentH: layout.height, bar,
    scene: context.scene, overlay: context.overlay, criticalIds: context.criticalIds,
    graphSummary: context.graphSummary, filter: context.filter, filterCounts: context.filterCounts,
    ...(perspective === 'agent' ? { stationRects: rects } : { nodeRects: rects }),
  };
}

// Detail painters record sections while they draw; this resolves the occupied
// height of each non-atomic section from the next section start or body end.
export function finalizeSections(sections, limit) {
  return sections.map((section, index) => {
    const end = index + 1 < sections.length ? sections[index + 1].startRow : limit;
    return {
      ...section,
      height: section.atomic ? section.height : Math.max(0, end - section.startRow),
    };
  });
}

export function runColor(run, palette) {
  if (run.status === 'running') return palette.running;
  if (run.status === 'failed') return palette.failed;
  if (run.status === 'completed') return palette.completed;
  return palette.pending;
}

// One mode contract for the header, freshness, record resolution, and the
// diagnosis copy. model.modeFor owns the demo/legacy/saved precedence.
export const snapshotMode = modeFor;

export function isActiveSnapshot(snapshot) {
  return snapshotMode(snapshot) !== 'saved' && snapshot?.connected !== false;
}

// One freshness contract for the header, footer, elapsed labels, and empty
// states. Saved and demo captures keep their existing rules; only a connected
// live capture can become stale.
export function snapshotFreshness(snapshot, { now = Date.now(), staleAfterMs } = {}) {
  const threshold = Number.isFinite(Number(staleAfterMs)) && Number(staleAfterMs) >= 0
    ? Number(staleAfterMs)
    : DEFAULT_STALE_AFTER_MS;
  const mode = snapshotMode(snapshot);
  const active = mode !== 'saved' && snapshot?.connected !== false;
  const capturedAtMs = Date.parse(snapshot?.provenance?.capturedAt);
  const captured = Number.isFinite(capturedAtMs) ? capturedAtMs : undefined;
  const ageMs = captured === undefined ? undefined : Math.max(0, now - captured);
  const stale = Boolean(active && ageMs !== undefined && ageMs > threshold);
  return {
    mode,
    active,
    capturedAtMs: captured,
    ageMs,
    stale,
    staleAfterMs: threshold,
    frozenNow: stale ? captured : now,
  };
}

export function modeName(mode, language) {
  return t(language, mode === 'demo' ? 'modeDemo' : mode === 'saved' ? 'modeSaved' : 'modeLive');
}

export function modeColor(snapshot, palette, time, motion, freshness = snapshotFreshness(snapshot)) {
  const mode = snapshotMode(snapshot);
  if (mode === 'demo') return palette.accent2;
  if (mode === 'saved') return palette.faint;
  if (snapshot?.connected === false) return palette.warn;
  if (freshness.stale) return palette.warn;
  return motion ? pulse(palette.good, time / 700, 0.4) : palette.good;
}

// The header and every details empty state use this one formatter over the
// freshness result, so the threshold that picks "now" and the unit that picks
// s/m/h cannot drift between surfaces.
export function captureAgeLabel(freshness, language, { compact = false } = {}) {
  const age = freshness?.ageMs;
  if (age === undefined) return undefined;
  if (age < 1500) return compact ? t(language, 'now') : t(language, 'capturedAt', { time: t(language, 'now') });
  const time = compactAge(age, language);
  return compact ? time : t(language, 'capturedAgo', { time });
}

// Compatibility export: callers that still pass (snapshot, now) share the one
// parse in snapshotFreshness instead of parsing capturedAt again.
export function capturedAgoLabel(snapshot, now, language) {
  return captureAgeLabel(snapshotFreshness(snapshot, { now }), language);
}

// The run summary follows the wall clock only for a live, fresh capture; saved
// and stale captures freeze at the capture instant. Resolve the clock and the
// localized age once so the painter and its pure row builder never read one.
export function summaryTime(run, snapshot, { now, viewNow, freshness, language }) {
  const live = isActiveSnapshot(snapshot) && !freshness?.stale;
  const capture = Date.parse(snapshot?.generatedAt ?? '') || Date.parse(run.updatedAt ?? '') || now;
  const clock = freshness?.stale ? freshness.frozenNow : live ? now : capture;
  return {
    clock,
    ageLabel: run.createdAt ? compactAge(viewNow - Date.parse(run.createdAt), language) : undefined,
  };
}

export function capturedDisplay(value) {
  if (!value) return undefined;
  const at = Date.parse(value);
  if (!Number.isFinite(at)) return undefined;
  return `${new Date(at).toISOString().slice(0, 19)}Z`;
}

export function provenanceValue(entry, language) {
  if (!entry || !PROVENANCE_KINDS.has(entry.kind)) return t(language, 'provenanceUnavailable');
  if (entry.kind === 'recorded') {
    return entry.from
      ? t(language, 'provenanceRecordedFrom', { source: entry.from })
      : t(language, 'provenanceRecorded');
  }
  if (entry.kind === 'derived') {
    return entry.from ? t(language, 'provenanceFrom', { source: entry.from }) : t(language, 'provenanceDerived');
  }
  if (entry.kind === 'simulated') return t(language, 'provenanceSimulated');
  if (entry.kind === 'unknown') return t(language, 'provenanceUnknown');
  return t(language, 'provenanceUnavailable');
}

export function percentInfo(entity, language, counts) {
  const entry = entity?.provenance?.percent;
  const state = entityState(entity);
  // Only a model-computed `derived` entry is derived. A legacy v1/v2 snapshot
  // carries `unknown` provenance for an explicit percent, and an explicit
  // `unavailable` entry can still own a finite value; both keep the numeric
  // label instead of claiming a provenance the producer never supplied.
  // Completed status is a recorded fact. Without a recorded percent the only
  // honest completion value is the derived 100% the model supplies.
  const completedFallback = !Number.isFinite(entity?.percent) && state === 'completed';
  const derived = entry?.kind === 'derived' || completedFallback;
  const completedDerived = derived && state === 'completed';
  const derivedStatusLabel = value => t(language, 'percentDerivedStatus', { value });
  const value = percentFor(entity);
  if (value !== undefined) {
    const rounded = Math.round(value);
    const label = derived
      ? (completedDerived && rounded === 100
        ? derivedStatusLabel(rounded)
        : t(language, 'percentDerived', { value: rounded }))
      : `${rounded}%`;
    return { known: true, derived, value: rounded, label, compact: label };
  }
  const running = entityState(entity) === 'running';
  // Done/total is the honest progress signal when the producer supplies no
  // percentage. It appends after the exact "percent not recorded" phrase so
  // both the narrow and wide layouts keep the same claim.
  const suffix = counts && Number.isFinite(counts.done) && Number.isFinite(counts.total)
    ? ` · ${counts.done}/${counts.total}` : '';
  return {
    known: false,
    running,
    label: running
      ? `${t(language, 'percentInProgress')}${suffix}`
      : t(language, 'percentUnavailable'),
    // The full in-progress label is wider than a 36-column details body; the
    // stacked layout keeps the same honest statement without truncation.
    shortLabel: running
      ? `${t(language, 'percentNotRecorded')}${suffix}`
      : t(language, 'percentUnavailable'),
  };
}

// done/total for the progress row: a task uses its child checklist when one is
// recorded, otherwise the run that owns its node supplies the node counts.
// A virtual run is a display group, not an owner, so it never answers the row:
// its synthetic nodes would report the whole orphan group as one task's work.
export function progressCounts(snapshot, task, run) {
  return memoProgressCounts(snapshot, task, run, () => {
    const children = task?.children ?? [];
    if (children.length) {
      return {
        done: children.filter(child => TERMINAL.has(child.status)).length,
        total: children.length,
      };
    }
    if (run && !isVirtualRun(run)) {
      const stats = runStats(run);
      return { done: stats.done, total: stats.total };
    }
    for (const candidate of snapshot?.runs ?? []) {
      if (isVirtualRun(candidate)) continue;
      if (candidate.nodes.some(node => node.taskId === task?.id)) {
        const stats = runStats(candidate);
        return { done: stats.done, total: stats.total };
      }
    }
    return undefined;
  });
}

const REPLY_PLACEHOLDERS = new Set([
  'no reply', 'no reply captured', 'no response', 'no output',
  'none', 'n a', 'na', 'null', 'undefined', 'reply', 'response',
  'ok', 'okay', '暂无回复', '无回复', '没有回复', '无输出',
]);

function replyKey(value) {
  return clean(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\[\d{1,3}:\d{2}(?::\d{2})?\]/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const REPLY_TEMPLATE = /^(?:(?:reply|response|working on|finished|blocked on|waiting on|done|completed|failed|running|pending|回复|响应|正在|已完成|完成|失败|阻塞于|等待)\s*)+/u;

function stripReplyTemplate(value) {
  return value
    .replace(REPLY_TEMPLATE, '')
    .replace(/(?:working on|finished|blocked on|waiting on|reply|response|正在|已完成|完成|失败|阻塞于|等待)/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function removeVisible(residue, visible) {
  if (!visible) return residue;
  if (residue === visible) return '';
  // Chinese text is not whitespace-delimited; remove it as a substring.
  if (/\p{Script=Han}/u.test(visible)) {
    return residue.split(visible).join(' ').replace(/\s+/g, ' ').trim();
  }
  // Latin text is phrase-delimited so a short label cannot erase "api" in "rapid".
  return (` ${residue} `)
    .split(` ${visible} `).join(' ')
    .replace(/\s+/g, ' ').trim();
}

export function meaningfulReply(reply, {
  thinking, label, description, progress, activityText, error,
  children = [], logs = [], verbose = false,
} = {}) {
  let residue = replyKey(reply);
  if (!residue || REPLY_PLACEHOLDERS.has(residue)) return false;
  if (!/[\p{L}\p{N}]/u.test(residue)) return false;

  // "ok ok ok" and equivalent one-token echoes add no information.
  const words = residue.split(' ');
  if (words.length > 1 && words.every(word => word === words[0])) return false;

  // Remove text that is already painted in this details pane. Logs are only
  // visible in verbose mode, so they only participate in that mode.
  const visible = [
    thinking, label, description, progress, activityText, error,
    ...(children ?? []).map(child => child?.description),
    ...(verbose ? (logs ?? []) : []),
  ]
    .map(replyKey)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);

  for (const text of visible) residue = removeVisible(residue, text);

  residue = stripReplyTemplate(residue);
  return Boolean(residue) && /[\p{L}\p{N}]/u.test(residue);
}

export function diagnosisForSelection(snapshot, ui) {
  const selection = resolveSelection(snapshot, ui);
  return selection.subject ? diagnosisFor({ ...selection, subject: selection.kind }) : null;
}

// The record action is offered for every status: a completed task still has a
// raw record, even though it has no diagnosis card. Selection stays here; the
// record roots and safe-open policy live in records.mjs.
export function recordForSelection(snapshot, ui) {
  const selection = resolveSelection(snapshot, ui);
  return selection.subject
    ? recordTargetFor(snapshot, { ...selection, subject: selection.kind })
    : null;
}

// Compatibility export: the revalidation policy is owned by records.mjs.
export { recordForKey } from './records.mjs';

export function selectionResolution(snapshot, args, key) {
  return memoSubjectResolution(snapshot, key, () => ({
    record: recordTargetFor(snapshot, args),
    diagnosis: diagnosisFor(args),
  }));
}

// Shared argument/key construction for duty and wide details. Run selections
// have no diagnosis or record resolution; the cache key matches the subject
// identity so both painters reuse one entry.
export function selectionResolutionFor(snapshot, selection) {
  if (selection?.kind === 'task') {
    if (!selection.task) return { diagnosis: null, record: null };
    return selectionResolution(
      snapshot,
      {
        snapshot,
        run: selection.run,
        node: selection.node,
        task: selection.task,
        subject: 'task',
      },
      `task:${selection.task.id}`,
    );
  }
  if (selection?.kind === 'node') {
    if (!selection.node) return { diagnosis: null, record: null };
    return selectionResolution(
      snapshot,
      {
        snapshot,
        run: selection.run,
        node: selection.node,
        task: selection.node.task,
        subject: 'node',
      },
      `node:${selection.run?.id ?? ''}:${selection.node.id}`,
    );
  }
  return { diagnosis: null, record: null };
}

// One resolver owns subject selection for the painted pane, the details reset
// key, and the c/p/o actions. `allowRunFallback` is the only intentional
// difference between them: the details pane can paint a run overview, while
// diagnosis and record actions require a task or node.
export function resolveSelection(snapshot, ui, { allowRunFallback = false } = {}) {
  const runs = snapshot?.runs ?? [];
  const tasks = navTasks(snapshot);
  const baseRun = runs[clamp(ui?.runIndex ?? 0, 0, Math.max(0, runs.length - 1))];
  const focusedTask = tasks.find(candidate => candidate.id === ui?.selectedTaskId);
  const taskFocus = ui?.focus === 'tasks' || (ui?.focus === 'details' && ui?.lastFocus === 'tasks');
  const showTask = Boolean(taskFocus && focusedTask);
  const linked = showTask ? nodeForTask(snapshot, focusedTask.id) : undefined;
  const run = linked?.run ?? baseRun;
  const node = showTask
    ? linked?.node
    : baseRun?.nodes?.find(candidate => candidate.id === ui?.selectedNodeId);
  const task = showTask ? focusedTask : node?.task ?? focusedTask;
  const kind = showTask ? 'task' : node ? 'node' : allowRunFallback && run ? 'run' : null;
  const subject = kind === 'task' ? task : kind === 'node' ? node : kind === 'run' ? run : null;
  return { runs, tasks, run, task, node, showTask, kind, subject };
}
