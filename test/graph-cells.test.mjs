import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BOLD, Canvas, DIM } from '../src/canvas.mjs';
import { createTheme, paletteFor, rainbowColor } from '../src/theme.mjs';
import { width } from '../src/text.mjs';
import { DemoEngine } from '../src/demo.mjs';
import { activitySummary, normalizeSnapshot } from '../src/model.mjs';
import { buildAgentScene } from '../src/graph-scene.mjs';
import {
  AGENT_SELECTION_FLOW_PERIOD_MS, KAOMOJI_FRAMES, KAOMOJI_TIERS, KAOMOJI_INTERVAL_MS, STATION_RING_CYCLE_MS,
  agentSelectionFlowBucket, agentSelectionFlowPhase, agentSelectionFlows, agentSelectionRainbowColor,
  kaomojiFrame, kaomojiStateFor, paintStationCell, paintTaskCell, stationCardHeight,
  stationRainbowStops, stationRingColor, stationSelectionBg, taskCardHeight,
} from '../src/graph-cells.mjs';

const palette = paletteFor('system');
const theme = createTheme({ palette: 'system', color: false });
const statuses = ['pending', 'blocked', 'scheduled', 'running', 'paused', 'completed', 'failed', 'cancelled', 'skipped', 'error', 'interrupted', 'lost', 'unknown'];

function rowText(canvas, row) {
  return canvas.cells[row].filter(cell => !cell.cont).map(cell => cell.ch).join('');
}

function assertFrame(canvas, box, selected = false) {
  for (let y = box.y; y < box.y + box.h; y += 1) assert.equal(width(rowText(canvas, y)), canvas.width);
  const family = selected ? { tl: '╔', tr: '╗', bl: '╚', br: '╝', h: '═', v: '║' } : { tl: '╭', tr: '╮', bl: '╰', br: '╯', h: '─', v: '│' };
  for (let y = box.y; y < box.y + box.h; y += 1) {
    assert.equal(canvas.cell(box.x, y).ch, y === box.y ? family.tl : y === box.y + box.h - 1 ? family.bl : family.v);
    assert.equal(canvas.cell(box.x + box.w - 1, y).ch, y === box.y ? family.tr : y === box.y + box.h - 1 ? family.br : family.v);
  }
  const titleRow = box.titleRow ?? -1;
  if (titleRow !== box.y) for (let x = box.x + 1; x < box.x + box.w - 1; x += 1) {
    assert.equal(canvas.cell(x, box.y).ch, family.h);
    assert.equal(canvas.cell(x, box.y + box.h - 1).ch, family.h);
  }
}

function paintTask(node, options = {}, w = 34, h = 7) {
  const canvas = new Canvas(w, h, { fg: palette.text, bg: palette.panel });
  paintTaskCell(canvas, { x: 0, y: 0, w, h }, node, { palette, language: 'en', ...options });
  return canvas;
}

function paintStation(station, node, options = {}, w = 34, h = 8) {
  const canvas = new Canvas(w, h, { fg: palette.text, bg: palette.panel });
  paintStationCell(canvas, { x: 0, y: 0, w, h }, station, node, { palette, language: 'en', ...options });
  return canvas;
}

test('card heights follow compact and folded contracts', () => {
  assert.deepEqual([taskCardHeight(22, false), taskCardHeight(21, false), taskCardHeight(22, true)], [7, 5, 3]);
  assert.deepEqual([stationCardHeight(18, false), stationCardHeight(17, false), stationCardHeight(18, true)], [8, 6, 3]);
});

test('kaomoji frames are padded to exact display-width slots and freeze', () => {
  for (const state of Object.keys(KAOMOJI_FRAMES)) for (const tier of ['compact', 'full']) {
    const frames = KAOMOJI_FRAMES[state][tier];
    for (let index = 0; index < frames.length; index += 1) {
      const frame = kaomojiFrame({ state, tier, time: index * KAOMOJI_INTERVAL_MS[state] });
      assert.equal(width(frame), KAOMOJI_TIERS[tier]);
      if (state === 'waiting' && tier === 'full') {
        assert.equal(width(frame.trimEnd()), 9, `waiting face stays compact at frame ${index}`);
      }
    }
    const interval = { running: 300, waiting: 600, blocked: 600, failed: 300, completed: 480 }[state];
    assert.equal(KAOMOJI_INTERVAL_MS[state], interval);
    assert.notEqual(kaomojiFrame({ state, tier, time: interval }), kaomojiFrame({ state, tier, time: 0 }));
    assert.equal(kaomojiFrame({ state, tier, time: interval * frames.length }), kaomojiFrame({ state, tier, time: 0 }));
    assert.equal(kaomojiFrame({ state, tier, time: 0, motion: false }), kaomojiFrame({ state, tier, time: interval, motion: false }));
    assert.equal(kaomojiFrame({ state, tier, time: 0, connected: false }), kaomojiFrame({ state, tier, time: interval, connected: false }));
  }
});

function kaomojiFace(frame) {
  const start = Math.max(frame.indexOf('('), frame.indexOf('（'));
  if (start < 0) return frame;
  const rest = frame.slice(start + 1);
  const ends = [rest.indexOf(')'), rest.indexOf('）')].filter(index => index >= 0);
  return ends.length ? rest.slice(0, Math.min(...ends)) : rest;
}

test('every kaomoji state cycles distinct faces inside the parentheses', () => {
  for (const state of Object.keys(KAOMOJI_FRAMES)) for (const tier of ['compact', 'full']) {
    const limit = KAOMOJI_TIERS[tier];
    const frames = KAOMOJI_FRAMES[state][tier];
    assert.equal(frames.length, 4, `${state} ${tier} has a four-frame cycle`);
    assert.equal(new Set(frames).size, frames.length, `${state} ${tier} frames are all distinct`);
    for (const frame of frames) assert.ok(width(frame) <= limit, `${state} ${tier} frame fits ${limit} columns: ${frame}`);
    const faces = frames.map(kaomojiFace);
    for (let index = 0; index < faces.length; index += 1) {
      const next = faces[(index + 1) % faces.length];
      assert.notEqual(faces[index], next, `${state} ${tier} face changes between frame ${index} and ${(index + 1) % faces.length}`);
    }
    if (state === 'running' || state === 'blocked') {
      const actions = frames.map(frame => frame.slice(Math.max(frame.indexOf(')'), frame.indexOf('）')) + 1));
      for (let index = 0; index < actions.length; index += 1) {
        const next = actions[(index + 1) % actions.length];
        assert.notEqual(actions[index], next, `${state} ${tier} action changes between frame ${index} and ${(index + 1) % actions.length}`);
      }
    }
  }
});

test('kaomoji state mappings and tier threshold cover every status', () => {
  const expected = {
    pending: 'waiting', blocked: 'blocked', scheduled: 'waiting', running: 'running', paused: 'blocked',
    completed: 'completed', failed: 'failed', cancelled: 'blocked', skipped: 'completed', error: 'failed',
    interrupted: 'blocked', lost: 'failed', unknown: 'waiting',
  };
  for (const [state, group] of Object.entries(expected)) assert.equal(kaomojiStateFor(state), group);
  assert.equal(width(kaomojiFrame({ state: 'running', tier: 'compact', time: 0 })), 9);
  assert.equal(width(kaomojiFrame({ state: 'running', tier: 'full', time: 0 })), 14);
  for (const state of ['cancelled', 'interrupted']) for (const tier of ['compact', 'full']) for (const time of [0, 600]) assert.equal(width(kaomojiFrame({ state, tier, time })), KAOMOJI_TIERS[tier]);
});

test('task cards cover all statuses, no-color markers, and honest unknown progress', () => {
  for (const state of statuses) {
    const canvas = new Canvas(24, 7, { fg: palette.text, bg: palette.panel });
    paintTaskCell(canvas, { x: 0, y: 0, w: 24, h: 7 }, { id: `n-${state}`, label: '任务', state }, { palette, language: 'zh', filtered: true, selected: true, motion: false });
    assertFrame(canvas, { x: 0, y: 0, w: 24, h: 7 }, true);
    const output = canvas.toString(theme);
    assert.match(output, /▶/);
    assert.match(output, /~/);
    if (state !== 'completed') assert.match(output, /—/);
    const localized = state === 'pending' || state === 'scheduled' ? '排队中'
      : state === 'blocked' || state === 'paused' ? '依赖'
        : state === 'completed' ? '证据'
          : state === 'cancelled' ? '已取消'
            : state === 'skipped' ? '已跳过'
              : state === 'interrupted' ? '已中断'
                : state === 'unknown' ? '未知' : state === 'running' ? '无实时活动' : '失败';
    assert.match(output, new RegExp(localized), `${state} fallback`);
  }
  const unselected = paintTask({ label: 'plain', state: 'pending' }, { selected: false, filtered: false, motion: false }, 24, 7);
  assert.doesNotMatch(rowText(unselected, 1), /▶/);
  assert.equal(unselected.cell(0, 0).ch, '╭');
  assert.equal(unselected.cell(1, 0).ch, '─');
  const unknown = paintTask({ label: 'unknown', state: 'unknown' }, { motion: false }, 24, 7);
  assert.equal(rowText(unknown, 2).slice(1, -1), '─'.repeat(22));
  for (const language of ['en', 'zh']) for (const state of statuses) {
    const card = paintTask({ label: '任务', state }, { language, motion: false }, 22, 7);
    assert.equal(width(rowText(card, 1)), 22);
  }
});

test('task telemetry and child evidence render only recorded values', () => {
  const canvas = new Canvas(34, 7, { fg: palette.text, bg: palette.panel });
  paintTaskCell(canvas, { x: 0, y: 0, w: 34, h: 7 }, { id: 'n', taskId: 't', label: 'build', state: 'running', percent: 40, tokenRateHistory: [{ at: '2026-01-01T00:00:00Z', rate: 1 }, { at: '2026-01-01T00:00:01Z', rate: 2 }], tokensIn: 4, tokensOut: 8, turns: 2, toolCalls: 1, children: [{ id: 'child' }] }, { palette, language: 'en', connected: true, motion: true, time: 0 });
  const output = canvas.toString(theme);
  assert.match(output, /build/);
  assert.match(output, /↳ 1/);
  assert.match(output, /4\/8 tok/);
  assert.match(output, /1⚙/);
  assert.doesNotMatch(output, /role|available|mood/);
});

test('task identity row records agent, model basename, and retries', () => {
  const task = paintTask({ label: 'build', state: 'running', agent: 'forge', model: 'acme/atlas-code', retries: 2 }, { motion: false }, 34, 7);
  assert.match(rowText(task, 4), /forge/);
  assert.match(rowText(task, 4), /atlas-code/);
  assert.match(rowText(task, 4), /↻2/);
});

test('stalled activity, absent metrics, and station markers remain honest', () => {
  const activity = { phase: 'text', since: 0, lastAt: 0, text: 'compile', tool: 'compile' };
  assert.equal(activitySummary(activity, { now: 120000, language: 'en' }).stalled, true);
  const stalled = paintTask({ label: 'stall', state: 'running', activity }, { now: 120000, motion: false }, 34, 7);
  assert.match(rowText(stalled, 3), /! .*✎ .*ago/);
  assert.equal(stalled.cell(2, 3).fg, palette.warn);
  const empty = paintTask({ label: 'plain', state: 'completed' }, { motion: false }, 34, 7);
  assert.doesNotMatch(rowText(empty, 5), /▁|▂|▃|▄|▅|▆|▇|█|tok|⚙| ·/);
  const station = { agent: 'worker', aggregateState: 'pending', members: [{ node: { label: 'plain', state: 'pending', percent: 100 } }] };
  const plain = paintStation(station, station.members[0].node, { motion: false, filtered: true }, 24, 8);
  const selected = paintStation(station, station.members[0].node, { motion: false, filtered: true, selected: true }, 24, 8);
  assert.doesNotMatch(rowText(plain, 1), /▶/);
  assert.match(rowText(selected, 1), /▶/);
  assert.match(rowText(plain, 1), /~/);
});

test('canonical DemoEngine normalization paints telemetry and tokenRate sparkline', () => {
  const snapshot = normalizeSnapshot(new DemoEngine({ seed: 7 }).snapshot());
  const run = snapshot.runs.find(item => item.nodes?.some(node => node.taskId === 'st_api'));
  assert.ok(run);
  const node = run.nodes.find(item => item.taskId === 'st_api');
  assert.ok(node);
  assert.equal(node.toolCalls, 6);
  assert.ok(Array.isArray(node.tokenRate));
  const task = paintTask(node, {}, 40, 7);
  assert.match(rowText(task, 5), /▁|▂|▃|▄|▅|▆|▇|█/);
  assert.match(rowText(task, 5), /▁|▂|▃|▄|▅|▆|▇|█/);
  assert.doesNotMatch(rowText(task, 2), /▁|▂|▃|▄|▅|▆|▇/);
  const scene = buildAgentScene(run);
  const station = scene.stations.find(item => item.agent === 'forge');
  assert.ok(station);
  const stationNode = station.primaryNode.node;
  const stationOutput = paintStation({ ...station, members: [{ node: stationNode }], outCount: 0, inCount: 0, internalEdgeCount: 0 }, stationNode, {}, 34, 8).toString(theme);
  assert.match(stationOutput, /6⚙/);
  assert.match(stationOutput, /st_api/);
  assert.match(rowText(paintStation({ ...station, members: [{ node: stationNode }], outCount: 0, inCount: 0, internalEdgeCount: 0 }, stationNode, {}, 34, 8), 6), /6⚙/);
});

test('recorded token rate sources render telemetry-row sparklines', () => {
  for (const node of [
    { taskId: 'array-only', label: 'array', state: 'completed', tokenRate: [1, 4, 2, 8] },
    { taskId: 'history-only', label: 'history', state: 'completed', tokenRateHistory: [{ at: 'a', rate: 1 }, { at: 'b', rate: 4 }, { at: 'c', rate: 2 }, { at: 'd', rate: 8 }] },
  ]) {
    const canvas = paintTask(node, {}, 40, 7);
    assert.match(rowText(canvas, 5), /▁|▂|▃|▄|▅|▆|▇|█/);
    assert.match(rowText(canvas, 5), /│[^│]*▁|│[^│]*▂|│[^│]*▃|│[^│]*▄|│[^│]*▅|│[^│]*▆|│[^│]*▇|│[^│]*█/);
  }
});

test('task compact cards retain activity and stations never overwrite borders', () => {
  const task = new Canvas(22, 5, { fg: palette.text, bg: palette.panel });
  paintTaskCell(task, { x: 0, y: 0, w: 22, h: 5 }, { label: 'compact', state: 'failed', error: 'boom' }, { palette, language: 'en' });
  assertFrame(task, { x: 0, y: 0, w: 22, h: 5 });
  assert.match(task.toString(theme), /boom/);
  assert.doesNotMatch(task.toString(theme), /failed/);
  for (const [w, h] of [[34, 8], [18, 6], [12, 6], [22, 3]]) {
    const canvas = new Canvas(w, h, { fg: palette.text, bg: palette.panel });
    paintStationCell(canvas, { x: 0, y: 0, w, h }, { key: JSON.stringify(['agent', 'worker']), agent: 'worker', aggregateState: 'running', members: [{ node: { label: 'work', state: 'running', percent: 10 } }] }, { label: 'work', state: 'running', percent: 10 }, { palette, language: 'en', selected: false, motion: false });
    assertFrame(canvas, { x: 0, y: 0, w, h, titleRow: 0 }, false);
  }
});

test('compact station h6 uses only four inner rows and preserves its bottom border', () => {
  const canvas = new Canvas(12, 6, { fg: palette.text, bg: palette.panel });
  paintStationCell(canvas, { x: 0, y: 0, w: 12, h: 6 }, { key: JSON.stringify(['agent', 'worker']), agent: 'worker', aggregateState: 'running', members: [{ node: { label: 'work', state: 'running', percent: 10 } }] }, { label: 'work', state: 'running', percent: 10 }, { palette, language: 'en', motion: false });
  assertFrame(canvas, { x: 0, y: 0, w: 12, h: 6, titleRow: 0 }, false);
  assert.equal(canvas.cell(0, 5).ch, '╰');
  assert.equal(canvas.cell(11, 5).ch, '╯');
  for (let x = 1; x < 11; x += 1) assert.equal(canvas.cell(x, 5).ch, '─');
  assert.match(rowText(canvas, 4), /no live a/);
});

test('non-running selected task keeps steady border while selected stations use a rainbow ring', () => {
  const task = new Canvas(24, 7, { fg: palette.text, bg: palette.panel });
  paintTaskCell(task, { x: 0, y: 0, w: 24, h: 7 }, { label: 'done', state: 'completed' }, { palette, selected: true, motion: true, connected: true, fresh: true, time: 180 });
  assert.equal(task.cell(0, 0).fg, palette.borderHot);
  const station = new Canvas(24, 6, { fg: palette.text, bg: palette.panel });
  paintStationCell(station, { x: 0, y: 0, w: 24, h: 6 }, { key: JSON.stringify(['agent', 'worker']), agent: 'worker', aggregateState: 'completed', members: [{ node: { label: 'done', state: 'completed' } }] }, { label: 'done', state: 'completed' }, { palette, selected: true, motion: true, connected: true, fresh: true, time: 180 });
  const perimeter = 2 * (24 + 6) - 4;
  assert.equal(station.cell(0, 0).ch, '┏');
  assert.equal(station.cell(0, 0).fg, stationRingColor(0, perimeter, palette, { phase: 180 / STATION_RING_CYCLE_MS }));
  assert.notEqual(station.cell(0, 0).fg, palette.borderHot);
  assert.ok((station.cell(0, 0).flags & BOLD) !== 0, 'selected station border is bold');
  assert.equal(station.cell(0, 0).flags & DIM, 0);
});

test('task-only station members drive the running pulse and displayed task label', () => {
  const task = { id: 't1', description: 'Alpha task', status: 'running', percent: 40 };
  const station = {
    key: JSON.stringify(['agent', 'worker']), agent: 'worker', aggregateState: 'pending',
    members: [{ node: undefined, nodeId: null, taskId: 't1', task }],
    primaryNode: { node: undefined, nodeId: null, taskId: 't1', task },
  };
  const first = paintStation(station, task, { selected: true, motion: true, connected: true, fresh: true, time: 0 }, 34, 8);
  const later = paintStation(station, task, { selected: true, motion: true, connected: true, fresh: true, time: 360 }, 34, 8);
  assert.notDeepEqual(first.cells, later.cells, 'selected station ring gradient animates around the border');
  assert.ok((first.cell(0, 0).flags & BOLD) !== 0);
  assert.ok((later.cell(0, 0).flags & BOLD) !== 0);
  assert.equal(first.cell(0, 0).flags & DIM, 0);
  assert.equal(later.cell(0, 0).flags & DIM, 0);
  assert.match(rowText(first, 3), /Alpha task/);
  assert.match(rowText(first, 3), /40%/);
});

test('running task and station pulse and spinner only under live motion gates', () => {
  const taskFrames = [
    paintTask({ label: 'run', state: 'running' }, { motion: true, connected: true, fresh: true, time: 0 }),
    paintTask({ label: 'run', state: 'running' }, { motion: true, connected: true, fresh: true, time: 180 }),
  ];
  assert.notEqual(taskFrames[0].cell(0, 0).fg, taskFrames[1].cell(0, 0).fg);
  assert.notEqual(rowText(taskFrames[0], 1), rowText(taskFrames[1], 1));
  for (const options of [{ motion: false, connected: true, fresh: true }, { motion: true, connected: false, fresh: true }]) {
    const first = paintTask({ label: 'run', state: 'running' }, { ...options, time: 0 });
    const later = paintTask({ label: 'run', state: 'running' }, { ...options, time: 100 });
    assert.equal(first.cell(0, 0).fg, later.cell(0, 0).fg);
    assert.equal(rowText(first, 1), rowText(later, 1));
  }
  const staleFirst = paintTask({ label: 'run', state: 'running', percent: 40 }, { motion: true, connected: true, fresh: false, time: 0 });
  const staleLater = paintTask({ label: 'run', state: 'running', percent: 40 }, { motion: true, connected: true, fresh: false, time: 360 });
  assert.equal(rowText(staleFirst, 1), rowText(staleLater, 1));
  assert.equal(rowText(staleFirst, 2), rowText(staleLater, 2));
  const station = { agent: 'worker', aggregateState: 'running', members: [{ node: { label: 'run', state: 'running' } }] };
  const live0 = paintStation(station, station.members[0].node, { motion: true, connected: true, fresh: true, time: 0 }, 34, 8);
  const live1 = paintStation(station, station.members[0].node, { motion: true, connected: true, fresh: true, time: 360 }, 34, 8);
  assert.notEqual(live0.cell(0, 0).fg, live1.cell(0, 0).fg);
  assert.notEqual(rowText(live0, 0), rowText(live1, 0));
  for (const options of [{ motion: false, connected: true, fresh: true }, { motion: true, connected: false, fresh: true }, { motion: true, connected: true, fresh: false }]) {
    const first = paintStation(station, station.members[0].node, { ...options, time: 0 }, 34, 8);
    const later = paintStation(station, station.members[0].node, { ...options, time: 360 }, 34, 8);
    assert.equal(first.cell(0, 0).fg, later.cell(0, 0).fg);
    assert.equal(rowText(first, 0), rowText(later, 0));
  }
});

test('system palette preserves transparent page backgrounds and selected surfaces', () => {
  for (const selected of [false, true]) {
    const task = paintTask({ label: 'bg', state: 'pending' }, { selected, motion: false });
    const station = paintStation({ agent: 'worker', aggregateState: 'pending', members: [{ node: { label: 'bg', state: 'pending' } }] }, { label: 'bg', state: 'pending' }, { selected, motion: false });
    const cells = [...task.cells.flat(), ...station.cells.flat()];
    for (const cell of cells) {
      if (selected) assert.ok(cell.bg === '' || cell.bg === palette.selection || cell.bg === stationSelectionBg(palette));
      else assert.equal(cell.bg, '');
      assert.notEqual(cell.bg, '#000000');
    }
  }
});

test('station aggregate glyph animates only for fresh connected motion', () => {
  const station = { agent: 'worker', aggregateState: 'running', members: [{ node: { label: 'run', state: 'running' } }] };
  const live0 = paintStation(station, station.members[0].node, { motion: true, connected: true, fresh: true, time: 0 }, 34, 8);
  const live1 = paintStation(station, station.members[0].node, { motion: true, connected: true, fresh: true, time: 360 }, 34, 8);
  assert.notEqual(rowText(live0, 1), rowText(live1, 1));
  for (const options of [{ motion: false }, { motion: true, connected: false }, { motion: true, fresh: false }]) {
    const first = paintStation(station, station.members[0].node, { ...options, time: 0 }, 34, 8);
    const later = paintStation(station, station.members[0].node, { ...options, time: 360 }, 34, 8);
    assert.equal(rowText(first, 1), rowText(later, 1));
  }
});

test('width degradation keeps percent and face intact across folded and expanded cards', () => {
  for (const w of [10, 12, 22, 24, 28, 34]) {
    const task = paintTask({ label: 'build-api', state: 'completed', percent: 100 }, { motion: false }, w, taskCardHeight(w, false));
    assert.match(rowText(task, 1), /100%/);
    assert.doesNotMatch(rowText(task, 1), /…100%|…0%/);
    const foldedTask = paintTask({ label: 'build-api', state: 'pending', percent: undefined }, { folded: true, motion: false }, w, 3);
    assert.match(rowText(foldedTask, 1), /—/);
    const station = paintStation({ agent: 'forge', aggregateState: 'running', members: [{ node: { label: 'build-api', state: 'running', percent: 27 } }] }, { label: 'build-api', state: 'running', percent: 27 }, { motion: false }, w, stationCardHeight(w, false));
    assert.equal(width(rowText(station, 0)), w);
    if (w >= 10 && w < 22) assert.equal(width(rowText(station, 0)), w);
  }
  const foldedStation = paintStation({ agent: 'forge', aggregateState: 'running', members: [{ node: { label: 'build-api', state: 'running', percent: 27 } }] }, { label: 'build-api', state: 'running', percent: 27 }, { motion: false }, 22, 3);
  assert.match(rowText(foldedStation, 0), /\(๑•̀ω•́๑\)✎_ @/);
});

test('station monitor and folded rows preserve full percent at compact widths', () => {
  for (const w of [10, 12, 22, 24, 34]) {
    const station = { agent: 'forge', aggregateState: 'completed', members: [{ node: { label: 'very-long-task-label', state: 'completed', percent: 100 } }] };
    const expanded = paintStation(station, station.members[0].node, { motion: false }, w, stationCardHeight(w, false));
    assert.match(rowText(expanded, 3), /100%/);
    const folded = paintStation(station, station.members[0].node, { motion: false }, w, 3);
    assert.match(rowText(folded, 1), /100%/);
  }
});

test('station nameplates stay inside the box.w - 6 budget and preserve faces', () => {
  for (const [w, expectedFace] of [[10, false], [12, false], [22, true], [34, true]]) {
    const canvas = paintStation({ agent: 'worker', aggregateState: 'running', members: [{ node: { label: 'build', state: 'running' } }] }, { label: 'build', state: 'running' }, { motion: false }, w, 8);
    const title = rowText(canvas, 0).slice(2, -2);
    assert.ok(width(title.replace(/─+$/, '')) <= Math.max(1, w - 6));
    if (expectedFace) assert.match(title, /\(/);
    assert.equal(canvas.cell(0, 0).ch, '╭'); assert.equal(canvas.cell(w - 1, 0).ch, '╮');
  }
  const long = paintStation({ agent: 'worker-with-a-very-long-name', aggregateState: 'running', members: [{ node: { label: 'build', state: 'running' } }] }, { label: 'build', state: 'running' }, { motion: false }, 34, 8);
  assert.ok(width(rowText(long, 0).slice(2, -3)) <= 32);
});

test('folded worker nameplate keeps compact face inside its budget', () => {
  const canvas = paintStation({ agent: 'worker', aggregateState: 'running', members: [{ node: { label: 'build', state: 'running', percent: 27 } }] }, { label: 'build', state: 'running', percent: 27 }, { motion: false }, 22, 3);
  const title = rowText(canvas, 0).slice(2, 18);
  assert.match(title, /\(/);
  assert.ok(width(title) <= 16);
});

test('station h6 monitor keeps percent right-aligned at compact widths', () => {
  for (const w of [10, 12, 22, 34]) {
    const canvas = paintStation({ agent: 'forge', aggregateState: 'completed', members: [{ node: { label: 'build-api', state: 'completed', percent: 27 } }] }, { label: 'build-api', state: 'completed', percent: 27 }, { motion: false }, w, 6);
    const row = rowText(canvas, 3);
    assert.match(row, /27%/);
    assert.equal(row.at(-4), '2');
    if (w >= 22) assert.match(row, / +27%│$/);
  }
});

test('folded station uses aggregate glyph when displayed node differs', () => {
  const station = { agent: 'worker', aggregateState: 'failed', members: [{ node: { label: 'run', state: 'running' } }] };
  const folded = paintStation(station, station.members[0].node, { motion: false }, 22, 3);
  const expanded = paintStation(station, station.members[0].node, { motion: false }, 22, 8);
  assert.match(rowText(folded, 1), /×/);
  assert.match(rowText(expanded, 1), /×.*Failed/);
});

test('station rows include recorded evidence, handoffs, telemetry, and selected borders', () => {
  const station = { agent: 'worker', aggregateState: 'running', outCount: 2, inCount: 3, internalEdgeCount: 1, members: [{ node: { label: 'run', state: 'running', category: 'architect', model: 'acme/model-x', taskId: 't', tokenRate: 4, tokensIn: 1, tokensOut: 2, turns: 3, toolCalls: 4 } }] };
  const canvas = paintStation(station, station.members[0].node, { selected: true, motion: false }, 34, 8);
  assert.match(rowText(canvas, 2), /architect.*model-x/);
  assert.match(rowText(canvas, 6), /2.*3/);
  assert.equal(canvas.cell(0, 0).ch, '┏'); assert.match(rowText(canvas, 1), /▶/);
  const fallback = paintStation({ agent: 'worker', aggregateState: 'pending', members: [{ node: { label: 'wait', state: 'pending' } }] }, { label: 'wait', state: 'pending' }, { motion: false }, 34, 8);
  assert.match(rowText(fallback, 2), /agent not recorded/);
});

test('folded multi-member stations retain suffix, percent, and borders at narrow widths', () => {
  for (const w of [10, 12, 22, 34]) for (const percent of [100, 27, undefined]) {
    const station = { agent: 'forge', aggregateState: 'running', members: [
      { node: { label: 'build-api', state: 'running', percent } },
      { node: { label: 'lint', state: 'completed', percent: 100 } },
      { node: { label: 'test', state: 'pending' } },
    ] };
    const canvas = paintStation(station, station.members[0].node, { motion: false }, w, 3);
    assertFrame(canvas, { x: 0, y: 0, w, h: 3, titleRow: 0 });
    assert.match(rowText(canvas, 1), /\+2/);
    assert.equal(rowText(canvas, 1).slice(-4, -1).trim(), '+2');
    assert.match(rowText(canvas, 1), percent === undefined ? /—/ : new RegExp(`${percent}%`));
    assert.equal(canvas.cell(0, 1).ch, '│');
    assert.equal(canvas.cell(w - 1, 1).ch, '│');
  }
});

test('literal and missing Unassigned stations remain distinct', () => {
  const literal = new Canvas(22, 3, { fg: palette.text, bg: palette.panel });
  paintStationCell(literal, { x: 0, y: 0, w: 22, h: 3 }, { key: JSON.stringify(['agent', 'Unassigned']), agent: 'Unassigned', aggregateState: 'pending', members: [{ node: { label: 'literal', state: 'pending' } }] }, { label: 'literal', state: 'pending' }, { palette, language: 'en', motion: false });
  const missing = new Canvas(22, 3, { fg: palette.text, bg: palette.panel });
  paintStationCell(missing, { x: 0, y: 0, w: 22, h: 3 }, { key: JSON.stringify(['unassigned']), agent: 'Unassigned', aggregateState: 'pending', members: [{ node: { label: 'missing', state: 'pending' } }] }, { label: 'missing', state: 'pending' }, { palette, language: 'en', motion: false });
  assert.match(literal.toString(theme), /@Unas/);
  assert.match(missing.toString(theme), /\? Una/);
});

test('station folded cards retain concrete task and kaomoji nameplate', () => {
  const canvas = new Canvas(22, 3, { fg: palette.text, bg: palette.panel });
  const station = { agent: 'worker', aggregateState: 'running', members: [{ node: { label: 'compile', state: 'running', percent: 55 } }] };
  paintStationCell(canvas, { x: 0, y: 0, w: 22, h: 3 }, station, station.members[0].node, { palette, language: 'en', motion: false, connected: true });
  assertFrame(canvas, { x: 0, y: 0, w: 22, h: 3, titleRow: 0 }, false);
  assert.match(canvas.toString(theme), /compile/);
  assert.equal(width(kaomojiFrame({ state: 'running', tier: 'compact' })), 9);
});

test('station monitor tag follows displayed task state while aggregate stays on nameplate and row1', () => {
  const live = { id: 'live-job', label: 'live-job', state: 'running', percent: 50 };
  const failedStation = { agent: 'worker', aggregateState: 'failed', members: [
    { node: live },
    { node: { id: 'bad', label: 'bad', state: 'failed', percent: 100 } },
  ] };
  const running = paintStation(failedStation, live, { motion: false, connected: true, fresh: true }, 34, 8);
  assert.match(rowText(running, 3), /│now /);
  assert.match(rowText(running, 3), /live-job/);
  assert.match(rowText(running, 1), /Failed/);
  assert.match(rowText(running, 1), /×/);
  const seen = paintStation(failedStation, live, { motion: false, connected: true, fresh: false }, 34, 8);
  assert.match(rowText(seen, 3), /│seen /);
  assert.match(rowText(seen, 1), /Failed/);
  const disconnected = paintStation(failedStation, live, { motion: false, connected: false, fresh: true }, 34, 8);
  assert.match(rowText(disconnected, 3), /│seen /);
  const done = { id: 'done-job', label: 'done-job', state: 'completed', percent: 100 };
  const runningStation = { agent: 'worker', aggregateState: 'running', members: [
    { node: { id: 'busy', label: 'busy', state: 'running', percent: 10 } },
    { node: done },
  ] };
  const completed = paintStation(runningStation, done, { motion: false, connected: true, fresh: true }, 34, 8);
  assert.match(rowText(completed, 3), /│last /);
  assert.match(rowText(completed, 1), /Running/);
  const waitingStation = { agent: 'worker', aggregateState: 'failed', members: [{ node: { id: 'wait-job', label: 'wait-job', state: 'pending' } }] };
  const waiting = paintStation(waitingStation, waitingStation.members[0].node, { motion: false, connected: true, fresh: true }, 34, 8);
  assert.match(rowText(waiting, 3), /│wait /);
});

test('live freshness stays independent of the motion gate for station monitors and activity', () => {
  const activity = { phase: 'tool', tool: 'bash', since: 1_000, lastAt: 2_000 };
  const node = { id: 'live', label: 'live-job', state: 'running', percent: 50, activity };
  const station = { agent: 'worker', aggregateState: 'running', members: [{ node }] };
  const options = { connected: true, fresh: true, now: 6000, time: 0 };
  const first = paintStation(station, node, { ...options, motion: false }, 34, 8);
  const later = paintStation(station, node, { ...options, motion: false, time: 360 }, 34, 8);
  assert.match(rowText(first, 3), /│now /);
  assert.match(rowText(first, 5), /bash running 5s/);
  assert.equal(rowText(first, 0), rowText(later, 0), 'no-motion freezes the kaomoji');
  assert.equal(rowText(first, 1), rowText(later, 1), 'no-motion freezes the spinner and aggregate glyph');
  assert.equal(first.cell(0, 0).fg, later.cell(0, 0).fg, 'no-motion freezes the border pulse');
  for (const [label, overrides] of [['stale', { fresh: false }], ['disconnected', { connected: false }]]) {
    const frame = paintStation(station, node, { ...options, motion: false, ...overrides }, 34, 8);
    assert.match(rowText(frame, 3), /│seen /, label);
    assert.match(rowText(frame, 5), /no live activity/, label);
    assert.doesNotMatch(rowText(frame, 5), /bash running/, label);
  }
});

test('failed activity renders recorded error and completed activity renders recorded age and evidence', () => {
  const recordedNow = Date.parse('2026-01-01T00:02:05Z');
  for (const state of ['failed', 'error', 'lost']) {
    const task = paintTask({ label: 'build', state, error: `boom: ${state} crashed` }, { motion: false, now: recordedNow }, 34, 7);
    assert.match(rowText(task, 3), new RegExp(`boom: ${state} cra`));
    const fallback = paintTask({ label: 'build', state }, { motion: false, now: recordedNow }, 34, 7);
    assert.match(rowText(fallback, 3), /failed/);
    const station = { agent: 'worker', aggregateState: state, members: [{ node: { label: 'build', state, error: `boom: ${state} crashed` } }] };
    const stationCanvas = paintStation(station, station.members[0].node, { motion: false, now: recordedNow }, 34, 8);
    assert.match(rowText(stationCanvas, 5), new RegExp(`boom: ${state} cra`));
    const stationFallback = paintStation(station, { label: 'build', state }, { motion: false, now: recordedNow }, 34, 8);
    assert.match(rowText(stationFallback, 5), /failed/);
  }
  const completedNode = { label: 'done', state: 'completed', completedAt: '2026-01-01T00:00:00Z' };
  const completedTask = paintTask(completedNode, { motion: false, now: recordedNow }, 34, 7);
  assert.match(rowText(completedTask, 3), /evidence captured/);
  assert.match(rowText(completedTask, 3), /2m ago/);
  const completedStation = paintStation({ agent: 'worker', aggregateState: 'completed', members: [{ node: completedNode }] }, completedNode, { motion: false, now: recordedNow }, 34, 8);
  assert.match(rowText(completedStation, 5), /evidence captured/);
  assert.match(rowText(completedStation, 5), /2m ago/);
  const bareTask = paintTask({ label: 'done', state: 'completed' }, { motion: false, now: recordedNow }, 34, 7);
  assert.match(rowText(bareTask, 3), /evidence captured/);
  assert.doesNotMatch(rowText(bareTask, 3), /ago/);
  const bareStation = paintStation({ agent: 'worker', aggregateState: 'completed', members: [{ node: { label: 'done', state: 'completed' } }] }, { label: 'done', state: 'completed' }, { motion: false, now: recordedNow }, 34, 8);
  assert.match(rowText(bareStation, 5), /evidence captured/);
  assert.doesNotMatch(rowText(bareStation, 5), /ago/);
});

test('folded filtered station keeps ~ and matched/total under NO_COLOR at 22 columns', () => {
  const station = { agent: 'worker', aggregateState: 'running', members: [
    { node: { label: 'api', state: 'running', percent: 50 } },
    { node: { label: 'lint', state: 'completed', percent: 100 } },
  ] };
  const canvas = new Canvas(22, 3, { fg: palette.text, bg: palette.panel });
  paintStationCell(canvas, { x: 0, y: 0, w: 22, h: 3 }, station, station.members[0].node, {
    palette, language: 'en', motion: false, filtered: true, matchCount: { matched: 0, total: 2 },
  });
  assertFrame(canvas, { x: 0, y: 0, w: 22, h: 3, titleRow: 0 });
  const output = canvas.toString(theme);
  assert.doesNotMatch(output, /\x1b\[/);
  assert.match(output, /~/);
  assert.match(rowText(canvas, 1), /0\/2/);
  assert.match(rowText(canvas, 1), /api/);
  const unfiltered = paintStation(station, station.members[0].node, {
    motion: false, filtered: false, matchCount: { matched: 2, total: 2 },
  }, 22, 3);
  assert.doesNotMatch(rowText(unfiltered, 1), /~|2\/2/);
  assert.match(rowText(unfiltered, 1), /\+1/);
});

test('station missing evidence and selected nameplate preserve honest state', () => {
  const canvas = new Canvas(34, 8, { fg: palette.text, bg: palette.panel });
  paintStationCell(canvas, { x: 0, y: 0, w: 34, h: 8 }, { agent: 'Unassigned', aggregateState: 'pending', members: [{ node: { label: 'wait', state: 'pending' } }] }, { label: 'wait', state: 'pending' }, { palette, language: 'en', motion: false });
  const output = canvas.toString(theme);
  assert.match(output, /Unassigned/);
  assert.match(output, /agent not recorded/);
  assert.doesNotMatch(output, /developer|available|happy/);
  const selected = paintStation({ agent: 'worker', aggregateState: 'pending', members: [{ node: { label: 'wait', state: 'pending' } }] }, { label: 'wait', state: 'pending' }, { selected: true, motion: false });
  assert.equal(selected.cell(3, 0).bg, palette.panel, 'selected station uses the normal panel background');
  assert.equal(selected.cell(3, 0).bg, '');
});

test('failed station row shows failed ratio and member, and internal failures on the bottom row', () => {
  const run = { id: 'failed-card', nodes: [
    { id: 'a', label: 'alpha', state: 'completed', agent: 'worker' },
    { id: 'bad', label: 'herdr', state: 'failed', agent: 'worker', error: 'task was cancelled' },
    { id: 'skip', label: 'test-contract', state: 'skipped', agent: 'worker' },
  ], edges: [{ from: 'bad', to: 'skip' }] };
  const scene = buildAgentScene(run);
  const station = scene.stations[0];
  const node = station.primaryNode.node;
  assert.equal(node.id, 'bad', 'failed member is the primary display');
  const en = paintStation(station, node, { motion: false }, 34, 8);
  assert.match(rowText(en, 1), /Failed 1\/3 · herdr/);
  assert.match(rowText(en, 6), /\+2 · ↔1\(×1\)/);
  const zh = new Canvas(34, 8, { fg: palette.text, bg: palette.panel });
  paintStationCell(zh, { x: 0, y: 0, w: 34, h: 8 }, station, node, { palette, language: 'zh', motion: false });
  assert.match(rowText(zh, 1), /失败 1\/3 · herdr/);
  const compact = paintStation(station, node, { motion: false }, 22, 6);
  assert.match(rowText(compact, 1), /Failed 1\/3/);
});

test('selected station bottom row shows mixed handoff status counts when width permits', () => {
  const run = { id: 'mixed-station', nodes: [
    { id: 'a1', state: 'failed', agent: 'alice' },
    { id: 'a2', state: 'completed', agent: 'alice' },
    { id: 'b1', state: 'blocked', agent: 'bob' },
    { id: 'b2', state: 'completed', agent: 'bob' },
  ], edges: [{ from: 'a1', to: 'b1' }, { from: 'a2', to: 'b2' }] };
  const scene = buildAgentScene(run);
  assert.equal(scene.handoffs[0].status, 'failed', 'failed station overrides the mixed handoff status');
  const alice = scene.stations.find(station => station.agent === 'alice');
  assert.equal(alice.mixedHandoff, true);
  assert.deepEqual(alice.handoffStatusCounts, { failed: 1, passed: 1 });
  const canvas = paintStation(alice, alice.primaryNode.node, { selected: true, motion: false }, 34, 8);
  const bottom = rowText(canvas, 6);
  assert.match(bottom, /\+1 · ×1 ✓1/);
});

function stationRing(box) {
  const cells = [];
  for (let dx = 0; dx < box.w; dx += 1) {
    cells.push({ x: box.x + dx, y: box.y, ch: dx === 0 ? '┏' : dx === box.w - 1 ? '┓' : '━' });
  }
  for (let dy = 1; dy < box.h; dy += 1) {
    cells.push({ x: box.x + box.w - 1, y: box.y + dy, ch: dy === box.h - 1 ? '┛' : '┃' });
  }
  for (let dx = box.w - 2; dx >= 0; dx -= 1) {
    cells.push({ x: box.x + dx, y: box.y + box.h - 1, ch: dx === 0 ? '┗' : '━' });
  }
  for (let dy = box.h - 2; dy >= 1; dy -= 1) {
    cells.push({ x: box.x, y: box.y + dy, ch: '┃' });
  }
  return cells;
}

test('narrow selected-agent rainbow flow only runs for working or waiting stations', () => {
  assert.ok(AGENT_SELECTION_FLOW_PERIOD_MS.running < AGENT_SELECTION_FLOW_PERIOD_MS.waiting);
  assert.equal(Object.hasOwn(AGENT_SELECTION_FLOW_PERIOD_MS, 'stopped'), false);
  assert.equal(agentSelectionFlowBucket('running'), 'running');
  assert.equal(agentSelectionFlows('running'), true);
  for (const state of ['pending', 'blocked', 'paused', 'scheduled']) {
    assert.equal(agentSelectionFlowBucket(state), 'waiting', `${state} uses the waiting flow speed`);
    assert.equal(agentSelectionFlows(state), true, `${state} shows the rainbow flow`);
  }
  for (const state of ['completed', 'failed', 'cancelled', 'skipped', 'interrupted', 'lost', 'unknown']) {
    assert.equal(agentSelectionFlowBucket(state), 'stopped', `${state} keeps the flat selection row`);
    assert.equal(agentSelectionFlows(state), false, `${state} does not flow`);
  }
  const runningPhase = agentSelectionFlowPhase('running', 200);
  const waitingPhase = agentSelectionFlowPhase('pending', 200);
  assert.ok(runningPhase > waitingPhase && waitingPhase > 0,
    'same elapsed time advances running faster than waiting while both keep flowing');
  assert.equal(agentSelectionFlowPhase('completed', 200), 0, 'stopped agents have no flow phase');
  assert.equal(agentSelectionFlowPhase('running', 200, { motion: false }), 0, 'no-motion freezes the phase');
  for (const name of ['dark', 'grok-day', 'grok-night', 'light', 'system']) {
    const colors = Array.from({ length: 48 }, (_, index) =>
      agentSelectionRainbowColor(index, 48, paletteFor(name), { phase: 0 }));
    assert.equal(new Set(colors).size >= 7, true, `${name} selected row spans the 7-color rainbow`);
    assert.notDeepEqual(
      colors,
      Array.from({ length: 48 }, (_, index) => agentSelectionRainbowColor(index, 48, paletteFor(name), { phase: 0.25 })),
      `${name} selected row gradient moves with the phase`,
    );
  }
});

test('selected station draws a single-line rainbow ring with distinct wire colors', () => {
  const station = { agent: 'worker', aggregateState: 'running', members: [{ node: { label: 'run', state: 'running', percent: 50 } }] };
  const box = { x: 0, y: 0, w: 24, h: 8 };
  const ring = stationRing(box);
  const borderPalette = ring.map((_, index) => stationRingColor(index, ring.length, palette, { phase: 0 }));
  const wirePalette = ring.map((_, index) => rainbowColor(index, ring.length, palette.accent, palette.accent2, { shift: 0 }));
  assert.notDeepEqual(borderPalette, wirePalette, 'station ring stops differ from wire highlight stops');
  assert.equal(stationRainbowStops(palette).length, 7, 'selected ring uses a true 7-color rainbow');
  assert.equal(new Set(stationRainbowStops(palette)).size, 7);
  const frozen = paintStation(station, station.members[0].node, { selected: true, motion: false }, box.w, box.h);
  let borderCells = 0;
  for (const [index, cell] of ring.entries()) {
    const actual = frozen.cell(cell.x, cell.y);
    if (['━', '┃', '┏', '┓', '┗', '┛'].includes(actual.ch)) {
      borderCells += 1;
      assert.equal(actual.ch, cell.ch, `selected station glyph at perimeter ${index}`);
      assert.equal(actual.fg, borderPalette[index], `selected station ring color at perimeter ${index}`);
      assert.equal(actual.bg, stationSelectionBg(palette));
      assert.ok((actual.flags & BOLD) !== 0, 'selected station ring is bold');
      assert.equal(actual.flags & DIM, 0);
    }
  }
  assert.ok(borderCells > ring.length / 2, 'rainbow ring paints all four sides around content');
  assert.equal(frozen.cell(0, 0).ch, '┏');
  assert.equal(frozen.cell(23, 0).ch, '┓');
  assert.equal(frozen.cell(0, 7).ch, '┗');
  assert.equal(frozen.cell(23, 7).ch, '┛');
  assert.doesNotMatch(frozen.toString(theme), /╔|╗|╚|╝|═|║/);
  assert.ok(new Set(borderPalette).size >= 7, 'ring shows the full 7-color rainbow around its perimeter');

  const live0 = paintStation(station, station.members[0].node, { selected: true, motion: true, connected: true, fresh: true, time: 0 }, box.w, box.h);
  const live1000 = paintStation(station, station.members[0].node, { selected: true, motion: true, connected: true, fresh: true, time: 1000 }, box.w, box.h);
  const phaseAt = time => time / STATION_RING_CYCLE_MS;
  let changed = 0;
  for (const [index, cell] of ring.entries()) {
    const before = live0.cell(cell.x, cell.y);
    const after = live1000.cell(cell.x, cell.y);
    if (['━', '┃', '┏', '┓', '┗', '┛'].includes(before.ch)) {
      assert.equal(before.fg, stationRingColor(index, ring.length, palette, { phase: 0 }));
      assert.equal(after.fg, stationRingColor(index, ring.length, palette, { phase: phaseAt(1000) }));
      assert.ok((after.flags & BOLD) !== 0, 'whole bold border cycles its gradient');
      assert.equal(after.flags & DIM, 0);
      if (before.fg !== after.fg) changed += 1;
    }
  }
  assert.ok(changed > ring.length / 2, 'the whole perimeter gradient shifts over time, not a single moving band');
  assert.notDeepEqual(live0.cells, live1000.cells, 'selection ring visibly animates around the perimeter');
  const frozenLater = paintStation(station, station.members[0].node, { selected: true, motion: false, time: 450 }, box.w, box.h);
  assert.deepEqual(frozenLater.cells, frozen.cells, 'motion-off ring freezes at fixed phase');
  for (const gates of [
    { motion: true, connected: false, fresh: true },
    { motion: true, connected: true, fresh: false },
    { motion: false, connected: true, fresh: true },
  ]) {
    const first = paintStation(station, station.members[0].node, { selected: true, ...gates, time: 0 }, box.w, box.h);
    const later = paintStation(station, station.members[0].node, { selected: true, ...gates, time: 450 }, box.w, box.h);
    assert.deepEqual(first.cells, later.cells, 'closed motion gates freeze the ring and content');
  }

  const unselected = paintStation(station, station.members[0].node, { selected: false, motion: false }, box.w, box.h);
  assert.equal(unselected.cell(0, 0).ch, '╭');
  assert.equal(unselected.cell(0, 0).fg, palette.running);
  const taskCanvas = new Canvas(24, 7, { fg: palette.text, bg: palette.panel });
  paintTaskCell(taskCanvas, { x: 0, y: 0, w: 24, h: 7 }, { label: 'done', state: 'completed' }, { palette, selected: true, motion: false });
  assert.equal(taskCanvas.cell(0, 0).ch, '╔');
  assert.equal(taskCanvas.cell(23, 0).ch, '╗');
  assert.equal(taskCanvas.cell(0, 6).ch, '╚');
  assert.equal(taskCanvas.cell(23, 6).ch, '╝');
  assert.doesNotThrow(() => paintStation(station, station.members[0].node, { selected: true, motion: false }, 1, 1));
  for (const name of ['dark', 'grok-day', 'grok-night', 'light', 'system']) {
    const named = paletteFor(name);
    const canvas = new Canvas(24, 8, { fg: named.text, bg: named.panel });
    paintStationCell(canvas, { x: 0, y: 0, w: 24, h: 8 }, station, station.members[0].node, {
      palette: named, language: 'en', selected: true, motion: false,
    });
    assert.equal(canvas.cell(0, 0).ch, '┏', `${name} selected station heavy border ring corner`);
    assert.equal(canvas.cell(0, 0).fg, stationRingColor(0, ring.length, named, { phase: 0 }), `${name} ring color`);
    const expectedBg = stationSelectionBg(named);
    assert.equal(canvas.cell(0, 0).bg, expectedBg, `${name} selected station background`);
    assert.equal(expectedBg, named.panel, `${name} selected station keeps its normal panel surface`);
    assert.notEqual(canvas.cell(0, 0).bg, named.selection, `${name} draws no selected background block`);
    assert.ok((canvas.cell(0, 0).flags & BOLD) !== 0, `${name} selected station border is bold`);
  }
});
