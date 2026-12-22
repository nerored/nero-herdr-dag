// Duty paints the primary surface below 112 columns: the RUNS and CELLS
// lists, the compact subject body, and the run overview. Selection, freshness
// and progress helpers come from the pure render-view leaf, while the shared
// progress/source/empty painters come from render-panels; duty never imports
// the render entry point, so the module graph stays acyclic.
// 中文说明：窄屏主界面分档绘制（短终端压缩四行 + 紧凑遥测/诊断）；TASKS 列表为键盘专用
// 不注册鼠标命中框；空主体只陈述真实状态与下一步，不伪造字段。
import {
  detailLine, detailSection, drawScrollbar, panel, panelFrame, pill, rich, scratchCanvas,
} from './frame-primitives.mjs';
import { diagnosisCompactSection } from './render-diagnosis.mjs';
import {
  metricsSection, retryInfo, runSummarySection, runWarningCount, warningsSection,
} from './render-summary.mjs';
import { statusLabel, t } from './i18n.mjs';
import {
  activitySummary, elapsedLabel, entityState, incoming, isUnsuccessfulState, nodeActivity, nodeMap, outgoing,
  runStats, isVirtualRun,
} from './model.mjs';
import {
  progressBlock, renderEmptyState, sourceHealthSection,
} from './render-panels.mjs';
import {
  displayRunName, isActiveSnapshot, orphanNavTasks, percentInfo, progressCounts,
  resolveSelection, scrollOffset, selectionResolutionFor, summaryTime,
} from './render-view.mjs';
import { scrollbarGeometry } from './scroll.mjs';
import { statusColor, statusIcon } from './theme.mjs';
import {
  agentLabel, clamp, fit, modelLabel, suspensionReasonLabel, width as textWidth, wrap,
} from './text.mjs';

function selectionStatus(selection) {
  if (selection?.showTask) return entityState(selection.task, 'pending');
  if (selection?.node) return entityState(selection.node, 'unknown');
  if (selection?.run) return entityState(selection.run, 'pending');
  return undefined;
}

// Duty is the primary surface below 112 columns. Tier 1 is packed into four
// rows on short terminals; taller panels add the compact tier-2 telemetry and
// the existing compact diagnosis card so failure evidence is never lost.
function dutyBody(canvas, full, snapshot, ui, {
  now, time = 0, motion = true, palette, language, viewportH, freshness,
}) {
  const selection = resolveSelection(snapshot, ui, { allowRunFallback: true });
  const { run, task, node, showTask, subject } = selection;
  const x = 2;
  const w = Math.max(8, full.w - 4);
  const bottom = full.h - 1;
  const viewNow = freshness?.stale ? freshness.frozenNow : now;
  let y = 2;
  // The empty duty body must not fabricate attempt, percent, error, or agent
  // fields for a subject that does not exist. It states the real state and the
  // next step, then stops.
  if (!subject) {
    renderEmptyState(canvas, x, y, w, bottom - y, snapshot, {
      palette, language, now, freshness,
    });
    return y;
  }
  const status = selectionStatus(selection);
  const color = status ? statusColor(palette, status) : palette.dim;
  const stats = run ? runStats(run) : null;
  const compact = viewportH <= 6;
  const subjectLabel = showTask ? task.description
    : node ? node.label : run ? displayRunName(run, language) : t(language, 'noWorkflow');
  const subjectId = showTask ? task.id : node ? node.id : run ? run.id : '—';
  const planText = showTask ? [task.planRole, task.planPath].filter(Boolean).join(' · ') : undefined;
  const linkedTaskId = showTask ? task.id : node?.taskId;
  const identity = linkedTaskId && linkedTaskId !== subjectId
    ? `${subjectLabel} · ${subjectId} · ${linkedTaskId}`
    : `${subjectLabel} · ${subjectId}`;
  const unlinked = Boolean(ui.selectedTaskUnlinked || (showTask && !node));
  const elapsed = elapsedLabel(subject, {
    now: viewNow, connected: isActiveSnapshot(snapshot),
    updatedAt: (subject?.updatedAt ?? subject?.task?.updatedAt ?? run?.updatedAt) || snapshot.generatedAt,
  });
  const attempt = subject?.attempt ?? 1;
  const counts = progressCounts(snapshot, showTask ? task : node?.task, run);
  let progress;
  if (showTask || node) progress = percentInfo(subject, language, counts);
  else if (stats?.percentKnown) progress = { known: true, value: stats.percent, label: `${stats.percent}%` };
  else progress = { known: false, label: t(language, 'percentNotRecorded') };
  const retryText = retryInfo(subject, language).text;
  const { diagnosis, record } = selectionResolutionFor(snapshot, selection);
  const activity = isActiveSnapshot(snapshot)
    ? activitySummary(nodeActivity(subject), { now: viewNow, language })
    : null;
  const suspendedText = status === 'suspended'
    ? suspensionReasonLabel(language, subject?.suspensionReason) ?? t(language, 'noLiveActivity')
    : undefined;
  const activityText = activity
    ? [activity.mark, activity.label, activity.text].filter(Boolean).join(' ')
    : (status === 'running' ? t(language, 'waitingFirst') : suspendedText ?? t(language, 'noLiveActivity'));
  let errorText = subject?.error ?? diagnosis?.reason;
  let errorMissing = false;
  if (!errorText) {
    errorMissing = true;
    errorText = isUnsuccessfulState(status) ? t(language, 'errorNotRecorded') : t(language, 'errorNoneRecorded');
  }
  const runningCount = stats?.counts.running ?? 0;

  if (compact) {
    const lines = [
      [[`${statusIcon(status)} ${status ? statusLabel(language, status).toUpperCase() : '—'}  ${elapsed}  ${t(language, 'attempt', { count: attempt })}`, { fg: color, bold: true }]],
      [[`${identity}${unlinked ? ` · ${t(language, 'noNodeShort')}` : ''}`, { fg: palette.text, bold: true }]],
      [[t(language, 'dutyProgress', { done: stats?.done ?? 0, total: stats?.total ?? 0, percent: progress.label }), { fg: palette.text }], [` · ${retryText}`, { fg: palette.faint }]],
      [[fit(errorText, Math.max(8, w - 2)), {
        fg: errorMissing ? palette.faint : palette.failed, dim: errorMissing,
      }], [' · ', { fg: palette.faint }], [activityText, {
        fg: activity?.stalled ? palette.warn : palette.dim,
      }]],
    ];
    for (const line of lines) {
      if (y >= bottom) break;
      rich(canvas, x, y, w, line, palette, palette.panel);
      y++;
    }
    if (planText && y < bottom) {
      rich(canvas, x, y, w, [
        [`${t(language, 'taskPlan')} `, { fg: palette.faint }],
        [fit(planText, Math.max(8, w - textWidth(t(language, 'taskPlan')) - 1)), { fg: palette.text }],
      ], palette, palette.panel);
      y++;
    }
    if (diagnosis && y < bottom) y = diagnosisCompactSection(canvas, x, y, w, diagnosis, { palette, language, record });
    return y;
  }

  const end = pill(canvas, x, y, status ? statusLabel(language, status).toUpperCase() : '—', color, status ? statusIcon(status) : undefined);
  rich(canvas, end + 2, y, Math.max(0, x + w - end - 2), [
    [elapsed, { fg: palette.text, bold: true }],
    [`  ${t(language, 'attempt', { count: attempt })}`, { fg: palette.faint }],
  ], palette, palette.panel);
  y++;
  y = detailLine(canvas, x, y, w, [
    [identity, { fg: palette.text, bold: true }],
    ...(unlinked ? [[' · ', { fg: palette.faint }], [t(language, 'noNodeShort'), { fg: palette.warn, bold: true }]] : []),
  ], palette);
  if (run) {
    y = detailLine(canvas, x, y, w, [[t(language, 'dutyRunLine', {
      name: displayRunName(run, language), done: stats.done, total: stats.total, running: runningCount,
    }), { fg: palette.dim }]], palette);
  }
  // Plan identity belongs above progress and source health: on a short duty
  // pane the rows below the health block are already clipped, and a plan task
  // is unusable without its plan path.
  if (planText) {
    y = detailLine(canvas, x, y, w, [
      [`${t(language, 'taskPlan')} `, { fg: palette.faint }],
      [planText, { fg: palette.text }],
    ], palette);
  }
  y = progressBlock(canvas, x, y, w, progress, {
    time, motion, palette, color, bg: palette.panel, bold: status === 'running',
  });
  y++;
  // Store health is persistent triage evidence, not telemetry. It sits above
  // the diagnosis card so an unreadable source and its error remain inside the
  // first 54-column viewport instead of scrolling below it.
  if (snapshot?.sources?.length) {
    y = sourceHealthSection(canvas, x, y, w, snapshot, { palette, language, now, bottom });
  }
  if (node && run && runWarningCount(run)) {
    y = warningsSection(canvas, x, y, w, run, palette, language, bottom);
    y++;
  }
  // The compact diagnosis card owns a recorded reason; keep the standalone
  // tier-1 error line for running/unknown subjects and unrecorded failures.
  if (!diagnosis?.reason) {
    y = detailLine(canvas, x, y, w, [
      [errorText, { fg: errorMissing ? palette.faint : palette.failed, dim: errorMissing, bold: !errorMissing }],
    ], palette);
  }
  if (diagnosis) y = diagnosisCompactSection(canvas, x, y, w, diagnosis, { palette, language, record });
  y = detailLine(canvas, x, y, w, [
    [`${agentLabel(subject, language)} · ${modelLabel(subject, language)}`, { fg: palette.accent }],
  ], palette);
  y = detailLine(canvas, x, y, w, [[t(language, 'dutyHint'), { fg: palette.faint, dim: true }]], palette);
  // A run subject is a run-level review, not a node metric card: paint the same
  // run summary the wide details pane uses instead of empty per-subject metrics.
  if (!showTask && !node && run) {
    y = runSummarySection(canvas, x, y, w, run, stats, {
      ...summaryTime(run, snapshot, { now, viewNow, freshness, language }),
      palette, language, filter: ui.graphFilter,
    });
  } else {
    // Retry is rendered inside METRICS immediately before turns/tools.
    y = metricsSection(canvas, x, y, w, subject, palette, language);
  }
  if (!showTask && node && run) {
    y = detailSection(canvas, x, y, w, t(language, 'graphLinks'), palette);
    const names = id => nodeMap(run).get(id)?.label ?? id;
    const from = incoming(run, node.id).map(names);
    const to = outgoing(run, node.id).map(names);
    y = detailLine(canvas, x, y, w, [
      [t(language, 'inLabel'), { fg: palette.faint }],
      [from.length ? from.join(' · ') : t(language, 'start'), { fg: from.length ? palette.dim : palette.faint }],
    ], palette);
    y = detailLine(canvas, x, y, w, [
      [t(language, 'outLabel'), { fg: palette.faint }],
      [to.length ? to.join(' · ') : t(language, 'end'), { fg: to.length ? palette.dim : palette.faint }],
    ], palette);
  }
  // ACTIVITY follows the metrics/token/connections block; tier 3 (REPLY,
  // THINKING, SOURCE) stays out of the narrow duty body.
  y = detailSection(canvas, x, y, w, t(language, 'activity'), palette);
  y = detailLine(canvas, x, y, w, activity ? [
    [`${activity.mark} `, { fg: activity.stalled ? palette.warn : color, bold: true }],
    [activity.label, { fg: activity.stalled ? palette.warn : palette.text }],
  ] : [[status === 'running' ? t(language, 'waitingFirst') : suspendedText ?? t(language, 'noLiveActivity'), { fg: palette.faint, dim: true }]], palette);
  if (activity?.text) {
    for (const lineText of wrap(activity.text, w - 2).slice(0, 2)) {
      y = detailLine(canvas, x + 2, y, w - 2, [[lineText, { fg: palette.dim }]], palette);
    }
  }
  const children = subject?.children ?? subject?.task?.children ?? [];
  if (children.length) {
    y = detailSection(canvas, x, y, w, t(language, 'subtasks', { count: children.length }), palette);
    for (const child of children.slice(0, Math.max(0, bottom - y - 1))) {
      const childColor = statusColor(palette, child.status);
      y = detailLine(canvas, x, y, w, [
        [`${statusIcon(child.status)} `, { fg: childColor, bold: true }],
        [child.description, { fg: palette.text }],
        [`  ${statusLabel(language, child.status)}`, { fg: childColor, dim: true }],
      ], palette);
    }
  }
  return y;
}

function narrowListFrame(canvas, rect, title, palette, focused) {
  panel(canvas, rect, focused ? `▸ ${title}` : title, { palette, focused });
}

// Shared scaffold for narrow RUNS/CELLS/TASKS: panel chrome, clipped slice,
// selection fill, empty row, scrollbar/region geometry, and optional row
// hitboxes. Each list owns only its title, empty copy, and row painter.
function renderNarrowList(canvas, rect, {
  title, items, ui, scrollKey, palette, focused, emptyText, selected, paintRow, rowHitboxes = false,
}) {
  narrowListFrame(canvas, rect, title, palette, focused);
  const viewport = Math.max(1, rect.h - 2);
  const maxScroll = Math.max(0, items.length - viewport);
  const offset = scrollOffset(ui[scrollKey], maxScroll);
  const region = { x: rect.x + 1, y: rect.y + 1, w: Math.max(1, rect.w - 2), h: viewport };
  const rowRects = new Map();
  let row = rect.y + 1;
  for (const item of items.slice(offset, offset + viewport)) {
    if (row >= rect.y + rect.h - 1) break;
    const isSelected = selected(item);
    if (isSelected) canvas.fill(rect.x + 1, row, rect.w - 2, 1, { bg: palette.selection, fg: palette.text });
    paintRow(canvas, row, item, isSelected);
    if (rowHitboxes) rowRects.set(item.id, { x: rect.x + 1, y: row, w: rect.w - 2, h: 1 });
    row++;
  }
  if (!items.length) {
    rich(canvas, rect.x + 2, rect.y + 1, rect.w - 4, [[emptyText, { fg: palette.faint }]], palette, palette.panel);
  }
  const barGeometry = scrollbarGeometry({ y: rect.y + 1, trackHeight: viewport, viewport, content: items.length, offset });
  const bar = barGeometry ? { x: rect.x + rect.w - 2, w: 1, ...barGeometry } : null;
  if (bar) drawScrollbar(canvas, bar, palette);
  return { viewportH: viewport, contentH: items.length, offset, maxScroll, bar, region, rowRects };
}

function renderNarrowRunList(canvas, rect, snapshot, ui, currentRun, { palette, language, focused = false }) {
  const runs = snapshot?.runs ?? [];
  const selectedRunId = currentRun?.id;
  return renderNarrowList(canvas, rect, {
    title: t(language, 'runs'),
    items: runs,
    ui,
    scrollKey: 'runsScroll',
    palette,
    focused,
    // RUNS and TASKS share the workflow-empty copy; CELLS uses its own key.
    emptyText: t(language, 'noWorkflow'),
    selected: run => run.id === selectedRunId,
    rowHitboxes: true,
    paintRow(canvas, row, run, selected) {
      const stats = runStats(run);
      const status = entityState(run, 'pending');
      const virtual = isVirtualRun(run);
      const color = virtual ? palette.accent2 : statusColor(palette, status);
      const suffix = stats?.percentKnown
        ? `${stats.percent}%`
        : (stats?.counts.running ?? 0) === 0 && (stats?.counts.suspended ?? 0) > 0
          ? t(language, 'suspendedCount', { count: stats.counts.suspended })
          : t(language, 'runningCount', { count: stats?.counts.running ?? 0 });
      rich(canvas, rect.x + 2, row, Math.max(1, rect.w - 4), [
        [`${selected ? '▸' : ' '} `, { fg: selected ? palette.accent : palette.faint, bold: selected }],
        [`${virtual ? ' ' : statusIcon(status)} `, { fg: color, bold: true }],
        [fit(displayRunName(run, language), Math.max(8, rect.w - 22)), { fg: selected ? palette.white : palette.text, bold: selected }],
        ...(virtual ? [[` ${t(language, 'virtualRunBadge')}`, { fg: palette.accent2, bold: true }]] : []),
        [` ${fit(suffix, 12)}`, { fg: palette.faint }],
      ], palette, selected ? palette.selection : palette.panel);
    },
  });
}

function renderNarrowCellList(canvas, rect, snapshot, ui, currentRun, { palette, language, focused = false }) {
  const nodes = currentRun?.nodes ?? [];
  const viewport = Math.max(1, rect.h - 2);
  const layoutHidden = isVirtualRun(currentRun) ? Math.max(0, nodes.length - viewport) : 0;
  const cap = isVirtualRun(currentRun) && currentRun.virtual?.omittedNodes
    ? ` · ${t(language, 'virtualGraphOmitted', { count: currentRun.virtual.omittedNodes })}`
      + ` · ${t(language, 'virtualGraphHidden', { count: layoutHidden })}`
    : '';
  const title = currentRun
    ? `${t(language, 'cells')} · ${fit(`${displayRunName(currentRun, language)}${cap}`, Math.max(6, rect.w - 12))}`
    : t(language, 'cells');
  return renderNarrowList(canvas, rect, {
    title,
    items: nodes,
    ui,
    scrollKey: 'cellsScroll',
    palette,
    focused,
    emptyText: t(language, 'noCells'),
    selected: node => node.id === ui.selectedNodeId,
    rowHitboxes: true,
    paintRow(canvas, row, node, selected) {
      const status = entityState(node, 'unknown');
      const suffix = percentInfo(node, language).known ? percentInfo(node, language).label : statusLabel(language, status);
      rich(canvas, rect.x + 2, row, Math.max(1, rect.w - 4), [
        [`${selected ? '▸' : ' '} `, { fg: selected ? palette.accent : palette.faint, bold: selected }],
        [`${statusIcon(status)} `, { fg: statusColor(palette, status), bold: true }],
        [fit(node.label, Math.max(8, rect.w - 20)), { fg: selected ? palette.white : palette.text, bold: selected }],
        [` ${fit(suffix, 9)}`, { fg: palette.faint }],
      ], palette, selected ? palette.selection : palette.panel);
    },
  });
}

function renderNarrowTaskList(canvas, rect, snapshot, ui, currentRun, { palette, language, focused = false }) {
  const tasks = orphanNavTasks(snapshot);
  const title = isVirtualRun(currentRun)
    ? `${t(language, 'tasks')} · ${t(language, 'taskScopeUnattached')}`
    : t(language, 'tasks');
  // Narrow TASKS rows are keyboard-only by contract: render.mjs registers the
  // tasks region and scrollbar, but hitboxes.tasks stays empty (pinned by
  // test/ia.test.mjs), so this painter receives no row hitbox map.
  return renderNarrowList(canvas, rect, {
    title,
    items: tasks,
    ui,
    scrollKey: 'tasksScroll',
    palette,
    focused,
    emptyText: t(language, 'noWorkflow'),
    selected: task => task.id === ui.selectedTaskId,
    paintRow(canvas, row, task, selected) {
      const status = entityState(task, 'pending');
      const progress = percentInfo(task, language);
      const suffix = progress.known ? progress.label : statusLabel(language, status);
      rich(canvas, rect.x + 2, row, Math.max(1, rect.w - 4), [
        [`${selected ? '▸' : ' '} `, { fg: selected ? palette.accent : palette.faint, bold: selected }],
        [`${statusIcon(status)} `, { fg: statusColor(palette, status), bold: true }],
        [fit(task.description, Math.max(8, rect.w - 22)), { fg: selected ? palette.white : palette.text, bold: selected }],
        [` ${fit(suffix, 11)}`, { fg: palette.faint }],
      ], palette, selected ? palette.selection : palette.panel);
    },
  });
}

export function renderNarrowDuty(canvas, rect, snapshot, ui, opts) {
  const h = Math.max(6, rect.h);
  // Orphan tasks are invisible in the wide sidebar-free duty layout. Paint
  // them beside RUNS/CELLS whenever they exist; a task-only capture has no run
  // row to anchor the eyebrow, so an empty TASKS frame is still painted.
  const hasOrphans = orphanNavTasks(snapshot).length > 0;
  const paintTasks = hasOrphans || (snapshot?.runs?.length ?? 0) === 0;
  let runsH = h >= 16 ? clamp(Math.floor(h * 0.19), 3, 7) : 3;
  let cellsH = h >= 16 ? clamp(Math.floor(h * 0.19), 3, 7) : 3;
  let tasksH = paintTasks ? (h >= 16 ? clamp(Math.floor(h * 0.16), 3, 6) : 3) : 0;
  if (!paintTasks && runsH + cellsH + 3 > h) {
    runsH = 2;
    cellsH = 2;
  }
  // Keep the duty body readable on short terminals: shrink the TASKS list
  // first, then RUNS/CELLS, but never below the existing two-row floor.
  while (paintTasks && runsH + cellsH + tasksH + 4 > h && tasksH > 2) tasksH--;
  while (paintTasks && runsH + cellsH + tasksH + 4 > h && runsH > 2) runsH--;
  while (paintTasks && runsH + cellsH + tasksH + 4 > h && cellsH > 2) cellsH--;
  const tasksPainted = tasksH > 0;
  const detailsH = Math.max(2, h - runsH - cellsH - tasksH);
  const runsRect = { ...rect, h: runsH };
  const cellsRect = { ...rect, y: rect.y + runsH, h: cellsH };
  const tasksRect = tasksPainted
    ? { ...rect, y: rect.y + runsH + cellsH, h: tasksH }
    : null;
  const detailsRect = { ...rect, y: rect.y + runsH + cellsH + tasksH, h: detailsH };
  const runsList = snapshot?.runs ?? [];
  const currentRun = runsList[clamp(ui.runIndex ?? 0, 0, Math.max(0, runsList.length - 1))];
  const runs = renderNarrowRunList(canvas, runsRect, snapshot, ui, currentRun, {
    ...opts, focused: ui.focus === 'runs',
  });
  const cells = renderNarrowCellList(canvas, cellsRect, snapshot, ui, currentRun, {
    ...opts, focused: ui.focus === 'cells',
  });
  const tasks = tasksRect
    ? renderNarrowTaskList(canvas, tasksRect, snapshot, ui, currentRun, {
      ...opts, focused: ui.focus === 'tasks',
    })
    : null;
  const details = renderDuty(canvas, detailsRect, snapshot, ui, opts);
  return { runs, cells, tasks, details, detailsRect };
}

export function renderDuty(canvas, rect, snapshot, ui, { now, time, motion = true, palette, language, freshness, buffers }) {
  const selection = resolveSelection(snapshot, ui, { allowRunFallback: true });
  const status = selectionStatus(selection);
  const label = selection.showTask ? selection.task.description
    : selection.node ? selection.node.label
      : selection.run ? displayRunName(selection.run, language) : t(language, 'noWorkflow');
  // The narrow panel names what it actually shows: a task, the current node, a
  // run overview, or details. "DUTY" was an internal layout name, not a subject.
  const title = selection.showTask
    ? t(language, 'taskTitle', { id: selection.task.id })
    : selection.node
      ? t(language, 'currentNodeTitle', { label })
      : selection.run
        ? t(language, 'runTitle', { name: label })
        : t(language, 'detailsTitle');
  const badge = status ? statusLabel(language, status) : null;
  // DUTY is the structural name of this narrow region; `details` is the focus
  // value used by the viewer and the 1/2/3 duty key. Accept both spellings so
  // a caller that names the region literally still gets the non-color glyph.
  const focused = ui.focus === 'details' || ui.focus === 'duty';
  // A non-color focus glyph keeps the active surface visible with --no-color,
  // where border and title color collapse to the same attributes.
  const shownTitle = focused ? `▸ ${title}` : title;
  const viewportH = Math.max(1, rect.h - 3);
  const measureH = Math.min(2048, Math.max(rect.h + 8, 128));
  const body = scratchCanvas(buffers, 'body', rect.w, measureH, palette);
  dutyBody(body, { x: 0, y: 0, w: rect.w, h: measureH }, snapshot, ui, {
    now, time, motion, palette, language, viewportH, freshness,
  });
  let lastUsed = -1;
  for (let row = measureH - 1; row >= 2; row--) {
    if (body.cells[row].some(cell => !cell.cont && cell.ch !== ' ')) {
      lastUsed = row;
      break;
    }
  }
  const contentH = Math.max(0, lastUsed + 1 - 2);
  const maxScroll = Math.max(0, contentH - viewportH);
  const offset = scrollOffset(ui.detailsScroll, maxScroll);
  const inner = scratchCanvas(buffers, 'inner', rect.w, rect.h, palette);
  const local = { x: 0, y: 0, w: rect.w, h: rect.h };
  inner.fill(local.x, local.y, local.w, local.h, { bg: palette.panel, fg: palette.text });
  inner.blit(body, 0, -offset, { x: 1, y: 2, w: rect.w - 2, h: viewportH });
  panelFrame(inner, local, shownTitle, { palette, focused, badge });
  const barGeometry = scrollbarGeometry({
    y: 2, trackHeight: viewportH, viewport: viewportH, content: contentH, offset,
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
  return { viewportH, contentH, offset, maxScroll, bar };
}
