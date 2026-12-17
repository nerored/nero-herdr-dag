import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runSummary } from '../src/run-summary.mjs';
import { summaryRows } from '../src/render-summary.mjs';
import { paletteAt } from '../src/theme.mjs';
import { buildOrphanRun } from '../src/orphan-run.mjs';
import { derivedCacheCounts, resetDerivedCacheCounts } from '../src/derived-cache.mjs';
import { normalizeSnapshot, runStats } from '../src/model.mjs';

const T0 = Date.parse('2026-11-11T12:00:00.000Z');
const at = ms => new Date(ms).toISOString();
const node = (id, overrides = {}) => ({
  id,
  label: overrides.label ?? id,
  state: 'completed',
  ...overrides,
});
const run = (nodes, overrides = {}) => ({
  id: 'run',
  createdAt: at(T0),
  updatedAt: at(T0 + 10_000),
  status: 'running',
  nodes,
  edges: [],
  ...overrides,
});

test('virtual stats use all members and edge-free summaries omit graph metrics', () => {
  const tasks = Array.from({ length: 5000 }, (_, index) => ({
    id: `task-${index}`,
    description: `task-${index}`,
    status: index < 1200 ? 'completed' : 'pending',
    percent: index < 1200 ? 100 : undefined,
  }));
  const virtual = buildOrphanRun({ runs: [], tasks });
  assert.equal(virtual.nodes.length, 4096);
  assert.equal(runStats(virtual).total, 5000);
  assert.equal(virtual.virtual.stats.total, 5000);
  assert.equal(runSummary(virtual).nodes, 5000);
  assert.equal(runSummary(virtual).critical, undefined);
  assert.equal(runSummary(virtual).parallel, undefined);
});

test('virtual edge-free summaries retain efficiency and live time metrics', () => {
  const virtual = buildOrphanRun({ runs: [], tasks: [
    {
      id: 'metric-task', description: 'metric-task', status: 'running', percent: 50,
      tokensIn: 10, tokensOut: 5, turns: 2, toolCalls: 3, costUsd: 0.02,
      costStatus: 'reported', startedAt: at(T0),
    },
    {
      id: 'second-task', description: 'second-task', status: 'running', percent: 25,
      startedAt: at(T0),
    },
  ] });
  const summary = runSummary(virtual, { now: T0 + 2_000 });
  assert.deepEqual(summary.tokens, { in: 10, out: 5, seen: 1, total: 2 });
  assert.deepEqual(summary.turns, { value: 2, seen: 1, total: 2 });
  assert.deepEqual(summary.tools, { value: 3, seen: 1, total: 2 });
  assert.deepEqual(summary.cost, { usd: 0.02, seen: 1, total: 2, lowerBound: true });
  assert.equal(summary.wallMs, 2_000);
  assert.equal(summary.busyMs, 2_000);
  assert.deepEqual(summary.timed, { seen: 2, total: 2 });
  assert.equal(summary.critical, undefined);
  assert.equal(summary.parallel, undefined);
});

test('an empty run has no fabricated metrics', () => {
  assert.deepEqual(runSummary({ nodes: [] }), { nodes: 0 });
  assert.deepEqual(runSummary({}), { nodes: 0 });
});

test('cached run summaries are deeply frozen and preserve identity', () => {
  const source = run([
    node('a', {
      startedAt: at(T0),
      completedAt: at(T0 + 1_000),
      tokensIn: 10,
      tokensOut: 5,
    }),
  ]);
  const summary = runSummary(source, { now: T0 + 2_000 });
  assert.ok(Object.isFrozen(summary));
  assert.ok(Object.isFrozen(summary.tokens));
  assert.ok(Object.isFrozen(summary.critical));
  assert.ok(Object.isFrozen(summary.critical.nodeIds));
  assert.throws(() => { summary.critical.nodeIds.push('mutated'); }, TypeError);
  assert.throws(() => { summary.tokens.in = 99; }, TypeError);

  const first = runSummary(source, { now: T0 + 2_000 });
  const second = runSummary(source, { now: T0 + 2_000 });
  assert.equal(first, second);
});

test('node evidence sums into run totals', () => {
  const summary = runSummary(run([
    node('a', {
      label: 'build-api',
      startedAt: at(T0 + 1_000),
      completedAt: at(T0 + 3_000),
      tokensIn: 100,
      tokensOut: 50,
      costUsd: 0.01,
      costStatus: 'reported',
      cacheReadTokens: 100,
      totalTokens: 200,
      retries: 1,
      retriesKind: 'recorded',
      turns: 2,
      toolCalls: 3,
    }),
    node('b', {
      label: 'build-ui',
      startedAt: at(T0 + 2_000),
      completedAt: at(T0 + 5_000),
      tokensIn: 200,
      tokensOut: 100,
      costUsd: 0.02,
      costStatus: 'reported',
      cacheReadTokens: 300,
      totalTokens: 400,
      retries: 3,
      retriesKind: 'recorded',
      turns: 4,
      toolCalls: 5,
    }),
  ], { edges: [{ from: 'a', to: 'b' }] }));

  assert.deepEqual(summary.tokens, { in: 300, out: 150, seen: 2, total: 2 });
  assert.equal(Math.round(summary.cost.usd * 1000) / 1000, 0.03);
  assert.equal(summary.cost.seen, 2);
  assert.equal(summary.cost.lowerBound, false);
  assert.deepEqual(summary.cache, { read: 400, tokens: 600, hitRate: 400 / 600, seen: 2, total: 2 });
  assert.deepEqual(summary.retries, { value: 4, seen: 2, total: 2, derived: false });
  assert.deepEqual(summary.turns, { value: 6, seen: 2, total: 2 });
  assert.deepEqual(summary.tools, { value: 8, seen: 2, total: 2 });

  assert.equal(summary.wallMs, 5_000);
  assert.equal(summary.busyMs, 4_000);
  assert.equal(summary.parallel.max, 2);
  assert.ok(Math.abs(summary.parallel.avg - 5_000 / 5_000) < 1e-9);
  assert.deepEqual(summary.timed, { seen: 2, total: 2 });

  assert.deepEqual(summary.critical.labels, ['build-api', 'build-ui']);
  assert.equal(summary.critical.ms, 5_000);
  assert.equal(summary.critical.partial, false);
});

test('partial evidence is marked instead of silently summed', () => {
  const summary = runSummary(run([
    node('a', {
      startedAt: at(T0 + 1_000),
      completedAt: at(T0 + 2_000),
      tokensIn: 10,
      tokensOut: 5,
      costUsd: 0.01,
      costStatus: 'reported',
      cacheReadTokens: 100,
      totalTokens: 200,
      retries: 0,
      retriesKind: 'derived',
      turns: 1,
    }),
    node('b', {
      startedAt: at(T0 + 1_500),
      completedAt: at(T0 + 3_000),
      costUsd: 0.02,
      costStatus: 'estimated',
      cacheReadTokens: 300,
      turns: 2,
      toolCalls: 4,
    }),
  ]));

  assert.equal(summary.tokens.seen, 1);
  assert.equal(summary.tokens.total, 2);
  assert.equal(summary.cost.seen, 1);
  assert.equal(summary.cost.lowerBound, true);
  assert.equal(summary.cache.seen, 1);
  assert.equal(summary.retries.derived, true);
  assert.equal(summary.turns.seen, 2);
  assert.equal(summary.tools.seen, 1);
});

test('cache hit rate is token-weighted, not an average of rates', () => {
  const summary = runSummary(run([
    node('a', { cacheReadTokens: 100, totalTokens: 200 }),
    node('b', { cacheReadTokens: 300, totalTokens: 400 }),
  ]));
  assert.ok(Math.abs(summary.cache.hitRate - 400 / 600) < 1e-9);
  assert.notEqual(summary.cache.hitRate, (0.5 + 0.75) / 2);
});

test('a running node ends at the supplied clock; saved runs pass the capture time', () => {
  const nodes = [node('a', {
    state: 'running',
    startedAt: at(T0 + 1_000),
    tokensIn: 1,
    tokensOut: 1,
  })];
  const live = runSummary(run(nodes), { now: T0 + 4_000 });
  assert.equal(live.wallMs, 4_000);
  assert.equal(live.busyMs, 3_000);
  assert.equal(live.critical.ms, 3_000);

  const captured = runSummary(run(nodes), { now: T0 + 2_500 });
  assert.equal(captured.wallMs, 2_500);
  assert.equal(captured.busyMs, 1_500);
});

test('node windows are computed once and shared with the critical path', () => {
  let starts = 0;
  let ends = 0;
  const timed = {
    id: 'a',
    label: 'a',
    state: 'completed',
    get startedAt() { starts++; return at(T0); },
    get completedAt() { ends++; return at(T0 + 1_000); },
  };
  const summary = runSummary(run([timed]));
  assert.equal(starts, 1, 'the start time is read once, not again inside the critical path');
  assert.equal(ends, 1, 'the end time is read once, not again inside the critical path');
  assert.equal(summary.critical.ms, 1_000);
});

test('a terminal node without an end time contributes no duration', () => {
  const summary = runSummary(run([
    node('a', { state: 'failed', startedAt: at(T0 + 1_000) }),
    node('b', { startedAt: at(T0 + 1_000), completedAt: at(T0 + 2_000) }),
  ], { edges: [{ from: 'a', to: 'b' }] }));
  assert.deepEqual(summary.timed, { seen: 1, total: 2 });
  assert.equal(summary.critical.partial, true);
});

test('parallel overlap ignores intervals that merely touch', () => {
  const summary = runSummary(run([
    node('a', { startedAt: at(T0), completedAt: at(T0 + 1_000) }),
    node('b', { startedAt: at(T0 + 1_000), completedAt: at(T0 + 2_000) }),
  ]));
  assert.equal(summary.parallel.max, 1);
  assert.equal(summary.busyMs, 2_000);
});

test('parallel overlap counts nested and same-start intervals', () => {
  const summary = runSummary(run([
    node('a', { startedAt: at(T0), completedAt: at(T0 + 5_000) }),
    node('b', { startedAt: at(T0 + 100), completedAt: at(T0 + 4_000) }),
    node('c', { startedAt: at(T0 + 200), completedAt: at(T0 + 3_000) }),
    node('d', { startedAt: at(T0 + 2_500), completedAt: at(T0 + 2_600) }),
    node('e', { startedAt: at(T0 + 5_000), completedAt: at(T0 + 6_000) }),
  ]));
  // a, b, c and d are live together at 2.5s; e starts exactly when a ends, so
  // the touching boundary must not add a sixth concurrent window.
  assert.equal(summary.parallel.max, 4);
  assert.equal(summary.busyMs, 6_000);
});

test('the critical path follows the DAG and prefers fewer nodes on a tie', () => {
  const chain = runSummary(run([
    node('a', { startedAt: at(T0), completedAt: at(T0 + 1_000) }),
    node('b', { startedAt: at(T0 + 1_000), completedAt: at(T0 + 2_000) }),
    node('c', { startedAt: at(T0), completedAt: at(T0 + 2_000) }),
  ], { edges: [{ from: 'a', to: 'b' }] }));
  assert.equal(chain.critical.ms, 2_000);
  // The isolated node reaches the same total with one node instead of two.
  assert.deepEqual(chain.critical.nodeIds, ['c']);
});

test('equal distance and step ties pick the smallest node id', () => {
  // The documented tie-break is (distance, steps, node id). All three nodes
  // reach 1s in one step, so the id decides regardless of array order.
  const summary = runSummary(run([
    node('z', { startedAt: at(T0), completedAt: at(T0 + 1_000) }),
    node('m', { startedAt: at(T0), completedAt: at(T0 + 1_000) }),
    node('a', { startedAt: at(T0), completedAt: at(T0 + 1_000) }),
  ]));
  assert.deepEqual(summary.critical.nodeIds, ['a']);
  assert.equal(summary.critical.ms, 1_000);
});

test('a 1000-node fan-out keeps the documented critical path and overlap', () => {
  const nodes = [node('root', { startedAt: at(T0), completedAt: at(T0 + 1_000) })];
  for (let index = 0; index < 999; index++) {
    const id = `f${String(index).padStart(4, '0')}`;
    nodes.push(node(id, {
      startedAt: at(T0 + 1_000),
      completedAt: at(T0 + 1_000 + ((index * 37) % 400)),
    }));
  }
  const summary = runSummary(run(nodes, {
    edges: nodes.slice(1).map(item => ({ from: 'root', to: item.id })),
  }));
  // 37 is coprime with 400, so index 227 is the unique longest leaf (399ms).
  assert.deepEqual(summary.critical.nodeIds, ['root', 'f0227']);
  assert.equal(summary.critical.ms, 1_399);
  // Three zero-duration leaves never overlap; the other 996 start together
  // while root's window has already closed at the same millisecond.
  assert.equal(summary.parallel.max, 996);
});

test('a cyclic run reports no critical path instead of inventing one', () => {
  const summary = runSummary(run([
    node('a', { startedAt: at(T0), completedAt: at(T0 + 1_000) }),
    node('b', { startedAt: at(T0), completedAt: at(T0 + 1_000) }),
  ], { edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }] }));
  assert.equal(summary.critical, undefined);
  assert.equal(summary.criticalCycle, true);
  assert.equal(summary.parallel.max, 2);
});

test('wall time falls back to the run update when nodes carry no timestamps', () => {
  const summary = runSummary(run([node('a'), node('b')], { updatedAt: at(T0 + 5_000) }));
  assert.equal(summary.wallMs, 5_000);
  assert.deepEqual(summary.timed, { seen: 0, total: 2 });
  assert.equal(summary.parallel, undefined);
  assert.equal(summary.critical, undefined);
});

test('cost rows require reported values', () => {
  const summary = runSummary(run([
    node('a', { costUsd: 0.5, costStatus: 'estimated' }),
    node('b', { costUsd: 0.25 }),
  ]));
  assert.equal(summary.cost.usd, 0.25);
  assert.equal(summary.cost.seen, 1);
  assert.equal(summary.cost.lowerBound, true);
});

test('token rows require a complete in/out pair', () => {
  const summary = runSummary(run([
    node('a', { tokensIn: 10 }),
    node('b', { tokensOut: 5 }),
  ]));
  assert.equal(summary.tokens, undefined);
});

test('summary rows are pure data and need no canvas', () => {
  const fixture = run([
    node('a', {
      label: 'build-api',
      startedAt: at(T0 + 1_000),
      completedAt: at(T0 + 3_000),
      tokensIn: 100,
      tokensOut: 50,
      costUsd: 0.01,
      costStatus: 'reported',
      cacheReadTokens: 100,
      totalTokens: 200,
      retries: 1,
      turns: 2,
      toolCalls: 3,
    }),
    node('b', {
      label: 'build-ui',
      startedAt: at(T0 + 2_000),
      completedAt: at(T0 + 5_000),
    }),
  ], { edges: [{ from: 'a', to: 'b' }] });

  // No Canvas is constructed or passed: the row builder is pure data.
  const result = summaryRows(fixture, { counts: { completed: 2 } }, {
    clock: T0 + 10_000,
    palette: paletteAt(0),
    language: 'en',
    filter: 'all',
    width: 100,
    ageLabel: '5m',
  });

  assert.equal(result.labelWidth, 9);
  assert.deepEqual(result.rows.map(row => row.type), [
    'rich', 'rich', 'rich', 'group',
    'metric', 'metric', 'metric', 'metric', 'metric', 'metric',
    'gap', 'group',
    'metric', 'metric', 'metric',
    'gap', 'group',
    'metric', 'metric',
  ]);
  assert.deepEqual(
    result.rows.filter(row => row.type === 'group').map(row => row.label),
    ['EFFICIENCY', 'TIME', 'SCOPE'],
  );

  const tokens = result.rows.find(row => row.type === 'metric' && row.label === 'tokens');
  assert.equal(tokens.parts[0][0], '100 in / 50 out');
  assert.equal(tokens.parts[1][0], ' 1/2');

});

test('normalized runs preserve derived retry provenance and paint the asterisk marker', () => {
  const snapshot = normalizeSnapshot({
    version: 3,
    mode: 'live',
    connected: true,
    sessionId: 'summary-derived-retries',
    runs: [{
      id: 'run_derived',
      status: 'completed',
      createdAt: at(T0),
      updatedAt: at(T0 + 1_000),
      nodes: [{ id: 'n_derived', state: 'completed', run_stats: { turns: 5 } }],
      edges: [],
    }],
    tasks: [{
      id: 'st_derived',
      description: 'Derived retry task',
      status: 'completed',
      run_stats: { turns: 5 },
    }],
  });
  const run = snapshot.runs[0];
  const summary = runSummary(run, { now: T0 + 1_000 });
  assert.equal(summary.retries.value, 0);
  assert.equal(summary.retries.derived, true);

  const rows = summaryRows(run, { counts: { completed: 1 } }, {
    clock: T0 + 1_000,
    palette: paletteAt(0),
    language: 'en',
    filter: 'all',
    width: 120,
    ageLabel: '1s',
  });
  const retryRow = rows.rows.find(row => row.type === 'metric' && row.label === 'retries');
  assert.ok(retryRow, 'retry row is rendered');
  const text = retryRow.parts.map(part => part[0]).join('');
  assert.match(text, /0\*/);
});

test('edge-free virtual summaries are frozen, memoized, and omit graph metrics', () => {
  const tasks = Array.from({ length: 50 }, (_, index) => ({
    id: `task-${index}`,
    description: `task-${index}`,
    status: 'running',
    percent: 40,
    startedAt: at(T0),
  }));
  const virtual = buildOrphanRun({ runs: [], tasks });
  resetDerivedCacheCounts();
  const first = runSummary(virtual, { now: T0 + 2_000 });
  const second = runSummary(virtual, { now: T0 + 2_000 });
  assert.equal(second, first, 'the repeated summary is the cached object');
  assert.equal(derivedCacheCounts().runSummary, 1, 'the virtual summary increments the cache counter once');
  assert.ok(Object.isFrozen(first), 'the cached virtual summary is frozen');
  assert.ok(Object.isFrozen(first.timed), 'nested summary objects are frozen');
  assert.equal(first.nodes, 50);
  assert.equal(first.wallMs, 2_000);
  assert.equal(first.busyMs, 2_000);
  assert.deepEqual(first.timed, { seen: 50, total: 50 });
  assert.equal(first.critical, undefined);
  assert.equal(first.criticalCycle, undefined);
  assert.equal(first.parallel, undefined);

  const normalizedClock = runSummary(virtual, { now: Number.NaN });
  assert.ok(Number.isFinite(normalizedClock.wallMs), 'non-finite clocks are normalized');
});
