import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Canvas, BOLD, DIM } from '../src/canvas.mjs';
import { DemoEngine } from '../src/demo.mjs';
import {
  assignSlots, computeLayout, drawGraph, graphLayoutKey, graphLayoutMatches, MAX_LAYOUT_ROWS,
  resetWireRaster, wirePoints, wireRasterStats, wireShimmerBand, wireShimmerIntensity,
  pathHitsBox, WIRE_GLYPHS, nodeScrollTarget,
} from '../src/graph.mjs';
import { normalizeSnapshot } from '../src/model.mjs';
import { buildAgentScene, graphScene } from '../src/graph-scene.mjs';
import { paletteAt, rainbowColor } from '../src/theme.mjs';
import { makeSnapshot } from './helpers.mjs';

const palette = paletteAt(0);
const cornerGlyphs = new Set(['└', '┘', '┌', '┐']);
const junctionGlyphs = new Set(['├', '┤', '┬', '┴']);
const verticalGlyphs = new Set(['│', '┤', '├', '┼', '┐', '┌', '┘', '└', '┬', '┴']);

test('agent layouts use stable station grids and preserve directed handoffs', () => {
  const run = { id: 'agents', nodes: [
    { id: 'a1', label: 'a1', agent: 'alice', state: 'running' },
    { id: 'a2', label: 'a2', agent: 'alice', state: 'pending' },
    { id: 'b1', label: 'b1', agent: 'bob', state: 'pending' },
    { id: 'c1', label: 'c1', agent: 'carol', state: 'completed' },
  ], edges: [
    { from: 'a1', to: 'b1' }, { from: 'b1', to: 'a1' }, { from: 'a1', to: 'a2' },
  ] };
  for (const [width, expectedWidth] of [[46, 22], [52, 25], [61, 28], [76, 22]]) {
    const layout = computeLayout(run, width, { perspective: 'agent' });
    assert.equal(layout.perspective, 'agent');
    assert.equal(layout.boxes.values().next().value.w, expectedWidth);
    assert.deepEqual(layout.stationOrder, buildAgentScene(run).stations.map(station => station.key));
    assert.equal(layout.boxes.size, 3);
    assert.equal(layout.coveredNodes + layout.hiddenNodes, run.nodes.length);
    assert.equal(layout.edges.length, 2);
    assert.deepEqual(layout.edges.map(edge => [edge.from, edge.to, edge.count]), [
      [JSON.stringify(['agent', 'alice']), JSON.stringify(['agent', 'bob']), 1],
      [JSON.stringify(['agent', 'bob']), JSON.stringify(['agent', 'alice']), 1],
    ]);
  }
});

test('agent station geometry uses exact centered grid positions and shape', () => {
  for (const [width, stationCount, expectedWidth, expectedGap] of [[46, 2, 22, 2], [52, 2, 25, 2], [61, 2, 28, 4], [76, 1, 34, 4]]) {
    const nodes = Array.from({ length: stationCount }, (_, index) => ({ id: `g${index}`, agent: `g${index}`, state: 'pending' }));
    const layout = computeLayout({ id: `geometry-${width}`, nodes, edges: [] }, width, { perspective: 'agent' });
    const boxes = [...layout.boxes.values()];
    const rowWidth = stationCount * expectedWidth + (stationCount - 1) * expectedGap;
    const baseX = Math.floor((width - rowWidth) / 2);
    assert.equal(boxes[0].x, baseX);
    assert.equal(boxes[0].y, 2);
    assert.equal(boxes[0].w, expectedWidth);
    assert.equal(boxes[0].h, 8);
    assert.deepEqual(Object.keys(boxes[0]).sort(), ['centerX', 'h', 'kind', 'stationKey', 'w', 'x', 'y']);
    if (boxes[1]) assert.equal(boxes[1].x - boxes[0].x - expectedWidth, expectedGap);
  }
  const folded = new Set(['["agent","g0"]']);
  const foldedLayout = computeLayout({ id: 'fold-geometry', nodes: [{ id: 'g0', agent: 'g0', state: 'pending' }], edges: [] }, 46, { perspective: 'agent', foldedStations: folded });
  assert.equal([...foldedLayout.boxes.values()][0].h, 3);
});

test('agent layouts are cycle-safe, fold-aware, and scroll by station', () => {
  const run = { id: 'cycle', nodes: [
    { id: 'a', agent: 'a', state: 'pending' }, { id: 'b', agent: 'b', state: 'pending' },
  ], edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }] };
  const folded = new Set([JSON.stringify(['agent', 'a'])]);
  const layout = computeLayout(run, 61, { perspective: 'agent', foldedStations: folded });
  assert.equal(layout.boxes.get([...folded][0]).h, 3);
  assert.equal(nodeScrollTarget(layout, 'a', 10), nodeScrollTarget(layout, layout.nodeToStation.get('a'), 10));
  assert.notEqual(graphLayoutKey(run, 61, { perspective: 'agent' }), graphLayoutKey(run, 61, { perspective: 'agent', foldedStations: folded }));
  assert.ok(graphLayoutMatches(layout, run, 61, new Set(), { perspective: 'agent', foldedStations: folded }));
  assert.equal(graphLayoutMatches({ ...layout, hiddenStations: 1 }, run, 61, new Set(), { perspective: 'agent', foldedStations: folded }), false);
});

test('Goldbach cyclic agent graph uses the agent scene without topological layers', () => {
  const snapshot = normalizeSnapshot(new DemoEngine({ now: 1_000_000, startOffset: 32_000 }).snapshot(1_000_000));
  const run = snapshot.runs.find(candidate => candidate.id === 'run_goldbach');
  assert.doesNotThrow(() => computeLayout(run, 61, { perspective: 'agent' }));
});

test('agent cap accounts for every node and station', () => {
  const nodes = Array.from({ length: 500 }, (_, index) => ({ id: `n${index}`, agent: `agent-${index}`, state: 'pending' }));
  const layout = computeLayout({ id: 'cap-agents', nodes, edges: [] }, 52, { perspective: 'agent' });
  const scene = buildAgentScene({ nodes, edges: [] });
  assert.equal(layout.capped, false);
  assert.equal(layout.coveredNodes + layout.hiddenNodes, nodes.length);
  assert.equal(layout.boxes.size + layout.hiddenStations, scene.stations.length);
});

test('agent station cap hides complete stations and their handoffs', () => {
  const nodes = Array.from({ length: 500 }, (_, index) => ({ id: `cap${index}`, agent: `cap-agent-${index}`, state: 'pending' }));
  const run = { id: 'station-cap', nodes, edges: [{ from: 'cap499', to: 'cap0' }] };
  const scene = buildAgentScene(run);
  const layout = computeLayout(run, 34, { perspective: 'agent', scene });
  assert.equal(layout.capped, true);
  assert.ok(layout.hiddenStations > 0);
  assert.ok(layout.hiddenNodes > 0);
  assert.equal(layout.coveredNodes + layout.hiddenNodes, 500);
  assert.equal(layout.boxes.size + layout.hiddenStations, 500);
  assert.equal(layout.edges.length, 0);
});

test('dense directed station graph records exact fallback and unrouted counters', () => {
  const nodes = Array.from({ length: 50 }, (_, index) => ({ id: `dense${index}`, agent: `dense-agent-${index}`, state: 'pending' }));
  const stations = nodes.map((node, index) => ({ key: JSON.stringify(['agent', `dense-agent-${index}`]), agent: `dense-agent-${index}`, members: [{ node, nodeId: node.id }], aggregateState: 'pending', primaryNode: { node, nodeId: node.id }, inCount: 49, outCount: 49, internalEdgeCount: 0 }));
  const handoffs = [];
  for (let from = 0; from < 50; from++) for (let to = 0; to < 50; to++) if (from !== to) handoffs.push({ from: stations[from].key, to: stations[to].key, count: 1, edges: [{ fromNode: nodes[from].id, toNode: nodes[to].id }] });
  const layout = computeLayout({ id: 'dense', nodes, edges: [] }, 34, { perspective: 'agent', scene: { perspective: 'agent', stations, handoffs } });
  assert.equal(layout.edges.length, 2450);
  assert.equal(layout.fallbackEdges, 2401);
  assert.equal(layout.unroutedEdges, 0);
});

test('agent layout key and matching cover grouping, order, handoffs, folds, width and perspective', () => {
  const run = { id: 'key', nodes: [{ id: 'a', agent: 'a', state: 'pending' }, { id: 'b', agent: 'b', state: 'pending' }], edges: [{ from: 'a', to: 'b' }] };
  const base = graphLayoutKey(run, 46, { perspective: 'agent' });
  assert.notEqual(base, graphLayoutKey({ ...run, nodes: [{ ...run.nodes[0], agent: 'x' }, run.nodes[1]] }, 46, { perspective: 'agent' }));
  assert.notEqual(base, graphLayoutKey({ ...run, nodes: [...run.nodes].reverse() }, 46, { perspective: 'agent' }));
  assert.notEqual(base, graphLayoutKey({ ...run, edges: [{ from: 'b', to: 'a' }] }, 46, { perspective: 'agent' }));
  assert.notEqual(base, graphLayoutKey(run, 52, { perspective: 'agent' }));
  assert.notEqual(base, graphLayoutKey(run, 46, { perspective: 'task' }));
  const foldedStations = new Set([JSON.stringify(['agent', 'a'])]);
  assert.notEqual(base, graphLayoutKey(run, 46, { perspective: 'agent', foldedStations }));
  assert.equal(base, graphLayoutKey(run, 46, { perspective: 'agent' }));
  const layout = computeLayout(run, 46, { perspective: 'agent' });
  assert.ok(graphLayoutMatches(layout, run, 46, new Set(), { perspective: 'agent' }));
  const foldedLayout = computeLayout(run, 46, { perspective: 'agent', foldedStations });
  assert.equal(foldedLayout.key, graphLayoutKey(run, 46, { perspective: 'agent', foldedStations }));
  assert.ok(graphLayoutMatches(foldedLayout, run, 46, new Set(), { perspective: 'agent', foldedStations }));
  assert.equal(graphLayoutMatches(foldedLayout, run, 46, new Set(), { perspective: 'agent' }), false);
  assert.equal(graphLayoutMatches({ ...layout, perspective: 'task' }, run, 46, new Set(), { perspective: 'agent' }), false);
  assert.equal(graphLayoutMatches(layout, run, 52, new Set(), { perspective: 'agent' }), false);
  const scrolled = { ...layout, height: 40, boxes: new Map([...layout.boxes].map(([key, box]) => [key, { ...box, y: 30 }])) };
  assert.equal(nodeScrollTarget(scrolled, 'a', 10), 29);
  assert.equal(nodeScrollTarget(layout, 'missing', 10), 0);
});

test('agent layout key and layout reuse the memoized structural scene when omitted', () => {
  let agentReads = 0;
  const node = { id: 'a', state: 'running' };
  Object.defineProperty(node, 'agent', { enumerable: true, get() { agentReads += 1; return 'alpha'; } });
  const run = { id: 'memo-agent', nodes: [node], edges: [] };
  const scene = graphScene(run, 'agent');
  assert.equal(agentReads, 1, 'the first scene build reads the structural agent once');
  const key = graphLayoutKey(run, 46, { perspective: 'agent' });
  assert.equal(key, graphLayoutKey(run, 46, { perspective: 'agent' }), 'keys are stable');
  assert.equal(agentReads, 1, 'graphLayoutKey reuses the memoized scene');
  const layout = computeLayout(run, 46, { perspective: 'agent' });
  assert.equal(agentReads, 1, 'computeLayout reuses the memoized scene');
  assert.equal(layout.key, key);
  assert.equal(graphLayoutMatches(layout, run, 46, new Set(), { perspective: 'agent' }), true);
  assert.equal(agentReads, 1, 'graphLayoutMatches reuses the memoized scene');
  assert.equal(graphScene(run, 'agent'), scene);
});

test('task layout reports shared unrouted and fallback accounting', () => {
  const run = { id: 'task-base', nodes: [{ id: 'a', state: 'pending' }, { id: 'b', state: 'pending' }], edges: [{ from: 'a', to: 'b' }] };
  const layout = computeLayout(run, 46);
  assert.equal(layout.unroutedEdges, 0);
  assert.equal(layout.fallbackEdges, layout.edges.filter(edge => edge.fallback).length);
  assert.ok(layout.edges.every(edge => edge.points.length >= 2));
  const tight = computeLayout(tightRun(), 34);
  assert.ok(tight.fallbackEdges > 0);
  assert.equal(tight.unroutedEdges, 0);
  assert.equal(tight.fallbackEdges, tight.edges.filter(edge => edge.fallback).length);
});

test('unrouted handoffs remain represented and counted', () => {
  const nodes = Array.from({ length: 344 }, (_, index) => ({ id: `n${index}`, agent: `agent-${index}`, state: 'pending' }));
  const run = { id: 'unrouted', nodes, edges: [{ from: 'n343', to: 'n0' }] };
  const scene = buildAgentScene(run);
  const foldedStations = new Set(scene.stations.slice(337, 343).map(station => station.key));
  scene.handoffs = [{ from: scene.stations[343].key, to: scene.stations[0].key, count: 1, edges: [{ fromNode: 'n343', toNode: 'n0' }] }];
  scene.stations[0].inCount = 1;
  scene.stations[343].outCount = 1;
  const layout = computeLayout({ id: 'unrouted', nodes, edges: [] }, 34, { perspective: 'agent', scene, foldedStations });
  assert.equal(layout.unroutedEdges, 1);
  assert.equal(layout.capped, false);
  assert.equal(layout.boxes.size, 344);
  assert.equal(layout.coveredNodes, 344);
  assert.equal(layout.edges.length, 1);
  assert.equal(layout.edges.filter(edge => edge.unrouted).length, 1);
  assert.equal(layout.edges[0].unrouted, true);
  assert.deepEqual(layout.edges[0].points, []);
  const canvas = new Canvas(10, 8, { fg: palette.text, bg: palette.panel });
  const taskLayout = { ...layout, width: 10, height: 8, boxes: new Map([['task', { node: { id: 'task', label: 'task', state: 'pending' }, x: 0, y: 2, w: 10, h: 5, centerX: 5 }]]), edges: [{ points: [], unrouted: true }] };
  assert.doesNotThrow(() => drawGraph(canvas, taskLayout, { motion: false, palette, selectedId: undefined, folded: new Set(), connected: true, language: 'en' }));
  assert.equal(canvas.cells.flat().filter(cell => cell.ch === '▼').length, 0);
  for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
    if (x < 0 || x >= 10 || y < 2 || y >= 7) assert.equal(canvas.cells[y][x].ch, ' ');
  }
});

function renderRun(run, width = 80) {
  const layout = computeLayout(run, width);
  const canvas = new Canvas(layout.width, layout.height, { fg: palette.text, bg: palette.panel });
  drawGraph(canvas, layout, {
    time: 0,
    motion: false,
    palette,
    selectedId: undefined,
    folded: new Set(),
    now: 1_000_000,
    connected: true,
    language: 'en',
  });
  return { layout, canvas };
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

const directionGlyphs = new Set(['↑', '↓', '←', '→']);

function findEdgeCell(canvas, edge, glyph) {
  return cellsAlong(edge.points).find(cell => canvas.cells[cell.y][cell.x].ch === glyph);
}

test('a turned connector uses corner glyphs instead of four-way crosses', () => {
  const snapshot = makeSnapshot({ sessionId: 'wire-test', runs: [{
    id: 'wire', name: 'wire', status: 'running',
    nodes: [
      { id: 'a', label: 'a', state: 'completed', percent: 100 },
      { id: 'b', label: 'b', state: 'completed', percent: 100 },
      { id: 'c', label: 'c', state: 'completed', percent: 100 },
    ],
    edges: [{ from: 'a', to: 'c' }, { from: 'b', to: 'c' }],
  }] });
  const { layout, canvas } = renderRun(snapshot.runs[0]);
  const edge = layout.edges.find(candidate => candidate.from === 'a' && candidate.to === 'c');
  assert.ok(edge);
  assert.ok(edge.points.length > 2, 'the edge should turn between differently centered boxes');

  for (const bend of edge.points.slice(1, -1)) {
    const ch = canvas.cells[bend.y][bend.x].ch;
    assert.ok(cornerGlyphs.has(ch) || junctionGlyphs.has(ch),
      `bend at ${bend.x},${bend.y} rendered ${JSON.stringify(ch)}`);
  }
  for (let y = 0; y < layout.height; y++) {
    for (let x = 0; x < layout.width; x++) {
      assert.notEqual(canvas.cells[y][x].ch, '┼', `unexpected cross at ${x},${y}`);
    }
  }
});

test('a shared column keeps a parent-child connector straight', () => {
  const snapshot = makeSnapshot({ sessionId: 'wire-test', runs: [{
    id: 'aligned', name: 'aligned', status: 'running',
    nodes: [
      { id: 'a', label: 'a', state: 'running', percent: 50 },
      { id: 'b', label: 'b', state: 'pending', percent: 0 },
      { id: 'c', label: 'c', state: 'pending', percent: 0 },
    ],
    edges: [{ from: 'a', to: 'c' }],
  }] });
  const { layout } = renderRun(snapshot.runs[0]);
  const source = layout.boxes.get('a');
  const target = layout.boxes.get('c');
  assert.equal(source.centerX, target.centerX);
  const edge = layout.edges.find(candidate => candidate.from === 'a' && candidate.to === 'c');
  assert.equal(edge.points.length, 2);
});

test('outgoing detours reuse one shared corridor', () => {
  const now = 1_000_000;
  const snapshot = normalizeSnapshot(new DemoEngine({ now, startOffset: 32_000 }).snapshot(now));
  const run = snapshot.runs.find(candidate => candidate.id === 'run_goldbach');
  const { layout } = renderRun(run, 47);
  const first = layout.edges.find(edge => edge.from === 'gb_sieve' && edge.to === 'gb_coverage');
  const second = layout.edges.find(edge => edge.from === 'gb_sieve' && edge.to === 'gb_pairs');
  assert.ok(first && second);
  const firstCells = new Set(cellsAlong(first.points).map(cell => `${cell.x},${cell.y}`));
  const shared = cellsAlong(second.points).filter(cell => firstCells.has(`${cell.x},${cell.y}`));
  assert.ok(shared.length >= 10, `expected a shared detour, got ${shared.length} shared cells`);
});

test('long connectors route around intermediate node boxes', () => {
  const now = 1_000_000;
  const snapshot = normalizeSnapshot(new DemoEngine({ now, startOffset: 32_000 }).snapshot(now));
  const run = snapshot.runs.find(candidate => candidate.id === 'run_goldbach');
  const { layout } = renderRun(run);
  const boxes = [...layout.boxes.values()];
  const inside = (x, y) => boxes.some(box =>
    x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h);

  for (const edge of layout.edges) {
    const source = layout.boxes.get(edge.from);
    const target = layout.boxes.get(edge.to);
    assert.equal(edge.points[0].x, source.centerX, `${edge.from} starts on center`);
    assert.equal(edge.points.at(-1).x, target.centerX, `${edge.to} ends on center`);
    if (source.centerX === target.centerX) {
      assert.equal(edge.points.length, 2, `${edge.from}->${edge.to} should be a straight column`);
    }
    for (const cell of cellsAlong(edge.points)) {
      assert.ok(!inside(cell.x, cell.y), `${edge.from}->${edge.to} enters a box at ${cell.x},${cell.y}`);
    }
    for (let index = 0; index < edge.points.length - 1; index++) {
      const a = edge.points[index];
      const b = edge.points[index + 1];
      assert.ok(a.x === b.x || a.y === b.y, `${edge.from}->${edge.to} has a diagonal segment`);
    }
  }
});

function tightRun() {
  return makeSnapshot({ runs: [{
    id: 'tight', name: 'tight', status: 'running',
    nodes: [
      { id: 'a', label: 'a', state: 'pending', percent: 0 },
      { id: 'b', label: 'b', state: 'pending', percent: 0 },
      { id: 'c', label: 'c', state: 'pending', percent: 0 },
    ],
    edges: [{ from: 'a', to: 'c' }],
  }] }).runs[0];
}

function wideRun() {
  return makeSnapshot({ runs: [{
    id: 'wide', name: 'wide', status: 'running',
    nodes: [
      { id: 'a', label: 'a', state: 'pending', percent: 0 },
      { id: 'z0', label: 'z0', state: 'pending', percent: 0 },
      { id: 'z1', label: 'z1', state: 'pending', percent: 0 },
      { id: 'z2', label: 'z2', state: 'pending', percent: 0 },
      { id: 't', label: 't', state: 'pending', percent: 0 },
    ],
    edges: [{ from: 'a', to: 't' }],
  }] }).runs[0];
}

function renderLayout(layout, { motion = false, time = 0, folded = new Set() } = {}) {
  const canvas = new Canvas(layout.width, layout.height, { fg: palette.text, bg: palette.panel });
  drawGraph(canvas, layout, {
    time, motion, palette, selectedId: undefined, folded,
    now: 1_000_000, connected: true, language: 'en',
  });
  return canvas;
}

function drawFrame(layout, { width = layout.width, height = layout.height, time = 0, motion = false, clip } = {}) {
  const canvas = new Canvas(width, height, { fg: palette.text, bg: palette.panel });
  drawGraph(canvas, layout, {
    time, motion, palette, selectedId: undefined, folded: new Set(),
    now: 1_000_000, connected: true, language: 'en', clip,
  });
  return canvas;
}

test('the wire raster is built once per layout and viewport', () => {
  resetWireRaster();
  const layout = computeLayout(tightRun(), 35);
  const first = drawFrame(layout, { motion: true, time: 500 });
  const built = wireRasterStats();
  assert.equal(built.builds, 1, 'the first frame builds the static raster');
  assert.equal(built.hits, 0);
  assert.equal(built.retained, 1, 'exactly one raster is retained');
  assert.equal(built.cells, layout.width * layout.height, 'the raster covers this layout and viewport');

  const second = drawFrame(layout, { motion: true, time: 500 });
  const warm = wireRasterStats();
  assert.equal(warm.builds, 1, 'the same layout and viewport never rebuilds the raster');
  assert.equal(warm.hits, 1);
  assert.deepEqual(second.cells, first.cells, 'the reused raster paints the same frame');

  // The viewer rebinds every box to the refreshed snapshot's node objects via
  // bindGraphLayout, which shallow-copies each box. Fresh box objects with an
  // identical rectangle must still reuse the raster.
  const rebound = {
    ...layout,
    boxes: new Map([...layout.boxes].map(([id, box]) => [id, { ...box, node: box.node }])),
  };
  for (const [id, box] of layout.boxes) {
    assert.notEqual(rebound.boxes.get(id), box, `${id} is a fresh box object`);
  }
  const third = drawFrame(rebound, { motion: true, time: 500 });
  assert.equal(wireRasterStats().builds, 1, 'rebound box objects with identical geometry reuse the raster');
  assert.equal(wireRasterStats().hits, 2);
  assert.deepEqual(third.cells, first.cells, 'rebinding node objects does not repaint a wire');
});

test('a changed viewport or layout rebuilds the raster without retaining a second one', () => {
  resetWireRaster();
  const layout = computeLayout(tightRun(), 35);
  const clip = { top: 0, bottom: 6 };
  drawFrame(layout, { clip });
  drawFrame(layout, { clip });
  assert.equal(wireRasterStats().builds, 1, 'a repeated viewport reuses the raster');

  // The viewport is part of the key: an identically sized layout scrolled to
  // another window must not paint the previous window's cells.
  drawFrame(layout, { clip: { top: 2, bottom: 8 } });
  assert.equal(wireRasterStats().builds, 2, 'a new viewport builds a new raster');
  assert.equal(wireRasterStats().cells, layout.width * 6, 'the raster is bounded to the viewport');

  // Same width, different geometry: the wire geometry, not the object, decides reuse.
  const folded = computeLayout(tightRun(), 35, { folded: new Set(['a', 'b', 'c']) });
  assert.notEqual(folded.height, layout.height);
  drawFrame(folded);
  const rebuilt = wireRasterStats();
  assert.equal(rebuilt.builds, 3, 'a changed layout builds a new raster');
  assert.equal(rebuilt.retained, 1, 'the previous layout is dropped, not kept in a map');
  assert.equal(rebuilt.cells, folded.width * folded.height);

  // A copied layout whose boxes moved must rebuild even though its dimensions
  // and owner objects look the same.
  const shifted = {
    ...folded,
    boxes: new Map([...folded.boxes].map(([id, box]) => [id, { ...box, x: box.x + 1 }])),
  };
  drawFrame(shifted);
  assert.equal(wireRasterStats().builds, 4, 'a moved box rebuilds the raster');

  // Returning to the first layout rebuilds instead of leaking one raster per
  // layout visited.
  drawFrame(layout, { clip });
  assert.equal(wireRasterStats().builds, 5);
  assert.equal(wireRasterStats().retained, 1);
});

test('a moved wire point rebuilds a layout with identical boxes', () => {
  resetWireRaster();
  const layout = computeLayout(tightRun(), 35);
  drawFrame(layout);
  assert.equal(wireRasterStats().builds, 1);

  // Clone the currently cached layout. Boxes keep the exact same values (the
  // clone is shallow-copied at the layout level), so only the point compare in
  // sameWireGeometry can explain a rebuild. These are fresh objects, matching
  // how the renderer consumes a layout: computeLayout returns one and
  // bindGraphLayout copies it; no product path mutates a published layout.
  const moved = {
    ...layout,
    edges: layout.edges.map(edge => ({ ...edge, points: edge.points.map(point => ({ ...point })) })),
  };
  assert.deepEqual(moved.boxes, layout.boxes, 'the clone keeps byte-identical boxes');
  moved.edges[0].points[0].y += 1;
  drawFrame(moved);
  assert.equal(wireRasterStats().builds, 2, 'only the moved wire point can cause this rebuild');
  assert.equal(wireRasterStats().retained, 1);
});

test('a warm wire raster paints byte-identical cells to a cold build', () => {
  const now = 1_000_000;
  const snapshot = normalizeSnapshot(new DemoEngine({ now, startOffset: 32_000 }).snapshot(now));
  const run = snapshot.runs.find(candidate => candidate.id === 'run_integration');
  for (const [name, width, height, motion, time] of [
    ['120x40 animated', 120, 40, true, 750],
    ['120x40 static', 120, 40, false, 0],
    ['140x42 animated', 140, 42, true, 1000],
  ]) {
    const layout = computeLayout(run, width);
    const clip = { top: 0, bottom: height };
    resetWireRaster();
    const cold = drawFrame(layout, { height, motion, time, clip });
    assert.equal(wireRasterStats().builds, 1, `${name}: the cold frame builds once`);

    // Warm the cache at other instants so the per-frame flow array is
    // rewritten before the compared frame.
    drawFrame(layout, { height, motion: true, time: 0, clip });
    drawFrame(layout, { height, motion: true, time: 1250, clip });
    const warm = drawFrame(layout, { height, motion, time, clip });
    assert.equal(wireRasterStats().builds, 1, `${name}: warm frames reuse the static raster`);
    assert.deepEqual(warm.cells, cold.cells, `${name}: cached and cold frames differ`);
  }
});

test('flow cells are cached on the wire raster and reused without reallocation', () => {
  resetWireRaster();
  const layout = computeLayout(tightRun(), 35);
  const cold = drawFrame(layout, { motion: true, time: 750 });
  const built = wireRasterStats();
  assert.equal(built.builds, 1, 'the first animated frame builds the raster');
  assert.ok(built.flow.cachedCells > 0, 'the raster stores one flow-cell list per edge');
  assert.equal(built.flow.allocatedCells, built.flow.cachedCells,
    'the build allocates exactly the cells it caches');
  assert.ok(built.flow.evaluatedCells > 0, 'the band evaluates real cells');
  assert.ok(built.flow.skippedCells > built.flow.evaluatedCells,
    'the band is a small window of the whole wire');
  assert.equal(built.flow.skippedCells + built.flow.evaluatedCells, built.flow.cachedCells,
    'every cached cell is either skipped or evaluated once');

  const warm = drawFrame(layout, { motion: true, time: 750 });
  const reused = wireRasterStats();
  assert.equal(reused.builds, 1, 'the animated frame reuses the raster');
  assert.equal(reused.hits, 1);
  assert.equal(reused.flow.allocatedCells, built.flow.allocatedCells,
    'a raster hit must not allocate flow cells again');
  assert.equal(reused.flow.cachedCells, built.flow.cachedCells);
  assert.deepEqual(warm.cells, cold.cells, 'cached flow cells paint the same pixels');

  // A cold rebuild at the same instant must also repaint the same pixels; only
  // the cached lists made the warm frame cheaper.
  resetWireRaster();
  const rebuilt = drawFrame(layout, { motion: true, time: 750 });
  const rebuiltStats = wireRasterStats();
  assert.deepEqual(rebuilt.cells, cold.cells, 'cold and cached animation pixels match');
  assert.equal(rebuiltStats.flow.allocatedCells, rebuiltStats.flow.cachedCells);
  assert.equal(rebuiltStats.flow.allocatedCells, built.flow.allocatedCells,
    'one allocation per raster build, not per frame');
});

test('the shimmer band covers exactly the cells with nonzero intensity', () => {
  const totals = [2, 3, 10, 44, 99, 100, 101, 120];
  const times = [0, 1, 125, 500, 750, 999, 1000, 1250, 1500, 1999, 2000, 2731];
  for (const total of totals) {
    for (const time of times) {
      const band = wireShimmerBand(total, time);
      assert.ok(band.start >= 0, 'the band starts at an existing cell');
      assert.ok(band.end <= total - 1, 'the band ends at an existing cell');
      for (let distance = 0; distance < total; distance++) {
        const inside = distance >= band.start && distance <= band.end;
        const intensity = wireShimmerIntensity(distance, total, time);
        if (!inside) assert.equal(intensity, 0, 'distance ' + distance + ' outside the band is dark at ' + time + 'ms / ' + total);
        if (intensity > 0) assert.ok(inside, 'distance ' + distance + ' is lit at ' + time + 'ms / ' + total + ' but outside the band');
      }
    }
  }
});

test('the shimmer evaluates deterministic zero-intensity band edges without painting them', () => {
  resetWireRaster();
  const layout = computeLayout(tightRun(), 35);
  // The public intensity function has exact zero-valued band endpoints at
  // total=100/time=500; prove those endpoints before checking raster bounds.
  assert.equal(wireShimmerIntensity(15, 100, 500), 0);
  assert.equal(wireShimmerIntensity(25, 100, 500), 0);
  drawFrame(layout, { motion: true, time: 500 });
  const stats = wireRasterStats().flow;
  assert.equal(stats.zeroCells, 0, 'the short raster wire has no sampled zero endpoint');
  assert.equal(stats.evaluatedCells, 10, 'the exact shimmer window is evaluated');
  assert.ok(stats.evaluatedCells < stats.cachedCells, 'only the band is evaluated');
  assert.equal(stats.skippedCells + stats.evaluatedCells, stats.cachedCells,
    'every cached cell is either skipped or evaluated once');
});

test('tight single-column detours leave and enter through vertical stubs', () => {
  const layout = computeLayout(tightRun(), 35);
  const source = layout.boxes.get('a');
  const target = layout.boxes.get('c');
  const edge = layout.edges.find(candidate => candidate.from === 'a' && candidate.to === 'c');
  assert.ok(edge);
  assert.deepEqual(edge.points[0], { x: source.centerX, y: source.y + source.h });
  assert.equal(edge.points[1].x, edge.points[0].x);
  assert.ok(edge.points[1].y > edge.points[0].y, 'the first move is downward');
  const before = edge.points.at(-2);
  const last = edge.points.at(-1);
  assert.equal(last.x, target.centerX);
  assert.equal(last.y, target.y - 1);
  assert.equal(before.x, target.centerX);
  assert.ok(last.y > before.y, 'the last move is downward into the target');
  assert.equal(pathHitsBox(edge.points, [...layout.boxes.values()]), false);
});

test('same-row adjacent boxes exit downward and enter from below', () => {
  const source = { x: 0, y: 2, w: 12, h: 6, centerX: 6 };
  const target = { x: 12, y: 2, w: 12, h: 6, centerX: 18 };
  const points = wirePoints(source, target);
  assert.ok(points, 'same-row boxes must still connect');
  assert.deepEqual(points[0], { x: 6, y: 8 });
  assert.equal(points[1].x, points[0].x);
  assert.ok(points[1].y > points[0].y, 'the connector leaves downward');
  const before = points.at(-2);
  const last = points.at(-1);
  assert.deepEqual(last, { x: 18, y: 8 });
  assert.equal(before.x, last.x);
  assert.ok(last.y < before.y, 'the connector enters from below');
  assert.equal(pathHitsBox(points, [source, target]), false);
});

test('zero-gutter fallback keeps a deterministic source stub clear of boxes', () => {
  const run = tightRun();
  const layout = computeLayout(run, 34);
  const source = layout.boxes.get('a');
  const edge = layout.edges.find(candidate => candidate.from === 'a' && candidate.to === 'c');
  assert.ok(edge, 'the edge is not silently dropped');
  assert.equal(edge.fallback, true);
  assert.equal(layout.fallbackEdges, layout.edges.filter(candidate => candidate.fallback).length);
  assert.ok(layout.fallbackEdges > 0, 'the stub is counted, not silently substituted');
  assert.deepEqual(edge.points[0], { x: source.centerX, y: source.y + source.h });
  assert.ok(edge.points.length > 1, 'the fallback is still drawable');
  assert.equal(pathHitsBox(edge.points, [...layout.boxes.values()]), false);
  const again = computeLayout(run, 34).edges.find(candidate => candidate.from === 'a');
  assert.deepEqual(again.points, edge.points, 'the fallback is deterministic');
});

test('every routed edge carries a downward arm on its source-adjacent cell', () => {
  const cases = [
    ['tight', tightRun(), 35, new Set()],
    ['tight folded', tightRun(), 35, new Set(['a', 'b', 'c'])],
    ['wide wrapped', wideRun(), 60, new Set()],
    ['wide folded', wideRun(), 60, new Set(['a', 'z0', 'z1', 'z2', 't'])],
  ];
  for (const [name, run, width, folded] of cases) {
    const layout = computeLayout(run, width, { folded });
    const canvas = renderLayout(layout, { folded });
    assert.ok(layout.edges.length > 0, `${name} layout has edges`);
    for (const edge of layout.edges) {
      const source = layout.boxes.get(edge.from);
      assert.deepEqual(edge.points[0], { x: source.centerX, y: source.y + source.h }, `${name} ${edge.from} starts adjacent`);
      assert.equal(edge.points[1].x, edge.points[0].x, `${name} ${edge.from} first segment is vertical`);
      assert.ok(edge.points[1].y > edge.points[0].y, `${name} ${edge.from} first segment points down`);
      const glyph = canvas.cells[edge.points[0].y][edge.points[0].x].ch;
      assert.ok(verticalGlyphs.has(glyph), `${name} ${edge.from}->${edge.to} adjacent glyph ${JSON.stringify(glyph)}`);
    }
  }
});

test('drawGraph filters nodes only when a filter set is supplied', () => {
  const layout = computeLayout(tightRun(), 35);
  const box = layout.boxes.get('a');
  const unfiltered = renderLayout(layout);
  for (const value of layout.boxes.values()) {
    assert.notEqual(unfiltered.cell(value.x + 2, value.y + 1).ch, '~', 'default draw marks no node filtered');
  }
  const canvas = new Canvas(layout.width, layout.height, { fg: palette.text, bg: palette.panel });
  drawGraph(canvas, layout, {
    time: 0, motion: false, palette, selectedId: undefined, folded: new Set(),
    now: 1_000_000, connected: true, language: 'en', filteredIds: new Set(),
  });
  assert.equal(canvas.cell(box.x + 2, box.y + 1).ch, '~', 'an active empty filter still marks nodes filtered');
});

test('pending cells use the legend yellow border and text without dim', () => {
  assert.equal(palette.pending, palette.blocked);
  const layout = computeLayout(tightRun(), 35);
  const canvas = renderLayout(layout);
  const box = layout.boxes.get('a');
  const border = canvas.cell(box.x, box.y);
  const title = canvas.cell(box.x + 2, box.y + 1);
  assert.equal(border.fg, palette.pending);
  assert.equal(border.flags & DIM, 0);
  assert.equal(title.fg, palette.text);
  assert.equal(title.flags & DIM, 0);
});

test('edge shimmer ports OmO padded cosine sweep with 11 band positions', () => {
  assert.equal(wireShimmerIntensity(20, 100, 500), 1);
  assert.equal(wireShimmerIntensity(15, 100, 500), 0);
  assert.equal(wireShimmerIntensity(25, 100, 500), 0);
  assert.equal(wireShimmerIntensity(14, 100, 500), 0);
  assert.equal(wireShimmerIntensity(26, 100, 500), 0);
  assert.equal(wireShimmerIntensity(20, 100, 0), 0);
  assert.equal(wireShimmerIntensity(20, 100, 2000), 0);
  const lit = Array.from({ length: 11 }, (_, index) => index + 15)
    .filter(distance => wireShimmerIntensity(distance, 100, 500) > 0);
  assert.equal(lit.length, 9);
});

test('edge animation recolors wire glyphs without dot markers', () => {
  const layout = computeLayout(tightRun(), 35);
  const off = renderLayout(layout, { motion: false, time: 0 });
  const on = renderLayout(layout, { motion: true, time: 750 });
  const wire = new Set(Object.values(WIRE_GLYPHS));
  const markers = new Set(['×', '◌', '▽', '▼', '✓', '◆', ...directionGlyphs]);
  const inBox = (x, y) => [...layout.boxes.values()].some(box =>
    x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h);
  let live = 0;
  for (let y = 0; y < layout.height; y++) {
    for (let x = 0; x < layout.width; x++) {
      if (inBox(x, y)) continue;
      const before = off.cells[y][x];
      const after = on.cells[y][x];
      assert.notEqual(before.ch, '•', `motion-off dot at ${x},${y}`);
      assert.notEqual(before.ch, '·', `motion-off dot at ${x},${y}`);
      assert.notEqual(after.ch, '•', `motion-on dot at ${x},${y}`);
      assert.notEqual(after.ch, '·', `motion-on dot at ${x},${y}`);
      assert.equal(after.ch, before.ch, `flow must keep the wire glyph at ${x},${y}`);
      if (before.ch === ' ') continue;
      assert.ok(wire.has(before.ch) || markers.has(before.ch), `unexpected wire glyph ${JSON.stringify(before.ch)} at ${x},${y}`);
      assert.equal(before.flags & BOLD, 0, `motion-off wire is not bold at ${x},${y}`);
      if (!(after.flags & DIM)) live++;
    }
  }
  assert.ok(live >= 6 && live <= 11, `expected a 6-10 cell head/trail plus the arrow, got ${live} live cells`);
});

// ---- Phase 3 regressions (ui-render-a) ----

// Slot choice is a slot DP, not a C(columns, count) enumeration. The
// 40-of-80 case would not terminate under the old depth-first search.
test('slot assignment is polynomial and always distinct', () => {
  assert.deepEqual(assignSlots(3, [0, 0, 0], 5), [0, 1, 2]);
  assert.deepEqual(assignSlots(4, [0, 0, 2, 2], 6), [0, 1, 2, 3]);

  const targets = Array.from({ length: 40 }, (_, index) => index * 2);
  const slots = assignSlots(40, targets, 80);
  assert.equal(slots.length, 40);
  assert.equal(new Set(slots).size, 40, 'every node owns a distinct slot');
  assert.deepEqual(slots, targets);
  for (let index = 1; index < slots.length; index++) {
    assert.ok(slots[index] > slots[index - 1], 'slots are strictly increasing');
  }
});

// Layout height (and therefore the per-frame canvas/grid) is bounded.
test('a very long workflow is capped at MAX_LAYOUT_ROWS', () => {
  const nodes = Array.from({ length: 500 }, (_, index) => ({
    id: `long-${index}`, label: `long-${index}`, state: 'pending',
  }));
  const edges = nodes.slice(1).map((node, index) => ({ from: nodes[index].id, to: node.id }));
  const layout = computeLayout(makeSnapshot({ runs: [{
    id: 'long', name: 'long', status: 'running', nodes, edges,
  }] }).runs[0], 120);
  assert.equal(MAX_LAYOUT_ROWS, 4096, 'the layout cap is a measured budget, not a tunable');
  assert.equal(layout.height, MAX_LAYOUT_ROWS);
  assert.equal(layout.capped, true);
  assert.ok(layout.hiddenNodes > 0, 'the cap hides the tail of the workflow');
  assert.equal(layout.boxes.size + layout.hiddenNodes, nodes.length,
    'every node is either laid out or counted as hidden');
  assert.ok(layout.boxes.size < nodes.length, 'nodes past the cap are not laid out');
  assert.ok(layout.edges.length > 0, 'the visible prefix still routes its edges');

  const short = computeLayout(makeSnapshot({ runs: [{
    id: 'short', name: 'short', status: 'running',
    nodes: nodes.slice(0, 3), edges: edges.slice(0, 2),
  }] }).runs[0], 120);
  assert.equal(short.capped, false);
  assert.equal(short.hiddenNodes, 0);
});

test('the layout key covers run, width, fold, node order, and edge order', () => {
  const run = {
    id: 'key-run',
    nodes: ['a', 'b', 'c'].map(id => ({ id, label: id, state: 'pending' })),
    edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }],
  };
  const base = graphLayoutKey(run, 40);
  assert.equal(base, graphLayoutKey(run, 40), 'the key is stable for the same geometry');
  assert.notEqual(base, graphLayoutKey({ ...run, id: 'other-run' }, 40), 'run identity is keyed');
  assert.notEqual(base, graphLayoutKey(run, 41), 'width is keyed');
  assert.notEqual(base, graphLayoutKey(run, 40, { folded: new Set(['b']) }), 'fold is keyed');
  assert.notEqual(base, graphLayoutKey(run, 40, { perspective: 'agent' }), 'perspective is keyed');
  assert.equal(base, graphLayoutKey(run, 40, { perspective: 'task' }), 'task perspective remains the default');
  assert.equal(base, graphLayoutKey(run, 40, { perspective: 'task', selectedId: 'a', filter: 'failed' }), 'selection/filter are not key inputs');
  assert.equal(
    base,
    graphLayoutKey(run, 40, { perspective: 'task', foldedStations: new Set([JSON.stringify(['agent', 'a'])]) }),
    'folded stations are agent-only key inputs',
  );
  const taskFoldedStations = new Set([JSON.stringify(['agent', 'a'])]);
  const taskLayout = computeLayout(run, 40, { foldedStations: taskFoldedStations });
  assert.equal(taskLayout.key, graphLayoutKey(run, 40, { perspective: 'task', foldedStations: taskFoldedStations }));
  assert.equal(graphLayoutMatches(taskLayout, run, 40, new Set(), { foldedStations: taskFoldedStations }), true);
  assert.equal(
    graphLayoutKey(run, 40, { folded: new Set(['c', 'a']) }),
    graphLayoutKey(run, 40, { folded: new Set(['a', 'c']) }),
    'fold order is not geometry',
  );
  const reversedNodes = [...run.nodes].reverse();
  assert.notEqual(base, graphLayoutKey({ ...run, nodes: reversedNodes }, 40), 'node order is keyed even for the same set');
  const reversedEdges = [...run.edges].reverse();
  assert.notEqual(base, graphLayoutKey({ ...run, edges: reversedEdges }, 40), 'edge order is keyed even for the same set');
});

test('task layout uses expanded, compact, and folded card heights', () => {
  const run = tightRun();
  const wide = computeLayout(run, 35);
  const compact = computeLayout(run, 25);
  const folded = computeLayout(run, 35, { folded: new Set(['a', 'b', 'c']) });
  assert.equal(wide.boxes.get('a').h, 7);
  assert.equal(compact.boxes.get('a').h, 7);
  const narrow = computeLayout(run, 21);
  assert.equal(narrow.boxes.get('a').h, 5);
  assert.equal(folded.boxes.get('a').h, 3);
});

test('computeLayout publishes the key it was built from and no stale row map', () => {
  const run = tightRun();
  const layout = computeLayout(run, 35);
  assert.equal(layout.key, graphLayoutKey(run, 35));
  assert.equal('rows' in layout, false, 'rows would alias boxes after a rebind; omit it');
});

test('a supplied layout matches only the exact width and geometry key', () => {
  const run = tightRun();
  const layout = computeLayout(run, 35);
  assert.equal(graphLayoutMatches(layout, run, 35, new Set()), true);
  assert.equal(graphLayoutMatches(layout, run, 36, new Set()), false, 'a wider pane rejects the layout');
  // The key is computed for the call width, so only the explicit width guard
  // rejects this layout. Removing that guard makes this assertion fail.
  assert.equal(
    graphLayoutMatches({ ...layout, width: 36 }, run, 35, new Set()),
    false,
    'the layout width itself must equal the content width',
  );
  assert.equal(
    graphLayoutMatches({ ...layout, key: 'stale' }, run, 35, new Set()),
    false,
    'the key must match, not just the node count',
  );
  assert.equal(graphLayoutMatches(layout, run, 35, new Set(['a'])), false, 'a fold change rejects the layout');
});

test('a capped layout is reusable only when its hidden count completes the node list', () => {
  const nodes = Array.from({ length: 500 }, (_, index) => ({ id: `cap-${index}`, label: `cap-${index}`, state: 'pending' }));
  const edges = nodes.slice(1).map((node, index) => ({ from: nodes[index].id, to: node.id }));
  const run = { id: 'capped', nodes, edges };
  const layout = computeLayout(run, 52);
  assert.equal(layout.capped, true);
  assert.equal(layout.boxes.size, 342);
  assert.equal(layout.hiddenNodes, 158);
  assert.equal(graphLayoutMatches(layout, run, 52, new Set()), true, 'the full key makes a capped layout reusable');
  assert.equal(
    graphLayoutMatches({ ...layout, hiddenNodes: layout.hiddenNodes - 1 }, run, 52, new Set()),
    false,
    'boxes plus hidden must account for every node',
  );
  const short = new Map([...layout.boxes].slice(1));
  assert.equal(
    graphLayoutMatches({ ...layout, boxes: short }, run, 52, new Set()),
    false,
    'a missing box cannot be hidden silently',
  );
});

// Two independent edges crossing are not painted as a dependency
// junction; a real fan-in/fan-out junction keeps its cross glyph.
test('a false wire crossing is painted as a pass-under, not a junction', () => {
  const now = 1_000_000;
  const snapshot = normalizeSnapshot(new DemoEngine({ now, startOffset: 32_000 }).snapshot(now));
  const run = snapshot.runs.find(candidate => candidate.id === 'run_integration');
  const { layout, canvas } = renderRun(run, 60);
  assert.equal(layout.height > 42, true, 'the fixture still has the crossing row');

  // This cell carried a horizontal edge and an unrelated vertical edge: the
  // vertical arm survives, so the glyph cannot imply a four-way junction.
  assert.equal(canvas.cells[46][30].ch, '│');
  assert.equal(canvas.cells[46][29].ch, '─');
  assert.equal(canvas.cells[46][31].ch, '─');
  assert.equal(canvas.cells[45][30].ch, '│');
  assert.equal(canvas.cells[47][30].ch, '│');

  assert.equal(canvas.cells[23][30].ch, '┼');
  assert.equal(canvas.cells[57][30].ch, '┼');
});

function freeWireLayout(width, height, edges) {
  return {
    width, height, perspective: 'task', boxes: new Map(),
    edges: edges.map(edge => ({ fallback: false, unrouted: false, length: 0, ...edge })),
    capped: false, hiddenNodes: 0, fallbackEdges: 0, unroutedEdges: 0, key: 'free-wire-test',
  };
}

function drawFreeWires(layout, { motion = true, time = 0 } = {}) {
  const canvas = new Canvas(layout.width, layout.height, { fg: palette.text, bg: palette.panel });
  drawGraph(canvas, layout, {
    time, motion, palette, selectedId: undefined, folded: new Set(),
    now: 1_000_000, connected: true, language: 'en',
  });
  return canvas;
}

const peakTime = (total, distance) => ((distance + 10) / (total + 20)) * 2000;

test('rainbow wire highlight advances only from source to target along its own path', () => {
  resetWireRaster();
  const total = 22;
  const layout = freeWireLayout(30, 30, [{
    from: 's', to: 't', status: 'running',
    points: [{ x: 10, y: 1 }, { x: 10, y: 22 }],
  }]);
  const d1 = 4; const d2 = 14;
  const t1 = peakTime(total, d1); const t2 = peakTime(total, d2);
  const off = drawFreeWires(layout, { motion: false, time: t1 });
  const offLater = drawFreeWires(layout, { motion: false, time: t2 });
  const on1 = drawFreeWires(layout, { motion: true, time: t1 });
  const on2 = drawFreeWires(layout, { motion: true, time: t2 });
  const lit1 = on1.cells[1 + d1][10];
  const lit2 = on2.cells[1 + d2][10];
  assert.equal(lit1.ch, '│');
  assert.equal(lit1.fg, rainbowColor(d1, total, palette.accent, palette.accent2, { shift: t1 / 900 }));
  assert.equal(lit1.flags & DIM, 0);
  assert.equal(lit2.ch, '│');
  assert.equal(lit2.fg, rainbowColor(d2, total, palette.accent, palette.accent2, { shift: t2 / 900 }));
  assert.equal(on1.cells[1 + d2][10].fg, palette.running, 'target-side cell is not lit at t1');
  assert.equal(on2.cells[1 + d1][10].fg, palette.running, 'source-side cell is no longer lit at t2');
  assert.equal(off.cells[1 + d1][10].fg, palette.running, 'motion-off keeps status base color');
  assert.notEqual(off.cells[1 + d1][10].flags & DIM, 0, 'motion-off base wire stays dim');
  assert.deepEqual(off.cells, offLater.cells, 'motion-off frames are frozen across time');
  assert.notDeepEqual(on1.cells, off.cells, 'live highlight differs from frozen wire');
  assert.equal(off.cells[22][10].ch, '↓');
  assert.equal(off.cells[22][10].fg, palette.running);
  assert.equal(off.cells[11][10].ch, '▼', 'status marker sits at the wire midpoint');
  assert.equal(off.cells[11][10].fg, palette.running);

  const reverseTotal = 23;
  const reverse = freeWireLayout(30, 20, [{
    from: 'right', to: 'left', status: 'running',
    points: [{ x: 24, y: 10 }, { x: 2, y: 10 }],
  }]);
  const reverseTime = peakTime(reverseTotal, 6);
  const reverseCanvas = drawFreeWires(reverse, { motion: true, time: reverseTime });
  const reverseLit = reverseCanvas.cells[10][24 - 6];
  assert.equal(reverseLit.ch, '─');
  assert.equal(reverseLit.fg, rainbowColor(6, reverseTotal, palette.accent, palette.accent2, { shift: reverseTime / 900 }));
});

test('a rainbow highlight at a crossing paints only the active owner arm', () => {
  resetWireRaster();
  const layout = freeWireLayout(30, 45, [
    { from: 'v', to: 'v2', status: 'running', points: [{ x: 10, y: 1 }, { x: 10, y: 41 }] },
    { from: 'h', to: 'h2', status: 'running', points: [{ x: 2, y: 10 }, { x: 26, y: 10 }] },
  ]);
  const time = 800;
  const canvas = drawFreeWires(layout, { motion: true, time });
  const crossing = canvas.cells[10][10];
  assert.equal(crossing.ch, '─', 'active horizontal edge owns the crossing glyph');
  assert.equal(crossing.fg, rainbowColor(8, 25, palette.accent, palette.accent2, { shift: time / 900 }));
  assert.equal(crossing.flags & DIM, 0);
  const above = canvas.cells[9][10];
  assert.equal(above.ch, '│');
  assert.notEqual(above.flags & DIM, 0, 'the unrelated vertical edge is not lit at the crossing time');
  assert.equal(above.fg, palette.running);
});

test('edge markers reveal status and refresh when rebound node state changes', () => {
  resetWireRaster();
  const run = makeSnapshot({ runs: [{
    id: 'edge-status-render', name: 'edge status render', status: 'running',
    nodes: [
      { id: 'w1', state: 'pending' }, { id: 'w2', state: 'pending' },
      { id: 'b1', state: 'blocked' }, { id: 'b2', state: 'completed' },
      { id: 'f1', state: 'failed' }, { id: 'f2', state: 'pending' },
      { id: 'r1', state: 'running' }, { id: 'r2', state: 'pending' },
      { id: 'p1', state: 'completed' }, { id: 'p2', state: 'skipped' },
    ],
    edges: [
      { from: 'w1', to: 'w2' }, { from: 'b1', to: 'b2' }, { from: 'f1', to: 'f2' },
      { from: 'r1', to: 'r2' }, { from: 'p1', to: 'p2' },
    ],
  }] }).runs[0];
  const layout = computeLayout(run, 100);
  const expected = new Map([
    ['w1', ['waiting', '▽', palette.pending]],
    ['b1', ['blocked', '◌', palette.blocked]],
    ['f1', ['failed', '×', palette.failed]],
    ['r1', ['running', '▼', palette.running]],
    ['p1', ['passed', '✓', palette.completed]],
  ]);
  const canvas = renderLayout(layout);
  for (const [from, [status, marker, color]] of expected) {
    const edge = layout.edges.find(candidate => candidate.from === from);
    assert.ok(edge, `${from} edge exists`);
    assert.equal(edge.status, status);
    const end = edge.points.at(-1);
    const arrow = canvas.cell(end.x, end.y);
    assert.ok(directionGlyphs.has(arrow.ch), `${status} target end paints a direction arrow`);
    assert.equal(arrow.fg, color, `${status} arrow color`);
    const body = findEdgeCell(canvas, edge, marker);
    assert.ok(body, `${status} body marker ${marker}`);
    assert.notDeepEqual(body, end, `${status} body marker stays off the target end`);
    assert.equal(canvas.cell(body.x, body.y).fg, color, `${status} color`);
  }

  const tight = computeLayout(tightRun(), 35);
  const tightEdge = tight.edges[0];
  const tightEnd = tightEdge.points.at(-1);
  const before = renderLayout(tight);
  assert.equal(before.cell(tightEnd.x, tightEnd.y).ch, '↓');
  assert.equal(before.cell(tightEnd.x, tightEnd.y).fg, palette.pending);
  const beforeMarker = findEdgeCell(before, tightEdge, '▽');
  assert.ok(beforeMarker);
  assert.equal(before.cell(beforeMarker.x, beforeMarker.y).fg, palette.pending);
  const buildsBefore = wireRasterStats().builds;
  const failed = {
    ...tight,
    boxes: new Map([...tight.boxes].map(([id, box]) => [id,
      box.node?.id === 'a' ? { ...box, node: { ...box.node, state: 'failed' } } : box])),
  };
  const afterRender = renderLayout(failed);
  assert.equal(afterRender.cell(tightEnd.x, tightEnd.y).ch, '↓');
  assert.equal(afterRender.cell(tightEnd.x, tightEnd.y).fg, palette.failed);
  const afterMarker = findEdgeCell(afterRender, tightEdge, '×');
  assert.ok(afterMarker);
  assert.equal(afterRender.cell(afterMarker.x, afterMarker.y).fg, palette.failed);
  assert.equal(wireRasterStats().builds, buildsBefore + 1, 'status changes rebuild the wire raster');

  const mixedRun = makeSnapshot({ runs: [{
    id: 'mixed-handoff', name: 'mixed handoff', status: 'running',
    nodes: [
      { id: 'a1', state: 'running', agent: 'alice' },
      { id: 'a2', state: 'completed', agent: 'alice' },
      { id: 'b1', state: 'blocked', agent: 'bob' },
      { id: 'b2', state: 'completed', agent: 'bob' },
    ],
    edges: [{ from: 'a1', to: 'b1' }, { from: 'a2', to: 'b2' }],
  }] }).runs[0];
  const agentLayout = computeLayout(mixedRun, 80, { perspective: 'agent' });
  const mixedEdge = agentLayout.edges.find(edge => edge.status === 'mixed');
  assert.ok(mixedEdge, 'mixed station handoff exists');
  const mixedCanvas = renderLayout(agentLayout);
  const mixedEnd = mixedEdge.points.at(-1);
  assert.ok(directionGlyphs.has(mixedCanvas.cell(mixedEnd.x, mixedEnd.y).ch), 'mixed handoff end paints a direction arrow');
  assert.equal(mixedCanvas.cell(mixedEnd.x, mixedEnd.y).fg, palette.borderHot);
  const mixedMarker = findEdgeCell(mixedCanvas, mixedEdge, '◆');
  assert.ok(mixedMarker, 'mixed marker sits on the wire body');
  assert.equal(mixedCanvas.cell(mixedMarker.x, mixedMarker.y).fg, palette.borderHot);

  const failedStation = makeSnapshot({ runs: [{
    id: 'failed-station-handoff', name: 'failed station handoff', status: 'failed',
    nodes: [
      { id: 'd1', label: 'lib-core', state: 'completed', agent: 'deep' },
      { id: 'u1', label: 'docker', state: 'completed', agent: 'high' },
      { id: 'u2', label: 'herdr', state: 'failed', agent: 'high' },
      { id: 'u3', label: 'test-contract', state: 'skipped', agent: 'high' },
    ],
    edges: [{ from: 'd1', to: 'u3' }, { from: 'u1', to: 'u3' }, { from: 'u2', to: 'u3' }, { from: 'u3', to: 'd1' }],
  }] }).runs[0];
  const failedAgentLayout = computeLayout(failedStation, 80, { perspective: 'agent' });
  assert.equal(failedAgentLayout.edges.length, 2);
  assert.ok(failedAgentLayout.edges.every(edge => edge.status === 'failed'), 'failed station forces incident handoffs failed');
  const failedAgentCanvas = renderLayout(failedAgentLayout);
  for (const edge of failedAgentLayout.edges) {
    const end = edge.points.at(-1);
    const arrow = failedAgentCanvas.cell(end.x, end.y);
    assert.ok(directionGlyphs.has(arrow.ch), 'target end paints a direction arrow, not a status glyph');
    assert.equal(arrow.fg, palette.failed);
    assert.equal(findEdgeCell(failedAgentCanvas, edge, '✓'), undefined, 'no passed checkmark remains on a failed station handoff');
    const marker = findEdgeCell(failedAgentCanvas, edge, '×');
    assert.ok(marker, 'failed marker sits on the wire body');
    assert.equal(failedAgentCanvas.cell(marker.x, marker.y).fg, palette.failed);
  }
  const scene = graphScene(failedStation, 'agent');
  const recoveredStations = new Map(scene.stations.map(station => [station.key, {
    ...station,
    aggregateState: 'completed',
    members: station.members.map(member => ({ ...member, node: { ...member.node, state: 'completed' } })),
  }]));
  const recoveredLayout = {
    ...failedAgentLayout,
    boxes: new Map([...failedAgentLayout.boxes].map(([key, box]) => [key, { ...box, station: recoveredStations.get(key) }])),
  };
  const recoveredCanvas = renderLayout(recoveredLayout);
  for (const edge of recoveredLayout.edges) {
    const end = edge.points.at(-1);
    assert.equal(recoveredCanvas.cell(end.x, end.y).fg, palette.completed, 'rebound station state recomputes wire status');
    assert.ok(findEdgeCell(recoveredCanvas, edge, '✓'), 'passed marker returns when the station recovers');
  }
});

test('wire highlight never paints node boxes and follows a bent path in order', () => {
  resetWireRaster();
  const tight = computeLayout(tightRun(), 35);
  const off = renderLayout(tight, { motion: false, time: 500 });
  const on = renderLayout(tight, { motion: true, time: 750 });
  for (const box of tight.boxes.values()) {
    for (let y = box.y; y < box.y + box.h; y++) {
      for (let x = box.x; x < box.x + box.w; x++) {
        assert.deepEqual(on.cell(x, y), off.cell(x, y), `wire highlight stays out of node box at ${x},${y}`);
      }
    }
  }
  const total = 21;
  const layout = freeWireLayout(30, 16, [{
    from: 's', to: 't', status: 'running',
    points: [{ x: 3, y: 1 }, { x: 3, y: 6 }, { x: 12, y: 6 }, { x: 12, y: 12 }],
  }]);
  const distance = 9;
  const time = peakTime(total, distance);
  const canvas = drawFreeWires(layout, { motion: true, time });
  const cell = canvas.cells[6][7];
  assert.equal(cell.ch, '─');
  assert.equal(cell.fg, rainbowColor(distance, total, palette.accent, palette.accent2, { shift: time / 900 }));
  const marker = canvas.cells[6][8];
  assert.equal(marker.ch, '▼', 'the body marker keeps its glyph when lit');
  assert.equal(marker.fg, rainbowColor(10, total, palette.accent, palette.accent2, { shift: time / 900 }));
  assert.equal(canvas.cells[2][3].fg, palette.running);
  assert.equal(canvas.cells[11][12].fg, palette.running);
});

test('completed-to-completed edges emit no moving rainbow highlight', () => {
  resetWireRaster();
  const run = makeSnapshot({ runs: [{
    id: 'finished', name: 'finished', status: 'completed',
    nodes: [{ id: 'a', label: 'a', state: 'completed' }, { id: 'b', label: 'b', state: 'completed' }],
    edges: [{ from: 'a', to: 'b' }],
  }] }).runs[0];
  const layout = computeLayout(run, 80);
  const edge = layout.edges.find(candidate => candidate.from === 'a' && candidate.to === 'b');
  assert.equal(edge.status, 'passed');
  const first = renderLayout(layout, { motion: true, time: 0 });
  const later = renderLayout(layout, { motion: true, time: 1000 });
  assert.deepEqual(first.cells, later.cells, 'passed edge emits no time-varying highlight');
  const end = edge.points.at(-1);
  assert.equal(first.cell(end.x, end.y).ch, '↓');
  assert.equal(first.cell(end.x, end.y).fg, palette.completed);
  const marker = findEdgeCell(first, edge, '✓');
  assert.ok(marker, 'passed marker sits on the wire body');
  assert.equal(first.cell(marker.x, marker.y).fg, palette.completed);
  const active = renderLayout(layout, { motion: false, time: 0 });
  assert.deepEqual(first.cells, active.cells, 'passed edge frame matches frozen motion-off frame');
});
