// Agent-layer cockpit painters: the wide RUNS rail, AGENTS workspace and
// AGENT TASKS inspector plus the compact narrow stack. This leaf deliberately
// depends only on the allowlisted pure view/graph helpers and shared frame
// primitives; render.mjs owns dispatch, chrome, and hitbox registration.
// 中文说明：宽屏 RUNS/AGENTS/AGENT TASKS 与窄屏布局共用纯视图辅助函数，保证站点身份、
// 选中态与标签宽窄一致；滚动条几何统一来自 scrollbarGeometry。
import { drawScrollbar, panel, pillForeground, rich } from './frame-primitives.mjs';
import {
  agentHistoryLayout, agentRosterLayout, agentRosterRowView, agentRosterState, agentRunRowView,
  agentTaskListLayout, agentTaskPanelState, agentTaskRowView, compactAge, isActiveSnapshot,
  renderGraphViewport, scrollOffset,
} from './render-view.mjs';
import {
  agentSelectionFlowPhase, agentSelectionFlows, agentSelectionRainbowColor, kaomojiFrame, nodeIcon,
  paintStationCell,
} from './graph-cells.mjs';
import { scrollbarGeometry } from './scroll.mjs';
import { statusColor, statusIcon } from './theme.mjs';
import { statusLabel, t } from './i18n.mjs';
import {
  TERMINAL, activitySummary, entityState, incoming, isFailedState, isVirtualRun, nodeActivity,
  outgoing,
} from './model.mjs';
import {
  charWidth, fit, percentBar, segments, sparkline, suspensionReasonLabel, width as textWidth,
} from './text.mjs';

const ROSTER_FULL_KAOMOJI_MIN_WIDTH = 72;
const TASK_BAR_MIN_WIDTH = 4;
const TASK_BAR_MAX_WIDTH = 12;

function fitAligned(prefix, middle, suffix, width) {
  const fixed = textWidth(prefix) + textWidth(suffix);
  const minGap = fixed < width ? 1 : 0;
  const room = Math.max(0, width - fixed - minGap);
  const text = fit(middle, room);
  const gap = Math.max(minGap, width - fixed - textWidth(text));
  return { text, gap };
}

// 中文说明：选中代理行铺逐格 7 彩背景；每个字符按所在格背景在黑白中取对比度更高者。
function richRainbow(canvas, x, y, width, parts, colorAt) {
  for (let offset = 0; offset < width; offset += 1) {
    canvas.put(x + offset, y, ' ', { bg: colorAt(offset) });
  }
  let cursor = x;
  let left = width;
  for (const item of parts) {
    if (left <= 0) break;
    const part = Array.isArray(item) ? { text: item[0], ...(item[1] ?? {}) } : item;
    const source = String(part.text ?? '');
    const shown = textWidth(source) > left ? fit(source, left) : source;
    let used = 0;
    for (const segment of segments(shown)) {
      const size = charWidth(segment);
      if (size === 0) continue;
      const bg = colorAt(cursor - x);
      canvas.put(cursor, y, segment, { fg: pillForeground(bg), bg, bold: Boolean(part.bold) });
      cursor += size;
      used += size;
    }
    left -= used;
    if (textWidth(source) > used) break;
  }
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
  if (state === 'suspended') {
    return suspensionReasonLabel(opts.language, entity.suspensionReason)
      ?? t(opts.language, 'noLiveActivity');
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

export function renderAgentHistoryRail(canvas, rect, snapshot, ui, opts) {
  const { palette, language, motion, time } = opts;
  const geometry = agentHistoryLayout(rect, snapshot, ui);
  panel(canvas, rect, `${t(language, 'runs')} ${snapshot.runs.length}`, { palette, focused: ui.focus === 'runs' });
  const x = rect.x + 1;
  const runRects = new Map();
  for (let row = 0; row < geometry.visible.length; row += 1) {
    const run = geometry.visible[row];
    const y = geometry.region.y + row * 2;
    const selected = geometry.offset + row === ui.runIndex;
    const rowView = agentRunRowView(run, { language });
    const color = rowView.virtual ? palette.accent2 : statusColor(palette, rowView.state);
    const icon = rowView.virtual ? '?' : (rowView.state === 'running' && motion ? '●' : statusIcon(rowView.state));
    if (selected) canvas.fill(x, y, Math.max(0, rect.w - 3), 2, { bg: palette.selection, fg: palette.text });
    rich(canvas, x, y, rect.w - 3, [[`${selected ? '▸' : ' '} ${icon} `, { fg: color, bold: true }], [fit(rowView.name, Math.max(1, rect.w - 10)), { fg: selected ? palette.white : palette.text, bold: selected }]], palette, selected ? palette.selection : palette.panel);
    const barW = Math.max(3, rect.w - 17);
    rich(canvas, x + 2, y + 1, rect.w - 4, [[percentBar(rowView.percentKnown ? rowView.percentValue : 0, barW, { empty: '─' }), { fg: color, dim: !rowView.percentKnown }], [rowView.percentKnown ? ` ${rowView.percentValue}%` : ' —', { fg: palette.faint }], [` · ${rowView.done}/${rowView.total}`, { fg: palette.dim }]], palette, selected ? palette.selection : palette.panel);
    runRects.set(run.id, { x, y, w: rect.w - 3, h: 2 });
  }
  if (geometry.bar) drawScrollbar(canvas, geometry.bar, palette);
  return {
    viewportH: geometry.viewportH, contentH: geometry.contentH, offset: geometry.offset,
    maxScroll: geometry.maxScroll, bar: geometry.bar, region: geometry.region, runRects,
  };
}

export function renderAgentsWorkspace(canvas, rect, snapshot, run, ui, opts) {
  const { palette, language, graphLayout, buffers, freshness } = opts;
  const viewNow = opts.viewNow ?? opts.now;
  const paintPanel = badge => {
    panel(canvas, rect, t(language, 'agentPanelTitle'), {
      palette, focused: ui.focus === 'agents', badge,
    });
  };
  const baseBadge = ({ scene, stats }) => (scene
    ? `${scene.stations.length} · ${stats?.total ?? 0} · ${scene.handoffs.reduce((n, edge) => n + edge.count, 0)}`
    : null);
  const paintCards = (graphCanvas, layout, {
    scene, overlay, filter, foldedStations, clipTop, clipBottom, connected, fresh, viewNow: now,
    time, motion, palette: cardPalette, language: cardLanguage,
  }) => {
    for (const box of layout.boxes.values()) {
      if (box.y + box.h <= clipTop || box.y >= clipBottom) continue;
      const station = box.station ?? scene.stations.find(item => item.key === box.stationKey);
      paintStationCell(graphCanvas, box, station, overlay.displayByStation.get(box.stationKey), {
        time, now, motion, palette: cardPalette, selected: overlay.selectedStationKey === box.stationKey,
        folded: foldedStations.has(box.stationKey), connected, fresh, language: cardLanguage,
        matchCount: overlay.matchCounts.get(box.stationKey),
        filtered: filter !== 'all' && (overlay.matchCounts.get(box.stationKey)?.matched ?? 0) === 0,
      });
    }
  };
  const collectRect = (box, visibleRect, { scene, overlay }) => {
    const station = box.station ?? scene.stations.find(item => item.key === box.stationKey);
    const displayed = overlay.displayByStation.get(box.stationKey);
    const nodeMember = displayed
      ? station?.members?.find(member => member.nodeId != null && (member.node === displayed || member.node?.id === displayed.id))
      : undefined;
    return [box.stationKey, { ...visibleRect, nodeId: nodeMember?.nodeId }];
  };
  const fadeBox = (box, context) => (context.overlay.matchCounts.get(box.stationKey)?.matched ?? 0) === 0;
  const result = renderGraphViewport(canvas, rect, {
    snapshot, run, ui, now: opts.now, viewNow, time: opts.time, motion: opts.motion,
    palette, language, graphLayout, buffers, perspective: 'agent', freshness,
    baseBadge, paintPanel, paintCards, fadeBox, collectRect,
  });
  if (!result.layout) return result;
  return {
    ...result,
    region: { x: rect.x + 1, y: rect.y + 1, w: Math.max(0, rect.w - 2), h: result.viewportH },
  };
}

export function renderAgentTasksPanel(canvas, rect, snapshot, run, ui, opts) {
  const { palette, language, time, motion, now, freshness } = opts;
  const connected = opts.connected ?? isActiveSnapshot(snapshot);
  const fresh = opts.fresh ?? (connected && !freshness?.stale);
  const { title, rows, selectedKey } = agentTaskPanelState(run, ui, {
    criticalIds: opts.criticalIds, language,
  });
  panel(canvas, rect, title, {
    palette, focused: ui.focus === 'tasks' || ui.focus === 'agentTasks',
    badge: rows.length ? String(rows.length) : undefined,
  });
  const layout = agentTaskListLayout(rect, rows, {
    scroll: ui.agentTasksScroll ?? ui.agentTasksScrollTarget, compact: false,
  });
  if (!rows.length) {
    rich(canvas, rect.x + 2, rect.y + 2, rect.w - 4, [[t(language, 'agentTasksEmpty'), { fg: palette.faint, dim: true }]], palette, palette.panel);
    return {
      rows, layout, scroll: 0, maxScroll: 0, viewportH: layout.viewportRows,
      contentH: 0, bar: null, region: layout.region, stationKey: selectedKey,
    };
  }
  for (let index = 0; index < layout.visible.length; index += 1) {
    const row = layout.visible[index];
    const y = layout.contentTop + index * layout.rowHeight;
    const rowView = agentTaskRowView(row, { snapshot, run, language });
    const { entity, state, progress, percent, label, selected } = rowView;
    const bg = selected ? palette.selection : palette.panel;
    if (selected) canvas.fill(layout.contentX, y, layout.contentW, layout.rowHeight, { bg, fg: palette.text });
    const counts = rowView.counts;
    const icon = nodeIcon(entity, time, motion && fresh);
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
  return {
    rows, layout, scroll: layout.offset, maxScroll: layout.maxScroll,
    viewportH: layout.viewportRows, contentH: rows.length, bar: layout.bar,
    region: layout.region, stationKey: selectedKey,
  };
}

export function renderNarrowAgentRuns(canvas, rect, snapshot, ui, opts) {
  const { palette, language, motion, time } = opts;
  const runs = snapshot?.runs ?? [];
  const viewport = Math.max(0, rect.h - 2);
  const offset = scrollOffset(ui.runsScroll ?? ui.runsScrollTarget, Math.max(0, runs.length - viewport));
  const visible = runs.slice(offset, offset + viewport);
  const contentW = Math.max(1, rect.w - 3);
  panel(canvas, rect, `${t(language, 'runs')} ${runs.length}`, { palette, focused: ui.focus === 'runs' });
  const runRects = new Map();
  for (let index = 0; index < visible.length; index += 1) {
    const run = visible[index];
    const y = rect.y + 1 + index;
    const selected = offset + index === ui.runIndex;
    const rowView = agentRunRowView(run, { language });
    const color = rowView.virtual ? palette.accent2 : statusColor(palette, rowView.state);
    const icon = rowView.virtual ? ' ' : nodeIcon({ state: rowView.state }, time, motion);
    const badge = rowView.badge ? ` ${rowView.badge}` : '';
    const separator = rowView.virtual ? 1 : 0;
    const prefix = `${selected ? '▸' : ' '} ${icon} `;
    const { text: nameText, gap } = fitAligned(prefix, rowView.name, `${badge}${rowView.virtual ? ' ' : ''}${rowView.percent}`, contentW);
    const bg = selected ? palette.selection : palette.panel;
    if (selected) canvas.fill(rect.x + 1, y, contentW, 1, { bg, fg: palette.text });
    const parts = [
      [prefix, { fg: color, bold: true }],
      [nameText, { fg: selected ? palette.white : palette.text, bold: selected }],
    ];
    if (rowView.virtual) parts.push([badge, { fg: palette.accent2, bold: true }]);
    parts.push([' '.repeat(gap + separator), { fg: palette.faint }], [rowView.percent, { fg: palette.faint }]);
    rich(canvas, rect.x + 1, y, contentW, parts, palette, bg);
    runRects.set(run.id, { x: rect.x + 1, y, w: Math.max(1, rect.w - 3), h: 1 });
  }
  if (!runs.length && viewport > 0) {
    rich(canvas, rect.x + 2, rect.y + 1, Math.max(1, rect.w - 4), [[t(language, 'noWorkflow'), { fg: palette.faint }]], palette, palette.panel);
  }
  const barGeometry = scrollbarGeometry({
    y: rect.y + 1, trackHeight: viewport, viewport, content: runs.length, offset,
  });
  const bar = barGeometry ? { x: rect.x + rect.w - 2, w: 1, ...barGeometry } : null;
  if (bar) drawScrollbar(canvas, bar, palette);
  return {
    viewportH: viewport, contentH: runs.length, offset, maxScroll: Math.max(0, runs.length - viewport),
    bar, region: viewport ? { x: rect.x + 1, y: rect.y + 1, w: Math.max(0, rect.w - 2), h: viewport } : null,
    runRects,
  };
}

export function renderNarrowAgentRoster(canvas, rect, run, ui, opts) {
  const { palette, language, motion, time, freshness } = opts;
  const snapshot = opts.snapshot ?? {};
  const { stations, selectedKey } = agentRosterState(run, ui);
  const geometry = agentRosterLayout(rect, stations, { scroll: ui.agentScroll ?? ui.agentScrollTarget });
  const filter = ui.graphFilter ?? 'all';
  const criticalIds = opts.criticalIds ?? new Set();
  const active = isActiveSnapshot(snapshot);
  const fresh = active && !freshness?.stale;
  const faceTier = rect.w >= ROSTER_FULL_KAOMOJI_MIN_WIDTH ? 'full' : 'compact';
  const contentW = Math.max(1, rect.w - 3);
  panel(canvas, rect, t(language, 'agentPanelTitle'), { palette, focused: ui.focus === 'agents' });
  const stationRects = new Map();
  for (let index = 0; index < geometry.visible.length; index += 1) {
    const station = geometry.visible[index];
    const y = geometry.contentTop + index;
    const selected = station.key === selectedKey;
    const rowView = agentRosterRowView(station, {
      snapshot, run, language, filter, criticalIds,
    });
    const { state, percentText, matched, countLabel, taskLabel, name, statusText } = rowView;
    const face = kaomojiFrame({ state, tier: faceTier, time, motion: motion && fresh, connected: active });
    const prefix = `${selected ? '▸' : ' '} ${matched ? ' ' : '~'}${face} `;
    const suffix = `${statusIcon(state)} ${percentText}`;
    const middle = `${name} ${statusText} ${countLabel} · ${taskLabel}`;
    const { text: fitted, gap } = fitAligned(prefix, middle, suffix, contentW);
    const parts = [
      [prefix, { fg: statusColor(palette, state), bold: true }],
      [fitted, { fg: selected ? palette.white : palette.text, bold: selected }],
      [' '.repeat(gap), { fg: palette.faint }],
      [statusIcon(state), { fg: statusColor(palette, state) }],
      [` ${percentText}`, { fg: palette.faint }],
    ];
    if (selected && agentSelectionFlows(state)) {
      const phase = agentSelectionFlowPhase(state, time, { motion: motion && fresh });
      richRainbow(canvas, rect.x + 1, y, contentW, parts, offset =>
        agentSelectionRainbowColor(offset, contentW, palette, { phase }));
    } else {
      const bg = selected ? palette.selection : palette.panel;
      if (selected) canvas.fill(rect.x + 1, y, contentW, 1, { bg, fg: palette.text });
      rich(canvas, rect.x + 1, y, contentW, parts, palette, bg);
    }
    stationRects.set(station.key, { x: rect.x + 1, y, w: Math.max(1, rect.w - 3), h: 1 });
  }
  if (geometry.bar) drawScrollbar(canvas, geometry.bar, palette);
  return {
    ...geometry, stationRects, scroll: geometry.offset, maxScroll: geometry.maxScroll,
    viewportH: geometry.viewport, contentH: geometry.contentH, region: geometry.region,
  };
}

export function renderNarrowAgentTasks(canvas, rect, run, snapshot, ui, opts) {
  const { palette, language, time, motion, freshness } = opts;
  const connected = opts.connected ?? isActiveSnapshot(snapshot);
  const fresh = opts.fresh ?? (connected && !freshness?.stale);
  const criticalIds = opts.criticalIds ?? new Set();
  const { title, rows, selectedKey } = agentTaskPanelState(run, ui, { criticalIds, language });
  panel(canvas, rect, title, {
    palette, focused: ui.focus === 'agentTasks' || ui.focus === 'tasks',
    badge: rows.length ? String(rows.length) : undefined,
  });
  const geometry = agentTaskListLayout(rect, rows, {
    scroll: ui.agentTasksScroll ?? ui.agentTasksScrollTarget, compact: true,
  });
  if (!rows.length && geometry.viewportRows > 0) {
    rich(canvas, rect.x + 2, rect.y + 1, Math.max(1, rect.w - 4), [[t(language, 'agentTasksEmpty'), { fg: palette.faint, dim: true }]], palette, palette.panel);
  }
  for (let index = 0; index < geometry.visible.length; index += 1) {
    const row = geometry.visible[index];
    const y = geometry.contentTop + index * 2;
    const rowView = agentTaskRowView(row, { snapshot, run, language });
    const { entity, state, progress, percent, label, selected } = rowView;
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
  return {
    rows, layout: geometry, scroll: geometry.offset, maxScroll: geometry.maxScroll,
    viewportH: geometry.viewportRows, contentH: rows.length, bar: geometry.bar,
    region: geometry.region, stationKey: selectedKey,
  };
}
