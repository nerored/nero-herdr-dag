import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_RECORD_BYTES, SNAPSHOT_LIMITS } from '../src/limits.mjs';
import { normalizeOmOTask, resolveTaskStateDirs, TaskData } from '../src/task-data.mjs';
import { normalizeSnapshot, normalizeTask } from '../src/model.mjs';
import { graphemeSlice, segments } from '../src/text.mjs';
import { writeJson } from '../src/storage.mjs';

const sessionId = 'session-1';

function descriptor(root, origin, label) {
  return { root, origin, label };
}

async function tempStore(t, prefix) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function record(id, overrides = {}) {
  return {
    task_id: id,
    parent_session_id: sessionId,
    description: id,
    status: 'completed',
    updated_at: '2026-11-10T00:00:00.000Z',
    task_seq: 0,
    ...overrides,
  };
}

async function seed(root, records) {
  await mkdir(join(root, 'tasks'), { recursive: true });
  for (const [name, raw] of Object.entries(records)) {
    const path = join(root, 'tasks', name);
    if (typeof raw === 'string') await writeFile(path, raw);
    else await writeJson(path, raw);
  }
}

// Shape emitted by omo-task.js f(): it spreads C3(e, true), which omits
// task_seq from the persisted record, then attaches the live run-stats
// snapshot and live_progress while the task is pending or running.
const liveUpdatedAt = '2026-11-10T08:33:33.772Z';

function liveTaskPayload(id, { updatedAt = liveUpdatedAt, stats = {}, progress = {} } = {}) {
  return {
    parent_session_id: sessionId,
    tasks: [{
      task_id: id,
      status: 'running',
      task_summary: 'live metrics probe',
      name: 'live metrics probe',
      category: 'quick',
      execution_mode: 'in-process',
      model: 'omni',
      run_stats: {
        runtime_ms: 36000, turns: 2, tool_calls: 5,
        input_tokens: 6789, output_tokens: 2345,
        cache_read_tokens: 120000, total_tokens: 129134,
        tokens_per_second: 211, token_status: 'partial', cost_status: 'reported',
        ...stats,
      },
      effective_model: 'omni',
      description: 'live metrics probe',
      agent_type: 'implementer',
      residency_state: 'resident',
      depth: 1,
      created_at: updatedAt,
      updated_at: updatedAt,
      live_progress: {
        activity: 'tool: eval', started_at: updatedAt, current_tool: 'eval',
        last_assistant_line: 'sampling the snapshot', turns: 2, tool_calls: 5,
        total_tokens: 129134, output_tokens: 2345, tokens_per_second: 211,
        ...progress,
      },
    }],
  };
}

async function storeFingerprint(root) {
  const directory = join(root, 'tasks');
  const files = (await readdir(directory)).sort();
  const entries = [];
  for (const file of files) {
    const info = await stat(join(directory, file));
    entries.push([file, info.mtimeMs, await readFile(join(directory, file), 'utf8')]);
  }
  return entries;
}

test('OmO run_stats token usage maps to task input and output tokens', () => {
  const task = normalizeOmOTask({
    task_id: 'st_token_stats',
    status: 'completed',
    run_stats: {
      input_tokens: 45231,
      output_tokens: 19512,
      cache_read_tokens: 1065600,
      total_tokens: 1130343,
      tokens_per_second: 225,
    },
  });
  assert.equal(task.tokensIn, 45231);
  assert.equal(task.tokensOut, 19512);
  assert.deepEqual(task.tokenRate, [225]);
});

test('explicit task token fields take precedence over run_stats', () => {
  const task = normalizeOmOTask({
    task_id: 'st_token_direct',
    tokens_in: 9,
    tokens_out: 4,
    run_stats: { input_tokens: 100, output_tokens: 50 },
  });
  assert.equal(task.tokensIn, 9);
  assert.equal(task.tokensOut, 4);
});

test('zero token-rate samples are preserved', () => {
  assert.deepEqual(normalizeOmOTask({ task_id: 'st_zero_rate', tokenRate: [0] }).tokenRate, [0]);
});

test('task text trims surrounding whitespace after cleaning', () => {
  const task = normalizeOmOTask({ task_id: 'st_trim', status: 'running', description: '  a  ' });
  assert.equal(task.description, 'a');
  const summary = normalizeOmOTask({ task_id: 'st_trim_summary', status: 'running', task_summary: '\t padded \n' });
  assert.equal(summary.summary, 'padded');
  // Cleaned-to-whitespace text is absent, not a one-space string.
  const blank = normalizeOmOTask({ task_id: 'st_trim_blank', status: 'running', description: ' \u001b[31m\t ' });
  assert.equal('description' in blank, false);
});

test('task text truncation keeps whole graphemes at the 2000-unit default', () => {
  // clean() drops ZWJ as a zero-width character, so exercise the shared slice
  // directly at a real ZWJ boundary: 181 whole family clusters fit in 2000
  // UTF-16 units and the 182nd would split the cluster.
  const family = '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}\u200d\u{1F466}';
  const sliced = graphemeSlice(family.repeat(2000), 2000);
  assert.equal(sliced.isWellFormed(), true);
  assert.equal(sliced, family.repeat(181));

  // A keycap cluster is 3 UTF-16 units, so a plain code-unit cut would split it.
  const keycap = '1\uFE0F\u20E3';
  const task = normalizeOmOTask({ task_id: 'st_emoji_cluster', status: 'running', description: keycap.repeat(1000) });
  assert.equal(task.description, keycap.repeat(666));
  assert.equal(task.description.isWellFormed(), true);
  assert.equal(segments(task.description).length, 666);

  const surrogate = normalizeOmOTask({ task_id: 'st_emoji_surrogate', status: 'running', description: '\u{1F600}'.repeat(2000) });
  assert.equal(surrogate.description, '\u{1F600}'.repeat(1000));
  assert.equal(surrogate.description.isWellFormed(), true);

  // ASCII keeps the same 2000-character cap as before.
  const ascii = normalizeOmOTask({ task_id: 'st_ascii', status: 'running', description: 'x'.repeat(2001) });
  assert.equal(ascii.description.length, 2000);
});

test('agent identity derives from a category-only host record after agent_type and agent', () => {
  const categoryOnly = normalizeOmOTask({
    task_id: 'st_category_only', status: 'running', category: 'quick',
  });
  assert.equal(categoryOnly.agent, 'quick');
  assert.equal(categoryOnly.category, 'quick');
  assert.equal(categoryOnly.provenance.agent.kind, 'derived');
  assert.equal(categoryOnly.provenance.agent.from, 'category');

  const typed = normalizeOmOTask({
    task_id: 'st_agent_type', status: 'running', agent_type: 'explorer', category: 'quick',
  });
  assert.equal(typed.agent, 'explorer');
  assert.equal(typed.category, 'quick');
  assert.equal(typed.provenance.agent.from, 'agent_type');

  const recorded = normalizeOmOTask({
    task_id: 'st_agent_recorded', status: 'running', agent: 'implementer', category: 'quick',
  });
  assert.equal(recorded.agent, 'implementer');
  assert.equal(recorded.category, 'quick');
  assert.equal(recorded.provenance.agent.from, 'agent');
});

test('task error text maps from every host field', () => {
  const cases = [
    [{ error: { message: 'error object' } }, 'error object'],
    [{ error: 'error string' }, 'error string'],
    [{ error_message: 'message field' }, 'message field'],
    [{ failure_reason: 'failure field' }, 'failure field'],
    [{ last_error: 'last field' }, 'last field'],
    [{ error: { message: 'first' }, error_message: 'second' }, 'first'],
  ];
  for (const [shape, expected] of cases) {
    const task = normalizeOmOTask({ task_id: 'st_err', status: 'failed', ...shape });
    assert.equal(task.error, expected);
  }
});

test('final_response keeps a 1200-char excerpt with byte and truncation metadata', () => {
  const long = normalizeOmOTask({
    task_id: 'st_reply_long', status: 'completed', final_response: 'x'.repeat(3373),
  });
  assert.equal(long.reply.length, 1200);
  assert.equal(long.replyBytes, 3373);
  assert.equal(long.replyTruncated, true);
  assert.equal(long.replySource, 'final_response');

  const short = normalizeOmOTask({
    task_id: 'st_reply_short', status: 'completed', final_response: 'x'.repeat(900),
  });
  assert.equal(short.reply.length, 900);
  assert.equal(short.replyBytes, 900);
  assert.equal(short.replyTruncated, false);
  assert.equal(short.replySource, 'final_response');
});

test('run_stats.failed_turns maps to retries and failedTurns with provenance', () => {
  const task = normalizeOmOTask({
    task_id: 'st_retries', status: 'completed',
    run_stats: { turns: 108, failed_turns: 4, tool_calls: 144 },
  });
  assert.equal(task.failedTurns, 4);
  assert.equal(task.retries, 4);
  assert.equal(task.retriesSource, 'run_stats.failed_turns');
  assert.equal(task.provenance.retries.kind, 'recorded');
  assert.equal(task.provenance.retries.from, 'run_stats.failed_turns');

  const explicit = normalizeOmOTask({
    task_id: 'st_retries_direct', status: 'completed', retries: 2,
    run_stats: { turns: 10, failed_turns: 4 },
  });
  assert.equal(explicit.failedTurns, 4);
  assert.equal(explicit.retries, 2);
  assert.equal(explicit.retriesSource, 'task.retries');
  assert.equal(explicit.provenance.retries.kind, 'recorded');

  const explicitZero = normalizeOmOTask({ task_id: 'st_retries_explicit_zero', status: 'completed', retries: 0 });
  assert.equal(explicitZero.retries, 0);
  assert.equal(explicitZero.retriesSource, 'task.retries');
  assert.equal(explicitZero.provenance.retries.kind, 'recorded');

  const explicitFailedZero = normalizeOmOTask({ task_id: 'st_failed_zero', status: 'completed', failed_turns: 0 });
  assert.equal(explicitFailedZero.retries, 0);
  assert.equal(explicitFailedZero.retriesSource, 'task.failed_turns');
  assert.equal(explicitFailedZero.provenance.retries.kind, 'recorded');

  const recordedZero = normalizeOmOTask({
    task_id: 'st_stats_zero', status: 'completed', run_stats: { turns: 5, failed_turns: 0 },
  });
  assert.equal(recordedZero.retries, 0);
  assert.equal(recordedZero.retriesSource, 'run_stats.failed_turns');
  assert.equal(recordedZero.provenance.retries.kind, 'recorded');

  const zero = normalizeOmOTask({
    task_id: 'st_retries_zero', status: 'completed', run_stats: { turns: 5, tool_calls: 2 },
  });
  assert.equal(zero.failedTurns, 0);
  assert.equal(zero.retries, 0);
  assert.equal(zero.retriesSource, 'run_stats.turns');
  assert.equal(zero.provenance.retries.kind, 'derived');
  assert.equal(zero.provenance.retries.from, 'run_stats.turns');

  const unknown = normalizeOmOTask({ task_id: 'st_retries_unknown', status: 'completed' });
  assert.equal('failedTurns' in unknown, false);
  assert.equal('retries' in unknown, false);
  assert.equal('retriesSource' in unknown, false);
  assert.equal(unknown.provenance.retries.kind, 'unavailable');

  const partial = normalizeOmOTask({
    task_id: 'st_retries_partial', status: 'completed', run_stats: { tool_calls: 2 },
  });
  assert.equal('failedTurns' in partial, false);
  assert.equal('retries' in partial, false);
  assert.equal(partial.provenance.retries.kind, 'unavailable');
});

test('TaskData keeps inferred retry zeros derived through snapshot normalization', async t => {
  const root = await tempStore(t, 'dag-retry-provenance-');
  await seed(root, {
    'st_inferred.json': record('st_inferred', { run_stats: { turns: 5, tool_calls: 2 } }),
    'st_recorded.json': record('st_recorded', { run_stats: { turns: 5, failed_turns: 2 } }),
  });
  const data = new TaskData({
    sessionId, stateDirs: [descriptor(root, 'in-project', 'repo store')], notify: () => {},
  });
  const tasks = await data.refresh();
  const snapshot = normalizeSnapshot({ version: 3, sessionId, mode: 'live', connected: true, runs: [], tasks });
  const inferred = snapshot.tasks.find(task => task.id === 'st_inferred');
  const recorded = snapshot.tasks.find(task => task.id === 'st_recorded');
  assert.equal(inferred.retries, 0);
  assert.equal(inferred.provenance.retries.kind, 'derived');
  assert.equal(inferred.provenance.retries.from, 'run_stats.turns');
  assert.equal(recorded.retries, 2);
  assert.equal(recorded.provenance.retries.kind, 'recorded');
  assert.equal(recorded.provenance.retries.from, 'run_stats.failed_turns');
});

test('run_stats cache, total, cost, and cache hit rates map exactly', () => {
  const task = normalizeOmOTask({
    task_id: 'st_cache', status: 'completed',
    run_stats: {
      input_tokens: 461012, output_tokens: 86887,
      cache_read_tokens: 22320128, cache_write_tokens: 1024, total_tokens: 22868027,
      cost_usd: 0.188244384, cache_hit_rate_run: 0.9797634358947797,
      cache_hit_rate_last: 0.9983720787227777, cost_status: 'reported',
    },
  });
  assert.equal(task.tokensIn, 461012);
  assert.equal(task.tokensOut, 86887);
  assert.equal(task.cacheReadTokens, 22320128);
  assert.equal(task.cacheWriteTokens, 1024);
  assert.equal(task.totalTokens, 22868027);
  assert.equal(task.costUsd, 0.188244384);
  assert.equal(task.cacheHitRate, 0.9797634358947797);
  assert.equal(task.cacheHitRateLast, 0.9983720787227777);
  assert.equal(task.costStatus, 'reported');

  const direct = normalizeOmOTask({
    task_id: 'st_cache_direct', status: 'completed',
    cache_read_tokens: 5, cache_write_tokens: 6, total_tokens: 7, cost_usd: 0.5,
    cache_hit_rate_run: 0.1,
    run_stats: {
      cache_read_tokens: 100, cache_write_tokens: 200, total_tokens: 300, cost_usd: 0.9,
      cache_hit_rate_run: 0.9,
    },
  });
  assert.equal(direct.cacheReadTokens, 5);
  assert.equal(direct.cacheWriteTokens, 6);
  assert.equal(direct.totalTokens, 7);
  assert.equal(direct.costUsd, 0.5);
  assert.equal(direct.cacheHitRate, 0.1);
});

test('failure_kind and the error source field are preserved', () => {
  const task = normalizeOmOTask({
    task_id: 'st_failure', status: 'failed', error_message: 'upstream failed', failure_kind: 'provider_error',
  });
  assert.equal(task.error, 'upstream failed');
  assert.equal(task.errorSource, 'error_message');
  assert.equal(task.errorKind, 'provider_error');

  const reason = normalizeOmOTask({ task_id: 'st_failure_reason', status: 'failed', failure_reason: 'cancelled by user' });
  assert.equal(reason.errorSource, 'failure_reason');

  const cancelled = normalizeOmOTask({ task_id: 'st_failure_missing', status: 'cancelled' });
  assert.equal('error' in cancelled, false);
  assert.equal('errorKind' in cancelled, false);
});

test('a live task event updates running metrics without waiting for the terminal record', async t => {
  const root = await tempStore(t, 'dag-live-metrics-');
  const id = 'st_live_metrics';
  await seed(root, {
    [`${id}.json`]: record(id, {
      status: 'running', updated_at: liveUpdatedAt, task_seq: 5,
      description: 'disk description', child_session_id: 'child-live',
    }),
  });
  const data = new TaskData({ sessionId, stateDirs: [descriptor(root, 'in-project', 'repo store')], notify: () => {} });
  const before = await data.refresh();
  assert.equal(before[0].tokensIn, undefined);

  assert.equal(data.receive(liveTaskPayload(id)), true);
  let task = data.snapshot().find(candidate => candidate.id === id);
  assert.equal(task.status, 'running');
  assert.equal(task.tokensIn, 6789);
  assert.equal(task.tokensOut, 2345);
  assert.equal(task.totalTokens, 129134);
  assert.equal(task.cacheReadTokens, 120000);
  assert.equal(task.turns, 2);
  assert.equal(task.toolCalls, 5);
  assert.deepEqual(task.tokenRate, [211]);
  assert.equal(task.tokenRateKind, 'instant');
  assert.equal(task.progress, '[eval] sampling the snapshot');
  // The disk identity, source, and raw record stay usable while live wins.
  assert.equal(task.source, data.sources[0].id);
  assert.equal(data.entries.get(id).raw.task_seq, 5);
  assert.equal(data.entries.get(id).raw.description, 'disk description');
  assert.equal(data.entries.get(id).childSessionId, 'child-live');
  assert.equal(data.live.get(id).source, 'live');

  let refreshed = await data.refresh();
  task = refreshed.find(candidate => candidate.id === id);
  assert.equal(task.tokensIn, 6789);
  assert.equal(task.progress, '[eval] sampling the snapshot');
  assert.equal(task.source, data.sources[0].id);

  // A coalesced second event at the same persisted revision must not be pinned
  // to the first snapshot.
  assert.equal(data.receive(liveTaskPayload(id, {
    stats: { turns: 3, tool_calls: 6, input_tokens: 7000, output_tokens: 2500, total_tokens: 132000, tokens_per_second: 220 },
    progress: { turns: 3, tool_calls: 6, total_tokens: 132000, output_tokens: 2500, tokens_per_second: 220, last_assistant_line: 'second coalesced event' },
  })), true);
  task = data.snapshot().find(candidate => candidate.id === id);
  assert.equal(task.tokensIn, 7000);
  assert.equal(task.tokensOut, 2500);
  assert.equal(task.turns, 3);
  assert.equal(task.toolCalls, 6);
  assert.deepEqual(task.tokenRate, [211, 220]);
  assert.equal(task.tokenRateKind, 'history');
  assert.equal(task.tokenRateHistory.length, 2);
  assert.equal(task.tokenRateHistory.at(-1).rate, 220);
  assert.equal(task.progress, '[eval] second coalesced event');

  refreshed = await data.refresh();
  task = refreshed.find(candidate => candidate.id === id);
  assert.equal(task.tokensIn, 7000);
  assert.equal(task.turns, 3);
  assert.equal(task.progress, '[eval] second coalesced event');
  assert.equal(task.source, data.sources[0].id);
});

test('a repeated live rate becomes a bounded time series as revisions advance', async t => {
  const root = await tempStore(t, 'dag-live-rate-series-');
  const id = 'st_rate_series';
  const data = new TaskData({ sessionId, stateDirs: [descriptor(root, 'in-project', 'repo store')], notify: () => {} });
  await data.refresh();

  const firstAt = '2026-11-10T08:33:33.772Z';
  const secondAt = '2026-11-10T08:33:34.772Z';
  assert.equal(data.receive(liveTaskPayload(id, { updatedAt: firstAt })), true);
  assert.equal(data.receive(liveTaskPayload(id, { updatedAt: firstAt })), true);
  assert.equal(data.receive(liveTaskPayload(id, { updatedAt: secondAt })), true);

  const task = data.snapshot().find(candidate => candidate.id === id);
  assert.deepEqual(task.tokenRate, [211, 211]);
  assert.equal(task.tokenRateKind, 'history');
  assert.equal(task.tokenRateHistory.length, 2);
  assert.equal(task.tokenRateHistory[0].at, firstAt);
  assert.equal(task.tokenRateHistory[1].at, secondAt);
  assert.equal(task.tokenRateHistory[1].rate, 211);
});

test('a periodic sampler extends a flat live rate without duplicate ticks', async t => {
  const root = await tempStore(t, 'dag-rate-sampler-');
  const id = 'st_rate_sampler';
  const firstAt = '2026-11-10T08:33:33.772Z';
  const base = Date.now();
  const data = new TaskData({ sessionId, stateDirs: [descriptor(root, 'in-project', 'repo store')], notify: () => {} });
  await data.refresh();
  assert.equal(data.receive(liveTaskPayload(id, { updatedAt: firstAt })), true);
  assert.equal(data.sampleRates(base + 500), false);
  assert.equal(data.sampleRates(base + 1500), true);
  const task = data.snapshot().find(candidate => candidate.id === id);
  assert.deepEqual(task.tokenRate, [211, 211]);
  assert.equal(task.tokenRateKind, 'history');
  assert.equal(task.tokenRateHistory.length, 2);
});

test('a terminal disk record at the same version is not overlaid by a live running record', async t => {
  const root = await tempStore(t, 'dag-live-terminal-');
  const id = 'st_live_terminal';
  await seed(root, {
    [`${id}.json`]: record(id, {
      status: 'completed', updated_at: liveUpdatedAt, task_seq: 5,
      final_response: 'persisted final response',
      run_stats: {
        turns: 9, tool_calls: 12, input_tokens: 111, output_tokens: 222,
        total_tokens: 333, tokens_per_second: 33,
      },
    }),
  });
  const data = new TaskData({ sessionId, stateDirs: [descriptor(root, 'in-project', 'repo store')], notify: () => {} });
  await data.refresh();

  assert.equal(data.receive(liveTaskPayload(id)), true);
  let task = data.snapshot().find(candidate => candidate.id === id);
  assert.equal(task.status, 'completed');
  assert.equal(task.tokensIn, 111);
  assert.equal(task.tokensOut, 222);
  assert.equal(task.totalTokens, 333);
  assert.equal(task.turns, 9);
  assert.equal(task.toolCalls, 12);
  assert.deepEqual(task.tokenRate, [33]);
  assert.equal(task.reply, 'persisted final response');
  assert.equal(task.source, data.sources[0].id);

  const refreshed = await data.refresh();
  task = refreshed.find(candidate => candidate.id === id);
  assert.equal(task.status, 'completed');
  assert.equal(task.tokensIn, 111);
  assert.equal(task.reply, 'persisted final response');
  assert.equal(task.source, data.sources[0].id);
});

test('a paused disk record at the same version is not overlaid by a live running record', async t => {
  const root = await tempStore(t, 'dag-live-paused-');
  const id = 'st_live_paused';
  await seed(root, {
    [`${id}.json`]: record(id, {
      status: 'paused', updated_at: liveUpdatedAt, task_seq: 5,
      run_stats: { turns: 2, tool_calls: 4, input_tokens: 100, output_tokens: 50, tokens_per_second: 10 },
    }),
  });
  const data = new TaskData({ sessionId, stateDirs: [descriptor(root, 'in-project', 'repo store')], notify: () => {} });
  await data.refresh();

  assert.equal(data.receive(liveTaskPayload(id)), true);
  let task = data.snapshot().find(candidate => candidate.id === id);
  assert.equal(task.status, 'paused');
  assert.equal(task.tokensIn, 100);
  assert.equal(task.tokensOut, 50);
  assert.equal(task.turns, 2);
  assert.equal(task.toolCalls, 4);
  assert.deepEqual(task.tokenRate, [10]);

  const refreshed = await data.refresh();
  task = refreshed.find(candidate => candidate.id === id);
  assert.equal(task.status, 'paused');
  assert.equal(task.tokensIn, 100);
});

test('TaskData snapshots expose evidence fields from real-shaped host records', async t => {
  const root = await tempStore(t, 'dag-evidence-');
  const response = 'x'.repeat(2000);
  await seed(root, {
    'st_evidence.json': record('st_evidence', {
      status: 'failed', final_response: response, error_message: 'tool failed', failure_kind: 'tool_error',
      run_stats: {
        runtime_ms: 112188, turns: 22, failed_turns: 2, tool_calls: 26,
        input_tokens: 45231, output_tokens: 19512,
        cache_read_tokens: 1065600, cache_write_tokens: 512, total_tokens: 1130343,
        tokens_per_second: 225, cost_usd: 0.02168865,
        cache_hit_rate_last: 0.9946844873529863, cache_hit_rate_run: 0.959281834950591,
        token_status: 'complete', cost_status: 'reported',
      },
    }),
  });
  const data = new TaskData({
    sessionId, stateDirs: [descriptor(root, 'in-project', 'repo store')], notify: () => {},
  });
  const [task] = await data.refresh();
  assert.equal(task.reply.length, 1200);
  assert.equal(task.replyBytes, 2000);
  assert.equal(task.replyTruncated, true);
  assert.equal(task.replySource, 'final_response');
  assert.equal(task.failedTurns, 2);
  assert.equal(task.retries, 2);
  assert.equal(task.retriesSource, 'run_stats.failed_turns');
  assert.equal(task.cacheReadTokens, 1065600);
  assert.equal(task.cacheWriteTokens, 512);
  assert.equal(task.totalTokens, 1130343);
  assert.equal(task.costUsd, 0.02168865);
  assert.equal(task.cacheHitRate, 0.959281834950591);
  assert.equal(task.cacheHitRateLast, 0.9946844873529863);
  assert.equal(task.costStatus, 'reported');
  assert.deepEqual(task.tokenRate, [225]);
  assert.equal(task.tokenRateKind, 'instant');
  assert.equal(task.error, 'tool failed');
  assert.equal(task.errorSource, 'error_message');
  assert.equal(task.errorKind, 'tool_error');
  assert.equal(task.source, data.sources[0].id);
  assert.ok(!Object.values(task).some(value => typeof value === 'string' && value === response));
});

test('failed and skipped tasks are terminal like model TERMINAL', () => {
  for (const status of ['failed', 'skipped']) {
    const task = normalizeOmOTask({
      task_id: `st_${status}`,
      status,
      live_progress: { current_tool: 'bash', last_assistant_line: 'working' },
      updated_at: '2026-11-10T00:00:00.000Z',
    });
    assert.equal(task.progress, undefined);
    assert.equal(task.completedAt, '2026-11-10T00:00:00.000Z');
  }
});

test('two readable stores aggregate 50 tasks with source ids', async t => {
  const repo = await tempStore(t, 'dag-repo-');
  const host = await tempStore(t, 'dag-host-');
  const repoRecords = Object.fromEntries(Array.from({ length: 12 }, (_, index) => {
    const id = `st_repo${index}`;
    return [`${id}.json`, record(id, { task_seq: index, description: `repo ${index}` })];
  }));
  const hostRecords = Object.fromEntries(Array.from({ length: 38 }, (_, index) => {
    const id = `st_host${index}`;
    return [`${id}.json`, record(id, { task_seq: index, description: `host ${index}` })];
  }));
  await seed(repo, repoRecords);
  await seed(host, hostRecords);
  const data = new TaskData({
    sessionId,
    stateDirs: [descriptor(repo, 'in-project', 'repo store'), descriptor(host, 'agent-project', 'host store')],
    notify: () => {},
  });
  const tasks = await data.refresh();
  assert.equal(tasks.length, 50);
  assert.deepEqual(new Set(tasks.map(task => task.id)), new Set([...Object.keys(repoRecords), ...Object.keys(hostRecords)]
    .map(name => name.replace(/\.json$/, ''))));
  assert.ok(tasks.every(task => typeof task.source === 'string' && task.source));
  const repoSource = data.sources.find(source => source.root === repo);
  const hostSource = data.sources.find(source => source.root === host);
  assert.deepEqual(repoSource.tasks, { files: 12, accepted: 12, foreign: 0, invalid: 0 });
  assert.deepEqual(hostSource.tasks, { files: 38, accepted: 38, foreign: 0, invalid: 0 });
  assert.equal(repoSource.status, 'ok');
  assert.equal(hostSource.status, 'ok');
});

test('duplicate task ids pick the newer updated_at and keep the loser as a variant', async t => {
  const repo = await tempStore(t, 'dag-repo-');
  const host = await tempStore(t, 'dag-host-');
  await seed(repo, {
    'st_dup.json': record('st_dup', {
      status: 'running', description: 'repo copy', updated_at: '2026-11-10T01:00:00.000Z',
    }),
  });
  await seed(host, {
    'st_dup.json': record('st_dup', {
      status: 'completed', description: 'host copy', updated_at: '2026-11-10T02:00:00.000Z',
    }),
  });
  const data = new TaskData({
    sessionId,
    stateDirs: [descriptor(repo, 'in-project', 'repo store'), descriptor(host, 'agent-project', 'host store')],
    notify: () => {},
  });
  const tasks = await data.refresh();
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].description, 'host copy');
  assert.equal(tasks[0].status, 'completed');
  assert.equal(tasks[0].source, data.sources.find(source => source.root === host).id);
  assert.equal(tasks[0].variants.length, 1);
  assert.equal(tasks[0].variants[0].source, data.sources.find(source => source.root === repo).id);
});

test('equal task timestamps break ties on task_seq', async t => {
  const first = await tempStore(t, 'dag-one-');
  const second = await tempStore(t, 'dag-two-');
  await seed(first, {
    'st_seq.json': record('st_seq', { status: 'running', description: 'low seq', task_seq: 1 }),
  });
  await seed(second, {
    'st_seq.json': record('st_seq', { status: 'completed', description: 'high seq', task_seq: 2 }),
  });
  const data = new TaskData({
    sessionId,
    stateDirs: [descriptor(first, 'in-project', 'repo store'), descriptor(second, 'agent-project', 'host store')],
    notify: () => {},
  });
  const tasks = await data.refresh();
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].description, 'high seq');
  assert.equal(tasks[0].source, data.sources.find(source => source.root === second).id);
});

test('foreign task records are rejected and counted per store', async t => {
  const repo = await tempStore(t, 'dag-repo-');
  const host = await tempStore(t, 'dag-host-');
  await seed(repo, {
    'st_mine.json': record('st_mine'),
    'st_foreign.json': record('st_foreign', { parent_session_id: 'other-session' }),
  });
  await seed(host, { 'st_host.json': record('st_host') });
  const data = new TaskData({
    sessionId,
    stateDirs: [descriptor(repo, 'in-project', 'repo store'), descriptor(host, 'agent-project', 'host store')],
    notify: () => {},
  });
  const tasks = await data.refresh();
  assert.deepEqual(tasks.map(task => task.id).sort(), ['st_host', 'st_mine']);
  assert.equal(data.sources.find(source => source.root === repo).tasks.foreign, 1);
  assert.equal(data.sources.find(source => source.root === host).tasks.foreign, 0);
});

test('the agent-project host store accepts root-session records from a child session', async t => {
  const host = await tempStore(t, 'dag-host-root-');
  await seed(host, {
    'st_root.json': record('st_root', { parent_session_id: 'root-session' }),
    'st_child.json': record('st_child', {
      parent_session_id: 'child-session', parent_task_id: 'st_root',
    }),
  });
  const data = new TaskData({
    sessionId: 'child-session',
    stateDirs: [descriptor(host, 'agent-project', 'host store')],
    notify: () => {},
  });
  const tasks = await data.refresh();
  assert.deepEqual(tasks.map(task => task.id).sort(), ['st_child', 'st_root']);
  assert.deepEqual(data.sources[0].tasks, { files: 2, accepted: 2, foreign: 0, invalid: 0 });
});

test('child tasks link through parent_task_id and child_session_id but orphans do not', async t => {
  const repo = await tempStore(t, 'dag-repo-');
  await seed(repo, {
    'st_root.json': record('st_root', { child_session_id: 'child-1' }),
    'st_kid.json': record('st_kid', { parent_session_id: 'child-1' }),
    'st_direct.json': record('st_direct', { parent_session_id: 'other-session', parent_task_id: 'st_root' }),
    'st_orphan.json': record('st_orphan', { parent_session_id: 'other-session' }),
  });
  const data = new TaskData({ sessionId, stateDirs: [descriptor(repo, 'in-project', 'repo store')], notify: () => {} });
  const tasks = await data.refresh();
  assert.deepEqual(tasks.map(task => task.id).sort(), ['st_direct', 'st_kid', 'st_root']);
  for (const task of tasks.filter(task => task.id !== 'st_root')) assert.equal(task.parentTaskId, 'st_root');
  assert.equal(data.sources[0].tasks.foreign, 1);
});

test('equal task versions keep the earlier root and record the later one as a variant', async t => {
  const first = await tempStore(t, 'dag-first-');
  const second = await tempStore(t, 'dag-second-');
  await seed(first, { 'st_tie.json': record('st_tie', { description: 'first root' }) });
  await seed(second, { 'st_tie.json': record('st_tie', { description: 'second root' }) });
  const data = new TaskData({
    sessionId,
    stateDirs: [descriptor(first, 'in-project', 'repo store'), descriptor(second, 'agent-project', 'host store')],
    notify: () => {},
  });
  const tasks = await data.refresh();
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].description, 'first root');
  assert.equal(tasks[0].source, data.sources.find(source => source.root === first).id);
  assert.deepEqual(tasks[0].variants.map(variant => variant.source),
    [data.sources.find(source => source.root === second).id]);
});

test('a readable store drops cached tasks it no longer proves', async t => {
  const repo = await tempStore(t, 'dag-repo-');
  await seed(repo, Object.fromEntries(Array.from({ length: 12 }, (_, index) => {
    const id = `st_repo${index}`;
    return [`${id}.json`, record(id)];
  })));
  const data = new TaskData({ sessionId, stateDirs: [descriptor(repo, 'in-project', 'repo store')], notify: () => {} });
  data.restore(Array.from({ length: 50 }, (_, index) => ({
    id: index < 12 ? `st_repo${index}` : `st_cache${index}`,
    description: `cache ${index}`,
    status: 'completed',
  })));
  const tasks = await data.refresh();
  assert.equal(tasks.length, 12);
  assert.equal(data.staleCache, 38);
  assert.ok(tasks.every(task => !task.id.startsWith('st_cache')));
});

test('with no readable root the cached snapshot survives and never looks live', async t => {
  const missing = join(await tempStore(t, 'dag-missing-'), 'not-created');
  const data = new TaskData({ sessionId, stateDirs: [descriptor(missing, 'agent-project', 'host store')], notify: () => {} });
  data.restore(Array.from({ length: 5 }, (_, index) => ({ id: `st_cache${index}`, description: `cache ${index}` })));
  const tasks = await data.refresh();
  assert.equal(tasks.length, 5);
  assert.ok(tasks.every(task => task.source === 'cache'));
  assert.equal(data.sources[0].status, 'missing');
});

test('a store root that cannot be canonicalized is reported once and stays visible', async t => {
  const base = await tempStore(t, 'dag-store-loop-');
  const loop = join(base, 'loop');
  await symlink(loop, loop);

  const problems = [];
  const roots = resolveTaskStateDirs({
    cwd: base,
    env: { OMO_HERDR_DAG_STUDIO_TASK_STATE_DIR: loop },
    onProblem: problem => problems.push(problem),
  });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].phase, 'canonical-path');
  assert.equal(problems[0].error.code, 'ELOOP');
  assert.match(roots[0].error, /ELOOP/);

  const messages = [];
  const data = new TaskData({
    sessionId, stateDirs: [descriptor(loop, 'explicit', 'explicit store')],
    notify: message => messages.push(message),
  });
  assert.equal(messages.length, 1, 'canonicalization failure warns at construction');
  assert.match(messages[0], /ELOOP/);
  assert.ok(messages[0].length <= 2048, 'warning is bounded');

  assert.deepEqual(await data.refresh(), []);
  assert.equal(data.sources[0].status, 'unreadable');
  assert.match(data.sources[0].error, /ELOOP/);
  assert.equal(messages.length, 1, 'refresh does not repeat the same store warning');
});

test('an unreadable legacy store probe warns once instead of silently dropping the store', async t => {
  const agentDir = await tempStore(t, 'dag-agent-probe-');
  const cwd = await tempStore(t, 'dag-agent-cwd-');
  await mkdir(join(agentDir, 'senpi-task'), { recursive: true });
  // A file where the tasks directory belongs makes the probe fail with ENOTDIR
  // deterministically, including on root-owned CI where chmod cannot deny read.
  await writeFile(join(agentDir, 'senpi-task', 'tasks'), 'not a directory');

  const messages = [];
  const data = new TaskData({
    cwd, sessionId: 'session-probe-warn', env: { OMO_CODING_AGENT_DIR: agentDir },
    notify: message => messages.push(message),
  });
  assert.equal(messages.length, 1);
  assert.match(messages[0], /ENOTDIR/);
  assert.ok(messages[0].length <= 2048, 'warning is bounded');
  assert.equal(data.directories.some(directory => directory.origin === 'agent'), false);

  const problems = [];
  const roots = resolveTaskStateDirs({
    cwd, sessionId: 'session-probe-report',
    env: { OMO_CODING_AGENT_DIR: agentDir },
    onProblem: problem => problems.push(problem),
  });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].phase, 'probe');
  assert.equal(problems[0].error.code, 'ENOTDIR');
  assert.equal(roots.some(root => root.origin === 'agent'), false);
  assert.equal(roots.some(root => root.origin === 'agent-project'), true);
});

test('invalid and unreadable task files are counted without aborting the store', async t => {
  const repo = await tempStore(t, 'dag-repo-');
  await seed(repo, {
    'st_good.json': record('st_good'),
    'broken.json': '{not json',
    'wrong.json': JSON.stringify({ nope: true }),
  });
  const messages = [];
  const data = new TaskData({
    sessionId, stateDirs: [descriptor(repo, 'in-project', 'repo store')], notify: message => messages.push(message),
  });
  const tasks = await data.refresh();
  assert.deepEqual(tasks.map(task => task.id), ['st_good']);
  assert.deepEqual(data.sources[0].tasks, { files: 3, accepted: 1, foreign: 0, invalid: 2 });
  assert.equal(messages.length, 2);
});

test('refreshing readable stores never writes into them', async t => {
  const repo = await tempStore(t, 'dag-repo-');
  const host = await tempStore(t, 'dag-host-');
  await seed(repo, { 'st_repo.json': record('st_repo') });
  await seed(host, { 'st_host.json': record('st_host') });
  const before = [await storeFingerprint(repo), await storeFingerprint(host)];
  const data = new TaskData({
    sessionId,
    stateDirs: [descriptor(repo, 'in-project', 'repo store'), descriptor(host, 'agent-project', 'host store')],
    notify: () => {},
  });
  await data.refresh();
  assert.deepEqual([await storeFingerprint(repo), await storeFingerprint(host)], before);
});

test('symlinked task records are rejected instead of followed', async t => {
  const repo = await tempStore(t, 'dag-symlink-repo-');
  const outside = await tempStore(t, 'dag-symlink-target-');
  await seed(repo, { 'st_real.json': record('st_real') });
  await writeJson(join(outside, 'target.json'), record('st_target'));
  await symlink(join(outside, 'target.json'), join(repo, 'tasks', 'st_link.json'));

  const messages = [];
  const data = new TaskData({
    sessionId, stateDirs: [descriptor(repo, 'in-project', 'repo store')], notify: message => messages.push(message),
  });
  const tasks = await data.refresh();
  assert.deepEqual(tasks.map(task => task.id), ['st_real']);
  assert.deepEqual(data.sources[0].tasks, { files: 2, accepted: 1, foreign: 0, invalid: 1 });
  assert.equal(messages.length, 1);
  assert.match(messages[0], /st_link\.json/);
  assert.match(messages[0], /symlink/);
});

test('recorded reply and error evidence survives re-normalization', () => {
  const task = normalizeOmOTask({
    task_id: 'st_recorded_evidence', status: 'failed',
    reply: 'x'.repeat(1200), replyBytes: 3373, replyTruncated: true, replySource: 'response',
    error: 'upstream failed', errorSource: 'error_message', errorKind: 'provider_error',
    turns: 7, toolCalls: 9,
    run_stats: { turns: 2, tool_calls: 3 },
  });
  assert.equal(task.replyBytes, 3373);
  assert.equal(task.replyTruncated, true);
  assert.equal(task.replySource, 'response');
  assert.equal(task.errorSource, 'error_message');
  assert.equal(task.errorKind, 'provider_error');
  assert.equal(task.turns, 7);
  assert.equal(task.toolCalls, 9);
});

test('the current session project store needs its marker and a session record', async t => {
  const root = await tempStore(t, 'dag-project-');
  const store = join(root, '.omo', 'senpi-task');
  await mkdir(join(store, 'tasks'), { recursive: true });
  await writeFile(join(store, '.in-project'), '1');
  await writeJson(join(store, 'tasks', 'st_plan.json'), record('st_plan', { task_summary: 'Plan work' }));
  const env = { HOME: root };
  const accepted = resolveTaskStateDirs({ cwd: root, sessionId, env });
  assert.ok(accepted.some(d => d.root === store && d.origin === 'session'), 'marked store with this session record is accepted');
  const foreign = resolveTaskStateDirs({ cwd: root, sessionId: 'other-session', env });
  assert.ok(!foreign.some(d => d.root === store), 'a store with only another session record is rejected');
  await rm(join(store, '.in-project'));
  const unmarked = resolveTaskStateDirs({ cwd: root, sessionId, env });
  assert.ok(!unmarked.some(d => d.root === store), 'a repository store without .in-project is rejected');
});

test('plan task records expose contract metadata without persisting prompt prose', () => {
  const task = normalizeOmOTask({
    task_id: 'st_plan',
    parent_session_id: sessionId,
    task_summary: 'Review the quality plan',
    owner: { kind: 'task', taskId: 'st_parent' },
    execution_mode: 'in-process',
    background_mode: 'background',
    depth: 2,
    requested_model: { display: 'provider/requested' },
    resolved_model: { display: 'provider/resolved' },
    run_stats: { runtime_ms: 120000, tokens_per_second: 42.5, cost_usd: 0.0123, cache_hit_rate_run: 0.75 },
    spawn_spec: { cwd: '/repo', prompt: 'TASK: review .omo/plans/quality-and-next.md with plan-reviewer\nSECRET PROMPT TEXT' },
  });
  assert.equal(task.summary, 'Review the quality plan');
  assert.equal(task.ownerKind, 'task');
  assert.equal(task.ownerTaskId, 'st_parent');
  assert.equal(task.executionMode, 'in-process');
  assert.equal(task.backgroundMode, 'background');
  assert.equal(task.depth, 2);
  assert.equal(task.planPath, '.omo/plans/quality-and-next.md');
  assert.equal(task.planRole, 'plan-reviewer');
  assert.equal(task.workdir, '/repo');
  assert.equal(task.modelRequested, 'provider/requested');
  assert.equal(task.modelResolved, 'provider/resolved');
  assert.equal(task.runtimeMs, 120000);
  assert.equal(task.tokensPerSecond, 42.5);
  assert.equal(task.costUsd, 0.0123);
  assert.equal(task.cacheHitRate, 0.75);
  assert.ok(!JSON.stringify(task).includes('SECRET PROMPT TEXT'), 'prompt prose is never persisted');
  const normalized = normalizeTask(task, { mode: 'live' });
  assert.equal(normalized.planPath, '.omo/plans/quality-and-next.md');
  assert.equal(normalized.planRole, 'plan-reviewer');
  assert.equal(normalized.ownerKind, 'task');
  assert.equal(normalized.executionMode, 'in-process');
  assert.equal(normalized.costUsd, 0.0123);
});

test('an empty or non-numeric tokenRate array falls back to run_stats', () => {
  for (const tokenRate of [[], ['x', null]]) {
    const task = normalizeOmOTask({
      task_id: 'st_empty_rate', status: 'completed', tokenRate,
      run_stats: { tokens_per_second: 42 },
    });
    assert.deepEqual(task.tokenRate, [42]);
    assert.equal(task.tokenRateKind, 'instant');
  }
});

test('a losing store cannot extend the winning task rate history', async t => {
  const winner = await tempStore(t, 'dag-rate-winner-');
  const loser = await tempStore(t, 'dag-rate-loser-');
  await seed(winner, {
    'st_rate_dup.json': record('st_rate_dup', {
      status: 'completed', updated_at: '2026-11-10T02:00:00.000Z', tokenRate: [20],
    }),
  });
  await seed(loser, {
    'st_rate_dup.json': record('st_rate_dup', {
      status: 'running', updated_at: '2026-11-10T01:00:00.000Z', tokenRate: [10],
    }),
  });
  const first = new TaskData({
    sessionId,
    stateDirs: [descriptor(winner, 'in-project', 'repo store'), descriptor(loser, 'agent-project', 'host store')],
    notify: () => {},
  });
  let [task] = await first.refresh();
  assert.deepEqual(task.tokenRateHistory.map(sample => sample.rate), [20]);
  assert.deepEqual(first.rateHistory.get('st_rate_dup').map(sample => sample.rate), [20]);

  // Scan order is not a guarantee: the older store may be merged first and be
  // superseded by the newer one later in the same refresh.
  const second = new TaskData({
    sessionId,
    stateDirs: [descriptor(loser, 'in-project', 'repo store'), descriptor(winner, 'agent-project', 'host store')],
    notify: () => {},
  });
  [task] = await second.refresh();
  assert.deepEqual(task.tokenRateHistory.map(sample => sample.rate), [20]);
  assert.equal(task.description, 'st_rate_dup');
  assert.equal(task.source, second.sources.find(source => source.root === winner).id);
  assert.deepEqual(second.rateHistory.get('st_rate_dup').map(sample => sample.rate), [20]);

  const refreshed = await second.refresh();
  assert.deepEqual(refreshed[0].tokenRateHistory.map(sample => sample.rate), [20]);
});

test('record names with terminal escapes are sanitized in notifications', async t => {
  const repo = await tempStore(t, 'dag-record-escape-');
  const name = 'bad\u001b[31m.json';
  await seed(repo, { [name]: '{not json' });
  const messages = [];
  const data = new TaskData({
    sessionId, stateDirs: [descriptor(repo, 'in-project', 'repo store')], notify: message => messages.push(message),
  });
  await data.refresh();
  assert.equal(messages.length, 1);
  assert.equal(messages[0].includes('\u001b'), false);
  assert.match(messages[0], /bad/);
});

test('a terminal live overlay is dropped when no scanned store proves the task', async t => {
  const root = await tempStore(t, 'dag-live-prune-');
  await mkdir(join(root, 'tasks'), { recursive: true });
  const data = new TaskData({ sessionId, stateDirs: [descriptor(root, 'in-project', 'repo store')], notify: () => {} });
  await data.refresh();
  const done = liveTaskPayload('st_live_done').tasks[0];
  done.status = 'completed';
  const active = liveTaskPayload('st_live_active', { updatedAt: '2026-11-10T09:00:00.000Z' }).tasks[0];
  assert.equal(data.receive({ parent_session_id: sessionId, tasks: [done, active] }), true);
  assert.deepEqual(data.snapshot().map(task => task.id).sort(), ['st_live_active', 'st_live_done']);

  const tasks = await data.refresh();
  assert.deepEqual(tasks.map(task => task.id), ['st_live_active']);
  assert.equal(data.live.has('st_live_done'), false);
  assert.equal(data.live.has('st_live_active'), true);

  // With no readable store there is no proof of deletion, so the overlay stays.
  const missing = new TaskData({
    sessionId, stateDirs: [descriptor(join(root, 'not-created'), 'agent-project', 'host store')], notify: () => {},
  });
  await missing.refresh();
  missing.receive({ parent_session_id: sessionId, tasks: [done] });
  assert.deepEqual((await missing.refresh()).map(task => task.id), ['st_live_done']);
});

test('snapshot indexes children once and keeps root-first order', async t => {
  const root = await tempStore(t, 'dag-snapshot-index-');
  const records = {};
  for (let index = 0; index < 15; index++) {
    const id = `st_index_root${index}`;
    records[`${id}.json`] = record(id);
    records[`st_index_kid${index}.json`] = record(`st_index_kid${index}`, {
      parent_session_id: `child-${index}`, parent_task_id: id,
    });
  }
  await seed(root, records);
  const data = new TaskData({ sessionId, stateDirs: [descriptor(root, 'in-project', 'repo store')], notify: () => {} });
  await data.refresh();

  const entries = data.entries;
  let iterations = 0;
  data.entries = {
    get: id => entries.get(id),
    [Symbol.iterator]: function* () {
      for (const pair of entries) {
        iterations++;
        yield pair;
      }
    },
  };
  const tasks = data.snapshot();
  assert.equal(iterations, entries.size);
  assert.equal(tasks.length, 30);
  assert.ok(tasks.slice(0, 15).every(task => task.id.startsWith('st_index_root')));
  assert.ok(tasks.slice(15).every(task => task.parentTaskId?.startsWith('st_index_root')));
});

test('snapshot keeps FIFO root-first order across interleaved subtrees', async t => {
  const root = await tempStore(t, 'dag-fifo-order-');
  const missing = join(root, 'not-created');
  const data = new TaskData({
    sessionId, stateDirs: [descriptor(missing, 'agent-project', 'host store')], notify: () => {},
  });
  // restore() fixes the entry insertion order; a readable store scan reads in
  // concurrent batches and cannot pin a sequence.
  data.restore([
    { id: 'st_ord_a', description: 'a', status: 'running' },
    { id: 'st_ord_b', description: 'b', status: 'running' },
    { id: 'st_ord_c', description: 'c', status: 'running', parentTaskId: 'st_ord_a' },
    { id: 'st_ord_d', description: 'd', status: 'running', parentTaskId: 'st_ord_b' },
    { id: 'st_ord_e', description: 'e', status: 'running', parentTaskId: 'st_ord_c' },
    { id: 'st_ord_f', description: 'f', status: 'running', parentTaskId: 'st_ord_d' },
  ]);
  const tasks = await data.refresh();
  // FIFO: both roots attach before either root's child, then each grandchild
  // follows its own parent. LIFO would emit d before c; a recursive
  // depth-first walk would emit e before b.
  assert.deepEqual(tasks.map(task => task.id),
    ['st_ord_a', 'st_ord_b', 'st_ord_c', 'st_ord_d', 'st_ord_e', 'st_ord_f']);
  assert.deepEqual(tasks.map(task => task.parentTaskId ?? null),
    [null, null, 'st_ord_a', 'st_ord_b', 'st_ord_c', 'st_ord_d']);
});

test('live payloads from a child session use the entry index until it leaves', async t => {
  const root = await tempStore(t, 'dag-child-accept-');
  const ownerOne = 'st_child_owner_one';
  const ownerTwo = 'st_child_owner_two';
  const childLive = 'st_child_owned';
  await seed(root, {
    [`${ownerOne}.json`]: record(ownerOne, { child_session_id: 'child-live', status: 'running' }),
    [`${ownerTwo}.json`]: record(ownerTwo, { child_session_id: 'child-live', status: 'running' }),
    [`${childLive}.json`]: record(childLive, { parent_session_id: 'child-live', parent_task_id: ownerOne }),
  });
  const data = new TaskData({ sessionId, stateDirs: [descriptor(root, 'in-project', 'repo store')], notify: () => {} });
  await data.refresh();
  const childPayload = id => ({
    parent_session_id: 'child-live',
    tasks: [record(id, { parent_session_id: 'child-live', status: 'running' })],
  });
  assert.equal(data.receive(childPayload('st_child_live_one')), true);
  assert.equal(data.entries.has('st_child_live_one'), true);

  // A live merge registers a new child session without a refresh.
  assert.equal(data.receive({
    parent_session_id: sessionId,
    tasks: [record('st_child_parent_two', { child_session_id: 'child-next', status: 'running' })],
  }), true);
  assert.equal(data.receive({
    parent_session_id: 'child-next',
    tasks: [record('st_child_under_two', { parent_session_id: 'child-next', parent_task_id: 'st_child_parent_two', status: 'running' })],
  }), true);

  // Two owners counted one session. Removing one still leaves the session owned.
  await writeFile(join(root, 'tasks', `${ownerOne}.json`), JSON.stringify(record(ownerOne, { status: 'completed' })));
  await data.refresh();
  assert.equal(data.receive(childPayload('st_child_live_two')), true);

  // Once the refreshed entries no longer own the session the payload is refused.
  await writeFile(join(root, 'tasks', `${ownerTwo}.json`), JSON.stringify(record(ownerTwo, { status: 'completed' })));
  await data.refresh();
  assert.equal(data.receive(childPayload('st_child_live_three')), false);
  assert.equal(data.entries.has('st_child_live_three'), false);
});

test('the sampler reuses the stored rate series when no sample is appended', async t => {
  const root = await tempStore(t, 'dag-rate-reuse-');
  const id = 'st_rate_reuse';
  const data = new TaskData({ sessionId, stateDirs: [descriptor(root, 'in-project', 'repo store')], notify: () => {} });
  await data.refresh();
  const tick = Date.now();
  assert.equal(data.receive(liveTaskPayload(id, { updatedAt: '2026-11-10T08:33:33.772Z' })), true);
  const series = data.rateHistory.get(id);
  assert.equal(data.entries.get(id).task.tokenRateHistory, series);
  assert.deepEqual(series.map(sample => sample.rate), [211]);

  // Inside the sampling interval nothing is appended, so the same array is
  // reused. A per-tick copy here is the allocation this path must not make.
  assert.equal(data.sampleRates(tick + 500), false);
  assert.equal(data.rateHistory.get(id), series);
  assert.equal(data.entries.get(id).task.tokenRateHistory, series);
  assert.equal(series.length, 1);

  // Past the interval one sample is appended into a new array; the series the
  // entry previously held is not mutated.
  assert.equal(data.sampleRates(tick + 1500), true);
  const grown = data.rateHistory.get(id);
  assert.notEqual(grown, series);
  assert.equal(series.length, 1);
  assert.deepEqual(grown.map(sample => sample.rate), [211, 211]);
  assert.equal(data.entries.get(id).task.tokenRateHistory, grown);
});

test('a deeply missing store cannot break watcher startup', async t => {
  const base = await tempStore(t, 'dag-deep-watch-');
  const root = join(base, 'a', 'b', 'c', 'd', 'e', 'f');
  const messages = [];
  const data = new TaskData({
    sessionId, stateDirs: [descriptor(root, 'explicit', 'explicit store')], notify: message => messages.push(message),
  });
  assert.doesNotThrow(() => data.start());
  assert.equal(messages.length, 1);
  assert.match(messages[0], /Task watcher/);
  assert.doesNotThrow(() => data.start());
  assert.equal(messages.length, 1);
  assert.equal(data.watchers.size, 1);
  const watcher = data.watchers.get(data.directories[0].id);
  assert.ok(watcher.retryTimer);
  data.stop();
  assert.equal(watcher.retryTimer, undefined);
});

test('corrupt records are reported once across repeated refreshes', async t => {
  const repo = await tempStore(t, 'dag-record-warn-');
  await seed(repo, {
    'st_good.json': record('st_good'),
    'broken.json': '{not json',
    'wrong.json': JSON.stringify({ nope: true }),
  });
  const messages = [];
  const data = new TaskData({
    sessionId, stateDirs: [descriptor(repo, 'in-project', 'repo store')], notify: message => messages.push(message),
  });
  for (let index = 0; index < 3; index++) await data.refresh();
  assert.equal(messages.length, 2);
});

test('a watcher error closes the handle and schedules a bounded retry', async t => {
  const root = await tempStore(t, 'dag-watch-error-');
  await seed(root, { 'st_watch.json': record('st_watch') });
  const messages = [];
  const data = new TaskData({
    sessionId, stateDirs: [descriptor(root, 'in-project', 'repo store')], notify: message => messages.push(message),
  });
  data.start();
  const id = data.directories[0].id;
  const watcher = data.watchers.get(id);
  assert.ok(watcher?.watcher);
  watcher.watcher.emit('error', Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }));
  assert.equal(watcher.watcher, undefined);
  assert.ok(watcher.retryTimer);
  assert.equal(watcher.attempt, 1);
  assert.ok(messages.some(message => message.includes('ENOSPC')));
  data.stop();
  assert.equal(watcher.retryTimer, undefined);
});

test('writeJson writes a 0600 destination and leaves no temporary file', async t => {
  const root = await tempStore(t, 'dag-write-json-');
  const target = join(root, 'config.json');
  await writeJson(target, { theme: 'grok-night' });
  assert.deepEqual(JSON.parse(await readFile(target, 'utf8')), { theme: 'grok-night' });
  assert.equal((await stat(target)).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(root), ['config.json']);
});

test('writeJson removes its temporary file and rethrows when rename fails', async t => {
  const root = await tempStore(t, 'dag-write-json-fail-');
  const target = join(root, 'state.json');
  await mkdir(target, { recursive: true });
  await assert.rejects(writeJson(target, { version: 1 }), error => {
    assert.ok(['EISDIR', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error.code));
    return true;
  });
  assert.deepEqual(await readdir(root), ['state.json']);
});

test('task records above the size cap are rejected without being loaded', async t => {
  const repo = await tempStore(t, 'dag-oversized-repo-');
  await seed(repo, { 'st_small.json': record('st_small') });
  const oversized = JSON.stringify({ ...record('st_huge'), padding: 'x'.repeat(MAX_RECORD_BYTES + 1) });
  await writeFile(join(repo, 'tasks', 'st_huge.json'), oversized);

  const messages = [];
  const data = new TaskData({
    sessionId, stateDirs: [descriptor(repo, 'in-project', 'repo store')], notify: message => messages.push(message),
  });
  const tasks = await data.refresh();
  assert.deepEqual(tasks.map(task => task.id), ['st_small']);
  assert.deepEqual(data.sources[0].tasks, { files: 2, accepted: 1, foreign: 0, invalid: 1 });
  assert.equal(messages.length, 1);
  assert.match(messages[0], /st_huge\.json/);
  assert.match(messages[0], /exceeds/);
});

test('pruneRates keeps visible rate state and drops the rest', () => {
  const data = new TaskData({
    sessionId, stateDirs: [descriptor('/tmp/dag-rate-prune', 'in-project', 'repo store')], notify: () => {},
  });
  for (const id of ['st_keep', 'st_gone']) {
    data.rateHistory.set(id, [{ at: '2026-11-10T08:00:00.000Z', rate: 5 }]);
    data.rateSeen.set(id, { at: '2026-11-10T08:00:00.000Z', rate: 5, wall: 1 });
    data.rateSources.set(id, 'live');
  }

  assert.equal(data.pruneRates(new Set(['st_keep'])), 3);
  for (const map of [data.rateHistory, data.rateSeen, data.rateSources]) {
    assert.equal(map.has('st_keep'), true);
    assert.equal(map.has('st_gone'), false);
  }
  assert.equal(data.pruneRates(['st_keep']), 0);
});

test('task-data and model share reply, retry, cache, rate, and turn evidence', () => {
  const host = {
    task_id: 'st_shared_evidence', parent_session_id: sessionId, status: 'failed',
    final_response: 'x'.repeat(1300), error_message: 'upstream failed', failure_kind: 'provider_error',
    run_stats: {
      turns: 9, tool_calls: 4, failed_turns: 2, cache_read_tokens: 10, cache_write_tokens: 2,
      total_tokens: 20, cost_usd: 0.5, cache_hit_rate_run: 0.8, tokens_per_second: 50,
    },
    live_progress: { turns: 7, tool_calls: 8 },
  };
  const task = normalizeOmOTask(host);
  const modelTask = normalizeTask({ ...host, id: host.task_id });
  for (const field of [
    'reply', 'replyBytes', 'replyTruncated', 'replySource', 'error', 'errorSource', 'errorKind',
    'failedTurns', 'retries', 'retriesSource', 'cacheReadTokens', 'cacheWriteTokens', 'totalTokens',
    'costUsd', 'cacheHitRate', 'cacheHitRateLast', 'tokenRate', 'tokenRateKind', 'turns', 'toolCalls',
  ]) {
    assert.deepEqual(task[field], modelTask[field], field);
  }
  assert.equal(task.turns, 7);
  assert.equal(task.toolCalls, 8);

  // A legacy top-level reply without producer byte metadata still reports the
  // truncation the shared normalizer can prove from the excerpt itself.
  const legacy = normalizeOmOTask({
    task_id: 'st_legacy_reply', status: 'completed', reply: 'x'.repeat(2000),
  });
  assert.equal(legacy.reply.length, 1200);
  assert.equal(legacy.replyTruncated, true);
});

test('host and snapshot tasks share a live-only percent provenance', () => {
  const running = {
    task_id: 'st_livepct', id: 'st_livepct', status: 'running',
    live_progress: { percent: 40 },
  };
  const hostRunning = normalizeOmOTask(running);
  const snapshotRunning = normalizeTask(running);
  assert.equal(hostRunning.percent, 40);
  assert.equal(snapshotRunning.percent, 40);
  assert.deepEqual(hostRunning.provenance.percent, { kind: 'recorded', from: 'percent' });
  assert.deepEqual(snapshotRunning.provenance.percent, hostRunning.provenance.percent);

  const completed = { ...running, status: 'completed' };
  const hostCompleted = normalizeOmOTask(completed);
  const snapshotCompleted = normalizeTask(completed);
  assert.equal(hostCompleted.percent, 40);
  assert.equal(snapshotCompleted.percent, 40);
  assert.deepEqual(hostCompleted.provenance.percent, { kind: 'recorded', from: 'percent' });
  assert.deepEqual(snapshotCompleted.provenance.percent, hostCompleted.provenance.percent);
});

test('a live same-version overlay keeps honest provenance for disk-only evidence', async t => {
  const root = await tempStore(t, 'dag-live-provenance-');
  const id = 'st_live_provenance';
  await seed(root, {
    [`${id}.json`]: record(id, {
      status: 'running', updated_at: liveUpdatedAt, task_seq: 5,
      final_response: 'disk final response',
      error_message: 'disk error',
      thinking: 'disk thinking',
    }),
  });
  const data = new TaskData({
    sessionId, stateDirs: [descriptor(root, 'in-project', 'repo store')], notify: () => {},
  });
  await data.refresh();
  assert.equal(data.receive(liveTaskPayload(id, { progress: { last_assistant_line: undefined } })), true);
  const assertMerged = (task) => {
    assert.equal(task.status, 'running');
    assert.equal(task.reply, 'disk final response');
    assert.equal(task.error, 'disk error');
    assert.equal(task.thinking, 'disk thinking');
    assert.deepEqual(task.provenance.reply, { kind: 'recorded', from: 'final_response' });
    assert.deepEqual(task.provenance.error, { kind: 'recorded', from: 'error_message' });
    assert.deepEqual(task.provenance.thinking, { kind: 'recorded', from: 'thinking' });
  };
  assertMerged(data.snapshot().find(candidate => candidate.id === id));
  assertMerged((await data.refresh()).find(candidate => candidate.id === id));
});

test('a terminal same-source merge drops stale activity beside progress', async t => {
  const root = await tempStore(t, 'dag-terminal-activity-');
  const id = 'st_terminal_activity';
  await seed(root, {
    [`${id}_a.json`]: record(id, {
      status: 'running', updated_at: '2026-11-10T08:00:00.000Z', task_seq: 1,
      activity: { phase: 'tool', tool: 'eval', text: 'still busy' },
    }),
    [`${id}_b.json`]: record(id, {
      status: 'completed', updated_at: '2026-11-10T09:00:00.000Z', task_seq: 2,
    }),
  });
  const data = new TaskData({
    sessionId, stateDirs: [descriptor(root, 'in-project', 'repo store')], notify: () => {},
  });
  const [task] = await data.refresh();
  assert.equal(task.status, 'completed');
  assert.equal(task.progress, undefined);
  assert.equal(task.activity, undefined);
});

test('terminal same-source merges keep newer explicit completion timestamps', async t => {
  const mergedCompletedAt = async (name, first, second) => {
    const root = await tempStore(t, `dag-completed-${name}-`);
    const id = `st_completed_${name}`;
    await seed(root, {
      [`${id}_a.json`]: record(id, {
        status: 'completed', updated_at: '2026-11-10T08:00:00.000Z', task_seq: 1, ...first,
      }),
      [`${id}_b.json`]: record(id, {
        status: 'completed', updated_at: '2026-11-10T09:00:00.000Z', task_seq: 2, ...second,
      }),
    });
    const data = new TaskData({
      sessionId, stateDirs: [descriptor(root, 'in-project', 'repo store')], notify: () => {},
    });
    const [task] = await data.refresh();
    return task.completedAt;
  };
  assert.equal(
    await mergedCompletedAt('snake',
      { completed_at: '2026-11-10T08:30:00.000Z' },
      { completed_at: '2026-11-10T09:30:00.000Z' }),
    '2026-11-10T09:30:00.000Z',
  );
  assert.equal(
    await mergedCompletedAt('camel',
      { completedAt: '2026-11-10T08:30:00.000Z' },
      { completedAt: '2026-11-10T09:30:00.000Z' }),
    '2026-11-10T09:30:00.000Z',
  );
  assert.equal(
    await mergedCompletedAt('terminal',
      { terminal_at: '2026-11-10T08:30:00.000Z' },
      { terminal_at: '2026-11-10T09:30:00.000Z' }),
    '2026-11-10T09:30:00.000Z',
  );
  assert.equal(
    await mergedCompletedAt('implicit',
      { completed_at: '2026-11-10T08:30:00.000Z' },
      {}),
    '2026-11-10T08:30:00.000Z',
  );
  assert.equal(
    await mergedCompletedAt('newer-previous',
      { completed_at: '2026-11-10T11:00:00.000Z' },
      { completed_at: '2026-11-10T09:30:00.000Z' }),
    '2026-11-10T11:00:00.000Z',
  );
});

test('cross-store merges keep the newest variant per source without self-variants', async t => {
  const missing = join(await tempStore(t, 'dag-variant-missing-'), 'not-created');
  const data = new TaskData({
    sessionId, stateDirs: [descriptor(missing, 'agent-project', 'host store')], notify: () => {},
  });
  const raw = (updatedAt, description) => ({
    task_id: 'st_variant_steps', parent_session_id: sessionId, status: 'running',
    updated_at: updatedAt, task_seq: 0, description,
  });
  const t1 = '2026-11-10T01:00:00.000Z';
  const t2 = '2026-11-10T02:00:00.000Z';
  const t3 = '2026-11-10T03:00:00.000Z';

  assert.equal(data.merge(raw(t1, 'store a v1'), sessionId, 'store-a'), true);
  assert.equal(data.merge(raw(t1, 'store b v1'), sessionId, 'store-b'), true);
  let [task] = data.snapshot();
  assert.equal(task.description, 'store a v1');
  assert.deepEqual(task.variants.map(variant => variant.source), ['store-b']);

  assert.equal(data.merge(raw(t2, 'store b v2'), sessionId, 'store-b'), true);
  [task] = data.snapshot();
  assert.equal(task.description, 'store b v2');
  assert.equal(task.source, 'store-b');
  assert.deepEqual(task.variants.map(variant => variant.source), ['store-a']);
  assert.equal(task.variants.some(variant => variant.source === 'store-b'), false,
    'the winning source cannot be its own variant');

  assert.equal(data.merge(raw(t3, 'store c v3'), sessionId, 'store-c'), true);
  [task] = data.snapshot();
  assert.equal(task.description, 'store c v3');
  assert.equal(task.source, 'store-c');
  assert.deepEqual(
    task.variants.map(variant => ({ source: variant.source, updatedAt: variant.updatedAt }))
      .sort((left, right) => left.source.localeCompare(right.source)),
    [
      { source: 'store-a', updatedAt: t1 },
      { source: 'store-b', updatedAt: t2 },
    ],
  );
  assert.equal(task.variants.some(variant => variant.source === 'store-c'), false);
});

test('restore normalizes tasks through the persisted field whitelist', async t => {
  const missing = join(await tempStore(t, 'dag-restore-missing-'), 'not-created');
  const data = new TaskData({
    sessionId, stateDirs: [descriptor(missing, 'agent-project', 'host store')], notify: () => {},
  });
  data.restore([
    {
      id: 'st_restore_clean', description: 'restored', status: 'completed',
      secretPrompt: 'SECRET PROMPT', spawn_spec: { prompt: 'SECRET SPEC' },
      transcript: [{ text: 'secret transcript' }], output: 'full output', fullOutput: 'full output',
      extraField: 'drop me', parentTaskId: 'not-a-task-id',
      updatedAt: 'not-a-timestamp', progress: 'stale', activity: { phase: 'tool' },
      taskSeq: 3,
      variants: [
        { source: 'cache', status: 'completed' },
        { source: 'store-other', status: 'running', updatedAt: '2026-11-10T00:00:00.000Z', extra: 'drop' },
        { source: 'store-other', status: 'failed', updatedAt: '2026-11-10T01:00:00.000Z' },
      ],
    },
    {
      id: 'st_restore_child', description: 'child', status: 'running',
      parentTaskId: 'st_restore_clean', childSessionId: 'child-1',
      updatedAt: '2026-11-10T00:00:00.000Z',
    },
    { id: 'not-a-task', description: 'skipped' },
  ]);
  const tasks = await data.refresh();
  const clean = tasks.find(task => task.id === 'st_restore_clean');
  const child = tasks.find(task => task.id === 'st_restore_child');
  assert.ok(clean);
  assert.ok(child);
  assert.equal(tasks.length, 2);
  assert.equal(clean.description, 'restored');
  assert.equal(clean.status, 'completed');
  assert.equal(clean.source, 'cache');
  assert.equal(clean.parentTaskId, undefined);
  assert.equal(clean.updatedAt, undefined);
  assert.equal(clean.progress, undefined);
  assert.equal(clean.activity, undefined);
  assert.deepEqual(clean.variants, [{
    source: 'store-other', updatedAt: '2026-11-10T01:00:00.000Z', status: 'failed',
  }]);
  for (const field of ['secretPrompt', 'spawn_spec', 'transcript', 'output', 'fullOutput', 'extraField']) {
    assert.equal(field in clean, false, `${field} is not persisted`);
  }
  assert.ok(!JSON.stringify(clean).includes('SECRET'));
  assert.ok(!JSON.stringify(clean).includes('secret transcript'));
  assert.equal(data.cache.peek('st_restore_clean').taskSeq, 3);
  assert.equal(child.parentTaskId, 'st_restore_clean');
  assert.equal(child.source, 'cache');
  assert.equal(data.cache.peek('st_restore_child').updatedAt, '2026-11-10T00:00:00.000Z');
});

test('malformed task-store descriptors are reported without throwing', async t => {
  const valid = await tempStore(t, 'dag-descriptor-valid-');
  const problems = [];
  const roots = resolveTaskStateDirs({
    stateDirs: [
      { origin: 'explicit' },
      { root: 42, origin: 'session', label: 'bad root' },
      null,
      '',
      descriptor(valid, 'explicit', 'valid store'),
    ],
    sessionId,
    onProblem: problem => problems.push(problem),
  });
  assert.equal(roots.length, 1);
  assert.equal(roots[0].label, 'valid store');
  assert.equal(problems.length, 4);
  for (const problem of problems) {
    assert.equal(problem.phase, 'descriptor');
    assert.match(problem.id, /^invalid-descriptor-/);
    assert.match(problem.error.message, /root/);
    assert.ok(problem.root.length <= 256);
  }

  const messages = [];
  const data = new TaskData({
    sessionId,
    stateDirs: [{ origin: 'explicit' }, { root: 42 }, null],
    notify: message => messages.push(message),
  });
  assert.equal(data.directories.length, 0);
  assert.equal(messages.length, 3);
  assert.ok(messages.every(message => message.length <= 512));
  assert.deepEqual(await data.refresh(), []);
  assert.equal(messages.length, 3, 'malformed descriptors warn once');
});

test('legacy and project store probes reject symlinked task records', async t => {
  const agentDir = await tempStore(t, 'dag-probe-symlink-agent-');
  const cwd = await tempStore(t, 'dag-probe-symlink-cwd-');
  const outside = await tempStore(t, 'dag-probe-symlink-outside-');
  const session = 'session-symlink-probe';
  await mkdir(join(agentDir, 'senpi-task', 'tasks'), { recursive: true });
  await writeJson(join(outside, 'target.json'), record('st_target', { parent_session_id: session }));
  await symlink(join(outside, 'target.json'), join(agentDir, 'senpi-task', 'tasks', 'st_link.json'));

  const legacyRoots = resolveTaskStateDirs({
    cwd, sessionId: session, env: { OMO_CODING_AGENT_DIR: agentDir },
  });
  assert.equal(legacyRoots.some(root => root.origin === 'agent'), false,
    'a symlinked legacy record must not satisfy the probe');

  const project = join(cwd, '.omo', 'senpi-task');
  await mkdir(join(project, 'tasks'), { recursive: true });
  await writeFile(join(project, '.in-project'), '1');
  await symlink(join(outside, 'target.json'), join(project, 'tasks', 'st_link.json'));
  const projectRoots = resolveTaskStateDirs({
    cwd, sessionId: session, env: { OMO_CODING_AGENT_DIR: agentDir },
  });
  assert.equal(projectRoots.some(root => root.root === project), false,
    'a symlinked project record must not satisfy the session probe');

  const realAgent = await tempStore(t, 'dag-probe-real-agent-');
  await mkdir(join(realAgent, 'senpi-task', 'tasks'), { recursive: true });
  await writeJson(join(realAgent, 'senpi-task', 'tasks', 'st_real.json'),
    record('st_real', { parent_session_id: session }));
  const realRoots = resolveTaskStateDirs({
    cwd, sessionId: session, env: { OMO_CODING_AGENT_DIR: realAgent },
  });
  assert.ok(realRoots.some(root => root.origin === 'agent'),
    'a regular matching record is still accepted');
});

test('batched store reads keep filename order and deterministic same-source wins', async t => {
  const repo = await tempStore(t, 'dag-batch-order-');
  await mkdir(join(repo, 'tasks'), { recursive: true });
  for (let index = 0; index < 20; index++) {
    const name = `file_${String(index).padStart(2, '0')}.json`;
    const id = `st_batch_${String(19 - index).padStart(2, '0')}`;
    const payload = record(id, {
      description: `from-${name}`,
      ...(index % 8 === 0 ? { padding: 'x'.repeat(256 * 1024) } : {}),
    });
    await writeFile(join(repo, 'tasks', name), JSON.stringify(payload));
  }
  await writeFile(join(repo, 'tasks', 'dup_a.json'), JSON.stringify(record('st_dup_batch', {
    description: 'first duplicate', task_seq: 1, updated_at: '2026-11-10T00:00:00.000Z',
    padding: 'y'.repeat(512 * 1024),
  })));
  await writeFile(join(repo, 'tasks', 'dup_b.json'), JSON.stringify(record('st_dup_batch', {
    description: 'second duplicate', task_seq: 1, updated_at: '2026-11-10T00:00:00.000Z',
  })));
  const data = new TaskData({
    sessionId, stateDirs: [descriptor(repo, 'in-project', 'repo store')], notify: () => {},
  });
  const tasks = await data.refresh();
  assert.deepEqual(tasks.map(task => task.id), [
    'st_dup_batch',
    ...Array.from({ length: 20 }, (_, index) => `st_batch_${String(19 - index).padStart(2, '0')}`),
  ]);
  assert.equal(tasks[0].description, 'second duplicate');
  assert.equal(tasks[1].description, 'from-file_00.json');
});

test('TaskData snapshot caps accepted tasks at SNAPSHOT_LIMITS.tasks with one warning', async t => {
  const repo = await tempStore(t, 'dag-snapshot-cap-');
  await mkdir(join(repo, 'tasks'), { recursive: true });
  const total = SNAPSHOT_LIMITS.tasks + 1;
  const batch = 256;
  for (let start = 0; start < total; start += batch) {
    await Promise.all(Array.from({ length: Math.min(batch, total - start) }, (_, offset) => {
      const index = start + offset;
      const id = `st_cap_${String(index).padStart(5, '0')}`;
      return writeFile(join(repo, 'tasks', `${id}.json`), JSON.stringify(record(id)));
    }));
  }
  const messages = [];
  const data = new TaskData({
    sessionId, stateDirs: [descriptor(repo, 'in-project', 'repo store')],
    notify: message => messages.push(message),
  });
  const tasks = await data.refresh();
  assert.equal(data.sources[0].tasks.accepted, total);
  assert.equal(tasks.length, SNAPSHOT_LIMITS.tasks);
  assert.equal(messages.length, 1);
  assert.ok(messages[0].length <= 512);
  assert.match(messages[0], /capped at 8192/);
  assert.equal(tasks[0].id, 'st_cap_00000');
  assert.equal(tasks.at(-1).id, 'st_cap_08191');
  assert.equal(tasks.some(task => task.id === 'st_cap_08192'), false);
  assert.doesNotThrow(() => normalizeSnapshot({
    version: 3, mode: 'live', connected: true, runs: [], tasks,
  }));

  const again = await data.refresh();
  assert.equal(again.length, SNAPSHOT_LIMITS.tasks);
  assert.equal(messages.length, 1, 'the cap warning is reported once');
});

test('a parked host record derives suspended and a resumed record clears the gate', async t => {
  const root = await tempStore(t, 'dag-suspended-');
  const id = 'st_suspended_host';
  const startedAt = '2026-12-21T06:33:43.723Z';
  const suspendedAt = '2026-12-21T06:33:45.417Z';
  await seed(root, {
    [`${id}.json`]: record(id, {
      status: 'running', residency_state: 'persisted_only', suspension_reason: 'session_quit',
      started_at: startedAt, updated_at: suspendedAt, task_seq: 1,
    }),
  });
  const data = new TaskData({
    sessionId, stateDirs: [descriptor(root, 'in-project', 'repo store')], notify: () => {},
  });
  let [task] = await data.refresh();
  assert.equal(task.status, 'suspended');
  assert.equal(task.suspensionReason, 'session_quit');
  assert.equal(task.residencyState, 'persisted_only');
  assert.deepEqual(task.provenance.state, { kind: 'derived', from: 'suspension_reason' });

  // A newer resident running record must drop the stale parked gate.
  await seed(root, {
    [`${id}.json`]: record(id, {
      status: 'running', residency_state: 'resident',
      started_at: startedAt, updated_at: '2026-12-21T07:00:00.000Z', task_seq: 2,
    }),
  });
  [task] = await data.refresh();
  assert.equal(task.status, 'running');
  assert.equal(task.suspensionReason, undefined);
  assert.equal(task.residencyState, 'resident');
  assert.deepEqual(task.provenance.state, { kind: 'recorded', from: 'status' });
});
