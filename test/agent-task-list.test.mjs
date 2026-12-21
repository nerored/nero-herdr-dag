import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { normalizeSnapshot } from '../src/model.mjs';
import { buildOrphanRun, virtualNodeForTask } from '../src/orphan-run.mjs';
import { buildAgentScene, fullStationRoster, graphScene, stationTaskRows } from '../src/graph-scene.mjs';
import { normalizeOmOTask } from '../src/task-data.mjs';

const task = (id, description, status, agent, extra = {}) => ({ id, description, status, agent, ...extra });

test('virtualNodeForTask is pure, defined-only, and preserves all provenance entries', () => {
  const source = Object.freeze(task('t', 'Task', 'running', 'a', { percent: 20, model: 'm', thinking: 'think', reply: 'reply', error: 'err', retries: 2, children: [{ id: 'child' }] }));
  const node = virtualNodeForTask(source);
  assert.deepEqual({ id: node.id, label: node.label, state: node.state, attempt: node.attempt, taskId: node.taskId, task: node.task, percent: node.percent }, { id: 't', label: 'Task', state: 'running', attempt: 1, taskId: 't', task: source, percent: 20 });
  assert.equal(node.model, 'm'); assert.equal(node.retries, 2); assert.deepEqual(node.children, [{ id: 'child' }]);
  assert.equal('error' in node, true); assert.equal('output' in node, false);
  assert.deepEqual(node.provenance, { state: { kind: 'derived', from: 'task.status' }, percent: { kind: 'derived', from: 'task.percent' }, agent: { kind: 'derived', from: 'task.agent' }, model: { kind: 'derived', from: 'task.model' }, thinking: { kind: 'derived', from: 'task.thinking' }, reply: { kind: 'derived', from: 'task.reply' }, error: { kind: 'derived', from: 'task.error' }, retries: { kind: 'derived', from: 'task.retries' } });
});

test('virtualNodeForTask covers simulated, unknown, and completed-derived percent branches', () => {
  const simulated = virtualNodeForTask({ id: 's', status: 'running', percent: 5, provenance: { state: { kind: 'simulated' }, percent: { kind: 'simulated' } } });
  assert.deepEqual(simulated.provenance.state, { kind: 'simulated' }); assert.deepEqual(simulated.provenance.percent, { kind: 'simulated' });
  assert.deepEqual(virtualNodeForTask({ id: 'u', status: 'pending' }).provenance.percent, { kind: 'unknown' });
  assert.deepEqual(virtualNodeForTask({ id: 'c', status: 'completed' }).provenance.percent, { kind: 'derived', from: 'completed status' });
});

test('real roster preserves metrics, linked task data, and memo identity', () => {
  const run = { id: 'r', nodes: [{ id: 'n1', label: 'Zeta node', state: 'pending', agent: 'a', taskId: 't1' }, { id: 'n2', label: 'Beta node', state: 'pending', agent: 'a', taskId: 't2' }, { id: 'n3', state: 'completed', agent: 'b', taskId: 't3' }], tasks: [task('t1', 'Zeta task', 'pending', 'a', { children: [{ id: 'c1' }] }), task('t2', 'Alpha task', 'pending', 'a', { children: [{ id: 'c2' }, { id: 'c3' }] }), task('t3', 'Gamma task', 'completed', 'b')], edges: [{ from: 'n1', to: 'n3' }] };
  const roster = fullStationRoster(run); assert.equal(fullStationRoster(run), roster); assert.notEqual(fullStationRoster({ ...run }), roster);
  assert.equal(roster.stations[0].outCount, 1); assert.equal(roster.stations[1].inCount, 1); assert.equal(roster.handoffs.length, 1);
  assert.equal(roster.stations[0].members[0].task.description, 'Zeta task');
  const rows = stationTaskRows(run, roster.stations[0].key); assert.deepEqual(rows.map(row => row.nodeId), ['n2', 'n1']); assert.deepEqual(rows.map(row => row.task.children.length), [2, 1]);
  assert.equal(graphScene(run, 'agent').stations[0].members[0].task, undefined);
});

test('real node.task linkage works without run.tasks and task descriptions sort first', () => {
  const run = { id: 'node-task', nodes: [{ id: 'n1', label: 'Node Z', state: 'pending', agent: 'a', taskId: 't1', task: task('t1', 'Zeta task', 'pending', 'a', { children: [{ id: 'one' }] }) }, { id: 'n2', label: 'Node A', state: 'pending', agent: 'a', taskId: 't2', task: task('t2', 'Alpha task', 'pending', 'a', { children: [{ id: 'two' }, { id: 'three' }] }) }], edges: [] };
  const roster = fullStationRoster(run); const rows = stationTaskRows(run, roster.stations[0].key); assert.deepEqual(rows.map(row => row.nodeId), ['n2', 'n1']); assert.deepEqual(rows.map(row => row.task.description), ['Alpha task', 'Zeta task']); assert.equal(roster.stations[0].members[0].task, run.nodes[0].task);
});

test('non-object rosters and terminal/waiting primary rules are safe', () => {
  assert.deepEqual(fullStationRoster(null), { perspective: 'agent', runId: undefined, stations: [], handoffs: [] }); assert.deepEqual(fullStationRoster(1), { perspective: 'agent', runId: undefined, stations: [], handoffs: [] });
  const terminal = { id: 'terminal', nodes: [{ id: 'first', state: 'completed', agent: 'a', completedAt: '2026-01-01T00:00:00Z' }, { id: 'second', state: 'completed', agent: 'a', completedAt: '2026-01-02T00:00:00Z' }], edges: [] }; assert.equal(fullStationRoster(terminal).stations[0].primaryKey, 'second');
  const waiting = { id: 'waiting', nodes: [{ id: 'pending', state: 'pending', agent: 'a' }, { id: 'blocked', state: 'blocked', agent: 'a' }, { id: 'paused', state: 'paused', agent: 'a' }], edges: [] }; assert.equal(fullStationRoster(waiting).stations[0].primaryKey, 'paused');
});

test('virtual roster includes complete post-cap membership and exact order', () => {
  const members = Array.from({ length: 4096 }, (_, i) => task(`a${i}`, `A${String(i).padStart(4, '0')}`, 'running', 'A', { startedAt: '2026-01-01T00:00:00Z' })); members.push(task('b4096', 'Zeta', 'pending', 'B'), task('b4097', 'Beta', 'running', 'B', { startedAt: '2026-01-01T00:00:02Z' }), task('b4098', 'Alpha', 'running', 'B', { startedAt: '2026-01-01T00:00:01Z' }), task('b4099', 'Delta', 'completed', 'B', { completedAt: '2026-01-05T00:00:00Z' }));
  const run = buildOrphanRun({ runs: [], tasks: members }); const roster = fullStationRoster(run); const station = roster.stations.find(item => item.agent === 'B'); const stationA = roster.stations.find(item => item.agent === 'A');
  assert.equal(stationA.members.length, 4096); assert.equal(stationA.firstIndex, 0); assert.equal(run.nodes.length, 4096); assert.equal(run.virtual.omittedNodes, 4); assert.equal(station.primaryKey, 'b4097');
  const rows = stationTaskRows(run, station.key, { selectedTaskId: 'b4098' }); assert.deepEqual(rows.map(row => row.taskId), ['b4098', 'b4097', 'b4099', 'b4096']); assert.deepEqual(rows.map(row => row.nodeId), [null, null, null, null]); assert.deepEqual(rows.map(row => row.node), [undefined, undefined, undefined, undefined]); assert.deepEqual(rows.map(row => row.key), ['task:b4098', 'task:b4097', 'task:b4099', 'task:b4096']); assert.deepEqual(rows.filter(row => row.primary).map(row => row.taskId), ['b4097']); assert.deepEqual(rows.filter(row => row.selected).map(row => row.taskId), ['b4098']); assert.deepEqual(rows.map(row => row.primary), [false, true, false, false]); assert.deepEqual(rows.map(row => row.selected), [true, false, false, false]); assert.equal(run.nodes.length, 4096); assert.equal(fullStationRoster(run), roster);
});

test('rows preserve node-only and duplicate task-id keys', () => {
  const run = { id: 'r', nodes: [{ id: 'n1', state: 'pending', agent: 'A', taskId: 'same' }, { id: 'n2', state: 'running', agent: 'A', taskId: 'same' }, { id: 'n3', state: 'blocked', agent: 'A' }], edges: [] }; const rows = stationTaskRows(run, fullStationRoster(run).stations[0].key, { graphFilter: 'blocked' });
  assert.deepEqual(rows.map(row => row.key), ['node:r:n2', 'node:r:n1', 'node:r:n3']); assert.equal(rows.find(row => row.nodeId === 'n3').matched, true); assert.equal(rows.find(row => row.nodeId === 'n3').taskId, null); assert.deepEqual(Object.keys(rows[0]), ['key', 'runId', 'nodeId', 'taskId', 'stationKey', 'node', 'task', 'matched', 'selected', 'primary']);
});

test('null selection and task-backed filters cover post-cap undefined nodes', () => {
  const tasks = Array.from({ length: 4096 }, (_, i) => task(`a${i}`, `A${i}`, 'running', 'A')); tasks.push(task('failed', 'Failed', 'failed', 'B'), task('blocked', 'Blocked', 'blocked', 'B'), task('running', 'Running', 'running', 'B'), task('critical', 'Critical', 'pending', 'B')); const run = buildOrphanRun({ runs: [], tasks }); const station = fullStationRoster(run).stations.find(item => item.agent === 'B');
  assert.equal(stationTaskRows(run, station.key, { selectedNodeId: null, selectedTaskId: 'blocked' }).find(row => row.taskId === 'blocked').selected, true); assert.equal(stationTaskRows(run, station.key, { selectedNodeId: null, selectedTaskId: null }).some(row => row.selected), false);
  for (const [filter, id] of [['failed', 'failed'], ['blocked', 'blocked'], ['running', 'running'], ['critical', 'critical']]) assert.deepEqual(stationTaskRows(run, station.key, { graphFilter: filter, criticalIds: new Set(['critical']) }).filter(row => row.matched).map(row => row.taskId), [id]);
});

test('task-backed row ordering prioritizes running before labels', () => {
  const tasks = Array.from({ length: 4096 }, (_, i) => task(`a${i}`, `A${i}`, 'running', 'A')); tasks.push(task('zeta', 'Alpha', 'pending', 'B'), task('running', 'Zeta', 'running', 'B')); const run = buildOrphanRun({ runs: [], tasks }); const station = fullStationRoster(run).stations.find(item => item.agent === 'B'); assert.deepEqual(stationTaskRows(run, station.key).map(row => row.taskId), ['running', 'zeta']);
});

test('selectedTaskId null never selects node-only null taskId', () => {
  const run = { id: 'node-null', nodes: [{ id: 'node', state: 'pending', agent: 'A' }, { id: 'task-node', state: 'pending', agent: 'A', taskId: 'task' }], edges: [] }; const rows = stationTaskRows(run, fullStationRoster(run).stations[0].key, { selectedTaskId: null }); assert.equal(rows.some(row => row.selected), false);
});

test('frozen real and virtual inputs and cached scene remain unchanged', () => {
  const input = Object.freeze(task('t', 'Frozen', 'running', 'a')); const run = Object.freeze({ id: 'frozen', nodes: Object.freeze([{ id: 'n', state: 'running', agent: 'a', taskId: 't' }]), tasks: Object.freeze([input]), edges: Object.freeze([]) }); const before = JSON.stringify(run); const scene = JSON.stringify(graphScene(run, 'agent')); assert.doesNotThrow(() => fullStationRoster(run)); assert.equal(JSON.stringify(run), before); assert.equal(JSON.stringify(graphScene(run, 'agent')), scene); const virtual = buildOrphanRun({ runs: [], tasks: [Object.freeze(task('v', 'Virtual', 'pending', 'v'))] }); const vb = JSON.stringify(virtual); assert.doesNotThrow(() => fullStationRoster(virtual)); assert.equal(JSON.stringify(virtual), vb);
});

test('category-only host fixture records group into named stations with deterministic rows', () => {
  const records = JSON.parse(readFileSync(new URL('./fixtures/host-category-records.json', import.meta.url), 'utf8'));
  const tasks = records.map(normalizeOmOTask);
  const snapshot = normalizeSnapshot({ version: 3, mode: 'live', connected: true, runs: [], tasks });
  const run = buildOrphanRun(snapshot);
  const roster = fullStationRoster(run);
  assert.ok(roster.stations.length > 1);
  assert.ok(roster.stations.every(station => station.key !== JSON.stringify(['unassigned'])));
  const quick = roster.stations.find(station => station.key === JSON.stringify(['agent', 'quick']));
  assert.ok(quick, 'category-only records group under their category station');
  assert.equal(quick.agent, 'quick');
  const rows = stationTaskRows(run, quick.key);
  assert.equal(rows.length, quick.members.length);
  assert.ok(rows.every(row => row.task?.agent === 'quick'));
  assert.deepEqual(stationTaskRows(run, quick.key).map(row => row.key), rows.map(row => row.key));
  const typed = roster.stations.find(station => station.key === JSON.stringify(['agent', 'explore']));
  assert.ok(typed, 'agent_type records group under their agent_type');
  assert.ok(typed.members.every(member => member.task?.agent === 'explore'));
});

test('station identity keeps literal Unassigned distinct from blank and folded rows', () => {
  const run = { id: 'names', nodes: [{ id: 'literal', state: 'pending', agent: 'Unassigned' }, { id: 'blank', state: 'pending', agent: '' }], edges: [] }; const roster = fullStationRoster(run); assert.equal(roster.stations.length, 2); assert.notEqual(roster.stations[0].key, roster.stations[1].key); assert.equal(stationTaskRows(run, roster.stations[0].key, { foldedStations: new Set([roster.stations[0].key]) }).length, 1);
});

test('task filters and options do not mutate inputs', () => {
  const run = buildOrphanRun({ runs: [], tasks: [task('failed', 'Failed', 'failed', 'A'), task('blocked', 'Blocked', 'blocked', 'A'), task('running', 'Running', 'running', 'A')] }); const before = JSON.stringify(run); const key = fullStationRoster(run).stations[0].key; assert.equal(stationTaskRows(run, key, { graphFilter: 'failed' }).filter(row => row.matched).length, 1); assert.equal(stationTaskRows(run, key, { foldedStations: new Set([key]) }).length, 3); assert.equal(JSON.stringify(run), before);
});

test('real station preserves every scene field and handoff structure', () => {
  const run = { id: 'fields', nodes: [{ id: 'n1', state: 'running', agent: 'A', taskId: 't1' }, { id: 'n2', state: 'completed', agent: 'B', taskId: 't2' }], edges: [{ from: 'n1', to: 'n2' }] };
  const expected = buildAgentScene(run); const actual = fullStationRoster(run);
  assert.deepEqual(actual.stations.map(({ key, agent, firstIndex, aggregateState, primaryNode, triage, inCount, outCount, internalEdgeCount }) => ({ key, agent, firstIndex, aggregateState, primaryNode, triage, inCount, outCount, internalEdgeCount })), expected.stations.map(({ key, agent, firstIndex, aggregateState, primaryNode, triage, inCount, outCount, internalEdgeCount }) => ({ key, agent, firstIndex, aggregateState, primaryNode, triage, inCount, outCount, internalEdgeCount })));
  assert.deepEqual(actual.handoffs, expected.handoffs); assert.equal(actual.stations[0].primaryKey, actual.stations[0].primaryNode.nodeId); assert.equal(stationTaskRows(run, actual.stations[0].key).length, 1);
});

test('task-backed filters retain non-matching rows and expose exact matches', () => {
  const tasks = Array.from({ length: 4096 }, (_, i) => task(`a${i}`, `A${i}`, 'running', 'A')); tasks.push(task('failed', 'Failed', 'failed', 'B'), task('blocked', 'Blocked', 'blocked', 'B'), task('running', 'Running', 'running', 'B'), task('critical', 'Critical', 'pending', 'B'));
  const run = buildOrphanRun({ runs: [], tasks }); const station = fullStationRoster(run).stations.find(s => s.agent === 'B');
  for (const [filter, match] of [['failed', 'failed'], ['blocked', 'blocked'], ['running', 'running'], ['critical', 'critical']]) { const rows = stationTaskRows(run, station.key, { graphFilter: filter, criticalIds: new Set(['critical']) }); assert.equal(rows.length, 4); assert.deepEqual(rows.filter(row => row.matched).map(row => row.taskId), [match]); assert.equal(rows.filter(row => !row.matched).length, 3); }
});

test('virtual roster clone cache is identity-separated and non-aliasing', () => {
  const run = buildOrphanRun({ runs: [], tasks: [task('one', 'One', 'pending', 'A')] }); const clone = { ...run, virtual: { ...run.virtual, members: [...run.virtual.members] }, nodes: [...run.nodes] }; const first = fullStationRoster(run); const second = fullStationRoster(clone);
  assert.notEqual(second, first); assert.equal(fullStationRoster(run), first); assert.equal(fullStationRoster(clone), second); second.stations[0].agent = 'Changed'; assert.equal(first.stations[0].agent, 'A');
});

test('primary flags use member identity when node and task ids collide', () => {
  const run = { id: 'collision', nodes: [{ id: 'same', state: 'pending', agent: 'A', taskId: 'other' }], virtual: { kind: 'orphans', members: [task('same', 'Same task', 'running', 'A'), task('other', 'Other task', 'pending', 'A')] } };
  const roster = fullStationRoster(run); const rows = stationTaskRows(run, roster.stations[0].key); assert.equal(roster.stations[0].primaryKey, 'same'); assert.equal(rows.filter(row => row.primary).length, 1); assert.equal(rows.find(row => row.primary).key, 'task:same'); assert.deepEqual(rows.map(row => row.primary), [true, false]);
});

test('virtual station metadata is preserved and rows retain exact flags', () => {
  const members = [task('a', 'A', 'failed', 'X'), task('b', 'B', 'blocked', 'X'), task('c', 'C', 'running', 'X'), task('d', 'D', 'pending', 'X')]; const run = { id: 'virtual-fields', nodes: [], virtual: { kind: 'orphans', members } }; const station = fullStationRoster(run).stations[0];
  assert.deepEqual(station.triage, { failed: 1, blocked: 1, running: 1 }); assert.equal(station.aggregateState, 'failed'); assert.equal(station.inCount, 0); assert.equal(station.outCount, 0); assert.equal(station.internalEdgeCount, 0); assert.equal(station.handoffs, undefined); assert.equal(station.primaryKey, 'a');
  const rows = stationTaskRows(run, station.key, { selectedTaskId: 'b' }); assert.deepEqual(Object.fromEntries(rows.map(row => [row.taskId, { primary: row.primary, selected: row.selected }])), { a: { primary: true, selected: false }, b: { primary: false, selected: true }, c: { primary: false, selected: false }, d: { primary: false, selected: false } }); assert.equal(rows.filter(row => row.primary).length, 1); assert.equal(rows.filter(row => row.selected).length, 1); assert.equal(rows.length, 4);
});
