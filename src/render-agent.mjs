// Agent-layer cockpit painters: the wide RUNS rail, AGENTS workspace and
// AGENT TASKS inspector plus the compact narrow stack. This leaf deliberately
// depends only on the allowlisted pure view/graph helpers and shared frame
// primitives; render.mjs owns dispatch, chrome, and hitbox registration.
import { drawScrollbar, graphCanvasFor, panel, rich } from './frame-primitives.mjs';
import {
  agentHistoryLayout, agentRosterLayout, agentTaskListLayout, bindGraphLayout, compactAge,
  displayRunName, isActiveSnapshot, percentInfo, progressCounts, scrollOffset,
} from './render-view.mjs';
import {
  buildGraphOverlay, fullStationRoster, graphScene, stationMemberMatchesFilter, stationTaskRows,
} from './graph-scene.mjs';
import { computeLayout, drawGraph, graphLayoutMatches } from './graph.mjs';
import { kaomojiFrame, nodeIcon, paintStationCell } from './graph-cells.mjs';
import { statusColor, statusIcon } from './theme.mjs';
import { statusLabel, t } from './i18n.mjs';
import {
  TERMINAL, UNASSIGNED_KEY, activitySummary, entityState, incoming, isFailedState, isVirtualRun, nodeActivity,
  outgoing, runStats,
} from './model.mjs';
import { fit, percentBar, sparkline, width as textWidth } from './text.mjs';

const ROSTER_FULL_KAOMOJI_MIN_WIDTH = 72;
const TASK_BAR_MIN_WIDTH = 4;
const TASK_BAR_MAX_WIDTH = 12;

function stationName(station, language) {
  const unassigned = t(language, 'graphUnassignedAgent');
  return station?.key === UNASSIGNED_KEY
    ? `? ${unassigned}`
    : `@${station?.agent ?? unassigned}`;
}

function selectedStationKey(stations, ui) {
  if (ui.runOverview) return undefined;
  const matches = ui.selectedNodeId != null
    ? station => station.members.some(member => member.nodeId === ui.selectedNodeId)
    : station => station.members.some(member => member.taskId === ui.selectedTaskId);
  return stations.find(matches)?.key;
}

function stationPrimary(station) {
  const primary = station.primaryNode?.node ?? station.primaryNode?.task
    ?? station.members[0]?.node ?? station.members[0]?.task;
  const subject = (primary?.task ?? primary?.description)
    ? primary
    : station.members.find(member => member.task)?.task;
  const percentEntity = primary?.node ? primary.node : (subject ?? primary);
  return { primary, subject, percentEntity };
}

function fitAligned(prefix, middle, suffix, width) {
  const fixed = textWidth(prefix) + textWidth(suffix);
  const minGap = fixed < width ? 1 : 0;
  const room = Math.max(0, width - fixed - minGap);
  const text = fit(middle, room);
  const gap = Math.max(minGap, width - fixed - textWidth(text));
  return { text, gap };
}

function scrollGeometry({ y, trackHeight, viewport, content, offset } = {}) {
  if (!(trackHeight > 0) || !(viewport > 0) || !(content > viewport)) return null;
  const maxOffset = content - viewport;
  const requested = Number.isFinite(offset) ? Math.round(offset) : 0;
  const clamped = Math.max(0, Math.min(maxOffset, requested));
  const thumbUnits = Math.max(1, Math.min(viewport, Math.floor((viewport * viewport) / content)));
  const thumbTopUnits = Math.floor(((viewport - thumbUnits) * clamped) / maxOffset);
  return {
    y,
    h: trackHeight,
    thumbTop: y + thumbTopUnits,
    thumbH: thumbUnits,
    maxOffset,
    offset: clamped,
  };
}

function warningCountOf(run) {
  return Number.isFinite(run?.warningCount) ? run.warningCount : (run?.warnings?.length ?? 0);
}

function activityText(row, opts) {
  const entity = row.node ?? row.task ?? {};
  const state = entityState(entity, 'unknown');
  if (state === 'running' && opts.connected !== false && opts.fresh !== false) {
    const live = activitySummary(nodeActivity(entity), { now: opts.now, language: opts.language });
    if (live) return `${live.stalled ? '! ' : ''}${live.mark} ${live.label}`;
  }
  if (isFailedState(state)) {
    const error = typeof entity.error === 'string' ? entity.error.trim() : '';
    return error || t(opts.language, 'failed');
  }
  if (state === 'completed') {
    const parts = [t(opts.language, 'evidenceCaptured')];
    const completed = Date.parse(entity.completedAt ?? '');
    if (Number.isFinite(completed) && Number.isFinite(opts.now)) {
      parts.push(t(opts.language, 'ago', { time: compactAge(Math.max(0, opts.now - completed), opts.language) }));
    }
    return parts.join(' · ');
  }
  const key = {
    blocked: 'waitingDependencies', paused: 'waitingDependencies',
    pending: 'queued', scheduled: 'queued',
    cancelled: 'graphStatusCancelled', skipped: 'graphStatusSkipped',
    interrupted: 'graphStatusInterrupted', unknown: 'graphStatusUnknown',
  }[state] ?? 'graphStatusUnknown';
  return t(opts.language, state === 'running' ? 'noLiveActivity' : key);
}

function compactTaskTelemetry(row, run, entity) {
  const children = Array.isArray(row.task?.children) ? row.task.children
    : Array.isArray(row.node?.children) ? row.node.children : [];
  return [
    Number.isFinite(entity.tokensIn) || Number.isFinite(entity.tokensOut)
      ? `${entity.tokensIn ?? '—'}/${entity.tokensOut ?? '—'}tok` : '',
    Number.isFinite(entity.turns) ? `${entity.turns}t` : '',
    Number.isFinite(entity.toolCalls) ? `${entity.toolCalls}tools` : '',
    Number.isFinite(entity.retries) && entity.retries > 0 ? `↻${entity.retries}` : '',
    children.length ? `↳${children.length}` : '',
    row.node && !isVirtualRun(run)
      ? `←${incoming(run, row.node.id).length}→${outgoing(run, row.node.id).length}`
      : '—',
  ].filter(Boolean).join(' · ');
}

export function renderAgentHistoryRail(canvas, rect, snapshot, ui, opts, hitboxes) {
  const { palette, language, motion, time } = opts;
  const geometry = agentHistoryLayout(rect, snapshot, ui);
  panel(canvas, rect, `${t(language, 'runs')} ${snapshot.runs.length}`, { palette, focused: ui.focus === 'runs' });
  const x = rect.x + 1;
  for (let row = 0; row < geometry.visible.length; row += 1) {
    const run = geometry.visible[row];
    const y = geometry.region.y + row * 2;
    const selected = geometry.offset + row === ui.runIndex;
    const stats = runStats(run);
    const color = isVirtualRun(run) ? palette.accent2 : statusColor(palette, run.status);
    const icon = isVirtualRun(run) ? '?' : (run.status === 'running' && motion ? '●' : statusIcon(run.status));
    const name = displayRunName(run, language);
    if (selected) canvas.fill(x, y, Math.max(0, rect.w - 3), 2, { bg: palette.selection, fg: palette.text });
    rich(canvas, x, y, rect.w - 3, [[`${selected ? '▸' : ' '} ${icon} `, { fg: color, bold: true }], [fit(name, Math.max(1, rect.w - 10)), { fg: selected ? palette.white : palette.text, bold: selected }]], palette, selected ? palette.selection : palette.panel);
    const barW = Math.max(3, rect.w - 17);
    rich(canvas, x + 2, y + 1, rect.w - 4, [[percentBar(stats.percentKnown ? stats.percent : 0, barW, { empty: '─' }), { fg: color, dim: !stats.percentKnown }], [stats.percentKnown ? ` ${stats.percent}%` : ' —', { fg: palette.faint }], [` · ${stats.done}/${stats.total}`, { fg: palette.dim }]], palette, selected ? palette.selection : palette.panel);
    hitboxes.runs.set(run.id, { x, y, w: rect.w - 3, h: 2 });
  }
  if (geometry.bar) { drawScrollbar(canvas, geometry.bar, palette); hitboxes.scrollbars.set('runs', geometry.bar); }
  return { viewportH: geometry.viewportH, contentH: geometry.contentH, offset: geometry.offset, maxScroll: geometry.maxScroll, bar: geometry.bar, region: geometry.region };
}

export function renderAgentsWorkspace(canvas, rect, snapshot, run, ui, opts, hitboxes) {
  const { palette, language, time, motion, freshness, buffers, graphLayout } = opts;
  const viewNow = opts.viewNow ?? opts.now;
  const graphRun = opts.graphRun ?? run;
  const filter = ui.graphFilter ?? 'all';
  const foldedStations = ui.foldedStationsByRun?.get(run?.id) ?? new Set();
  const scene = graphRun ? graphScene(graphRun, 'agent') : null;
  const criticalIds = opts.criticalIds;
  const overlay = scene ? buildGraphOverlay(scene, { selectedNodeId: ui.selectedNodeId, selectedTaskId: ui.selectedTaskId, graphFilter: filter, criticalIds, foldedStations }) : null;
  const contentW = Math.max(8, rect.w - 4);
  let layout = null;
  if (graphRun) {
    layout = !ui.graphFocus && graphLayout && graphLayoutMatches(graphLayout, graphRun, contentW, ui.folded ?? new Set(), { perspective: 'agent', foldedStations, scene })
      ? bindGraphLayout(graphLayout, graphRun, { perspective: 'agent', scene, overlay })
      : computeLayout(graphRun, contentW, { folded: ui.folded ?? new Set(), perspective: 'agent', foldedStations, scene });
  }
  const stats = run ? runStats(run) : null;
  const warningCount = warningCountOf(run);
  const badge = [warningCount ? t(language, 'warningsBadge', { count: warningCount }) : null,
    layout?.capped && !isVirtualRun(run) ? t(language, 'graphCapped', { count: layout.hiddenNodes }) : null,
    layout?.fallbackEdges ? t(language, 'graphFallbackWires', { count: layout.fallbackEdges }) : null,
    layout?.unroutedEdges ? t(language, 'graphUnroutedWires', { count: layout.unroutedEdges }) : null,
    layout?.hiddenStations ? t(language, 'graphCappedStations', { count: layout.hiddenStations }) : null,
    isVirtualRun(run) ? t(language, 'virtualGraphNodes', { nodes: run.nodes.length, members: run.virtual?.memberTaskIds?.length ?? run.virtual?.count ?? run.nodes.length }) : null,
    isVirtualRun(run) && run.virtual?.omittedNodes ? t(language, 'virtualGraphOmitted', { count: run.virtual.omittedNodes }) : null,
    isVirtualRun(run) && layout?.hiddenNodes ? t(language, 'virtualGraphHidden', { count: layout.hiddenNodes }) : null,
    scene ? `${scene.stations.length} · ${stats?.total ?? 0} · ${scene.handoffs.reduce((n, edge) => n + edge.count, 0)}` : null].filter(Boolean).join(' · ');
  panel(canvas, rect, t(language, 'agentPanelTitle'), { palette, focused: ui.focus === 'agents', badge });
  if (!layout || !scene) {
    return {
      layout: null, scroll: 0, maxScroll: 0, viewportH: Math.max(0, rect.h - 4), stationRects: new Map(),
      contentH: 0, bar: null, scene, overlay,
    };
  }
  const viewportH = Math.max(0, rect.h - 4);
  const maxScroll = Math.max(0, layout.height - viewportH);
  const scroll = scrollOffset(ui.agentScroll ?? ui.agentScrollTarget, maxScroll);
  const clip = { top: Math.max(0, scroll), bottom: Math.min(layout.height, scroll + viewportH) };
  const graphCanvas = graphCanvasFor(buffers, layout.width, layout.height, palette, clip);
  const connected = isActiveSnapshot(snapshot);
  const fresh = connected && !freshness?.stale;
  drawGraph(graphCanvas, layout, { time, motion, palette, selectedId: ui.selectedNodeId, folded: ui.folded, now: viewNow, connected, fresh, language, clip });
  for (const box of layout.boxes.values()) {
    if (box.y + box.h <= clip.top || box.y >= clip.bottom) continue;
    const station = box.station ?? scene.stations.find(item => item.key === box.stationKey);
    paintStationCell(graphCanvas, box, station, overlay.displayByStation.get(box.stationKey), {
      time, now: viewNow, motion, palette, selected: overlay.selectedStationKey === box.stationKey,
      folded: foldedStations.has(box.stationKey), connected, fresh, language,
      matchCount: overlay.matchCounts.get(box.stationKey),
      filtered: filter !== 'all' && (overlay.matchCounts.get(box.stationKey)?.matched ?? 0) === 0,
    });
  }
  if (filter !== 'all') {
    for (const box of layout.boxes.values()) {
      if (box.y + box.h <= clip.top || box.y >= clip.bottom) continue;
      if ((overlay.matchCounts.get(box.stationKey)?.matched ?? 0) > 0) continue;
      graphCanvas.fadeRect(box.x, box.y, box.w, box.h, 0.64, palette.bg);
    }
  }
  canvas.blit(graphCanvas, rect.x + 2, rect.y + 2 - scroll, { x: rect.x + 2, y: rect.y + 2, w: contentW, h: viewportH });
  const stationRects = new Map();
  for (const box of layout.boxes.values()) {
    const top = rect.y + 2 + box.y - scroll;
    const bottom = Math.min(rect.y + 2 + viewportH, top + box.h);
    const visibleTop = Math.max(rect.y + 2, top);
    if (bottom > visibleTop) {
      const station = box.station ?? scene.stations.find(item => item.key === box.stationKey);
      const displayed = overlay.displayByStation.get(box.stationKey);
      const nodeMember = displayed
        ? station?.members?.find(member => member.nodeId != null && (member.node === displayed || member.node?.id === displayed.id))
        : undefined;
      stationRects.set(box.stationKey, {
        x: rect.x + 2 + box.x, y: visibleTop, w: box.w, h: bottom - visibleTop,
        nodeId: nodeMember?.nodeId,
      });
    }
  }
  const selected = scene.stations.find(station => station.key === overlay.selectedStationKey);
  let context = isVirtualRun(run)
    ? [
      t(language, 'virtualGraphNodes', { nodes: run.nodes.length, members: run.virtual?.memberTaskIds?.length ?? run.virtual?.count ?? run.nodes.length }),
      run.virtual?.omittedNodes ? t(language, 'virtualGraphOmitted', { count: run.virtual.omittedNodes }) : null,
      layout?.hiddenNodes ? t(language, 'virtualGraphHidden', { count: layout.hiddenNodes }) : null,
    ].filter(Boolean).join(' · ')
    : t(language, 'edgesNodes', { edges: (run?.edges ?? []).length, nodes: stats?.total ?? 0 });
  const graphSummary = opts.graphSummary;
  if (ui.graphFocus && ui.selectedNodeId) {
    const focusNode = (run?.nodes ?? []).find(node => node.id === ui.graphFocus);
    context = t(language, 'graphFocusHint', { name: focusNode?.label ?? ui.graphFocus });
  } else if (filter === 'critical' && graphSummary?.critical?.labels?.length) {
    context = `${t(language, 'pathShort')}: ${graphSummary.critical.labels.join(' → ')}`;
  } else if (filter !== 'all') {
    const count = opts.filterCounts?.[filter] ?? 0;
    const label = filter === 'failed' ? statusLabel(language, 'failed')
      : filter === 'blocked' ? statusLabel(language, 'blocked') : statusLabel(language, 'running');
    context = `${t(language, 'switcherFilter')}: ${label} ${count}`;
  } else if (overlay?.selectedStationKey) {
    const taskCount = new Set((selected?.members ?? []).map(member => member.taskId).filter(Boolean)).size;
    context = t(language, 'graphStationTasksLine', {
      tasksLabel: `${taskCount} ${taskCount === 1 ? t(language, 'graphTaskUnit') : t(language, 'graphTaskUnits')}`,
      handoffs: (selected?.inCount ?? 0) + (selected?.outCount ?? 0),
    });
  }
  const separator = rect.y + rect.h - 3;
  if (separator > rect.y) {
    canvas.hline(rect.x + 1, separator, rect.w - 2, { fg: palette.border, bg: palette.panel });
    rich(canvas, rect.x + 2, separator + 1, rect.w - 4, [[context, { fg: selected ? palette.accent : palette.faint }]], palette, palette.panel);
  }
  const geometry = scrollGeometry({ y: rect.y + 2, trackHeight: viewportH, viewport: viewportH, content: layout.height, offset: scroll });
  const bar = geometry ? { x: rect.x + rect.w - 2, w: 1, ...geometry } : null;
  if (bar) { drawScrollbar(canvas, bar, palette); hitboxes.scrollbars.set('agents', bar); }
  for (const [key, value] of stationRects) hitboxes.stations.set(key, value);
  return {
    layout, scroll, maxScroll, viewportH, stationRects, contentH: layout.height, bar, scene, overlay,
    region: { x: rect.x + 1, y: rect.y + 1, w: Math.max(0, rect.w - 2), h: Math.max(0, viewportH) },
  };
}

export function renderAgentTasksPanel(canvas, rect, snapshot, run, ui, opts) {
  const { palette, language, time, motion, now, freshness } = opts;
  const connected = opts.connected ?? isActiveSnapshot(snapshot);
  const fresh = opts.fresh ?? (connected && !freshness?.stale);
  const roster = fullStationRoster(run);
  const selectedKey = selectedStationKey(roster.stations, ui);
  const filter = ui.graphFilter ?? 'all';
  const criticalIds = opts.criticalIds;
  const rows = selectedKey ? stationTaskRows(run, selectedKey, { selectedNodeId: ui.selectedNodeId, selectedTaskId: ui.selectedTaskId, graphFilter: filter, criticalIds }) : [];
  const title = selectedKey
    ? `${t(language, 'agentTasksTitle')} · ${stationName(roster.stations.find(station => station.key === selectedKey), language)}`
    : t(language, 'agentTasksTitle');
  panel(canvas, rect, title, { palette, focused: ui.focus === 'tasks' || ui.focus === 'agentTasks', badge: rows.length ? String(rows.length) : undefined });
  const layout = agentTaskListLayout(rect, rows, { scroll: ui.agentTasksScroll ?? ui.agentTasksScrollTarget, compact: false });
  if (!rows.length) {
    rich(canvas, rect.x + 2, rect.y + 2, rect.w - 4, [[t(language, 'agentTasksEmpty'), { fg: palette.faint, dim: true }]], palette, palette.panel);
    return { rows, layout, scroll: 0, maxScroll: 0, viewportH: layout.viewportRows, contentH: 0, bar: null, region: layout.region, stationKey: selectedKey };
  }
  for (let index = 0; index < layout.visible.length; index += 1) {
    const row = layout.visible[index];
    const y = layout.contentTop + index * layout.rowHeight;
    const entity = row.node ?? row.task ?? {};
    const state = entityState(entity, 'unknown');
    const selected = row.selected;
    const bg = selected ? palette.selection : palette.panel;
    if (selected) canvas.fill(layout.contentX, y, layout.contentW, layout.rowHeight, { bg, fg: palette.text });
    const info = row.node ?? row.task;
    const counts = progressCounts(snapshot, row.task, run);
    const progress = percentInfo(info, language, counts);
    const percent = progress.known ? progress.label : '—';
    const icon = nodeIcon(entity, time, motion && fresh);
    const label = row.task?.description ?? row.node?.label ?? row.node?.id ?? row.taskId ?? '—';
    const filterActive = (ui.graphFilter ?? 'all') !== 'all';
    rich(canvas, layout.contentX, y, layout.contentW, [
      [`${selected ? '▸' : ' '} ${filterActive && !row.matched ? '~' : ' '}${icon} `, { fg: statusColor(palette, state), bold: true }],
      [fit(label, Math.max(1, layout.contentW - 6 - textWidth(percent))), { fg: selected ? palette.white : palette.text, bold: selected }],
      [` ${percent}`, { fg: palette.faint }],
    ], palette, bg);
    const statusText = `${statusLabel(language, state)}${counts?.total > 0 ? ` ${counts.done}/${counts.total}` : ''}`;
    const barW = Math.max(2, layout.contentW - 2 - textWidth(statusText) - 1);
    rich(canvas, layout.contentX + 2, y + 1, layout.contentW - 2, [
      [fit(progress.known ? percentBar(progress.value, barW) : state === 'running' ? '━'.repeat(barW) : '─'.repeat(barW), barW), { fg: statusColor(palette, state), dim: !progress.known }],
      [` ${fit(statusText, Math.max(1, layout.contentW - 3 - barW))}`, { fg: palette.dim }],
    ], palette, bg);
    rich(canvas, layout.contentX + 2, y + 2, layout.contentW - 2, [[fit(activityText(row, { ...opts, language, connected, fresh }), layout.contentW - 2), { fg: isFailedState(state) ? palette.failed : palette.dim }]], palette, bg);
    if (layout.rowHeight >= 4) {
      const history = Array.isArray(entity.tokenRateHistory) ? entity.tokenRateHistory
        : Array.isArray(entity.tokenRate) ? entity.tokenRate : [];
      const rates = history.map(sample => Number.isFinite(sample) ? sample : sample?.rate).filter(Number.isFinite);
      const telemetry = [
        entity.model,
        Number.isFinite(entity.tokensIn) || Number.isFinite(entity.tokensOut) ? `${entity.tokensIn ?? '—'}/${entity.tokensOut ?? '—'} tok` : '',
        Number.isFinite(entity.turns) ? `${entity.turns}t` : '',
        Number.isFinite(entity.toolCalls) ? `${entity.toolCalls} tools` : '',
        Number.isFinite(entity.retries) && entity.retries > 0 ? `↻${entity.retries}` : '',
        rates.length ? sparkline(rates, 8) : '',
      ].filter(Boolean).join(' · ');
      rich(canvas, layout.contentX + 2, y + 3, layout.contentW - 2, [[fit(telemetry || '—', layout.contentW - 2), { fg: palette.faint }]], palette, bg);
    }
    if (layout.rowHeight >= 5) {
      const deps = row.node && !isVirtualRun(run) ? `←${incoming(run, row.node.id).length} →${outgoing(run, row.node.id).length}` : '—';
      const children = Array.isArray(row.task?.children) ? row.task.children : [];
      const done = children.filter(child => TERMINAL.has(child?.status ?? child?.state)).length;
      const failure = children.some(child => isFailedState(child?.status ?? child?.state)) ? ' ×' : '';
      rich(canvas, layout.contentX + 2, y + 4, layout.contentW - 2, [[fit(`${deps} · ${children.length ? `${done}/${children.length} subtasks${failure}` : '—'}`, layout.contentW - 2), { fg: palette.faint }]], palette, bg);
    }
  }
  if (layout.bar) drawScrollbar(canvas, layout.bar, palette);
  return { rows, layout, scroll: layout.offset, maxScroll: layout.maxScroll, viewportH: layout.viewportRows, contentH: rows.length, bar: layout.bar, region: layout.region, stationKey: selectedKey };
}

export function renderNarrowAgentRuns(canvas, rect, snapshot, ui, opts, hitboxes) {
  const { palette, language, motion, time } = opts;
  const runs = snapshot?.runs ?? [];
  const viewport = Math.max(0, rect.h - 2);
  const offset = scrollOffset(ui.runsScroll ?? ui.runsScrollTarget, Math.max(0, runs.length - viewport));
  const visible = runs.slice(offset, offset + viewport);
  const contentW = Math.max(1, rect.w - 3);
  panel(canvas, rect, `${t(language, 'runs')} ${runs.length}`, { palette, focused: ui.focus === 'runs' });
  for (let index = 0; index < visible.length; index += 1) {
    const run = visible[index];
    const y = rect.y + 1 + index;
    const selected = offset + index === ui.runIndex;
    const stats = runStats(run);
    const state = run?.status ?? 'unknown';
    const virtual = isVirtualRun(run);
    const color = virtual ? palette.accent2 : statusColor(palette, state);
    const icon = virtual ? ' ' : nodeIcon({ state }, time, motion);
    const percent = stats.percentKnown
      ? `${stats.percent}%`
      : t(language, 'runningCount', { count: stats?.counts?.running ?? 0 });
    const badge = virtual ? ` ${t(language, 'virtualRunBadge')}` : '';
    const separator = virtual ? 1 : 0;
    const prefix = `${selected ? '▸' : ' '} ${icon} `;
    const { text: nameText, gap } = fitAligned(prefix, displayRunName(run, language), `${badge}${virtual ? ' ' : ''}${percent}`, contentW);
    const bg = selected ? palette.selection : palette.panel;
    if (selected) canvas.fill(rect.x + 1, y, contentW, 1, { bg, fg: palette.text });
    const parts = [
      [prefix, { fg: color, bold: true }],
      [nameText, { fg: selected ? palette.white : palette.text, bold: selected }],
    ];
    if (virtual) parts.push([badge, { fg: palette.accent2, bold: true }]);
    parts.push([' '.repeat(gap + separator), { fg: palette.faint }], [percent, { fg: palette.faint }]);
    rich(canvas, rect.x + 1, y, contentW, parts, palette, bg);
    hitboxes.runs.set(run.id, { x: rect.x + 1, y, w: Math.max(1, rect.w - 3), h: 1 });
  }
  if (!runs.length && viewport > 0) {
    rich(canvas, rect.x + 2, rect.y + 1, Math.max(1, rect.w - 4), [[t(language, 'noWorkflow'), { fg: palette.faint }]], palette, palette.panel);
  }
  const bar = scrollGeometry({ y: rect.y + 1, trackHeight: viewport, viewport, content: runs.length, offset });
  if (bar) { bar.x = rect.x + rect.w - 2; bar.w = 1; drawScrollbar(canvas, bar, palette); }
  return { viewportH: viewport, contentH: runs.length, offset, maxScroll: Math.max(0, runs.length - viewport), bar, region: viewport ? { x: rect.x + 1, y: rect.y + 1, w: Math.max(0, rect.w - 2), h: viewport } : null };
}

export function renderNarrowAgentRoster(canvas, rect, run, ui, opts, hitboxes) {
  const { palette, language, motion, time, freshness } = opts;
  const snapshot = opts.snapshot ?? {};
  const roster = fullStationRoster(run);
  const stations = roster.stations;
  const geometry = agentRosterLayout(rect, stations, { scroll: ui.agentScroll ?? ui.agentScrollTarget });
  const selectedKey = selectedStationKey(stations, ui);
  const filter = ui.graphFilter ?? 'all';
  const criticalIds = opts.criticalIds ?? new Set();
  const active = isActiveSnapshot(snapshot);
  const fresh = active && !freshness?.stale;
  const faceTier = rect.w >= ROSTER_FULL_KAOMOJI_MIN_WIDTH ? 'full' : 'compact';
  const contentW = Math.max(1, rect.w - 3);
  panel(canvas, rect, t(language, 'agentPanelTitle'), { palette, focused: ui.focus === 'agents' });
  for (let index = 0; index < geometry.visible.length; index += 1) {
    const station = geometry.visible[index];
    const y = geometry.contentTop + index;
    const selected = station.key === selectedKey;
    const state = station.aggregateState ?? 'unknown';
    const { primary, subject, percentEntity } = stationPrimary(station);
    const percent = percentInfo(percentEntity, language, progressCounts(snapshot, subject, run));
    const percentText = percent.known ? percent.label : '—';
    const face = kaomojiFrame({ state, tier: faceTier, time, motion: motion && fresh, connected: active });
    const matched = filter === 'all' || station.members.some(member => stationMemberMatchesFilter(member, filter, criticalIds));
    const countLabel = t(language, station.members.length === 1 ? 'graphStationTaskCount' : 'graphStationTasksCount', { count: station.members.length });
    const taskLabel = primary?.label ?? primary?.description ?? subject?.description ?? t(language, 'notLinked');
    const prefix = `${selected ? '▸' : ' '} ${matched ? ' ' : '~'}${face} `;
    const suffix = `${statusIcon(state)} ${percentText}`;
    const middle = `${stationName(station, language)} ${statusLabel(language, state)} ${countLabel} · ${taskLabel}`;
    const { text: fitted, gap } = fitAligned(prefix, middle, suffix, contentW);
    const bg = selected ? palette.selection : palette.panel;
    if (selected) canvas.fill(rect.x + 1, y, contentW, 1, { bg, fg: palette.text });
    rich(canvas, rect.x + 1, y, contentW, [
      [prefix, { fg: statusColor(palette, state), bold: true }],
      [fitted, { fg: selected ? palette.white : palette.text, bold: selected }],
      [' '.repeat(gap), { fg: palette.faint }],
      [statusIcon(state), { fg: statusColor(palette, state) }],
      [` ${percentText}`, { fg: palette.faint }],
    ], palette, bg);
    hitboxes.stations.set(station.key, { x: rect.x + 1, y, w: Math.max(1, rect.w - 3), h: 1 });
  }
  if (geometry.bar) drawScrollbar(canvas, geometry.bar, palette);
  return { ...geometry, scroll: geometry.offset, maxScroll: geometry.maxScroll, viewportH: geometry.viewport, contentH: geometry.contentH, region: geometry.region };
}

export function renderNarrowAgentTasks(canvas, rect, run, snapshot, ui, opts) {
  const { palette, language, time, motion, freshness } = opts;
  const connected = opts.connected ?? isActiveSnapshot(snapshot);
  const fresh = opts.fresh ?? (connected && !freshness?.stale);
  const roster = fullStationRoster(run);
  const selectedKey = selectedStationKey(roster.stations, ui);
  const filter = ui.graphFilter ?? 'all';
  const criticalIds = opts.criticalIds ?? new Set();
  const rows = selectedKey ? stationTaskRows(run, selectedKey, { selectedNodeId: ui.selectedNodeId, selectedTaskId: ui.selectedTaskId, graphFilter: filter, criticalIds }) : [];
  const selectedStation = roster.stations.find(station => station.key === selectedKey);
  panel(canvas, rect, selectedStation ? `${t(language, 'agentTasksTitle')} · ${stationName(selectedStation, language)}` : t(language, 'agentTasksTitle'), { palette, focused: ui.focus === 'agentTasks' || ui.focus === 'tasks', badge: rows.length ? String(rows.length) : undefined });
  const geometry = agentTaskListLayout(rect, rows, { scroll: ui.agentTasksScroll ?? ui.agentTasksScrollTarget, compact: true });
  if (!rows.length && geometry.viewportRows > 0) {
    rich(canvas, rect.x + 2, rect.y + 1, Math.max(1, rect.w - 4), [[t(language, 'agentTasksEmpty'), { fg: palette.faint, dim: true }]], palette, palette.panel);
  }
  for (let index = 0; index < geometry.visible.length; index += 1) {
    const row = geometry.visible[index];
    const entity = row.node ?? row.task ?? {};
    const state = entityState(entity, 'unknown');
    const y = geometry.contentTop + index * 2;
    const progress = percentInfo(entity, language, progressCounts(snapshot, row.task, run));
    const percent = progress.known ? progress.label : '—';
    const label = row.task?.description ?? row.node?.label ?? row.taskId ?? '—';
    const selected = row.selected;
    const bg = selected ? palette.selection : palette.panel;
    if (selected) canvas.fill(geometry.contentX, y, geometry.contentW, 2, { bg, fg: palette.text });
    const icon = nodeIcon(entity, time, motion && fresh);
    const prefix = `${selected ? '▸' : ' '} ${row.matched ? ' ' : '~'}${icon} `;
    const { text: fitted, gap } = fitAligned(prefix, label, percent, geometry.contentW);
    rich(canvas, geometry.contentX, y, geometry.contentW, [
      [prefix, { fg: statusColor(palette, state), bold: true }],
      [fitted, { fg: selected ? palette.white : palette.text, bold: selected }],
      [' '.repeat(gap), { fg: palette.faint }],
      [percent, { fg: palette.faint }],
    ], palette, bg);
    const barW = Math.max(TASK_BAR_MIN_WIDTH, Math.min(TASK_BAR_MAX_WIDTH, Math.floor(geometry.contentW / 5)));
    const telemetry = compactTaskTelemetry(row, run, entity);
    const activity = activityText(row, { ...opts, language, now: opts.now, connected, fresh });
    const track = progress.known ? percentBar(progress.value, barW) : state === 'running' ? '━'.repeat(barW) : '─'.repeat(barW);
    const second = fit(`${statusLabel(language, state)} ${track} ${activity}${telemetry ? ` · ${telemetry}` : ''}`, Math.max(1, geometry.contentW - 2));
    rich(canvas, geometry.contentX + 2, y + 1, Math.max(1, geometry.contentW - 2), [[second, { fg: palette.dim }]], palette, bg);
  }
  if (geometry.bar) drawScrollbar(canvas, geometry.bar, palette);
  return { rows, layout: geometry, scroll: geometry.offset, maxScroll: geometry.maxScroll, viewportH: geometry.viewportRows, contentH: rows.length, bar: geometry.bar, region: geometry.region, stationKey: selectedKey };
}
