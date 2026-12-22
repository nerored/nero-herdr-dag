import { SNAPSHOT_LIMITS } from './limits.mjs';
import {
  deriveRunStatus, isVirtualRun, nodeStats, orphanNavTasks, percentFor, provenanceEntry,
  taskFieldProvenance,
} from './model.mjs';

// The one virtual run id. A real run may already own this id, so the projection
// adds a deterministic `#2`, `#3`, ... suffix instead of colliding with it.
export const ORPHAN_RUN_ID = 'orphan:tasks';

// The viewer accepts at most SNAPSHOT_LIMITS.nodesPerRun nodes for a real run.
// The virtual run keeps the same display ceiling while its membership and stats
// stay complete.

const EMPTY_EDGES = Object.freeze([]);
const projectionCache = new WeakMap();

// Task evidence a virtual node inherits from its normalized task. The set is
// bounded to fields normalizeTask actually produces: evidence owned only by
// real run nodes is never synthesized for a virtual node. State and percent
// are derived separately because there is no producer node record to inherit
// them from.
const NODE_EVIDENCE_FIELDS = Object.freeze([
  'category', 'agent', 'model', 'progress', 'thinking', 'activity', 'suspensionReason',
  'tokensIn', 'tokensOut', 'turns', 'toolCalls',
  'startedAt', 'completedAt', 'children', 'logs',
  'tokenRate', 'tokenRateKind', 'tokenRateHistory',
  'cacheReadTokens', 'cacheWriteTokens', 'totalTokens', 'costUsd', 'costStatus',
  'cacheHitRate', 'cacheHitRateLast',
  'failedTurns', 'retries', 'retriesSource',
  'reply', 'replyBytes', 'replyTruncated', 'replySource',
  'error', 'errorSource', 'errorKind',
]);

function nodeStateProvenance(task) {
  // The node state is always derived from the task status, including the
  // retained `unknown` status that normalizeRun would drop.
  if (task?.provenance?.state?.kind === 'simulated') return provenanceEntry('simulated');
  return provenanceEntry('derived', 'task.status');
}

function nodePercentProvenance(task) {
  const entry = task?.provenance?.percent;
  if (entry?.kind === 'simulated') return provenanceEntry('simulated');
  if (Number.isFinite(task?.percent)) {
    return provenanceEntry('derived', entry?.kind === 'derived' && entry.from ? entry.from : 'task.percent');
  }
  if (task?.status === 'completed') return provenanceEntry('derived', 'completed status');
  return provenanceEntry('unknown');
}

// A virtual node is display-only: the task id is the node id, the status is the
// node state, and task evidence is inherited so details and summaries remain
// truthful without pretending a producer checkpoint emitted the node.
// 中文说明：虚拟运行是只读投影：成员统计基于全部孤立任务，显示节点受 SNAPSHOT_LIMITS 限制；
// 投影按快照身份记忆化且幂等，重复调用不会叠加分组，与真实运行 id 冲突时自动加后缀。
export function virtualNodeForTask(task) {
  const node = {
    id: task.id,
    label: task.description ?? task.id,
    state: task.status,
    attempt: 1,
    taskId: task.id,
    task,
    percent: percentFor({ percent: task.percent, state: task.status }),
    provenance: {
      state: nodeStateProvenance(task),
      percent: nodePercentProvenance(task),
      agent: taskFieldProvenance(task, 'agent'),
      model: taskFieldProvenance(task, 'model'),
      thinking: taskFieldProvenance(task, 'thinking'),
      reply: taskFieldProvenance(task, 'reply'),
      error: taskFieldProvenance(task, 'error'),
      retries: taskFieldProvenance(task, 'retries'),
    },
  };
  for (const field of NODE_EVIDENCE_FIELDS) {
    if (task[field] !== undefined) node[field] = task[field];
  }
  return node;
}

// The virtual run's stats come from every member, not from the display-capped
// node list, and reuse model's one stats/status implementation.
function memberSummary(members) {
  const stats = nodeStats(members);
  return {
    status: deriveRunStatus(members),
    stats: Object.freeze({ ...stats, counts: Object.freeze(stats.counts) }),
  };
}

function uniqueVirtualRunId(realRuns) {
  const taken = new Set(realRuns.map(run => run?.id));
  if (!taken.has(ORPHAN_RUN_ID)) return ORPHAN_RUN_ID;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${ORPHAN_RUN_ID}#${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

// Build the virtual run for one snapshot. Membership is the visible root orphan
// task list; a prior virtual run is ignored rather than treated as ownership.
export function buildOrphanRun(snapshot) {
  const runs = Array.isArray(snapshot?.runs) ? snapshot.runs : [];
  const realRuns = runs.filter(run => !isVirtualRun(run));
  const source = realRuns.length === runs.length ? snapshot : { ...snapshot, runs: realRuns };
  const members = orphanNavTasks(source);
  if (!members.length) return undefined;

  const count = members.length;
  const nodes = Object.freeze(members.slice(0, SNAPSHOT_LIMITS.nodesPerRun).map(virtualNodeForTask));
  const { status, stats } = memberSummary(members);
  const id = uniqueVirtualRunId(realRuns);
  // Members stay as normalized task references so later stats and summaries
  // can read the full set without copying the display nodes.
  const virtual = Object.freeze({
    kind: 'orphans',
    count,
    memberTaskIds: Object.freeze(members.map(task => task.id)),
    members,
    stats,
    omittedNodes: Math.max(0, count - nodes.length),
  });
  return {
    id,
    name: id,
    status,
    createdAt: '',
    updatedAt: '',
    provenance: Object.freeze({
      state: Object.freeze({ kind: 'derived', from: 'task.status' }),
      percent: Object.freeze(stats.percentKnown
        ? { kind: 'derived', from: 'members' }
        : { kind: 'unknown' }),
    }),
    nodes,
    edges: EMPTY_EDGES,
    virtual,
  };
}

// Compose the view-only run after the real producer runs. The projection is
// memoized by snapshot identity and idempotent: a prior virtual run is removed
// before computing, so repeated calls cannot stack groups. With no members the
// input snapshot is returned unchanged.
export function withOrphanRun(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return snapshot;
  const cached = projectionCache.get(snapshot);
  if (cached) return cached;
  const runs = Array.isArray(snapshot.runs) ? snapshot.runs : [];
  const realRuns = runs.filter(run => !isVirtualRun(run));
  const base = realRuns.length === runs.length ? snapshot : { ...snapshot, runs: realRuns };
  const virtual = buildOrphanRun(base);
  const result = virtual ? { ...base, runs: [...realRuns, virtual] } : base;
  projectionCache.set(snapshot, result);
  // The projected snapshot is itself a memo key: a caller that passes the
  // result back gets the same reference instead of a structurally equal copy.
  projectionCache.set(result, result);
  return result;
}

export { isVirtualRun };
