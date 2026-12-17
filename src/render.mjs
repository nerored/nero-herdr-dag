import { Canvas } from './canvas.mjs';
import {
  createFrameBuffers, detailLine, detailSection, drawScrollbar,
  metricValue, panel, panelFrame, pill, rich, scratchCanvas,
} from './frame-primitives.mjs';
import { renderFooter, renderHeader } from './render-chrome.mjs';
import { renderDuty, renderNarrowDuty } from './render-duty.mjs';
import {
  invalidateOverlayHitboxes, renderHelp, renderPalette, renderSettingsMenu, renderSwitcher, renderTour,
} from './render-overlays.mjs';
import {
  drawIndeterminateBar, renderEmptyState, sourceHealthSection, sourceSection,
} from './render-panels.mjs';
import { runSummarySection } from './render-summary.mjs';
import { nodeSubject, renderSubjectBody, taskSubject } from './render-subject.mjs';
import {
  FOOTER_H, HEADER_H, agentDashboardLayout, dashboardLayout, detailsSubjectKey, displayRunName,
  finalizeSections, graphFilterContext, isActiveSnapshot, navTasks, percentInfo,
  progressCounts, renderGraphViewport, resolveSelection, runColor, runListLayout, scrollOffset,
  selectionResolutionFor, snapshotFreshness, summaryTime, taskListLayout,
} from './render-view.mjs';
import { nodeScrollTarget, spinnerFrame } from './graph.mjs';
import {
  renderAgentHistoryRail, renderAgentsWorkspace, renderAgentTasksPanel,
  renderNarrowAgentRuns, renderNarrowAgentRoster, renderNarrowAgentTasks,
} from './render-agent.mjs';
import { statusLabel, t } from './i18n.mjs';
import {
  activitySummary, elapsedLabel, incoming, isActiveRun, nodeActivity, nodeForTask, nodeMap, outgoing,
  runStats, isVirtualRun,
} from './model.mjs';
import { scrollbarGeometry } from './scroll.mjs';
import { contrastRatio, statusColor, statusIcon } from './theme.mjs';
import { clamp, percentBar, width as textWidth, wrap } from './text.mjs';

// renderApp's canonical input is the view model built by view-model.mjs. The
// direct (snapshot, ui, options) form stays available for embedders and frame
// fixtures: it wraps the same pair in a bare model, never a second paint path.
const isViewModel = value => Boolean(value && typeof value === 'object' &&
  value.ui && Object.hasOwn(value, 'snapshot') && Object.hasOwn(value, 'frame'));


function renderSidebar(canvas, rect, snapshot, ui, { time, now, palette, motion, language }) {
  const x = rect.x + 1;
  const w = rect.w - 2;
  const bottom = rect.y + rect.h - 1;
  let y = rect.y + 1;
  const runs = snapshot.runs;
  const runGeometry = runListLayout(rect, snapshot);
  const runOffset = scrollOffset(ui.runsScroll, runGeometry.maxScroll);
  const runEntries = runs.slice(runOffset, runOffset + runGeometry.viewportH);
  const runBarGeometry = scrollbarGeometry({
    y: runGeometry.runsY,
    trackHeight: runGeometry.viewportH * 2,
    viewport: runGeometry.viewportH,
    content: runs.length,
    offset: runOffset,
    unitHeight: 2,
  });
  const runBar = runBarGeometry ? { x: rect.x + rect.w - 2, w: 1, ...runBarGeometry } : null;
  const runScroll = {
    viewportH: runGeometry.viewportH,
    contentH: runs.length,
    offset: runOffset,
    maxScroll: runGeometry.maxScroll,
    bar: runBar,
    region: runGeometry.maxScroll > 0 && runGeometry.viewportH > 0
      ? { x: rect.x + 1, y: runGeometry.runsY, w: Math.max(1, rect.w - 2), h: runGeometry.viewportH * 2 }
      : null,
  };
  rich(canvas, x, y, w, [
    [t(language, 'runs'), { fg: palette.accent2, bold: true }],
    [`  ${runs.length}`, { fg: palette.faint }],
  ], palette, palette.panel);
  y = runGeometry.runsY;
  const runRects = new Map();
  for (let row = 0; row < runEntries.length; row++) {
    const index = runOffset + row;
    const run = runEntries[row];
    const selected = index === ui.runIndex;
    const virtual = isVirtualRun(run);
    if (selected) canvas.fill(x, y, w, 2, { bg: palette.selection, fg: palette.text });
    const bg = selected ? palette.selection : palette.panel;
    const icon = virtual ? ' ' : (isActiveRun(run) && motion ? spinnerFrame(time) : statusIcon(run.status === 'failed' ? 'failed' : run.status === 'completed' ? 'completed' : run.status));
    const stats = runStats(run);
    const color = virtual ? palette.accent2 : runColor(run, palette);
    rich(canvas, x, y, w, [
      [`${selected ? '▸' : ' '} `, { fg: selected ? palette.accent : palette.faint, bold: selected }],
      [`${icon} `, { fg: color, bold: true }],
      [displayRunName(run, language), { fg: selected ? palette.white : palette.text, bold: selected }],
      ...(virtual ? [[` · ${t(language, 'virtualRunBadge')}`, { fg: palette.accent2, bold: true }]] : []),
    ], palette, bg);
    const barWidth = Math.max(4, w - 16);
    const bar = stats.percentKnown ? percentBar(stats.percent, barWidth, { empty: '─' }) : '─'.repeat(barWidth);
    const attention = [];
    if (!virtual) {
      if (stats.counts.failed) attention.push([` ×${stats.counts.failed}`, { fg: palette.failed, bold: true }]);
      if (stats.counts.blocked) attention.push([` ◌${stats.counts.blocked}`, { fg: palette.blocked, bold: true }]);
    }
    if (!attention.length) attention.push([` · ${stats.done}/${stats.total}`, { fg: palette.dim }]);
    rich(canvas, x + 2, y + 1, w - 2, [
      [bar, { fg: color, dim: !selected }],
      [stats.percentKnown ? ` ${stats.percent}%` : ' —', { fg: selected ? palette.accent : palette.faint }],
      ...attention,
    ], palette, bg);
    runRects.set(run.id, { x, y, w, h: 2 });
    y += 2;
  }
  if (runGeometry.viewportH < runs.length) {
    const below = runs.length - runOffset - runEntries.length;
    const count = below || runOffset;
    if (y < rect.y + runGeometry.runHeight) {
      rich(canvas, x, y, w, [[t(language, 'more', { count }), { fg: palette.faint, dim: true }]], palette, palette.panel);
    }
    y++;
  }
  if (runBar) drawScrollbar(canvas, runBar, palette);
  y = runGeometry.blockBottom;
  const taskGeometry = taskListLayout(rect, snapshot, ui);
  if (!taskGeometry) {
    return {
      runs: runScroll, runRects, tasksToggle: null, region: null,
      viewportH: 0, contentH: 0, offset: 0, maxScroll: 0, bar: null,
    };
  }
  const { tasks, tasksY, taskRows, contentH, maxScroll, offset, visible, bar, contentW } = taskGeometry;
  rich(canvas, taskGeometry.x, tasksY - 1, taskGeometry.w, [
    [t(language, 'tasks'), { fg: palette.accent2, bold: true }],
    [`  ${taskGeometry.scopeCount}`, { fg: palette.faint }],
    [` · ${taskGeometry.scope === 'unattached' ? t(language, 'taskScopeUnattached') : taskGeometry.scope === 'all' ? t(language, 'taskScopeAll') : t(language, 'taskScopeRun')}`, { fg: palette.faint }],
    ...(taskGeometry.completedCollapsed && taskGeometry.completedCount
      ? [[` · ✓${taskGeometry.completedCount}`, { fg: palette.completed }]]
      : []),
  ], palette, palette.panel);
  const tasksToggle = { x: taskGeometry.x, y: tasksY - 1, w: taskGeometry.w, h: 1 };
  y = tasksY;
  for (const task of visible) {
    const selected = ui.focus === 'tasks' && task.id === ui.selectedTaskId;
    if (selected) canvas.fill(taskGeometry.x, y, contentW, 2, { bg: palette.selection, fg: palette.text });
    const bg = selected ? palette.selection : palette.panel;
    const icon = task.status === 'running' && motion ? spinnerFrame(time) : statusIcon(task.status);
    rich(canvas, taskGeometry.x, y, contentW, [
      [`${selected ? '▸' : ' '} `, { fg: selected ? palette.accent : palette.faint, bold: selected }],
      [`${icon} `, { fg: statusColor(palette, task.status), bold: true }],
      [task.description, { fg: selected ? palette.white : palette.text }],
    ], palette, bg);
    const counts = progressCounts(snapshot, task);
    const progressInfo = percentInfo(task, language, counts);
    const barX = taskGeometry.x + 2;
    if (progressInfo.known) {
      const percentLabel = progressInfo.compact ?? `${progressInfo.value}%`;
      const progressWidth = Math.max(4, contentW - 2 - textWidth(percentLabel) - 1);
      rich(canvas, barX, y + 1, contentW - 2, [
        [percentBar(progressInfo.value, progressWidth, { empty: '─' }), {
          fg: statusColor(palette, task.status), dim: !selected,
        }],
        [` ${percentLabel}`, { fg: palette.faint }],
      ], palette, bg);
    } else if (progressInfo.running) {
      // Unknown percent on a running task: the list row cannot fit the full
      // label, so the moving segment plus done/total stay honest.
      const progressWidth = Math.max(4, contentW - 14);
      drawIndeterminateBar(canvas, barX, y + 1, progressWidth, {
        time, motion, palette, color: statusColor(palette, task.status), bg, dim: !selected,
      });
      rich(canvas, barX + progressWidth, y + 1, contentW - 2 - progressWidth, [
        [' —', { fg: palette.faint }],
        ...(counts && counts.total > 0 ? [[` ${counts.done}/${counts.total}`, { fg: palette.faint }]] : []),
      ], palette, bg);
    } else {
      const progressWidth = Math.max(4, contentW - 14);
      rich(canvas, barX, y + 1, contentW - 2, [
        ['─'.repeat(progressWidth), { fg: statusColor(palette, task.status), dim: !selected }],
        [' —', { fg: palette.faint }],
        ...(task.agent && w >= 34 ? [[` · ${task.agent}`, { fg: palette.dim }]] : []),
      ], palette, bg);
    }
    y += 2;
  }
  drawScrollbar(canvas, bar, palette);
  const below = contentH - offset - visible.length;
  if (below > 0 && y < bottom - 1) {
    rich(canvas, taskGeometry.x, y, contentW, [[t(language, 'more', { count: below }), { fg: palette.faint, dim: true }]], palette, palette.panel);
  }
  return {
    runs: runScroll,
    runRects,
    tasksToggle,
    region: taskGeometry.region,
    viewportH: taskRows,
    contentH,
    offset,
    maxScroll,
    bar,
  };
}

function graphPanel(canvas, rect, snapshot, run, ui, {
  time, now, viewNow = now, palette, motion, language, graphLayout, freshness, buffers,
}) {
  const selectedTask = navTasks(snapshot).find(candidate => candidate.id === ui.selectedTaskId);
  const unlinked = Boolean(ui.selectedTaskUnlinked && selectedTask);
  if (unlinked) {
    panel(canvas, rect, t(language, 'taskOverview'), {
      palette,
      focused: ui.focus === 'graph',
      badge: t(language, 'noNodeShort'),
    });
    const color = statusColor(palette, selectedTask.status);
    const lines = [
      [[`${statusIcon(selectedTask.status)} `, { fg: color, bold: true }], [statusLabel(language, selectedTask.status), { fg: color, bold: true }]],
      [[selectedTask.description, { fg: palette.text, bold: true }]],
      [[`${t(language, 'tokens')} `, { fg: palette.faint }], [t(language, 'tokensInOut', {
        in: metricValue(selectedTask.tokensIn), out: metricValue(selectedTask.tokensOut),
      }), { fg: palette.accent }]],
      [[`${t(language, 'turns')} `, { fg: palette.faint }], [metricValue(selectedTask.turns), { fg: palette.text }],
        [' · ', { fg: palette.faint }], [`${t(language, 'tools')} `, { fg: palette.faint }], [metricValue(selectedTask.toolCalls), { fg: palette.text }]],
      [[t(language, 'noNodeShort'), { fg: palette.warn }]],
    ];
    let y = rect.y + 2;
    for (const line of lines) {
      if (y >= rect.y + rect.h - 1) break;
      y = detailLine(canvas, rect.x + 2, y, Math.max(8, rect.w - 4), line, palette);
    }
    return { layout: null, scroll: 0, maxScroll: 0, viewportH: Math.max(1, rect.h - 2), nodeRects: new Map(), contentH: 0, bar: null };
  }
  const graphTitle = `${ui.focus === 'graph' ? '▸ ' : ''}${t(language, 'graph')}`;
  if (!run) {
    panel(canvas, rect, graphTitle, {
      palette,
      focused: ui.focus === 'graph',
      badge: t(language, 'noRun'),
    });
    renderEmptyState(canvas, rect.x + 2, rect.y + 2, rect.w - 4, rect.h - 3, snapshot, {
      palette, language, now, freshness,
    });
    return { layout: null, scroll: 0, maxScroll: 0, viewportH: 1, nodeRects: new Map(), contentH: 0, bar: null };
  }
  return renderGraphViewport(canvas, rect, {
    snapshot, run, ui, now, viewNow, time, motion, palette, language, graphLayout, buffers,
    perspective: 'task', freshness, scroll: ui.graphScroll,
    baseBadge: ({ stats }) => (stats.percentKnown
      ? t(language, 'graphBadge', { nodes: stats.total, running: stats.counts.running ?? 0, percent: stats.percent })
      : t(language, 'graphBadgeCounts', {
        nodes: stats.total, running: stats.counts.running ?? 0, done: stats.done, total: stats.total,
      })),
    paintPanel: badge => panel(canvas, rect, graphTitle, {
      palette,
      focused: ui.focus === 'graph',
      badge,
    }),
    onLayoutError: (error, { badge, viewportH }) => {
      panel(canvas, rect, graphTitle, {
        palette,
        focused: ui.focus === 'graph',
        badge,
      });
      rich(canvas, rect.x + 2, rect.y + 2, Math.max(8, rect.w - 4), [
        [t(language, 'graphError', { error: error.message }), { fg: palette.failed, bold: true }],
      ], palette, palette.panel);
      return { layout: null, scroll: 0, maxScroll: 0, viewportH, nodeRects: new Map(), contentH: 0, bar: null };
    },
  });
}

// Shared painters come from render-panels; the subject body owns the one section
// order. The wrappers below only adapt the selected node or task and its clock.
function nodeDetails(canvas, rect, run, node, snapshot, ui, {
  now, time, motion = true, palette, language, viewportH, freshness,
}, selection) {
  const viewNow = freshness?.stale ? freshness.frozenNow : now;
  const { diagnosis, record } = selectionResolutionFor(snapshot, selection ?? {
    kind: 'node', run, node,
  });
  const stats = runStats(run);
  const names = id => nodeMap(run).get(id)?.label ?? id;
  return renderSubjectBody(canvas, rect, nodeSubject(node, run, {
    language,
    elapsed: elapsedLabel(node, { now: viewNow, connected: isActiveSnapshot(snapshot), updatedAt: run.updatedAt }),
    progress: percentInfo(node, language, { done: stats.done, total: stats.total }),
    diagnosis,
    record,
    activity: isActiveSnapshot(snapshot) ? activitySummary(nodeActivity(node), { now: viewNow, language }) : null,
    links: { from: incoming(run, node.id).map(names), to: outgoing(run, node.id).map(names) },
  }), {
    now, time, motion, palette, language, viewportH, freshness, snapshot, verbose: ui.verbose,
  });
}

function taskDetails(canvas, rect, task, snapshot, ui, {
  now, time, motion = true, palette, language, viewportH, freshness,
}, selection) {
  const viewNow = freshness?.stale ? freshness.frozenNow : now;
  const linked = nodeForTask(snapshot, task.id);
  const { diagnosis, record } = selectionResolutionFor(snapshot, selection ?? {
    kind: 'task', run: linked?.run, node: linked?.node, task,
  });
  return renderSubjectBody(canvas, rect, taskSubject(task, {
    elapsed: elapsedLabel(task, { now: viewNow, connected: isActiveSnapshot(snapshot), updatedAt: snapshot.generatedAt }),
    progress: percentInfo(task, language, progressCounts(snapshot, task, linked?.run)),
    diagnosis,
    record,
    activity: isActiveSnapshot(snapshot) ? activitySummary(task.activity, { now: viewNow, language }) : null,
    warningRun: linked?.run,
  }), {
    now, time, motion, palette, language, viewportH, freshness, snapshot, verbose: ui.verbose,
  });
}

function runOverview(canvas, rect, run, snapshot, { now, palette, language, verbose = false, freshness, filter = 'all' }) {
  const x = rect.x + 2;
  const w = rect.w - 4;
  const bottom = rect.y + rect.h - 1;
  const viewNow = freshness?.stale ? freshness.frozenNow : now;
  const sectionList = [];
  const previousSections = canvas.sections;
  canvas.sections = sectionList;
  const finish = () => {
    canvas.sections = previousSections;
    return finalizeSections(sectionList, rect.y + rect.h);
  };
  let y = rect.y + 2;
  if (!run) {
    y = renderEmptyState(canvas, x, y, w, bottom - y, snapshot, {
      palette, language, now, freshness,
    });
    if (verbose) sourceSection(canvas, x, y + 1, w, null, snapshot, { palette, language, verbose, now, freshness });
    return finish();
  }
  const stats = runStats(run);
  const color = isVirtualRun(run) ? palette.accent2 : runColor(run, palette);
  const end = isVirtualRun(run) ? x - 2 : pill(canvas, x, y, statusLabel(language, run.status).toUpperCase(), color, statusIcon(run.status));
  const completion = stats.percentKnown
    ? t(language, 'complete', { percent: stats.percent })
    : t(language, 'completeCount', { done: stats.done, total: stats.total });
  rich(canvas, end + 2, y, Math.max(0, rect.x + rect.w - 2 - end - 2), [[completion, { fg: palette.text, bold: true }]], palette, palette.panel);
  y++;
  for (const line of wrap(displayRunName(run, language), w)) {
    y = detailLine(canvas, x, y, w, [[line, { fg: palette.text, bold: true }]], palette);
  }
  y++;
  if (stats.percentKnown) {
    rich(canvas, x, y, w, [
      [percentBar(stats.percent, Math.max(6, w - 8), { empty: '─' }), { fg: color }],
      [` ${stats.percent}%`, { fg: palette.text, bold: true }],
    ], palette, palette.panel);
  } else {
    rich(canvas, x, y, w, [[t(language, 'percentUnavailable'), { fg: palette.faint, dim: true }]], palette, palette.panel);
  }
  y += 2;
  y = runSummarySection(canvas, x, y, w, run, stats, {
    ...summaryTime(run, snapshot, { now, viewNow, freshness, language }),
    palette, language, filter,
  });
  if (snapshot?.sources?.length) {
    y = sourceHealthSection(canvas, x, y, w, snapshot, { palette, language, now, bottom });
  }
  y++;
  if (verbose && run.provenance && y < bottom - 2) {
    y = sourceSection(canvas, x, y, w, run, snapshot, { palette, language, verbose, now, freshness });
  }
  y = detailSection(canvas, x, y, w, t(language, 'nodesSection'), palette);
  for (const node of run.nodes) {
    if (y >= bottom - 1) {
      rich(canvas, x, y, w, [['…', { fg: palette.faint }]], palette, palette.panel);
      return finish();
    }
    y = detailLine(canvas, x, y, w, [
      [`${statusIcon(node.state)} `, { fg: statusColor(palette, node.state), bold: true }],
      [node.label, { fg: palette.text }],
      [`  ${percentInfo(node, language)?.label ?? '—'}`, { fg: palette.faint }],
    ], palette);
  }
  y++;
  if (y < bottom) {
    rich(canvas, x, y, w, [[t(language, 'selectHint'), { fg: palette.faint, dim: true }]], palette, palette.panel);
  }
  return finish();
}

function renderDetails(canvas, rect, snapshot, ui, {
  now, time, motion = true, palette, language, freshness, buffers,
}) {
  const selection = resolveSelection(snapshot, ui, { allowRunFallback: true });
  const { run, task, node, showTask } = selection;
  const focused = ui.focus === 'details';
  const title = showTask
    ? t(language, 'taskTitle', { id: task.id })
    : node
      ? t(language, 'nodeTitle', { label: node.label })
      : run
        ? t(language, 'runTitle', { name: displayRunName(run, language) })
        : t(language, 'detailsTitle');
  const badgeStatus = showTask ? task.status : node ? node.state : run && !isVirtualRun(run) ? run.status : null;
  const badge = badgeStatus ? statusLabel(language, badgeStatus) : null;
  // Measure and render the body on a tall scratch canvas so scrolling can
  // reveal sections beyond the visible panel, then clip the window into the
  // frame. The first content row is local row 2, matching the old layout.
  const detailsViewportH = Math.max(1, rect.h - 3);
  const measureH = Math.min(2048, Math.max(rect.h + 8, 128));
  const body = scratchCanvas(buffers, 'body', rect.w, measureH, palette);
  const full = { x: 0, y: 0, w: rect.w, h: measureH };
  let sectionList;
  if (showTask) sectionList = taskDetails(body, full, task, snapshot, ui, {
    now, time, motion, palette, language, viewportH: detailsViewportH, freshness,
  }, selection);
  else if (node) sectionList = nodeDetails(body, full, run, node, snapshot, ui, {
    now, time, motion, palette, language, viewportH: detailsViewportH, freshness,
  }, selection);
  else sectionList = runOverview(body, full, run, snapshot, {
    now, palette, language, verbose: ui.verbose, freshness, filter: ui.graphFilter,
  });
  const sections = Array.isArray(sectionList) ? sectionList : [];
  for (let index = 0; index < sections.length; index++) {
    const section = sections[index];
    if (!ui.collapsedSections?.has(section.label)) continue;
    const end = sections[index + 1]?.startRow ?? measureH;
    body.fill(1, section.startRow + 1, rect.w - 2, Math.max(0, end - section.startRow - 1), {
      fg: palette.text, bg: palette.panel,
    });
    body.put(rect.w - 3, section.startRow, '▸', { fg: palette.accent2, bg: palette.panel, bold: true });
  }
  let lastUsed = -1;
  for (let row = measureH - 1; row >= 2; row--) {
    if (body.cells[row].some(cell => !cell.cont && cell.ch !== ' ')) {
      lastUsed = row;
      break;
    }
  }
  const contentH = Math.max(0, lastUsed + 1 - 2);
  const maxScroll = Math.max(0, contentH - detailsViewportH);
  const offset = scrollOffset(ui.detailsScroll, maxScroll);
  const viewStart = 2 + offset;
  const viewEnd = viewStart + detailsViewportH - 1;
  for (const section of sections) {
    if (!section.atomic) continue;
    const headingRow = section.startRow;
    if (headingRow < viewStart || headingRow > viewEnd) continue;
    const blockEnd = headingRow + section.height - 1;
    if (blockEnd <= viewEnd) continue;
    body.fill(0, headingRow, rect.w, Math.min(blockEnd, viewEnd) - headingRow + 1, {
      fg: palette.text, bg: palette.panel,
    });
  }
  const inner = scratchCanvas(buffers, 'inner', rect.w, rect.h, palette);
  const local = { x: 0, y: 0, w: rect.w, h: rect.h };
  inner.fill(local.x, local.y, local.w, local.h, { bg: palette.panel, fg: palette.text });
  inner.blit(body, 0, -offset, { x: 1, y: 2, w: rect.w - 2, h: detailsViewportH });
  panelFrame(inner, local, title, { palette, focused, badge });
  const barGeometry = scrollbarGeometry({
    y: 2,
    trackHeight: detailsViewportH,
    viewport: detailsViewportH,
    content: contentH,
    offset,
  });
  const localBar = barGeometry ? { x: rect.w - 2, w: 1, ...barGeometry } : null;
  drawScrollbar(inner, localBar, palette);
  canvas.blit(inner, rect.x, rect.y, { x: rect.x, y: rect.y, w: rect.w, h: rect.h });
  const bar = localBar
    ? {
      ...localBar,
      x: rect.x + localBar.x,
      y: rect.y + localBar.y,
      thumbTop: rect.y + localBar.thumbTop,
    }
    : null;
  return {
    viewportH: detailsViewportH, contentH, offset, maxScroll, bar,
    headings: sections.map(section => ({
      row: section.startRow - 2,
      label: section.label,
      key: section.key,
      startRow: section.startRow,
      height: section.height,
      atomic: section.atomic,
    })),
  };
}

export function renderApp(viewOrSnapshot, uiOrOptions, options = {}) {
  const vm = isViewModel(viewOrSnapshot)
    ? viewOrSnapshot
    : { snapshot: viewOrSnapshot, ui: uiOrOptions, frame: null };
  if (isViewModel(viewOrSnapshot)) options = uiOrOptions ?? {};
  const snapshot = vm.snapshot;
  const ui = vm.ui;
  let { width = 120, height = 40 } = options;
  const {
    time = 0, now = Date.now(), palette, theme, graphLayout,
    sidebar = ui.sidebar !== false, buffers,
  } = options;
  width = Math.max(20, Math.floor(width));
  height = Math.max(12, Math.floor(height));
  // Frame buffers belong to the caller-supplied handle when one is passed in.
  // Otherwise this frame owns them: the grids are dropped when renderApp
  // returns and never survive as module state.
  const frameBuffers = buffers ?? createFrameBuffers();
  const language = ui.language ?? 'en';
  const canvas = new Canvas(width, height, { fg: palette.text, bg: palette.bg });
  canvas.fill(0, 0, width, height, { bg: palette.bg, fg: palette.text });
  const layer = ui.viewLayer === 'dag' ? 'dag' : 'agent';
  const layout = layer === 'agent' && ui.expanded !== true
    ? agentDashboardLayout(width, height, { sidebar, expanded: false })
    : dashboardLayout(width, height, { sidebar, expanded: ui.expanded === true });
  const hitboxes = {
    nodes: new Map(), stations: new Map(), runs: new Map(), tasks: new Map(),
    settings: null, settingsOptions: new Map(), helpHint: null,
    selectHint: null, clearHint: null, helpPanel: null,
    context: {},
    regions: new Map(), scrollbars: new Map(),
    switcher: null, switcherPanel: null, switcherFilter: null,
    palette: null, palettePanel: null, paletteFilter: null,
  };
  const freshness = snapshotFreshness(snapshot, { now, staleAfterMs: ui.staleAfterMs });
  // A stale capture is no longer evidence of live work. The graph and the
  // navigation sidebar freeze their activity age and spinner/shimmer at the
  // capture instant; the header keeps the wall clock so the age of the capture
  // itself keeps growing, matching the frozen elapsed labels in details.
  const viewNow = freshness.stale ? freshness.frozenNow : now;
  const viewMotion = ui.motion !== false && isActiveSnapshot(snapshot) && !freshness.stale;
  const run = snapshot.runs[clamp(ui.runIndex, 0, Math.max(0, snapshot.runs.length - 1))];
  renderHeader(canvas, width, snapshot, ui, {
    time, now, palette, motion: ui.motion !== false, language, freshness,
  }, hitboxes);
  let sidebarScroll = null;
  let agentPanel = null;
  let agentRuns = null;
  let agentTasks = null;
  let agentDetailsScroll = null;
  const agentWide = layer === 'agent' && layout.layout === 'investigation';
  const agentNarrow = layer === 'agent' && layout.layout === 'duty' && ui.expanded !== true;
  const agentTiny = layer === 'agent' && layout.layout === 'tiny';
  if (agentWide) {
    agentRuns = layout.runs
      ? renderAgentHistoryRail(canvas, layout.runs, snapshot, ui, { time, now, palette, motion: viewMotion, language })
      : null;
    agentPanel = layout.agents
      ? renderAgentsWorkspace(canvas, layout.agents, snapshot, run, ui, {
        time, now, viewNow, palette, motion: viewMotion, language, graphLayout, freshness,
        buffers: frameBuffers,
      })
      : null;
    agentTasks = layout.taskList
      ? renderAgentTasksPanel(canvas, layout.taskList, snapshot, run, ui, {
        time, now: viewNow, palette, motion: viewMotion, language, freshness,
        criticalIds: agentPanel?.criticalIds,
      })
      : null;
    agentDetailsScroll = renderDetails(canvas, layout.details, snapshot, ui, {
      now, time, motion: viewMotion, palette, language, freshness, buffers: frameBuffers,
    });
  } else if (agentNarrow) {
    const criticalIds = graphFilterContext(run, ui, { now, viewNow, perspective: 'agent' }).criticalIds;
    agentRuns = renderNarrowAgentRuns(canvas, layout.runs, snapshot, ui, { time, now: viewNow, palette, motion: viewMotion, language });
    agentPanel = renderNarrowAgentRoster(canvas, layout.agents, run, ui, {
      time, now: viewNow, palette, motion: viewMotion, language, snapshot, freshness, criticalIds,
    });
    agentTasks = renderNarrowAgentTasks(canvas, layout.taskList, run, snapshot, ui, {
      time, now: viewNow, palette, motion: viewMotion, language, freshness, criticalIds,
    });
    agentDetailsScroll = renderDuty(canvas, layout.details, snapshot, ui, { now, time, motion: viewMotion, palette, language, freshness, buffers: frameBuffers });
  } else if (agentTiny) {
    agentDetailsScroll = renderDuty(canvas, layout.details, snapshot, ui, {
      now, time, motion: viewMotion, palette, language, freshness, buffers: frameBuffers,
    });
  } else if (layout.sidebar) {
    panel(canvas, layout.sidebar, t(language, 'navigation'), { palette });
    sidebarScroll = renderSidebar(canvas, layout.sidebar, snapshot, ui, { time, now, palette, motion: viewMotion, language });
  }
  const graph = agentWide || agentNarrow || agentTiny
    ? {
      layout: agentPanel?.layout ?? null,
      scroll: agentPanel?.scroll ?? 0,
      maxScroll: agentPanel?.maxScroll ?? 0,
      viewportH: agentPanel?.viewportH ?? 0,
      nodeRects: new Map(),
      stationRects: agentPanel?.stationRects ?? new Map(),
      contentH: agentPanel?.contentH ?? 0,
      bar: null,
    }
    : layout.graph
    ? graphPanel(canvas, layout.graph, snapshot, run, ui, {
      time, now, viewNow, palette, motion: viewMotion, language, graphLayout, freshness,
      buffers: frameBuffers,
    })
    : { layout: null, scroll: 0, maxScroll: 0, viewportH: 0, nodeRects: new Map(), contentH: 0, bar: null };
  const motion = viewMotion;
  const narrow = !agentWide && !agentNarrow && !agentTiny && layout.layout === 'duty' && layout.details.h >= 12
    ? renderNarrowDuty(canvas, layout.details, snapshot, ui, {
      now, time, motion, palette, language, freshness, buffers: frameBuffers,
    })
    : null;
  const detailsScroll = agentWide || agentNarrow || agentTiny ? agentDetailsScroll : (narrow
    ? narrow.details
    : layout.layout === 'duty'
      ? renderDuty(canvas, layout.details, snapshot, ui, {
        now, time, motion, palette, language, freshness, buffers: frameBuffers,
      })
      : renderDetails(canvas, layout.details, snapshot, ui, {
        now, time, motion, palette, language, freshness, buffers: frameBuffers,
      }));
  // One hitbox registration owner: painters return geometry, render.mjs maps it
  // into the frame's hitboxes. Modal overlays still invalidate these below.
  for (const [id, rect] of graph.nodeRects ?? []) hitboxes.nodes.set(id, rect);
  for (const [key, rect] of graph.stationRects ?? []) hitboxes.stations.set(key, rect);
  if (sidebarScroll) {
    for (const [id, rect] of sidebarScroll.runRects ?? []) hitboxes.runs.set(id, rect);
    if (sidebarScroll.tasksToggle) hitboxes.tasksToggle = sidebarScroll.tasksToggle;
  }
  for (const [id, rect] of agentRuns?.runRects ?? []) hitboxes.runs.set(id, rect);
  for (const [id, rect] of narrow?.runs?.rowRects ?? []) hitboxes.runs.set(id, rect);
  for (const [id, rect] of narrow?.cells?.rowRects ?? []) hitboxes.nodes.set(id, rect);
  renderFooter(canvas, width, height, snapshot, ui, {
    palette, time, now, language, freshness,
  }, hitboxes);
  let helpInfo = null;
  if (ui.settingsMenu) {
    renderSettingsMenu(canvas, width, height, {
      palette, time, motion: ui.motion !== false, language,
      index: ui.settingsIndex ?? 0, animation: ui.motion !== false,
      themeName: ui.themeName,
    }, hitboxes);
  } else if (ui.palette) {
    renderPalette(canvas, width, height, ui, {
      palette, time, motion: ui.motion !== false, language,
    }, hitboxes);
    invalidateOverlayHitboxes(hitboxes);
  } else if (ui.tour) {
    renderTour(canvas, width, height, ui, { palette, language }, hitboxes);
    invalidateOverlayHitboxes(hitboxes);
  } else if (ui.help) {
    helpInfo = renderHelp(canvas, width, height, {
      palette, time, motion: ui.motion !== false, language, snapshot,
      helpScroll: ui.helpScroll, viewLayer: layer,
    }, hitboxes);
  } else if (ui.switcher) {
    renderSwitcher(canvas, width, height, snapshot, ui, {
      palette, time, motion: ui.motion !== false, language,
    }, hitboxes);
    // A modal switcher owns the pointer: no stale row underneath can win a
    // click or a wheel event.
    invalidateOverlayHitboxes(hitboxes, { hints: true });
  }
  const clipToBody = rect => {
    const x = Math.max(0, rect.x);
    const y = Math.max(HEADER_H, rect.y);
    const right = Math.min(width, rect.x + rect.w);
    const bottom = Math.min(height - FOOTER_H, rect.y + rect.h);
    return { x, y, w: Math.max(0, right - x), h: Math.max(0, bottom - y) };
  };
  const addRegion = (id, rect) => {
    const clipped = clipToBody(rect);
    if (clipped.w > 0 && clipped.h > 0) hitboxes.regions.set(id, clipped);
  };
  if (!ui.settingsMenu && !ui.help && !ui.switcher) {
    if (agentWide || agentNarrow || agentTiny) {
      if (layout.runs) addRegion('runs', layout.runs);
      if (layout.agents) addRegion('agents', layout.agents);
      if (layout.taskList) addRegion('agentTasks', layout.taskList);
      addRegion('details', layout.details);
      if (agentRuns?.bar) hitboxes.scrollbars.set('runs', agentRuns.bar);
      if (agentPanel?.bar) hitboxes.scrollbars.set('agents', agentPanel.bar);
      if (agentTasks?.bar) hitboxes.scrollbars.set('agentTasks', agentTasks.bar);
      if (detailsScroll?.bar) hitboxes.scrollbars.set('details', detailsScroll.bar);
    } else {
      if (layout.graph && layer !== 'agent') addRegion('graph', layout.graph);
      if (sidebarScroll?.region) addRegion('tasks', sidebarScroll.region);
      if (narrow) {
        addRegion('runs', narrow.runs.region);
        addRegion('cells', narrow.cells.region);
        if (narrow.tasks?.region) addRegion('tasks', narrow.tasks.region);
        addRegion('details', narrow.detailsRect);
        if (narrow.runs.bar) hitboxes.scrollbars.set('runs', narrow.runs.bar);
        if (narrow.cells.bar) hitboxes.scrollbars.set('cells', narrow.cells.bar);
        if (narrow.tasks?.bar) hitboxes.scrollbars.set('tasks', narrow.tasks.bar);
      } else {
        if (sidebarScroll?.runs?.region) addRegion('runs', sidebarScroll.runs.region);
        addRegion('details', layout.details);
      }
      if (graph.bar) hitboxes.scrollbars.set('graph', graph.bar);
      if (sidebarScroll?.bar) hitboxes.scrollbars.set('tasks', sidebarScroll.bar);
      if (sidebarScroll?.runs?.bar) hitboxes.scrollbars.set('runs', sidebarScroll.runs.bar);
      if (narrow?.tasks?.bar) hitboxes.scrollbars.set('tasks', narrow.tasks.bar);
      if (detailsScroll?.bar) hitboxes.scrollbars.set('details', detailsScroll.bar);
    }
  }
  const emptyScroll = { viewportH: 0, contentH: 0, offset: 0, maxScroll: 0, bar: null };
  const agentScrollBucket = agentWide || agentNarrow
    ? {
      viewportH: agentPanel?.viewportH ?? 0,
      contentH: agentPanel?.contentH ?? 0,
      offset: agentPanel?.scroll ?? 0,
      maxScroll: agentPanel?.maxScroll ?? 0,
      bar: agentPanel?.bar ?? null,
      region: agentPanel?.region ?? null,
    }
    : emptyScroll;
  const agentTasksScrollBucket = agentWide || agentNarrow
    ? {
      viewportH: agentTasks?.viewportH ?? 0,
      contentH: agentTasks?.contentH ?? 0,
      offset: agentTasks?.scroll ?? 0,
      maxScroll: agentTasks?.maxScroll ?? 0,
      bar: agentTasks?.bar ?? null,
      region: agentTasks?.region ?? null,
    }
    : emptyScroll;
  return {
    canvas,
    text: canvas.toString(theme),
    layout,
    graph,
    run,
    selectedNode: run?.nodes.find(node => node.id === ui.selectedNodeId),
    hitboxes,
    scroll: agentWide || agentNarrow
      ? {
        graph: emptyScroll,
        tasks: emptyScroll,
        runs: agentRuns ?? emptyScroll,
        cells: emptyScroll,
        details: detailsScroll,
        agents: agentScrollBucket,
        agentTasks: agentTasksScrollBucket,
      }
      : {
        graph: {
          viewportH: graph.viewportH,
          contentH: graph.contentH ?? 0,
          offset: graph.scroll,
          maxScroll: graph.maxScroll,
          bar: graph.bar ?? null,
        },
        tasks: narrow?.tasks ?? sidebarScroll ?? emptyScroll,
        runs: narrow?.runs ?? sidebarScroll?.runs ?? emptyScroll,
        cells: narrow?.cells ?? emptyScroll,
        details: detailsScroll,
        agents: emptyScroll,
        agentTasks: emptyScroll,
      },
    detailsKey: detailsSubjectKey(snapshot, ui),
    help: helpInfo,
  };
}

export {
  DEFAULT_STALE_AFTER_MS, FOOTER_H, HEADER_H, capturedAgoLabel, capturedDisplay, compactAge,
  dashboardLayout, detailsSubjectKey, diagnosisForSelection, displayRunName, entityState, isActiveSnapshot,
  isFailureState, meaningfulReply, modeColor, modeName, navTasks, orphanNavTasks, percentInfo,
  progressCounts, recordForSelection, resolveSelection, runListLayout, scrollOffset, selectionResolution,
  snapshotFreshness, subjectResolutionStats, summaryTime, taskAtPoint, taskListLayout,
  SUBJECT_RESOLUTION_LIMIT,
} from './render-view.mjs';
export { progressBlock, renderEmptyState, sourceHealthSection } from './render-panels.mjs';
export { recordForKey } from './records.mjs';
export { contrastRatio, nodeScrollTarget };
export { switcherView } from './render-overlays.mjs';
export { pillForeground } from './frame-primitives.mjs';
