// Shared numeric ceilings for snapshot I/O, record reads, and store scans.
// One owner keeps the host, viewer, and task stores from drifting apart.
export const MAX_RECORD_BYTES = 4 * 1024 * 1024;
export const MAX_STATE_BYTES = 64 * 1024 * 1024;
export const SCAN_BATCH = 8;

export const SNAPSHOT_LIMITS = Object.freeze({
  runs: 256,
  tasks: 8_192,
  nodesPerRun: 4_096,
  edgesPerRun: 16_384,
  rateSamples: 32,
});
