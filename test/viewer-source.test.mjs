import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DirectoryWatcher } from '../src/dir-watch.mjs';
import { createViewerSource } from '../src/viewer-source.mjs';

async function waitFor(predicate, ms = 1_000, message = 'condition not met') {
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

function sourceFixture({ statePath, watchFn, watchRetryBaseMs = 5 }) {
  const toasts = [];
  let repaints = 0;
  const session = {
    ui: { language: 'en' },
    snapshot: null,
    addToast: (text, level) => toasts.push({ text, level }),
    installPlaceholder: () => {},
    invalidateViewState: () => {},
    ensureSelection: () => {},
    acceptSnapshot: () => true,
    syncViewState: async () => {},
  };
  const source = createViewerSource({
    session,
    statePath,
    watchFn,
    watchRetryBaseMs,
    readStateFileFn: async () => ({ version: 3, mode: 'live', connected: true, runs: [], tasks: [] }),
    requestRepaint: () => { repaints++; },
  });
  return { source, toasts, repaints: () => repaints };
}

test('viewer source watches the nearest ancestor and re-arms when the state directory appears', () => {
  const root = mkdtempSync(join(tmpdir(), 'viewer-source-ancestor-'));
  const stateDir = join(root, 'state');
  const statePath = join(stateDir, 'snapshot.json');
  const watchers = [];
  const listeners = [];
  const targets = [];
  const watchFn = (directory, _options, listener) => {
    const watcher = new EventEmitter();
    watcher.close = () => { watcher.closed = true; };
    watchers.push(watcher);
    listeners.push(listener);
    targets.push(directory);
    return watcher;
  };
  const fixture = sourceFixture({ statePath, watchFn, watchRetryBaseMs: 5 });
  try {
    fixture.source.setupFileWatch();
    assert.deepEqual(targets, [root]);
    assert.equal(watchers.length, 1);

    // A sibling event on the ancestor cannot mean the state directory exists.
    listeners[0]('rename', 'other');
    assert.equal(watchers.length, 1);

    mkdirSync(stateDir);
    listeners[0]('rename', 'state');
    assert.deepEqual(targets, [root, stateDir]);
    assert.equal(watchers.length, 2);
    assert.equal(watchers[0].closed, true, 'the ancestor watch is closed after re-arming');

    // Events for sibling files in the state directory are filtered out.
    listeners[1]('change', 'other.json');
    listeners[1]('change', 'snapshot.json');
  } finally {
    fixture.source.clearTimers();
    fixture.source.closeWatcher();
    rmSync(root, { recursive: true, force: true });
  }
});

test('DirectoryWatcher applies a filename filter on the target directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'dir-watch-filter-'));
  const watchers = [];
  const listeners = [];
  const changes = [];
  const watcher = new DirectoryWatcher({
    target: root,
    filenameFilter: name => name === 'snapshot.json',
    watchFn: (_directory, _options, listener) => {
      const stream = new EventEmitter();
      stream.close = () => {};
      watchers.push(stream);
      listeners.push(listener);
      return stream;
    },
    onChange: () => changes.push('change'),
  });
  try {
    watcher.start();
    assert.equal(watchers.length, 1);
    listeners[0]('change', 'other.json');
    assert.equal(changes.length, 0);
    listeners[0]('change', 'snapshot.json');
    assert.equal(changes.length, 1);
  } finally {
    watcher.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test('viewer source retries a broken watch with one deduped warning', async () => {
  const root = mkdtempSync(join(tmpdir(), 'viewer-source-retry-'));
  const statePath = join(root, 'snapshot.json');
  let attempts = 0;
  const watchFn = () => {
    attempts++;
    if (attempts < 3) throw new Error(`EMFILE attempt ${attempts}`);
    const watcher = new EventEmitter();
    watcher.close = () => {};
    return watcher;
  };
  const fixture = sourceFixture({ statePath, watchFn, watchRetryBaseMs: 1 });
  try {
    fixture.source.setupFileWatch();
    await waitFor(() => attempts >= 3, 1_000, 'watch retries did not run');
    assert.equal(attempts, 3);
    assert.equal(fixture.toasts.length, 1, 'repeated retries emit one warning');
    assert.equal(fixture.toasts[0].level, 'warning');
    assert.match(fixture.toasts[0].text, /EMFILE/);
  } finally {
    fixture.source.clearTimers();
    fixture.source.closeWatcher();
    rmSync(root, { recursive: true, force: true });
  }
});
