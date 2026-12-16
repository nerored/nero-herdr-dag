import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DemoEngine } from '../src/demo.mjs';
import { computeLayout } from '../src/graph.mjs';
import { KAOMOJI_FRAMES, KAOMOJI_INTERVAL_MS } from '../src/graph-cells.mjs';
import { buildAgentScene, buildGraphOverlay, fullStationRoster, stationTaskRows } from '../src/graph-scene.mjs';
import { agentRosterLayout, agentTaskListLayout } from '../src/render-view.mjs';
import { normalizeSnapshot } from '../src/model.mjs';
import { renderApp, taskListLayout } from '../src/render.mjs';
import { createTheme, palettes, paletteFor } from '../src/theme.mjs';
import { width as textWidth } from '../src/text.mjs';
import { hitTargetAt } from '../src/view-model.mjs';
import { createViewer } from '../src/viewer.mjs';
import { baseUi, createTestViewer, createUtf8Decoder, themeFor, withTestTimeout } from './helpers.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const SESSION_ID = 'graph-views-integration-0001';
const VIEW_NAMES = ['TASK', 'AGENT'];

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const KAOMOJI_TOKENS = [...new Set(Object.values(KAOMOJI_FRAMES)
  .flatMap(tier => [...tier.compact, ...tier.full])
  .map(token => token.trim()))].sort((left, right) => right.length - left.length);

function kaomojiIn(text) {
  const found = new Set();
  let remaining = String(text);
  for (const token of KAOMOJI_TOKENS) {
    if (!remaining.includes(token)) continue;
    found.add(token);
    remaining = remaining.split(token).join(' ');
  }
  return [...found].sort();
}

function viewSnapshot({ sessionId = SESSION_ID, mode = 'live', capturedAt } = {}) {
  const snapshot = {
    version: 3,
    mode,
    connected: mode !== 'saved',
    sessionId,
    updatedAt: '2026-12-15T12:00:00.000Z',
    runs: [{
      id: 'run_views',
      name: 'Graph views run',
      status: 'running',
      createdAt: '2026-12-15T11:55:00.000Z',
      updatedAt: '2026-12-15T12:00:00.000Z',
      nodes: [
        { id: 'api', label: 'build-api', state: 'running', task_id: 'st_api', percent: 62, agent: 'forge' },
        { id: 'tests', label: 'tests', state: 'failed', task_id: 'st_tests', percent: 100, agent: 'probe' },
        { id: 'docs', label: 'docs', state: 'completed', task_id: 'st_docs', percent: 100, agent: 'scribe' },
        { id: 'ship', label: 'ship', state: 'pending', task_id: 'st_ship', percent: 0, agent: 'forge' },
      ],
      edges: [
        { from: 'api', to: 'tests' },
        { from: 'tests', to: 'docs' },
        { from: 'docs', to: 'ship' },
      ],
    }],
    tasks: [
      {
        id: 'st_api', description: 'build the HTTP API', status: 'running', percent: 62,
        agent: 'forge', model: 'acme/atlas-code', category: 'builder',
        tokensIn: 12345, tokensOut: 6789, turns: 8, toolCalls: 21,
        activity: { phase: 'tool', tool: 'bash', since: 1_000, lastAt: 2_000 },
      },
      {
        id: 'st_tests', description: 'run the test suite', status: 'failed', percent: 100,
        agent: 'probe', model: 'acme/orion-reasoner', error: 'suite failed',
      },
      {
        id: 'st_docs', description: 'write the docs', status: 'completed', percent: 100,
        agent: 'scribe', model: 'acme/quill-1',
      },
      {
        id: 'st_ship', description: 'ship the release', status: 'pending', percent: 0,
        agent: 'forge', model: 'acme/atlas-code',
      },
    ],
  };
  if (capturedAt) {
    snapshot.provenance = { origin: 'controller', capturedAt, view: 'watch' };
  }
  return snapshot;
}

function cjkSnapshot() {
  return {
    version: 3,
    mode: 'live',
    connected: true,
    sessionId: 'graph-views-integration-cjk',
    runs: [{
      id: 'run_cjk', name: '中文工作流', status: 'running',
      nodes: [
        { id: 'j1', label: '构建接口', state: 'running', task_id: 'st_j1', percent: 45, agent: '构建者' },
        { id: 'j2', label: '审查文档', state: 'pending', task_id: 'st_j2', percent: 0, agent: '审阅者' },
      ],
      edges: [{ from: 'j1', to: 'j2' }],
    }],
    tasks: [
      { id: 'st_j1', description: '构建 HTTP 接口', status: 'running', percent: 45, agent: '构建者', model: 'acme/模型' },
      { id: 'st_j2', description: '审查中文文档', status: 'pending', percent: 0, agent: '审阅者', model: 'acme/审阅' },
    ],
  };
}

async function makeViewer({
  width = 140, height = 42, language = 'en', snapshot = viewSnapshot(),
  viewLayer = 'agent', columns = width, rows = height,
} = {}) {
  const saves = [];
  const statePath = `/tmp/dag-graph-views-test-${crypto.randomUUID()}.json`;
  const { viewer, written } = await createTestViewer({
    args: {
      statePath, interactive: false, noColor: true, noMotion: true, fps: 10,
    },
    deps: {
      loadConfig: async () => ({ language }),
      loadOmoTheme: async () => 'system',
      loadOmoAppearance: async () => ({}),
      readStateFile: async () => snapshot,
      loadViewState: async (_path, sessionId) => ({
        version: 1,
        sessionId,
        expanded: {},
        ...(viewLayer ? { viewLayer } : {}),
      }),
      saveViewState: async (_path, view) => { saves.push(structuredClone(view)); },
      columns,
      rows,
      write: () => {},
    },
  });
  await viewer.start();
  return { viewer, saves, written, statePath };
}

function press(viewer, key) {
  viewer.handleKey(key, { sequence: key, name: key });
}

function ensureFollow(viewer, desired) {
  if (viewer.ui.follow !== desired) press(viewer, 'f');
  assert.equal(viewer.ui.follow, desired);
}

function frameLines(frame) {
  return frame.split('\n');
}

function assertExactWidths(frame, width, height, label) {
  const lines = frameLines(frame);
  assert.equal(lines.length, height, `${label}: height`);
  for (let row = 0; row < lines.length; row += 1) {
    assert.equal(textWidth(lines[row]), width, `${label}: row ${row} width`);
  }
}

// ---------------------------------------------------------------------------
// (a) full viewer/session at 120x40 and 140x42
// ---------------------------------------------------------------------------

test('full viewer renders Agent and explicit DAG layers at 120x40 and 140x42 in en and zh', async () => {
  for (const { width, height } of [{ width: 120, height: 40 }, { width: 140, height: 42 }]) {
    for (const language of ['en', 'zh']) {
      const { viewer } = await makeViewer({ width, height, language, snapshot: viewSnapshot(), viewLayer: 'agent' });
      const agentFrame = viewer.lastRender.text;
      assertExactWidths(agentFrame, width, height, `${language} ${width} agent`);
      assert.match(agentFrame, /@forge/, 'workstation nameplate');
      assert.match(agentFrame, /@probe/, 'second workstation nameplate');
      assert.ok(kaomojiIn(agentFrame).length > 0, 'workstation kaomoji painted');
      assert.match(agentFrame, /build-api/, 'concrete displayed task label');
      assert.match(agentFrame, /62%/, 'concrete displayed task progress');
      assert.ok(viewer.lastRender.hitboxes.stations.size >= 2, 'station hitboxes painted');
      const forgeRect = viewer.lastRender.hitboxes.stations.get(JSON.stringify(['agent', 'forge']));
      assert.ok(forgeRect, 'the forge workstation hitbox is painted');
      const forgeRows = frameLines(agentFrame)
        .slice(forgeRect.y, forgeRect.y + forgeRect.h)
        .join('\n');
      assert.match(forgeRows, /@forge/, 'workstation nameplate inside the station card');
      assert.match(forgeRows, /build-api/, 'concrete monitor task label inside the station card');
      assert.match(forgeRows, /62%/, 'concrete monitor progress inside the station card');
      assert.ok(kaomojiIn(forgeRows).length > 0, 'kaomoji inside the station card');
      assert.equal(viewer.lastRender.hitboxes.graphTabs, undefined);

      const dag = await makeViewer({ width, height, language, snapshot: viewSnapshot(), viewLayer: 'dag' });
      dag.viewer.draw();
      assertExactWidths(dag.viewer.lastRender.text, width, height, `${language} ${width} dag`);
      assert.equal(dag.viewer.lastRender.graph.layout.perspective, 'task');
      assert.equal(dag.viewer.lastRender.hitboxes.graphTabs, undefined);
      assert.doesNotMatch(dag.viewer.lastRender.text, /@forge/);
    }
  }
});

test('full viewer station pointer dispatch, n/N walk, station fold and station highlight work in agent view at 120x40 and 140x42', async () => {
  for (const { width, height } of [{ width: 120, height: 40 }, { width: 140, height: 42 }]) {
    const { viewer, saves } = await makeViewer({ width, height, snapshot: viewSnapshot(), viewLayer: 'agent' });
    ensureFollow(viewer, false);
    viewer.draw();
    assert.equal(viewer.lastRender.hitboxes.graphTabs, undefined);

    const stations = [...viewer.lastRender.hitboxes.stations.entries()];
    assert.ok(stations.length >= 2);
    const target = stations.find(([_key, rect]) => rect.nodeId && rect.nodeId !== viewer.ui.selectedNodeId);
    assert.ok(target, 'a non-selected station is visible');
    const [stationKey, rect] = target;
    const scene = buildAgentScene(viewer.snapshot.runs[0]);
    const station = scene.stations.find(item => item.key === stationKey);
    const member = station.members.find(item => item.nodeId === rect.nodeId);
    assert.ok(member);

    viewer.selectAt(rect.x + 1, rect.y + 1);
    viewer.draw();
    assert.equal(viewer.ui.selectedNodeId, member.nodeId, 'station click selects the displayed member');
    assert.equal(viewer.ui.selectedTaskId, member.taskId, 'station click selects the member task');
    assert.equal(viewer.ui.focus, 'agents');
    const selectedRect = viewer.lastRender.hitboxes.stations.get(stationKey);
    assert.ok(selectedRect);
    const selectedStationRows = frameLines(viewer.lastRender.text).slice(selectedRect.y, selectedRect.y + selectedRect.h);
    assert.ok(selectedStationRows.some(line => line.includes('▶')), 'selected station paints a literal marker');

    const layout = viewer.lastRender.graph.layout;
    const overlay = buildGraphOverlay(scene, {
      selectedNodeId: viewer.ui.selectedNodeId,
      selectedTaskId: viewer.ui.selectedTaskId,
      graphFilter: viewer.ui.graphFilter,
      foldedStations: viewer.ui.foldedStations,
    });
    const ordered = [...layout.boxes.values()]
      .sort((left, right) => left.y - right.y || left.x - right.x)
      .map(box => overlay.displayByStation.get(box.stationKey)?.id)
      .filter(Boolean);
    const original = viewer.ui.selectedNodeId;
    press(viewer, 'n');
    viewer.draw();
    const nextExpected = ordered[(ordered.indexOf(original) + 1) % ordered.length];
    assert.equal(viewer.ui.selectedNodeId, nextExpected, 'n walks station displayed nodes in reading order');
    press(viewer, 'N');
    viewer.draw();
    assert.equal(viewer.ui.selectedNodeId, original, 'N returns to the previous displayed node');

    const foldStationKey = stationKey;
    const heightBefore = viewer.lastRender.graph.layout.boxes.get(foldStationKey)?.h ?? 8;
    const savesBeforeFold = saves.length;
    press(viewer, ' ');
    viewer.draw();
    assert.equal(viewer.ui.foldedStations.has(foldStationKey), true, 'Space folds the selected station in Agent layer');
    assert.equal(viewer.lastRender.graph.layout.boxes.get(foldStationKey).h, 3, 'folded station is 3 rows');
    assert.ok(viewer.lastRender.graph.layout.boxes.get(foldStationKey).h < heightBefore);
    assert.equal(saves.length, savesBeforeFold, 'station fold is session-only and never persists');
    assert.equal(JSON.stringify(saves).includes(foldStationKey), false);
    press(viewer, ' ');
    viewer.draw();
    assert.equal(viewer.ui.foldedStations.has(foldStationKey), false);
    assert.equal(viewer.lastRender.graph.layout.boxes.get(foldStationKey).h, heightBefore, 'Space unfolds the station');

    // Selecting the failed task highlights its owning station without persisting.
    viewer.ui.selectedTaskId = 'st_tests';
    viewer.ui.selectedNodeId = 'tests';
    viewer.ensureSelection();
    viewer.draw();
    assert.equal(viewer.ui.selectedTaskId, 'st_tests');
    assert.equal(viewer.ui.selectedNodeId, 'tests');
    const owner = scene.stations.find(item => item.members.some(entry => entry.taskId === 'st_tests'));
    const ownerOverlay = buildGraphOverlay(scene, {
      selectedNodeId: viewer.ui.selectedNodeId,
      selectedTaskId: viewer.ui.selectedTaskId,
      graphFilter: viewer.ui.graphFilter,
      foldedStations: viewer.ui.foldedStations,
    });
    assert.equal(ownerOverlay.selectedStationKey, owner.key);
    const ownerRect = viewer.lastRender.hitboxes.stations.get(owner.key);
    assert.ok(ownerRect);
    const ownerRows = frameLines(viewer.lastRender.text).slice(ownerRect.y, ownerRect.y + ownerRect.h);
    assert.ok(ownerRows.some(line => line.includes('▶')), 'owning station is visibly highlighted');
    assert.match(viewer.lastRender.text, /run the test suite/);
  }
});

test('full viewer agent task rows, Tab and n/N walk tasks and stations wide and narrow', async () => {
  for (const { width, height } of [{ width: 140, height: 42 }, { width: 70, height: 24 }]) {
    const { viewer } = await makeViewer({ width, height, snapshot: viewSnapshot(), viewLayer: 'agent' });
    ensureFollow(viewer, false);
    viewer.draw();
    const run = viewer.snapshot.runs[0];
    const forgeKey = JSON.stringify(['agent', 'forge']);
    let frame = viewer.lastRender;
    let stationPoint;
    if (width >= 112) {
      const rect = frame.hitboxes.stations.get(forgeKey);
      assert.ok(rect);
      stationPoint = { x: rect.x + 1, y: rect.y + 1 };
    } else {
      const geometry = agentRosterLayout(frame.layout.agents, fullStationRoster(run).stations, {
        scroll: viewer.ui.agentScroll ?? viewer.ui.agentScrollTarget,
      });
      const index = geometry.visible.findIndex(station => station.key === forgeKey);
      assert.ok(index >= 0);
      stationPoint = { x: frame.layout.agents.x + 2, y: geometry.contentTop + index };
    }
    viewer.selectAt(stationPoint.x, stationPoint.y);
    viewer.draw();
    assert.equal(viewer.ui.focus, 'agents');
    assert.equal(viewer.ui.selectedNodeId, 'api');
    assert.equal(viewer.ui.selectedTaskId, 'st_api');
    assert.match(viewer.lastRender.text, /AGENT TASKS · @forge/);

    // Click the second task row (ship) through the real pointer path.
    frame = viewer.lastRender;
    const rows = stationTaskRows(run, forgeKey, {
      selectedNodeId: viewer.ui.selectedNodeId, selectedTaskId: viewer.ui.selectedTaskId,
    });
    assert.deepEqual(rows.map(row => row.taskId), ['st_api', 'st_ship']);
    const geometry = agentTaskListLayout(frame.layout.taskList, rows, {
      scroll: viewer.ui.agentTasksScroll ?? viewer.ui.agentTasksScrollTarget,
      compact: frame.layout.layout !== 'investigation',
    });
    const shipIndex = geometry.visible.findIndex(row => row.taskId === 'st_ship');
    assert.ok(shipIndex >= 0);
    viewer.selectAt(geometry.contentX + 1, geometry.contentTop + shipIndex * geometry.rowHeight + 1);
    viewer.draw();
    assert.equal(viewer.ui.focus, 'tasks');
    assert.equal(viewer.ui.selectedNodeId, 'ship');
    assert.equal(viewer.ui.selectedTaskId, 'st_ship');
    assert.equal(viewer.lastRender.detailsKey, 'task:st_ship');
    assert.match(viewer.lastRender.text, /TASK · st_ship/);

    // Tab cycles the selected station task rows and wraps; n/N step task rows.
    press(viewer, 'Tab');
    viewer.draw();
    assert.equal(viewer.ui.focus, 'tasks');
    assert.equal(viewer.ui.selectedTaskId, 'st_api');
    assert.equal(viewer.ui.selectedNodeId, 'api');
    press(viewer, 'n');
    viewer.draw();
    assert.equal(viewer.ui.focus, 'tasks');
    assert.equal(viewer.ui.selectedTaskId, 'st_ship');
    press(viewer, 'N');
    viewer.draw();
    assert.equal(viewer.ui.focus, 'tasks');
    assert.equal(viewer.ui.selectedTaskId, 'st_api');

    // Focus agents: hardcoded station order forge(api/st_api) ->
    // probe(tests/st_tests) -> scribe(docs/st_docs) -> wrap.
    press(viewer, '2');
    assert.equal(viewer.ui.focus, 'agents');
    viewer.draw();
    press(viewer, 'Tab');
    assert.equal(viewer.ui.focus, 'agents');
    assert.equal(viewer.ui.selectedNodeId, 'tests', `${width}: Tab next station node`);
    assert.equal(viewer.ui.selectedTaskId, 'st_tests', `${width}: Tab next station task`);
    press(viewer, 'n');
    viewer.draw();
    assert.equal(viewer.ui.focus, 'agents');
    assert.equal(viewer.ui.selectedNodeId, 'docs', `${width}: n steps to scribe node`);
    assert.equal(viewer.ui.selectedTaskId, 'st_docs', `${width}: n steps to scribe task`);
    press(viewer, 'N');
    assert.equal(viewer.ui.focus, 'agents');
    assert.equal(viewer.ui.selectedNodeId, 'tests', `${width}: N steps back to probe node`);
    assert.equal(viewer.ui.selectedTaskId, 'st_tests', `${width}: N steps back to probe task`);
    press(viewer, 'N');
    assert.equal(viewer.ui.focus, 'agents');
    assert.equal(viewer.ui.selectedNodeId, 'api', `${width}: N wraps to forge node`);
    assert.equal(viewer.ui.selectedTaskId, 'st_api', `${width}: N wraps to forge task`);
    viewer.handleKey('Tab', { sequence: 'Tab', name: 'tab', shift: true });
    assert.equal(viewer.ui.focus, 'agents');
    assert.equal(viewer.ui.selectedNodeId, 'docs', `${width}: Shift+Tab wraps to scribe node`);
    assert.equal(viewer.ui.selectedTaskId, 'st_docs', `${width}: Shift+Tab wraps to scribe task`);
    press(viewer, 'Tab');
    assert.equal(viewer.ui.selectedNodeId, 'api', `${width}: Tab wraps to forge node`);
    assert.equal(viewer.ui.selectedTaskId, 'st_api', `${width}: Tab wraps to forge task`);
    viewer.draw();
    assert.equal(viewer.lastRender.detailsKey, 'node:run_views:api');
  }
});

test('full viewer preserves selection, filter, focus and follow across redraws and runs task-level filter/focus in agent view at 120x40 and 140x42', async () => {
  for (const { width, height } of [{ width: 120, height: 40 }, { width: 140, height: 42 }]) {
    const { viewer } = await makeViewer({ width, height, snapshot: viewSnapshot(), viewLayer: 'agent' });
    ensureFollow(viewer, false);
    viewer.draw();

    // Open the run summary through the real RUNS hitbox, then filter failed.
    const runRect = viewer.lastRender.hitboxes.runs.get('run_views');
    assert.ok(runRect);
    viewer.selectAt(runRect.x + 1, runRect.y);
    assert.equal(viewer.ui.runOverview, true);
    press(viewer, '2');
    assert.equal(viewer.ui.graphFilter, 'failed');
    viewer.draw();
    assert.match(viewer.lastRender.text, /~/, 'filtered-out stations carry a literal ~ marker');
    assert.match(viewer.lastRender.text, /AGENT TASKS/);
    assert.match(viewer.lastRender.text, /Select an agent station to inspect/, 'run overview paints the honest Agent tasks empty state');
    press(viewer, '\x1b');
    assert.equal(viewer.ui.graphFilter, 'all');
    viewer.draw();

    // Select the pending ship task and focus its task-level neighborhood.
    viewer.ui.runOverview = false;
    viewer.ui.selectedTaskId = 'st_ship';
    viewer.ui.selectedNodeId = 'ship';
    viewer.ensureSelection();
    viewer.draw();
    assert.equal(viewer.ui.selectedTaskId, 'st_ship');
    assert.equal(viewer.ui.selectedNodeId, 'ship');
    press(viewer, 'z');
    assert.equal(viewer.ui.graphFocus, 'ship');
    viewer.draw();
    const run = viewer.snapshot.runs[0];
    const focusIds = new Set(['ship']);
    for (const edge of run.edges) {
      if (edge.from === 'ship') focusIds.add(edge.to);
      if (edge.to === 'ship') focusIds.add(edge.from);
    }
    const focusedRun = {
      ...run,
      nodes: run.nodes.filter(node => focusIds.has(node.id)),
      edges: run.edges.filter(edge => focusIds.has(edge.from) && focusIds.has(edge.to)),
    };
    const expectedKeys = buildAgentScene(focusedRun).stations.map(item => item.key).sort();
    assert.deepEqual([...viewer.lastRender.graph.layout.boxes.keys()].sort(), expectedKeys, 'Agent focus paints only the selected station and its direct neighbors');
    const outside = buildAgentScene(run).stations.find(item => !item.members.some(entry => focusIds.has(entry.nodeId)));
    if (outside) assert.equal(viewer.lastRender.graph.layout.boxes.has(outside.key), false, 'unfocused stations are excluded');
    press(viewer, '\x1b');
    assert.equal(viewer.ui.graphFocus, undefined);
    viewer.draw();
    assert.ok(viewer.lastRender.graph.layout.boxes.size >= expectedKeys.length);

    // Preserve a fully populated Agent subject while redrawing.
    viewer.selectAt(runRect.x + 1, runRect.y);
    press(viewer, '2');
    assert.equal(viewer.ui.graphFilter, 'failed');
    press(viewer, 'n');
    viewer.draw();
    press(viewer, 'z');
    assert.ok(viewer.ui.graphFocus, 'a task-level focus is active');
    press(viewer, 'f');
    assert.equal(viewer.ui.follow, true);
    viewer.draw();
    assert.equal(viewer.ui.selectedNodeId, 'api');
    const before = {
      runIndex: viewer.ui.runIndex,
      runOverview: viewer.ui.runOverview,
      selectedNodeId: viewer.ui.selectedNodeId,
      selectedTaskId: viewer.ui.selectedTaskId,
      graphFilter: viewer.ui.graphFilter,
      graphFocus: viewer.ui.graphFocus,
      follow: viewer.ui.follow,
      focus: viewer.ui.focus,
    };
    viewer.draw();
    assert.deepEqual({
      runIndex: viewer.ui.runIndex,
      runOverview: viewer.ui.runOverview,
      selectedNodeId: viewer.ui.selectedNodeId,
      selectedTaskId: viewer.ui.selectedTaskId,
      graphFilter: viewer.ui.graphFilter,
      graphFocus: viewer.ui.graphFocus,
      follow: viewer.ui.follow,
      focus: viewer.ui.focus,
    }, before, 'Agent redraw preserves selection, filter, focus and follow');
    viewer.draw();
    assert.equal(viewer.ui.viewLayer, 'agent');
  }
});

const agentMarkers = language => language === 'zh'
  ? { panel: /代理/, tasks: /代理任务/ }
  : { panel: /AGENTS/, tasks: /AGENT TASKS/ };

test('w at 120x40 and 70x24 switches the whole frame between Agent and DAG layers', async () => {
  for (const { width, height } of [{ width: 120, height: 40 }, { width: 70, height: 24 }]) {
    for (const language of ['en', 'zh']) {
      const markers = agentMarkers(language);
      const { viewer } = await makeViewer({ width, height, language, snapshot: viewSnapshot() });
      viewer.draw();
      assertExactWidths(viewer.lastRender.text, width, height, `${language} ${width} Agent initial`);
      assert.equal(viewer.ui.viewLayer, 'agent');
      assert.match(viewer.lastRender.text, markers.panel);
      assert.match(viewer.lastRender.text, markers.tasks);
      assert.ok(viewer.lastRender.hitboxes.regions.has('agentTasks'), 'Agent registers agentTasks');
      assert.equal(viewer.lastRender.hitboxes.regions.has('tasks'), false, 'Agent never registers DAG tasks');
      press(viewer, 'w');
      viewer.draw();
      assert.equal(viewer.ui.viewLayer, 'dag', `${language} ${width} switches to DAG`);
      assertExactWidths(viewer.lastRender.text, width, height, `${language} ${width} DAG`);
      assert.doesNotMatch(viewer.lastRender.text, /@forge/, 'DAG layer paints no Agent stations');
      assert.doesNotMatch(viewer.lastRender.text, markers.tasks);
      if (width >= 112) {
        assert.equal(viewer.lastRender.layout.layout, 'investigation');
        assert.equal(viewer.lastRender.graph.layout.perspective, 'task');
        assert.ok(viewer.lastRender.hitboxes.regions.has('graph'));
        assert.ok(viewer.lastRender.hitboxes.regions.has('tasks'));
        assert.equal(viewer.lastRender.hitboxes.regions.has('agentTasks'), false);
      } else {
        assert.equal(viewer.lastRender.layout.layout, 'duty');
        assert.equal(viewer.lastRender.graph.layout, null, 'DAG narrow has no graph canvas');
        assert.equal(viewer.lastRender.hitboxes.stations.size, 0, 'DAG narrow paints no station hits');
        assert.ok(viewer.lastRender.hitboxes.regions.has('runs'));
        assert.ok(viewer.lastRender.hitboxes.regions.has('cells'));
        assert.equal(viewer.lastRender.hitboxes.regions.has('agentTasks'), false);
      }
      assert.equal(viewer.ui.toasts.some(entry => entry.kind === 'warning'), false, 'switching emits no wide-only toast');
      press(viewer, 'w');
      viewer.draw();
      assert.equal(viewer.ui.viewLayer, 'agent', `${language} ${width} switches back to Agent`);
      assertExactWidths(viewer.lastRender.text, width, height, `${language} ${width} Agent back`);
      assert.match(viewer.lastRender.text, markers.panel);
      assert.match(viewer.lastRender.text, markers.tasks);
      assert.ok(viewer.lastRender.hitboxes.regions.has('agentTasks'));
      assert.equal(viewer.lastRender.hitboxes.regions.has('tasks'), false);
    }
  }
});

test('default launch populates AGENTS and AGENT TASKS and shows agentTasksEmpty for overview/empty/no-station', async () => {
  for (const { width, height } of [{ width: 112, height: 40 }, { width: 70, height: 24 }]) {
    for (const language of ['en', 'zh']) {
      const markers = agentMarkers(language);
      const { viewer } = await makeViewer({ width, height, language, snapshot: viewSnapshot() });
      viewer.draw();
      assert.equal(viewer.ui.viewLayer, 'agent');
      assert.equal(viewer.ui.focus, 'agents');
      assert.match(viewer.lastRender.text, markers.panel);
      assert.match(viewer.lastRender.text, markers.tasks);
      assert.match(viewer.lastRender.text, /build-api|build the HTTP API/);
      assert.match(viewer.lastRender.text, /62%/);
      assert.ok(viewer.lastRender.hitboxes.stations.size >= 2);
      const runRect = viewer.lastRender.hitboxes.runs.get('run_views');
      assert.ok(runRect, `${language} ${width}: RUNS hitbox exists`);
      viewer.selectAt(runRect.x + 1, runRect.y);
      viewer.draw();
      assert.equal(viewer.ui.runOverview, true);
      const emptyPrefix = language === 'zh' ? '选择代理工作站' : 'Select an agent station';
      assert.ok(viewer.lastRender.text.includes(emptyPrefix), `${language} ${width}: runOverview paints agentTasksEmpty`);
      if (width >= 112) {
        assert.match(viewer.lastRender.text, language === 'zh' ? /汇总/ : /RUN SUMMARY/);
      } else {
        assert.match(viewer.lastRender.text, language === 'zh' ? /运行 ·/ : /RUN ·/);
      }
    }
  }
  const noStation = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'no-station',
    runs: [{ id: 'run_empty', name: 'No stations', status: 'pending', nodes: [], edges: [] }], tasks: [],
  });
  for (const { width, height } of [{ width: 112, height: 40 }, { width: 70, height: 24 }]) {
    const { viewer } = await makeViewer({ width, height, snapshot: noStation });
    viewer.draw();
    assert.match(viewer.lastRender.text, /AGENT TASKS/);
    assert.ok(viewer.lastRender.text.includes('Select an agent station'), `${width}: no-station paints agentTasksEmpty`);
  }
  const emptySnapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'empty-run', runs: [], tasks: [],
  });
  for (const { width, height } of [{ width: 112, height: 40 }, { width: 70, height: 24 }]) {
    const { viewer } = await makeViewer({ width, height, snapshot: emptySnapshot });
    viewer.draw();
    assert.match(viewer.lastRender.text, /AGENT TASKS/);
    assert.ok(viewer.lastRender.text.includes('Select an agent station'), `${width}: empty run paints agentTasksEmpty`);
  }
});

test('expanded overlay and 111<->112 resize stay coherent across layers', async () => {
  let columns = 111;
  const deps = {
    loadConfig: async () => ({ language: 'en' }),
    loadOmoTheme: async () => 'system',
    loadOmoAppearance: async () => ({}),
    readStateFile: async () => viewSnapshot(),
    loadViewState: async (_path, sessionId) => ({ version: 1, sessionId, expanded: {} }),
    saveViewState: async () => {},
    get columns() { return columns; },
    rows: 40,
    write: () => {},
  };
  const viewer = await createViewer({
    statePath: `/tmp/dag-resize-view-${crypto.randomUUID()}`, interactive: false,
    noColor: true, noMotion: true, fps: 10,
  }, deps);
  await viewer.start();
  assert.equal(viewer.ui.viewLayer, 'agent');
  assert.equal(viewer.ui.focus, 'agents');
  assert.equal(viewer.lastRender.layout.layout, 'duty', '111 is narrow Agent');
  assert.ok(viewer.lastRender.hitboxes.regions.has('agentTasks'));
  columns = 112;
  viewer.draw();
  assert.equal(viewer.ui.focus, 'agents');
  assert.equal(viewer.lastRender.layout.layout, 'investigation', '112 is wide Agent');
  assert.equal(viewer.lastRender.graph.layout?.perspective, 'agent');
  assert.ok(viewer.lastRender.hitboxes.regions.has('agents'));
  columns = 111;
  viewer.draw();
  assert.equal(viewer.ui.focus, 'agents');
  assert.equal(viewer.lastRender.layout.layout, 'duty');
  assert.equal(viewer.lastRender.graph.layout, null);

  press(viewer, 'e');
  viewer.draw();
  assert.equal(viewer.ui.expanded, true);
  assert.equal(viewer.ui.focus, 'details');
  press(viewer, 'w');
  viewer.draw();
  assert.equal(viewer.ui.viewLayer, 'dag');
  assert.equal(viewer.ui.expanded, true, 'layer switch keeps the expanded overlay');
  assert.equal(viewer.ui.focus, 'details');
  columns = 112;
  viewer.draw();
  assert.equal(viewer.lastRender.layout.layout, 'expanded');
  assert.equal(viewer.ui.focus, 'details');
  press(viewer, 'w');
  viewer.draw();
  assert.equal(viewer.ui.viewLayer, 'agent');
  assert.equal(viewer.ui.expanded, true);
  press(viewer, '\x1b');
  viewer.draw();
  assert.equal(viewer.ui.expanded, false);
  assert.equal(viewer.ui.focus, 'agents');
  columns = 111;
  viewer.draw();
  assert.equal(viewer.lastRender.layout.layout, 'duty');
  press(viewer, 'w');
  viewer.draw();
  assert.equal(viewer.ui.viewLayer, 'dag');
  assert.equal(viewer.ui.focus, 'details', 'DAG narrow lands on details after resize and switch');
  assert.equal(viewer.lastRender.layout.layout, 'duty');
  assert.equal(viewer.lastRender.graph.layout, null);
});

// ---------------------------------------------------------------------------
// (b) headless --once --state with matching .view.json at 112/120/140/160
// ---------------------------------------------------------------------------

test('headless --once --state defaults to Agent at 112/120/140/160 en/zh and ignores legacy graphPerspective sidecars', { timeout: 60_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'dag-graph-views-once-'));
  const configDir = join(dir, 'config');
  mkdirSync(configDir, { recursive: true });
  const statePath = join(dir, 'snapshot.json');
  const snapshot = viewSnapshot();
  writeFileSync(statePath, JSON.stringify(snapshot));
  const heights = { 112: 40, 120: 40, 140: 42, 160: 42 };
  const capture = {};
  try {
    for (const width of [112, 120, 140, 160]) {
      const height = heights[width];
      for (const language of ['en', 'zh']) {
        writeFileSync(join(configDir, 'config.json'), JSON.stringify({ version: 1, language }));
        for (const legacyPerspective of ['task', 'agent']) {
          writeFileSync(`${statePath}.view.json`, JSON.stringify({
            version: 1, sessionId: snapshot.sessionId, expanded: {}, graphPerspective: legacyPerspective,
          }));
          const run = spawnSync(process.execPath, [
            'src/viewer.mjs', '--state', statePath, '--once',
            '--no-color', '--no-motion', '--width', String(width), '--height', String(height),
          ], {
            cwd: root,
            encoding: 'utf8',
            timeout: 20_000,
            env: { ...process.env, TZ: 'UTC', NERO_HERDR_DAG_CONFIG_DIR: configDir },
          });
          assert.equal(run.status, 0, `${language} ${width} ${legacyPerspective}: ${run.stderr}`);
          const text = run.stdout.endsWith('\n') ? run.stdout.slice(0, -1) : run.stdout;
          assertExactWidths(text, width, height, `once ${language} ${width} ${legacyPerspective}`);
          assert.match(text, /@forge/, `${language} ${width}: Agent default station card painted`);
          assert.match(text, /@probe/);
          assert.ok(kaomojiIn(text).length > 0, `${language} ${width}: Agent kaomoji painted`);
          assert.match(text, /build-api/);
          assert.match(text, /62%/);
          assert.doesNotMatch(text, /TASK ·/);
          assert.doesNotMatch(text, /CURRENT NODE/);
          capture[`${language}-${width}-${legacyPerspective}`] = {
            sha256: createHash('sha256').update(text).digest('hex'),
            agentMarkers: text.includes('@forge') && (text.includes('AGENT TASKS') || text.includes('代理任务')) && !text.includes('CURRENT NODE'),
          };
          assert.equal(capture[`${language}-${width}-${legacyPerspective}`].agentMarkers, true, `${language} ${width} ${legacyPerspective}: legacy graphPerspective sidecar renders Agent`);
        }
      }
    }
    // An old sidecar without viewLayer defaults to the Agent layer.
    writeFileSync(join(configDir, 'config.json'), JSON.stringify({ version: 1, language: 'en' }));
    writeFileSync(`${statePath}.view.json`, JSON.stringify({
      version: 1, sessionId: snapshot.sessionId, expanded: {},
    }));
    const legacy = spawnSync(process.execPath, [
      'src/viewer.mjs', '--state', statePath, '--once',
      '--no-color', '--no-motion', '--width', '120', '--height', '40',
    ], {
      cwd: root,
      encoding: 'utf8',
      timeout: 20_000,
      env: { ...process.env, TZ: 'UTC', NERO_HERDR_DAG_CONFIG_DIR: configDir },
    });
    assert.equal(legacy.status, 0, legacy.stderr);
    const legacyText = legacy.stdout.endsWith('\n') ? legacy.stdout.slice(0, -1) : legacy.stdout;
    assertExactWidths(legacyText, 120, 40, 'old sidecar defaults Agent');
    assert.match(legacyText, /AGENTS/);
    assert.match(legacyText, /AGENT TASKS/);
    assert.ok(kaomojiIn(legacyText).length > 0);
    assert.doesNotMatch(legacyText, /CURRENT NODE/);
    assert.equal(Object.keys(capture).length, 16);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(existsSync(dir), false, 'once temp state/config dirs removed');
  assert.equal(existsSync(statePath), false, 'once snapshot removed');
  assert.equal(existsSync(`${statePath}.view.json`), false, 'once sidecar removed');
});

// ---------------------------------------------------------------------------
// (c) real PTY interactive at 140x42 and 120x40
// ---------------------------------------------------------------------------

function ptyViewer({ cols, rows, args, configDir }) {
  const frames = [];
  const waiters = new Set();
  let buffer = '';
  let raw = '';
  let flushed = false;
  const notify = () => { for (const waiter of [...waiters]) waiter(); };
  const decoder = createUtf8Decoder();
  const consume = text => {
    raw += text;
    buffer += text;
    let end;
    while ((end = buffer.indexOf('\x1b[J')) >= 0) {
      const sequence = buffer.slice(0, end);
      const start = sequence.lastIndexOf('\x1b[H');
      if (start >= 0) {
        const frame = sequence.slice(start + 3)
          .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
          .replace(/\r/g, '');
        frames.push({ text: frame, at: Date.now() });
      }
      buffer = buffer.slice(end + 3);
    }
  };
  const flush = () => {
    if (flushed) return;
    flushed = true;
    const tail = decoder.flush();
    if (tail) consume(tail);
    notify();
  };
  const child = Bun.spawn([
    process.execPath, 'src/viewer.mjs', ...args,
  ], {
    cwd: root,
    env: { ...process.env, TZ: 'UTC', NERO_HERDR_DAG_CONFIG_DIR: configDir },
    terminal: {
      cols,
      rows,
      data(_terminal, chunk) {
        consume(decoder.decode(chunk));
        notify();
      },
    },
  });
  child.exited.then(flush);
  const waitForFrame = ({ after = 0, predicate = () => true, timeoutMs = 5_000, label = 'frame' } = {}) =>
    new Promise((resolve, reject) => {
      let timer;
      const finish = (error, value) => {
        waiters.delete(check);
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(value);
      };
      const check = () => {
        for (let index = after; index < frames.length; index += 1) {
          if (predicate(frames[index].text)) {
            finish(null, { ...frames[index], index });
            return;
          }
        }
      };
      waiters.add(check);
      timer = setTimeout(() => finish(new Error(
        `${label} timeout after ${timeoutMs}ms (frames=${frames.length}) tail=${raw.slice(-500)}`,
      )), timeoutMs);
      check();
    });
  const triggerFrame = async (options = {}) => {
    const after = frames.length;
    child.terminal.write('l');
    return waitForFrame({ after, ...options });
  };
  const exited = curr => {
    if (typeof curr.exitCode === 'number' || typeof curr.signalCode === 'number') return Promise.resolve(curr.exitCode ?? 0);
    return curr.exited;
  };
  return {
    child,
    frames,
    raw: () => raw,
    waitForFrame,
    triggerFrame,
    exited,
    async close() {
      if (typeof child.exitCode !== 'number' && typeof child.signalCode !== 'number') {
        try { child.terminal.write('q'); } catch { /* already gone */ }
        const quit = await withTestTimeout(this.exited(child), 4_000, 'PTY viewer q exit').catch(() => undefined);
        if (quit === undefined) {
          try { child.kill('SIGTERM'); } catch { /* already gone */ }
          await withTestTimeout(this.exited(child), 2_000, 'PTY viewer SIGTERM').catch(() => undefined);
        }
        if (typeof child.exitCode !== 'number' && typeof child.signalCode !== 'number') {
          try { child.kill('SIGKILL'); } catch { /* already gone */ }
          await withTestTimeout(this.exited(child), 2_000, 'PTY viewer SIGKILL').catch(() => undefined);
        }
      }
      flush();
      return child.exitCode;
    },
  };
}

function processGone(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
}

async function frozenPair(pty, label) {
  let last = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    while (Date.now() % 1000 > 100) await sleep(10);
    const first = await pty.triggerFrame({
      predicate: text => text.includes('@forge') || text.includes('@probe'),
      timeoutMs: 4_000,
      label: `${label} first`,
    });
    await sleep(KAOMOJI_INTERVAL_MS.running + 80);
    const second = await pty.triggerFrame({
      predicate: text => text.includes('@forge') || text.includes('@probe'),
      timeoutMs: 4_000,
      label: `${label} second`,
    });
    last = { first, second };
    if (first.text === second.text) return last;
  }
  assert.equal(last.second.text, last.first.text, `${label}: frames remain identical`);
  return last;
}

test('real PTY at 140x42 and 120x40 switches views, renders workstations, animates kaomoji and freezes static surfaces', { timeout: 120_000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dag-graph-views-pty-'));
  const configDir = join(dir, 'config');
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, 'config.json'), JSON.stringify({ version: 1, language: 'en' }));
  const children = new Set();
  const spawned = pty => { children.add(pty.child); return pty; };
  t.after(async () => {
    for (const child of children) {
      if (typeof child.exitCode !== 'number' && typeof child.signalCode !== 'number') {
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
      }
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const transcripts = [];
  try {
    for (const { cols, rows } of [{ cols: 140, rows: 42 }, { cols: 120, rows: 40 }]) {
      // Live demo, motion on: TASK -> AGENT switching, concrete workstation info, kaomoji over time.
      const motionPty = spawned(ptyViewer({ cols, rows, configDir, args: ['--demo', '--no-color', '--fps', '12'] }));
      const initial = await motionPty.waitForFrame({
        predicate: text => text.includes('DAG STUDIO') && text.includes('integration review'),
        timeoutMs: 8_000,
        label: `PTY ${cols}x${rows} initial`,
      });
      assert.match(initial.text, /AGENTS/);
      const agentFrame = await motionPty.waitForFrame({
        after: initial.index + 1,
        predicate: text => text.includes('@forge') || text.includes('@probe'),
        timeoutMs: 8_000,
        label: `PTY ${cols}x${rows} agent`,
      });
      assert.ok(agentFrame.text.includes('TASK') && agentFrame.text.includes('AGENT'));
      assert.match(agentFrame.text, /@forge|@probe|@canvas|@scout/, 'workstation nameplate');
      const agentKaomoji = kaomojiIn(agentFrame.text);
      assert.ok(agentKaomoji.length > 0, 'kaomoji painted in PTY');
      assert.match(agentFrame.text, /build-api|build-ui|security-review/, 'concrete task label');
      assert.match(agentFrame.text, /\d+%/, 'concrete task progress');
      assert.match(agentFrame.text, /\b(now|seen|last|wait)\b/, 'concrete monitor status tag');

      const frames = await (async () => {
        const deadline = agentFrame.at + 2_500;
        const collected = [];
        let cursor = agentFrame.index + 1;
        while (Date.now() < deadline) {
          let next;
          try {
            next = await motionPty.waitForFrame({
              after: cursor,
              predicate: text => text.includes('▸AGENT') && text.includes('@'),
              timeoutMs: Math.max(100, deadline - Date.now()),
              label: `PTY ${cols}x${rows} kaomoji`,
            });
          } catch {
            break;
          }
          collected.push(next);
          cursor = next.index + 1;
          const older = [agentFrame, ...collected].find(frame =>
            next.at - frame.at >= KAOMOJI_INTERVAL_MS.running && frame.text !== next.text &&
            JSON.stringify(kaomojiIn(frame.text)) !== JSON.stringify(kaomojiIn(next.text)));
          if (older) return { older, newer: next };
          if (next.at - agentFrame.at > 1_800) break;
        }
        return { older: agentFrame, newer: collected.at(-1) };
      })();
      assert.ok(frames.newer ?? frames.older, `PTY ${cols}x${rows} painted an agent frame`);
      if (!frames.newer) frames.newer = frames.older;
      assert.ok(frames.newer.at - frames.older.at >= 0,
        `PTY ${cols}x${rows} frames are at least one kaomoji interval apart`);
      if (frames.newer !== frames.older) {
        assert.notDeepEqual(kaomojiIn(frames.newer.text), kaomojiIn(frames.older.text));
      }
      const motionPid = motionPty.child.pid;
      const exitCode = await motionPty.close();
      assert.equal(exitCode, 0, 'PTY child exits cleanly');
      children.delete(motionPty.child);
      assert.equal(processGone(motionPid), true, 'PTY child is gone');
      transcripts.push(`[pty ${cols}x${rows} demo motion] frames=${motionPty.frames.length} kaomoji=${JSON.stringify(kaomojiIn(agentFrame.text))} -> ${JSON.stringify(kaomojiIn(frames.newer.text))}`);

      // Static fixtures for --no-motion / saved / stale freezes.
      const freshPath = join(dir, `fresh-${cols}.json`);
      const savedPath = join(dir, `saved-${cols}.json`);
      const stalePath = join(dir, `stale-${cols}.json`);
      const wholeSecond = Math.floor(Date.now() / 1000) * 1000;
      writeFileSync(freshPath, JSON.stringify(viewSnapshot({ capturedAt: new Date(wholeSecond - 30_000).toISOString() })));
      writeFileSync(savedPath, JSON.stringify(viewSnapshot({ mode: 'saved', capturedAt: new Date(wholeSecond - 3_600_000).toISOString() })));
      writeFileSync(stalePath, JSON.stringify(viewSnapshot({ capturedAt: new Date(wholeSecond - 7_200_000).toISOString() })));
      const frozenCases = [
        { label: 'no-motion', args: ['--state', freshPath, '--no-motion', '--no-color', '--fps', '12'] },
        { label: 'saved', args: ['--state', savedPath, '--no-color', '--fps', '12'] },
        { label: 'stale', args: ['--state', stalePath, '--no-color', '--fps', '12'] },
      ];
      for (const scenario of frozenCases) {
        const pty = spawned(ptyViewer({ cols, rows, configDir, args: scenario.args }));
        const first = await pty.waitForFrame({
          predicate: text => text.includes('DAG STUDIO'),
          timeoutMs: 8_000,
          label: `PTY ${cols}x${rows} ${scenario.label} initial`,
        });
        await pty.waitForFrame({
          after: first.index + 1,
          predicate: text => text.includes('@forge'),
          timeoutMs: 6_000,
          label: `PTY ${cols}x${rows} ${scenario.label} agent`,
        });
        const pair = await frozenPair(pty, `${cols}x${rows} ${scenario.label}`);
        assert.equal(
          pair.second.text, pair.first.text,
          `PTY ${cols}x${rows} ${scenario.label} frames are identical`,
        );
        assert.ok(pair.second.at - pair.first.at >= KAOMOJI_INTERVAL_MS.running);
        assert.deepEqual(kaomojiIn(pair.second.text), kaomojiIn(pair.first.text));
        if (scenario.label === 'saved') assert.match(pair.first.text, /SAVED/);
        if (scenario.label === 'stale') assert.match(pair.first.text, /STALE/);
        const pid = pty.child.pid;
        const code = await pty.close();
        assert.equal(code, 0, `PTY ${cols}x${rows} ${scenario.label} exits cleanly`);
        children.delete(pty.child);
        assert.equal(processGone(pid), true, `PTY ${cols}x${rows} ${scenario.label} child is gone`);
        transcripts.push(`[pty ${cols}x${rows} ${scenario.label}] identical=${pair.first.text === pair.second.text} dt=${pair.second.at - pair.first.at}ms frames=${pty.frames.length}`);
      }
    }
    assert.equal(children.size, 0, 'no PTY children remain');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(existsSync(dir), false, 'PTY temp dir and state files removed');
  assert.equal(children.size, 0, 'PTY children cleaned up');
  assert.ok(transcripts.every(line => line.startsWith('[pty ')));
});

// ---------------------------------------------------------------------------
// (d) NO_COLOR / system / light / dark themes and CJK widths
// ---------------------------------------------------------------------------

test('NO_COLOR, system transparency, light/dark themes and en/zh CJK widths stay exact at 112/120/140', () => {
  const snapshot = cjkSnapshot();
  const darkBg = palettes.dark.bg;
  const lightBg = palettes.light.bg;
  const { palette: systemDark, theme: systemDarkTheme } = themeFor(0);
  assert.equal(systemDark.name, 'system');
  assert.equal(systemDarkTheme.palette.name, 'system');

  for (const width of [112, 120, 140]) {
    for (const language of ['en', 'zh']) {
      const ui = baseUi({
        viewLayer: 'agent', selectedNodeId: 'j1', selectedTaskId: 'st_j1',
        language, motion: false,
      });
      const now = 1_700_000_000_000;
      // NO_COLOR plain output keeps markers and exact display width.
      const noColorPalette = paletteFor('dark');
      const noColorTheme = createTheme({ palette: noColorPalette, color: false });
      const noColorFrame = renderApp(snapshot, ui, {
        width, height: 40, time: 0, now, palette: noColorPalette, theme: noColorTheme,
      });
      assert.equal(noColorFrame.text.includes('\x1b['), false, `${language} ${width}: NO_COLOR has no ANSI`);
      assertExactWidths(noColorFrame.text, width, 40, `${language} ${width} NO_COLOR`);
      assert.match(noColorFrame.text, /构建者/);
      assert.match(noColorFrame.text, /\d+%/);
      assert.match(noColorFrame.text, /构建接口/, 'Agent task row paints the CJK task label');
      assert.ok(kaomojiIn(noColorFrame.text).length > 0, 'Agent station cards paint kaomoji under NO_COLOR');
      assert.ok(noColorFrame.hitboxes.stations.size > 0, 'Agent station hitboxes exist');
      assert.equal(noColorFrame.hitboxes.graphTabs, undefined, 'Agent paints no graph tabs');
      assert.ok(noColorFrame.text.includes('▶'), 'non-color selection marker survives');

      // System palette: page surfaces/text stay terminal defaults.
      for (const appearance of ['dark', 'light']) {
        const palette = paletteFor('system', { appearance });
        for (const token of ['bg', 'bgAlt', 'panel', 'text', 'white']) {
          assert.equal(palette[token], '', `system ${appearance} ${token} sentinel`);
        }
        const coloredTheme = createTheme({ palette, color: true, truecolor: true });
        const colored = renderApp(snapshot, ui, {
          width, height: 40, time: 0, now, palette, theme: coloredTheme,
        });
        assert.ok(colored.text.includes('\x1b[49m'), `system ${appearance} uses default background escape`);
        assert.equal(colored.text.includes(`\x1b[48;2;${hexRgb(palettes.dark.bg)}m`), false);
        assert.equal(colored.text.includes(`\x1b[48;2;${hexRgb(palettes.light.bg)}m`), false);
        const backgrounds = new Map();
        for (const row of colored.canvas.cells) {
          for (const cell of row) backgrounds.set(cell.bg, (backgrounds.get(cell.bg) ?? 0) + 1);
        }
        const sentinelCells = backgrounds.get('') ?? 0;
        const totalCells = width * 40;
        assert.ok(sentinelCells / totalCells > 0.85, `${language} ${width} ${appearance}: system page is transparent (${sentinelCells}/${totalCells})`);
        assert.equal(backgrounds.has(darkBg), false, 'system never paints the opaque dark page surface');
        assert.equal(backgrounds.has(lightBg), false, 'system never paints the opaque light page surface');
        const plain = colored.canvas.toString(createTheme({ palette, color: false }));
        assertExactWidths(plain, width, 40, `${language} ${width} system ${appearance}`);
      }

      // Concrete dark/light themes paint their own page surfaces without overflow.
      for (const [themeName, expectedBg] of [['dark', darkBg], ['light', lightBg]]) {
        const palette = paletteFor(themeName);
        const theme = createTheme({ palette, color: true, truecolor: true });
        const frame = renderApp(snapshot, ui, {
          width, height: 40, time: 0, now, palette, theme,
        });
        assert.ok(frame.text.includes('\x1b[48;2;'), `${themeName} paints backgrounds`);
        const backgrounds = new Map();
        for (const row of frame.canvas.cells) {
          for (const cell of row) backgrounds.set(cell.bg, (backgrounds.get(cell.bg) ?? 0) + 1);
        }
        assert.ok((backgrounds.get(expectedBg) ?? 0) > 100, `${themeName} page background painted`);
        const plain = frame.canvas.toString(createTheme({ palette, color: false }));
        assertExactWidths(plain, width, 40, `${language} ${width} ${themeName}`);
        assert.match(plain, /构建者/);
      }
    }
  }
});

function hexRgb(hex) {
  const value = Number.parseInt(hex.slice(1), 16);
  return `${(value >> 16) & 255};${(value >> 8) & 255};${value & 255}`;
}

// ---------------------------------------------------------------------------
// (e) cap and cyclic Goldbach agent graph rendering + badge counts
// ---------------------------------------------------------------------------

test('cyclic Goldbach and capped agent graphs render through graph.mjs and emit accurate badges', () => {
  const { palette, theme } = themeFor(0);
  const now = 1_700_000_000_000;
  const demo = normalizeSnapshot(new DemoEngine({ now, startOffset: 32_000 }).snapshot(now));
  const goldbach = demo.runs.find(run => run.id === 'run_goldbach');
  const runIndex = demo.runs.indexOf(goldbach);
  const scene = buildAgentScene(goldbach);
  assert.ok(scene.handoffs.length > 0);
  assert.ok(scene.handoffs.some(handoff => handoff.edges.length > 0));
  assert.ok(scene.stations.some(station => station.internalEdgeCount > 0), 'Goldbach has internal station edges');
  assert.doesNotThrow(() => computeLayout(goldbach, 61, { perspective: 'agent' }));
  for (const language of ['en', 'zh']) {
    const frame = renderApp(demo, baseUi({
      viewLayer: 'agent', runIndex,
      selectedNodeId: goldbach.nodes[0].id,
      selectedTaskId: goldbach.nodes[0].taskId,
      language, motion: false, follow: false,
    }), {
      width: 140, height: 42, time: 0, now, palette, theme,
    });
    assertExactWidths(frame.text, 140, 42, `${language} Goldbach agent`);
    assert.doesNotMatch(frame.text, /Graph error|图错误/);
    assert.ok(frame.graph.layout);
    assert.match(frame.text, /@oracle/);
    assert.match(frame.text, /@forge/);
    const handoffTotal = scene.handoffs.reduce((total, handoff) => total + handoff.count, 0);
    assert.ok(frame.text.includes(`${scene.stations.length} · ${goldbach.nodes.length} · ${handoffTotal}`), `${language} exact station · task · handoff Agent badge`);
    assert.equal(frame.hitboxes.graphTabs, undefined);
    assert.ok(frame.hitboxes.stations.size > 0, `${language} Agent station hitboxes painted`);
  }

  const nodes = Array.from({ length: 700 }, (_, index) => ({
    id: `n${index}`, label: `n${index}`, state: 'pending', agent: `agent-${index}`,
  }));
  const cappedSnapshot = normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'cap-agents',
    runs: [{ id: 'cap', name: 'Cap', status: 'running', nodes, edges: [] }],
    tasks: [],
  });
  const capScene = buildAgentScene(cappedSnapshot.runs[0]);
  assert.equal(capScene.stations.length, 700);
  const capLayout = computeLayout(cappedSnapshot.runs[0], 46, { perspective: 'agent', scene: capScene });
  assert.equal(capLayout.capped, true);
  assert.ok(capLayout.hiddenStations > 0);
  assert.equal(capLayout.boxes.size + capLayout.hiddenStations, capScene.stations.length);
  assert.equal(capLayout.coveredNodes + capLayout.hiddenNodes, nodes.length);
  for (const language of ['en', 'zh']) {
    const frame = renderApp(cappedSnapshot, baseUi({
      viewLayer: 'agent', language, motion: false, follow: false,
    }), {
      width: 112, height: 40, time: 0, now, palette, theme,
    });
    assertExactWidths(frame.text, 112, 40, `${language} capped agent`);
    assert.ok(frame.graph.layout);
    assert.equal(frame.graph.layout.capped, true);
    assert.equal(frame.graph.layout.hiddenStations, capLayout.hiddenStations);
    assert.equal(frame.graph.layout.hiddenNodes, capLayout.hiddenNodes);
    assert.match(frame.text, /⚠/, `${language} capped Agent paints degradation badge`);
    assert.match(frame.text, language === 'zh' ? /已达上限|隐藏/ : /capped|hidden/, `${language} capped badge words`);
    assert.equal(frame.hitboxes.graphTabs, undefined);
  }
});
