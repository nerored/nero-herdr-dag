import { aggregateEdgeStatus, edgeStatus, entityState, isBlockedState, isFailedState, TERMINAL, UNASSIGNED_KEY } from './model.mjs';
import { nodeMatchesFilter } from './cockpit.mjs';

const WAITING_ORDER = new Map([['paused', 0], ['suspended', 1], ['blocked', 2], ['scheduled', 3], ['pending', 4], ['unknown', 5]]);
const sceneCache = new WeakMap();
const rosterCache = new WeakMap();
// Full-membership task rows per run and station. The value holds every member
// (including post-4096 virtual tasks) so frames only update matched/selected
// flags and slice the visible window; the WeakMap releases the whole run's
// rows with the run object.
const rowsCache = new WeakMap();
const rowCacheCounters = { builds: 0, hits: 0, projectedRows: 0 };

// Instrumentation for the memory/cache tests: how many full-membership row
// projections were built versus reused by stationTaskRows.
export function stationTaskRowsStats() {
  return { ...rowCacheCounters, cache: 'weakmap-run-station' };
}

// 中文说明：站点身份按 agent→agent_type→任务 agent→类别→route.category→任务类别回退；
// 无任何证据才归入 unassigned，且与字面 Unassigned 区分；主成员排序与状态聚合保持确定性。
function normalizeAgent(value) {
  if (value == null) return '';
  return String(value).normalize('NFC').replace(/\s+/gu, ' ').trim();
}

function agentIdentity(node) {
  const taskAgentCategory = node?.task?.provenance?.agent?.kind === 'derived'
    && node.task.provenance.agent.from === 'category';
  const candidates = [
    node?.agent, node?.agent_type, taskAgentCategory ? undefined : node?.task?.agent,
    node?.category, node?.route?.category, node?.task?.category,
  ];
  let label = '';
  for (const candidate of candidates) {
    label = normalizeAgent(candidate);
    if (label) break;
  }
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

// 中文说明：失败成员优先成为工作站主显示（即使在运行中或其它终态成员之后），让失败站在卡片上直接给出失败任务。
function primaryRank(member) {
  const node = member.node ?? member.task;
  const state = entityState(node, 'unknown');
  if (isFailedState(state)) return [0, -(dateFor(node, true) ?? -Infinity), member.index];
  if (state === 'running') return [1, -(dateFor(node, false) ?? -Infinity), member.index];
  if (TERMINAL.has(state)) return [2, -(dateFor(node, true) ?? -Infinity), member.index];
  return [3, WAITING_ORDER.get(state) ?? WAITING_ORDER.get('unknown'), member.index];
}

function comparePrimary(a, b) {
  const ar = primaryRank(a); const br = primaryRank(b);
  for (let i = 0; i < ar.length; i += 1) {
    if (ar[i] !== br[i]) return ar[i] - br[i];
  }
  return 0;
}

function aggregateState(nodes) {
  const states = nodes.map(node => entityState(node, 'unknown'));
  if (states.some(isFailedState)) return 'failed';
  if (states.some(state => state === 'running')) return 'running';
  if (states.some(state => state === 'blocked')) return 'blocked';
  if (states.some(state => state === 'suspended')) return 'suspended';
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
      failed: entities.filter(entity => isFailedState(entityState(entity))).length,
      blocked: entities.filter(entity => isBlockedState(entityState(entity))).length,
      running: entities.filter(entity => entityState(entity) === 'running').length,
    };
    station.inCount = 0; station.outCount = 0; station.internalEdgeCount = 0;
    station.internalFailedCount = 0;
  }
  return stations;
}

export function fullStationRoster(run) {
  if (!run || typeof run !== 'object') {
    return { perspective: 'agent', runId: undefined, stations: [], handoffs: [] };
  }
  const cached = rosterCache.get(run);
  if (cached) return cached;
  const scene = graphScene(run, 'agent');
  const tasksById = new Map((run.tasks ?? []).map(task => [task.id, task]));
  const roster = {
    perspective: 'agent',
    runId: run.id,
    stations: scene.stations.map(station => ({
      ...cloneStation(station),
      members: station.members.map(member => ({ ...member, task: member.task ?? tasksById.get(member.taskId) })),
    })),
    handoffs: scene.handoffs.map(h => ({ ...h, edges: h.edges.map(e => ({ ...e })) })),
  };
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
  if (member.node != null) return nodeMatchesFilter(member.node, graphFilter, criticalIds);
  const status = entityState(task);
  switch (graphFilter) {
    case 'failed': return isFailedState(status);
    case 'blocked': return isBlockedState(status);
    case 'running': return status === 'running';
    case 'critical': return typeof criticalIds?.has === 'function' && criticalIds.has(task?.id ?? member.taskId);
    default: return true;
  }
}

function buildStationTaskRows(run, stationKey, station) {
  const tasksById = new Map((run?.tasks ?? []).map(task => [task.id, task]));
  const primaryKey = rowKey(run?.id, station.primaryNode ?? {});
  const entries = station.members.map(member => {
    const task = member.task ?? member.node?.task ?? tasksById.get(member.taskId);
    const key = rowKey(run?.id, member);
    return {
      member, task, entity: effectiveEntity(member),
      row: {
        key, runId: run?.id, nodeId: member.nodeId ?? null, taskId: member.taskId ?? null,
        stationKey, node: member.node, task, matched: true, selected: false,
        primary: key === primaryKey,
      },
    };
  });
  entries.sort((a, b) => {
    const ar = entityState(a.entity);
    const br = entityState(b.entity);
    if ((br === 'running') !== (ar === 'running')) return Number(br === 'running') - Number(ar === 'running');
    const al = a.task?.description ?? a.row.node?.label ?? a.row.node?.id ?? a.row.taskId;
    const bl = b.task?.description ?? b.row.node?.label ?? b.row.node?.id ?? b.row.taskId;
    return compareLabels(al, bl) || compareLabels(a.row.key, b.row.key);
  });
  const nodeRows = new Map();
  const taskRows = new Map();
  for (const entry of entries) {
    const { row } = entry;
    if (row.nodeId != null) {
      if (!nodeRows.has(row.nodeId)) nodeRows.set(row.nodeId, []);
      nodeRows.get(row.nodeId).push(row);
    }
    if (row.taskId != null) {
      if (!taskRows.has(row.taskId)) taskRows.set(row.taskId, []);
      taskRows.get(row.taskId).push(row);
    }
  }
  return {
    entries, rows: entries.map(entry => entry.row), nodeRows, taskRows,
    allMatched: true, selected: [],
  };
}

export function stationTaskRows(run, stationKey, {
  selectedNodeId, selectedTaskId, graphFilter = 'all', criticalIds = new Set(),
} = {}) {
  const station = fullStationRoster(run).stations.find(item => item.key === stationKey);
  if (!station) return [];
  let byStation = rowsCache.get(run);
  if (!byStation) { byStation = new Map(); rowsCache.set(run, byStation); }
  let entry = byStation.get(stationKey);
  if (!entry) {
    entry = buildStationTaskRows(run, stationKey, station);
    byStation.set(stationKey, entry);
    rowCacheCounters.builds += 1;
    rowCacheCounters.projectedRows += entry.rows.length;
  } else {
    rowCacheCounters.hits += 1;
  }
  if (graphFilter === 'all') {
    if (!entry.allMatched) {
      for (const row of entry.rows) row.matched = true;
      entry.allMatched = true;
    }
  } else {
    for (const item of entry.entries) {
      item.row.matched = stationMemberMatchesFilter(item.member, graphFilter, criticalIds, item.task);
    }
    entry.allMatched = false;
  }
  for (const row of entry.selected) row.selected = false;
  entry.selected = [];
  const selectedRows = selectedNodeId != null
    ? entry.nodeRows.get(selectedNodeId)
    : selectedTaskId != null ? entry.taskRows.get(selectedTaskId) : undefined;
  if (selectedRows) {
    for (const row of selectedRows) { row.selected = true; entry.selected.push(row); }
  }
  return entry.rows;
}

// 中文说明：站间交接线状态：任一端工作站聚合失败时整条交接视为失败；否则按底层节点边状态聚合（全同或 mixed）。
export function stationHandoffStatus(statuses, fromStation, toStation) {
  if (fromStation?.aggregateState === 'failed' || toStation?.aggregateState === 'failed') return 'failed';
  return aggregateEdgeStatus(statuses).status;
}

export function buildAgentScene(run) {
  if (run?.virtual?.kind === 'orphans') {
    return { perspective: 'agent', runId: run.id, stations: virtualStations(run), handoffs: [] };
  }
  const stationsByKey = new Map();
  const nodeStates = new Map();
  const nodes = Array.isArray(run?.nodes) ? run.nodes : [];
  nodes.forEach((node, index) => {
    nodeStates.set(node.id, entityState(node, 'unknown'));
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
      failed: states.filter(node => isFailedState(entityState(node))).length,
      blocked: states.filter(node => isBlockedState(entityState(node))).length,
      running: states.filter(node => entityState(node) === 'running').length,
    };
    station.inCount = 0;
    station.outCount = 0;
    station.internalEdgeCount = 0;
    station.internalFailedCount = 0;
    station.mixedHandoff = false;
  }
  const handoffs = new Map();
  for (const edge of run?.edges ?? []) {
    const from = stationForNode.get(edge.from); const to = stationForNode.get(edge.to);
    if (!from || !to) continue;
    from.outCount += 1; to.inCount += 1;
    if (from === to) {
      from.internalEdgeCount += 1;
      if (edgeStatus(nodeStates.get(edge.from), nodeStates.get(edge.to)) === 'failed') from.internalFailedCount += 1;
      continue;
    }
    const key = JSON.stringify([from.key, to.key]);
    let handoff = handoffs.get(key);
    if (!handoff) {
      handoff = { from: from.key, to: to.key, count: 0, edges: [] };
      handoffs.set(key, handoff);
    }
    handoff.count += 1;
    handoff.edges.push({ fromNode: edge.from, toNode: edge.to });
  }
  // 中文说明：交接线状态由底层节点边聚合；任一端工作站失败时整条交接判为失败；混合状态保留分状态计数，避免误报成单一状态。
  for (const handoff of handoffs.values()) {
    const statuses = handoff.edges.map(({ fromNode, toNode }) =>
      edgeStatus(nodeStates.get(fromNode), nodeStates.get(toNode)));
    const aggregate = aggregateEdgeStatus(statuses);
    handoff.status = stationHandoffStatus(statuses, stationsByKey.get(handoff.from), stationsByKey.get(handoff.to));
    if (!aggregate.statusCounts) continue;
    handoff.statusCounts = aggregate.statusCounts;
    for (const key of [handoff.from, handoff.to]) {
      const station = stationsByKey.get(key);
      if (!station) continue;
      station.mixedHandoff = true;
      station.handoffStatusCounts ??= {};
      for (const status of statuses) {
        station.handoffStatusCounts[status] = (station.handoffStatusCounts[status] ?? 0) + 1;
      }
    }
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

function normalizeCriticalIds(criticalIds) {
  if (criticalIds instanceof Set) return criticalIds;
  if (!Array.isArray(criticalIds)) return new Set();
  try { return new Set(criticalIds); } catch { return new Set(); }
}

export function buildGraphOverlay(scene, {
  selectedNodeId, selectedTaskId, graphFilter = 'all', criticalIds = new Set(), foldedStations = new Set(),
} = {}) {
  const displayByStation = new Map();
  const matchCounts = new Map();
  const nodeMatches = new Map();
  const stations = scene?.stations ?? [];
  const criticalSet = normalizeCriticalIds(criticalIds);
  const allMatch = graphFilter === 'all';
  const members = stations.flatMap(station => station.members);
  const selectedNode = selectedNodeId == null ? undefined
    : members.find(member => member.nodeId != null && member.nodeId === selectedNodeId);
  const selectedTask = selectedNode ? undefined
    : selectedTaskId == null ? undefined
      : members.find(member => member.taskId != null && member.taskId === selectedTaskId);
  const selectedMember = selectedNode ?? selectedTask;
  let selectedStationKey;
  for (const station of stations) {
    const matches = allMatch ? station.members : station.members.filter(member =>
      stationMemberMatchesFilter(member, graphFilter, criticalSet, member.task ?? member.node?.task));
    const matchedSet = allMatch ? null : new Set(matches);
    for (const member of station.members) {
      if (member.nodeId == null) continue;
      nodeMatches.set(member.nodeId, allMatch || matchedSet.has(member));
    }
    matchCounts.set(station.key, { matched: allMatch ? station.members.length : matchedSet.size, total: station.members.length });
    const selected = selectedMember == null ? undefined
      : selectedMember.nodeId != null
        ? station.members.find(member => member.nodeId === selectedMember.nodeId)
        : selectedMember.taskId != null
          ? station.members.find(member => member.taskId === selectedMember.taskId)
          : undefined;
    if (selected) {
      selectedStationKey = station.key;
      displayByStation.set(station.key, selected.node ?? selected.task ?? station.primaryNode?.node ?? station.primaryNode?.task);
      continue;
    }
    const filtered = allMatch ? undefined : matches.slice().sort(comparePrimary)[0];
    const shown = filtered ?? station.primaryNode;
    displayByStation.set(station.key, shown?.node ?? shown?.task);
  }
  return { foldedStations, nodeMatches, matchCounts, selectedStationKey, displayByStation };
}
