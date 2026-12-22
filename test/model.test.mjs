import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  activitySummary, compareNavigationTasks, deriveRunStatus, elapsedLabel, elapsedMs, entityState, findRunningTarget,
  layers, modeFor, nodeActivity, nodeForTask, normalizeChild, normalizeRun, normalizeSnapshot, normalizeTask, orderRuns,
  runStats, navTasks, orphanNavTasks, standaloneTasks, FAILED_STATES, UNASSIGNED_KEY, UNSUCCESSFUL_STATES,
  edgeStatus, aggregateEdgeStatus, isFailedState, isUnsuccessfulState, isVirtualRun, linkedTaskIdsForRun, STATUSES,
} from '../src/model.mjs';
import { withOrphanRun } from '../src/orphan-run.mjs';
import { messages, statusLabel } from '../src/i18n.mjs';
import { paletteFor, statusColor, statusIcon } from '../src/theme.mjs';
import { DemoEngine } from '../src/demo.mjs';
import { normalizeOmOTask } from '../src/task-data.mjs';

const at = time => new DemoEngine({ now: 1_000_000, startOffset: 0 }).snapshot(1_000_000 + time);

test('shared entity state resolver and unassigned station key have one definition', () => {
  assert.equal(entityState({ state: 'running', status: 'failed' }), 'running');
  assert.equal(entityState({ status: 'failed' }), 'failed');
  assert.equal(entityState({}, 'fallback'), 'fallback');
  assert.equal(entityState(undefined, 'unknown'), 'unknown');
  assert.equal(entityState({ state: 'pending' }, 'fallback'), 'pending');
  assert.equal(UNASSIGNED_KEY, JSON.stringify(['unassigned']));
});

test('edge status derives truthful precedence and mixed station counts', () => {
  assert.equal(edgeStatus('pending', 'pending'), 'waiting');
  assert.equal(edgeStatus('scheduled', 'scheduled'), 'waiting');
  assert.equal(edgeStatus('completed', 'pending'), 'waiting');
  assert.equal(edgeStatus('unknown', undefined), 'waiting');
  assert.equal(edgeStatus('running', 'pending'), 'running');
  assert.equal(edgeStatus('pending', 'running'), 'running');
  assert.equal(edgeStatus('blocked', 'running'), 'blocked');
  assert.equal(edgeStatus('completed', 'paused'), 'blocked');
  assert.equal(edgeStatus('failed', 'blocked'), 'failed');
  assert.equal(edgeStatus('completed', 'interrupted'), 'failed');
  assert.equal(edgeStatus('cancelled', 'completed'), 'failed');
  assert.equal(edgeStatus('lost', 'pending'), 'failed');
  assert.equal(edgeStatus('completed', 'completed'), 'passed');
  assert.equal(edgeStatus('skipped', 'completed'), 'passed');
  assert.equal(edgeStatus('completed', 'running'), 'running');
  assert.deepEqual(aggregateEdgeStatus(['passed', 'failed', 'passed']), {
    status: 'mixed', statusCounts: { failed: 1, passed: 2 },
  });
  assert.deepEqual(aggregateEdgeStatus(['blocked', 'passed', 'blocked']), {
    status: 'mixed', statusCounts: { blocked: 2, passed: 1 },
  });
  assert.deepEqual(aggregateEdgeStatus(['waiting', 'waiting']), { status: 'waiting' });
  assert.deepEqual(aggregateEdgeStatus([]), { status: 'waiting' });
});

test('canonical selectors exclude linked children and preserve navigation order', () => {
  const snapshot = {
    runs: [{ nodes: [{ taskId: 'linked-root' }, { taskId: 'linked-child' }, { taskId: 'linked-root' }] }],
    tasks: [
      { id: 'linked-child', parentTaskId: 'linked-root', status: 'running', description: 'A' },
      { id: 'linked-root', status: 'pending', description: 'Z' },
      { id: 'unlinked-b', status: 'pending', description: 'alpha' },
      { id: 'unlinked-a', status: 'running', description: 'omega' },
    ],
  };
  assert.deepEqual(navTasks(snapshot).map(task => task.id), ['unlinked-a', 'unlinked-b', 'linked-root']);
  assert.deepEqual(orphanNavTasks(snapshot).map(task => task.id), ['unlinked-a', 'unlinked-b']);
  assert.deepEqual(standaloneTasks(snapshot).map(task => task.id), ['unlinked-a', 'unlinked-b']);
  assert.ok(Object.isFrozen(navTasks(snapshot)));
  assert.deepEqual(orphanNavTasks(null), []);
  assert.ok(Object.isFrozen(orphanNavTasks(null)));
});

test('v1 and v2 snapshots normalize to the same viewer model', () => {
  const raw = {
    version: 1, sessionId: 's1', connected: true,
    runs: [{
      id: 'r1', name: 'Run', status: 'running', createdAt: '2026-01-01T00:00:00Z',
      nodes: [
        { id: 'a', label: 'root', state: 'completed', taskId: 'st_a' },
        { id: 'b', label: 'leaf', state: 'running', taskId: 'st_b' },
      ],
      edges: [{ from: 'a', to: 'b' }],
    }],
    tasks: [
      { id: 'st_a', description: 'root task', status: 'completed', progress: 'stale' },
      { id: 'st_b', description: 'leaf task', status: 'running', progress: 'working', turns: 2, toolCalls: 3 },
    ],
  };
  const snapshot = normalizeSnapshot(raw);
  assert.equal(snapshot.version, 1);
  assert.equal(snapshot.runs.length, 1);
  assert.equal(snapshot.runs[0].nodes[1].task.description, 'leaf task');
  assert.equal(normalizeRun(raw.runs[0]).name, 'Run');
  assert.equal(normalizeRun({ ...raw.runs[0], todoTitle: 'adjust metric layout' }).todoTitle, 'adjust metric layout');
  assert.equal(snapshot.runs[0].nodes[1].progress, 'working');
  assert.equal(snapshot.runs[0].nodes[0].progress, undefined);
});

test('DAG node and snapshot task runStats map to token usage', () => {
  const snapshot = normalizeSnapshot({
    sessionId: 's',
    runs: [{
      id: 'r', name: 'Run', status: 'completed',
      nodes: [{ id: 'n', state: 'completed', runStats: { input_tokens: 120, output_tokens: 30, tokens_per_second: 12 } }],
      edges: [],
    }],
    tasks: [{ id: 'st_task_stats', description: 'task', status: 'completed', run_stats: { input_tokens: 7, output_tokens: 3 } }],
  });
  assert.equal(snapshot.runs[0].nodes[0].tokensIn, 120);
  assert.equal(snapshot.runs[0].nodes[0].tokensOut, 30);
  assert.deepEqual(snapshot.runs[0].nodes[0].tokenRate, [12]);
  assert.equal(snapshot.tasks[0].tokensIn, 7);
  assert.equal(snapshot.tasks[0].tokensOut, 3);
});

test('completed tasks without run_stats infer token rate from output and duration', () => {
  const snapshot = normalizeSnapshot({
    sessionId: 's',
    runs: [],
    tasks: [{
      id: 'st_slow', description: 'slow task', status: 'completed',
      startedAt: '2026-11-10T00:00:00.000Z', completedAt: '2026-11-10T00:00:10.000Z',
      tokensOut: 100,
    }],
  });
  assert.deepEqual(snapshot.tasks[0].tokenRate, [10]);
});

test('task-only terminal statuses are preserved for the viewer', () => {
  const snapshot = normalizeSnapshot({
    sessionId: 's', runs: [], tasks: [
      { id: 'st_error', status: 'error', progress: 'stale' },
      { id: 'st_lost', status: 'lost' },
    ],
  });
  assert.equal(snapshot.tasks[0].status, 'error');
  assert.equal(snapshot.tasks[0].progress, undefined);
  assert.equal(snapshot.tasks[1].status, 'lost');
});

test('labels and errors are stripped of terminal control characters', () => {
  const snapshot = normalizeSnapshot({
    sessionId: 's', runs: [{
      id: 'r', status: 'running', nodes: [{ id: 'n', label: '\u001b[31mred\u001b[0m', state: 'failed', error: 'bad\u202e' }],
      edges: [],
    }], tasks: [],
  });
  assert.equal(snapshot.runs[0].nodes[0].label, 'red');
  assert.equal(snapshot.runs[0].nodes[0].error, 'bad');
});

test('topological layers preserve diamond order and reject cycles', () => {
  const run = {
    nodes: ['a', 'b', 'c', 'd'].map(id => ({ id, state: 'pending' })),
    edges: [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }, { from: 'b', to: 'd' }, { from: 'c', to: 'd' }],
  };
  assert.deepEqual(layers(run).map(row => row.map(node => node.id)), [['a'], ['b', 'c'], ['d']]);
  assert.throws(() => layers({ nodes: [{ id: 'a' }, { id: 'b' }], edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }] }), /cycle/i);
});

test('layers keep declared node order inside a row when edges are shuffled', () => {
  // Declaration order is b before c, but the edge list releases c before b.
  // A queue/edge-release implementation would emit ['c', 'b']; the contract
  // is the declared order ['b', 'c'], so removing the declared-order sort
  // must fail this test.
  const run = {
    nodes: ['b', 'c', 'a'].map(id => ({ id, state: 'pending' })),
    edges: [{ from: 'a', to: 'c' }, { from: 'a', to: 'b' }],
  };
  assert.deepEqual(layers(run).map(row => row.map(node => node.id)), [['a'], ['b', 'c']]);
});

test('layers throw the exact cycle error for every blocked shape', () => {
  const cycle = { name: 'Error', message: 'A dependency cycle was detected.', code: 'cycle' };
  const cases = {
    twoCycle: { nodes: [{ id: 'a' }, { id: 'b' }], edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }] },
    selfEdge: { nodes: [{ id: 'a' }], edges: [{ from: 'a', to: 'a' }] },
    unknownSource: { nodes: [{ id: 'a' }, { id: 'b' }], edges: [{ from: 'x', to: 'b' }] },
    cycleWithTail: {
      nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }],
      edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'b' }, { from: 'c', to: 'd' }],
    },
  };
  for (const [name, run] of Object.entries(cases)) {
    assert.throws(() => layers(run), cycle, `${name} must report the cycle error`);
  }
});

test('layers release long chains and wide fan-out in one pass per level', () => {
  const chain = {
    nodes: Array.from({ length: 500 }, (_, index) => ({ id: `c${index}`, state: 'pending' })),
    edges: Array.from({ length: 499 }, (_, index) => ({ from: `c${index}`, to: `c${index + 1}` })),
  };
  const rows = layers(chain);
  assert.equal(rows.length, 500);
  assert.deepEqual(rows.map(row => row.map(node => node.id)), chain.nodes.map(node => [node.id]));

  const wide = {
    nodes: [{ id: 'root', state: 'pending' }, ...Array.from({ length: 499 }, (_, index) => ({ id: `f${index}`, state: 'pending' }))],
    edges: Array.from({ length: 499 }, (_, index) => ({ from: 'root', to: `f${index}` })),
  };
  const wideRows = layers(wide);
  assert.equal(wideRows.length, 2);
  assert.deepEqual(wideRows[1].map(node => node.id), wide.nodes.slice(1).map(node => node.id));
});

test('zero token-rate samples survive normalization', () => {
  assert.deepEqual(normalizeTask({ id: 'st_direct_zero', tokenRate: [0] }).tokenRate, [0]);
  const snapshot = normalizeSnapshot({
    sessionId: 's', runs: [], tasks: [
      { id: 'st_zero', status: 'running', tokenRate: [0] },
      { id: 'st_mixed', status: 'running', tokenRate: [0, 5] },
    ],
  });
  assert.deepEqual(snapshot.tasks.find(task => task.id === 'st_zero').tokenRate, [0]);
  assert.deepEqual(snapshot.tasks.find(task => task.id === 'st_mixed').tokenRate, [0, 5]);
});

test('task and run error fields normalize from host shapes', () => {
  const cases = [
    [{ error: { message: 'error object' } }, 'error object'],
    [{ error: 'error string' }, 'error string'],
    [{ error_message: 'message field' }, 'message field'],
    [{ failure_reason: 'failure field' }, 'failure field'],
    [{ last_error: 'last field' }, 'last field'],
  ];
  for (const [shape, expected] of cases) {
    assert.equal(normalizeTask({ id: 'st_err', status: 'failed', ...shape }).error, expected);
  }
  const run = normalizeRun({
    id: 'r', status: 'failed',
    nodes: [
      { id: 'n', state: 'failed', last_error: { message: 'node error object' } },
      { id: 'm', state: 'failed', failure_reason: 'node failure' },
      { id: 'p', state: 'failed', last_error: 'node last error' },
    ],
    edges: [],
  });
  assert.equal(run.nodes[0].error, 'node error object');
  assert.equal(run.nodes[1].error, 'node failure');
  assert.equal(run.nodes[2].error, 'node last error');
});

test('run nodes normalize output tail, artifact metadata, and node run_stats', () => {
  const output = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join('\n') + '\u001b[31m';
  const run = normalizeRun({
    id: 'evidence-run', status: 'completed',
    nodes: [{
      id: 'implement', state: 'completed', prompt: 'SECRET PROMPT', output, outputBytes: 4096,
      runStats: {
        turns: 75, failed_turns: 3, cache_read_tokens: 10861312, cache_write_tokens: 2048,
        total_tokens: 11090040, cost_usd: 0.108229236, cache_hit_rate_run: 0.9875552159438714,
        cache_hit_rate_last: 0.9939245188443623, tokens_per_second: 199, cost_status: 'reported',
      },
      resultArtifact: {
        relativePath: 'dag/results/evidence-run/implement.txt',
        sha256: 'cc8f39e9ddf41a6c118f27f986b064cc707289db954f904f413ae5d3cf244230',
        bytes: 4096,
        stats: { relativePath: 'dag/results/evidence-run/implement.stats.json', bytes: 493 },
      },
    }],
    edges: [],
  });
  const node = run.nodes[0];
  assert.equal('prompt' in node, false);
  assert.deepEqual(node.recentEvents, Array.from({ length: 8 }, (_, index) => `line ${index + 5}`));
  assert.equal(node.outputBytes, 4096);
  assert.equal(node.outputTruncated, true);
  assert.deepEqual(node.artifact, {
    relativePath: 'dag/results/evidence-run/implement.txt',
    bytes: 4096,
    sha256: 'cc8f39e9ddf41a6c118f27f986b064cc707289db954f904f413ae5d3cf244230',
    statsPath: 'dag/results/evidence-run/implement.stats.json',
    statsBytes: 493,
  });
  assert.equal(node.failedTurns, 3);
  assert.equal(node.retries, 3);
  assert.equal(node.retriesSource, 'run_stats.failed_turns');
  assert.equal(node.cacheReadTokens, 10861312);
  assert.equal(node.cacheWriteTokens, 2048);
  assert.equal(node.totalTokens, 11090040);
  assert.equal(node.costUsd, 0.108229236);
  assert.equal(node.cacheHitRate, 0.9875552159438714);
  assert.equal(node.cacheHitRateLast, 0.9939245188443623);
  assert.equal(node.costStatus, 'reported');
  assert.deepEqual(node.tokenRate, [199]);
  assert.equal(node.tokenRateKind, 'instant');
});

test('node output tails keep only the last eight sanitized bounded lines', () => {
  const output = ['first', '', `\u001b[31m${'x'.repeat(400)}`].join('\n');
  const node = normalizeRun({
    id: 'r', status: 'completed',
    nodes: [{ id: 'n', state: 'completed', output, outputBytes: 500 }], edges: [],
  }).nodes[0];
  assert.equal(node.recentEvents.length, 2);
  assert.equal(node.recentEvents[0], 'first');
  assert.equal(node.recentEvents[1].length, 240);
  assert.ok(!node.recentEvents[1].includes('\u001b'));
  assert.equal(node.outputTruncated, true);
});

test('token rate kind distinguishes instant, average, and history samples', () => {
  const instant = normalizeTask({ id: 'st_instant', status: 'completed', run_stats: { tokens_per_second: 225 } });
  assert.deepEqual(instant.tokenRate, [225]);
  assert.equal(instant.tokenRateKind, 'instant');

  const average = normalizeTask({
    id: 'st_average', status: 'completed', tokensOut: 100,
    startedAt: '2026-11-10T00:00:00.000Z', completedAt: '2026-11-10T00:00:10.000Z',
  });
  assert.deepEqual(average.tokenRate, [10]);
  assert.equal(average.tokenRateKind, 'average');

  const history = normalizeTask({ id: 'st_history', status: 'running', tokenRate: [2, 4, 8, 16] });
  assert.deepEqual(history.tokenRate, [2, 4, 8, 16]);
  assert.equal(history.tokenRateKind, 'history');

  const single = normalizeTask({ id: 'st_single', status: 'running', tokenRate: [225] });
  assert.deepEqual(single.tokenRate, [225]);
  assert.equal(single.tokenRateKind, undefined);
});

test('snapshot tasks preserve evidence metadata and never invent values', () => {
  const snapshot = normalizeSnapshot({
    sessionId: 's', runs: [], tasks: [
      {
        id: 'st_preserved', status: 'completed', reply: 'x'.repeat(1200),
        replyBytes: 3373, replyTruncated: true, replySource: 'final_response',
        failedTurns: 4, retries: 4, retriesSource: 'run_stats.failed_turns',
        cacheReadTokens: 1065600, cacheWriteTokens: 64, totalTokens: 1130343, costUsd: 0.0217,
        cacheHitRate: 0.959, cacheHitRateLast: 0.994, costStatus: 'reported',
        tokenRate: [225], tokenRateKind: 'instant',
        error: 'upstream failed', errorSource: 'error_message', errorKind: 'provider_error',
      },
      { id: 'st_legacy', status: 'completed', reply: 'older excerpt' },
    ],
  });
  const current = snapshot.tasks[0];
  assert.equal(current.reply.length, 1200);
  assert.equal(current.replyBytes, 3373);
  assert.equal(current.replyTruncated, true);
  assert.equal(current.replySource, 'final_response');
  assert.equal(current.failedTurns, 4);
  assert.equal(current.retries, 4);
  assert.equal(current.retriesSource, 'run_stats.failed_turns');
  assert.equal(current.cacheReadTokens, 1065600);
  assert.equal(current.cacheWriteTokens, 64);
  assert.equal(current.totalTokens, 1130343);
  assert.equal(current.costUsd, 0.0217);
  assert.equal(current.cacheHitRate, 0.959);
  assert.equal(current.cacheHitRateLast, 0.994);
  assert.equal(current.costStatus, 'reported');
  assert.equal(current.tokenRateKind, 'instant');
  assert.equal(current.error, 'upstream failed');
  assert.equal(current.errorSource, 'error_message');
  assert.equal(current.errorKind, 'provider_error');

  const legacy = snapshot.tasks[1];
  assert.equal(legacy.reply, 'older excerpt');
  assert.equal('replyBytes' in legacy, false);
  assert.equal('replyTruncated' in legacy, false);
  assert.equal('failedTurns' in legacy, false);
  assert.equal('retries' in legacy, false);
  assert.equal('cacheReadTokens' in legacy, false);
  assert.equal('tokenRateKind' in legacy, false);
});

test('host-shaped task records derive reply metadata and evidence', () => {
  const task = normalizeTask({
    id: 'st_host', status: 'failed', final_response: 'x'.repeat(2000),
    error_message: 'tool failed', failure_kind: 'tool_error',
    run_stats: {
      failed_turns: 2, cache_read_tokens: 100, cache_write_tokens: 5, total_tokens: 120,
      cost_usd: 0.01, cache_hit_rate_run: 0.9, cache_hit_rate_last: 0.95,
      tokens_per_second: 100, cost_status: 'reported',
    },
  });
  assert.equal(task.reply.length, 1200);
  assert.equal(task.replyBytes, 2000);
  assert.equal(task.replyTruncated, true);
  assert.equal(task.replySource, 'final_response');
  assert.equal(task.failedTurns, 2);
  assert.equal(task.retries, 2);
  assert.equal(task.retriesSource, 'run_stats.failed_turns');
  assert.equal(task.cacheReadTokens, 100);
  assert.equal(task.cacheWriteTokens, 5);
  assert.equal(task.totalTokens, 120);
  assert.equal(task.costUsd, 0.01);
  assert.equal(task.cacheHitRate, 0.9);
  assert.equal(task.cacheHitRateLast, 0.95);
  assert.equal(task.error, 'tool failed');
  assert.equal(task.errorSource, 'error_message');
  assert.equal(task.errorKind, 'tool_error');
});

test('retry provenance separates inferred zero, explicit values, and unknown', () => {
  const inferred = normalizeTask({ id: 'st_inferred', status: 'completed', run_stats: { turns: 5, tool_calls: 2 } });
  assert.equal(inferred.failedTurns, 0);
  assert.equal(inferred.retries, 0);
  assert.equal(inferred.retriesSource, 'run_stats.turns');
  assert.equal(inferred.provenance.retries.kind, 'derived');
  assert.equal(inferred.provenance.retries.from, 'run_stats.turns');

  const explicitZero = normalizeTask({ id: 'st_explicit_zero', status: 'completed', retries: 0 });
  assert.equal(explicitZero.retries, 0);
  assert.equal(explicitZero.retriesSource, 'task.retries');
  assert.equal(explicitZero.provenance.retries.kind, 'recorded');
  assert.equal(explicitZero.provenance.retries.from, 'task.retries');

  const failedZero = normalizeTask({ id: 'st_failed_zero', status: 'completed', failed_turns: 0 });
  assert.equal(failedZero.retries, 0);
  assert.equal(failedZero.retriesSource, 'task.failed_turns');
  assert.equal(failedZero.provenance.retries.kind, 'recorded');

  const recordedZero = normalizeTask({ id: 'st_recorded_zero', status: 'completed', run_stats: { turns: 5, failed_turns: 0 } });
  assert.equal(recordedZero.retries, 0);
  assert.equal(recordedZero.retriesSource, 'run_stats.failed_turns');
  assert.equal(recordedZero.provenance.retries.kind, 'recorded');

  const explicit = normalizeTask({ id: 'st_explicit', status: 'completed', retries: 2, run_stats: { turns: 10, failed_turns: 4 } });
  assert.equal(explicit.retries, 2);
  assert.equal(explicit.retriesSource, 'task.retries');
  assert.equal(explicit.provenance.retries.kind, 'recorded');

  const recorded = normalizeTask({ id: 'st_recorded', status: 'completed', run_stats: { turns: 10, failed_turns: 3 } });
  assert.equal(recorded.retries, 3);
  assert.equal(recorded.retriesSource, 'run_stats.failed_turns');
  assert.equal(recorded.provenance.retries.kind, 'recorded');
  assert.equal(recorded.provenance.retries.from, 'run_stats.failed_turns');

  const unknown = normalizeTask({ id: 'st_unknown', status: 'completed' });
  assert.equal('failedTurns' in unknown, false);
  assert.equal('retries' in unknown, false);
  assert.equal(unknown.provenance.retries.kind, 'unavailable');
});

test('normalized snapshots never label an inferred retry zero as recorded', () => {
  const snapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true,
    runs: [{
      id: 'r', status: 'completed',
      nodes: [
        { id: 'n_inferred', state: 'completed', run_stats: { turns: 5 } },
        { id: 'n_recorded', state: 'completed', run_stats: { turns: 5, failed_turns: 2 } },
      ],
      edges: [],
    }],
    tasks: [
      { id: 'st_inferred', status: 'completed', run_stats: { turns: 5 } },
      { id: 'st_recorded', status: 'completed', run_stats: { turns: 5, failed_turns: 2 } },
    ],
  });
  const [inferredTask, recordedTask] = snapshot.tasks;
  assert.equal(inferredTask.retries, 0);
  assert.equal(inferredTask.provenance.retries.kind, 'derived');
  assert.equal(inferredTask.provenance.retries.from, 'run_stats.turns');
  assert.equal(recordedTask.retries, 2);
  assert.equal(recordedTask.provenance.retries.kind, 'recorded');
  assert.equal(recordedTask.provenance.retries.from, 'run_stats.failed_turns');

  const [inferredNode, recordedNode] = snapshot.runs[0].nodes;
  assert.equal(inferredNode.retries, 0);
  assert.equal(inferredNode.provenance.retries.kind, 'derived');
  assert.equal(inferredNode.provenance.retries.from, 'run_stats.turns');
  assert.equal(recordedNode.retries, 2);
  assert.equal(recordedNode.provenance.retries.kind, 'recorded');
  assert.equal(recordedNode.provenance.retries.from, 'run_stats.failed_turns');
});

test('a node inherits a task retry count as derived from task.retries', () => {
  const snapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true,
    runs: [{
      id: 'r', status: 'running',
      nodes: [{ id: 'n', state: 'running', task_id: 'st_r' }], edges: [],
    }],
    tasks: [{ id: 'st_r', status: 'running', retries: 3 }],
  });
  const task = snapshot.tasks[0];
  const node = snapshot.runs[0].nodes[0];
  assert.equal(task.retries, 3);
  assert.equal(task.provenance.retries.kind, 'recorded');
  assert.equal(task.provenance.retries.from, 'task.retries');
  assert.equal(node.retries, 3);
  assert.equal(node.provenance.retries.kind, 'derived');
  assert.equal(node.provenance.retries.from, 'task.retries');
});

test('runs preserve checkpoint sequence for restore recency', () => {
  const camel = normalizeRun({ id: 'r1', status: 'running', checkpointSeq: 4, nodes: [{ id: 'n', state: 'running' }], edges: [] });
  const snake = normalizeRun({ id: 'r2', status: 'running', checkpoint_seq: 7, nodes: [{ id: 'n', state: 'running' }], edges: [] });
  assert.equal(camel.checkpointSeq, 4);
  assert.equal(snake.checkpointSeq, 7);
});

test('standalone tasks exclude linked and child tasks, and follow prefers execution identity', () => {
  const snapshot = normalizeSnapshot(at(20_000));
  const standalone = standaloneTasks(snapshot);
  assert.ok(standalone.every(task => !task.parentTaskId));
  assert.ok(standalone.some(task => task.id === 'st_index'));
  assert.ok(!standalone.some(task => task.id === 'st_api'));
  const index = findRunningTarget(snapshot);
  assert.equal(index.taskId, 'st_api');
  const standaloneTarget = findRunningTarget({ ...snapshot, runs: [] }, { kind: 'task', taskId: 'st_index' });
  assert.equal(standaloneTarget.taskId, 'st_index');
});

const virtualScopeSnapshot = () => normalizeSnapshot({
  version: 3, mode: 'live', connected: true, sessionId: 'virtual-scope',
  runs: [{
    id: 'run_real', name: 'real', status: 'running',
    nodes: [{ id: 'n', state: 'running', task_id: 'st_linked' }], edges: [],
  }],
  tasks: [
    { id: 'st_linked', description: 'Linked', status: 'running' },
    { id: 'st_orphan_a', description: 'Orphan A', status: 'running' },
    { id: 'st_orphan_b', description: 'Orphan B', status: 'pending' },
  ],
});

test('the virtual display exposes full member scope while nodeForTask stays producer-only', () => {
  const visible = withOrphanRun(virtualScopeSnapshot());
  const virtual = visible.runs.find(isVirtualRun);
  assert.ok(virtual);
  assert.deepEqual(virtual.virtual.memberTaskIds, ['st_orphan_a', 'st_orphan_b']);

  // TASKS selection and the orphan list must never learn a producer owner
  // from the display group.
  assert.equal(nodeForTask(visible, 'st_orphan_a'), undefined);
  const explicit = nodeForTask(visible, 'st_orphan_a', { includeVirtual: true });
  assert.equal(explicit.run.id, virtual.id);
  assert.equal(explicit.node.id, 'st_orphan_a');

  // The wide TASKS scope is the full membership, even when the graph display
  // caps its node list.
  assert.deepEqual([...linkedTaskIdsForRun(virtual)], ['st_orphan_a', 'st_orphan_b']);
  assert.equal(linkedTaskIdsForRun(visible.runs[0]).has('st_linked'), true);
  assert.equal(linkedTaskIdsForRun(visible.runs[0]).has('st_orphan_a'), false);
  const capped = {
    id: 'orphan:tasks', nodes: [{ id: 'a', taskId: 'a' }], edges: [],
    virtual: { kind: 'orphans', memberTaskIds: ['a', 'b', 'c'] },
  };
  assert.deepEqual([...linkedTaskIdsForRun(capped)], ['a', 'b', 'c']);
});

test('follow skips virtual nodes and still targets the standalone task', () => {
  const raw = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'virtual-follow',
    runs: [{
      id: 'run_real', name: 'real', status: 'pending',
      nodes: [{ id: 'n', state: 'pending', task_id: 'st_linked' }], edges: [],
    }],
    tasks: [
      { id: 'st_linked', description: 'Linked', status: 'running' },
      { id: 'st_orphan_run', description: 'Orphan running', status: 'running' },
    ],
  });
  const visible = withOrphanRun(raw);
  const virtual = visible.runs.find(isVirtualRun);
  assert.ok(virtual);
  const target = findRunningTarget(visible);
  assert.deepEqual(target, { kind: 'task', taskId: 'st_orphan_run' });
  // A previous virtual node target transfers to the task that mirrors it.
  assert.deepEqual(
    findRunningTarget(visible, {
      kind: 'node', runId: virtual.id, nodeId: 'st_orphan_run', taskId: 'st_orphan_run',
    }),
    { kind: 'task', taskId: 'st_orphan_run' },
  );
});

test('activity summary exposes phases, tails, and stall thresholds', () => {
  const text = activitySummary({ phase: 'text', text: 'TAIL', since: 0, lastAt: 1000 }, { now: 2000 });
  assert.equal(text.text, 'TAIL');
  assert.equal(text.stalled, false);
  const stalled = activitySummary({ phase: 'text', text: 'TAIL', since: 0, lastAt: 0 }, { now: 31_000 });
  assert.equal(stalled.stalled, true);
  const tool = activitySummary({ phase: 'tool', tool: 'bash', since: 0, lastAt: 0 }, { now: 100_000 });
  assert.equal(tool.stalled, false);
  assert.match(tool.label, /bash/);
});

test('terminal nodes do not inherit a live task activity', () => {
  const activity = { phase: 'tool', tool: 'bash', since: 1000, lastAt: 2000 };
  const snapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true,
    runs: [{
      id: 'r', status: 'running',
      nodes: [
        { id: 'done', state: 'completed', taskId: 'st_live' },
        { id: 'failed', state: 'failed', taskId: 'st_live', error: 'upload failed' },
        { id: 'live', state: 'running', taskId: 'st_live' },
        { id: 'own', state: 'completed', taskId: 'st_live', activity: { phase: 'text', text: 'own evidence', since: 1, lastAt: 2 } },
      ],
      edges: [],
    }],
    tasks: [{ id: 'st_live', status: 'running', activity }],
  });
  const [done, failed, live, own] = snapshot.runs[0].nodes;
  assert.deepEqual(snapshot.tasks[0].activity, activity);
  assert.equal(done.activity, undefined);
  assert.equal(failed.activity, undefined);
  assert.equal(failed.error, 'upload failed');
  assert.deepEqual(live.activity, activity);
  assert.equal(own.activity.text, 'own evidence');
});

test('nodeActivity borrows a linked task activity only while the node is running', () => {
  const activity = { phase: 'tool', tool: 'bash', since: 1000, lastAt: 2000 };
  const task = { id: 'st_live', status: 'running', activity };
  assert.equal(nodeActivity(undefined), undefined, 'no subject has no activity');
  assert.equal(nodeActivity({ id: 'done', state: 'completed', task }), undefined,
    'a completed node ignores its linked task activity');
  assert.equal(nodeActivity({ id: 'failed', state: 'failed', task }), undefined,
    'a failed node ignores its linked task activity');
  assert.deepEqual(nodeActivity({ id: 'live', state: 'running', task }), activity,
    'a running node borrows the linked task activity');
  assert.deepEqual(nodeActivity(task), activity,
    'a plain task object returns its own activity with no state');
  const own = { phase: 'text', text: 'own evidence', since: 1, lastAt: 2 };
  assert.deepEqual(nodeActivity({ id: 'done', state: 'completed', activity: own, task }), own,
    'a node keeps its own recorded activity when terminal');
});

test('snapshots preserve store provenance, variants, and source status', () => {
  const snapshot = normalizeSnapshot({
    version: 3,
    sessionId: 's',
    sources: [{
      id: 'in-project-1234abcd', label: 'repo store', origin: 'in-project', root: '/repo/.omo/senpi-task',
      status: 'ok', tasks: { files: 12, accepted: 12, foreign: 0, invalid: 0 },
      runs: { files: 4, accepted: 3, foreign: 1, invalid: 0 }, scannedAt: '2026-11-10T06:00:00.000Z',
    }],
    runs: [{
      id: 'r', name: 'Run', status: 'completed', source: 'agent-project-5678ef01',
      nodes: [{ id: 'n', state: 'completed', taskId: 'st_a' }], edges: [],
      variants: [{ source: 'in-project-1234abcd', updatedAt: '2026-11-10T01:00:00.000Z', checkpointSeq: 2, status: 'running', nodeCount: 1 }],
    }],
    tasks: [{ id: 'st_a', status: 'completed', source: 'agent-project-5678ef01', variants: [{ source: 'in-project-1234abcd', status: 'running' }] }],
  });
  assert.equal(snapshot.version, 3);
  assert.equal(snapshot.sources.length, 1);
  assert.equal(snapshot.sources[0].label, 'repo store');
  assert.equal(snapshot.sources[0].runs.foreign, 1);
  assert.equal(snapshot.runs[0].source, 'agent-project-5678ef01');
  assert.equal(snapshot.runs[0].variants[0].source, 'in-project-1234abcd');
  assert.equal(snapshot.runs[0].variants[0].nodeCount, 1);
  assert.equal(snapshot.tasks[0].source, 'agent-project-5678ef01');
  assert.equal(snapshot.tasks[0].variants[0].status, 'running');
});

test('v2 snapshots never invent a live source for unstamped records', () => {
  const snapshot = normalizeSnapshot({
    version: 2, sessionId: 's',
    runs: [{ id: 'r', status: 'running', nodes: [{ id: 'n', state: 'running' }], edges: [] }],
    tasks: [{ id: 'st_a', status: 'running' }],
  });
  assert.deepEqual(snapshot.sources, []);
  assert.equal(snapshot.runs[0].source, undefined);
  assert.equal(snapshot.tasks[0].source, undefined);
});

test('nodeForTask prefers the run the user is already viewing', () => {
  const snapshot = normalizeSnapshot({
    sessionId: 's',
    runs: [
      { id: 'run_a', status: 'completed', createdAt: '2026-11-10T02:00:00Z', nodes: [{ id: 'a', state: 'completed', taskId: 'st_shared' }], edges: [] },
      { id: 'run_b', status: 'completed', createdAt: '2026-11-10T01:00:00Z', nodes: [{ id: 'b', state: 'completed', taskId: 'st_shared' }], edges: [] },
    ],
    tasks: [{ id: 'st_shared', status: 'completed' }],
  });
  assert.equal(nodeForTask(snapshot, 'st_shared').run.id, 'run_a');
  assert.equal(nodeForTask(snapshot, 'st_shared', { preferRunId: 'run_b' }).run.id, 'run_b');
  assert.equal(nodeForTask(snapshot, 'st_missing'), undefined);
});

test('mode derives from explicit mode, demo, connection, then live fallback', () => {
  assert.equal(modeFor({ mode: 'demo', connected: true }), 'demo');
  assert.equal(modeFor({ mode: 'saved', connected: true }), 'saved');
  assert.equal(modeFor({ mode: 'live', connected: false }), 'live');
  assert.equal(modeFor({ mode: 'bogus', connected: true }), 'live');
  assert.equal(modeFor({ demo: { cycle: 1 }, connected: true }), 'demo');
  assert.equal(modeFor({ connected: false }), 'saved');
  assert.equal(modeFor({ connected: true }), 'live');
  assert.equal(modeFor({ connected: true }, { demoMode: true }), 'demo');
});

test('normalized snapshots carry mode, provenance, and a consistent connection bit', () => {
  const demo = normalizeSnapshot(new DemoEngine({ now: 1_000_000, startOffset: 0 }).snapshot(1_000_000));
  assert.equal(demo.mode, 'demo');
  assert.equal(demo.connected, true);
  assert.equal(demo.provenance.origin, 'demo-engine');
  assert.equal(demo.provenance.capturedAt, '1970-01-01T00:16:40.000Z');
  assert.equal(demo.tasks[0].provenance.thinking.kind, 'simulated');
  assert.equal(demo.runs[0].nodes[0].provenance.percent.kind, 'simulated');

  const saved = normalizeSnapshot({ version: 3, mode: 'saved', connected: true, runs: [], tasks: [] });
  assert.equal(saved.mode, 'saved');
  assert.equal(saved.connected, false);
  assert.equal(saved.provenance.origin, 'legacy-snapshot');

  const live = normalizeSnapshot({ version: 3, mode: 'live', connected: true, runs: [], tasks: [] });
  assert.equal(live.mode, 'live');
  assert.equal(live.connected, true);
});

test('field provenance distinguishes recorded, derived, and unavailable values', () => {
  const snapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true,
    runs: [{
      id: 'r', status: 'running',
      nodes: [
        { id: 'n1', state: 'running', taskId: 'st_task' },
        { id: 'n2', state: 'completed' },
        { id: 'n3', state: 'failed' },
      ],
      edges: [],
    }],
    tasks: [
      { id: 'st_task', status: 'running', category: 'quick', reply: '  final answer text  ' },
      { id: 'st_done', status: 'completed' },
    ],
  });
  const task = snapshot.tasks[0];
  assert.equal(task.provenance.state.kind, 'recorded');
  assert.equal(task.provenance.percent.kind, 'unavailable');
  assert.equal('percent' in task, false);
  assert.equal(task.provenance.agent.kind, 'derived');
  assert.equal(task.provenance.agent.from, 'category');
  assert.equal(task.provenance.thinking.kind, 'unavailable');
  assert.equal(task.provenance.reply.kind, 'recorded');
  assert.equal(task.provenance.retries.kind, 'unavailable');

  const [running, completed, failed] = snapshot.runs[0].nodes;
  assert.equal(running.percent, undefined);
  assert.equal(running.provenance.percent.kind, 'unavailable');
  assert.equal(completed.percent, 100);
  assert.equal(completed.provenance.percent.kind, 'derived');
  assert.equal(completed.provenance.percent.from, 'completed status');
  assert.equal(failed.percent, undefined);
  assert.equal(failed.provenance.percent.kind, 'unavailable');
  assert.equal(running.provenance.reply.kind, 'derived');
  assert.equal(running.provenance.reply.from, 'task.reply');

  const stats = runStats(snapshot.runs[0]);
  assert.equal(stats.percent, undefined);
  assert.equal(stats.percentKnown, false);
  assert.equal(stats.done, 1);
  assert.equal(stats.total, 3);
});

test('legacy v1/v2 fields are preserved but marked unknown', () => {
  const snapshot = normalizeSnapshot({
    version: 2, sessionId: 's', connected: true,
    runs: [{ id: 'r', status: 'running', nodes: [{ id: 'n', state: 'running', percent: 0 }], edges: [] }],
    tasks: [{ id: 'st_a', status: 'running', percent: 0, agent: 'quick', thinking: 'legacy reasoning' }],
  });
  assert.equal(snapshot.mode, 'live');
  assert.equal(snapshot.tasks[0].percent, 0);
  assert.equal(snapshot.tasks[0].thinking, 'legacy reasoning');
  assert.equal(snapshot.tasks[0].provenance.percent.kind, 'unknown');
  assert.equal(snapshot.runs[0].nodes[0].provenance.percent.kind, 'unknown');
  assert.equal(snapshot.runs[0].provenance.percent.kind, 'unknown');
});

test('explicit entity provenance survives normalization', () => {
  const snapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true,
    runs: [{ id: 'r', status: 'running', nodes: [{
      id: 'n', state: 'running',
      provenance: { percent: { kind: 'recorded', from: 'custom' } },
    }], edges: [] }],
    tasks: [{ id: 'st_a', status: 'running', provenance: { agent: { kind: 'derived', from: 'agent_type' } } }],
  });
  assert.equal(snapshot.runs[0].nodes[0].provenance.percent.kind, 'recorded');
  assert.equal(snapshot.runs[0].nodes[0].provenance.percent.from, 'custom');
  assert.equal(snapshot.tasks[0].provenance.agent.kind, 'derived');
  assert.equal(snapshot.tasks[0].provenance.agent.from, 'agent_type');
});

test('category-only checkpoint nodes expose the category as derived agent provenance', () => {
  const routeRun = normalizeSnapshot({
    version: 3, mode: 'live', connected: true,
    runs: [{ id: 'r', status: 'running', nodes: [
      { id: 'route', state: 'running', route: { kind: 'category', category: 'quick' } },
    ], edges: [] }],
    tasks: [],
  });
  const routed = routeRun.runs[0].nodes[0];
  assert.equal(routed.agent, 'quick');
  assert.equal(routed.category, 'quick');
  assert.equal(routed.provenance.agent.kind, 'derived');
  assert.equal(routed.provenance.agent.from, 'category');

  const taskRun = normalizeSnapshot({
    version: 3, mode: 'live', connected: true,
    runs: [{ id: 'r', status: 'running', nodes: [
      { id: 'task', state: 'running', taskId: 'st_category' },
    ], edges: [] }],
    tasks: [{ id: 'st_category', status: 'running', category: 'deep-low' }],
  });
  const linked = taskRun.runs[0].nodes[0];
  assert.equal(linked.agent, 'deep-low');
  assert.equal(linked.category, 'deep-low');
  assert.equal(linked.provenance.agent.kind, 'derived');
  assert.equal(linked.provenance.agent.from, 'category');
});

test('a stale unavailable agent marker yields to a linked task category', () => {
  const normalized = normalizeSnapshot({
    version: 3, mode: 'live', connected: true,
    runs: [{ id: 'r', status: 'running', nodes: [{
      id: 'plan', state: 'completed', taskId: 'st_plan',
      provenance: { agent: { kind: 'unavailable' } },
    }], edges: [] }],
    tasks: [{ id: 'st_plan', status: 'completed', category: 'deep-low' }],
  });
  const reparsed = normalizeSnapshot(normalized);
  for (const snapshot of [normalized, reparsed]) {
    const node = snapshot.runs[0].nodes[0];
    assert.equal(node.category, 'deep-low');
    assert.equal(node.provenance.agent.kind, 'derived');
    assert.equal(node.provenance.agent.from, 'category');
  }

  const bare = normalizeSnapshot({
    version: 3, mode: 'live', connected: true,
    runs: [{ id: 'r', status: 'running', nodes: [{
      id: 'bare', state: 'running',
      provenance: { agent: { kind: 'unavailable' } },
    }], edges: [] }],
    tasks: [],
  });
  assert.equal(bare.runs[0].nodes[0].provenance.agent.kind, 'unavailable');
});

test('agent_type and category tasks provide the agent their provenance advertises', () => {
  const task = normalizeTask({ id: 'st_agent_type', status: 'running', agent_type: 'quick' });
  assert.equal(task.agent, 'quick');
  assert.equal(task.provenance.agent.kind, 'derived');
  assert.equal(task.provenance.agent.from, 'agent_type');

  const categoryTask = normalizeTask({ id: 'st_category', status: 'running', category: 'deep-high' });
  assert.equal(categoryTask.agent, 'deep-high');
  assert.equal(categoryTask.category, 'deep-high');
  assert.equal(categoryTask.provenance.agent.kind, 'derived');
  assert.equal(categoryTask.provenance.agent.from, 'category');

  const blankFallback = normalizeTask({
    id: 'st_blank_agent', status: 'running', agent: ' \t ', agent_type: '  reviewer\tone ', category: 'quick',
  });
  assert.equal(blankFallback.agent, 'reviewer one');
  assert.equal(blankFallback.provenance.agent.kind, 'derived');
  assert.equal(blankFallback.provenance.agent.from, 'agent_type');

  const categoryFallback = normalizeTask({ id: 'st_blank_category', status: 'running', agent: '   ', category: ' Cafe\u0301\tOne ' });
  assert.equal(categoryFallback.agent, 'Café One');
  assert.equal(categoryFallback.provenance.agent.kind, 'derived');
  assert.equal(categoryFallback.provenance.agent.from, 'category');

  const recorded = normalizeTask({ id: 'st_agent', status: 'running', agent: ' main ', agent_type: 'quick', category: 'deep' });
  assert.equal(recorded.agent, 'main');
  assert.equal(recorded.provenance.agent.kind, 'recorded');
  assert.equal(recorded.provenance.agent.from, 'agent');

  const snapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true,
    runs: [{ id: 'r', status: 'running', nodes: [{ id: 'n', state: 'running', taskId: 'st_agent_type' }], edges: [] }],
    tasks: [{ id: 'st_agent_type', status: 'running', agent_type: 'quick' }],
  });
  const node = snapshot.runs[0].nodes[0];
  assert.equal(node.agent, 'quick');
  assert.equal(node.provenance.agent.kind, 'derived');
  assert.equal(node.provenance.agent.from, 'agent_type');
});

test('run nodes follow source, task, category and route agent precedence', () => {
  const snapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true,
    runs: [{ id: 'r', status: 'running', nodes: [
      { id: 'source-agent', state: 'running', agent: '  main  ', agent_type: 'typed', category: 'src', taskId: 'st_cat' },
      { id: 'source-type', state: 'running', agent: '   ', agent_type: '  typed\tone ', category: 'src', taskId: 'st_cat' },
      { id: 'task-evidence', state: 'running', category: 'src', taskId: 'st_typed' },
      { id: 'source-category', state: 'running', category: ' src-cat ', route: { category: 'route-cat' }, taskId: 'st_cat' },
      { id: 'route-category', state: 'running', route: { category: ' route-cat ' }, taskId: 'st_cat' },
      { id: 'task-category', state: 'running', taskId: 'st_cat' },
      { id: 'no-evidence', state: 'running' },
    ], edges: [] }],
    tasks: [
      { id: 'st_cat', status: 'running', category: 'task-cat' },
      { id: 'st_typed', status: 'running', agent_type: 'task-type' },
    ],
  });
  const nodes = Object.fromEntries(snapshot.runs[0].nodes.map(node => [node.id, node]));
  assert.equal(nodes['source-agent'].agent, 'main');
  assert.equal(nodes['source-agent'].provenance.agent.kind, 'recorded');
  assert.equal(nodes['source-agent'].provenance.agent.from, 'agent');
  assert.equal(nodes['source-type'].agent, 'typed one');
  assert.equal(nodes['source-type'].provenance.agent.kind, 'derived');
  assert.equal(nodes['source-type'].provenance.agent.from, 'agent_type');
  assert.equal(nodes['task-evidence'].agent, 'task-type');
  assert.equal(nodes['task-evidence'].provenance.agent.kind, 'derived');
  assert.equal(nodes['task-evidence'].provenance.agent.from, 'agent_type');
  assert.equal(nodes['source-category'].agent, 'src-cat');
  assert.equal(nodes['source-category'].provenance.agent.from, 'category');
  assert.equal(nodes['route-category'].agent, 'route-cat');
  assert.equal(nodes['route-category'].provenance.agent.from, 'category');
  assert.equal(nodes['task-category'].agent, 'task-cat');
  assert.equal(nodes['task-category'].provenance.agent.from, 'category');
  assert.equal(nodes['no-evidence'].agent, undefined);
  assert.equal(nodes['no-evidence'].provenance.agent.kind, 'unavailable');
});

test('host category fixture derives every agent name without host-local state', () => {
  const records = JSON.parse(readFileSync(new URL('./fixtures/host-category-records.json', import.meta.url), 'utf8'));
  assert.equal(records.length, 120);
  assert.equal(records.filter(record => 'agent' in record).length, 0);
  const typed = records.filter(record => record.agent_type !== undefined && record.category === undefined);
  const categorized = records.filter(record => record.category !== undefined && record.agent_type === undefined);
  assert.equal(typed.length, 36);
  assert.equal(categorized.length, 84);
  assert.equal(records.filter(record => record.spawn_spec && typeof record.spawn_spec === 'object').length, 120);

  const tasks = records.map(normalizeOmOTask);
  assert.equal(tasks.filter(Boolean).length, 120);
  assert.equal(tasks.filter(task => task.agent).length, 120);
  assert.equal(tasks.filter(task => task.provenance.agent.kind === 'derived').length, 120);
  for (const [index, record] of records.entries()) {
    const task = tasks[index];
    if (record.agent_type !== undefined) {
      assert.equal(task.agent, record.agent_type);
      assert.equal(task.provenance.agent.from, 'agent_type');
    } else {
      assert.equal(task.agent, record.category);
      assert.equal(task.category, record.category);
      assert.equal(task.provenance.agent.from, 'category');
    }
    assert.notEqual(task.agent, 'Unassigned');
  }

  const categoryOnly = normalizeOmOTask({ task_id: 'st_host_category', status: 'running', category: 'quick' });
  assert.equal(categoryOnly.agent, 'quick');
  assert.equal(categoryOnly.category, 'quick');
  assert.equal(categoryOnly.provenance.agent.kind, 'derived');
  assert.equal(categoryOnly.provenance.agent.from, 'category');
});

test('legacy reply truncation is explicit without producer byte metadata', () => {
  const task = normalizeTask({ id: 'st_reply_cut', status: 'completed', reply: 'x'.repeat(2000) });
  assert.equal(task.reply.length, 1200);
  assert.equal('replyBytes' in task, false);
  assert.equal(task.replyTruncated, true);
  assert.equal(task.provenance.reply.truncated, true);

  const short = normalizeTask({ id: 'st_reply_short', status: 'completed', reply: 'short reply' });
  assert.equal('replyTruncated' in short, false);

  const excerpt = normalizeTask({ id: 'st_reply_excerpt', status: 'completed', reply: 'excerpt', replyBytes: 5000 });
  assert.equal(excerpt.replyTruncated, true);
});

test('unknown task statuses stay explicit instead of queuing as pending', () => {
  const task = normalizeTask({ id: 'st_status', status: 'succeeded', progress: 'done' });
  assert.equal(task.status, 'unknown');
  assert.equal(task.progress, 'done');
  assert.equal(task.provenance.state.kind, 'derived');

  const parent = normalizeTask({
    id: 'st_parent', status: 'running',
    children: [{ id: 'st_child', status: 'succeeded' }],
  });
  assert.equal(parent.children[0].status, 'unknown');

  const snapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, runs: [],
    tasks: [{ id: 'st_status', status: 'timeout' }, { id: 'st_pending', status: 'pending' }],
  });
  assert.equal(snapshot.tasks[0].status, 'unknown');
  assert.equal(snapshot.tasks[1].status, 'pending');
});

test('unknown child statuses render a localized label with safe fallbacks', () => {
  const child = normalizeChild({ id: 'st_child', status: 'succeeded' });
  assert.equal(child.status, 'unknown');

  const en = statusLabel('en', child.status);
  const zh = statusLabel('zh', child.status);
  assert.equal(en, messages.en.status_unknown);
  assert.equal(en.toLowerCase(), 'unknown');
  assert.equal(zh, '未知');
  for (const label of [en, en.toUpperCase(), zh]) {
    assert.doesNotMatch(label, /STATUS_UNKNOWN/i);
  }

  const palette = paletteFor('dark');
  assert.equal(statusColor(palette, child.status), palette.dim);
  assert.equal(statusIcon(child.status), '?');

  assert.equal(statusLabel('en', 'running'), 'Running');
  assert.equal(statusLabel('zh', 'running'), '运行中');
  assert.equal(statusColor(palette, 'failed'), palette.failed);
  assert.equal(statusIcon('failed'), '×');
});

test('a run drops malformed nodes and edges but keeps valid work with warnings', () => {
  const run = normalizeRun({
    id: 'partial', createdAt: '2026-11-10T00:00:00Z',
    nodes: [
      { id: 'ok', state: 'completed' },
      { id: 'bad', state: 'succeeded' },
      { id: 'ok', state: 'running' },
      { state: 'completed' },
      { id: 'self', state: 'pending' },
    ],
    edges: [
      { from: 'ok', to: 'self' },
      { from: 'ok', to: 'bad' },
      { from: 'self', to: 'self' },
    ],
  });
  assert.deepEqual(run.nodes.map(node => node.id), ['ok', 'self']);
  assert.deepEqual(run.edges, [{ from: 'ok', to: 'self' }]);
  assert.equal(run.warningCount, 5);
  assert.deepEqual(run.warnings.map(warning => warning.reason),
    ['unknown-state', 'duplicate-id', 'missing-id', 'unknown-node', 'self-edge']);
  assert.equal(run.warnings[0].state, 'succeeded');
  assert.equal(run.status, 'pending');

  const snapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true,
    runs: [{
      id: 'r', status: 'completed',
      nodes: [{ id: 'only', state: 'completed' }, { id: 'bad', state: 'bogus' }], edges: [],
    }],
    tasks: [],
  });
  assert.equal(snapshot.runs.length, 1);
  assert.equal(snapshot.runs[0].nodes.length, 1);
  assert.equal(snapshot.runs[0].warningCount, 1);
});

test('interrupted work does not derive a completed run status', () => {
  assert.equal(deriveRunStatus([{ state: 'interrupted' }]), 'interrupted');
  assert.equal(deriveRunStatus([{ state: 'interrupted' }, { state: 'completed' }]), 'interrupted');
  assert.equal(deriveRunStatus([{ state: 'completed' }, { state: 'skipped' }]), 'completed');
  assert.equal(deriveRunStatus([{ state: 'cancelled' }, { state: 'skipped' }]), 'cancelled');
  assert.equal(deriveRunStatus([{ state: 'completed' }, { state: 'cancelled' }]), 'cancelled');
  assert.equal(deriveRunStatus([{ state: 'interrupted' }, { state: 'running' }]), 'running');
  assert.equal(deriveRunStatus([]), 'pending');

  const run = normalizeRun({ id: 'r', nodes: [{ id: 'n', state: 'interrupted' }], edges: [] });
  assert.equal(run.status, 'interrupted');
  assert.equal(run.provenance.state.from, 'nodes');
});

test('saved captures do not invent a generatedAt from the viewer clock', () => {
  const saved = normalizeSnapshot({
    version: 3, mode: 'saved', connected: true, runs: [],
    tasks: [{ id: 'st_running', status: 'running', startedAt: '2026-11-01T00:00:00.000Z' }],
  });
  assert.equal(saved.generatedAt, undefined);
  const task = saved.tasks[0];
  const later = Date.parse('2026-11-10T00:00:00.000Z');
  assert.equal(elapsedMs(task, { now: later, connected: saved.connected, updatedAt: saved.generatedAt }), null);
  assert.equal(elapsedLabel(task, { now: later, connected: saved.connected, updatedAt: saved.generatedAt }), '—');

  const captured = normalizeSnapshot({
    version: 3, mode: 'saved', connected: true,
    provenance: { capturedAt: '2026-11-02T00:00:00.000Z' }, runs: [],
    tasks: [{ id: 'st_captured', status: 'running', startedAt: '2026-11-01T00:00:00.000Z' }],
  });
  assert.equal(captured.generatedAt, '2026-11-02T00:00:00.000Z');
  assert.equal(elapsedMs(captured.tasks[0], { connected: false, updatedAt: captured.generatedAt }), 86_400_000);

  const live = normalizeSnapshot({ version: 3, mode: 'live', connected: true, runs: [] });
  assert.ok(Number.isFinite(Date.parse(live.generatedAt)));
});

test('bounded text and replies never split a grapheme', () => {
  const task = normalizeTask({
    id: 'st_unicode', status: 'completed',
    description: `${'a'.repeat(239)}😀z`,
    thinking: `${'b'.repeat(1199)}😀z`,
    reply: `${'c'.repeat(1199)}😀z`,
  });
  assert.equal(task.description, 'a'.repeat(239));
  assert.equal(task.thinking, 'b'.repeat(1199));
  assert.equal(task.reply, 'c'.repeat(1199));
  assert.equal(task.replyTruncated, true);

  const cluster = normalizeTask({
    id: 'st_cluster', status: 'completed',
    description: `${'x'.repeat(239)}e\u0301z`,
  });
  assert.equal(cluster.description, 'x'.repeat(239));
  for (const value of [task.description, task.thinking, task.reply, cluster.description]) {
    assert.doesNotMatch(value, /\p{Cs}/u);
  }
});

test('nodes without an attempt field report the first attempt', () => {
  const run = normalizeRun({
    id: 'attempts',
    nodes: [
      { id: 'missing', state: 'failed' },
      { id: 'zero', state: 'failed', attempt: 0 },
      { id: 'third', state: 'failed', attempt: 3 },
    ],
    edges: [],
  });
  assert.deepEqual(run.nodes.map(node => node.attempt), [1, 0, 3]);
});

test('a boolean legacy demo flag cannot be trusted as recorded data', () => {
  const legacy = normalizeSnapshot({
    version: 2, connected: true, demo: true, runs: [],
    tasks: [{ id: 'st_legacy_demo', status: 'running', percent: 10 }],
  });
  assert.equal(legacy.mode, 'live');
  assert.equal(legacy.provenance.origin, 'legacy-snapshot');
  assert.equal(legacy.tasks[0].provenance.percent.kind, 'unknown');

  const objectDemo = normalizeSnapshot({
    version: 3, connected: true, demo: { cycle: 1 }, runs: [],
    tasks: [{ id: 'st_demo', status: 'running', percent: 10 }],
  });
  assert.equal(objectDemo.mode, 'demo');
  assert.equal(objectDemo.tasks[0].provenance.percent.kind, 'simulated');

  const live = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, runs: [],
    tasks: [{ id: 'st_live', status: 'running', percent: 10 }],
  });
  assert.equal(live.tasks[0].provenance.percent.kind, 'recorded');
});

test('task and node turn counts fall back to live progress and run_stats', () => {
  const live = normalizeTask({
    id: 'st_turns_live', status: 'running', live_progress: { turns: 4, tool_calls: 6 },
  });
  assert.equal(live.turns, 4);
  assert.equal(live.toolCalls, 6);

  const stats = normalizeTask({
    id: 'st_turns_stats', status: 'completed', run_stats: { turns: 9, tool_calls: 3 },
  });
  assert.equal(stats.turns, 9);
  assert.equal(stats.toolCalls, 3);

  const explicit = normalizeTask({
    id: 'st_turns_explicit', status: 'running', turns: 7, toolCalls: 8,
    live_progress: { turns: 4, tool_calls: 6 }, run_stats: { turns: 9, tool_calls: 3 },
  });
  assert.equal(explicit.turns, 7);
  assert.equal(explicit.toolCalls, 8);

  const node = normalizeRun({
    id: 'turns-run', status: 'running',
    nodes: [{ id: 'live', state: 'running', live_progress: { turns: 2, tool_calls: 5 } }],
    edges: [],
  }).nodes[0];
  assert.equal(node.turns, 2);
  assert.equal(node.toolCalls, 5);

  const linked = normalizeSnapshot({
    sessionId: 's', runs: [{
      id: 'linked-run', status: 'running',
      nodes: [{ id: 'node', state: 'running', taskId: 'st_task_stats' }], edges: [],
    }],
    tasks: [{ id: 'st_task_stats', status: 'running', run_stats: { turns: 11, tool_calls: 12 } }],
  }).runs[0].nodes[0];
  assert.equal(linked.turns, 11);
  assert.equal(linked.toolCalls, 12);
});

test('standalone tasks use the canonical navigation comparator', () => {
  const tasks = [
    { id: 'st_b', status: 'pending', description: 'alpha' },
    { id: 'st_a', status: 'pending', description: 'alpha' },
    { id: 'st_r', status: 'running', description: 'zeta' },
    { id: 'st_missing', status: 'pending' },
  ];
  const expected = ['st_r', 'st_a', 'st_b', 'st_missing'];
  assert.deepEqual([...tasks].sort(compareNavigationTasks).map(task => task.id), expected);

  const snapshot = normalizeSnapshot({ sessionId: 's', runs: [], tasks });
  assert.deepEqual(standaloneTasks(snapshot).map(task => task.id), expected);
});

test('run ordering and empty-run statistics are stable', () => {
  const runs = [
    { id: 'completed', status: 'completed', createdAt: '2026-11-10T03:00:00Z', nodes: [] },
    { id: 'failed', status: 'failed', createdAt: '2026-11-10T02:00:00Z', nodes: [] },
    { id: 'active', status: 'running', createdAt: '2026-11-10T01:00:00Z', nodes: [] },
  ];
  assert.deepEqual(orderRuns(runs).map(run => run.id), ['active', 'failed', 'completed']);

  const stats = runStats({ nodes: [] });
  assert.equal(stats.total, 0);
  assert.equal(stats.percent, undefined);
  assert.equal(stats.percentKnown, false);
  assert.equal(stats.done, 0);
  assert.equal(stats.finished, 0);
  assert.deepEqual(stats.counts, {
    running: 0, completed: 0, failed: 0, blocked: 0, paused: 0, suspended: 0, pending: 0,
    scheduled: 0, cancelled: 0, skipped: 0, error: 0, interrupted: 0, lost: 0,
  });
});

test('run statistics keep completed progress apart from terminal and triage counts', () => {
  const run = {
    nodes: [
      { id: 'done', state: 'completed', percent: 100 },
      { id: 'skip', state: 'skipped' },
      { id: 'cancel', state: 'cancelled' },
      { id: 'err', state: 'error' },
      { id: 'lost', state: 'lost' },
      { id: 'fail', state: 'failed' },
      { id: 'pause', state: 'paused' },
      { id: 'block', state: 'blocked' },
      { id: 'stop', state: 'interrupted' },
      { id: 'live', state: 'running', percent: 40 },
    ],
  };
  const stats = runStats(run);
  assert.equal(stats.total, 10);
  assert.equal(stats.done, 1, 'done is completed-only progress');
  assert.equal(stats.finished, 7, 'finished counts every terminal state');
  assert.equal(stats.counts.completed, 1);
  assert.equal(stats.counts.failed, 3, 'failed, error, and lost share the failure bucket');
  assert.equal(stats.counts.blocked, 2, 'blocked and paused share the blocked bucket');
  assert.equal(stats.counts.error, 1);
  assert.equal(stats.counts.lost, 1);
  assert.equal(stats.counts.paused, 1);
  assert.equal(stats.counts.cancelled, 1);
  assert.equal(stats.counts.skipped, 1);
  assert.equal(stats.counts.interrupted, 1);
  assert.equal(stats.percentKnown, false);
  assert.equal(stats.percent, undefined);
});

test('failure predicates cover every status and undefined distinctly', () => {
  const statuses = [...new Set([...STATUSES, ...['skipped']])];
  for (const state of [...statuses, undefined]) {
    assert.equal(isFailedState(state), FAILED_STATES.has(state), state ?? 'undefined');
    assert.equal(isUnsuccessfulState(state), UNSUCCESSFUL_STATES.has(state), state ?? 'undefined');
  }
  assert.equal(isFailedState('cancelled'), false);
  assert.equal(isFailedState('interrupted'), false);
  assert.equal(isFailedState('blocked'), false);
  assert.equal(isFailedState('paused'), false);
  assert.equal(isUnsuccessfulState('paused'), false);
  assert.deepEqual([...UNSUCCESSFUL_STATES], ['failed', 'error', 'cancelled', 'lost', 'interrupted', 'blocked']);
});

test('stats triage buckets preserve failed, blocked, and finished semantics', () => {
  const stats = runStats({ nodes: [
    { id: 'failed', state: 'failed' },
    { id: 'cancelled', state: 'cancelled' },
    { id: 'blocked', state: 'blocked' },
    { id: 'paused', state: 'paused' },
    { id: 'completed-a', state: 'completed' },
    { id: 'completed-b', state: 'completed' },
  ] });
  assert.equal(stats.counts.failed, 1);
  assert.equal(stats.counts.blocked, 2);
  assert.equal(stats.finished, 4);
});

test('a run with only terminal states reports finished as the whole total', () => {
  const run = {
    nodes: [
      { id: 'done', state: 'completed' },
      { id: 'skip', state: 'skipped' },
      { id: 'cancel', state: 'cancelled' },
      { id: 'err', state: 'error' },
      { id: 'lost', state: 'lost' },
    ],
  };
  const stats = runStats(run);
  assert.equal(stats.done, 1);
  assert.equal(stats.finished, stats.total);
  assert.equal(stats.counts.failed, 2);
  assert.equal(stats.counts.blocked, 0);
});

test('an empty run reports percent unavailable instead of deriving from no nodes', () => {
  const run = normalizeRun({ id: 'empty', status: 'pending', nodes: [], edges: [] });
  assert.equal(run.provenance.percent.kind, 'unavailable');
  assert.equal('from' in run.provenance.percent, false);
  const stats = runStats(run);
  assert.equal(stats.percent, undefined);
  assert.equal(stats.percentKnown, false);
  assert.equal(stats.done, 0);
  assert.equal(stats.finished, 0);
});

test('provable reply and output truncation cannot be masked by explicit false', () => {
  const reply = normalizeTask({
    id: 'st_reply_mask', status: 'completed', reply: 'x'.repeat(2000), replyTruncated: false,
  });
  assert.equal(reply.reply.length, 1200);
  assert.equal(reply.replyTruncated, true);
  assert.equal(reply.provenance.reply.truncated, true);

  const replyBytes = normalizeTask({
    id: 'st_reply_bytes_mask', status: 'completed', reply: 'excerpt', replyBytes: 5000, replyTruncated: false,
  });
  assert.equal(replyBytes.replyTruncated, true);

  const node = normalizeRun({
    id: 'output-mask', status: 'completed',
    nodes: [{ id: 'n', state: 'completed', output: 'short', outputBytes: 5000, outputTruncated: false }],
    edges: [],
  }).nodes[0];
  assert.equal(node.outputTruncated, true);

  const complete = normalizeRun({
    id: 'output-complete', status: 'completed',
    nodes: [{ id: 'n', state: 'completed', output: 'short', outputTruncated: false }],
    edges: [],
  }).nodes[0];
  assert.equal(complete.outputTruncated, false);
});

test('normalized snapshot forces provable output and reply truncation over explicit false', () => {
  const snapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true,
    runs: [{
      id: 'r', status: 'completed',
      nodes: [
        { id: 'long-line', state: 'completed', output: 'y'.repeat(2000), outputTruncated: false },
        {
          id: 'many-lines', state: 'completed', outputTruncated: false,
          output: Array.from({ length: 10 }, (_, index) => `line ${index}`).join('\n'),
        },
        { id: 'node-reply', state: 'completed', reply: 'r'.repeat(2000), replyTruncated: false },
        { id: 'task-reply', state: 'completed', taskId: 't', output: 'short', outputTruncated: false },
      ],
      edges: [],
    }],
    tasks: [{ id: 't', status: 'completed', reply: 'x'.repeat(2000), replyTruncated: false }],
  });
  const [longLine, manyLines, nodeReply, taskReply] = snapshot.runs[0].nodes;
  assert.equal(longLine.outputTruncated, true);
  assert.equal(longLine.recentEvents.length, 1);
  assert.equal(longLine.recentEvents[0].length, 240);
  assert.equal(manyLines.outputTruncated, true);
  assert.deepEqual(manyLines.recentEvents, Array.from({ length: 8 }, (_, index) => `line ${index + 2}`));
  assert.equal(nodeReply.reply.length, 1200);
  assert.equal(nodeReply.replyTruncated, true);
  assert.equal(nodeReply.provenance.reply.truncated, true);
  assert.equal(taskReply.reply.length, 1200);
  assert.equal(taskReply.replyTruncated, true);
  assert.equal(taskReply.provenance.reply.truncated, true);
  assert.equal(taskReply.outputTruncated, false);
  assert.equal(snapshot.tasks[0].replyTruncated, true);
  assert.equal(snapshot.tasks[0].provenance.reply.truncated, true);

  const complete = normalizeSnapshot({
    version: 3, mode: 'live', connected: true,
    runs: [{
      id: 'complete', status: 'completed',
      nodes: [{ id: 'n', state: 'completed', output: 'y'.repeat(240), outputTruncated: false }],
      edges: [],
    }],
    tasks: [{ id: 'short', status: 'completed', reply: 'short excerpt', replyTruncated: false }],
  });
  assert.equal(complete.runs[0].nodes[0].outputTruncated, false);
  assert.equal(complete.tasks[0].replyTruncated, false);
});

test('average token rate accepts numeric epoch timestamps', () => {
  const started = Date.parse('2026-11-10T00:00:00.000Z');
  const task = normalizeTask({
    id: 'st_numeric_rate', status: 'completed', tokensOut: 100,
    startedAt: started, completedAt: started + 10_000,
  });
  assert.deepEqual(task.tokenRate, [10]);
  assert.equal(task.tokenRateKind, 'average');

  const snake = normalizeTask({
    id: 'st_numeric_rate_snake', status: 'completed', tokens_out: 50,
    started_at: started, completed_at: started + 5_000,
  });
  assert.deepEqual(snake.tokenRate, [10]);
  assert.equal(snake.tokenRateKind, 'average');
});

test('error kind uses one precedence chain even without an error message', () => {
  const messageLess = normalizeTask({ id: 'st_error_kind_only', status: 'failed', error: { kind: 'timeout' } });
  assert.equal(messageLess.error, undefined);
  assert.equal(messageLess.errorKind, 'timeout');

  const lastError = normalizeRun({
    id: 'last-error-kind', status: 'failed',
    nodes: [{ id: 'n', state: 'failed', last_error: { kind: 'provider_error' } }],
    edges: [],
  }).nodes[0];
  assert.equal(lastError.error, undefined);
  assert.equal(lastError.errorKind, 'provider_error');

  const explicit = normalizeTask({
    id: 'st_error_kind_precedence', status: 'failed',
    error: { message: 'boom', kind: 'low' }, last_error: { kind: 'low-last' },
    failure_kind: 'tool_error', errorKind: 'explicit_kind',
  });
  assert.equal(explicit.error, 'boom');
  assert.equal(explicit.errorKind, 'explicit_kind');
});

test('edge endpoints normalize before node, self-edge, and dedupe checks', () => {
  const run = normalizeRun({
    id: 'normalized-edges', status: 'pending',
    nodes: [
      { id: ' alpha ', state: 'pending' },
      { id: ' beta ', state: 'pending' },
    ],
    edges: [
      { from: ' alpha ', to: ' beta ' },
      { from: 'alpha', to: 'beta' },
      { from: ' alpha ', to: ' alpha ' },
      { from: ' alpha ', to: ' ghost ' },
    ],
  });
  assert.deepEqual(run.nodes.map(node => node.id), ['alpha', 'beta']);
  assert.deepEqual(run.edges, [{ from: 'alpha', to: 'beta' }]);
  assert.deepEqual(run.warnings, [
    { code: 'edge-dropped', from: 'alpha', to: 'alpha', reason: 'self-edge' },
    { code: 'edge-dropped', from: 'alpha', to: 'ghost', reason: 'unknown-node' },
  ]);
});

test('duplicate snapshot task ids keep the first task and warn deterministically', () => {
  const snapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'duplicate-tasks',
    runs: [{
      id: 'r', status: 'running',
      nodes: [{ id: 'n', state: 'running', taskId: 'st_dup' }],
      edges: [],
    }],
    tasks: [
      { id: 'st_dup', description: 'first', status: 'running', agent: 'first-agent' },
      { id: 'st_dup', description: 'second', status: 'running', agent: 'second-agent' },
      { id: ' st_dup ', description: 'third', status: 'running' },
      { id: 'st_other', description: 'other', status: 'pending' },
    ],
  });
  assert.deepEqual(snapshot.tasks.map(task => task.id), ['st_dup', 'st_other']);
  assert.equal(snapshot.tasks[0].description, 'first');
  assert.equal(snapshot.runs[0].nodes[0].task.description, 'first');
  assert.equal(snapshot.warningCount, 2);
  assert.deepEqual(snapshot.warnings, [
    { code: 'task-dropped', taskId: 'st_dup', reason: 'duplicate-id' },
    { code: 'task-dropped', taskId: 'st_dup', reason: 'duplicate-id' },
  ]);
});

test('parked host tasks derive suspended status, provenance, and frozen elapsed', () => {
  const parked = normalizeTask({
    task_id: 'st_parked', description: 'Advisory edge-case analysis', status: 'running',
    residency_state: 'persisted_only', suspension_reason: 'session_quit',
    started_at: '2026-12-21T06:33:43.723Z', updated_at: '2026-12-21T06:33:45.417Z',
  }, { host: true });
  assert.equal(parked.status, 'suspended');
  assert.equal(parked.residencyState, 'persisted_only');
  assert.equal(parked.suspensionReason, 'session_quit');
  assert.deepEqual(parked.provenance.state, { kind: 'derived', from: 'suspension_reason' });
  assert.equal(elapsedMs(parked, {
    now: Date.parse('2026-12-22T10:00:00.000Z'), updatedAt: parked.updatedAt,
  }), 1694);

  // A non-resident residency alone marks the task dormant even without a reason.
  const residencyOnly = normalizeTask({
    id: 'st_parked_residency', status: 'running', residency_state: 'persisted_only',
  });
  assert.equal(residencyOnly.status, 'suspended');
  assert.equal(residencyOnly.suspensionReason, undefined);
  assert.deepEqual(residencyOnly.provenance.state, { kind: 'derived', from: 'residency_state' });

  // Resident running stays recorded; terminal and operator-paused states win.
  const live = normalizeTask({ id: 'st_live', status: 'running', residency_state: 'resident' });
  assert.equal(live.status, 'running');
  assert.deepEqual(live.provenance.state, { kind: 'recorded', from: 'status' });
  const done = normalizeTask({
    id: 'st_done', status: 'completed', residency_state: 'persisted_only', suspension_reason: 'session_quit',
  });
  assert.equal(done.status, 'completed');
  assert.equal(done.suspensionReason, undefined);
  assert.equal(normalizeTask({ id: 'st_paused', status: 'paused', suspension_reason: 'session_quit' }).status, 'paused');

  // Re-normalizing a persisted suspended snapshot stays suspended.
  const roundTrip = normalizeTask({ ...parked, id: parked.id });
  assert.equal(roundTrip.status, 'suspended');
  assert.equal(roundTrip.suspensionReason, 'session_quit');

  assert.equal(deriveRunStatus([{ state: 'suspended' }]), 'suspended');
  assert.equal(deriveRunStatus([{ state: 'suspended' }, { state: 'running' }]), 'running');
  assert.equal(deriveRunStatus([{ state: 'suspended' }, { state: 'blocked' }]), 'blocked');
  assert.equal(deriveRunStatus([{ state: 'suspended' }, { state: 'paused' }]), 'suspended');
  assert.equal(statusLabel('zh', 'suspended'), '已挂起');
  assert.equal(statusLabel('en', 'suspended'), 'Suspended');
  assert.equal(statusIcon('suspended'), '‖');
  assert.equal(statusColor(paletteFor('dark'), 'suspended'), paletteFor('dark').paused);
});
