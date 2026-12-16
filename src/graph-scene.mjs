import { isBlockedState, isFailedState, TERMINAL } from './model.mjs';
import { nodeMatchesFilter } from './cockpit.mjs';

const UNASSIGNED_KEY = JSON.stringify(['unassigned']);
const WAITING_ORDER = new Map([['paused', 0], ['blocked', 1], ['scheduled', 2], ['pending', 3], ['unknown', 4]]);
const sceneCache = new WeakMap();
const rosterCache = new WeakMap();

function normalizeAgent(value) {
  if (value == null) return '';
  return String(value).normalize('NFC').replace(/\s+/gu, ' ').trim();
}

export function agentIdentity(node) {
  const label = normalizeAgent(node?.agent ?? node?.task?.agent);
  return label ? { key: JSON.stringify(['agent', label]), label } : { key: UNASSIGNED_KEY, label: 'Unassigned' };
}

function dateValue(value) {
  const time = value == null ? NaN : Date.parse(value);
  return Number.isFinite(time) ? time : undefined;
}

function dateFor(node, terminal) {
  const values = terminal ? [node.completedAt, node.updatedAt, node.startedAt] : [node.startedAt];
  for (const value of values) {
    const time = dateValue(value);
    if (time !== undefined) return time;
  }
  return undefined;
}

function primaryRank(member) {
  const node = member.node ?? member.task;
  const state = node?.state ?? node?.status ?? 'unknown';
  if (state === 'running') return [0, -(dateFor(node, false) ?? -Infinity), member.index];
  if (TERMINAL.has(state)) return [1, -(dateFor(node, true) ?? -Infinity), member.index];
  return [2, WAITING_ORDER.get(state) ?? WAITING_ORDER.get('unknown'), member.index];
}

function comparePrimary(a, b) {
  const ar = primaryRank(a); const br = primaryRank(b);
  for (let i = 0; i < ar.length; i += 1) {
    if (ar[i] !== br[i]) return ar[i] - br[i];
  }
  return 0;
}

function aggregateState(nodes) {
  const states = nodes.map(node => node.state ?? node.status ?? 'unknown');
  if (states.some(isFailedState)) return 'failed';
  if (states.some(state => state === 'running')) return 'running';
  if (states.some(isBlockedState)) return 'blocked';
  if (states.some(state => state === 'interrupted')) return 'interrupted';
  if (states.length && states.every(state => TERMINAL.has(state))) {
    return states.every(state => state === 'completed' || state === 'skipped') ? 'completed' : 'cancelled';
  }
  if (states.length && states.every(state => state === 'unknown')) return 'unknown';
  return 'pending';
}

function memberTaskId(node) {
  return node.taskId ?? node.task?.id ?? null;
}

function effectiveEntity(member) { return member.node ?? member.task; }

function cloneMember(member) {
  return { ...member, task: member.task ?? member.node?.task };
}

function cloneStation(station) {
  return {
    ...station,
    label: station.agent,
    primaryKey: station.primaryNode?.nodeId ?? station.primaryNode?.taskId,
    members: station.members.map(member => ({ ...cloneMember(member), task: member.task ?? member.node?.task })),
    triage: { ...station.triage },
  };
}

function virtualStations(run) {
  const nodesByTask = new Map();
  for (const node of Array.isArray(run?.nodes) ? run.nodes : []) {
    const id = node.taskId ?? node.task?.id;
    if (id != null) nodesByTask.set(id, node);
  }
  const byKey = new Map();
  for (const [index, task] of (run?.virtual?.members ?? []).entries()) {
    const identity = agentIdentity({ agent: task.agent, task });
    let station = byKey.get(identity.key);
    if (!station) {
      station = { key: identity.key, agent: identity.label, members: [], firstIndex: index };
      byKey.set(identity.key, station);
    }
    const node = nodesByTask.get(task.id);
    station.members.push({ node, nodeId: node?.id ?? null, taskId: task.id, task, index });
  }
  const stations = [...byKey.values()].sort((a, b) => {
    if (a.key === UNASSIGNED_KEY) return 1;
    if (b.key === UNASSIGNED_KEY) return -1;
    return a.firstIndex - b.firstIndex;
  });
  for (const station of stations) {
    const entities = station.members.map(effectiveEntity);
    station.aggregateState = aggregateState(entities);
    station.primaryNode = station.members.slice().sort(comparePrimary)[0];
    station.primaryKey = station.primaryNode?.nodeId ?? station.primaryNode?.taskId;
    station.label = station.agent;
    station.triage = {
      failed: entities.filter(entity => isFailedState(entity?.state ?? entity?.status)).length,
      blocked: entities.filter(entity => isBlockedState(entity?.state ?? entity?.status)).length,
      running: entities.filter(entity => (entity?.state ?? entity?.status) === 'running').length,
    };
    station.inCount = 0; station.outCount = 0; station.internalEdgeCount = 0;
  }
  return stations;
}

export function fullStationRoster(run) {
  if (!run || typeof run !== 'object') {
    return { perspective: 'agent', runId: undefined, stations: [], handoffs: [] };
  }
  const cached = rosterCache.get(run);
  if (cached) return cached;
  const roster = run.virtual?.kind === 'orphans'
    ? { perspective: 'agent', runId: run.id, stations: virtualStations(run), handoffs: [] }
    : (() => {
      const scene = graphScene(run, 'agent');
      const tasksById = new Map((run.tasks ?? []).map(task => [task.id, task]));
      return { perspective: 'agent', runId: run.id, stations: scene.stations.map(station => ({ ...cloneStation(station), members: station.members.map(member => ({ ...member, task: member.task ?? tasksById.get(member.taskId) })) })), handoffs: scene.handoffs.map(h => ({ ...h, edges: h.edges.map(e => ({ ...e })) })) };
    })();
  rosterCache.set(run, roster);
  return roster;
}

function rowKey(runId, member) {
  return member.nodeId != null ? `node:${runId}:${member.nodeId}` : `task:${member.taskId}`;
}

function compareLabels(a, b) {
  const aa = String(a); const bb = String(b);
  return aa < bb ? -1 : aa > bb ? 1 : 0;
}

// One filter rule for station roster members and task rows. Node-backed
// members reuse the graph's nodeMatchesFilter (including isBlockedState's
// paused handling); task-backed members feed the same triage states through
// the same predicates so roster badges and task rows cannot disagree.
export function stationMemberMatchesFilter(member, graphFilter = 'all', criticalIds = new Set(), task = member?.task ?? member?.node?.task) {
  if (!member || graphFilter === 'all') return true;
  if (member.node !== undefined) return nodeMatchesFilter(member.node, graphFilter, criticalIds);
  const status = task?.status ?? task?.state;
  if (graphFilter === 'failed') return isFailedState(status);
  if (graphFilter === 'blocked') return isBlockedState(status);
  if (graphFilter === 'running') return status === 'running';
  if (graphFilter === 'critical') return criticalIds.has(task?.id ?? member.taskId);
  return false;
}

export function stationTaskRows(run, stationKey, {
  selectedNodeId, selectedTaskId, graphFilter = 'all', criticalIds = new Set(),
} = {}) {
  const station = fullStationRoster(run).stations.find(item => item.key === stationKey);
  if (!station) return [];
  const tasksById = new Map((run?.tasks ?? []).map(task => [task.id, task]));
  const rows = station.members.map(member => {
    const task = member.task ?? member.node?.task ?? tasksById.get(member.taskId);
    const entity = effectiveEntity(member);
    const matched = stationMemberMatchesFilter(member, graphFilter, criticalIds, task);
    return {
      key: rowKey(run?.id, member), runId: run?.id, nodeId: member.nodeId ?? null,
      taskId: member.taskId ?? null, stationKey, node: member.node, task,
      matched, selected: selectedNodeId != null ? member.nodeId === selectedNodeId
        : selectedTaskId != null ? member.taskId === selectedTaskId : false,
      primary: rowKey(run?.id, member) === rowKey(run?.id, station.primaryNode ?? {}), _entity: entity,
    };
  });
  return rows.sort((a, b) => {
    const ar = a._entity?.state ?? a._entity?.status;
    const br = b._entity?.state ?? b._entity?.status;
    if ((br === 'running') !== (ar === 'running')) return Number(br === 'running') - Number(ar === 'running');
    const al = a.task?.description ?? a.node?.label ?? a.node?.id ?? a.taskId;
    const bl = b.task?.description ?? b.node?.label ?? b.node?.id ?? b.taskId;
    return compareLabels(al, bl) || compareLabels(a.key, b.key);
  }).map(({ _entity, ...row }) => row);
}

export function buildAgentScene(run) {
  const stationsByKey = new Map();
  const nodes = Array.isArray(run?.nodes) ? run.nodes : [];
  nodes.forEach((node, index) => {
    const identity = agentIdentity(node);
    let station = stationsByKey.get(identity.key);
    if (!station) {
      station = { key: identity.key, agent: identity.label, members: [], firstIndex: index };
      stationsByKey.set(identity.key, station);
    }
    station.members.push({ node, nodeId: node.id, taskId: memberTaskId(node), task: node.task, index });
  });
  const stations = [...stationsByKey.values()].sort((a, b) => {
    if (a.key === UNASSIGNED_KEY) return 1;
    if (b.key === UNASSIGNED_KEY) return -1;
    return a.firstIndex - b.firstIndex;
  });
  const stationForNode = new Map(stations.flatMap(station => station.members.map(member => [member.nodeId, station])));
  for (const station of stations) {
    const states = station.members.map(member => member.node);
    station.aggregateState = aggregateState(states);
    station.primaryNode = station.members.slice().sort(comparePrimary)[0];
    station.triage = {
      failed: states.filter(node => isFailedState(node.state ?? node.status)).length,
      blocked: states.filter(node => isBlockedState(node.state ?? node.status)).length,
      running: states.filter(node => (node.state ?? node.status) === 'running').length,
    };
    station.inCount = 0;
    station.outCount = 0;
    station.internalEdgeCount = 0;
  }
  const handoffs = new Map();
  for (const edge of run?.edges ?? []) {
    const from = stationForNode.get(edge.from); const to = stationForNode.get(edge.to);
    if (!from || !to) continue;
    from.outCount += 1; to.inCount += 1;
    if (from === to) { from.internalEdgeCount += 1; continue; }
    const key = JSON.stringify([from.key, to.key]);
    let handoff = handoffs.get(key);
    if (!handoff) {
      handoff = { from: from.key, to: to.key, count: 0, edges: [] };
      handoffs.set(key, handoff);
    }
    handoff.count += 1;
    handoff.edges.push({ fromNode: edge.from, toNode: edge.to });
  }
  return {
    perspective: 'agent',
    runId: run?.id,
    stations,
    handoffs: [...handoffs.values()],
  };
}

export function graphScene(run, perspective = 'task') {
  if (perspective !== 'agent') return run;
  let byPerspective = sceneCache.get(run);
  if (!byPerspective) { byPerspective = new Map(); sceneCache.set(run, byPerspective); }
  if (!byPerspective.has(perspective)) byPerspective.set(perspective, buildAgentScene(run));
  return byPerspective.get(perspective);
}

export function sceneSignature(scene, { foldedStations = new Set() } = {}) {
  const folded = [...foldedStations].sort();
  return JSON.stringify({
    perspective: scene?.perspective,
    stations: (scene?.stations ?? []).map(station => ({
      key: station.key,
      members: station.members.map(member => member.nodeId),
      handoffIn: station.inCount,
      handoffOut: station.outCount,
      internal: station.internalEdgeCount,
    })),
    handoffs: (scene?.handoffs ?? []).map(({ from, to, count, edges }) => ({ from, to, count, edges })),
    folded,
  });
}

export function buildGraphOverlay(scene, {
  selectedNodeId, selectedTaskId, graphFilter = 'all', criticalIds = new Set(), foldedStations = new Set(),
} = {}) {
  const displayByStation = new Map();
  const matchCounts = new Map();
  const nodeMatches = new Map();
  const stations = scene?.stations ?? [];
  const selectedNode = selectedNodeId === undefined ? undefined
    : stations.flatMap(station => station.members).find(member => member.nodeId === selectedNodeId);
  const selectedTask = selectedNode ? undefined
    : selectedTaskId === undefined ? undefined
      : stations.flatMap(station => station.members).find(member => member.taskId === selectedTaskId);
  const selectedMember = selectedNode ?? selectedTask;
  let selectedStationKey;
  for (const station of stations) {
    const matches = station.members.filter(member => nodeMatchesFilter(member.node, graphFilter, criticalIds));
    for (const member of station.members) nodeMatches.set(member.nodeId, matches.includes(member));
    matchCounts.set(station.key, { matched: matches.length, total: station.members.length });
    const selected = selectedMember?.nodeId === undefined ? undefined
      : station.members.find(member => member.nodeId === selectedMember.nodeId);
    if (selected) { selectedStationKey = station.key; displayByStation.set(station.key, selected.node); continue; }
    const filtered = graphFilter !== 'all' ? matches.slice().sort(comparePrimary)[0] : undefined;
    displayByStation.set(station.key, (filtered ?? station.primaryNode)?.node);
  }
  return { foldedStations, nodeMatches, matchCounts, selectedStationKey, displayByStation };
}
