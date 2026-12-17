import { watch } from 'node:fs';
import { basename, dirname } from 'node:path';
import { DirectoryWatcher } from './dir-watch.mjs';
import { t } from './i18n.mjs';
import {
  boundSnapshotInput, failedReadPlaceholder, readFailureEvidence, readStateFile, ViewerSnapshotError,
} from './viewer-snapshot.mjs';

// Compatible wrapper for the shared DirectoryWatcher backoff schedule: retry
// attempt 0 waits base, attempt 1 waits 2 * base, capped at max.
export function watchRetryDelay(attempt, { base = 1_000, max = 30_000 } = {}) {
  return Math.min(max, base * 2 ** Math.max(0, attempt));
}

// Install the watch before the first read so a one-shot producer that writes
// while the viewer is starting is not missed.
export async function loadInitialSnapshot({ statePath, interactive, setupWatch, load }) {
  if (statePath && interactive) setupWatch();
  return load();
}

// The source adapter owns the watched state file: reads, bounds, generation
// guards, failure placeholders, and the watch/retry lifecycle. It writes the
// snapshot only through the session's documented installer so the session
// remains the single owner of the visible state.
// 中文说明：每次读取带 generation，过期结果直接丢弃；读取/校验失败安装占位快照并保留最后错误；
// 归一化编程错误继续向上抛出到致命处理，不伪装成文件读取失败。
export function createViewerSource({
  session,
  statePath,
  once = false,
  readStateFileFn = readStateFile,
  watchFn = watch,
  watchRetryBaseMs = 1_000,
  requestRepaint = () => {},
} = {}) {
  const ui = session.ui;
  let watcher;
  let watchTimer;
  let watchWarned = false;
  let lastReadError;
  let loadGeneration = 0;
  let closed = false;

  async function loadState(silent = false) {
    const generation = ++loadGeneration;
    const fail = (kind, error, toast) => {
      if (generation !== loadGeneration) return { kind: 'stale', loaded: false };
      const failure = readFailureEvidence(session.snapshot, error);
      lastReadError = failure.lastReadError;
      if (failure.placeholder) {
        session.installPlaceholder(failure.placeholder);
      } else {
        session.invalidateViewState();
        requestRepaint();
      }
      if (!silent && toast) session.addToast(toast, 'failed');
      return { kind, loaded: false, error };
    };
    let raw;
    try {
      raw = await readStateFileFn(statePath);
    } catch (error) {
      return fail('unreadable', error,
        t(ui.language, 'toastSnapshotError', { error: error.message }));
    }
    if (generation !== loadGeneration) return { kind: 'stale', loaded: false };

    let bounded;
    try {
      bounded = boundSnapshotInput(raw);
    } catch (error) {
      if (!(error instanceof ViewerSnapshotError)) throw error;
      const invalid = new ViewerSnapshotError(`invalid snapshot: ${error.message}`);
      return fail('invalid', invalid, t(ui.language, 'toastInvalidSnapshot'));
    }
    if (generation !== loadGeneration) return { kind: 'stale', loaded: false };

    // Programming errors from normalization are not read failures; they reach
    // the fatal handlers instead of being disguised as an unreadable file.
    const loaded = session.acceptSnapshot(bounded, { silent, view: once ? 'once' : 'watch' });
    if (generation !== loadGeneration) return { kind: 'stale', loaded: false };
    if (!loaded) {
      const invalid = new ViewerSnapshotError('snapshot failed schema validation');
      return fail('invalid', invalid);
    }
    lastReadError = undefined;
    await session.syncViewState(() => generation === loadGeneration);
    if (generation !== loadGeneration) return { kind: 'stale', loaded: false };
    return { kind: 'ok', loaded: true };
  }

  function showPlaceholder(view) {
    session.installPlaceholder(failedReadPlaceholder(statePath, lastReadError, { view }));
  }

  function scheduleRead() {
    clearTimeout(watchTimer);
    watchTimer = setTimeout(() => { void loadState(); }, 50);
  }

  function setupFileWatch() {
    if (!statePath || closed) return;
    clearTimeout(watchTimer);
    if (!watcher) {
      const stateName = basename(statePath);
      watcher = new DirectoryWatcher({
        target: dirname(statePath),
        filenameFilter: name => name === stateName,
        watchFn,
        retryBaseMs: watchRetryBaseMs,
        onChange: () => {
          watchWarned = false;
          scheduleRead();
        },
        onError: (error, phase = 'error') => {
          if (watchWarned) return;
          watchWarned = true;
          const unavailable = phase === 'unavailable';
          session.addToast(t(ui.language, unavailable ? 'toastWatchUnavailable' : 'toastWatchError', {
            error: error?.message ?? String(error),
          }), unavailable ? 'warning' : 'failed');
        },
      });
    }
    watcher.start();
  }

  // The runtime tears down clearTimers() and then closeWatcher() as separate
  // steps so the documented ordering (timers -> watcher) stays observable.
  function clearTimers() {
    clearTimeout(watchTimer);
    watchTimer = undefined;
  }

  function closeWatcher() {
    closed = true;
    watcher?.stop();
    watcher = undefined;
  }

  return {
    loadState,
    showPlaceholder,
    setupFileWatch,
    clearTimers,
    closeWatcher,
  };
}
