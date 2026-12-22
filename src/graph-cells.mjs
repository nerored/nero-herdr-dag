import { activitySummary, entityState, isBlockedState, isFailedState, nodeActivity, percentFor, TERMINAL, UNASSIGNED_KEY } from './model.mjs';
import { mix, pulse, statusColor, statusIcon } from './theme.mjs';
import { agentLabel, compactAge, fit, modelLabel, percentBar, sparkline, suspensionReasonLabel, width } from './text.mjs';
import { statusLabel, t } from './i18n.mjs';

// 中文说明：卡片高度按宽度与折叠档位固定（任务 7/5/3，站点 8/6/3）；颜文字/旋转器只在
// 有动画且连接新鲜时推进；进度扫光只用于 0<百分比<100。
export const KAOMOJI_TIERS = Object.freeze({ compact: 9, full: 14 });
const HANDOFF_STATUS_ORDER = Object.freeze(['failed', 'blocked', 'running', 'waiting', 'passed']);
const HANDOFF_STATUS_MARKERS = Object.freeze({
  failed: '×', blocked: '◌', running: '▼', waiting: '▽', passed: '✓',
});
export const STATION_RING_CYCLE_MS = 1600;

// 中文说明：选中工作站使用真正的 7 彩高亮彩虹色带（红橙黄绿青蓝紫），深色主题用亮色、浅色主题用更清晰的高饱和色。
const RAINBOW_DARK = Object.freeze(['#ff5f5f', '#ff9f43', '#ffe45c', '#4ade80', '#38bdf8', '#5b8cff', '#b06cff']);
const RAINBOW_LIGHT = Object.freeze(['#e02424', '#ea580c', '#ca8a04', '#16a34a', '#0891b2', '#2563eb', '#7c3aed']);
export function stationRainbowStops(palette) {
  return palette?.appearance === 'light' ? RAINBOW_LIGHT : RAINBOW_DARK;
}

// 中文说明：整圈边框共用一条绕周长的 7 彩循环渐变；pattern 沿 perimeter 顺时针流动。
export function stationRingColor(index, perimeter, palette, { phase = 0 } = {}) {
  const stops = stationRainbowStops(palette);
  if (!(perimeter > 0)) return stops[0];
  let position = ((index / perimeter) - phase) % 1;
  if (position < 0) position += 1;
  const scaled = position * stops.length;
  const left = Math.floor(scaled) % stops.length;
  const right = (left + 1) % stops.length;
  const frac = scaled - Math.floor(scaled);
  return mix(stops[left], stops[right], frac) || stops[left];
}

// 中文说明：选中工作站暂不铺任何额外背景色块，始终沿用普通面板底色（system 即透明终端底色）。
export function stationSelectionBg(palette) {
  return palette?.panel ?? '';
}

// 中文说明：窄屏选中代理行背景只为运行中（快）与等待中（慢）代理铺 7 彩流光；
// 已停止代理保持原来的扁平 selection 选中背景。
export const AGENT_SELECTION_FLOW_PERIOD_MS = Object.freeze({
  running: 1000,
  waiting: 3200,
});

export function agentSelectionFlowBucket(state) {
  if (state === 'running') return 'running';
  if (TERMINAL.has(state) || state === 'unknown') return 'stopped';
  return 'waiting';
}

export function agentSelectionFlows(state) {
  return agentSelectionFlowBucket(state) !== 'stopped';
}

export function agentSelectionFlowPhase(state, time = 0, { motion = true } = {}) {
  if (!motion) return 0;
  const period = AGENT_SELECTION_FLOW_PERIOD_MS[agentSelectionFlowBucket(state)];
  if (!(period > 0)) return 0;
  const safeTime = Number.isFinite(time) ? time : 0;
  return (((safeTime % period) + period) % period) / period;
}

// 中文说明：选中行背景沿整行铺开 7 彩循环渐变，随 phase 横向流动；与工作站环共用彩虹色带。
export function agentSelectionRainbowColor(index, span, palette, { phase = 0 } = {}) {
  return stationRingColor(index, span, palette, { phase });
}
export const KAOMOJI_INTERVAL_MS = Object.freeze({
  running: 300, waiting: 600, blocked: 600, failed: 300, completed: 480,
});
// 每态四帧，眼神或嘴形逐帧变化，动作字符（不同方向的笔/笔画、砖块纹理）也逐帧变化；等待表情的完整档只用 9 列，仍补齐到 14 列以对齐代理名。
export const KAOMOJI_FRAMES = Object.freeze({
  running: Object.freeze({
    compact: ['(๑•̀ω•́๑)✎_', '(๑•̀o•́๑)✐~', '(๑•̀_•́๑)✏=', '(๑•̀д•́๑)✒✧'],
    full: ['(๑•̀ω•́๑)✎_', '(๑•̀o•́๑)✐_~', '(๑•̀_•́๑)✏_=', '(๑•̀д•́๑)✒_~✧'],
  }),
  waiting: Object.freeze({
    compact: ['(←_←)', '(•_•)', '(→_→)', '(-ω-)'],
    full: ['(。←_←。)', '(。•_•。)', '(。→_→。)', '(。-ω-。)'],
  }),
  blocked: Object.freeze({
    compact: ['(；¬_¬)▥', '(；>_<)▦', '(；T_T)▧', '(；-_-)▨'],
    full: ['(；¬_¬)つ ▥', '(；>_<)つ▦', '(；T_T)つ ▧', '(；-_-)つ  ▨'],
  }),
  failed: Object.freeze({
    compact: ['(╯°□°)╯', '(ノ°Д°)ノ', '(╯>Д<)╯︵', '(つT_T)つ'],
    full: ['(╯°□°)╯ ┬─┬', '(ノ°Д°)ノ ┬─┬', '(╯>Д<)╯︵┻━┻', '(つT_T)つ  ┴─┴'],
  }),
  completed: Object.freeze({
    compact: ['(๑˃ᴗ˂)و', '(๑^▽^)ﾉ', '(๑>▽<)✧', '(๑^‿^)و'],
    full: ['ヽ(๑˃ᴗ˂)ノ', 'ヽ(๑^▽^)ノ✧', 'ヽ(๑>▽<)ノ✧✧', 'ヽ(๑^‿^)ノ✧'],
  }),
});

export function taskCardHeight(boxWidth, folded) { return folded ? 3 : (boxWidth >= 22 ? 7 : 5); }
export function stationCardHeight(boxWidth, folded) { return folded ? 3 : (boxWidth >= 18 ? 8 : 6); }

export function spinnerFrame(time = 0) { return ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'][Math.floor(time / 90) % 10]; }
export function nodeIcon(node, time = 0, motion = true) {
  const state = typeof node === 'string' ? node : entityState(node, 'unknown');
  return state === 'running' && motion ? spinnerFrame(time) : statusIcon(state);
}

export function kaomojiStateFor(state) {
  if (isFailedState(state)) return 'failed';
  if (state === 'running') return 'running';
  if (state === 'suspended') return 'waiting';
  if (state === 'completed' || state === 'skipped') return 'completed';
  if (state === 'cancelled' || state === 'interrupted') return 'blocked';
  if (isBlockedState(state)) return 'blocked';
  return 'waiting';
}

export function kaomojiFrame({ state = 'unknown', tier = 'compact', time = 0, motion = true, connected = true } = {}) {
  const chosenTier = tier === 'full' ? 'full' : 'compact';
  const resolved = kaomojiStateFor(state);
  const frames = KAOMOJI_FRAMES[resolved];
  const interval = KAOMOJI_INTERVAL_MS[resolved];
  const index = motion && connected ? Math.floor(Number(time) / interval) % frames[chosenTier].length : 0;
  const frame = frames[chosenTier][index];
  return frame + ' '.repeat(Math.max(0, KAOMOJI_TIERS[chosenTier] - width(frame)));
}

function stateOf(node) { return entityState(node, 'unknown'); }
function paletteOf(options) { return options.palette ?? {}; }
function animating(options) { return options.motion !== false && options.connected !== false && options.fresh !== false; }
function nodePercent(node) { return percentFor(node); }
function percentText(node) { const value = nodePercent(node); return value === undefined ? '—' : `${Math.round(value)}%`; }
function statusBg(options, selected) { return selected ? paletteOf(options).selection : paletteOf(options).panel; }
function stationBg(options, selected) {
  return selected ? stationSelectionBg(paletteOf(options)) : statusBg(options, false);
}

function completionEvidence(node, options) {
  const parts = [t(options.language, 'evidenceCaptured')];
  const completed = Date.parse(node?.completedAt ?? '');
  if (Number.isFinite(completed) && Number.isFinite(options.now)) {
    parts.push(t(options.language, 'ago', { time: compactAge(Math.max(0, options.now - completed), options.language) }));
  }
  return parts.join(' · ');
}

function activityLine(node, options) {
  const state = stateOf(node);
  if (state === 'running' && options.connected !== false && options.fresh !== false) {
    const live = activitySummary(nodeActivity(node), { now: options.now, language: options.language });
    if (live) return { text: `${live.stalled ? '! ' : ''}${live.mark} ${live.label}`, color: live.stalled ? paletteOf(options).warn : paletteOf(options).dim };
  }
  if (isFailedState(state)) {
    const error = typeof node?.error === 'string' ? node.error.trim() : '';
    return { text: error || t(options.language, 'failed'), color: paletteOf(options).failed };
  }
  if (state === 'completed') {
    return { text: completionEvidence(node, options), color: paletteOf(options).dim };
  }
  if (state === 'suspended') {
    return {
      text: suspensionReasonLabel(options.language, node?.suspensionReason) ?? t(options.language, 'noLiveActivity'),
      color: paletteOf(options).dim,
    };
  }
  const key = {
    blocked: 'waitingDependencies', paused: 'waitingDependencies', pending: 'queued', scheduled: 'queued',
    cancelled: 'graphStatusCancelled', skipped: 'graphStatusSkipped', interrupted: 'graphStatusInterrupted', unknown: 'graphStatusUnknown',
  }[state] ?? 'graphStatusUnknown';
  const fallback = state === 'running' ? t(options.language, 'noLiveActivity') : t(options.language, key);
  return { text: fallback, color: paletteOf(options).dim };
}

function progressLine(node, options, innerWidth) {
  const value = nodePercent(node);
  if (value === undefined) return '─'.repeat(Math.max(0, innerWidth));
  const bar = percentBar(value, innerWidth);
  if (animating(options) && value > 0 && value < 100 && innerWidth > 1) {
    const shift = Math.floor((options.time ?? 0) / 180) % innerWidth;
    return bar.slice(0, shift) + '▓' + bar.slice(shift + 1);
  }
  return bar;
}

function writeRow(canvas, box, row, text, options = {}) {
  const inner = Math.max(0, box.w - 2);
  canvas.put(box.x + 1, box.y + row, fit(text, inner, true), { fg: options.fg, bg: options.bg });
}

function border(canvas, box, color, selected, options, animate = false) {
  const animated = animate && animating(options);
  canvas.box(box.x, box.y, box.w, box.h, { border: animated ? pulse(color, (options.time ?? 0) / 360) : color, bg: statusBg(options, selected), double: selected });
}

// 中文说明：选中工作站使用加粗的重线单线彩虹环，整圈高亮多色渐变，与连线高光色系区分。
function paintStationRing(canvas, box, options) {
  const palette = paletteOf(options);
  const { x, y, w, h } = box;
  if (w < 1 || h < 1) return;
  const bg = stationBg(options, true);
  canvas.fill(x, y, w, h, { bg, fg: palette.text });
  if (w < 2 || h < 2) return;
  const perimeter = 2 * (w + h) - 4;
  const phase = animating(options) ? (options.time ?? 0) / STATION_RING_CYCLE_MS : 0;
  const put = (px, py, ch, index) => canvas.put(px, py, ch, {
    fg: stationRingColor(index, perimeter, palette, { phase }), bg, bold: true,
  });
  let index = 0;
  for (let dx = 0; dx < w; dx += 1, index += 1) {
    put(x + dx, y, dx === 0 ? '┏' : dx === w - 1 ? '┓' : '━', index);
  }
  for (let dy = 1; dy < h; dy += 1, index += 1) {
    put(x + w - 1, y + dy, dy === h - 1 ? '┛' : '┃', index);
  }
  for (let dx = w - 2; dx >= 0; dx -= 1, index += 1) {
    put(x + dx, y + h - 1, dx === 0 ? '┗' : '━', index);
  }
  for (let dy = h - 2; dy >= 1; dy -= 1, index += 1) {
    put(x, y + dy, '┃', index);
  }
}

export function paintTaskCell(canvas, box, node, options = {}) {
  const palette = paletteOf(options); const state = stateOf(node); const selected = Boolean(options.selected);
  border(canvas, box, selected ? palette.borderHot : statusColor(palette, state), selected, options, state === 'running');
  const marker = selected ? '▶' : ' ';
  const caret = options.folded ? '▸' : '▾';
  const spinner = nodeIcon(node, options.time, animating(options));
  const filtered = options.filtered ? '~' : ' ';
  const titleRoom = Math.max(1, box.w - 2);
  const prefix = `${marker}${filtered}${caret}${spinner} `;
  const percent = percentText(node);
  const labelRoom = Math.max(0, titleRoom - width(prefix) - width(percent) - 1);
  const label = fit(node?.label ?? node?.taskId ?? t(options.language, 'notLinked'), labelRoom);
  const title = `${prefix}${label}${' '.repeat(Math.max(1, titleRoom - width(prefix) - width(label) - width(percent)))}${percent}`;
  writeRow(canvas, box, 1, width(title) > titleRoom ? `${prefix.slice(0, Math.max(0, titleRoom - width(percent)))}${percent}` : title, { fg: palette.text, bg: statusBg(options, selected) });
  if (box.h > 3) writeRow(canvas, box, 2, progressLine(node, options, titleRoom), { fg: palette.accent2, bg: statusBg(options, selected) });
  const activity = activityLine(node, options);
  if (box.h > 3) writeRow(canvas, box, 3, activity.text, { fg: activity.color, bg: statusBg(options, selected) });
  if (box.h > 6) {
    const identity = [agentLabel(node, options.language), modelLabel(node, options.language).split('/').pop(), node.retries > 0 ? `↻${node.retries}` : ''].filter(Boolean).join(' · ');
    const evidence = node.children?.length ? ` ↳ ${node.children.length}` : '';
    const metrics = [];
    const rates = Array.isArray(node.tokenRateHistory) ? node.tokenRateHistory.map(sample => Number.isFinite(sample) ? sample : sample?.rate).filter(Number.isFinite)
      : Array.isArray(node.tokenRate) ? node.tokenRate.map(sample => Number.isFinite(sample) ? sample : sample?.rate).filter(Number.isFinite)
        : Number.isFinite(node.tokenRate) ? [node.tokenRate] : [];
    if (rates.length) metrics.push(sparkline(rates, 8));
    if (Number.isFinite(node.tokensIn) || Number.isFinite(node.tokensOut)) metrics.push(`${node.tokensIn ?? '—'}/${node.tokensOut ?? '—'} tok`);
    if (Number.isFinite(node.turns)) metrics.push(`${node.turns}t`);
    if (Number.isFinite(node.toolCalls)) metrics.push(`${node.toolCalls}⚙`);
    if (node.retries > 0) metrics.push(`↻${node.retries}`);
    writeRow(canvas, box, 4, identity || node.taskId || t(options.language, 'notLinked'), { fg: palette.dim, bg: statusBg(options, selected) });
    writeRow(canvas, box, 5, `${metrics.join(' · ') || node.taskId || t(options.language, 'notLinked')}${evidence}`, { fg: palette.faint, bg: statusBg(options, selected) });
  }
  return canvas;
}

export function paintStationCell(canvas, box, station, displayedNode, options = {}) {
  const palette = paletteOf(options); const state = station?.aggregateState ?? 'unknown'; const selected = Boolean(options.selected);
  const full = box.w >= 28; const tier = full ? 'full' : 'compact';
  const face = kaomojiFrame({ state, tier, time: options.time, motion: animating(options), connected: true });
  const anyRunning = station?.members?.some(member => stateOf(member?.node ?? member?.task) === 'running');
  if (selected) paintStationRing(canvas, box, options);
  else border(canvas, box, statusColor(palette, state), false, options, anyRunning);
  const name = station?.key === UNASSIGNED_KEY ? `? ${t(options.language, 'graphUnassignedAgent')}` : `@${station?.agent ?? t(options.language, 'graphUnassignedAgent')}`;
  const nameplateRoom = Math.max(1, box.w - 6);
  const compactFace = kaomojiFrame({ state, tier: 'compact', time: options.time, motion: animating(options), connected: true });
  const faceText = width(face) + 1 <= nameplateRoom ? face
    : width(compactFace) + 1 <= nameplateRoom ? compactFace : '';
  const nameRoom = Math.max(0, nameplateRoom - width(faceText) - (faceText && name ? 1 : 0));
  const nameText = fit(name, nameRoom);
  canvas.put(box.x + 2, box.y, fit(`${faceText}${faceText && nameText ? ' ' : ''}${nameText}`, nameplateRoom), { fg: statusColor(palette, state), bg: stationBg(options, selected), bold: true });
  const inner = Math.max(1, box.w - 2); const node = displayedNode ?? station?.primaryNode?.node ?? station?.primaryNode?.task; const count = station?.members?.length ?? 0;
  const compactPrefix = `${selected ? '▶' : ' '}${options.filtered ? '~' : ' '}▸ ${nodeIcon({ state }, options.time, animating(options))} `;
  const compactPercent = percentText(node);
  const compactLabelRoom = Math.max(0, inner - width(compactPrefix) - width(compactPercent) - 1);
  const compactLabel = fit(node?.label ?? node?.description ?? t(options.language, 'notLinked'), compactLabelRoom);
  const matched = options.matchCount;
  if (box.h <= 3) {
    const matchBadge = matched && (options.filtered || matched.matched !== matched.total) ? `${matched.matched}/${matched.total}` : '';
    const suffix = `${compactPercent}${matchBadge ? ` ${matchBadge}` : ''}${count > 1 ? ` +${count - 1}` : ''}`;
    const prefixRoom = Math.max(0, inner - width(suffix));
    const left = fit(`${compactPrefix}${compactLabel}`, prefixRoom, true);
    writeRow(canvas, box, 1, `${left}${suffix}`, { fg: palette.text, bg: stationBg(options, selected) });
    return canvas;
  }
  const taskCount = matched ? (matched.matched === 1 && matched.total === 1 ? t(options.language, 'graphStationTaskCount') : t(options.language, 'graphStationTasksCount', { count: matched.matched === matched.total ? matched.total : `${matched.matched}/${matched.total}` })) : (count === 1 ? t(options.language, 'graphStationTaskCount') : t(options.language, 'graphStationTasksCount', { count }));
  // 中文说明：失败站首行直接给出失败数/总数与失败成员名，避免“失败 6 个任务”被读成“失败了 6 个任务”。
  const members = station?.members ?? [];
  const failedEntities = members
    .map(member => member?.node ?? member?.task)
    .filter(entity => entity && isFailedState(stateOf(entity)));
  const failedCount = station?.triage?.failed ?? failedEntities.length;
  const failedName = failedEntities[0]?.label ?? failedEntities[0]?.description ?? failedEntities[0]?.id ?? '';
  const failedRatio = `${failedCount}/${matched?.total ?? count}`;
  const failedDetail = failedCount > 0 ? `${failedRatio}${failedName ? ` · ${failedName}` : ''}` : '';
  writeRow(canvas, box, 1, `${selected ? '▶' : ' '} ${nodeIcon({ state }, options.time, animating(options))} ${statusLabel(options.language, state)} ${options.filtered ? '~' : ''}${failedDetail || taskCount}`, { fg: statusColor(palette, state), bg: stationBg(options, selected) });
  const member = station?.members?.[0]?.node ?? station?.members?.[0]?.task; const evidence = member ? [member.category ?? member.task?.planRole, member.model && member.model.split('/').pop()].filter(Boolean).join(' · ') : '';
  writeRow(canvas, box, 2, `⌂ ${evidence || t(options.language, 'graphNoAgentRecorded')}`, { fg: palette.dim, bg: stationBg(options, selected) });
  const displayedState = stateOf(node);
  const tag = displayedState === 'running'
    ? (options.connected !== false && options.fresh !== false ? t(options.language, 'graphTaskNow') : t(options.language, 'graphTaskSeen'))
    : TERMINAL.has(displayedState) ? t(options.language, 'graphTaskLast') : t(options.language, 'graphTaskWait');
  const monitorLabel = node?.label ?? node?.description ?? t(options.language, 'notLinked');
  const monitorPrefix = `${tag} ${nodeIcon(node, options.time, animating(options))} `;
  const monitorPercent = percentText(node);
  const monitorLabelRoom = Math.max(0, inner - width(monitorPrefix) - width(monitorPercent) - 1);
  const leftBase = `${monitorPrefix}${fit(monitorLabel, monitorLabelRoom)}`;
  const monitorText = `${fit(leftBase, Math.max(0, inner - width(monitorPercent)))}${' '.repeat(Math.max(0, inner - width(leftBase) - width(monitorPercent)))}${monitorPercent}`;
  writeRow(canvas, box, 3, monitorText, { fg: palette.text, bg: stationBg(options, selected) });
  if (box.h >= 8) writeRow(canvas, box, 4, progressLine(node, options, inner), { fg: palette.accent2, bg: stationBg(options, selected) });
  if (box.h >= 8) { const activity = activityLine(node, options); writeRow(canvas, box, 5, activity.text, { fg: activity.color, bg: stationBg(options, selected) }); }
  const secondary = count > 1 ? `+${count - 1}` : '';
  const handoffTotal = (station?.outCount ?? 0) + (station?.inCount ?? 0) + (station?.internalEdgeCount ?? 0);
  const internalFailed = station?.internalFailedCount ?? 0;
  const internalFailure = internalFailed > 0 ? `(×${internalFailed})` : '';
  const telemetry = [
    Number.isFinite(node?.tokensIn) || Number.isFinite(node?.tokensOut) ? `${node?.tokensIn ?? '—'}/${node?.tokensOut ?? '—'} tok` : '',
    Number.isFinite(node?.turns) ? `${node.turns}t` : '',
    Number.isFinite(node?.toolCalls) ? `${node.toolCalls}⚙` : '',
    node?.taskId ?? (node?.description !== undefined ? node?.id : '') ?? '',
  ].filter(Boolean).join(' · ') || t(options.language, 'notLinked');
  let bottom = secondary || (handoffTotal > 0 ? `${t(options.language, 'graphStationHandoffCounts', { out: station.outCount ?? 0, in: station.inCount ?? 0 })}${station.internalEdgeCount ? ` · ${station.internalEdgeCount}↔${internalFailure}` : ''}` : telemetry);
  // 中文说明：多任务站底部原只显示 +N；站内边存在失败时补上 ↔总数(×失败数)，让站内失败可见。
  if (secondary && internalFailed > 0 && (station?.internalEdgeCount ?? 0) > 0) bottom += ` · ↔${station.internalEdgeCount}${internalFailure}`;
  // 中文说明：选中工作站时，在有空间的情况下追加混合交接的分状态计数。
  if (selected && station?.mixedHandoff) {
    const summary = HANDOFF_STATUS_ORDER
      .filter(status => (station.handoffStatusCounts?.[status] ?? 0) > 0)
      .map(status => `${HANDOFF_STATUS_MARKERS[status]}${station.handoffStatusCounts[status]}`)
      .join(' ');
    if (summary && width(bottom + ' · ' + summary) <= inner) bottom += ` · ${summary}`;
  }
  if (box.h >= 8) writeRow(canvas, box, 6, bottom, { fg: palette.faint, bg: stationBg(options, selected) });
  if (box.h === 6) {
    const activity = activityLine(node, options); writeRow(canvas, box, 4, activity.text, { fg: activity.color, bg: stationBg(options, selected) });
  }
  return canvas;
}
