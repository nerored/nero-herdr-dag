import { basename, dirname, resolve, sep } from 'node:path';
import { statusLabel, t } from './i18n.mjs';
import { isBlockedState, modeFor, nodeActivity, UNSUCCESSFUL_STATES } from './model.mjs';
import { recordEntry, recordTargetFor, relativeDisplay } from './records.mjs';
import { absolutePath } from './safe-path.mjs';
import { clean } from './text.mjs';
import { defined } from './normalize.mjs';

// States that stop a subject before its nominal goal. They own a diagnosis
// card and a copyable evidence bundle; they never expose a retry action.
export const DIAGNOSIS_STATES = new Set([...UNSUCCESSFUL_STATES, 'paused']);

export const DIAGNOSIS_ACTIONS = Object.freeze(['c', 'p', 'o']);

const SAFE_RELATIVE = /^(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/;

function blockedUpstream(run, node) {
  if (!run || !node) return [];
  const byId = new Map(run.nodes.map(entry => [entry.id, entry]));
  return run.edges
    .filter(edge => edge.to === node.id)
    .map(edge => byId.get(edge.from))
    .filter(upstream => upstream && upstream.state !== 'completed' && upstream.state !== 'skipped')
    .map(upstream => defined({
      id: upstream.id,
      label: upstream.label ?? upstream.id,
      state: upstream.state,
    }));
}

function lastActivity(node, task) {
  const activity = nodeActivity(node ?? task);
  if (activity?.tool) {
    return defined({ kind: 'tool', tool: activity.tool, at: activity.lastAt });
  }
  if (activity?.text) {
    return defined({ kind: 'activity', text: activity.text, at: activity.lastAt });
  }
  const logs = node?.logs ?? task?.logs;
  const line = Array.isArray(logs) ? logs.at(-1) : undefined;
  return line ? { kind: 'log', text: line } : undefined;
}

function artifactEntry(root, artifact) {
  if (!artifact || typeof artifact !== 'object') return undefined;
  const raw = typeof artifact.relativePath === 'string' ? artifact.relativePath.replaceAll('\\', '/') : undefined;
  // statsPath crosses the same Windows/POSIX boundary as relativePath, so the
  // separator normalization must happen before the relative-path gate.
  const rawStats = typeof artifact.statsPath === 'string' ? artifact.statsPath.replaceAll('\\', '/') : undefined;
  // A rejected path keeps its reason instead of collapsing to the same shape
  // as an artifact the producer never recorded. The reason is rendered next to
  // the existing not-recorded line; it never becomes displayable or openable.
  const rejection = reason => defined({
    rejected: reason,
    bytes: artifact.bytes,
    sha256: artifact.sha256,
    statsBytes: artifact.statsBytes,
  });
  if (!raw) return rejection('not-recorded');
  if (!SAFE_RELATIVE.test(raw)) return rejection('unsafe-path');
  const absolute = root ? resolve(root, raw) : undefined;
  const inside = !absolute || !root ? undefined
    : (absolute === resolve(root) || absolute.startsWith(`${resolve(root)}${sep}`));
  if (root && !inside) return rejection('unsafe-path');
  const safeAbsolute = inside ? absolute : undefined;
  return defined({
    relativePath: raw,
    absolute: safeAbsolute,
    display: relativeDisplay(root, safeAbsolute) ?? raw,
    name: basename(raw),
    bytes: artifact.bytes,
    sha256: artifact.sha256,
    statsRelativePath: rawStats || undefined,
    statsAbsolute: root && rawStats && SAFE_RELATIVE.test(rawStats)
      ? resolve(root, rawStats)
      : undefined,
    statsDisplay: rawStats || undefined,
    statsBytes: artifact.statsBytes,
  });
}

// Build the diagnostic view of one details subject from the already normalised
// snapshot. No value is invented: absent fields stay undefined and the renderer
// prints an explicit "not recorded" label.
export function diagnosisFor({ snapshot, run, node, task, subject } = {}) {
  const kind = subject === 'task' || (!node && task) ? 'task' : 'node';
  const entity = kind === 'task' ? task : node;
  const state = kind === 'task' ? task?.status : node?.state;
  if (!entity || !DIAGNOSIS_STATES.has(state)) return null;

  // records.mjs owns record roots, containment, the size cap, and openability.
  // Diagnosis only adds the snapshot document beside the resolved task and
  // checkpoint records so copy/path/open outputs cannot drift.
  const target = recordTargetFor(snapshot, { run, node, task, subject: kind, kind });
  const mode = target?.mode ?? modeFor(snapshot);
  const simulated = target?.simulated ?? (mode === 'demo');
  const taskEntity = kind === 'task' ? task : (node?.task ?? task);
  const taskStatus = taskEntity?.status;
  const nodeState = node?.state;
  const taskId = target?.taskId ?? taskEntity?.id ?? node?.taskId;
  const root = simulated ? undefined : absolutePath(snapshot?.provenance?.taskStateDir);
  const reason = entity.error;
  const blockedBy = isBlockedState(state) ? blockedUpstream(run, node) : [];

  const records = [...(target?.records ?? [])];
  const statePath = simulated ? undefined : absolutePath(snapshot?.provenance?.statePath);
  if (statePath) records.push(recordEntry('snapshot', dirname(statePath), statePath));
  const knownRecords = records.filter(Boolean);

  const terminalAt = kind === 'task' ? taskEntity?.completedAt : node?.completedAt;
  const activity = lastActivity(node ?? taskEntity, taskEntity);
  const terminalMs = terminalAt ? Date.parse(terminalAt) : NaN;
  const beforeStopMs = Number.isFinite(activity?.at) && Number.isFinite(terminalMs) && terminalMs >= activity.at
    ? terminalMs - activity.at
    : undefined;

  return defined({
    kind,
    id: kind === 'task' ? task?.id : node?.id,
    label: kind === 'task' ? task?.description : node?.label,
    taskId,
    state,
    mode,
    simulated,
    statusSources: simulated
      ? [{ token: 'simulated', state }]
      : [
        ...(taskStatus !== undefined ? [{ token: 'task#status', state: taskStatus }] : []),
        ...(nodeState !== undefined ? [{ token: 'node#state', state: nodeState }] : []),
      ],
    mismatch: !simulated && taskStatus !== undefined && nodeState !== undefined && taskStatus !== nodeState,
    reason,
    reasonSource: entity.errorSource,
    reasonKind: entity.errorKind,
    blockedBy,
    terminalAt,
    attempt: Number.isSafeInteger(node?.attempt) && node.attempt > 0 ? node.attempt : undefined,
    failedTurns: node?.failedTurns ?? taskEntity?.failedTurns,
    retries: node?.retries ?? taskEntity?.retries,
    retriesSource: node?.retriesSource ?? taskEntity?.retriesSource,
    lastActivity: activity,
    beforeStopMs,
    artifact: artifactEntry(root, node?.artifact),
    records: knownRecords,
    openPath: target?.openPath,
    owner: 'OmO',
  });
}

function recordRows(diagnosis) {
  return diagnosis.records.flatMap(record => [[record.key, record.absolute]]);
}

function statusSourceToken(token, language) {
  if (token === 'task#status') return t(language, 'diagnosisTaskStatus');
  if (token === 'node#state') return t(language, 'diagnosisNodeState');
  if (token === 'simulated') return t(language, 'diagnosisSimulated');
  return token;
}

function recordLabel(key, language) {
  if (key === 'task') return t(language, 'diagnosisCopyRecord');
  if (key === 'checkpoint') return t(language, 'diagnosisCopyCheckpoint');
  if (key === 'snapshot') return t(language, 'diagnosisCopySnapshot');
  return key;
}

function pathLine(language, label, value) {
  return `${label}: ${value ?? t(language, 'diagnosisCopyNotRecorded')}`;
}

function statusText(diagnosis, language) {
  const state = statusLabel(language, diagnosis.state).toUpperCase();
  if (diagnosis.simulated) {
    return `${t(language, 'diagnosisSimulated')} ${state} (${t(language, 'diagnosisCopyDemo')})`;
  }
  return diagnosis.statusSources
    .map(source => `${statusSourceToken(source.token, language)} ${statusLabel(language, source.state).toUpperCase()}`)
    .join('; ');
}

function reasonText(diagnosis, language) {
  if (diagnosis.reason) return diagnosis.reason;
  if (diagnosis.blockedBy.length) {
    return t(language, 'diagnosisBlockedBy', {
      nodes: diagnosis.blockedBy.map(upstream => `${upstream.label} (${upstream.state})`).join(', '),
    });
  }
  return t(language, 'diagnosisCopyNotRecorded');
}

function reasonSourceText(diagnosis, language) {
  if (diagnosis.reason) return diagnosis.reasonSource ?? 'error';
  if (diagnosis.blockedBy.length) return t(language, 'diagnosisCopyDerivedIncomingEdges');
  return t(language, 'diagnosisCopyNotRecorded');
}

function lastActivityText(diagnosis, language) {
  const activity = diagnosis.lastActivity;
  if (!activity) return t(language, 'diagnosisCopyNotRecorded');
  if (activity.kind === 'tool') {
    return Number.isFinite(activity.at)
      ? `${t(language, 'diagnosisCopyTool')} ${activity.tool} @ ${new Date(activity.at).toISOString()} (${t(language, 'diagnosisCopyStream')})`
      : `${t(language, 'diagnosisCopyTool')} ${activity.tool} (${t(language, 'diagnosisCopyStream')})`;
  }
  const prefix = t(language, activity.kind === 'log' ? 'diagnosisCopyLog' : 'diagnosisCopyActivity');
  return `${prefix} ${activity.text}`;
}

// Plain-text bundle for `c`. LF-separated with no ANSI or control characters.
// The optional language selects the same en/zh vocabulary as the panel.
export function diagnosisCopyText(diagnosis, language = 'en') {
  if (!diagnosis) return undefined;
  const artifact = diagnosis.artifact;
  const notRecorded = t(language, 'diagnosisCopyNotRecorded');
  const lines = [
    t(language, 'diagnosisCopyTitle'),
    `${t(language, 'diagnosisCopySubject')}: ${diagnosis.kind} ${diagnosis.id ?? 'unknown'}${diagnosis.taskId && diagnosis.taskId !== diagnosis.id ? ` / ${t(language, 'diagnosisCopyTask')} ${diagnosis.taskId}` : ''}`,
    `${t(language, 'diagnosisCopyMode')}: ${diagnosis.mode}`,
    `${t(language, 'diagnosisCopyStatus')}: ${statusLabel(language, diagnosis.state).toUpperCase()} (${statusText(diagnosis, language)})`,
    `${t(language, 'diagnosisCopyStatusSource')}: ${diagnosis.statusSources.map(source => statusSourceToken(source.token, language)).join('; ') || notRecorded}`,
    ...(diagnosis.mismatch ? [t(language, 'diagnosisCopyMismatch')] : []),
    `${t(language, 'diagnosisCopyTerminalTime')}: ${diagnosis.terminalAt ?? notRecorded}${diagnosis.terminalAt ? ` (${t(language, 'diagnosisTimeSource')})` : ''}`,
    `${t(language, 'diagnosisCopyLastActivity')}: ${lastActivityText(diagnosis, language)}`,
    `${t(language, 'diagnosisCopyAttempt')}: ${diagnosis.attempt ?? notRecorded}`,
    `${t(language, 'diagnosisCopyFailedTurns')}: ${diagnosis.failedTurns ?? notRecorded}`,
    `${t(language, 'diagnosisCopyRetries')}: ${diagnosis.retries ?? notRecorded}${diagnosis.retries !== undefined ? ` (${diagnosis.retriesSource ?? t(language, 'diagnosisCopyRetriesSourceFallback')})` : ''}`,
    `${t(language, 'diagnosisCopyReason')}: ${reasonText(diagnosis, language)}`,
    `${t(language, 'diagnosisCopyReasonSource')}: ${reasonSourceText(diagnosis, language)}`,
    ...(diagnosis.reasonKind ? [`${t(language, 'diagnosisCopyReasonKind')}: ${diagnosis.reasonKind}`] : []),
    ...(artifact?.absolute
      ? [`${t(language, 'diagnosisCopyArtifact')}: ${artifact.absolute} (${artifact.bytes ?? t(language, 'diagnosisCopySizeNotRecorded')} ${t(language, 'diagnosisCopyBytes')}${artifact.sha256 ? `, sha256 ${artifact.sha256}` : ''})`]
      : [`${t(language, 'diagnosisCopyArtifact')}: ${notRecorded}${artifact?.rejected ? ` (${artifact.rejected})` : ''}`]),
    ...(artifact?.statsAbsolute ? [`${t(language, 'diagnosisCopyArtifactStats')}: ${artifact.statsAbsolute}`] : []),
    ...recordRows(diagnosis).map(([key, absolute]) => pathLine(language, recordLabel(key, language), absolute)),
    `${t(language, 'diagnosisCopyOwner')}: ${diagnosis.owner} (${t(language, 'diagnosisCopyUnavailableActions')})`,
  ];
  return lines.map(line => clean(line).replace(/\s+$/, '')).join('\n');
}

// Paths for `p`. A path is known only when the snapshot supplied an absolute
// store or snapshot root; a cached or demo subject therefore copies nothing.
export function diagnosisPathsText(diagnosis, language = 'en') {
  if (!diagnosis) return undefined;
  const rows = recordRows(diagnosis).map(([key, absolute]) => [recordLabel(key, language), absolute]);
  if (diagnosis.artifact?.absolute) rows.push([t(language, 'diagnosisCopyArtifact'), diagnosis.artifact.absolute]);
  if (diagnosis.artifact?.statsAbsolute) {
    rows.push([t(language, 'diagnosisCopyArtifactStats'), diagnosis.artifact.statsAbsolute]);
  }
  if (!rows.length) return undefined;
  return rows.map(([label, absolute]) => pathLine(language, label, absolute)).join('\n');
}

// The key map is deliberately action-only. There is no retry, resume, unblock,
// or cancel entry, and r/R/Enter are left to their existing non-diagnosis roles.
// The `o` action is resolved in production by recordForKey in records.mjs; this
// compatibility entry stays c/p only so the two modules cannot drift.
export function diagnosisForKey(key, diagnosis, _fs, language = 'en') {
  if (!diagnosis || (key !== 'c' && key !== 'p')) return null;
  if (key === 'c') {
    return { kind: 'copy-diagnosis', text: diagnosisCopyText(diagnosis, language) };
  }
  const text = diagnosisPathsText(diagnosis, language);
  return text ? { kind: 'copy-paths', text } : { kind: 'unavailable', reason: 'no-paths' };
}
