import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  needsAnimationFrame,
  VIEWER_CLOSE_STEPS, closeViewer, createViewerRuntime,
} from '../src/viewer-runtime.mjs';
import { renderApp } from '../src/render.mjs';
import { normalizeSnapshot } from '../src/model.mjs';
import { paletteAt, createTheme } from '../src/theme.mjs';
import { framePacingFps } from '../src/viewer-runtime.mjs';
import { mouseTrackingSequence } from '../src/mouse.mjs';

test('frame pacing freezes saved disconnected and stale wide captures', () => {
  const ui = { motion: true, runIndex: 0 };
  const fresh = { mode: 'live', connected: true, runs: [{ status: 'running', nodes: [] }], provenance: { capturedAt: new Date().toISOString() } };
  assert.equal(framePacingFps({ ...fresh, mode: 'saved' }, ui, { width: 140 }), 1);
  assert.equal(framePacingFps({ ...fresh, connected: false }, ui, { width: 140 }), 1);
  assert.equal(framePacingFps({ ...fresh, provenance: { capturedAt: '1970-01-01T00:00:00Z' } }, { ...ui, staleAfterMs: 1 }, { width: 140, now: Date.now() }), 1);
  assert.equal(framePacingFps(fresh, ui, { width: 140 }), 60);
  assert.equal(framePacingFps(fresh, { ...ui, help: true }, { width: 140 }), 24);
});

test('motion scheduling freezes saved and disconnected snapshots but animates fresh live/demo', () => {
  const ui = { motion: true, runIndex: 0 };
  const live = { mode: 'live', connected: true, provenance: { capturedAt: new Date().toISOString() }, runs: [{ status: 'running', nodes: [] }] };
  assert.equal(needsAnimationFrame({ ...live, mode: 'saved' }, ui), false);
  assert.equal(needsAnimationFrame({ ...live, connected: false }, ui), false);
  assert.equal(needsAnimationFrame(live, ui, { demoMode: true }), true);
});

test('stale live snapshots do not schedule animation frames', () => {
  const ui = { motion: true, runIndex: 0, staleAfterMs: 1 };
  const stale = { mode: 'live', connected: true, provenance: { capturedAt: new Date(0).toISOString() }, runs: [{ status: 'running', nodes: [] }] };
  assert.equal(needsAnimationFrame(stale, ui, { now: 10_000 }), false);
});

test('render motion gate animates fresh live frames and freezes saved/disconnected frames', () => {
  const palette = paletteAt(0); const theme = createTheme({ palette, color: false });
  const base = normalizeSnapshot({ version: 3, mode: 'live', connected: true, generatedAt: '2026-11-16T12:00:00Z', provenance: { capturedAt: '2026-11-16T12:00:00Z' }, runs: [{ id: 'r', status: 'running', nodes: [{ id: 'n', label: 'n', state: 'running', agent: 'a', percent: 50 }], edges: [] }], tasks: [] });
  const ui = { runIndex: 0, focus: 'graph', graphPerspective: 'agent', motion: true, folded: new Set(), graphFilter: 'all', selectedNodeId: 'n' };
  const frame = (snapshot, time) => renderApp(snapshot, ui, { width: 120, height: 40, time, now: Date.parse('2026-11-16T12:00:00Z'), palette, theme });
  assert.notEqual(frame(base, 0).text, frame(base, 720).text);
  for (const snapshot of [{ ...base, mode: 'saved' }, { ...base, connected: false }, { ...base, provenance: { capturedAt: '1970-01-01T00:00:00Z' } }]) assert.equal(frame(snapshot, 0).text, frame(snapshot, 720).text);
});
import { createTestViewer, withTestTimeout } from './helpers.mjs';

const stateSnapshot = {
  version: 3,
  sessionId: 'close-order-session',
  mode: 'live',
  connected: true,
  runs: [{
    id: 'run',
    name: 'Run',
    status: 'running',
    nodes: [{ id: 'node', label: 'node', state: 'running' }],
    edges: [],
  }],
  tasks: [],
};

test('closeViewer runs the documented teardown steps in order', async () => {
  const calls = [];
  const steps = Object.fromEntries(VIEWER_CLOSE_STEPS.map(name => [
    name,
    async () => { calls.push(name); },
  ]));
  await closeViewer(steps);
  assert.deepEqual(calls, [
    'timers', 'watcher', 'pager', 'pendingWrites', 'terminal', 'closePane', 'exit',
  ]);
});

test('viewer.close tears down watcher and pager, flushes writes, then restores and exits', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'viewer-runtime-'));
  const statePath = join(dir, 'snapshot.json');
  const recordPath = join(dir, 'record.json');
  writeFileSync(statePath, JSON.stringify(stateSnapshot));
  writeFileSync(recordPath, '{"text":"record"}');
  const events = [];
  const exits = [];
  let spawnedChild;
  let spawnResolve;
  const spawnReady = new Promise(resolve => { spawnResolve = resolve; });
  let resolvePagerKilled;
  const pagerKilled = new Promise(resolve => { resolvePagerKilled = resolve; });

  const watcher = new EventEmitter();
  watcher.close = () => events.push('watcher');

  let releaseSave;
  const savePending = new Promise(resolve => {
    releaseSave = () => {
      events.push('save');
      resolve();
    };
  });
  const spawnFn = (command, args) => {
    const child = new EventEmitter();
    child.kill = signal => {
      if (signal === 'SIGTERM') events.push('pager');
      queueMicrotask(() => child.emit('exit', 0, signal));
      resolvePagerKilled();
    };
    child.command = command;
    child.args = args;
    spawnedChild = child;
    spawnResolve(child);
    return child;
  };

  const stdout = {
    isTTY: true,
    write: text => {
      if (text.includes('\x1b[?1049l')) events.push('terminal');
    },
  };
  const { viewer } = await createTestViewer({
    args: { statePath, interactive: true, once: false, noColor: true, noMotion: true, fps: 60 },
    deps: {
      stdout,
      write: () => {},
      exit: code => { events.push('exit'); exits.push(code); },
      watch: () => watcher,
      readStateFile: async () => stateSnapshot,
      loadViewState: async (_path, sessionId) => ({ version: 1, sessionId, expanded: {} }),
      saveViewState: () => savePending,
      pagerCommand: () => ({ command: 'cat', args: [] }),
      spawn: spawnFn,
    },
  });

  try {
    viewer.setupFileWatch();
    const loaded = await viewer.loadState(true);
    assert.equal(loaded.kind, 'ok');
    assert.equal(viewer.ui.selectedNodeId, 'node', 'the fixture selects a foldable graph node');
    viewer.handleKey(' ');

    const opening = viewer.openRecordInPager(recordPath);
    await withTestTimeout(spawnReady, 1_000, 'pager did not spawn');
    assert.equal(typeof spawnedChild.kill, 'function');
    events.length = 0;

    const closing = viewer.close({ code: 9 });
    await withTestTimeout(pagerKilled, 1_000, 'close did not terminate the pager');
    assert.deepEqual(events.slice(0, 2), ['watcher', 'pager'],
      'watch teardown precedes the pager kill');
    releaseSave();
    await closing;
    assert.deepEqual(events, ['watcher', 'pager', 'save', 'terminal', 'exit'],
      'pending writes flush before terminal restore, and exit is last');
    assert.deepEqual(exits, [9], 'exit receives the requested code');
    await opening;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('runtime close clears a pending frame timer and the watch retry timer', async () => {
  let draws = 0;
  const events = [];
  const source = {
    clearTimers: () => events.push('timers'),
    closeWatcher: () => events.push('watcher'),
  };
  const session = {
    ui: { motion: true, runIndex: 0, language: 'en' },
    snapshot: null,
    helpFrameDrawn: false,
    addToast: () => {},
    flushPendingWrites: async () => { events.push('pendingWrites'); },
  };
  const runtime = createViewerRuntime({
    session,
    source,
    draw: () => { draws++; },
    interactive: false,
    fps: 60,
    terminalWidth: () => 120,
    terminalHeight: () => 40,
    exitFn: () => { events.push('exit'); },
  });

  runtime.requestFrame();
  await runtime.close();
  assert.deepEqual(events, ['timers', 'watcher', 'pendingWrites', 'exit']);

  // The frame timer was scheduled for 0ms; a leaked timer would draw here.
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(draws, 0, 'close cleared the pending frame timer');
});

test('close clears the watch retry timer so a dead watch cannot re-arm', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'viewer-watch-leak-'));
  const statePath = join(dir, 'snapshot.json');
  writeFileSync(statePath, JSON.stringify(stateSnapshot));
  const watchers = [];
  const watchFn = () => {
    const watcher = new EventEmitter();
    watcher.close = () => { watcher.closed = true; };
    watchers.push(watcher);
    return watcher;
  };
  const { viewer } = await createTestViewer({
    args: { statePath, once: true, noColor: true, noMotion: true, fps: 10 },
    deps: {
      watch: watchFn,
      watchRetryBaseMs: 5,
      readStateFile: async () => stateSnapshot,
      loadViewState: async (_path, sessionId) => ({ version: 1, sessionId, expanded: {} }),
    },
  });
  try {
    viewer.setupFileWatch();
    assert.equal(watchers.length, 1);
    watchers[0].emit('error', new Error('ENOSPC: no space left'));
    await viewer.close({ code: 0 });
    assert.equal(watchers[0].closed, true, 'the watcher was closed');
    // The retry delay is 5ms; three intervals prove the timer was cleared.
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(watchers.length, 1, 'no retry watch was installed after close');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeFakeStdin() {
  const stdin = new EventEmitter();
  stdin.resumes = 0;
  stdin.pauses = 0;
  stdin.rawModes = [];
  stdin.resume = () => { stdin.resumes++; };
  stdin.pause = () => { stdin.pauses++; };
  stdin.setRawMode = mode => { stdin.rawModes.push(mode); };
  return stdin;
}

function makeFakeStdout(isTTY = true) {
  const stdout = new EventEmitter();
  stdout.isTTY = isTTY;
  stdout.writes = [];
  stdout.write = text => { stdout.writes.push(text); return true; };
  return stdout;
}

function makeFakeSession(events = []) {
  const session = {
    ui: { language: 'en', motion: false, runIndex: 0, mouseCapture: true, staleAfterMs: 1_000 },
    snapshot: null,
    helpFrameDrawn: false,
    addToast: () => {},
    flushPendingWrites: async () => { events.push('pendingWrites'); },
    invalidateHelpFrame: () => {},
    applyMouseCapture: enabled => { session.ui.mouseCapture = enabled; return true; },
    ensureSelection: () => {},
  };
  return session;
}

function runtimeFixture({
  isTTY = true, interactive = true, draw = () => {}, exitFn, pagerCommandFn, spawnFn,
} = {}) {
  const events = [];
  const toasts = [];
  const draws = [];
  const exits = [];
  const stdin = makeFakeStdin();
  const stdout = makeFakeStdout(isTTY);
  const session = makeFakeSession(events);
  session.addToast = (text, level) => toasts.push({ text, level });
  const source = {
    clearTimers: () => events.push('timers'),
    closeWatcher: () => events.push('watcher'),
  };
  const runtime = createViewerRuntime({
    session,
    source,
    draw: () => { draws.push(1); draw(); },
    stdout,
    stdin,
    interactive,
    exitFn: exitFn ?? (code => exits.push(code)),
    pagerCommandFn,
    spawnFn,
  });
  return { runtime, session, source, stdin, stdout, writes: stdout.writes, events, toasts, draws, exits };
}

async function waitFor(predicate, ms = 500, message = 'condition not met') {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  try {
    await Promise.race([
      (async () => { while (!predicate()) await new Promise(resolve => setTimeout(resolve, 5)); })(),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

test('fatal handler runs the close teardown once and detaches interactive listeners', async () => {
  const exits = [];
  let resolveExit;
  const exitDone = new Promise(resolve => { resolveExit = resolve; });
  const fixture = runtimeFixture({
    exitFn: code => { exits.push(code); resolveExit(code); },
  });
  const before = {
    uncaught: process.listenerCount('uncaughtException'),
    unhandled: process.listenerCount('unhandledRejection'),
    sigterm: process.listenerCount('SIGTERM'),
    sigint: process.listenerCount('SIGINT'),
    sighup: process.listenerCount('SIGHUP'),
  };
  const existingUncaught = new Set(process.listeners('uncaughtException'));
  const originalStderr = process.stderr.write;
  let stderr = '';
  process.stderr.write = text => { stderr += String(text); return true; };
  try {
    fixture.runtime.startInteractive({ onRawInput: () => {}, handleKey: () => {} });
    assert.equal(fixture.stdin.resumes, 1);
    assert.equal(fixture.stdin.listenerCount('keypress'), 1);
    assert.equal(fixture.stdout.listenerCount('resize'), 1);
    assert.match(fixture.writes.join(''), /\x1b\[\?1049h/);
    const drawsAfterStart = fixture.draws.length;
    fixture.runtime.requestFrame();
    const added = process.listeners('uncaughtException').filter(fn => !existingUncaught.has(fn));
    assert.equal(added.length, 1);
    added[0](new Error('fatal boom'));
    added[0](new Error('fatal again'));
    await withTestTimeout(exitDone, 1_000, 'fatal handler did not exit');
    assert.deepEqual(exits, [1], 'fatal exit runs once with code 1');
    assert.deepEqual(fixture.events, ['timers', 'watcher', 'pendingWrites']);
    assert.match(stderr, /dag-studio: fatal: Error: fatal boom/);
    assert.match(fixture.writes.join(''), /\x1b\[\?1049l/);
    assert.equal(fixture.stdin.listenerCount('data'), 0);
    assert.equal(fixture.stdin.listenerCount('keypress'), 0);
    assert.equal(fixture.stdout.listenerCount('resize'), 0);
    assert.equal(fixture.stdin.pauses, 1);
    assert.equal(fixture.stdin.rawModes.at(-1), false);
    assert.equal(process.listenerCount('uncaughtException'), before.uncaught);
    assert.equal(process.listenerCount('unhandledRejection'), before.unhandled);
    assert.equal(process.listenerCount('SIGTERM'), before.sigterm);
    assert.equal(process.listenerCount('SIGINT'), before.sigint);
    assert.equal(process.listenerCount('SIGHUP'), before.sighup);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(fixture.draws.length, drawsAfterStart, 'fatal teardown cleared the frame timer');
  } finally {
    process.stderr.write = originalStderr;
    await fixture.runtime.close({ code: 0 });
  }
});

test('close detaches interactive listeners and repeated runtimes start clean', async () => {
  const stdin = makeFakeStdin();
  const stdout = makeFakeStdout();
  const handled = [];
  const before = {
    uncaught: process.listenerCount('uncaughtException'),
    unhandled: process.listenerCount('unhandledRejection'),
    sigterm: process.listenerCount('SIGTERM'),
    sigint: process.listenerCount('SIGINT'),
    sighup: process.listenerCount('SIGHUP'),
  };
  try {
    for (let index = 0; index < 2; index++) {
      const runtime = createViewerRuntime({
        session: makeFakeSession(),
        source: { clearTimers: () => {}, closeWatcher: () => {} },
        draw: () => {},
        stdout,
        stdin,
        interactive: true,
        exitFn: code => assert.equal(code, index),
      });
      runtime.startInteractive({
        onRawInput: () => {},
        handleKey: text => handled.push(`${index}:${text}`),
      });
      assert.equal(stdin.listenerCount('keypress'), 1);
      assert.equal(stdout.listenerCount('resize'), 1);
      stdin.emit('data', Buffer.from(index === 0 ? 'a' : 'b'));
      await runtime.close({ code: index });
      assert.equal(stdin.listenerCount('data'), 0);
      assert.equal(stdin.listenerCount('keypress'), 0);
      assert.equal(stdout.listenerCount('resize'), 0);
      assert.equal(process.listenerCount('uncaughtException'), before.uncaught);
      assert.equal(process.listenerCount('unhandledRejection'), before.unhandled);
      assert.equal(process.listenerCount('SIGTERM'), before.sigterm);
      assert.equal(process.listenerCount('SIGINT'), before.sigint);
      assert.equal(process.listenerCount('SIGHUP'), before.sighup);
    }
    assert.deepEqual(handled, ['0:a', '1:b']);
    assert.equal(stdin.resumes, 2);
    assert.equal(stdin.pauses, 2);
  } finally {
    stdin.removeAllListeners();
    stdout.removeAllListeners();
  }
});

test('setMouseCapture uses injected stdout and non-TTY streams receive no bytes', async () => {
  const tty = runtimeFixture();
  tty.runtime.setMouseCapture(false);
  assert.equal(tty.writes.at(-1), mouseTrackingSequence(false));
  assert.equal(tty.session.ui.mouseCapture, false);
  await tty.runtime.close({ code: 0 });

  const nonTty = runtimeFixture({ interactive: false, isTTY: false });
  const realWrite = process.stdout.write;
  let realWrites = 0;
  process.stdout.write = () => { realWrites++; return true; };
  try {
    nonTty.runtime.setMouseCapture(true);
    nonTty.runtime.restoreTerminal();
  } finally {
    process.stdout.write = realWrite;
  }
  assert.equal(nonTty.writes.length, 0, 'non-TTY stdout receives no mouse or restore bytes');
  assert.equal(realWrites, 0, 'the real process stdout is not touched');
  await nonTty.runtime.close({ code: 0 });
});

test('failed pager preparation does not re-enter the terminal', async () => {
  const fixture = runtimeFixture({
    pagerCommandFn: () => ({ command: 'cat', args: [] }),
  });
  await fixture.runtime.openRecordInPager(
    join(tmpdir(), `missing-viewer-record-${crypto.randomUUID()}.json`),
  );
  assert.equal(fixture.writes.filter(text => text.includes('\x1b[?1049h')).length, 0);
  assert.equal(fixture.writes.filter(text => text.includes('\x1b[?1049l')).length, 0);
  assert.ok(fixture.toasts.some(toast => toast.text.includes('pager')));
  await fixture.runtime.close({ code: 0 });
});

test('viewer state reads follow symlinks through the shared bounded reader', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'viewer-runtime-reader-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const target = join(dir, 'target.json');
  writeFileSync(target, JSON.stringify(stateSnapshot));
  const link = join(dir, 'link.json');
  symlinkSync(target, link);
  const { viewer } = await createTestViewer({
    args: { statePath: link, once: true, noColor: true, noMotion: true },
    deps: {
      loadConfig: async () => ({}),
      loadOmoTheme: async () => 'system',
      loadOmoAppearance: async () => ({}),
      loadViewState: async (_path, sessionId) => ({ version: 1, sessionId, expanded: {} }),
      saveViewState: async () => {},
    },
  });
  try {
    const loaded = await viewer.loadState(true);
    assert.equal(loaded.kind, 'ok');
    assert.equal(viewer.snapshot.runs[0].id, 'run');
  } finally {
    await viewer.close({ code: 0 });
  }
});

test('pager success restores then re-enters once and suspends frame scheduling', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'viewer-runtime-pager-'));
  const recordPath = join(dir, 'record.json');
  writeFileSync(recordPath, '{"text":"safe"}');
  let resolveSpawn;
  const spawnReady = new Promise(resolve => { resolveSpawn = resolve; });
  const child = new EventEmitter();
  child.kill = () => {};
  let spawnArgs;
  const fixture = runtimeFixture({
    pagerCommandFn: () => ({ command: 'cat', args: [] }),
    spawnFn: (command, args) => { spawnArgs = [command, args]; resolveSpawn(); return child; },
  });
  try {
    fixture.runtime.requestFrame();
    const opening = fixture.runtime.openRecordInPager(recordPath);
    await withTestTimeout(spawnReady, 1_000, 'pager did not spawn');
    assert.equal(spawnArgs[0], 'cat');
    const drawsAtSpawn = fixture.draws.length;
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(fixture.draws.length, drawsAtSpawn, 'frame timer stays suspended while pager is active');
    child.emit('exit', 0, null);
    await withTestTimeout(opening, 1_000, 'pager did not exit');
    assert.equal(fixture.writes.filter(text => text.includes('\x1b[?1049l')).length, 1);
    assert.equal(fixture.writes.filter(text => text.includes('\x1b[?1049h')).length, 1);
    const restoreIndex = fixture.writes.findIndex(text => text.includes('\x1b[?1049l'));
    const enterIndex = fixture.writes.findIndex(text => text.includes('\x1b[?1049h'));
    assert.ok(restoreIndex < enterIndex, 'terminal restores before re-entering');
    assert.ok(fixture.runtime.ignoreKeysUntil > 0);
    await waitFor(() => fixture.draws.length > drawsAtSpawn, 500, 'frame loop did not resume');
    await fixture.runtime.close({ code: 0 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
