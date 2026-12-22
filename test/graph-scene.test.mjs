import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAgentScene, buildGraphOverlay, fullStationRoster, graphScene, sceneSignature, stationMemberMatchesFilter,
} from '../src/graph-scene.mjs';
import { buildOrphanRun } from '../src/orphan-run.mjs';

const node = (id, state, agent, extra = {}) => ({ id, state, agent, ...extra });

test('groups declared nodes by normalized agent and keeps Unassigned collision-free', () => {
  const run = { id: 'r', nodes: [
    node('a', 'pending', '  Café\tOne '),
    node('b', 'running', 'Cafe\u0301 One'),
    node('c', 'completed', 'Unassigned'),
    node('d', 'unknown'),
    node('e', 'pending', undefined, { category: 'oracle', task: { agent: 'child-agent', children: [{ id: 'x' }] } }),
    node('f', 'pending', '  UNASSIGNED  '),
  ], edges: [] };
  const scene = buildAgentScene(run);
  assert.deepEqual(scene.stations.map(station => station.agent), ['Café One', 'Unassigned', 'child-agent', 'UNASSIGNED', 'Unassigned']);
  assert.deepEqual(scene.stations.map(station => station.members.map(member => member.nodeId)), [['a', 'b'], ['c'], ['e'], ['f'], ['d']]);
  assert.notEqual(scene.stations[1].key, scene.stations[2].key);
  assert.notEqual(scene.stations[1].key, scene.stations[4].key);
  assert.deepEqual(scene.stations.map(station => station.key), [
    JSON.stringify(['agent', 'Café One']),
    JSON.stringify(['agent', 'Unassigned']),
    JSON.stringify(['agent', 'child-agent']),
    JSON.stringify(['agent', 'UNASSIGNED']),
    JSON.stringify(['unassigned']),
  ]);
  const categoryOnly = buildAgentScene({ nodes: [node('category-only', 'pending', undefined, { category: 'oracle', model: 'x' })], edges: [] });
  assert.equal(categoryOnly.stations[0].key, JSON.stringify(['agent', 'oracle']));
  assert.equal(categoryOnly.stations[0].agent, 'oracle');
});

test('agent identity follows the full fallback chain with one normalization', () => {
  const scene = buildAgentScene({ id: 'fallback', nodes: [
    { id: 'typed', state: 'pending', agent: '  ', agent_type: '  Cafe\u0301\tOne ', category: 'ignored' },
    { id: 'source-cat', state: 'pending', agent: '', category: ' quick ' },
    { id: 'route', state: 'pending', route: { category: 'deep-high' } },
    { id: 'task-cat', state: 'pending', task: { category: 'architect' } },
    { id: 'task-agent', state: 'pending', agent: 'main', task: { agent: 'child-agent' } },
    { id: 'literal', state: 'pending', agent: 'Unassigned' },
    { id: 'blank', state: 'pending', agent: '   ' },
    { id: 'blank-cat', state: 'pending', agent: '', category: '   ' },
    { id: 'category-conflict', state: 'pending', category: 'node-cat', task: { agent: 'task-cat', category: 'task-cat', provenance: { agent: { kind: 'derived', from: 'category' } } } },
    { id: 'typed-task', state: 'pending', task: { agent: 'task-agent' } },
  ], edges: [] });
  assert.deepEqual(scene.stations.map(station => station.agent), [
    'Café One', 'quick', 'deep-high', 'architect', 'main', 'Unassigned', 'node-cat', 'task-agent', 'Unassigned',
  ]);
  assert.deepEqual(scene.stations.map(station => station.key), [
    JSON.stringify(['agent', 'Café One']),
    JSON.stringify(['agent', 'quick']),
    JSON.stringify(['agent', 'deep-high']),
    JSON.stringify(['agent', 'architect']),
    JSON.stringify(['agent', 'main']),
    JSON.stringify(['agent', 'Unassigned']),
    JSON.stringify(['agent', 'node-cat']),
    JSON.stringify(['agent', 'task-agent']),
    JSON.stringify(['unassigned']),
  ]);
  assert.deepEqual(scene.stations.at(-1).members.map(member => member.nodeId), ['blank', 'blank-cat']);
});

test('aggregate state covers failure, running, blocked, terminal and unknown rules', () => {
  const statuses = ['pending', 'blocked', 'scheduled', 'running', 'paused', 'suspended', 'completed', 'failed', 'cancelled', 'skipped', 'error', 'interrupted', 'lost'];
  for (const state of statuses) {
    const scene = buildAgentScene({ nodes: [node('n', state, `agent-${state}`)], edges: [] });
    const expected = ['failed', 'error', 'lost'].includes(state) ? 'failed'
      : state === 'running' ? 'running' : state === 'suspended' ? 'suspended'
        : ['blocked', 'paused'].includes(state) ? 'blocked'
          : state === 'interrupted' ? 'interrupted' : ['completed', 'skipped'].includes(state) ? 'completed'
            : ['cancelled'].includes(state) ? 'cancelled' : 'pending';
    assert.equal(scene.stations[0].aggregateState, expected, state);
  }
  assert.equal(buildAgentScene({ nodes: [node('u', 'unknown', 'u')], edges: [] }).stations[0].aggregateState, 'unknown');
  const mixed = buildAgentScene({
    nodes: [node('p', 'paused', 'worker'), node('s', 'suspended', 'worker')], edges: [],
  });
  assert.equal(mixed.stations[0].aggregateState, 'suspended');
  const blockedAndSuspended = buildAgentScene({
    nodes: [node('b', 'blocked', 'worker'), node('s', 'suspended', 'worker')], edges: [],
  });
  assert.equal(blockedAndSuspended.stations[0].aggregateState, 'blocked');
});

test('handoffs derive edge status and preserve mixed counts without changing direction', () => {
  const run = { id: 'edge-status', nodes: [
    node('a1', 'running', 'alice'),
    node('a2', 'completed', 'alice'),
    node('b1', 'blocked', 'bob'),
    node('b2', 'completed', 'bob'),
    node('e1', 'skipped', 'erin'),
  ], edges: [
    { from: 'a1', to: 'b1' },
    { from: 'a2', to: 'b2' },
    { from: 'a2', to: 'e1' },
    { from: 'a1', to: 'a2' },
  ] };
  const scene = buildAgentScene(run);
  const byAgent = name => scene.stations.find(station => station.agent === name);
  const alice = byAgent('alice'); const bob = byAgent('bob'); const erin = byAgent('erin');
  const mixed = scene.handoffs.find(edge => edge.from === alice.key && edge.to === bob.key);
  assert.equal(mixed.count, 2);
  assert.equal(mixed.status, 'mixed');
  assert.deepEqual(mixed.statusCounts, { blocked: 1, passed: 1 });
  assert.deepEqual(mixed.edges, [{ fromNode: 'a1', toNode: 'b1' }, { fromNode: 'a2', toNode: 'b2' }]);
  const passed = scene.handoffs.find(edge => edge.from === alice.key && edge.to === erin.key);
  assert.equal(passed.status, 'passed');
  assert.equal(passed.statusCounts, undefined);
  assert.equal(alice.mixedHandoff, true);
  assert.deepEqual(alice.handoffStatusCounts, { blocked: 1, passed: 1 });
  assert.equal(erin.mixedHandoff, false);
  assert.equal(alice.internalEdgeCount, 1);
});

test('failed station forces incident handoffs failed and keeps internal failure details', () => {
  const run = { id: 'failed-station', nodes: [
    node('d1', 'completed', 'deep', { completedAt: '2026-01-01T03:00:00Z' }),
    node('u1', 'completed', 'high', { completedAt: '2026-01-01T01:00:00Z' }),
    node('u2', 'failed', 'high', { completedAt: '2026-01-01T02:00:00Z' }),
    node('u3', 'skipped', 'high', { completedAt: '2026-01-01T03:30:00Z' }),
  ], edges: [
    { from: 'd1', to: 'u3' }, { from: 'u1', to: 'u3' }, { from: 'u3', to: 'd1' }, { from: 'u2', to: 'u3' },
  ] };
  const scene = buildAgentScene(run);
  const deep = scene.stations.find(station => station.agent === 'deep');
  const high = scene.stations.find(station => station.agent === 'high');
  assert.equal(high.aggregateState, 'failed');
  assert.equal(high.internalEdgeCount, 2);
  assert.equal(high.internalFailedCount, 1);
  assert.equal(high.primaryNode.nodeId, 'u2', 'failed member becomes the station primary display');
  assert.equal(deep.primaryNode.nodeId, 'd1');
  assert.equal(deep.internalFailedCount, 0);
  assert.deepEqual(scene.handoffs.map(handoff => [handoff.from, handoff.to, handoff.status]), [
    [deep.key, high.key, 'failed'],
    [high.key, deep.key, 'failed'],
  ], 'both directions of a failed station handoff are failed');
  const healthy = buildAgentScene({ id: 'healthy', nodes: [
    node('x', 'completed', 'alpha'), node('y', 'skipped', 'beta'),
  ], edges: [{ from: 'x', to: 'y' }] });
  assert.equal(healthy.handoffs[0].status, 'passed', 'healthy cross-station handoffs stay passed');
  const mixed = buildAgentScene({ id: 'mixed-failed', nodes: [
    node('a1', 'failed', 'alice'), node('a2', 'completed', 'alice'),
    node('b1', 'blocked', 'bob'), node('b2', 'completed', 'bob'),
  ], edges: [{ from: 'a1', to: 'b1' }, { from: 'a2', to: 'b2' }] });
  const alice = mixed.stations.find(station => station.agent === 'alice');
  assert.equal(mixed.handoffs[0].status, 'failed');
  assert.deepEqual(mixed.handoffs[0].statusCounts, { failed: 1, passed: 1 });
  assert.equal(alice.mixedHandoff, true);
  assert.deepEqual(alice.handoffStatusCounts, { failed: 1, passed: 1 });
});

test('primary selection, handoffs, opposite directions, cycles and overlays are deterministic', () => {
  const run = { id: 'cycle', nodes: [
    node('a1', 'running', 'a', { startedAt: '2026-01-01T00:00:00Z', taskId: 'ta' }),
    node('a2', 'completed', 'a', { completedAt: '2026-01-03T00:00:00Z', taskId: 'ta2' }),
    node('b1', 'blocked', 'b', { taskId: 'tb' }),
    node('b2', 'pending', 'b', { taskId: 'tb2' }),
  ], edges: [{ from: 'a1', to: 'b1' }, { from: 'a2', to: 'b2' }, { from: 'b1', to: 'a1' }, { from: 'a1', to: 'a2' }] };
  const scene = graphScene(run, 'agent');
  assert.equal(scene.stations[0].primaryNode.nodeId, 'a1');
  assert.equal(scene.stations[1].primaryNode.nodeId, 'b1');
  assert.deepEqual(scene.handoffs.map(edge => [edge.from, edge.to, edge.count]), [
    [scene.stations[0].key, scene.stations[1].key, 2], [scene.stations[1].key, scene.stations[0].key, 1],
  ]);
  assert.equal(scene.stations[0].internalEdgeCount, 1);
  assert.equal(scene.stations[0].outCount, 3);
  assert.equal(scene.stations[1].inCount, 2);
  const overlay = buildGraphOverlay(scene, { selectedTaskId: 'tb2', graphFilter: 'blocked' });
  assert.equal(overlay.selectedStationKey, scene.stations[1].key);
  assert.equal(overlay.displayByStation.get(scene.stations[1].key).id, 'b2');
  assert.deepEqual([...overlay.matchCounts.values()], [{ matched: 0, total: 2 }, { matched: 1, total: 2 }]);
  const selectedNodeOverlay = buildGraphOverlay(scene, { selectedNodeId: 'a2' });
  assert.equal(selectedNodeOverlay.selectedStationKey, scene.stations[0].key);
  assert.equal(selectedNodeOverlay.displayByStation.get(scene.stations[0].key).id, 'a2');
  assert.equal(buildGraphOverlay(scene, { graphFilter: 'failed' }).displayByStation.get(scene.stations[0].key).id, 'a1');
  const structuralBefore = JSON.stringify(scene);
  buildGraphOverlay(scene, { selectedNodeId: 'b1', graphFilter: 'running' });
  assert.equal(JSON.stringify(scene), structuralBefore);
  assert.equal(graphScene(run, 'agent'), scene);
  assert.equal(graphScene(run, 'task'), run);
  const secondScene = buildAgentScene(JSON.parse(JSON.stringify(run)));
  assert.equal(sceneSignature(scene), sceneSignature(secondScene));
  assert.notEqual(sceneSignature(scene), sceneSignature(scene, { foldedStations: new Set([scene.stations[0].key]) }));
});

test('primary precedence handles status priority, dates, ties and missing dates', () => {
  const scene = buildAgentScene({ nodes: [
    node('pending', 'pending', 'agent', { startedAt: 'not-a-date' }),
    node('scheduled', 'scheduled', 'agent'),
    node('paused', 'paused', 'agent'),
    node('blocked', 'blocked', 'agent'),
    node('terminal-old', 'completed', 'agent', { completedAt: '2026-01-01T00:00:00Z' }),
    node('terminal-new', 'skipped', 'agent', { completedAt: '2026-01-02T00:00:00Z' }),
    node('running-old', 'running', 'agent', { startedAt: '2026-01-01T00:00:00Z' }),
    node('running-new', 'running', 'agent', { startedAt: '2026-01-03T00:00:00Z' }),
  ], edges: [] });
  assert.equal(scene.stations[0].primaryNode.nodeId, 'running-new');
  const waiting = buildAgentScene({ nodes: [
    node('pending', 'pending', 'agent', { startedAt: 'not-a-date' }),
    node('scheduled', 'scheduled', 'agent'),
    node('paused', 'paused', 'agent'),
    node('blocked', 'blocked', 'agent'),
  ], edges: [] });
  assert.equal(waiting.stations[0].primaryNode.nodeId, 'paused');
  const tie = buildAgentScene({ nodes: [
    node('first', 'running', 'agent', { startedAt: '2026-01-01T00:00:00Z' }),
    node('second', 'running', 'agent', { startedAt: '2026-01-01T00:00:00Z' }),
  ], edges: [] });
  assert.equal(tie.stations[0].primaryNode.nodeId, 'first');
});

test('orphan-like edge-free runs and input immutability are supported', () => {
  const run = { id: 'orphan:tasks', nodes: [node('x', 'unknown')], edges: [] };
  const before = JSON.stringify(run);
  const scene = buildAgentScene(run);
  assert.equal(scene.handoffs.length, 0);
  assert.equal(scene.stations[0].aggregateState, 'unknown');
  assert.equal(JSON.stringify(run), before);
});

test('overlay construction cannot mutate frozen structural scenes', () => {
  const run = { id: 'frozen', nodes: [node('a', 'running', 'a', { taskId: 'ta' })], edges: [] };
  const scene = buildAgentScene(run);
  Object.freeze(scene.stations[0].members);
  Object.freeze(scene.stations[0]);
  Object.freeze(scene.stations);
  Object.freeze(scene);
  assert.doesNotThrow(() => buildGraphOverlay(scene, { selectedTaskId: 'ta', graphFilter: 'running' }));
  assert.equal(scene.stations[0].members.length, 1);
  assert.equal(scene.stations[0].primaryNode.nodeId, 'a');
});

test('overlay construction does not mutate cached station members or structural arrays', () => {
  const run = { id: 'cached', nodes: [
    node('a', 'running', 'a', { taskId: 'ta' }),
    node('b', 'pending', 'a', { taskId: 'tb' }),
  ], edges: [] };
  const scene = graphScene(run, 'agent');
  const station = scene.stations[0];
  const beforeMembers = station.members.map(member => member.nodeId);
  const beforeStations = scene.stations.map(item => item.key);
  const beforeSignature = sceneSignature(scene);
  const overlay = buildGraphOverlay(scene, { selectedNodeId: 'b', graphFilter: 'running' });
  assert.equal(overlay.displayByStation.get(station.key).id, 'b');
  assert.deepEqual(station.members.map(member => member.nodeId), beforeMembers);
  assert.deepEqual(scene.stations.map(item => item.key), beforeStations);
  assert.equal(sceneSignature(scene), beforeSignature);
});

test('overlay selection resolves node ids globally before duplicate task ids', () => {
  const scene = buildAgentScene({ nodes: [node('a', 'pending', 'first', { taskId: 'shared' }), node('d1', 'running', 'second', { taskId: 'shared' })], edges: [] });
  const overlay = buildGraphOverlay(scene, { selectedNodeId: 'd1', selectedTaskId: 'shared' });
  assert.equal(overlay.selectedStationKey, scene.stations[1].key);
  assert.equal(overlay.displayByStation.get(scene.stations[1].key).id, 'd1');
  assert.equal(overlay.nodeMatches.get('d1'), true);
});

test('overlay selected node beats an earlier same-task member in its station', () => {
  const scene = buildAgentScene({ nodes: [node('first', 'pending', 'agent', { taskId: 'shared' }), node('later', 'running', 'agent', { taskId: 'shared' })], edges: [] });
  const overlay = buildGraphOverlay(scene, { selectedNodeId: 'later', selectedTaskId: 'shared' });
  assert.equal(overlay.displayByStation.get(scene.stations[0].key).id, 'later');
});

test('overlay filter precedence selects highest-priority matching member and reports triage', () => {
  const scene = buildAgentScene({ nodes: [node('primary', 'pending', 'agent', { taskId: 'primary' }), node('failed', 'failed', 'agent', { taskId: 'failed' }), node('blocked', 'blocked', 'agent', { taskId: 'blocked' }), node('running', 'running', 'agent', { taskId: 'running' })], edges: [] });
  const overlay = buildGraphOverlay(scene, { graphFilter: 'critical', criticalIds: new Set(['blocked', 'running']) });
  assert.equal(overlay.displayByStation.get(scene.stations[0].key).id, 'running');
  assert.deepEqual(scene.stations[0].triage, { failed: 1, blocked: 1, running: 1 });
  assert.deepEqual(overlay.matchCounts.get(scene.stations[0].key), { matched: 2, total: 4 });
  assert.equal(overlay.nodeMatches.get('blocked'), true);
  assert.equal(overlay.nodeMatches.get('primary'), false);
});

test('post-4096 virtual stations share full projection and task-aware overlay semantics', () => {
  const tasks = Array.from({ length: 4096 }, (_, index) => ({
    id: `a${index}`, description: `A${String(index).padStart(4, '0')}`, status: 'running', agent: 'A',
  }));
  tasks.push(
    { id: 'b4096', description: 'Zeta', status: 'pending', agent: 'B' },
    { id: 'b4097', description: 'Beta', status: 'running', agent: 'B' },
    { id: 'b4098', description: 'Alpha', status: 'running', agent: 'B' },
    { id: 'b4099', description: 'Delta', status: 'completed', agent: 'B' },
    { id: 'b4100', description: 'Failed', status: 'failed', agent: 'B' },
  );
  const run = buildOrphanRun({ runs: [], tasks });
  const scene = graphScene(run, 'agent');
  const roster = fullStationRoster(run);
  const shape = stations => stations.map(station => ({
    key: station.key,
    members: station.members.map(member => [member.nodeId, member.taskId]),
  }));
  assert.deepEqual(shape(scene.stations), shape(roster.stations), 'scene and roster project identical full stations');
  const stationB = scene.stations.find(station => station.agent === 'B');
  assert.ok(stationB, 'the post-4096 station is present in the Agent scene');
  assert.equal(stationB.members.length, 5);
  assert.ok(stationB.members.every(member => member.nodeId == null));
  for (const [filter, criticalIds] of [
    ['failed', new Set()], ['blocked', new Set()], ['running', new Set()],
    ['critical', new Set(['b4100'])], ['critical', new Set()], ['unknown-filter', new Set()],
  ]) {
    const overlay = buildGraphOverlay(scene, { graphFilter: filter, criticalIds });
    const matched = stationB.members.filter(member => stationMemberMatchesFilter(member, filter, criticalIds)).length;
    assert.equal(overlay.matchCounts.get(stationB.key).matched, matched, `${filter} matched count agrees`);
    assert.equal(overlay.matchCounts.get(stationB.key).total, stationB.members.length);
    assert.ok(overlay.displayByStation.get(stationB.key), `${filter} still displays a task-only member`);
  }
  assert.doesNotThrow(() => buildGraphOverlay(scene, { graphFilter: 'critical', criticalIds: null }));
  for (const malformed of [{ has: () => true }, { has: 'not-a-function' }, {}, 42, 'blocked']) {
    assert.doesNotThrow(() => buildGraphOverlay(scene, { graphFilter: 'critical', criticalIds: malformed }), `malformed criticalIds ${String(malformed)} does not throw`);
    const overlay = buildGraphOverlay(scene, { graphFilter: 'critical', criticalIds: malformed });
    assert.equal(overlay.matchCounts.get(stationB.key).matched, 0, `malformed criticalIds ${String(malformed)} matches nothing`);
    assert.ok(overlay.displayByStation.get(stationB.key), `malformed criticalIds ${String(malformed)} still displays a task-only member`);
    assert.doesNotThrow(() => stationMemberMatchesFilter(stationB.members[0], 'critical', malformed), `malformed criticalIds ${String(malformed)} is safe in member filter`);
  }
  const arrayCritical = buildGraphOverlay(scene, { graphFilter: 'critical', criticalIds: ['b4100'] });
  assert.equal(arrayCritical.matchCounts.get(stationB.key).matched, 1, 'array criticalIds preserve critical filter semantics');
  assert.equal(arrayCritical.displayByStation.get(stationB.key).id, 'b4100');
  const failed = buildGraphOverlay(scene, { graphFilter: 'failed' });
  assert.equal(failed.displayByStation.get(stationB.key).id, 'b4100');
  assert.equal(failed.displayByStation.get(stationB.key).description, 'Failed');
  const selected = buildGraphOverlay(scene, { selectedTaskId: 'b4098' });
  assert.equal(selected.selectedStationKey, stationB.key);
  assert.equal(selected.displayByStation.get(stationB.key).id, 'b4098');
  assert.equal(selected.displayByStation.get(stationB.key).description, 'Alpha');
  assert.equal(selected.nodeMatches.has(null), false);
  assert.equal(selected.nodeMatches.has(undefined), false);
  const nodeBacked = buildGraphOverlay(scene, { selectedNodeId: 'a0' });
  assert.equal(nodeBacked.selectedStationKey, JSON.stringify(['agent', 'A']));
  assert.equal(nodeBacked.displayByStation.get(nodeBacked.selectedStationKey).id, 'a0');
});

test('terminal primary selection falls back through completed updated and started dates', () => {
  const scene = buildAgentScene({ nodes: [node('missing', 'completed', 'agent'), node('started', 'completed', 'agent', { startedAt: '2026-01-02T00:00:00Z' }), node('updated', 'completed', 'agent', { updatedAt: '2026-01-03T00:00:00Z', startedAt: '2026-01-01T00:00:00Z' })], edges: [] });
  assert.equal(scene.stations[0].primaryNode.nodeId, 'updated');
  const missingLast = buildAgentScene({ nodes: [node('dated', 'completed', 'agent', { completedAt: '2026-01-01T00:00:00Z' }), node('missing', 'completed', 'agent')], edges: [] });
  assert.equal(missingLast.stations[0].primaryNode.nodeId, 'dated');
});
