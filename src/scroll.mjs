const DEFAULT_TIME_CONSTANT_MS = 90;

import { movementKey } from './viewer-keymap.mjs';

// Pure key -> scroll intent mapping. The caller supplies the focus region and
// the current viewport metrics; this function performs no I/O and no clamping.
export function keyboardScrollTarget(key, focus, { pageSize = 1, maxScroll = 0 } = {}) {
  const region = focus === 'details' ? 'details' : focus === 'tasks' ? 'tasks' : 'graph';
  const movement = movementKey(key);
  if (movement === 'up' || movement === 'down') return { region, delta: movement === 'down' ? 1 : -1 };
  if (movement === 'pageup' || movement === 'pagedown') {
    return { region, delta: (movement === 'pagedown' ? 1 : -1) * Math.max(1, Math.round(pageSize)) };
  }
  if (movement === 'home' || movement === 'end') {
    return { region, delta: (movement === 'end' ? 1 : -1) * Math.max(0, Math.round(maxScroll)) };
  }
  if (key === 'g' || key === 'G') return { region, delta: (key === 'G' ? 1 : -1) * Math.max(0, Math.round(maxScroll)) };
  return null;
}
const DEFAULT_SNAP_DISTANCE = 1;

export function smoothScroll(current, target, elapsedMs, {
  timeConstant = DEFAULT_TIME_CONSTANT_MS,
  snapDistance = DEFAULT_SNAP_DISTANCE,
} = {}) {
  const from = Number.isFinite(current) ? current : 0;
  const to = Number.isFinite(target) ? target : from;
  if (from === to) return to;
  if (Math.abs(to - from) <= snapDistance) return to;

  const elapsed = Math.max(0, Number.isFinite(elapsedMs) ? elapsedMs : 0);
  const constant = Math.max(1, Number.isFinite(timeConstant) ? timeConstant : DEFAULT_TIME_CONSTANT_MS);
  const factor = 1 - Math.exp(-elapsed / constant);
  const next = from + (to - from) * factor;
  return Math.abs(to - next) < 0.01 ? to : next;
}

// Half-open pointer hit test: left/top inclusive, right/bottom exclusive.
// Iteration order is the region registration order; there is deliberately no
// default region, so an unassigned cell never scrolls anything.
export function regionAt(x, y, regions) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !regions) return null;
  for (const [id, rect] of regions) {
    if (!rect) continue;
    if (x >= rect.x && y >= rect.y && x < rect.x + rect.w && y < rect.y + rect.h) return id;
  }
  return null;
}

// Scrollbar hit testing deliberately returns the owning region and geometry,
// rather than treating the bar as a selection target.  Bars are registered in
// the same frame as regions and may be either a Map or an iterable pair list.
export function scrollbarAt(x, y, scrollbars) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !scrollbars) return null;
  const entries = typeof scrollbars.entries === 'function' ? scrollbars.entries() : scrollbars;
  for (const [region, bar] of entries) {
    if (!bar) continue;
    if (x >= bar.x && x < bar.x + (bar.w ?? 1) && y >= bar.y && y < bar.y + bar.h) {
      const thumbTop = bar.thumbTop ?? bar.y;
      const thumbH = bar.thumbH ?? bar.h;
      return { region, bar, thumb: y >= thumbTop && y < thumbTop + thumbH };
    }
  }
  return null;
}

export function scrollbarOffsetAt(bar, y) {
  if (!bar || !(bar.maxOffset > 0) || !(bar.h > 0)) return 0;
  const thumbH = Math.max(1, bar.thumbH ?? 1);
  const travel = Math.max(1, bar.h - thumbH);
  const position = Math.max(0, Math.min(travel, y - bar.y - Math.floor(thumbH / 2)));
  return Math.round((position / travel) * bar.maxOffset);
}

export function scrollbarDragOffset({ bar, startY, startOffset, y } = {}) {
  if (!bar || !(bar.maxOffset > 0)) return 0;
  const thumbH = Math.max(1, bar.thumbH ?? 1);
  const travel = Math.max(1, bar.h - thumbH);
  const start = Number.isFinite(startOffset) ? startOffset : 0;
  const delta = Number.isFinite(y) && Number.isFinite(startY) ? y - startY : 0;
  return Math.max(0, Math.min(bar.maxOffset, Math.round(start + (delta * bar.maxOffset) / travel)));
}

// Map a region offset to a one-cell-wide scrollbar thumb. The caller supplies
// the track's cell y/height; unitHeight lets the task list express its rows in
// items while the geometry stays in terminal cells.
export function scrollbarGeometry({
  y, trackHeight, viewport, content, offset, unitHeight = 1,
} = {}) {
  if (!(trackHeight > 0) || !(viewport > 0) || !(content > viewport)) return null;
  const maxOffset = content - viewport;
  const requested = Number.isFinite(offset) ? Math.round(offset) : 0;
  const clamped = Math.max(0, Math.min(maxOffset, requested));
  const thumbUnits = Math.max(
    1,
    Math.min(viewport, Math.floor((viewport * viewport) / content)),
  );
  const thumbTopUnits = Math.floor(((viewport - thumbUnits) * clamped) / maxOffset);
  return {
    y,
    h: trackHeight,
    thumbTop: y + thumbTopUnits * unitHeight,
    thumbH: thumbUnits * unitHeight,
    maxOffset,
    offset: clamped,
  };
}
