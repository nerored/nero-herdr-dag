import { isBlockedState, isFailedState, TERMINAL } from './model.mjs';
import { nodeMatchesFilter } from './cockpit.mjs';

const UNASSIGNED_KEY = JSON.stringify(['unassigned']);
const WAITING_ORDER = new Map([['paused', 0], ['blocked', 1], ['scheduled', 2], ['pending', 3], ['unknown', 4]]);
const sceneCache = new WeakMap();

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
  const node = member.node;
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
  return node.taskId ?? node.task?.id;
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
    station.members.push({ node, nodeId: node.id, taskId: memberTaskId(node), index });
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
