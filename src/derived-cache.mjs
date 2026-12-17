// Per-frame derived-data memoization.
//
// A snapshot is read-only by contract: the viewer replaces it with a new
// object on every accepted read, demo tick, or hidden-subject overlay. That
// makes object identity the honest cache key. A cached entry therefore lives
// exactly as long as the snapshot (or run/task) it was derived from, and a
// replaced object is collected instead of needing an invalidation call.
//
// What is memoized here is pure derivation, never frame state:
// - navTasks: the single sorted navigation list
// - linked task ids per snapshot and per run
// - runStats per run
// - progressCounts per (snapshot, task, run)
// - runSummary per (run, clock)
// - selection resolution (record + diagnosis) per (snapshot, subject key)
//
// runSummary is clock-sensitive (a running node's window ends at the supplied
// instant), so its cache is keyed by the clock as well and keeps a small ring
// of recent clocks. A live viewer therefore recomputes once per frame while
// the two call sites in that frame share the same result; a fixed-clock bench
// reuses one entry across frames.
//
// Arrays and stats handed back are frozen: every caller holds the same object,
// so a mutation would leak into the next frame. Set results are private-copy
// read-only views: callers can inspect and iterate them, but cannot mutate the
// cached backing set or affect a later lookup.
//
// Bound: every entry is either a WeakMap key (collected with the snapshot/run/
// task it describes) or, for progressCounts, an inner Map keyed by object
// identities that belong to that snapshot (tasks <= SNAPSHOT_LIMITS.tasks,
// runs <= SNAPSHOT_LIMITS.runs). No frame path looks up a freshly synthesized
// key object, so the inner maps are bounded by snapshot cardinality and die
// with the WeakMap key. runSummary keeps its own four-clock ring.
// 中文说明：缓存键是快照/运行对象的身份（快照只读且每次被整体替换，因此随对象自动失效）；
// 返回值被冻结或包装成只读视图；runSummary 以时钟为键保留 4 个环，subject-resolution 是上限 8 的 LRU。

import { BoundedCache } from './bounded-cache.mjs';

const EMPTY_LIST = Object.freeze([]);
const RUN_SUMMARY_CLOCKS = 4;

class ReadOnlySetView {
  #set;

  constructor(values) {
    this.#set = new Set(values);
  }

  get size() {
    return this.#set.size;
  }

  has(value) {
    return this.#set.has(value);
  }

  keys() {
    return this.#set.keys();
  }

  values() {
    return this.#set.values();
  }

  entries() {
    return this.#set.entries();
  }

  forEach(callback, thisArg) {
    this.#set.forEach(value => callback.call(thisArg, value, value, this));
  }

  [Symbol.iterator]() {
    return this.#set[Symbol.iterator]();
  }

  add() {
    throw new TypeError('read-only Set view');
  }

  delete() {
    throw new TypeError('read-only Set view');
  }

  clear() {
    throw new TypeError('read-only Set view');
  }
}

const EMPTY_SET = new ReadOnlySetView([]);

const navTaskCache = new WeakMap();
const linkedIdsCache = new WeakMap();
const runLinkedIdsCache = new WeakMap();
const runStatsCache = new WeakMap();
const progressCountsCache = new WeakMap();
const runSummaryCache = new WeakMap();

const counters = {
  navTasks: 0,
  linkedTaskIds: 0,
  runLinkedTaskIds: 0,
  runStats: 0,
  progressCounts: 0,
  runSummary: 0,
};

// Instrumentation for the frame-counter tests: how many times this module ran
// the computing function rather than returning a memoized value.
export function derivedCacheCounts() {
  return { ...counters };
}

export function resetDerivedCacheCounts() {
  for (const key of Object.keys(counters)) counters[key] = 0;
}

const cacheable = value => Boolean(value) && typeof value === 'object';

function deepFreeze(value, seen = new WeakSet()) {
  if (!cacheable(value) || seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value)) deepFreeze(child, seen);
  return Object.freeze(value);
}

export function memoNavTasks(snapshot, compute) {
  if (!cacheable(snapshot)) return EMPTY_LIST;
  const cached = navTaskCache.get(snapshot);
  if (cached) return cached;
  counters.navTasks++;
  const value = Object.freeze(compute(snapshot));
  navTaskCache.set(snapshot, value);
  return value;
}

export function memoLinkedTaskIds(snapshot, compute) {
  if (!cacheable(snapshot)) return EMPTY_SET;
  const cached = linkedIdsCache.get(snapshot);
  if (cached) return cached;
  counters.linkedTaskIds++;
  const value = new ReadOnlySetView(compute(snapshot));
  linkedIdsCache.set(snapshot, value);
  return value;
}

export function memoLinkedRunTaskIds(run, compute) {
  if (!cacheable(run)) return EMPTY_SET;
  const cached = runLinkedIdsCache.get(run);
  if (cached) return cached;
  counters.runLinkedTaskIds++;
  const value = new ReadOnlySetView(compute(run));
  runLinkedIdsCache.set(run, value);
  return value;
}

export function memoRunStats(run, compute) {
  if (!cacheable(run)) return compute(run);
  const cached = runStatsCache.get(run);
  if (cached) return cached;
  counters.runStats++;
  const stats = compute(run);
  const value = Object.freeze({ ...stats, counts: Object.freeze({ ...stats.counts }) });
  runStatsCache.set(run, value);
  return value;
}

export function memoProgressCounts(snapshot, task, run, compute) {
  // A caller without a snapshot (or a standalone run) gets the honest answer
  // without a cache entry; there is no identity to key it on.
  if (!cacheable(snapshot)) return compute();
  let byTask = progressCountsCache.get(snapshot);
  if (!byTask) {
    byTask = new Map();
    progressCountsCache.set(snapshot, byTask);
  }
  const taskKey = cacheable(task) ? task : null;
  let byRun = byTask.get(taskKey);
  if (!byRun) {
    byRun = new Map();
    byTask.set(taskKey, byRun);
  }
  const runKey = cacheable(run) ? run : null;
  if (byRun.has(runKey)) return byRun.get(runKey);
  counters.progressCounts++;
  const counts = compute();
  const value = counts === undefined ? undefined : Object.freeze(counts);
  byRun.set(runKey, value);
  return value;
}

export function memoRunSummary(run, clock, compute) {
  if (!cacheable(run)) return compute();
  let entries = runSummaryCache.get(run);
  if (!entries) {
    entries = [];
    runSummaryCache.set(run, entries);
  }
  for (const entry of entries) {
    if (Object.is(entry.clock, clock)) return entry.summary;
  }
  counters.runSummary++;
  const summary = deepFreeze(compute());
  entries.push({ clock, summary });
  if (entries.length > RUN_SUMMARY_CLOCKS) entries.shift();
  return summary;
}

// Diagnosis and record resolution stat/realpath the store. The 60 fps loop
// repaints the same snapshot many times between accepted reads, so cache one
// resolution per snapshot object and details subject. An accepted read replaces
// the snapshot; mutating it in place is not supported.
//
// Cap: SUBJECT_RESOLUTION_LIMIT resolved subjects per snapshot. A frame paints
// one details subject, so more than a handful only happens when the operator
// cycles selection quickly; the LRU then drops the least recently painted
// subject rather than retaining every key a snapshot ever saw. The WeakMap key
// is the snapshot itself, so an accepted read releases the whole inner cache
// with the old snapshot.
export const SUBJECT_RESOLUTION_LIMIT = 8;
const subjectResolutionCache = new WeakMap();
const subjectResolutionCounters = {
  snapshots: 0,
  hits: 0,
  misses: 0,
  evictions: 0,
  maxEntries: 0,
};

export function subjectResolutionStats() {
  return { limit: SUBJECT_RESOLUTION_LIMIT, ...subjectResolutionCounters };
}

export function memoSubjectResolution(snapshot, key, resolve) {
  if (!cacheable(snapshot)) return resolve();
  let entry = subjectResolutionCache.get(snapshot);
  if (!entry) {
    entry = {
      cache: new BoundedCache(SUBJECT_RESOLUTION_LIMIT, { name: 'subject-resolution' }),
      evictionsSeen: 0,
    };
    subjectResolutionCache.set(snapshot, entry);
    subjectResolutionCounters.snapshots++;
  }
  const cached = entry.cache.get(key);
  if (cached !== undefined) {
    subjectResolutionCounters.hits++;
    return cached;
  }
  subjectResolutionCounters.misses++;
  const resolved = resolve();
  entry.cache.set(key, resolved);
  subjectResolutionCounters.evictions += entry.cache.evictions - entry.evictionsSeen;
  entry.evictionsSeen = entry.cache.evictions;
  if (entry.cache.size > subjectResolutionCounters.maxEntries) {
    subjectResolutionCounters.maxEntries = entry.cache.size;
  }
  return resolved;
}
