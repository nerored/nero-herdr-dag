import { commandItems, filterCommands } from './commands.mjs';
import { rich } from './frame-primitives.mjs';
import { languageLabel, t } from './i18n.mjs';
import { modeFor } from './model.mjs';
import { pulse, statusColor, statusIcon } from './theme.mjs';
import { clamp, fit, width as textWidth, wrap } from './text.mjs';
import { filterSwitcher, reconcileSwitcher, switcherItems } from './view-state.mjs';
// The pure render-view leaf owns the nav/scroll helpers and the two pure
// formatters; renderApp calls these painters. Overlays never import the render
// entry point, so the module graph stays acyclic.
import { capturedDisplay, modeName, navTasks, scrollOffset } from './render-view.mjs';

// 中文说明：模态打开时先失效底层命中框；所有弹层共用 modalFrame/modalListFrame，
// 仅 tour 通过参数保留半透明背景与静态边框等刻意差异。
// A modal owns the pointer while it is open: every row hitbox painted under it
// must stop matching. `hints` is the stronger reset the full-screen switcher
// uses, because it also replaces the footer hints and the settings entry.
export function invalidateOverlayHitboxes(hitboxes, { hints = false } = {}) {
  hitboxes.nodes.clear();
  hitboxes.stations?.clear();
  hitboxes.runs.clear();
  hitboxes.regions.clear();
  hitboxes.scrollbars.clear();
  hitboxes.context = {};
  if (!hints) return;
  hitboxes.helpHint = null;
  hitboxes.selectHint = null;
  hitboxes.clearHint = null;
  hitboxes.helpPanel = null;
  hitboxes.settings = null;
  hitboxes.settingsOptions.clear();
}

// Shared modal chrome: scrim, centering, panel fill, pulsing/static border,
// title, and panel hitbox. Tour keeps its own alpha and static border through
// the options instead of duplicating the frame.
export function modalFrame(canvas, width, height, {
  palette, time = 0, motion = true, title, alpha = 0.58, w, h, x, y,
  staticBorder = false, hitboxes, hitboxKey,
}) {
  canvas.fadeRect(0, 0, width, height, alpha, palette.bg);
  const left = x ?? Math.floor((width - w) / 2);
  const top = y ?? Math.floor((height - h) / 2);
  canvas.fill(left, top, w, h, { bg: palette.panelAlt, fg: palette.text });
  canvas.box(left, top, w, h, {
    border: staticBorder || !motion ? palette.accent : pulse(palette.accent, time / 700, 0.3),
    bg: palette.panelAlt,
    title,
    titleColor: palette.accent,
    double: true,
  });
  if (hitboxes && hitboxKey) hitboxes[hitboxKey] = { x: left, y: top, w, h };
  return { x: left, y: top, w, h };
}

// Shared modal list scaffold: modal frame plus optional count badge, filter
// row, list bounds/viewport, selection fill, and row hitbox registration.
// Painters keep their own row shapes and intentional padding differences.
export function modalListFrame(canvas, width, height, {
  palette, time = 0, motion = true, title, alpha = 0.58, w, h, x, y,
  staticBorder = false, hitboxes, panelKey,
  count, filter = null, listHitboxKey,
  listTopOffset = 2, listBottomOffset = 2,
}) {
  const rect = modalFrame(canvas, width, height, {
    palette, time, motion, title, alpha, w, h, x, y, staticBorder, hitboxes, hitboxKey: panelKey,
  });
  const left = rect.x;
  const top = rect.y;
  if (count !== undefined && count !== null) {
    const countText = ` ${count} `;
    canvas.put(left + rect.w - 1 - textWidth(countText), top, countText, {
      fg: palette.faint, bg: palette.panelAlt,
    });
  }
  let filterRow;
  if (filter) {
    filterRow = top + 1;
    canvas.fill(left + 1, filterRow, rect.w - 2, 1, { bg: palette.selection, fg: palette.text });
    rich(canvas, left + 2, filterRow, rect.w - 4, filter.parts, palette, palette.selection);
    if (hitboxes && filter.hitboxKey) {
      hitboxes[filter.hitboxKey] = { x: left + 1, y: filterRow, w: rect.w - 2, h: 1 };
    }
  }
  if (hitboxes && listHitboxKey) hitboxes[listHitboxKey] = new Map();
  const listTop = top + listTopOffset;
  const listBottom = top + rect.h - listBottomOffset;
  const viewport = Math.max(1, listBottom - listTop);
  return {
    ...rect,
    listTop,
    listBottom,
    viewport,
    filterRow,
    selectRow(row, { inset = 1, height = 1 } = {}) {
      canvas.fill(left + inset, row, rect.w - inset * 2, height, {
        bg: palette.selection, fg: palette.text,
      });
      return palette.selection;
    },
    rowHitbox(key, row, { inset = 1, height = 1 } = {}) {
      const entry = { x: left + inset, y: row, w: rect.w - inset * 2, h: height };
      if (hitboxes && listHitboxKey) hitboxes[listHitboxKey].set(key, entry);
      return entry;
    },
  };
}

function renderHelp(canvas, width, height, {
  palette, time, motion, language, snapshot, helpScroll = 0, viewLayer = 'agent',
}, hitboxes) {
  const layer = viewLayer === 'dag' ? 'dag' : 'agent';
  const w = Math.min(68, width - 4);
  // 33 documented rows plus the pinned data line. A 36-row box holds 32 list
  // rows, so 42-row terminals scroll by one row and shorter ones scroll more.
  const h = Math.min(36, height - 3);
  const { x, y, listTop, viewport } = modalListFrame(canvas, width, height, {
    palette, time, motion, title: t(language, 'helpTitle'), w, h,
    hitboxes, panelKey: 'helpPanel',
  });
  const lines = [
    [t(language, 'helpGroupMove'), ''],
    ['↑/↓  j/k', t(language, 'helpScroll')],
    ['PgUp / PgDn', t(language, 'helpPage')],
    ['g / G  Home/End', t(language, 'helpJump')],
    ['Tab / Shift-Tab', t(language, 'helpSelect')],
    [t(language, 'helpGroupView'), ''],
    ['Click', t(language, 'helpClick')],
    ['m', t(language, 'helpMouseSelection')],
    ['Mouse wheel', t(language, 'helpWheel')],
    ['← / →', t(language, 'helpRun')],
    ['Space / Enter', t(language, 'helpFold')],
    ['d', t(language, 'helpVerbose')],
    ['e / Esc', t(language, 'helpDetails')],
    ['w', t(language, 'helpGraphView')],
    ['v / /', t(language, 'helpSwitcher')],
    ['f', t(language, 'helpFollow')],
    ['S', t(language, 'helpSidebar')],
    [t(language, 'helpGroupActions'), ''],
    ['t', t(language, 'helpTaskFocus')],
    ['T', t(language, 'helpCompleted')],
    ['1–5', t(language, 'helpFilters')],
    ['1 / 2 / 3 / 4', t(language, layer === 'dag' ? 'helpDutyFocusDag' : 'helpDutyFocusAgent')],
    ['z', t(language, 'helpFocusNode')],
    ['n / N', t(language, 'helpNodes')],
    ['[ / ]', t(language, 'helpSections')],
    ['c / p / o', t(language, 'helpDiagnosis')],
    ['x / X / u', t(language, 'helpClearCompleted')],
    ['s', t(language, 'helpSettings')],
    ['r', t(language, 'helpDemo')],
    [t(language, 'helpGroupSystem'), ''],
    [':', t(language, 'helpPalette')],
    ['? / Esc', t(language, 'helpClose')],
    ['q', t(language, 'helpQuit')],
  ];
  const visibleRows = viewport;
  const total = lines.length;
  const maxScroll = Math.max(0, total - visibleRows);
  const scroll = scrollOffset(helpScroll, maxScroll);
  if (maxScroll > 0) {
    const position = t(language, 'helpPosition', {
      start: scroll + 1,
      end: Math.min(total, scroll + visibleRows),
      total,
    });
    canvas.put(Math.max(x + 2, x + w - 3 - textWidth(position)), y, position, {
      fg: palette.faint, bg: palette.panelAlt, dim: true,
    });
  }
  let row = listTop;
  for (const [key, description] of lines.slice(scroll, scroll + visibleRows)) {
    if (!description) {
      canvas.put(x + 3, row, key, { fg: palette.accent2, bg: palette.panelAlt, bold: true });
      row++;
      continue;
    }
    // Keep the demo-data footer row intact on short terminals.
    if (row >= y + h - 2) break;
    canvas.put(x + 3, row, fit(key, 18), { fg: palette.accent, bg: palette.panelAlt, bold: true });
    canvas.put(x + 23, row, fit(description, w - 26), { fg: palette.text, bg: palette.panelAlt });
    row++;
  }
  const dataLine = modeFor(snapshot) === 'demo'
    ? t(language, 'demoData')
    : t(language, 'helpDataSource', {
      mode: modeName(modeFor(snapshot), language),
      origin: snapshot?.provenance?.origin ?? t(language, 'provenanceUnavailable'),
      time: capturedDisplay(snapshot?.provenance?.capturedAt) ?? t(language, 'provenanceUnavailable'),
    });
  canvas.put(x + 3, y + h - 2, fit(dataLine, w - 6), {
    fg: palette.faint, bg: palette.panelAlt, dim: true,
  });
  return { scroll, maxScroll, visibleRows, total };
}

function renderSettingsMenu(canvas, width, height, {
  palette, time, motion, language, index, animation, themeName,
}, hitboxes) {
  const w = Math.min(48, width - 4);
  const h = Math.min(11, height - 3);
  const frame = modalListFrame(canvas, width, height, {
    palette, time, motion, title: t(language, 'settings'), w, h,
    hitboxes, listHitboxKey: 'settingsOptions', listTopOffset: 3, listBottomOffset: 2,
  });
  const { x, y, w: frameW } = frame;
  const items = [
    { id: 'theme', label: t(language, 'theme'), value: themeName ?? palette.name },
    {
      id: 'animation',
      label: t(language, 'animation'),
      // Motion is not persisted yet, so the row says so instead of implying
      // Theme/Language-style durability.
      value: t(language, 'animationSession', { value: t(language, animation ? 'on' : 'off') }),
    },
    { id: 'language', label: t(language, 'language'), value: languageLabel(language) },
  ];
  items.forEach((item, itemIndex) => {
    const row = y + 3 + itemIndex;
    const selected = itemIndex === index;
    const bg = selected ? frame.selectRow(row, { inset: 2 }) : palette.panelAlt;
    canvas.put(x + 3, row, fit(`${selected ? '▸ ' : '  '}${item.label}: ${item.value}`, frameW - 8), {
      fg: selected ? palette.white : palette.text,
      bg,
      bold: selected,
    });
    frame.rowHitbox(item.id, row, { inset: 2 });
  });
  canvas.put(x + 3, y + h - 2, fit(t(language, 'settingsHint'), frameW - 6), {
    fg: palette.faint, bg: palette.panelAlt, dim: true,
  });
}

export function switcherView(snapshot, ui) {
  const run = snapshot?.runs?.[clamp(ui?.runIndex ?? 0, 0, Math.max(0, (snapshot?.runs?.length ?? 0) - 1))];
  const all = switcherItems(snapshot, ui?.switcher?.frozenKeys, {
    preferRunId: run?.id,
    tasks: navTasks(snapshot),
    language: ui?.language,
  });
  const items = filterSwitcher(all, ui?.switcher?.query);
  return { items, activeKey: reconcileSwitcher(items, ui?.switcher?.activeKey) };
}

function renderSwitcher(canvas, width, height, snapshot, ui, { palette, time, motion, language }, hitboxes) {
  const { items, activeKey } = switcherView(snapshot, ui);
  const query = String(ui.switcher?.query ?? '');
  const w = Math.min(78, width - 4);
  const h = Math.min(Math.max(12, height - 4), 26);
  const filterLabel = t(language, 'switcherFilter');
  const frame = modalListFrame(canvas, width, height, {
    palette, time, motion, title: t(language, 'finderTitle'), w, h,
    hitboxes, panelKey: 'switcherPanel', count: items.length, listHitboxKey: 'switcher',
    filter: {
      hitboxKey: 'switcherFilter',
      parts: [
        [`/ ${filterLabel} `, { fg: palette.faint }],
        [query || ' ', { fg: palette.white, bold: Boolean(query) }],
        [query ? '' : '▏', { fg: palette.accent }],
      ],
    },
  });
  const { x, w: frameW, listTop, listBottom, viewport } = frame;
  const rows = [];
  let lastKind;
  for (const item of items) {
    if (item.kind !== lastKind) {
      rows.push({
        header: item.kind === 'run' ? t(language, 'switcherRuns')
          : item.kind === 'node' ? t(language, 'switcherNodes')
            : t(language, 'switcherTasks'),
      });
      lastKind = item.kind;
    }
    rows.push({ item });
  }
  const activeRow = Math.max(0, rows.findIndex(row => row.item?.key === activeKey));
  const maxScroll = Math.max(0, rows.length - viewport);
  const offset = clamp(activeRow - Math.floor(viewport / 2), 0, maxScroll);
  if (!items.length) {
    rich(canvas, x + 3, listTop, frameW - 6, [
      [t(language, 'switcherEmpty'), { fg: palette.faint, dim: true }],
    ], palette, palette.panelAlt);
  }
  let row = listTop;
  for (const entry of rows.slice(offset, offset + viewport)) {
    if (row >= listBottom) break;
    if (entry.header !== undefined) {
      rich(canvas, x + 2, row, frameW - 4, [
        [entry.header, { fg: palette.accent2, bold: true }],
        [' ', { fg: palette.faint }],
        ['─'.repeat(Math.max(0, frameW - textWidth(entry.header) - 5)), { fg: palette.border }],
      ], palette, palette.panelAlt);
      row++;
      continue;
    }
    const { item } = entry;
    const selected = item.key === activeKey;
    const bg = selected ? frame.selectRow(row) : palette.panelAlt;
    const itemColor = statusColor(palette, item.status);
    const detail = item.detail ? fit(item.detail, Math.max(8, Math.floor(frameW * 0.32))) : '';
    const labelWidth = Math.max(10, frameW - 10 - (detail ? textWidth(detail) + 2 : 0));
    rich(canvas, x + 2, row, frameW - 4, [
      [`${selected ? '▸' : ' '} `, { fg: selected ? palette.accent : palette.faint, bold: selected }],
      [`${statusIcon(item.status)} `, { fg: itemColor, bold: true }],
      [fit(item.label, labelWidth), { fg: selected ? palette.white : palette.text, bold: selected }],
      ...(detail ? [[`  ${detail}`, { fg: palette.faint }]] : []),
    ], palette, bg);
    frame.rowHitbox(item.key, row);
    row++;
  }
  rich(canvas, x + 3, frame.y + frame.h - 2, frameW - 6, [
    [t(language, 'finderHint'), { fg: palette.faint, dim: true }],
  ], palette, palette.panelAlt);
  return { items, activeKey };
}

export function renderPalette(canvas, width, height, ui, { palette, time, motion, language }, hitboxes) {
  const items = filterCommands(commandItems(language), ui.paletteFilter);
  const activeIndex = items.length ? clamp(ui.paletteIndex ?? 0, 0, items.length - 1) : 0;
  const w = Math.min(64, width - 4);
  const h = Math.min(22, Math.max(10, height - 4));
  const frame = modalListFrame(canvas, width, height, {
    palette, time, motion, title: t(language, 'paletteTitle'), w, h,
    hitboxes, panelKey: 'palettePanel', count: items.length, listHitboxKey: 'palette',
    filter: {
      hitboxKey: 'paletteFilter',
      parts: [
        [': ', { fg: palette.accent }],
        [ui.paletteFilter || t(language, 'paletteFilter'), {
          fg: ui.paletteFilter ? palette.white : palette.faint,
          bold: Boolean(ui.paletteFilter),
        }],
      ],
    },
  });
  const { x, w: frameW, listTop, listBottom, viewport } = frame;
  if (!items.length) {
    rich(canvas, x + 3, listTop, frameW - 6, [[t(language, 'paletteEmpty'), { fg: palette.faint, dim: true }]], palette, palette.panelAlt);
  }
  const offset = clamp(activeIndex - Math.floor(viewport / 2), 0, Math.max(0, items.length - viewport));
  let row = listTop;
  for (const item of items.slice(offset, offset + viewport)) {
    if (row >= listBottom) break;
    const selected = item.id === items[activeIndex]?.id;
    const bg = selected ? frame.selectRow(row) : palette.panelAlt;
    rich(canvas, x + 2, row, frameW - 4, [
      [`${selected ? '▸' : ' '} `, { fg: selected ? palette.accent : palette.faint, bold: selected }],
      [fit(item.label, frameW - 8), { fg: selected ? palette.white : palette.text, bold: selected }],
    ], palette, bg);
    frame.rowHitbox(item.id, row);
    row++;
  }
  rich(canvas, x + 3, frame.y + frame.h - 2, frameW - 6, [[t(language, 'paletteHint'), { fg: palette.faint, dim: true }]], palette, palette.panelAlt);
  return { items, activeIndex };
}

function renderTour(canvas, width, height, ui, { palette, language }, hitboxes) {
  const step = clamp(ui.tour ?? 1, 1, 5);
  const steps = [
    t(language, 'tourStep1'),
    t(language, 'tourStep2'),
    t(language, 'tourStep3'),
    t(language, 'tourStep4'),
    t(language, 'tourStep5'),
  ];
  const w = Math.min(58, width - 4);
  const h = 8;
  const frame = modalListFrame(canvas, width, height, {
    palette, title: t(language, 'tourTitle'), alpha: 0.45, w, h,
    x: Math.floor((width - w) / 2), y: Math.max(2, height - h - 3),
    staticBorder: true, hitboxes, panelKey: 'tourPanel', count: `${step}/5`,
  });
  let row = frame.listTop;
  for (const line of wrap(steps[step - 1], frame.w - 6).slice(0, 3)) {
    rich(canvas, frame.x + 3, row, frame.w - 6, [[line, { fg: palette.text }]], palette, palette.panelAlt);
    row++;
  }
  rich(canvas, frame.x + 3, frame.y + frame.h - 2, frame.w - 6, [[t(language, 'tourNext'), { fg: palette.faint, dim: true }]], palette, palette.panelAlt);
}

export {
  renderHelp, renderSettingsMenu, renderSwitcher, renderTour,
};
