import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commandItems } from '../src/commands.mjs';
import { normalizeSnapshot } from '../src/model.mjs';
import { renderApp } from '../src/render.mjs';
import { createViewerSession } from '../src/viewer-session.mjs';
import {
  INPUT_MODAL_UI_FIELDS, createViewerInput, runFooterAction,
} from '../src/viewer-input.mjs';
import { GLOBAL_KEYMAP, matchingKeys, resolveKey } from '../src/viewer-keymap.mjs';
import { baseUi, themeFor } from './helpers.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// The input module owns dispatch and hit testing, not durable state. This is a
// static contract check (the same style as the architecture scans): an edit
// that starts writing the view model, a snapshot, or an undocumented ui field
// fails here even if no test happens to exercise that branch.
test('input writes only the documented modal ui fields and never session state', async () => {
  const text = await readFile(resolve(root, 'src/viewer-input.mjs'), 'utf8');
  const assignment = /\bui\.([A-Za-z_$][\w$]*)\s*(?:[+\-*/%&|^]|\?\?|\|\||&&)?=(?!=)/g;
  const uiWrites = [...text.matchAll(assignment)].map(match => match[1]);
  assert.ok(uiWrites.length > 0, 'the scan sees the modal assignments');
  assert.deepEqual(
    [...new Set(uiWrites)].sort(),
    [...INPUT_MODAL_UI_FIELDS].sort(),
    'every ui write is documented in INPUT_MODAL_UI_FIELDS',
  );

  assert.doesNotMatch(text, /\bsession\.[A-Za-z_$][\w$]*\s*=(?!=)/, 'no session state writes');
  assert.doesNotMatch(text, /\bvm\.[A-Za-z_$][\w$]*\s*=(?!=)/, 'no view-model writes');
  assert.doesNotMatch(text, /\bsnapshot\.[A-Za-z_$][\w$]*\s*=(?!=)/, 'no snapshot mutation');
  assert.doesNotMatch(text, /Object\.assign\(ui\b/, 'transitions stay in the session');

  const stateWrites = [...text.matchAll(/\bstate\.([A-Za-z_$][\w$]*)\s*=(?!=)/g)].map(match => match[1]);
  assert.deepEqual(
    [...new Set(stateWrites)].sort(),
    ['ignoreKeysUntil', 'mousePendingUntil', 'rawInput', 'scrollbarDrag'],
    'only the viewer-owned input adapter state is written',
  );

  // The input module may not reach back into the render boundary or the viewer
  // factory; the composition root supplies those adapters.
  assert.doesNotMatch(text, /from\s+['"]\.\/render\.mjs['"]/);
  assert.doesNotMatch(text, /from\s+['"]\.\/viewer\.mjs['"]/);
});

function harness({ snapshot: initialSnapshot = { runs: [], tasks: [] }, frame: initialFrame, ui: uiOverrides = {} } = {}) {
  const calls = [];
  const ui = {
    language: 'en', help: false, helpScroll: 0, palette: false, paletteFilter: '', paletteIndex: 0,
    settingsMenu: false, settingsIndex: 0, switcher: null, tour: 0, mouseCapture: true,
    expanded: false, focus: 'graph', viewLayer: 'agent',
    ...uiOverrides,
  };
  let snapshot = initialSnapshot;
  const vm = {
    ui,
    snapshot: null,
    frame: initialFrame ?? {
      hitboxes: {
        palette: new Map(),
        palettePanel: { x: 0, y: 0, w: 100, h: 100 },
        switcher: new Map(),
        settingsOptions: new Map(),
        nodes: new Map(),
        graphTabs: new Map(),
        stations: new Map(),
        runs: new Map(),
      },
      run: { id: 'run', nodes: [] },
      layout: { layout: 'investigation', sidebar: true },
    },
  };
  const session = {
    ui,
    vm,
    get snapshot() { return snapshot; },
    addToast: (...args) => calls.push(['toast', ...args]),
    syncPointerViewModel: () => {
      vm.snapshot = snapshot;
      calls.push(['syncPointer']);
    },
    applyPaletteCommand: id => calls.push(['palette', id]),
    closePalette: () => {
      ui.palette = false;
      calls.push(['closePalette']);
    },
    moveSwitcherSelection: delta => calls.push(['switcherMove', delta]),
    scrollHelpPage: direction => calls.push(['helpScroll', direction]),
    scrollRegionBy: (region, delta) => calls.push(['scrollRegion', region, delta]),
    regionStep: () => 1,
    toggleHelp: () => {
      ui.help = !ui.help;
      calls.push(['toggleHelp']);
    },
    invalidateHelpFrame: () => calls.push(['invalidateHelp']),
    toggleViewLayer: () => calls.push(['toggleLayer']),
    setViewLayer: layer => calls.push(['setLayer', layer]),
    selectNodeFromPointer: nodeId => calls.push(['node', nodeId]),
    selectStationFromPointer: nodeId => calls.push(['station', nodeId]),
  };
  const state = {
    pagerActive: false, closing: false, ignoreKeysUntil: 0, mousePendingUntil: 0, rawInput: Buffer.alloc(0),
  };
  const input = createViewerInput({
    session,
    state,
    requestFrame: () => calls.push(['frame']),
    draw: () => calls.push(['draw']),
    close: () => calls.push(['close']),
    openRecordInPager: () => {},
    setMouseCapture: () => {},
    engine: { reset: () => {} },
    interactive: false,
    demoMode: false,
    diagnosisForKey: () => null,
    diagnosisForSelection: () => null,
    recordForSelection: () => null,
    terminalWidth: () => 120,
    terminalHeight: () => 40,
  });
  return { input, ui, vm, state, calls };
}

test('raw mouse bytes resolve through selectAt and dispatch the matching command', () => {
  const { input, ui, vm, state, calls } = harness();
  const first = commandItems('en')[0].id;
  ui.palette = true;
  vm.frame.hitboxes.palette.set(first, { x: 0, y: 0, w: 100, h: 100 });

  // X10 left press at 0,0: the split key/press path must land in the palette.
  input.onRawInput(Buffer.from('\x1b[M\x20\x21\x21'));
  assert.ok(calls.some(([kind, id]) => kind === 'palette' && id === first));
  assert.ok(calls.some(([kind]) => kind === 'syncPointer'));
  assert.ok(calls.some(([kind]) => kind === 'frame'));
  assert.equal(ui.paletteIndex, 0);
  assert.ok(state.ignoreKeysUntil > Date.now(), 'the same bytes are debounced for key dispatch');

  // The keypress copy of the report is ignored while the mouse window is open.
  input.handleKey('a');
  assert.equal(ui.paletteFilter, '', 'a debounced keypress is not text input');

  state.ignoreKeysUntil = 0;
  state.mousePendingUntil = 0;
  input.handleKey('a');
  assert.equal(ui.paletteFilter, 'a', 'the palette keeps typing after the debounce');
  input.handleKey(undefined, { name: 'escape' });
  assert.equal(ui.palette, false);
  assert.ok(calls.some(([kind]) => kind === 'closePalette'));
});

test('modal and global dispatch drive session commands and only modal fields', () => {
  const { input, ui, calls } = harness();

  input.handleKey('?');
  assert.equal(ui.help, true, 'the global help action opens the modal');
  assert.ok(calls.some(([kind]) => kind === 'toggleHelp'));

  calls.length = 0;
  input.onMouseEvent({ button: 65, release: false, x: 1, y: 1 });
  assert.deepEqual(calls.find(([kind]) => kind === 'helpScroll'), ['helpScroll', 1]);
  assert.equal(ui.help, true, 'a wheel scroll never dismisses Help');

  calls.length = 0;
  input.onMouseEvent({ button: 0, release: false, x: 1, y: 1 });
  assert.equal(ui.help, false);
  assert.equal(ui.helpScroll, 0);
  assert.ok(calls.some(([kind]) => kind === 'draw'));
  assert.ok(calls.some(([kind]) => kind === 'invalidateHelp'));

  ui.help = false;
  ui.switcher = { query: '', activeKey: undefined };
  calls.length = 0;
  input.onMouseEvent({ button: 65, release: false, x: 1, y: 1 });
  assert.deepEqual(calls.find(([kind]) => kind === 'switcherMove'), ['switcherMove', 1]);

  ui.switcher = null;
  ui.settingsMenu = true;
  calls.length = 0;
  input.selectAt(1, 1);
  assert.equal(ui.settingsMenu, false, 'a settings backdrop click closes the modal');
  assert.ok(calls.some(([kind]) => kind === 'syncPointer'));

  ui.settingsMenu = true;
  ui.help = true;
  ui.helpScroll = 3;
  calls.length = 0;
  input.handleKey(undefined, { name: 'escape' });
  assert.equal(ui.settingsMenu, false, 'Esc is exempt from the pointer debounce');
  assert.equal(ui.help, false);
  assert.equal(ui.helpScroll, 0);
  assert.ok(calls.some(([kind]) => kind === 'invalidateHelp'));
});

test('footer chrome dispatch stays with the input module', () => {
  const calls = [];
  assert.equal(runFooterAction('mouse', { toggleMouse: () => calls.push('mouse') }), true);
  assert.equal(runFooterAction('clear', { clear: () => calls.push('clear') }), true);
  assert.equal(runFooterAction('legend', { toggleMouse: () => calls.push('wrong') }), false);
  assert.deepEqual(calls, ['mouse', 'clear']);
});

function graphSnapshot() {
  return normalizeSnapshot({
    version: 3, mode: 'live', connected: true, sessionId: 'input-graph',
    runs: [{
      id: 'run_main', name: 'run main', status: 'running',
      nodes: [
        { id: 'n1', label: 'alpha', state: 'running', agent: 'forge', task_id: 't1', percent: 50 },
        { id: 'n2', label: 'beta', state: 'failed', agent: 'reviewer', task_id: 't2', percent: 100 },
      ],
      edges: [{ from: 'n1', to: 'n2' }],
    }],
    tasks: [
      { id: 't1', description: 'First task', status: 'running', agent: 'forge' },
      { id: 't2', description: 'Second task', status: 'failed', agent: 'reviewer' },
    ],
  });
}

function sessionInput(session, { width = 140, height = 42 } = {}) {
  const state = {
    pagerActive: false, closing: false, ignoreKeysUntil: 0, mousePendingUntil: 0, rawInput: Buffer.alloc(0),
  };
  return createViewerInput({
    session,
    state,
    requestFrame: () => {},
    draw: () => {},
    close: () => {},
    openRecordInPager: () => {},
    setMouseCapture: () => {},
    engine: { reset: () => {} },
    interactive: false,
    demoMode: false,
    diagnosisForKey: () => null,
    diagnosisForSelection: () => null,
    recordForSelection: () => null,
    terminalWidth: () => width,
    terminalHeight: () => height,
  });
}

test('w resolves to viewLayer before the keyboardScroll catch-all', () => {
  const ui = { focus: 'graph', runOverview: false, help: false, viewLayer: 'agent' };
  const options = { ui, context: { demoMode: false } };
  assert.deepEqual(
    [...matchingKeys(GLOBAL_KEYMAP, 'w', undefined, options)].slice(0, 2).map(hit => hit.id),
    ['viewLayer', 'keyboardScroll'],
  );
  assert.deepEqual(resolveKey(GLOBAL_KEYMAP, 'w', undefined, options), { id: 'viewLayer', value: true });
  const ids = GLOBAL_KEYMAP.map(entry => entry.id);
  assert.ok(ids.indexOf('viewLayer') < ids.indexOf('keyboardScroll'));

  const { input, calls } = harness();
  input.handleKey('w');
  assert.ok(calls.some(([kind]) => kind === 'toggleLayer'), 'global w dispatches toggleViewLayer');
});

test('w never leaks through help, palette, or switcher; palette still types w', () => {
  {
    const { input, ui, calls } = harness();
    ui.help = true;
    input.handleKey('w');
    assert.equal(ui.help, true, 'Help stays open');
    assert.equal(calls.some(([kind]) => kind === 'toggleLayer'), false, 'Help blocks w');
  }
  {
    const { input, ui, calls } = harness();
    ui.palette = true;
    input.handleKey('w');
    assert.equal(ui.paletteFilter, 'w', 'typing w in the palette filter still works');
    assert.equal(calls.some(([kind]) => kind === 'toggleLayer'), false, 'the palette blocks w');
  }
  {
    const { input, ui, calls } = harness();
    ui.switcher = { query: '' };
    input.handleKey('w');
    assert.equal(ui.switcher.query, 'w', 'typing w in the switcher still works');
    assert.equal(calls.some(([kind]) => kind === 'toggleLayer'), false, 'the switcher blocks w');
  }
});

test('w in investigation toggles whole-frame layer and preserves selection, filter, follow', () => {
  const session = createViewerSession({ terminalWidth: () => 140, terminalHeight: () => 42 });
  session.acceptSnapshot(graphSnapshot(), { silent: true });
  session.ui.selectedNodeId = 'n1';
  session.ui.selectedTaskId = 't1';
  session.ui.graphFilter = 'failed';
  session.ui.graphFocus = 'n1';
  session.ui.focus = 'agents';
  session.ui.follow = true;
  const input = sessionInput(session);
  input.handleKey('w');
  assert.equal(session.ui.viewLayer, 'dag');
  assert.equal(session.ui.selectedNodeId, 'n1');
  assert.equal(session.ui.selectedTaskId, 't1');
  assert.equal(session.ui.graphFilter, 'failed');
  assert.equal(session.ui.graphFocus, 'n1');
  assert.equal(session.ui.focus, 'graph');
  assert.equal(session.ui.focusByLayer.agent, 'agents');
  assert.equal(session.ui.follow, true);
  assert.equal(session.ui.toasts.length, 0, 'wide switch has no toast');
  input.handleKey('w');
  assert.equal(session.ui.viewLayer, 'agent');
  assert.equal(session.ui.selectedNodeId, 'n1');
  assert.equal(session.ui.selectedTaskId, 't1');
  assert.equal(session.ui.graphFilter, 'failed');
  assert.equal(session.ui.graphFocus, 'n1');
  assert.equal(session.ui.focus, 'agents');
  assert.equal(session.ui.follow, true);
  assert.equal(session.ui.toasts.length, 0);
});

test('w in narrow and expanded layouts switches the whole-frame layer without a toast', () => {
  for (const [width, expanded] of [[80, false], [140, true]]) {
    const session = createViewerSession({ terminalWidth: () => width, terminalHeight: () => 42 });
    session.acceptSnapshot(graphSnapshot(), { silent: true });
    if (expanded) {
      session.ui.expanded = true;
      session.ui.focus = 'details';
    }
    const input = sessionInput(session, { width, height: 42 });
    input.handleKey('w');
    assert.equal(session.ui.viewLayer, 'dag', `${width}/${expanded} switches to DAG`);
    assert.equal(session.ui.expanded, expanded, `${width}/${expanded} keeps the overlay`);
    assert.equal(session.ui.focus, 'details', expanded ? 'expanded keeps details' : 'DAG narrow defaults to details');
    assert.equal(session.ui.toasts.length, 0, `${width}/${expanded} emits no wide-only toast`);
    input.handleKey('w');
    assert.equal(session.ui.viewLayer, 'agent');
  }
});

test('wide layers paint no TASK/AGENT tabs while DAG nodes and Agent stations dispatch pointer hits', () => {
  const snapshot = graphSnapshot();
  const { palette, theme } = themeFor(0);
  const options = { width: 120, height: 40, time: 0, now: Date.UTC(2026, 10, 16, 12, 0, 0), palette, theme };
  const dagUi = baseUi({ viewLayer: 'dag', selectedNodeId: 'n1', selectedTaskId: 't1' });
  const dagFrame = renderApp(snapshot, dagUi, options);
  assert.equal(dagFrame.hitboxes.graphTabs, undefined, 'wide DAG paints no TASK/AGENT tabs');
  assert.equal(dagFrame.hitboxes.stations.size, 0, 'wide DAG paints no station hits');
  const nodeRect = dagFrame.hitboxes.nodes.get('n1');
  assert.ok(nodeRect, 'a wide DAG node hitbox is painted');
  const dagClicked = harness({ snapshot, frame: dagFrame, ui: dagUi });
  dagClicked.input.selectAt(nodeRect.x, nodeRect.y);
  assert.deepEqual(dagClicked.calls.find(([kind]) => kind === 'node'), ['node', 'n1']);

  const agentUi = baseUi({ viewLayer: 'agent', selectedNodeId: 'n1', selectedTaskId: 't1' });
  const agentFrame = renderApp(snapshot, agentUi, options);
  assert.equal(agentFrame.hitboxes.graphTabs, undefined, 'wide Agent paints no TASK/AGENT tabs');
  const stationRect = [...agentFrame.hitboxes.stations.values()].find(rect => rect.nodeId);
  assert.ok(stationRect, 'an agent station hitbox is painted');
  const clicked = harness({ snapshot, frame: agentFrame, ui: agentUi });
  clicked.input.selectAt(stationRect.x, stationRect.y);
  assert.deepEqual(clicked.calls.find(([kind]) => kind === 'station'), ['station', stationRect.nodeId]);
});

test('view-task and view-agent palette commands set the view layer and close the palette', () => {
  const ids = commandItems('en').map(item => item.id);
  assert.equal(ids.length, 18, 'palette keeps 18 command ids');
  assert.ok(ids.includes('view-task') && ids.includes('view-agent'));
  const session = createViewerSession({ terminalWidth: () => 140, terminalHeight: () => 42 });
  session.acceptSnapshot(graphSnapshot(), { silent: true });
  assert.equal(session.ui.viewLayer, 'agent');
  session.openPalette();
  session.applyPaletteCommand('view-task');
  assert.equal(session.ui.viewLayer, 'dag');
  assert.equal(session.ui.palette, false);
  session.openPalette();
  session.applyPaletteCommand('view-agent');
  assert.equal(session.ui.viewLayer, 'agent');
  assert.equal(session.ui.palette, false);
});
