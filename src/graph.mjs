import { aggregateEdgeStatus, edgeStatus, entityState, layers } from './model.mjs';
import { graphScene, sceneSignature, stationHandoffStatus } from './graph-scene.mjs';
import { rainbowColor } from './theme.mjs';
import { paintTaskCell, taskCardHeight, stationCardHeight } from './graph-cells.mjs';

const WIRE_GLYPHS = {
  0: ' ', 1: '│', 2: '│', 3: '│',
  4: '─', 5: '┘', 6: '┐', 7: '┤',
  8: '─', 9: '└', 10: '┌', 11: '├',
  12: '─', 13: '┴', 14: '┬', 15: '┼',
};

// Higher code = worse base status at shared cells/junctions; the status marker
// and direction arrow stay single-cell so status and direction survive NO_COLOR output.
// 中文说明：连线状态按失败/阻塞/运行/等待/通过/混合显示；交叉或交汇处取最差基础状态，
// 高亮只归当前流光所属边。
const EDGE_STATUS_CODES = Object.freeze({ passed: 1, waiting: 2, mixed: 3, running: 4, blocked: 5, failed: 6 });
const EDGE_STATUS_BY_CODE = Object.freeze(['', 'passed', 'waiting', 'mixed', 'running', 'blocked', 'failed']);
const EDGE_STATUS_MARKERS = Object.freeze({
  failed: '×', blocked: '◌', waiting: '▽', running: '▼', passed: '✓', mixed: '◆',
});
const EDGE_STATUS_COLOR_KEYS = Object.freeze({
  failed: 'failed', blocked: 'blocked', running: 'running', waiting: 'pending', passed: 'completed', mixed: 'borderHot',
});
function edgeStatusCode(status) { return EDGE_STATUS_CODES[status] ?? EDGE_STATUS_CODES.waiting; }
function edgeStatusColor(palette, status) {
  return palette[EDGE_STATUS_COLOR_KEYS[status] ?? 'borderHot'] ?? palette.borderHot;
}
function edgeMarker(status) { return EDGE_STATUS_MARKERS[status] ?? EDGE_STATUS_MARKERS.waiting; }
// 中文说明：目标端只画进入卡片的方向箭头；连线状态由线身中段的 ✓/×/◌/▽/▼/◆ 标记与颜色表达，
// 避免把状态勾画在卡片正下方被误读为工作站徽章。
const EDGE_DIRECTION_ARROWS = Object.freeze({ up: '↑', down: '↓', left: '←', right: '→' });
function edgeDirectionArrow(from, to) {
  if (to.y < from.y) return EDGE_DIRECTION_ARROWS.up;
  if (to.y > from.y) return EDGE_DIRECTION_ARROWS.down;
  if (to.x > from.x) return EDGE_DIRECTION_ARROWS.right;
  if (to.x < from.x) return EDGE_DIRECTION_ARROWS.left;
  return EDGE_DIRECTION_ARROWS.down;
}

// A state file can describe thousands of layers, and layout runs
// synchronously in the render path. Bound the canvas height so the per-frame
// Canvas + wire grid cannot grow without limit; nodes past the cap are simply
// not laid out (the graph is scroll-bounded either way).
// 中文说明：布局行数与 A* 路由状态都有硬预算；超限时边退化为确定性 stub，避免单帧卡死。
const MAX_LAYOUT_ROWS = 4096;
// A* routing is bounded: on a very tall wrapped graph the corridor search can
// visit hundreds of thousands of states per edge. Past this budget the edge
// falls back to the deterministic stub instead of freezing the frame.
const MAX_ROUTE_STATES = 5_000;
// The floor is per edge; small layouts can afford a much larger corridor
// search, so give the whole layout a fixed state budget instead of starving a
// 16-edge demo to keep a 185-edge stress graph bounded.
const ROUTE_STATE_BUDGET = 1_000_000;

// Port OmO's working-status shimmer verbatim: an 11-cell raised-cosine band
// sweeps a padded path every 2 seconds. The room before and after the path is
// deliberate; it lets the band enter and leave without popping at an endpoint.
const SHIMMER_PADDING = 10;
const SHIMMER_BAND_HALF_WIDTH = 5;
const SHIMMER_SWEEP_MS = 2000;

function shimmerSweep(total, time) {
  const period = total + SHIMMER_PADDING * 2;
  return ((Math.max(0, time) % SHIMMER_SWEEP_MS) / SHIMMER_SWEEP_MS) * period;
}

// Intensity is nonzero only when the padded sweep lands within one band half
// width of a cell, so the animation loop can visit that closed distance
// window instead of every cell of every wire. The window is inclusive and
// clipped to the cells that exist; callers still skip intensity 0 at the
// window edges, exactly as the per-cell function does.
export function wireShimmerBand(total, time) {
  const sweep = shimmerSweep(total, time);
  return {
    start: Math.max(0, Math.ceil(sweep - SHIMMER_PADDING - SHIMMER_BAND_HALF_WIDTH)),
    end: Math.min(total - 1, Math.floor(sweep - SHIMMER_PADDING + SHIMMER_BAND_HALF_WIDTH)),
  };
}

export function wireShimmerIntensity(distance, total, time) {
  const bandDistance = Math.abs(distance + SHIMMER_PADDING - shimmerSweep(total, time));
  if (bandDistance > SHIMMER_BAND_HALF_WIDTH) return 0;
  return 0.5 * (1 + Math.cos(Math.PI * (bandDistance / SHIMMER_BAND_HALF_WIDTH)));
}

// Wire cells live in parallel typed arrays. A per-cell object for every row
// and column dominated both allocation and GC on every frame. Edge ids
// (1-based) record which edge contributed each arm, so a true junction can be
// told apart from two independent wires crossing.
//
// A raster covers one viewport window of one layout: rows [top, top + rows).
// The static arrays (bits, arrow flags, edge ownership, box coverage) are
// built once per layout and viewport; only flowAmounts is rewritten per frame
// for the shimmer. The window bounds the memory to the rows the pane can
// show, and the canvas cannot paint a cell outside the window either way,
// so clipping the raster is byte-identical to the full-height grid.
// 中文说明：线栅格只覆盖当前视口窗口；静态数组按布局/窗口复用，每帧只重写 flowAmounts，
// edge id 用于区分真实交叉点与两条独立线。
class WireRaster {
  constructor(width, height, top, rows) {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.top = Math.max(0, Math.min(this.height, Math.floor(top)));
    this.rows = Math.max(0, Math.min(this.height - this.top, Math.floor(rows)));
    const size = this.width * this.rows;
    this.bits = new Uint8Array(size);
    this.arrowFlags = new Uint8Array(size);
    this.arrowStatuses = new Uint8Array(size);
    this.arrowOwners = new Uint32Array(size);
    this.arrowGlyphs = new Uint16Array(size);
    this.markerFlags = new Uint8Array(size);
    this.markerStatuses = new Uint8Array(size);
    this.markerOwners = new Uint32Array(size);
    this.cellStatuses = new Uint8Array(size);
    this.flowAmounts = new Float32Array(size);
    this.flowEdges = new Uint32Array(size);
    this.flowLocalBits = new Uint8Array(size);
    this.flowDistances = new Uint32Array(size);
    this.vFirst = new Uint32Array(size);
    this.hFirst = new Uint32Array(size);
    this.vMulti = new Uint8Array(size);
    this.hMulti = new Uint8Array(size);
    this.covered = new Uint8Array(size);
    // Filled by buildWireRaster: one cached flow-cell list per edge. The
    // geometry cache owns the lifetime, so a reused raster never re-walks a
    // wire just to animate it.
    this.flowCells = [];
  }

  resetFlow() {
    this.flowAmounts.fill(0);
    this.flowEdges.fill(0);
    this.flowLocalBits.fill(0);
    this.flowDistances.fill(0);
  }

  index(x, y) {
    return (y - this.top) * this.width + x;
  }

  inBounds(x, y) {
    return x >= 0 && y >= this.top && x < this.width && y < this.top + this.rows;
  }

  record(index, first, multi, edge) {
    const existing = first[index];
    if (existing === 0) first[index] = edge;
    else if (existing !== edge) multi[index] = 1;
  }

  add(x, y, bits, edge = 0, statusCode = 0) {
    if (!this.inBounds(x, y)) return;
    const index = this.index(x, y);
    this.bits[index] |= bits;
    if (statusCode > this.cellStatuses[index]) this.cellStatuses[index] = statusCode;
    if (!edge) return;
    if (bits & 3) this.record(index, this.vFirst, this.vMulti, edge);
    if (bits & 12) this.record(index, this.hFirst, this.hMulti, edge);
  }

  // Two independent edges meeting at a cell: one owns the vertical arm and a
  // different one the horizontal arm, and neither turns there. A fan-out or
  // merge either has one edge contributing both arms or several edges sharing
  // an orientation, so it stays a junction.
  crossing(index) {
    const vertical = this.vFirst[index];
    const horizontal = this.hFirst[index];
    return vertical !== 0 && horizontal !== 0 &&
      !this.vMulti[index] && !this.hMulti[index] && vertical !== horizontal;
  }

  path(points, edge = 0, statusCode = 0) {
    for (let index = 0; index < points.length - 1; index++) {
      const a = points[index];
      const b = points[index + 1];
      if (a.x === b.x) {
        if (a.y === b.y) continue;
        const down = b.y > a.y;
        // Endpoints contribute only the direction used by this segment. A
        // corner then has exactly its two incident arms; only genuine
        // junctions (several edges meeting) acquire a third or fourth arm.
        this.add(a.x, a.y, down ? 2 : 1, edge, statusCode);
        this.add(b.x, b.y, down ? 1 : 2, edge, statusCode);
        const from = Math.min(a.y, b.y);
        const to = Math.max(a.y, b.y);
        for (let y = from + 1; y < to; y++) this.add(a.x, y, 3, edge, statusCode);
      } else if (a.y === b.y) {
        const right = b.x > a.x;
        this.add(a.x, a.y, right ? 8 : 4, edge, statusCode);
        this.add(b.x, b.y, right ? 4 : 8, edge, statusCode);
        const from = Math.min(a.x, b.x);
        const to = Math.max(a.x, b.x);
        for (let x = from + 1; x < to; x++) this.add(x, a.y, 12, edge, statusCode);
      }
    }
  }

  arrow(x, y, edge = 0, statusCode = 0, glyph = EDGE_DIRECTION_ARROWS.down) {
    if (!this.inBounds(x, y)) return;
    const index = this.index(x, y);
    this.arrowFlags[index] = 1;
    const existing = this.arrowStatuses[index];
    if (statusCode > existing || (statusCode === existing && (!this.arrowOwners[index] || edge < this.arrowOwners[index]))) {
      this.arrowStatuses[index] = statusCode;
      this.arrowOwners[index] = edge;
      this.arrowGlyphs[index] = glyph.codePointAt(0);
    }
  }

  marker(x, y, edge = 0, statusCode = 0) {
    if (!this.inBounds(x, y)) return;
    const index = this.index(x, y);
    this.markerFlags[index] = 1;
    const existing = this.markerStatuses[index];
    if (statusCode > existing || (statusCode === existing && (!this.markerOwners[index] || edge < this.markerOwners[index]))) {
      this.markerStatuses[index] = statusCode;
      this.markerOwners[index] = edge;
    }
  }

  flow(x, y, amount, edge = 0, bits = 0, distance = 0) {
    if (!this.inBounds(x, y) || !(amount > 0)) return;
    const index = this.index(x, y);
    const current = this.flowAmounts[index];
    if (amount > current || (amount === current && edge && (!this.flowEdges[index] || edge < this.flowEdges[index]))) {
      this.flowAmounts[index] = amount;
      this.flowEdges[index] = edge;
      this.flowLocalBits[index] = bits;
      this.flowDistances[index] = distance;
    }
  }

  // Mark every viewport row a node box occupies. Boxes outside the window
  // need no coverage: the paint loop never visits their cells.
  cover(box) {
    const left = Math.max(0, box.x);
    const right = Math.min(this.width, box.x + box.w);
    const top = Math.max(this.top, box.y);
    const bottom = Math.min(this.top + this.rows, box.y + box.h);
    if (right <= left || bottom <= top) return;
    for (let y = top; y < bottom; y++) {
      const row = (y - this.top) * this.width;
      this.covered.fill(1, row + left, row + right);
    }
  }
}

// 中文说明：状态标记选在连线自身的直线中段（优先未被占用的格子，避开箭头/转角/交叉），
// 让标记与线连成一体；目标端只画方向箭头。
function wireMarkerCell(raster, cells, claimed) {
  const middle = (cells.length - 1) / 2;
  let available;
  let fallback;
  for (let offset = 1; offset < cells.length - 1; offset += 1) {
    const cell = cells[offset];
    if (cell.bits !== 3 && cell.bits !== 12) continue;
    if (!raster.inBounds(cell.x, cell.y)) continue;
    const index = raster.index(cell.x, cell.y);
    if (raster.bits[index] !== cell.bits || raster.arrowFlags[index]) continue;
    const key = cell.y * raster.width + cell.x;
    const distance = Math.abs(offset - middle);
    const candidate = { cell, key, distance, offset };
    if (!fallback || distance < fallback.distance || (distance === fallback.distance && offset < fallback.offset)) fallback = candidate;
    if (claimed.has(key)) continue;
    if (!available || distance < available.distance || (distance === available.distance && offset < available.offset)) available = candidate;
  }
  return available ?? fallback;
}

function markWireMarkers(raster, layout, statuses, claimed) {
  layout.edges.forEach((edge, index) => {
    if (edge.unrouted || edge.fallback || !Array.isArray(edge.points) || edge.points.length < 2) return;
    const cells = raster.flowCells[index];
    if (!cells || cells.length < 3) return;
    const choice = wireMarkerCell(raster, cells, claimed);
    if (!choice) return;
    // 中文说明：标记本身及其四邻格标为已占用，避免共享走廊上的相邻标记挤成一对。
    for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (raster.inBounds(choice.cell.x + dx, choice.cell.y + dy)) {
        claimed.add((choice.cell.y + dy) * raster.width + choice.cell.x + dx);
      }
    }
    const status = statuses[index] ?? edge.status ?? 'waiting';
    raster.marker(choice.cell.x, choice.cell.y, index + 1, edgeStatusCode(status));
  });
}

// Build the static half of the raster. Fallback edges stay unmarked exactly as
// before: an arrow on a stub would promise a route the router refused.
function buildWireRaster(layout, top, bottom, statuses = []) {
  const raster = new WireRaster(layout.width, layout.height, top, bottom - top);
  const claimed = new Set();
  layout.edges.forEach((edge, index) => {
    if (edge.unrouted || !Array.isArray(edge.points) || edge.points.length < 2) {
      raster.flowCells.push([]);
      return;
    }
    const status = statuses[index] ?? edge.status ?? 'waiting';
    const statusCode = edgeStatusCode(status);
    raster.path(edge.points, index + 1, statusCode);
    // The flow cells share the raster's geometry lifetime: a reused raster
    // never walks a wire again just to animate it.
    const cells = flowCells(edge.points);
    raster.flowCells.push(cells);
    if (edge.fallback) return;
    const end = edge.points.at(-1);
    if (!raster.inBounds(end.x, end.y)) return;
    claimed.add(end.y * raster.width + end.x);
    // 中文说明：两格短线上没有线身中点，退化为旧行为（终点画状态标记）。
    if (cells.length <= 2) {
      raster.marker(end.x, end.y, index + 1, statusCode);
      return;
    }
    raster.arrow(end.x, end.y, index + 1, statusCode, edgeDirectionArrow(edge.points.at(-2), end));
  });
  markWireMarkers(raster, layout, statuses, claimed);
  for (const box of layout.boxes.values()) raster.cover(box);
  flowCellCached = raster.flowCells.reduce((total, cells) => total + cells.length, 0);
  return raster;
}

// The raster is a pure function of the wire geometry: the canvas size, every
// node box rectangle, and every edge's polyline plus its fallback flag (edge
// order is the edge id, which decides junction ownership). Node/label/palette
// changes do not repaint a wire. A rebound layout after a snapshot refresh has
// new objects but the same geometry, so identity alone would rebuild every
// frame; comparing geometry keeps the cache useful without ever reusing a
// raster for a moved box, a changed route or a different viewport.
function sameWireGeometry(a, b) {
  if (a.width !== b.width || a.height !== b.height) return false;
  if (a.edges.length !== b.edges.length || a.boxes.size !== b.boxes.size) return false;
  for (let index = 0; index < a.edges.length; index++) {
    const left = a.edges[index];
    const right = b.edges[index];
    if (left.fallback !== right.fallback) return false;
    if (left.points.length !== right.points.length) return false;
    for (let point = 0; point < left.points.length; point++) {
      if (left.points[point].x !== right.points[point].x) return false;
      if (left.points[point].y !== right.points[point].y) return false;
    }
  }
  for (const [id, box] of a.boxes) {
    const other = b.boxes.get(id);
    if (!other) return false;
    if (other.x !== box.x || other.y !== box.y || other.w !== box.w || other.h !== box.h) return false;
  }
  return true;
}

// Exactly one raster is retained: the previous layout becomes garbage
// instead of staying in a growing map. The cap is therefore 1 (`capacity` in
// wireRasterStats); a new layout or viewport replaces the entry.
const WIRE_RASTER_CACHE_LIMIT = 1;
let sharedWireRaster = null;
let wireRasterBuilds = 0;
let wireRasterHits = 0;
// Flow-cell witnesses: allocation counts prove a reused raster owns its cell
// lists, and the skipped/evaluated counts prove a frame visits only the
// shimmer band instead of every wire cell.
let flowCellAllocations = 0;
let flowCellCached = 0;
let shimmerCellsSkipped = 0;
let shimmerCellsEvaluated = 0;
let shimmerZeroCells = 0;

function resolveEdgeStatuses(layout) {
  const edges = layout?.edges ?? [];
  if (layout?.perspective === 'agent') {
    const stations = new Map();
    const states = new Map();
    for (const box of layout.boxes?.values?.() ?? []) {
      const station = box?.station;
      if (!station?.members) continue;
      const stationKey = box.stationKey ?? station.key;
      if (stationKey != null) stations.set(stationKey, station);
      for (const member of station.members) {
        const id = member.nodeId ?? member.node?.id;
        if (id != null) states.set(id, entityState(member.node ?? member.task, 'unknown'));
      }
    }
    return edges.map(edge => {
      if (Array.isArray(edge.edges) && edge.edges.length && states.size) {
        const statuses = [];
        for (const item of edge.edges) {
          if (states.has(item.fromNode) && states.has(item.toNode)) {
            statuses.push(edgeStatus(states.get(item.fromNode), states.get(item.toNode)));
          }
        }
        if (statuses.length) return stationHandoffStatus(statuses, stations.get(edge.from), stations.get(edge.to));
      }
      return edge.status ?? 'waiting';
    });
  }
  const states = new Map();
  for (const [id, box] of layout?.boxes ?? []) {
    if (box?.node) states.set(id, entityState(box.node, 'unknown'));
  }
  return edges.map(edge => {
    if (states.has(edge.from) && states.has(edge.to)) {
      return edgeStatus(states.get(edge.from), states.get(edge.to));
    }
    return edge.status ?? 'waiting';
  });
}

function wireRasterFor(layout, top, bottom, statuses = []) {
  const cached = sharedWireRaster;
  const statusSignature = statuses.join(',');
  if (cached && cached.top === top && cached.bottom === bottom &&
    cached.statusSignature === statusSignature &&
    (cached.layout === layout || sameWireGeometry(cached.layout, layout))) {
    wireRasterHits++;
    cached.layout = layout;
    cached.raster.resetFlow();
    return cached.raster;
  }
  wireRasterBuilds++;
  const raster = buildWireRaster(layout, top, bottom, statuses);
  sharedWireRaster = { layout, top, bottom, raster, statusSignature };
  return raster;
}

// Instrumentation for the raster-cache tests and the memory probe: how many
// static builds this process performed, how often a frame reused one, and how
// much raster memory the single retained cache entry owns.
export function wireRasterStats() {
  const raster = sharedWireRaster?.raster;
  return {
    builds: wireRasterBuilds,
    hits: wireRasterHits,
    retained: sharedWireRaster ? 1 : 0,
    capacity: WIRE_RASTER_CACHE_LIMIT,
    width: raster?.width ?? 0,
    rows: raster?.rows ?? 0,
    top: raster?.top ?? 0,
    cells: raster ? raster.width * raster.rows : 0,
    flow: {
      allocatedCells: flowCellAllocations,
      cachedCells: flowCellCached,
      skippedCells: shimmerCellsSkipped,
      evaluatedCells: shimmerCellsEvaluated,
      zeroCells: shimmerZeroCells,
    },
  };
}

// Drop the retained raster. Frame fixtures use this to compare a warm frame
// with the cold build; the viewer never needs it.
export function resetWireRaster() {
  sharedWireRaster = null;
  wireRasterBuilds = 0;
  wireRasterHits = 0;
  flowCellAllocations = 0;
  flowCellCached = 0;
  shimmerCellsSkipped = 0;
  shimmerCellsEvaluated = 0;
  shimmerZeroCells = 0;
}

function wirePoints(source, target) {
  const sx = source.centerX;
  const tx = target.centerX;
  const startY = source.y + source.h;
  const bottom = target.y - 1;

  if (bottom >= startY) {
    if (sx === tx) {
      return bottom > startY ? [{ x: sx, y: startY }, { x: tx, y: bottom }] : null;
    }
    // Leave the source vertically and enter the target vertically. One shared
    // row cannot provide both stubs, so leave that shape to the router.
    if (bottom - startY < 2) return null;
    const mid = Math.min(bottom - 1, Math.max(startY + 1, Math.floor((startY + bottom) / 2)));
    return [
      { x: sx, y: startY },
      { x: sx, y: mid },
      { x: tx, y: mid },
      { x: tx, y: bottom },
    ];
  }

  // Same row (or a target above the source): exit downward, run below both
  // boxes, and enter the target from below so the source still gets a stub.
  if (sx === tx) return null;
  const runY = Math.max(startY + 1, target.y + target.h + 1);
  return [
    { x: sx, y: startY },
    { x: sx, y: runY },
    { x: tx, y: runY },
    { x: tx, y: target.y + target.h },
  ];
}

function cellsAlong(points) {
  const cells = [];
  for (let index = 0; index < points.length - 1; index++) {
    const a = points[index];
    const b = points[index + 1];
    const stepX = Math.sign(b.x - a.x);
    const stepY = Math.sign(b.y - a.y);
    let x = a.x;
    let y = a.y;
    for (;;) {
      cells.push({ x, y });
      if (x === b.x && y === b.y) break;
      x += stepX;
      y += stepY;
    }
  }
  return cells;
}

function hasDownwardExit(points) {
  return points.length > 1 && points[1].x === points[0].x && points[1].y > points[0].y;
}

function edgePathCells(points) {
  const byCell = new Map();
  const order = [];
  const add = (x, y, bits) => {
    const key = `${x},${y}`;
    let cell = byCell.get(key);
    if (!cell) {
      cell = { x, y, bits: 0 };
      byCell.set(key, cell);
      order.push(cell);
    }
    cell.bits |= bits;
  };
  for (let index = 0; index < points.length - 1; index++) {
    const a = points[index];
    const b = points[index + 1];
    if (a.x === b.x) {
      if (a.y === b.y) continue;
      const step = b.y > a.y ? 1 : -1;
      add(a.x, a.y, b.y > a.y ? 2 : 1);
      for (let y = a.y + step; y !== b.y; y += step) add(a.x, y, 3);
      add(b.x, b.y, b.y > a.y ? 1 : 2);
    } else if (a.y === b.y) {
      const step = b.x > a.x ? 1 : -1;
      add(a.x, a.y, b.x > a.x ? 8 : 4);
      for (let x = a.x + step; x !== b.x; x += step) add(x, a.y, 12);
      add(b.x, b.y, b.x > a.x ? 4 : 8);
    }
  }
  return order;
}

function flowCells(points) {
  const cells = edgePathCells(points).map((cell, distance) => ({ ...cell, distance }));
  // Count the allocation where it happens, not where the caller intends to
  // cache it: a regression that walks a wire per frame then shows up here.
  flowCellAllocations += cells.length;
  return cells;
}

// Last-resort deterministic stub for a zero-gutter layout. It never crosses a
// box: prefer a downward run from the source-adjacent cell, then a short side
// exit when the cell directly below is occupied.
function fallbackWirePoints(source, target, { width, height, mask }) {
  const blocked = (x, y) => x < 0 || y < 0 || x >= width || y >= height || mask[y * width + x] === 1;
  const startX = source.centerX;
  const startY = source.y + source.h;
  if (!blocked(startX, startY)) {
    const limit = target.y > startY ? Math.min(height - 1, target.y - 1) : height - 1;
    let endY = startY;
    while (endY + 1 <= limit && !blocked(startX, endY + 1)) endY++;
    if (endY > startY) {
      return [{ x: startX, y: startY }, { x: startX, y: endY }];
    }
  }
  const middleY = source.y + Math.floor(source.h / 2);
  for (const side of [
    { x: source.x + source.w, y: middleY, dx: 1 },
    { x: source.x - 1, y: middleY, dx: -1 },
  ]) {
    if (blocked(side.x, side.y) || blocked(side.x + side.dx, side.y)) continue;
    return [{ x: side.x, y: side.y }, { x: side.x + side.dx, y: side.y }];
  }
  return null;
}

function pathHitsBox(points, mask, width, height) {
  for (let index = 0; index < points.length - 1; index++) {
    const a = points[index];
    const b = points[index + 1];
    const stepX = Math.sign(b.x - a.x);
    const stepY = Math.sign(b.y - a.y);
    let x = a.x;
    let y = a.y;
    for (;;) {
      if (x >= 0 && y >= 0 && x < width && y < height && mask[y * width + x]) return true;
      if (x === b.x && y === b.y) break;
      x += stepX;
      y += stepY;
    }
  }
  return false;
}

class MinHeap {
  constructor() { this.items = []; }

  get size() { return this.items.length; }

  push(item) {
    const items = this.items;
    items.push(item);
    let index = items.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (items[parent].f <= item.f) break;
      items[index] = items[parent];
      index = parent;
    }
    items[index] = item;
  }

  pop() {
    const items = this.items;
    if (!items.length) return undefined;
    const root = items[0];
    const last = items.pop();
    if (!items.length) return root;
    let index = 0;
    while (true) {
      const left = index * 2 + 1;
      const right = left + 1;
      if (left >= items.length) break;
      const child = right < items.length && items[right].f < items[left].f ? right : left;
      if (items[child].f >= last.f) break;
      items[index] = items[child];
      index = child;
    }
    items[index] = last;
    return root;
  }
}

function routeWirePoints(source, target, { width, height, mask, used = new Set(), maxStates = MAX_ROUTE_STATES }) {
  const startX = source.centerX;
  const startY = source.y + source.h;
  const blocked = (x, y) => x < 0 || y < 0 || x >= width || y >= height || mask[y * width + x] === 1;
  if (blocked(startX, startY) || blocked(startX, startY + 1)) return null;

  const entryX = target.centerX;
  const aboveY = target.y - 1;
  const belowY = target.y + target.h;
  let entryY;
  let entryDir;
  if (aboveY >= startY + 1 && !blocked(entryX, aboveY) && !blocked(entryX, aboveY - 1)) {
    entryY = aboveY;
    entryDir = 2;
  } else if (!blocked(entryX, belowY) && !blocked(entryX, belowY + 1)) {
    entryY = belowY;
    entryDir = 4;
  } else {
    return null;
  }

  const moves = [
    { dx: 0, dy: 1, dir: 2 },
    { dx: 0, dy: -1, dir: 4 },
    { dx: -1, dy: 0, dir: 3 },
    { dx: 1, dy: 0, dir: 1 },
  ];
  // Sparse scratch maps: the search only visits a corridor, so allocating and
  // filling width*height*5 entries for every edge dominated tall layouts.
  const distances = new Map();
  const previous = new Map();
  const heap = new MinHeap();
  const startState = (startY * width + startX) * 5;
  distances.set(startState, 0);
  heap.push({ x: startX, y: startY, dir: 0, g: 0, f: Math.abs(startX - entryX) + Math.abs(startY - entryY), state: startState });

  let finalState;
  while (heap.size) {
    if (distances.size > maxStates) break;
    const current = heap.pop();
    if (!current) break;
    if (current.g !== distances.get(current.state)) continue;
    if (current.x === entryX && current.y === entryY && current.dir === entryDir) {
      finalState = current.state;
      break;
    }
    for (const move of moves) {
      // The source-adjacent cell must leave the box downward before turning.
      if (current.dir === 0 && move.dir !== 2) continue;
      const x = current.x + move.dx;
      const y = current.y + move.dy;
      if (blocked(x, y)) continue;
      const turn = current.dir !== 0 && current.dir !== move.dir ? 6 : 0;
      const step = used.has(y * width + x) ? 1 : 5;
      const g = current.g + step + turn;
      const state = ((y * width + x) * 5) + move.dir;
      const known = distances.get(state);
      if (known !== undefined && g >= known) continue;
      distances.set(state, g);
      previous.set(state, current.state);
      heap.push({ x, y, dir: move.dir, g, f: g + Math.abs(x - entryX) + Math.abs(y - entryY), state });
    }
  }
  if (finalState === undefined) return null;

  const cells = [];
  for (let state = finalState; state !== undefined;) {
    const position = Math.floor(state / 5);
    const x = position % width;
    const y = Math.floor(position / width);
    cells.push({ x, y });
    state = previous.get(state);
  }
  cells.reverse();
  if (cells.length < 2) return cells;

  const points = [cells[0]];
  for (let index = 1; index < cells.length - 1; index++) {
    const before = cells[index - 1];
    const cell = cells[index];
    const after = cells[index + 1];
    const vertical = cell.x === before.x && cell.x === after.x;
    const horizontal = cell.y === before.y && cell.y === after.y;
    if (!vertical && !horizontal) points.push(cell);
  }
  points.push(cells.at(-1));
  return points;
}

function pathLength(points) {
  let length = 0;
  for (let index = 0; index < points.length - 1; index++) {
    length += Math.abs(points[index + 1].x - points[index].x) +
      Math.abs(points[index + 1].y - points[index].y);
  }
  return length;
}

// Task nodes and agent stations share one grid calculation: the column count is
// capped by the item count, and the resulting boxes are centered in the pane.
function gridMetrics(width, count) {
  const gap = width < 60 ? 2 : 4;
  const readable = 22;
  const columns = Math.max(1, Math.min(count, Math.floor((width + gap) / (readable + gap))));
  const boxWidth = Math.max(10, Math.min(34, Math.floor((width - gap * (columns - 1)) / columns)));
  const rowWidth = columns * boxWidth + (columns - 1) * gap;
  const baseX = Math.max(0, Math.floor((width - rowWidth) / 2));
  return { gap, columns, boxWidth, rowWidth, baseX };
}

// One routing pass for task edges and agent handoffs. Both layouts account for
// fallback and unrouted edges the same way, and item metadata (such as agent
// handoff counts) is carried through untouched.
function routeEdges(items, boxes, { width, height, mask }) {
  const routeStates = Math.max(MAX_ROUTE_STATES, Math.floor(ROUTE_STATE_BUDGET / Math.max(1, items.length)));
  const used = new Set();
  const edges = [];
  let fallbackEdges = 0;
  let unroutedEdges = 0;
  const invalid = points => !points || pathHitsBox(points, mask, width, height) || !hasDownwardExit(points);
  for (const item of items) {
    const source = boxes.get(item.from);
    const target = boxes.get(item.to);
    if (!source || !target) continue;
    let points = wirePoints(source, target);
    let fallback = false;
    if (invalid(points)) {
      const routed = routeWirePoints(source, target, { width, height, mask, used, maxStates: routeStates });
      if (!invalid(routed)) {
        points = routed;
      } else {
        points = fallbackWirePoints(source, target, { width, height, mask });
        if (!points) {
          unroutedEdges += 1;
          edges.push({ ...item, points: [], length: 0, fallback: false, unrouted: true });
          continue;
        }
        fallback = true;
        fallbackEdges += 1;
      }
    }
    edges.push({ ...item, points, length: pathLength(points), fallback });
    for (const cell of cellsAlong(points)) used.add(cell.y * width + cell.x);
  }
  return { edges, fallbackEdges, unroutedEdges };
}

// Assign `count` distinct slots (0..columns-1) to ordered desired positions,
// minimizing total distance. Convex costs make an optimal assignment
// order-preserving, so this slot DP (O(count * columns)) replaces the
// C(columns, count) depth-first enumeration that froze wide fan-out layers.
export function assignSlots(count, desired, columns) {
  const width = Math.max(0, Math.floor(Number(columns) || 0));
  const size = Math.min(Math.max(0, Math.floor(Number(count) || 0)), width);
  if (!size) return [];
  const target = desired.slice(0, size);
  let previous = new Array(width).fill(Infinity);
  const parents = Array.from({ length: size }, () => new Int32Array(width).fill(-1));
  for (let row = 0; row < size; row++) {
    const current = new Array(width).fill(Infinity);
    let bestCost = Infinity;
    let bestSlot = -1;
    for (let slot = 0; slot < width; slot++) {
      if (row === 0) {
        current[slot] = Math.abs(slot - target[row]);
        continue;
      }
      if (slot > 0 && previous[slot - 1] < bestCost) {
        bestCost = previous[slot - 1];
        bestSlot = slot - 1;
      }
      if (bestCost < Infinity) {
        current[slot] = bestCost + Math.abs(slot - target[row]);
        parents[row][slot] = bestSlot;
      }
    }
    previous = current;
  }
  let end = 0;
  for (let slot = 1; slot < width; slot++) {
    if (previous[slot] < previous[end]) end = slot;
  }
  if (!Number.isFinite(previous[end])) {
    return Array.from({ length: size }, (_, index) => Math.min(width - 1, index));
  }
  const slots = new Array(size);
  for (let row = size - 1, slot = end; row >= 0; row--) {
    slots[row] = slot;
    slot = parents[row][slot];
  }
  return slots;
}

// A layout is valid only for the exact geometry inputs: the run identity, the
// content width, the folded ids, and the ordered node/edge lists. The key is a
// stable string so the viewer cache, the renderer's reuse check, and the
// benchmark all share one definition; JSON keeps ids that contain separators
// unambiguous.
//
// Fold order is not geometry, so the folded ids are sorted. Node and edge
// order are geometry: a reordered layer or a reordered wire changes slots and
// routing even when the set is unchanged.
export function graphLayoutKey(run, width, { folded = new Set(), perspective = 'task', foldedStations = new Set(), scene } = {}) {
  const agentScene = perspective === 'agent' ? (scene ?? graphScene(run, 'agent')) : undefined;
  return JSON.stringify([
    run?.id ?? '',
    width,
    perspective,
    [...folded].sort(),
    perspective === 'agent' ? sceneSignature(agentScene, { foldedStations }) : null,
    (run?.nodes ?? []).map(node => node.id),
    (run?.edges ?? []).map(edge => [edge.from, edge.to]),
  ]);
}

export function computeLayout(run, width, { folded = new Set(), perspective = 'task', foldedStations = new Set(), scene } = {}) {
  if (perspective === 'agent') return computeAgentLayout(run, width, { foldedStations, scene });
  const nodeStates = new Map((run?.nodes ?? []).map(node => [node.id, entityState(node, 'unknown')]));
  const statusedEdges = (run?.edges ?? []).map(edge => {
    const aggregate = aggregateEdgeStatus([edgeStatus(nodeStates.get(edge.from), nodeStates.get(edge.to))]);
    return {
      ...edge,
      status: aggregate.status,
      ...(aggregate.statusCounts ? { statusCounts: aggregate.statusCounts } : {}),
    };
  });
  const logicalRows = layers(run);
  const maxLayer = Math.max(1, ...logicalRows.map(layer => layer.length));
  const { gap, columns, boxWidth, baseX } = gridMetrics(width, maxLayer);
  const slotX = slot => baseX + slot * (boxWidth + gap);
  const slotCenter = slot => slotX(slot) + Math.floor(boxWidth / 2);
  const centerSlot = (columns - 1) / 2;
  const parents = new Map();
  for (const edge of run.edges) {
    if (!parents.has(edge.to)) parents.set(edge.to, []);
    parents.get(edge.to).push(edge.from);
  }
  const positions = new Map();
  const boxes = new Map();
  let y = 2;
  let unlaid = 0;

  const desiredFor = node => {
    const parentPositions = (parents.get(node.id) ?? [])
      .map(id => positions.get(id))
      .filter(Number.isFinite);
    return parentPositions.length
      ? parentPositions.reduce((sum, value) => sum + value, 0) / parentPositions.length
      : centerSlot;
  };

  const chooseSlots = (count, desired) => assignSlots(count, desired, columns);

  for (let layerIndex = 0; layerIndex < logicalRows.length; layerIndex++) {
    const layer = logicalRows[layerIndex];
    if (y > MAX_LAYOUT_ROWS) {
      // Count every node the row cap keeps off the canvas. The renderer labels
      // this count so a capped graph never looks like the whole workflow.
      unlaid = logicalRows.slice(layerIndex).reduce((total, rest) => total + rest.length, 0);
      break;
    }
    const desired = new Map(layer.map(node => [node.id, desiredFor(node)]));
    const ordered = [...layer].sort((a, b) => desired.get(a.id) - desired.get(b.id));
    for (let offset = 0; offset < ordered.length; offset += columns) {
      const group = ordered.slice(offset, offset + columns);
      const rowHeight = Math.max(...group.map(node => taskCardHeight(boxWidth, folded.has(node.id))));
      const placement = [];
      if (group.length === 1) {
        const node = group[0];
        const parentPositions = (parents.get(node.id) ?? [])
          .map(id => positions.get(id))
          .filter(Number.isFinite);
        const wanted = desired.get(node.id);
        const centered = parentPositions.length === 0 || Math.abs(wanted - centerSlot) < 0.3;
        const x = centered
          ? Math.max(0, Math.floor((width - boxWidth) / 2))
          : slotX(Math.max(0, Math.min(columns - 1, Math.round(wanted))));
        const centerX = x + Math.floor(boxWidth / 2);
        positions.set(node.id, (centerX - slotCenter(0)) / Math.max(1, boxWidth + gap));
        placement.push({ node, x, centerX });
      } else {
        const slots = chooseSlots(group.length, group.map(node => desired.get(node.id)));
        group.forEach((node, index) => {
          const slot = slots[index];
          const x = slotX(slot);
          const centerX = slotCenter(slot);
          positions.set(node.id, slot);
          placement.push({ node, x, centerX });
        });
      }
      for (const { node, x, centerX } of placement) {
        const height = taskCardHeight(boxWidth, folded.has(node.id));
        boxes.set(node.id, { node, x, y, w: boxWidth, h: height, centerX });
      }
      y += rowHeight + (offset + columns < ordered.length ? 3 : 5);
    }
  }
  const height = Math.max(8, Math.min(MAX_LAYOUT_ROWS, y + 1));
  const boxesList = [...boxes.values()];
  // Nodes below the clamped height have no pixels on the canvas even though a
  // box exists; count them with the skipped layers so the loss is exact.
  let hiddenNodes = unlaid;
  for (const box of boxesList) if (box.y >= height) hiddenNodes += 1;
  const capped = hiddenNodes > 0;
  // One occupancy mask per layout replaces the per-cell `boxes.some(...)`
  // scan. The old scan was O(boxes) inside every Dijkstra neighbor and every
  // routed cell; with a fan-in graph that turned one layout into seconds.
  const mask = new Uint8Array(Math.max(1, width) * Math.max(1, height));
  for (const box of boxesList) {
    const left = Math.max(0, box.x);
    const right = Math.min(width, box.x + box.w);
    const top = Math.max(0, box.y);
    const bottom = Math.min(height, box.y + box.h);
    if (right <= left || bottom <= top) continue;
    for (let row = top; row < bottom; row++) mask.fill(1, row * width + left, row * width + right);
  }
  const { edges, fallbackEdges, unroutedEdges } = routeEdges(statusedEdges, boxes, { width, height, mask });
  return {
    width,
    height,
    perspective,
    key: graphLayoutKey(run, width, { folded, perspective, foldedStations }),
    boxes,
    edges,
    capped,
    hiddenNodes,
    fallbackEdges,
    unroutedEdges,
  };
}

function computeAgentLayout(run, width, { foldedStations = new Set(), scene } = {}) {
  const agentScene = scene ?? graphScene(run, 'agent');
  const stationCount = agentScene.stations.length;
  const { gap, columns, boxWidth, baseX } = gridMetrics(width, stationCount);
  const boxes = new Map();
  const laidStations = [];
  let y = 2;
  let capped = false;
  for (let offset = 0; offset < stationCount; offset += columns) {
    const row = agentScene.stations.slice(offset, offset + columns);
    const rowHeight = Math.max(...row.map(station => stationCardHeight(boxWidth, foldedStations.has(station.key))));
    if (y + rowHeight > MAX_LAYOUT_ROWS) { capped = true; break; }
    row.forEach((station, index) => {
      const x = baseX + index * (boxWidth + gap);
      boxes.set(station.key, { stationKey: station.key, x, y, w: boxWidth, h: stationCardHeight(boxWidth, foldedStations.has(station.key)), centerX: x + Math.floor(boxWidth / 2), kind: 'station' });
      laidStations.push(station);
    });
    y += rowHeight + 4;
  }
  const height = Math.max(8, Math.min(MAX_LAYOUT_ROWS, y + 1));
  const hiddenStations = agentScene.stations.length - laidStations.length;
  const laidKeys = new Set(laidStations.map(station => station.key));
  const nodeToStation = new Map();
  const coveredNodes = new Set();
  const hiddenNodes = new Set();
  for (const station of agentScene.stations) {
    for (const member of station.members) {
      // Task-backed virtual members past the display cap have no node in the
      // run; they belong to the station roster, not to the node accounting.
      if (member.nodeId == null) continue;
      nodeToStation.set(member.nodeId, station.key);
      (laidKeys.has(station.key) ? coveredNodes : hiddenNodes).add(member.nodeId);
    }
  }
  const mask = new Uint8Array(Math.max(1, width) * Math.max(1, height));
  for (const box of boxes.values()) {
    for (let row = box.y; row < Math.min(height, box.y + box.h); row++) mask.fill(1, row * width + box.x, row * width + Math.min(width, box.x + box.w));
  }
  const { edges, fallbackEdges, unroutedEdges } = routeEdges(agentScene.handoffs, boxes, { width, height, mask });
  return { width, height, perspective: 'agent', key: graphLayoutKey(run, width, { perspective: 'agent', foldedStations, scene: agentScene }), boxes, edges, capped, hiddenStations, hiddenNodes: hiddenNodes.size, coveredNodes: coveredNodes.size, nodeToStation, fallbackEdges, unroutedEdges, stationOrder: agentScene.stations.map(station => station.key) };
}

// Reuse a supplied layout only when it describes exactly this frame's graph.
// The width check is explicit as well as covered by the key: a layout built
// for another pane is not the same geometry even if a caller forged a key.
// A capped layout legitimately has fewer boxes than nodes, so its hidden
// count must account for every missing box; an uncapped layout must cover the
// whole run. Hidden nodes have no box and therefore no hitbox.
export function graphLayoutMatches(layout, run, width, folded = new Set(), { perspective = 'task', foldedStations = new Set(), scene } = {}) {
  if (!layout?.boxes || layout.width !== width) return false;
  const nodes = run?.nodes ?? [];
  if (perspective === 'agent') {
    const agentScene = scene ?? graphScene(run, 'agent');
    if (layout.perspective !== 'agent' || layout.coveredNodes + layout.hiddenNodes !== nodes.length || layout.boxes.size + layout.hiddenStations !== agentScene.stations.length) return false;
    return layout.key === graphLayoutKey(run, width, { perspective, foldedStations, scene: agentScene });
  }
  if (layout.capped) {
    if (layout.boxes.size + (layout.hiddenNodes ?? 0) !== nodes.length) return false;
  } else if (layout.boxes.size !== nodes.length) {
    return false;
  }
  return layout.key === graphLayoutKey(run, width, { folded, perspective, foldedStations });
}

// 中文说明：流光带只沿每条边自身 from→to 路径移动；交叉/交汇处仅高亮当前归属臂，禁止跨线串亮和箱体发光。
function drawWire(canvas, layout, { time, motion, palette, top = 0, bottom = layout.height }) {
  const from = Math.max(0, Math.min(layout.height, Math.floor(top)));
  const to = Math.max(from, Math.min(layout.height, Math.ceil(bottom)));
  const statuses = resolveEdgeStatuses(layout);
  const raster = wireRasterFor(layout, from, to, statuses);

  // Only the shimmer band changes between frames. The flow arrays are cleared
  // and refilled per frame; ownership keeps each band on its own edge/arm.
  if (motion) {
    layout.edges.forEach((edge, index) => {
      const cells = raster.flowCells[index];
      const total = cells.length;
      if (total < 2) {
        shimmerCellsSkipped += total;
        return;
      }
      // 中文说明：两端已完成的连线只保留静态状态色和 ✓ 标记，不再发射移动高光。
      if (statuses[index] === 'passed') {
        shimmerCellsSkipped += total;
        return;
      }
      const band = wireShimmerBand(total, time);
      const start = Math.max(0, band.start);
      const end = Math.min(total - 1, band.end);
      const window = Math.max(0, end - start + 1);
      shimmerCellsSkipped += total - window;
      for (let cellIndex = start; cellIndex <= end; cellIndex++) {
        shimmerCellsEvaluated++;
        const cell = cells[cellIndex];
        const intensity = wireShimmerIntensity(cell.distance, total, time);
        if (!intensity) {
          shimmerZeroCells++;
          continue;
        }
        raster.flow(cell.x, cell.y, intensity, index + 1, cell.bits, cell.distance);
      }
    });
  }

  for (let y = from; y < to; y++) {
    const row = (y - from) * raster.width;
    for (let x = 0; x < raster.width; x++) {
      const index = row + x;
      if (raster.covered[index]) continue;
      const bits = raster.bits[index];
      const arrow = raster.arrowFlags[index];
      const marker = raster.markerFlags[index];
      if (!bits && !arrow && !marker) continue;
      const flow = raster.flowAmounts[index];
      const lit = motion && flow > 0.02;
      const glyphBits = raster.crossing(index) ? bits & 3 : bits;
      if (lit) {
        const owner = raster.flowEdges[index];
        const ownerStatus = statuses[owner - 1] ?? 'waiting';
        const ownerArrow = arrow && raster.arrowOwners[index] === owner;
        const ownerMarker = marker && raster.markerOwners[index] === owner;
        const ownerBits = raster.flowLocalBits[index] || glyphBits;
        const arrowGlyph = String.fromCodePoint(raster.arrowGlyphs[index] || 0x2193);
        const glyph = ownerArrow ? arrowGlyph
          : ownerMarker ? edgeMarker(ownerStatus)
            : (WIRE_GLYPHS[ownerBits] ?? ' ');
        const edgeTotal = Math.max(1, raster.flowCells[owner - 1]?.length ?? 1);
        const color = rainbowColor(raster.flowDistances[index], edgeTotal, palette.accent, palette.accent2, {
          shift: time / 900,
        });
        canvas.put(x, y, glyph, {
          fg: color, bold: flow >= 0.6, dim: (ownerArrow || ownerMarker) ? false : flow < 0.2,
        });
      } else if (arrow) {
        const status = EDGE_STATUS_BY_CODE[raster.arrowStatuses[index]] || 'waiting';
        canvas.put(x, y, String.fromCodePoint(raster.arrowGlyphs[index] || 0x2193), { fg: edgeStatusColor(palette, status) });
      } else if (marker) {
        const status = EDGE_STATUS_BY_CODE[raster.markerStatuses[index]] || 'waiting';
        canvas.put(x, y, edgeMarker(status), { fg: edgeStatusColor(palette, status) });
      } else {
        const status = EDGE_STATUS_BY_CODE[raster.cellStatuses[index]] || 'waiting';
        canvas.put(x, y, WIRE_GLYPHS[glyphBits] ?? ' ', { fg: edgeStatusColor(palette, status), dim: true });
      }
    }
  }
}

export function drawGraph(canvas, layout, options) {
  const { time = 0, motion = true, palette, selectedId, folded = new Set(), now = Date.now(), connected = true, language = 'en', clip, filteredIds } = options;
  const top = Math.max(0, Math.floor(clip?.top ?? 0));
  const bottom = Math.min(layout.height, Math.ceil(clip?.bottom ?? layout.height));
  drawWire(canvas, layout, { time, motion, palette, top, bottom });
  for (const box of layout.boxes.values()) {
    if (box.y + box.h <= top || box.y >= bottom) continue;
    if (layout.perspective === 'agent') continue;
    const { node } = box;
    const selected = node.id === selectedId;
    paintTaskCell(canvas, box, node, {
      time, motion, palette, selected, folded: folded.has(node.id), now, connected, language,
      filtered: Boolean(filteredIds) && !filteredIds.has(node.id), fresh: connected,
    });
  }
}

export { WIRE_GLYPHS, wirePoints, pathHitsBox, MAX_LAYOUT_ROWS };

export function nodeScrollTarget(layout, nodeId, viewportHeight) {
  const box = layout.perspective === 'agent' ? layout.boxes.get(layout.nodeToStation?.get(nodeId)) : layout.boxes.get(nodeId);
  if (!box) return 0;
  const center = box.y + Math.floor(box.h / 2);
  return Math.max(0, Math.min(Math.max(0, layout.height - viewportHeight), center - Math.floor(viewportHeight / 2)));
}
