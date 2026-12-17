import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DagPane } from '../src/controller.mjs';
import { KAOMOJI_FRAMES, KAOMOJI_INTERVAL_MS } from '../src/graph-cells.mjs';
import { WIRE_GLYPHS } from '../src/graph.mjs';
import { buildAgentScene, fullStationRoster, stationTaskRows } from '../src/graph-scene.mjs';
import { normalizeSnapshot } from '../src/model.mjs';
import { agentTaskListLayout } from '../src/render-view.mjs';
import { renderApp } from '../src/render.mjs';
import {
  contrastRatio, createTheme, paletteFor, palettes,
} from '../src/theme.mjs';
import { width as textWidth } from '../src/text.mjs';
import { baseUi, createTestViewer, createUtf8Decoder, withTestTimeout } from './helpers.mjs';
import {
  FRAME_DIR, FRAME_HEIGHTS, FRAME_LANGUAGES, FRAME_SURFACES, FRAME_WIDTHS, expectedFixtureMatrix,
} from './frame-fixtures.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ENV_PREFIX = 'env TMPDIR=/tmp/tmp.KQwGT3TUnV NODE_COMPILE_CACHE=/tmp/tmp.KQwGT3TUnV/node-compile-cache BUN_RUNTIME_TRANSPILER_CACHE_PATH=/tmp/tmp.KQwGT3TUnV/bun-transpiler TZ=UTC';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const stripAnsi = text => String(text).replace(/\x1b\[[0-9;?<>]*[A-Za-z]/g, '');

const FIXED = Object.freeze({
  created: '2026-12-16T09:00:00.000Z',
  updated: '2026-12-16T10:00:00.000Z',
  started: '2026-12-16T09:50:00.000Z',
  completed: '2026-12-16T09:58:00.000Z',
});

const task = (id, description, status, agent, extra = {}) => ({
  id, description, status, ...(agent !== undefined ? { agent } : {}), ...extra,
});
const node = (id, label, state, taskId, agent, extra = {}) => ({
  id, label, state, ...(taskId !== undefined ? { task_id: taskId } : {}),
  ...(agent !== undefined ? { agent } : {}), ...extra,
});

function rawAgentSnapshot({ orphanTasks = false, sessionId = 'agent-view-integration-0001' } = {}) {
  const tasks = [
    task('st_api', 'build the HTTP API', 'running', 'forge', {
      percent: 62, model: 'acme/atlas-code', category: 'builder',
      tokensIn: 12345, tokensOut: 6789, turns: 8, toolCalls: 21, retries: 2,
      tokenRate: [18, 24, 31, 42],
      activity: {
        phase: 'tool', tool: 'bash',
        since: Date.parse(FIXED.started), lastAt: Date.parse(FIXED.updated),
      },
      children: [
        { id: 'child_route', description: 'route requests', status: 'completed' },
        { id: 'child_validate', description: 'validate payload', status: 'running' },
      ],
    }),
    task('st_ship', 'ship the release', 'completed', 'forge', {
      percent: 100, completedAt: FIXED.completed, model: 'acme/atlas-code',
    }),
    task('st_ux', 'polish the UI', 'pending', 'forge', {
      percent: 0, model: 'acme/quill-1',
      children: [{ id: 'child_polish', description: 'polish buttons', status: 'pending' }],
    }),
    task('st_tests', 'run the test suite', 'failed', 'probe', {
      percent: 100, completedAt: FIXED.completed, model: 'acme/orion-reasoner',
      error: 'suite failed', tokensIn: 1000, tokensOut: 500, turns: 4, toolCalls: 9,
    }),
    task('st_docs', 'write the docs', 'completed', 'scribe', {
      percent: 100, completedAt: FIXED.completed, model: 'acme/quill-1',
    }),
    task('st_triage', 'triage the queue', 'pending', undefined, { percent: 0 }),
  ];
  if (orphanTasks) {
    tasks.push(
      task('st_orphan_a', 'Orphan alpha', 'running', 'zephyr', {
        percent: 40, model: 'acme/stream-1', tokensIn: 500, tokensOut: 250,
        turns: 2, toolCalls: 4, startedAt: FIXED.started,
      }),
      task('st_orphan_b', 'Orphan beta', 'pending', 'zephyr', { percent: 0 }),
      task('st_orphan_c', 'Orphan gamma', 'completed', 'zephyr', {
        percent: 100, completedAt: FIXED.completed,
      }),
    );
  }
  return {
    version: 3, mode: 'live', connected: true, sessionId, updatedAt: FIXED.updated,
    runs: [{
      id: 'run_live', name: 'Live multi-agent run', status: 'running',
      createdAt: FIXED.created, updatedAt: FIXED.updated,
      nodes: [
        node('api', 'build-api', 'running', 'st_api', 'forge', { percent: 62, startedAt: FIXED.started }),
        node('ship', 'ship-release', 'completed', 'st_ship', 'forge', { percent: 100, completedAt: FIXED.completed }),
        node('ux', 'polish-ui', 'pending', 'st_ux', 'forge', { percent: 0 }),
        node('tests', 'test-suite', 'failed', 'st_tests', 'probe', {
          percent: 100, completedAt: FIXED.completed, error: 'suite failed',
        }),
        node('docs', 'write-docs', 'completed', 'st_docs', 'scribe', { percent: 100, completedAt: FIXED.completed }),
        node('triage', 'triage-queue', 'pending', 'st_triage', undefined, { percent: 0 }),
        node('loose', 'loose-node', 'pending', undefined, undefined, { percent: 0 }),
      ],
      edges: [{ from: 'api', to: 'tests' }, { from: 'tests', to: 'docs' }],
    }],
    tasks,
  };
}

const multiAgentSnapshot = () => normalizeSnapshot(rawAgentSnapshot());
const interactionSnapshot = () => normalizeSnapshot(rawAgentSnapshot({ orphanTasks: true }));

function cjkSnapshot() {
  return normalizeSnapshot({
    version: 3, mode: 'live', connected: true,
    sessionId: 'agent-view-integration-cjk', updatedAt: FIXED.updated,
    runs: [{
      id: 'run_cjk', name: '中文工作流', status: 'running',
      createdAt: FIXED.created, updatedAt: FIXED.updated,
      nodes: [
        node('j1', '构建接口', 'running', 'st_j1', '构建者', { percent: 45, startedAt: FIXED.started }),
        node('j2', '审查文档', 'failed', 'st_j2', '构建者', { percent: 100, completedAt: FIXED.completed, error: '审查失败' }),
        node('j3', '完成发布', 'pending', 'st_j3', '构建者', { percent: 0 }),
        node('j4', '等待审阅', 'pending', 'st_j4', '审阅者', { percent: 0 }),
      ],
      edges: [{ from: 'j1', to: 'j2' }, { from: 'j2', to: 'j3' }, { from: 'j4', to: 'j3' }],
    }],
    tasks: [
      task('st_j1', '构建 HTTP 接口', 'running', '构建者', {
        percent: 45, model: 'acme/模型', tokensIn: 12345, tokensOut: 6789, turns: 8, toolCalls: 21,
      }),
      task('st_j2', '审查中文文档', 'failed', '构建者', {
        percent: 100, completedAt: FIXED.completed, model: 'acme/审阅',
        error: '审查失败', tokensIn: 2000, tokensOut: 1000, turns: 3, toolCalls: 6,
      }),
      task('st_j3', '完成发布', 'pending', '构建者', { percent: 0, model: 'acme/模型' }),
      task('st_j4', '等待审阅', 'pending', '审阅者', { percent: 0 }),
    ],
  });
}

function stressRunsSnapshot() {
  const base = Date.UTC(2026, 11, 16, 10, 0, 0);
  const runs = Array.from({ length: 256 }, (_, index) => ({
    id: `run_${String(index).padStart(3, '0')}`,
    name: `Stress run ${String(index).padStart(3, '0')}`,
    status: index === 0 ? 'running' : (index % 7 === 0 ? 'failed' : 'completed'),
    createdAt: new Date(base - index * 60_000).toISOString(),
    updatedAt: new Date(base - index * 60_000).toISOString(),
    nodes: [{
      id: `n${index}`, label: `node ${index}`,
      state: index === 0 ? 'running' : 'completed',
      task_id: `t${index}`, agent: `agent-${index % 5}`,
      percent: index === 0 ? 40 : 100,
    }],
    edges: [],
  }));
  const tasks = runs.map((_, index) => ({
    id: `t${index}`, description: `Task ${index}`,
    status: index === 0 ? 'running' : 'completed',
    percent: index === 0 ? 40 : 100, agent: `agent-${index % 5}`,
  }));
  return normalizeSnapshot({
    version: 3, mode: 'live', connected: true,
    sessionId: 'stress-256-runs', updatedAt: FIXED.updated, runs, tasks,
  });
}

function stressStationsSnapshot() {
  const nodes = Array.from({ length: 120 }, (_, index) => ({
    id: `n${index}`, label: `station-task-${index}`,
    state: index === 0 ? 'running' : (index % 3 === 0 ? 'pending' : 'completed'),
    task_id: `t${index}`, agent: `agent-${String(index).padStart(3, '0')}`,
    percent: index === 0 ? 50 : (index % 3 === 0 ? 0 : 100),
  }));
  const tasks = nodes.map((entry, index) => ({
    id: `t${index}`, description: `Station task ${index}`,
    status: entry.state, percent: entry.percent, agent: entry.agent,
  }));
  return normalizeSnapshot({
    version: 3, mode: 'live', connected: true,
    sessionId: 'stress-120-stations', updatedAt: FIXED.updated,
    runs: [{
      id: 'run_many', name: 'Many stations', status: 'running',
      createdAt: FIXED.created, updatedAt: FIXED.updated, nodes, edges: [],
    }],
    tasks,
  });
}

function longCjkSnapshot() {
  const longTitle = '超长中文任务标题用于压力测试边界换行与宽度计算'.repeat(8);
  const longAgent = '智能构建代理'.repeat(4);
  return normalizeSnapshot({
    version: 3, mode: 'live', connected: true,
    sessionId: 'stress-long-cjk', updatedAt: FIXED.updated,
    runs: [{
      id: 'run_cjk', name: longTitle, todoTitle: longTitle, status: 'running',
      createdAt: FIXED.created, updatedAt: FIXED.updated,
      nodes: [
        node('c1', longTitle, 'running', 'tc1', longAgent, { percent: 45, startedAt: FIXED.started }),
        node('c2', '另一个节点'.repeat(10), 'failed', 'tc2', longAgent, {
          percent: 100, completedAt: FIXED.completed, error: '错误信息'.repeat(8),
        }),
        node('c3', 'node-c', 'pending', 'tc3', '审阅者', { percent: 0 }),
      ],
      edges: [{ from: 'c1', to: 'c2' }, { from: 'c2', to: 'c3' }],
    }],
    tasks: [
      task('tc1', longTitle, 'running', longAgent, { percent: 45, model: '模型/超长名称' }),
      task('tc2', '失败任务'.repeat(10), 'failed', longAgent, {
        percent: 100, completedAt: FIXED.completed, error: '错误信息'.repeat(8),
      }),
      task('tc3', '待处理任务'.repeat(6), 'pending', '审阅者', { percent: 0 }),
    ],
  });
}

async function checkpointHistoricalSnapshot(baseDir) {
  const sessionId = 'hist-session';
  const store = join(baseDir, 'store');
  mkdirSync(join(store, 'tasks'), { recursive: true });
  mkdirSync(join(store, 'dag', 'runs'), { recursive: true });
  writeFileSync(join(store, 'dag', 'runs', 'hist.json'), JSON.stringify({
    schemaVersion: 1,
    parentSessionId: sessionId,
    id: 'run_checkpoint_hist',
    name: 'Checkpoint historical run',
    status: 'completed',
    createdAt: '2026-12-15T09:00:00.000Z',
    updatedAt: '2026-12-15T10:00:00.000Z',
    checkpointSeq: 3,
    nodes: [
      { id: 'hist_plan', label: 'hist-plan', state: 'completed', task_id: 'ot_plan', percent: 100, agent: 'historian' },
      { id: 'hist_docs', label: 'hist-docs', state: 'completed', task_id: 'ot_docs', percent: 100, agent: 'historian' },
    ],
    edges: [{ from: 'hist_plan', to: 'hist_docs' }],
  }));
  const controller = new DagPane({
    sessionId,
    parentPane: 'parent',
    socket: '/tmp/herdr.sock',
    stateDir: join(baseDir, 'controller-state'),
    cwd: baseDir,
    node: process.execPath,
    viewer: '/tmp/viewer.mjs',
    herdr: async () => ({}),
    taskStateDirs: [{ root: store, origin: 'explicit', label: 'explicit store' }],
  });
  try {
    await controller.restoreRuns();
    assert.equal(controller.runs.length, 1, 'checkpoint scanner restores one historical run');
    const historical = controller.runs[0];
    assert.equal(historical.id, 'run_checkpoint_hist');
    assert.equal(historical.checkpointSeq, 3);
    return normalizeSnapshot({
      version: 3, mode: 'live', connected: true, sessionId, updatedAt: FIXED.updated,
      runs: [{
        id: 'run_live', name: 'Live multi-agent run', status: 'running',
        createdAt: FIXED.created, updatedAt: FIXED.updated,
        nodes: [
          node('api', 'build-api', 'running', 'st_api', 'forge', { percent: 62, startedAt: FIXED.started }),
          node('tests', 'test-suite', 'failed', 'st_tests', 'probe', {
            percent: 100, completedAt: FIXED.completed, error: 'suite failed',
          }),
        ],
        edges: [{ from: 'api', to: 'tests' }],
      }, historical],
      tasks: [
        task('st_api', 'Live build task', 'running', 'forge', {
          percent: 62, model: 'acme/atlas-code', tokensIn: 100, tokensOut: 50, turns: 2, toolCalls: 3,
        }),
        task('st_tests', 'Live test task', 'failed', 'probe', {
          percent: 100, model: 'acme/orion-reasoner', error: 'suite failed',
        }),
        task('ot_plan', 'Checkpoint plan task', 'completed', 'historian', {
          percent: 100, completedAt: '2026-12-15T10:00:00.000Z',
          model: 'acme/archive-1', tokensIn: 777, tokensOut: 333, turns: 3, toolCalls: 5, retries: 1,
          children: [{ id: 'child_hist', description: 'archive artifacts', status: 'completed' }],
        }),
        task('ot_docs', 'Checkpoint docs task', 'completed', 'historian', {
          percent: 100, completedAt: '2026-12-15T09:55:00.000Z', model: 'acme/archive-1',
        }),
      ],
    });
  } finally {
    await controller.stop();
  }
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function frameLines(text) {
  return text.split('\n');
}

function assertExactWidths(text, width, height, label) {
  const lines = frameLines(stripAnsi(text));
  assert.equal(lines.length, height, `${label}: height ${lines.length} !== ${height}`);
  for (let row = 0; row < lines.length; row += 1) {
    assert.equal(
      textWidth(lines[row]), width,
      `${label}: row ${row} width ${textWidth(lines[row])} !== ${width}: ${JSON.stringify(lines[row])}`,
    );
  }
}

function onceOutput(stdout) {
  return stdout.endsWith('\n') ? stdout.slice(0, -1) : stdout;
}

function makeTempRoot(t, prefix = 'dag-agent-view-int-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const configDir = join(dir, 'config');
  mkdirSync(configDir, { recursive: true });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, configDir };
}

function cleanEnv(extra = {}) {
  const env = { ...process.env, TZ: 'UTC', ...extra };
  if (!Object.hasOwn(extra, 'NO_COLOR')) delete env.NO_COLOR;
  return env;
}

function runOnce({
  statePath, configDir, width, height, language = 'en',
  theme, noColor = true, noMotion = true, env = {}, extraArgs = [],
}) {
  writeFileSync(join(configDir, 'config.json'), JSON.stringify({ version: 1, language }));
  const args = ['src/viewer.mjs', '--state', statePath, '--once'];
  if (noColor) args.push('--no-color');
  if (noMotion) args.push('--no-motion');
  if (theme) args.push('--theme', theme);
  args.push('--width', String(width), '--height', String(height), ...extraArgs);
  const run = spawnSync(process.execPath, args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 25_000,
    env: cleanEnv({ NERO_HERDR_DAG_CONFIG_DIR: configDir, ...env }),
  });
  return {
    command: `${ENV_PREFIX} NERO_HERDR_DAG_CONFIG_DIR=${configDir} bun ${args.join(' ')}`,
    status: run.status,
    stdout: run.stdout ?? '',
    stderr: run.stderr ?? '',
    output: run.stdout ? onceOutput(run.stdout) : '',
  };
}

function writeSidecar(statePath, snapshot, viewLayer) {
  writeFileSync(`${statePath}.view.json`, JSON.stringify({
    version: 1, sessionId: snapshot.sessionId, expanded: {},
    ...(viewLayer === undefined ? {} : { viewLayer }),
  }));
}

function removeSidecar(statePath) {
  rmSync(`${statePath}.view.json`, { force: true });
}

function press(viewer, key, name = key) {
  viewer.handleKey(key, { sequence: key, name });
}

async function makeViewer({
  snapshot, width = 140, height = 42, columns = width, rows = height,
  language = 'en', viewLayer = 'agent', statePath,
} = {}) {
  const saves = [];
  const written = [];
  const path = statePath ?? join(tmpdir(), `dag-agent-view-viewer-${crypto.randomUUID()}.json`);
  const { viewer } = await createTestViewer({
    args: {
      statePath: path, interactive: false, noColor: true, noMotion: true, fps: 10,
    },
    deps: {
      loadConfig: async () => ({ language }),
      loadOmoTheme: async () => 'system',
      loadOmoAppearance: async () => ({}),
      readStateFile: async () => snapshot,
      loadViewState: async (_path, sessionId) => ({
        version: 1, sessionId, expanded: {},
        ...(viewLayer ? { viewLayer } : {}),
      }),
      saveViewState: async (_path, view) => { saves.push(structuredClone(view)); },
      columns,
      rows,
      write: text => written.push(text),
    },
  });
  await viewer.start();
  viewer.ui.follow = false;
  viewer.draw();
  return { viewer, saves, written, statePath: path };
}

function clickPointFor(text, needle) {
  const lines = frameLines(text);
  const row = lines.findIndex(line => line.includes(needle));
  assert.ok(row >= 0, `frame does not contain ${JSON.stringify(needle)}`);
  const index = lines[row].indexOf(needle);
  return { x: textWidth(lines[row].slice(0, index)), y: row };
}

function kaomojiTokens() {
  return [...new Set(Object.values(KAOMOJI_FRAMES)
    .flatMap(tier => [...tier.compact, ...tier.full])
    .map(token => token.trim()))].sort((left, right) => right.length - left.length);
}

const KAOMOJI = kaomojiTokens();

function kaomojiIn(text) {
  const found = new Set();
  let remaining = String(text);
  for (const token of KAOMOJI) {
    if (!remaining.includes(token)) continue;
    found.add(token);
    remaining = remaining.split(token).join(' ');
  }
  return [...found].sort();
}

function cellContrast(cell) {
  return contrastRatio(cell.fg, cell.bg);
}

function processGone(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
}

function sgrClick(x, y, button = 0) {
  return `\x1b[<${button};${x + 1};${y + 1}M`;
}

function sgrWheel(x, y, { down = true } = {}) {
  return `\x1b[<${down ? 65 : 64};${x + 1};${y + 1}M`;
}

function ptyViewer({ cols, rows, configDir, args }) {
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
          .replace(/\x1b\[[0-9;?<>]*[A-Za-z]/g, '')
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
    cwd: ROOT,
    env: cleanEnv({ NERO_HERDR_DAG_CONFIG_DIR: configDir }),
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

  const waitForFrame = ({ after = 0, predicate = () => true, timeoutMs = 6_000, label = 'frame' } = {}) =>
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
        `${label} timeout after ${timeoutMs}ms (frames=${frames.length}) tail=${raw.slice(-700)}`,
      )), timeoutMs);
      check();
    });

  const waitForRaw = (predicate, { timeoutMs = 4_000, label = 'raw' } = {}) =>
    new Promise((resolve, reject) => {
      const started = Date.now();
      const tick = () => {
        if (predicate(raw)) return resolve(raw);
        if (Date.now() - started >= timeoutMs) {
          return reject(new Error(`${label} timeout; raw tail=${raw.slice(-400)}`));
        }
        setTimeout(tick, 20);
      };
      tick();
    });

  const latest = () => frames.at(-1);

  const send = text => child.terminal.write(text);

  const clickText = (needle, { occurrence = 0, minX = 0 } = {}) => {
    const frame = latest();
    assert.ok(frame, 'a frame must be painted before clicking');
    const lines = frameLines(frame.text);
    const matches = [];
    lines.forEach((line, row) => {
      let from = 0;
      for (;;) {
        const index = line.indexOf(needle, from);
        if (index < 0) break;
        const x = textWidth(line.slice(0, index));
        if (x >= minX) matches.push({ x, y: row });
        from = index + Math.max(1, needle.length);
      }
    });
    const point = matches[occurrence];
    assert.ok(point, `frame does not contain ${JSON.stringify(needle)}`);
    send(sgrClick(point.x, point.y));
    return point;
  };

  const clickPoint = (x, y, button = 0) => send(sgrClick(x, y, button));

  const exited = curr => {
    if (typeof curr.exitCode === 'number' || typeof curr.signalCode === 'number') {
      return Promise.resolve(curr.exitCode ?? 0);
    }
    return curr.exited;
  };

  return {
    child,
    frames,
    pid: child.pid,
    raw: () => raw,
    latest,
    waitForFrame,
    waitForRaw,
    send,
    clickText,
    clickPoint,
    resize: (nextCols, nextRows) => child.terminal.resize(nextCols, nextRows),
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

test('stream UTF-8 decoding preserves box-drawing glyphs split across PTY chunks', () => {
  const decoder = createUtf8Decoder();
  const expected = '│ ──────────── │';
  const bytes = new TextEncoder().encode(expected);
  let decoded = '';
  for (let index = 0; index < bytes.length; index += 1) {
    decoded += decoder.decode(bytes.subarray(index, index + 1));
  }
  decoded += decoder.flush();
  assert.equal(decoded, expected);
  assert.equal(decoded.includes('\uFFFD'), false);
  assert.equal(textWidth(decoded), textWidth(expected));
});

async function frozenPair(pty, label) {
  let last = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    while (Date.now() % 1000 > 100) await sleep(10);
    const firstAt = pty.frames.length;
    pty.send('l');
    const first = await pty.waitForFrame({
      after: firstAt,
      predicate: () => true,
      timeoutMs: 4_000,
      label: `${label} first`,
    });
    await sleep(KAOMOJI_INTERVAL_MS.running + 80);
    const secondAt = pty.frames.length;
    pty.send('l');
    const second = await pty.waitForFrame({
      after: secondAt,
      predicate: () => true,
      timeoutMs: 4_000,
      label: `${label} second`,
    });
    last = { first, second };
    if (first.text === second.text) return last;
  }
  assert.equal(last.second.text, last.first.text, `${label}: frames remain identical`);
  return last;
}

function noViewerProcessFor(marker) {
  const ps = spawnSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' });
  if (ps.status !== 0) return true;
  return !ps.stdout.split('\n').some(line => line.includes('src/viewer.mjs') && line.includes(marker));
}

// ---------------------------------------------------------------------------
// Golden corpus sanity (9 surfaces / 90 fixtures)
// ---------------------------------------------------------------------------

test('golden corpus covers 9 surfaces and 90 fixtures', () => {
  const fixtureDir = fileURLToPath(FRAME_DIR);
  const files = readdirSync(fixtureDir).filter(name => name.endsWith('.json')).sort();
  assert.equal(FRAME_SURFACES.length, 9);
  assert.deepEqual(FRAME_SURFACES, [
    'details', 'help', 'palette', 'switcher', 'settings', 'tour', 'plan', 'agent', 'dag',
  ]);
  assert.equal(FRAME_WIDTHS.length, 5);
  assert.deepEqual(FRAME_LANGUAGES, ['en', 'zh']);
  assert.equal(files.length, 90);
  assert.deepEqual(files, expectedFixtureMatrix());
  for (const width of FRAME_WIDTHS) {
    assert.ok(FRAME_HEIGHTS[width] > 0);
  }
});

// ---------------------------------------------------------------------------
// (a) Default launch + headless --once --state matrix
// ---------------------------------------------------------------------------

test('default headless launch at 112x40 and 70x24 shows AGENTS and populated AGENT TASKS before any click', { timeout: 60_000 }, t => {
  const { dir, configDir } = makeTempRoot(t, 'dag-agent-default-');
  const statePath = join(dir, 'snapshot.json');
  const snapshot = multiAgentSnapshot();
  writeFileSync(statePath, JSON.stringify(snapshot));
  removeSidecar(statePath);

  for (const { width, height } of [{ width: 112, height: 40 }, { width: 70, height: 24 }]) {
    for (const language of ['en', 'zh']) {
      removeSidecar(statePath);
      const run = runOnce({ statePath, configDir, width, height, language });
      assert.equal(run.status, 0, `${language} ${width}: ${run.stderr}`);
      assert.equal(run.stderr, '');
      assertExactWidths(run.output, width, height, `default ${language} ${width}x${height}`);
      const panel = language === 'zh' ? '代理' : 'AGENTS';
      const tasks = language === 'zh' ? '代理任务' : 'AGENT TASKS';
      assert.ok(run.output.includes(panel), `${language} ${width}: ${panel} workspace`);
      assert.ok(run.output.includes(tasks), `${language} ${width}: ${tasks} panel`);
      assert.ok(run.output.includes('@forge'), `${language} ${width}: selected agent station`);
      assert.ok(run.output.includes('build the HTTP API'), `${language} ${width}: task row label`);
      assert.ok(run.output.includes('62%'), `${language} ${width}: task row progress`);
      assert.ok(run.output.includes('polish the UI'), `${language} ${width}: second multi-task row`);
      assert.equal(run.output.includes('▸ GRAPH'), false, `${language} ${width}: Agent paints no DAG graph`);
      assert.equal(run.output.includes('CELLS ·'), false, `${language} ${width}: Agent paints no DAG cells`);
      assert.equal(existsSync(`${statePath}.view.json`), false, '--once does not create a sidecar');
    }
  }
  assert.equal(existsSync(dir), true);
});

test('headless --once --state renders Agent and saved DAG layers at 112/120/140/160/111/90/70/54 en/zh', { timeout: 120_000 }, t => {
  const { dir, configDir } = makeTempRoot(t, 'dag-agent-matrix-');
  const statePath = join(dir, 'snapshot.json');
  const snapshot = multiAgentSnapshot();
  writeFileSync(statePath, JSON.stringify(snapshot));
  const widths = [
    { width: 112, height: 40 },
    { width: 120, height: 40 },
    { width: 140, height: 42 },
    { width: 160, height: 42 },
    { width: 111, height: 40 },
    { width: 90, height: 30 },
    { width: 70, height: 24 },
    { width: 54, height: 42 },
  ];
  for (const { width, height } of widths) {
    for (const language of ['en', 'zh']) {
      removeSidecar(statePath);
      const agent = runOnce({ statePath, configDir, width, height, language });
      assert.equal(agent.status, 0, `${language} ${width} agent: ${agent.stderr}`);
      assert.equal(agent.stderr, '');
      assertExactWidths(agent.output, width, height, `agent ${language} ${width}x${height}`);
      const panel = language === 'zh' ? '代理' : 'AGENTS';
      const tasks = language === 'zh' ? '代理任务' : 'AGENT TASKS';
      assert.ok(agent.output.includes(panel), `${language} ${width}: Agent workspace`);
      assert.ok(agent.output.includes(tasks), `${language} ${width}: Agent task panel`);
      assert.ok(agent.output.includes('@forge'), `${language} ${width}: Agent station card/roster`);
      assert.ok(agent.output.includes('build the HTTP API'), `${language} ${width}: Agent task row`);
      assert.ok(agent.output.includes('62%'), `${language} ${width}: Agent percent`);
      assert.equal(agent.output.includes('▸ GRAPH') || agent.output.includes('▸ 图谱'), false,
        `${language} ${width}: Agent has no DAG graph header`);
      assert.equal(/CELLS ·/.test(agent.output), false, `${language} ${width}: Agent has no DAG cells`);
      assert.equal(/Graph error|图谱错误/.test(agent.output), false);

      writeSidecar(statePath, snapshot, 'dag');
      const dag = runOnce({ statePath, configDir, width, height, language });
      assert.equal(dag.status, 0, `${language} ${width} dag: ${dag.stderr}`);
      assert.equal(dag.stderr, '');
      assertExactWidths(dag.output, width, height, `dag ${language} ${width}x${height}`);
      assert.equal(dag.output.includes(panel), false, `${language} ${width}: DAG paints no Agent workspace`);
      assert.equal(dag.output.includes(tasks), false, `${language} ${width}: DAG paints no Agent tasks panel`);
      assert.equal(dag.output.includes('@forge'), false, `${language} ${width}: DAG paints no station cards`);
      if (width >= 112) {
        assert.ok(dag.output.includes(language === 'zh' ? '▸ 图谱' : '▸ GRAPH'),
          `${language} ${width}: DAG graph header`);
        assert.ok(dag.output.includes(language === 'zh' ? '导航' : 'NAVIGATION'),
          `${language} ${width}: DAG navigation`);
        assert.ok(dag.output.includes(language === 'zh' ? '当前节点' : 'CURRENT NODE') ||
          dag.output.includes(language === 'zh' ? '节点 · build-api' : 'NODE · build-api'),
        `${language} ${width}: DAG node details`);
      } else {
        assert.ok(/CELLS ·/.test(dag.output) || dag.output.includes('节点 · Live multi-agent run'),
          `${language} ${width}: DAG narrow cells/duty panel`);
        assert.ok(dag.output.includes(language === 'zh' ? '当前节点' : 'CURRENT NODE'),
          `${language} ${width}: DAG narrow details`);
      }
      assert.equal(/Graph error|图谱错误/.test(dag.output), false);
      assert.notEqual(
        createHash('sha256').update(agent.output).digest('hex'),
        createHash('sha256').update(dag.output).digest('hex'),
        `${language} ${width}: layers paint different frames`,
      );
    }
  }
  assert.ok(existsSync(dir));
});

// ---------------------------------------------------------------------------
// (b) .view.json viewLayer round-trip and invalid sidecars
// ---------------------------------------------------------------------------

test('.view.json viewLayer round-trips through --once --state and PTY, defaults to Agent, and rejects invalid files without crashing', { timeout: 90_000 }, async t => {
  const { dir, configDir } = makeTempRoot(t, 'dag-agent-viewrt-');
  const statePath = join(dir, 'snapshot.json');
  const snapshot = multiAgentSnapshot();
  writeFileSync(statePath, JSON.stringify(snapshot));
  writeFileSync(join(configDir, 'config.json'), JSON.stringify({ version: 1, language: 'en' }));
  const children = new Set();

  removeSidecar(statePath);
  const missing = runOnce({ statePath, configDir, width: 120, height: 40 });
  assert.equal(missing.status, 0, missing.stderr);
  assert.match(missing.output, /AGENTS/);
  assert.match(missing.output, /AGENT TASKS/);
  assert.equal(missing.output.includes('▸ GRAPH'), false);
  assert.equal(existsSync(`${statePath}.view.json`), false, 'missing sidecar stays absent');

  writeSidecar(statePath, snapshot, 'dag');
  const savedDag = runOnce({ statePath, configDir, width: 120, height: 40 });
  assert.equal(savedDag.status, 0, savedDag.stderr);
  assert.match(savedDag.output, /▸ GRAPH/);
  assert.equal(savedDag.output.includes('AGENTS'), false);

  writeSidecar(statePath, snapshot, 'agent');
  const savedAgent = runOnce({ statePath, configDir, width: 120, height: 40 });
  assert.equal(savedAgent.status, 0, savedAgent.stderr);
  assert.match(savedAgent.output, /AGENTS/);
  assert.match(savedAgent.output, /AGENT TASKS/);

  writeSidecar(statePath, snapshot, 'task');
  const invalidLayer = runOnce({ statePath, configDir, width: 120, height: 40 });
  assert.equal(invalidLayer.status, 0, 'invalid viewLayer must not crash the viewer');
  assert.equal(invalidLayer.stderr, '');
  assert.match(invalidLayer.output, /AGENTS/);
  assert.match(invalidLayer.output, /AGENT TASKS/);
  assert.match(invalidLayer.output, /view preferences: Invalid DAG view preferences\./);

  writeFileSync(`${statePath}.view.json`, '{not json');
  const invalidJson = runOnce({ statePath, configDir, width: 120, height: 40 });
  assert.equal(invalidJson.status, 0, 'malformed sidecar must not crash the viewer');
  assert.equal(invalidJson.stderr, '');
  assert.match(invalidJson.output, /AGENTS/);
  assert.match(invalidJson.output, /AGENT TASKS/);
  assert.match(invalidJson.output, /view preferences: Invalid DAG view preferences\./);

  // Real PTY: w persists dag into the sidecar, --once reads it back, removal returns to Agent.
  removeSidecar(statePath);
  const pty = ptyViewer({
    cols: 120, rows: 40, configDir,
    args: ['--state', statePath, '--no-color', '--no-motion', '--fps', '12'],
  });
  children.add(pty.child);
  t.after(() => {
    for (const child of children) {
      if (typeof child.exitCode !== 'number' && typeof child.signalCode !== 'number') {
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
      }
    }
  });
  try {
    const initial = await pty.waitForFrame({
      predicate: text => text.includes('AGENTS') && text.includes('@forge'),
      label: 'round-trip initial Agent',
    });
    assert.match(initial.text, /AGENT TASKS · @forge/);
    await sleep(120);
    pty.send('w');
    await pty.waitForFrame({
      after: initial.index + 1,
      predicate: text => text.includes('▸ GRAPH') && !text.includes('AGENTS'),
      label: 'round-trip DAG after w',
    });
    let sidecar;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      if (existsSync(`${statePath}.view.json`)) {
        try {
          sidecar = JSON.parse(readFileSync(`${statePath}.view.json`, 'utf8'));
          if (sidecar.viewLayer === 'dag') break;
        } catch { /* wait for atomic write */ }
      }
      await sleep(25);
    }
    assert.equal(sidecar?.viewLayer, 'dag', 'PTY w persisted viewLayer dag into .view.json');
    assert.equal(sidecar.sessionId, snapshot.sessionId);
    const pid = pty.pid;
    const exitCode = await pty.close();
    children.delete(pty.child);
    assert.equal(exitCode, 0, 'PTY viewer exits cleanly after saving view state');
    assert.equal(processGone(pid), true);
    assert.equal(JSON.parse(readFileSync(`${statePath}.view.json`, 'utf8')).viewLayer, 'dag');

    const roundTrip = runOnce({ statePath, configDir, width: 120, height: 40 });
    assert.equal(roundTrip.status, 0, roundTrip.stderr);
    assert.match(roundTrip.output, /▸ GRAPH/);
    assert.equal(roundTrip.output.includes('AGENTS'), false);

    removeSidecar(statePath);
    const backToDefault = runOnce({ statePath, configDir, width: 120, height: 40 });
    assert.equal(backToDefault.status, 0, backToDefault.stderr);
    assert.match(backToDefault.output, /AGENTS/);
    assert.match(backToDefault.output, /AGENT TASKS/);
  } finally {
    children.clear();
  }
  rmSync(dir, { recursive: true, force: true });
  assert.equal(existsSync(dir), false, 'round-trip temp dir removed');
});

// ---------------------------------------------------------------------------
// (c) w whole-frame toggle, historical run, selection/filter/focus + mouse off
// ---------------------------------------------------------------------------

test('w toggles the whole frame Agent<->DAG at 140x42 and 70x24 while preserving selected task, filter, focus and historical run', { timeout: 60_000 }, async t => {
  const { dir } = makeTempRoot(t, 'dag-agent-wtoggle-');
  const snapshot = await checkpointHistoricalSnapshot(dir);
  for (const { width, height } of [{ width: 140, height: 42 }, { width: 70, height: 24 }]) {
    const { viewer, saves } = await makeViewer({ snapshot, width, height });
    assert.equal(viewer.ui.viewLayer, 'agent');
    assert.equal(viewer.lastRender.layout.layer, 'agent');
    assert.ok(viewer.lastRender.hitboxes.regions.has('agentTasks'));
    const forgeRect = viewer.lastRender.hitboxes.stations.get(JSON.stringify(['agent', 'forge']));
    assert.ok(forgeRect, `${width}: forge station hitbox`);
    viewer.selectAt(forgeRect.x + 1, forgeRect.y + (forgeRect.h > 1 ? 1 : 0));
    viewer.draw();
    assert.equal(viewer.ui.focus, 'agents');
    assert.equal(viewer.ui.selectedNodeId, 'api');

    const run = viewer.snapshot.runs[0];
    const forgeKey = JSON.stringify(['agent', 'forge']);
    const rows = stationTaskRows(run, forgeKey, {
      selectedNodeId: viewer.ui.selectedNodeId, selectedTaskId: viewer.ui.selectedTaskId,
    });
    const layout = agentTaskListLayout(viewer.lastRender.layout.taskList, rows, {
      scroll: viewer.ui.agentTasksScroll ?? viewer.ui.agentTasksScrollTarget,
      compact: viewer.lastRender.layout.layout !== 'investigation',
    });
    const rowIndex = layout.visible.findIndex(row => row.taskId === 'st_api');
    assert.ok(rowIndex >= 0);
    viewer.selectAt(layout.contentX + 1, layout.contentTop + rowIndex * layout.rowHeight + 1);
    viewer.draw();
    assert.equal(viewer.ui.focus, 'tasks', `${width}: task row click moves focus`);
    assert.equal(viewer.ui.selectedTaskId, 'st_api');
    assert.equal(viewer.lastRender.detailsKey, 'task:st_api');

    press(viewer, 'w');
    viewer.draw();
    assert.equal(viewer.ui.viewLayer, 'dag');
    assertExactWidths(viewer.lastRender.text, width, height, `${width} DAG after selected task`);
    assert.equal(viewer.ui.selectedTaskId, 'st_api');
    assert.equal(viewer.ui.selectedNodeId, 'api');
    assert.match(viewer.lastRender.text, /build-api|build the HTTP API/);
    assert.equal(viewer.lastRender.hitboxes.regions.has('agentTasks'), false);
    assert.equal(viewer.lastRender.hitboxes.regions.has('graph') || viewer.lastRender.layout.layout === 'duty', true);
    assert.ok(saves.length >= 1, 'layer switch persists');

    press(viewer, 'w');
    viewer.draw();
    assert.equal(viewer.ui.viewLayer, 'agent');
    assert.equal(viewer.ui.selectedTaskId, 'st_api');
    assert.equal(viewer.ui.selectedNodeId, 'api');
    if (width >= 112) {
      assert.equal(viewer.ui.focus, 'tasks', `${width}: Agent focus restored after returning`);
      assert.equal(viewer.lastRender.detailsKey, 'task:st_api');
      assert.match(viewer.lastRender.text, /TASK · st_api/);
    } else {
      assert.equal(viewer.ui.focus, 'details', `${width}: details focus survives the layer switch`);
      press(viewer, '3');
      viewer.draw();
      assert.equal(viewer.ui.focus, 'tasks');
      assert.equal(viewer.lastRender.detailsKey, 'task:st_api');
      assert.match(viewer.lastRender.text, /TASK · st_api/);
    }
    assert.ok(viewer.lastRender.hitboxes.regions.has('agentTasks'));

    // Filter + run overview survive a layer round-trip.
    const liveRunRect = viewer.lastRender.hitboxes.runs.get('run_live');
    assert.ok(liveRunRect);
    viewer.selectAt(liveRunRect.x + 1, liveRunRect.y);
    viewer.draw();
    assert.equal(viewer.ui.runOverview, true);
    assert.equal(viewer.lastRender.detailsKey, 'run:run_live');
    press(viewer, '2');
    viewer.draw();
    assert.equal(viewer.ui.graphFilter, 'failed');
    assert.equal(viewer.ui.runOverview, true);
    press(viewer, 'w');
    viewer.draw();
    assert.equal(viewer.ui.viewLayer, 'dag');
    assert.equal(viewer.ui.runOverview, true);
    assert.equal(viewer.ui.graphFilter, 'failed');
    assert.equal(viewer.lastRender.detailsKey, 'run:run_live');
    assert.equal(viewer.lastRender.hitboxes.regions.has('agentTasks'), false);
    press(viewer, 'w');
    viewer.draw();
    assert.equal(viewer.ui.viewLayer, 'agent');
    assert.equal(viewer.ui.runOverview, true);
    assert.equal(viewer.ui.graphFilter, 'failed');
    assert.equal(viewer.lastRender.detailsKey, 'run:run_live');
    press(viewer, '\x1b');
    viewer.draw();
    assert.equal(viewer.ui.graphFilter, 'all');
    assert.equal(viewer.ui.runOverview, true);

    // Focus state (z) survives a layer round-trip.
    viewer.ui.runOverview = false;
    viewer.ui.focus = 'agents';
    viewer.ui.selectedNodeId = 'api';
    viewer.ui.selectedTaskId = 'st_api';
    viewer.ensureSelection();
    viewer.draw();
    press(viewer, 'z');
    viewer.draw();
    assert.equal(viewer.ui.graphFocus, 'api');
    press(viewer, 'w');
    viewer.draw();
    assert.equal(viewer.ui.viewLayer, 'dag');
    assert.equal(viewer.ui.graphFocus, 'api');
    press(viewer, 'w');
    viewer.draw();
    assert.equal(viewer.ui.viewLayer, 'agent');
    assert.equal(viewer.ui.graphFocus, 'api');

    // Historical run: switch with arrow, keep details across w.
    press(viewer, '\x1b[C', 'right');
    viewer.draw();
    assert.equal(viewer.ui.selectedRunId, 'run_checkpoint_hist');
    assert.equal(viewer.ui.selectedNodeId, 'hist_plan');
    assert.equal(viewer.lastRender.run.id, 'run_checkpoint_hist');
    assert.match(viewer.lastRender.text, /@historian/);
    assert.match(viewer.lastRender.text, /Checkpoint plan task|Checkpoint docs task/);
    const histDetails = viewer.lastRender.detailsKey;
    assert.equal(histDetails, 'node:run_checkpoint_hist:hist_plan');
    press(viewer, 'w');
    viewer.draw();
    assert.equal(viewer.ui.viewLayer, 'dag');
    assert.equal(viewer.ui.selectedRunId, 'run_checkpoint_hist');
    assert.equal(viewer.lastRender.detailsKey, histDetails);
    assert.match(viewer.lastRender.text, /Checkpoint historical run/);
    press(viewer, 'w');
    viewer.draw();
    assert.equal(viewer.ui.viewLayer, 'agent');
    assert.equal(viewer.ui.selectedRunId, 'run_checkpoint_hist');
    assert.equal(viewer.lastRender.detailsKey, histDetails);
    assert.match(viewer.lastRender.text, /@historian/);
    assert.equal(viewer.snapshot.runs.length, 2);
  }
});

test('mouse-capture-off (m) station/task clicks and wheel scrolling work through raw mouse reports', async () => {
  const { viewer } = await makeViewer({ snapshot: interactionSnapshot(), width: 140, height: 42 });
  viewer.draw();
  press(viewer, 'm');
  viewer.draw();
  assert.equal(viewer.ui.mouseCapture, false, 'm disables terminal mouse capture');

  const forgeKey = JSON.stringify(['agent', 'forge']);
  const station = viewer.lastRender.hitboxes.stations.get(forgeKey);
  assert.ok(station);
  viewer.onRawInput(sgrClick(station.x + 1, station.y + 1));
  viewer.draw();
  assert.equal(viewer.ui.focus, 'agents');
  assert.equal(viewer.ui.selectedNodeId, 'api');
  assert.match(viewer.lastRender.text, /AGENT TASKS · @forge/);

  const run = viewer.snapshot.runs[0];
  const rows = stationTaskRows(run, forgeKey, {
    selectedNodeId: viewer.ui.selectedNodeId, selectedTaskId: viewer.ui.selectedTaskId,
  });
  const layout = agentTaskListLayout(viewer.lastRender.layout.taskList, rows, {
    scroll: viewer.ui.agentTasksScroll ?? viewer.ui.agentTasksScrollTarget,
    compact: false,
  });
  const taskIndex = layout.visible.findIndex(row => row.taskId === 'st_ux');
  assert.ok(taskIndex >= 0);
  viewer.onRawInput(sgrClick(layout.contentX + 1, layout.contentTop + taskIndex * layout.rowHeight + 1));
  viewer.draw();
  assert.equal(viewer.ui.focus, 'tasks');
  assert.equal(viewer.ui.selectedTaskId, 'st_ux');
  assert.equal(viewer.ui.selectedNodeId, 'ux');
  assert.equal(viewer.lastRender.detailsKey, 'task:st_ux');
  assert.match(viewer.lastRender.text, /TASK · st_ux/);

  const region = viewer.lastRender.hitboxes.regions.get('agentTasks');
  assert.ok(region);
  const before = viewer.lastRender.scroll.agentTasks;
  assert.ok(before.maxScroll >= 1, 'forge task list is scrollable at 140x42');
  assert.equal(before.offset, 0);
  viewer.onRawInput(sgrWheel(region.x + 4, region.y + 4, { down: true }));
  viewer.draw();
  viewer.draw();
  assert.ok((viewer.ui.agentTasksScrollTarget ?? 0) > 0, 'wheel moves the Agent task scroll target');
  assert.ok(viewer.lastRender.scroll.agentTasks.offset > 0, 'wheel paints a scrolled Agent task list');
  viewer.onRawInput(sgrWheel(region.x + 4, region.y + 4, { down: false }));
  viewer.draw();
  viewer.draw();
  assert.equal(viewer.ui.agentTasksScrollTarget, 0, 'wheel up returns to the top');

  // Station -> complete task list across multi-task, Unassigned and virtual stations.
  const unassigned = viewer.lastRender.hitboxes.stations.get(JSON.stringify(['unassigned']));
  if (unassigned) {
    viewer.selectAt(unassigned.x + 1, unassigned.y + 1);
    viewer.draw();
    assert.match(viewer.lastRender.text, /AGENT TASKS · \? Unassigned/);
    assert.match(viewer.lastRender.text, /triage the queue/);
    assert.match(viewer.lastRender.text, /loose-node/);
  }
  await sleep(120);
  press(viewer, '\x1b[C', 'right');
  viewer.draw();
  assert.equal(viewer.ui.selectedRunId, 'orphan:tasks');
  assert.match(viewer.lastRender.text, /@zephyr/);
  assert.match(viewer.lastRender.text, /Orphan alpha/);
  assert.match(viewer.lastRender.text, /AGENT TASKS · @zephyr/);

  press(viewer, 'm');
  viewer.draw();
  assert.equal(viewer.ui.mouseCapture, true, 'm restores mouse capture');
});

// ---------------------------------------------------------------------------
// (d) Historical checkpoint-run fixture via RUNS / arrows
// ---------------------------------------------------------------------------

test('historical checkpoint run selected via RUNS/arrows shows run overview and task details in both layers and survives w', { timeout: 60_000 }, async t => {
  const { dir } = makeTempRoot(t, 'dag-agent-hist-');
  const snapshot = await checkpointHistoricalSnapshot(dir);
  assert.equal(snapshot.runs[0].id, 'run_live');
  assert.equal(snapshot.runs[1].id, 'run_checkpoint_hist');
  assert.equal(snapshot.runs[1].checkpointSeq, 3);
  assert.equal(snapshot.runs[1].source.startsWith('explicit-'), true);

  for (const { width, height } of [{ width: 140, height: 42 }, { width: 70, height: 24 }]) {
    const { viewer } = await makeViewer({ snapshot, width, height });
    assert.match(viewer.lastRender.text, /Live multi-agent run/);
    assert.match(viewer.lastRender.text, /@forge/);

    press(viewer, '\x1b[C', 'right');
    viewer.draw();
    assert.equal(viewer.ui.selectedRunId, 'run_checkpoint_hist');
    assert.equal(viewer.ui.selectedNodeId, 'hist_plan');
    assertExactWidths(viewer.lastRender.text, width, height, `${width} historical Agent`);
    assert.match(viewer.lastRender.text, /Checkpoint historical run/);
    assert.match(viewer.lastRender.text, /@historian/);
    assert.match(viewer.lastRender.text, /AGENT TASKS · @historian/);
    assert.match(viewer.lastRender.text, /Checkpoint plan task/);
    assert.match(viewer.lastRender.text, /Checkpoint docs task/);
    assert.equal(viewer.lastRender.run.id, 'run_checkpoint_hist');
    assert.equal(viewer.lastRender.detailsKey, 'node:run_checkpoint_hist:hist_plan');
    assert.match(viewer.lastRender.text, /Checkpoint plan task/);
    if (width >= 112) assert.match(viewer.lastRender.text, /acme\/archive-1/);

    // Row click selects a historical task and updates the rich details.
    const histKey = JSON.stringify(['agent', 'historian']);
    const roster = fullStationRoster(viewer.lastRender.run);
    assert.equal(roster.stations.some(station => station.key === histKey), true);
    const rows = stationTaskRows(viewer.lastRender.run, histKey, {
      selectedNodeId: viewer.ui.selectedNodeId, selectedTaskId: viewer.ui.selectedTaskId,
    });
    const taskLayout = agentTaskListLayout(viewer.lastRender.layout.taskList, rows, {
      scroll: viewer.ui.agentTasksScroll ?? viewer.ui.agentTasksScrollTarget,
      compact: viewer.lastRender.layout.layout !== 'investigation',
    });
    const planRow = taskLayout.visible.findIndex(row => row.taskId === 'ot_plan');
    assert.ok(planRow >= 0);
    viewer.selectAt(taskLayout.contentX + 1, taskLayout.contentTop + planRow * taskLayout.rowHeight + 1);
    viewer.draw();
    assert.equal(viewer.ui.selectedTaskId, 'ot_plan');
    assert.equal(viewer.lastRender.detailsKey, 'task:ot_plan');
    assert.match(viewer.lastRender.text, /TASK · ot_plan/);
    assert.match(viewer.lastRender.text, /Checkpoint plan task/);
    if (width >= 112) {
      assert.match(viewer.lastRender.text, /acme\/archive-1/);
      assert.match(viewer.lastRender.text, /777|333/);
    }

    // w preserves the historical task details in the DAG layer and back.
    press(viewer, 'w');
    viewer.draw();
    assert.equal(viewer.ui.viewLayer, 'dag');
    assert.equal(viewer.ui.selectedRunId, 'run_checkpoint_hist');
    assert.equal(viewer.ui.selectedTaskId, 'ot_plan');
    assert.ok(['node:run_checkpoint_hist:hist_plan', 'task:ot_plan'].includes(viewer.lastRender.detailsKey));
    assert.match(viewer.lastRender.text, /Checkpoint historical run/);
    if (width >= 112) {
      assert.match(viewer.lastRender.text, /Checkpoint plan task/);
      assert.match(viewer.lastRender.text, /acme\/archive-1/);
    } else {
      assert.match(viewer.lastRender.text, /hist-plan|ot_plan|Checkpoint plan task/);
    }
    assert.equal(viewer.lastRender.hitboxes.stations.size, 0);
    press(viewer, 'w');
    viewer.draw();
    assert.equal(viewer.ui.viewLayer, 'agent');
    assert.equal(viewer.ui.selectedTaskId, 'ot_plan');
    assert.equal(viewer.ui.selectedNodeId, 'hist_plan');
    if (width >= 112) {
      assert.equal(viewer.lastRender.detailsKey, 'task:ot_plan');
      assert.match(viewer.lastRender.text, /TASK · ot_plan/);
    } else {
      // Narrow DAG lands on details, and setViewLayer preserves details focus;
      // moving focus back to tasks still shows the preserved task subject.
      assert.ok(['task:ot_plan', 'node:run_checkpoint_hist:hist_plan'].includes(viewer.lastRender.detailsKey));
      press(viewer, '3');
      viewer.draw();
      assert.equal(viewer.lastRender.detailsKey, 'task:ot_plan');
      assert.match(viewer.lastRender.text, /TASK · ot_plan/);
    }

    // RUNS click opens the historical run overview; w round-trips it.
    const histRect = viewer.lastRender.hitboxes.runs.get('run_checkpoint_hist');
    assert.ok(histRect, `${width}: historical RUNS row hitbox`);
    viewer.selectAt(histRect.x + 1, histRect.y);
    viewer.draw();
    assert.equal(viewer.ui.runOverview, true);
    assert.equal(viewer.ui.selectedRunId, 'run_checkpoint_hist');
    assert.equal(viewer.lastRender.detailsKey, 'run:run_checkpoint_hist');
    assert.match(viewer.lastRender.text, /Checkpoint historical run/);
    assert.match(viewer.lastRender.text, width >= 112 ? /RUN SUMMARY|Historical run/ : /RUN ·|Historical run/);
    assert.match(viewer.lastRender.text, /AGENT TASKS/);
    assert.match(viewer.lastRender.text, /Select an agent station to inspect/);

    press(viewer, 'w');
    viewer.draw();
    assert.equal(viewer.ui.viewLayer, 'dag');
    assert.equal(viewer.ui.runOverview, true);
    assert.equal(viewer.lastRender.detailsKey, 'run:run_checkpoint_hist');
    assert.match(viewer.lastRender.text, /Checkpoint historical run/);
    assert.equal(viewer.lastRender.hitboxes.stations.size, 0);
    press(viewer, 'w');
    viewer.draw();
    assert.equal(viewer.ui.viewLayer, 'agent');
    assert.equal(viewer.ui.runOverview, true);
    assert.equal(viewer.lastRender.detailsKey, 'run:run_checkpoint_hist');

    // Arrows cycle run overview between live and historical runs.
    press(viewer, '\x1b[D', 'left');
    viewer.draw();
    assert.equal(viewer.ui.selectedRunId, 'run_live');
    assert.equal(viewer.ui.runOverview, true);
    assert.equal(viewer.lastRender.detailsKey, 'run:run_live');
    press(viewer, '\x1b[C', 'right');
    viewer.draw();
    assert.equal(viewer.ui.selectedRunId, 'run_checkpoint_hist');
    assert.equal(viewer.lastRender.detailsKey, 'run:run_checkpoint_hist');
  }
});

// ---------------------------------------------------------------------------
// (e) Stress fixtures
// ---------------------------------------------------------------------------

test('256-run rail, 100+ station workspace/roster and long CJK labels render without overflow or crash', { timeout: 90_000 }, async t => {
  const { dir, configDir } = makeTempRoot(t, 'dag-agent-stress-');
  const fixtures = [
    { name: 'runs256', snapshot: stressRunsSnapshot(), language: 'en' },
    { name: 'stations120', snapshot: stressStationsSnapshot(), language: 'en' },
    { name: 'long-cjk', snapshot: longCjkSnapshot(), language: 'zh' },
  ];
  for (const { name, snapshot, language } of fixtures) {
    const statePath = join(dir, `${name}.json`);
    writeFileSync(statePath, JSON.stringify(snapshot));
    removeSidecar(statePath);
    for (const { width, height, lang } of [
      { width: 140, height: 42, lang: language },
      { width: 70, height: 24, lang: language },
      { width: 112, height: 40, lang: 'zh' },
    ]) {
      const run = runOnce({ statePath, configDir, width, height, language: lang });
      assert.equal(run.status, 0, `${name} ${width}x${height} ${lang}: ${run.stderr}`);
      assert.equal(run.stderr, '');
      assertExactWidths(run.output, width, height, `${name} ${width}x${height} ${lang}`);
      assert.equal(/Graph error|图谱错误/.test(run.output), false, `${name}: no graph error`);
      if (lang === 'en') {
        assert.equal(run.output.includes('AGENT TASKS'), true, `${name}: Agent layer`);
      } else {
        assert.ok(run.output.includes('代理') && run.output.includes('代理任务'), `${name}: localized Agent layer`);
      }
      if (name === 'runs256') {
        assert.match(run.output, lang === 'zh' ? /运行 256/ : /RUNS 256/);
        assert.match(run.output, /Stress run 000/);
        assert.match(run.output, /@agent-0/);
      } else if (name === 'stations120') {
        assert.match(run.output, /@agent-000/);
        assert.match(run.output, /Station task 0|station-task-0/);
      } else {
        assert.match(run.output, /超长中文|智能构建代理|核心|节点/);
        assert.match(run.output, /代理/);
      }
    }
  }

  // In-process structural checks: full-height rail and complete 120-station roster.
  const { viewer: runsViewer } = await makeViewer({ snapshot: stressRunsSnapshot(), width: 140, height: 42 });
  const runsRegion = runsViewer.lastRender.hitboxes.regions.get('runs');
  assert.ok(runsRegion);
  assert.ok(runsRegion.h >= 30, 'wide Agent RUNS rail spans the body height');
  assert.equal(runsViewer.lastRender.scroll.runs.contentH, 256, 'RUNS rail content holds all 256 runs');
  assert.ok(runsViewer.lastRender.scroll.runs.viewportH > 0);
  assert.ok(runsViewer.lastRender.scroll.runs.maxScroll > 0);

  const { viewer: stationsViewer } = await makeViewer({ snapshot: stressStationsSnapshot(), width: 140, height: 42 });
  const stationsRun = stationsViewer.snapshot.runs[0];
  assert.equal(buildAgentScene(stationsRun).stations.length, 120);
  assert.equal(fullStationRoster(stationsRun).stations.length, 120);
  assertExactWidths(stationsViewer.lastRender.text, 140, 42, '120 stations wide');
  assert.ok(stationsViewer.lastRender.scroll.agents.contentH > 0);
  assert.match(stationsViewer.lastRender.text, /@agent-00/);

  const { viewer: stationsNarrow } = await makeViewer({ snapshot: stressStationsSnapshot(), width: 70, height: 24 });
  assertExactWidths(stationsNarrow.lastRender.text, 70, 24, '120 stations narrow roster');
  assert.ok(stationsNarrow.lastRender.scroll.agents.contentH > 0);
  assert.match(stationsNarrow.lastRender.text, /@agent-00/);
  assert.equal(stationsNarrow.lastRender.hitboxes.regions.has('agents'), true);

  const { viewer: cjkViewer } = await makeViewer({
    snapshot: longCjkSnapshot(), width: 70, height: 24, language: 'zh',
  });
  assertExactWidths(cjkViewer.lastRender.text, 70, 24, 'long CJK narrow');
  assert.match(cjkViewer.lastRender.text, /代理/);
  assert.match(cjkViewer.lastRender.text, /智能|超长/);
});

// ---------------------------------------------------------------------------
// (f) Themes, NO_COLOR, system transparency, contrast and CJK widths
// ---------------------------------------------------------------------------

test('NO_COLOR, system/light/dark themes, contrast assertions and CJK widths stay exact with borders, ~ and ▸ markers', { timeout: 90_000 }, t => {
  const snapshot = cjkSnapshot();
  const selectedUi = (language = 'en', overrides = {}) => baseUi({
    viewLayer: 'agent', focus: 'tasks', language, motion: false, follow: false,
    selectedNodeId: 'j2', selectedTaskId: 'st_j2', graphFilter: 'failed',
    agentTasksScroll: 1, agentTasksScrollTarget: 1,
    ...overrides,
  });
  const now = 1_700_000_000_000;
  const concretePalettes = ['dark', 'grok-day', 'grok-night', 'light'];

  for (const { width, height } of [
    { width: 140, height: 42 }, { width: 112, height: 40 },
    { width: 70, height: 24 }, { width: 54, height: 42 },
  ]) {
    for (const language of ['en', 'zh']) {
      const noColorPalette = paletteFor('dark');
      const noColorTheme = createTheme({ palette: noColorPalette, color: false });
      const plain = renderApp(snapshot, selectedUi(language), {
        width, height, time: 0, now, palette: noColorPalette, theme: noColorTheme,
      });
      assert.equal(plain.text.includes('\x1b['), false, `${language} ${width}: NO_COLOR emits no ANSI`);
      assertExactWidths(plain.text, width, height, `${language} ${width} NO_COLOR CJK`);
      assert.ok(plain.text.includes('╭') && plain.text.includes('╰'), 'panel borders painted');
      assert.ok(plain.text.includes('▸'), 'selected row marker ▸ survives NO_COLOR');
      assert.ok(plain.text.includes('~'), 'filtered row/station marker ~ survives NO_COLOR');
      assert.ok(plain.text.includes('审查中文文档') || plain.text.includes('完成发布'));
      assert.ok(kaomojiIn(plain.text).length > 0);
      assert.equal(plain.hitboxes.regions.has('agentTasks'), true);
      assert.equal(plain.hitboxes.stations.size > 0, true);

      // Concrete palettes: contrast on actual painted cells (panels, selection,
      // ~ and ▸ markers) plus exact CJK widths under color.
      for (const name of concretePalettes) {
        const palette = paletteFor(name);
        const theme = createTheme({ palette, color: true, truecolor: true });
        const frame = renderApp(snapshot, selectedUi(language), {
          width, height, time: 0, now, palette, theme,
        });
        assert.ok(frame.text.includes('\x1b[48;2;'), `${name} ${language} ${width}: colored background`);
        assertExactWidths(frame.text, width, height, `${name} ${language} ${width} CJK`);
        const regions = frame.hitboxes.regions;
        const tasksRect = regions.get('agentTasks');
        assert.ok(tasksRect, `${name}: agentTasks region`);
        let selectedMarkers = 0;
        let tildeMarkers = 0;
        let whiteSelectionCells = 0;
        let borderCells = 0;
        const markerContrast = [];
        for (let y = 0; y < height; y += 1) {
          for (let x = 0; x < width; x += 1) {
            const cell = frame.canvas.cells[y][x];
            const inTasks = x >= tasksRect.x && x < tasksRect.x + tasksRect.w &&
              y >= tasksRect.y && y < tasksRect.y + tasksRect.h;
            if (cell.ch === '▸') {
              selectedMarkers += 1;
              if (cell.bg === palette.selection && inTasks) markerContrast.push([`▸@${x},${y}`, cellContrast(cell)]);
            }
            if (cell.ch === '~') {
              tildeMarkers += 1;
              // Faded non-matching workspace cards intentionally dim below
              // text contrast; the unfaded task-list ~ is the legible marker.
              if (inTasks) markerContrast.push([`~@${x},${y}`, cellContrast(cell)]);
            }
            if (cell.ch === '╭' || cell.ch === '╰') borderCells += 1;
            if (x >= tasksRect.x && x < tasksRect.x + tasksRect.w &&
                y >= tasksRect.y && y < tasksRect.y + tasksRect.h &&
                cell.bg === palette.selection && cell.fg === palette.white && cell.ch.trim()) {
              whiteSelectionCells += 1;
            }
          }
        }
        assert.ok(selectedMarkers > 0, `${name}: selected ▸ marker painted`);
        assert.ok(tildeMarkers > 0, `${name}: filtered ~ marker painted`);
        assert.ok(whiteSelectionCells > 0, `${name}: selected row label uses white on selection`);
        assert.ok(borderCells > 0, `${name}: panel border cells painted`);
        assert.ok(
          contrastRatio(palette.white, palette.selection) >= 4.5,
          `${name}: selected row label contrast ${contrastRatio(palette.white, palette.selection)}`,
        );
        const borderColor = contrastRatio(palette.borderHot, palette.panel) > 2 ? palette.borderHot : palette.border;
        assert.ok(
          contrastRatio(borderColor, palette.panel) >= 2,
          `${name}: panel border contrast ${contrastRatio(borderColor, palette.panel)}`,
        );
        for (const [label, ratio] of markerContrast) {
          assert.ok(ratio >= 3, `${name} ${language} ${width}: marker ${label} contrast ${ratio}`);
        }
        // Panel interior text stays legible on the panel surface.
        for (const token of ['text', 'dim', 'faint', 'accent']) {
          assert.ok(
            contrastRatio(palette[token], palette.panel) >= 4.5,
            `${name}: panel ${token} contrast ${contrastRatio(palette[token], palette.panel)}`,
          );
        }
      }

      // System theme: page surfaces stay transparent, selected rows use the
      // concrete selection surface, and CJK widths stay exact.
      const darkBg = palettes.dark.bg;
      const lightBg = palettes.light.bg;
      for (const appearance of ['dark', 'light']) {
        const palette = paletteFor('system', { appearance });
        for (const token of ['bg', 'bgAlt', 'panel', 'text', 'white']) {
          assert.equal(palette[token], '', `system ${appearance} ${token} sentinel`);
        }
        const theme = createTheme({ palette, color: true, truecolor: true });
        const frame = renderApp(snapshot, selectedUi(language), {
          width, height, time: 0, now, palette, theme,
        });
        assert.ok(frame.text.includes('\x1b[49m'), `system ${appearance}: default background`);
        assert.equal(frame.text.includes(`\x1b[48;2;${hexRgb(darkBg)}m`), false);
        assert.equal(frame.text.includes(`\x1b[48;2;${hexRgb(lightBg)}m`), false);
        let sentinel = 0;
        for (const row of frame.canvas.cells) {
          for (const cell of row) if (cell.bg === '') sentinel += 1;
        }
        assert.ok(sentinel / (width * height) > 0.8,
          `${language} ${width} ${appearance}: transparent page ${(sentinel / (width * height)).toFixed(3)}`);
        const plainSystem = frame.canvas.toString(createTheme({ palette, color: false }));
        assertExactWidths(plainSystem, width, height, `${language} ${width} system ${appearance} CJK`);
        assert.ok(plainSystem.includes('▸'));
        assert.ok(plainSystem.includes('~'));
        assert.ok(plainSystem.includes('╭'));
      }

      // Concrete dark/light themes paint their page surfaces with exact widths.
      for (const [themeName, expectedBg] of [['dark', darkBg], ['light', lightBg]]) {
        const palette = paletteFor(themeName);
        const theme = createTheme({ palette, color: true, truecolor: true });
        const frame = renderApp(snapshot, selectedUi(language), {
          width, height, time: 0, now, palette, theme,
        });
        assert.ok(frame.text.includes(`\x1b[48;2;${hexRgb(expectedBg)}m`), `${themeName}: page background`);
        const plainTheme = frame.canvas.toString(createTheme({ palette, color: false }));
        assertExactWidths(plainTheme, width, height, `${language} ${width} ${themeName} CJK`);
        assert.match(plainTheme, /构建|审查|完成|待/);
      }
    }
  }

  // Real CLI: NO_COLOR env (no --no-color flag), and dark/light --theme runs.
  const { dir, configDir } = makeTempRoot(t, 'dag-agent-theme-');
  const statePath = join(dir, 'snapshot.json');
  writeFileSync(statePath, JSON.stringify(snapshot));
  removeSidecar(statePath);

  const noColorRun = runOnce({
    statePath, configDir, width: 120, height: 40, language: 'zh',
    noColor: false, env: { NO_COLOR: '1' },
  });
  assert.equal(noColorRun.status, 0, noColorRun.stderr);
  assert.equal(noColorRun.output.includes('\x1b['), false, 'NO_COLOR env emits no ANSI');
  assertExactWidths(noColorRun.output, 120, 40, 'CLI NO_COLOR zh 120x40');
  assert.match(noColorRun.output, /代理/);
  assert.match(noColorRun.output, /代理任务/);
  assert.ok(noColorRun.output.includes('▸'));
  assert.ok(noColorRun.output.includes('╭'));

  const themed = {};
  for (const themeName of ['dark', 'light']) {
    const run = runOnce({
      statePath, configDir, width: 120, height: 40, language: 'zh',
      noColor: false, theme: themeName,
    });
    assert.equal(run.status, 0, `${themeName}: ${run.stderr}`);
    assert.equal(run.stderr, '');
    assert.ok(run.output.includes('\x1b['), `${themeName}: ANSI output`);
    assertExactWidths(run.output, 120, 40, `CLI ${themeName} zh 120x40`);
    assert.match(stripAnsi(run.output), /代理/);
    assert.match(stripAnsi(run.output), /代理任务/);
    assert.ok(stripAnsi(run.output).includes('▸'));
    assert.ok(stripAnsi(run.output).includes('╭'));
    themed[themeName] = run.output;
  }
  assert.notEqual(themed.dark, themed.light, 'dark and light themes paint distinct ANSI frames');
  rmSync(dir, { recursive: true, force: true });
  assert.equal(existsSync(dir), false, 'theme temp dir removed');
});

function hexRgb(hex) {
  const value = Number.parseInt(hex.slice(1), 16);
  return `${(value >> 16) & 255};${(value >> 8) & 255};${value & 255}`;
}

// ---------------------------------------------------------------------------
// (g) Animation with motion on and freezes under no-motion/saved/stale
// ---------------------------------------------------------------------------

test('kaomoji and wire shimmer differ over live time with motion on and freeze under --no-motion/saved/stale', { timeout: 120_000 }, async t => {
  const snapshot = multiAgentSnapshot();
  const palette = paletteFor('dark');
  const theme = createTheme({ palette, color: true, truecolor: true });
  const now = Date.now();
  const ui = baseUi({
    viewLayer: 'agent', focus: 'agents', language: 'en', motion: true, follow: false,
    selectedNodeId: 'api', selectedTaskId: 'st_api',
  });
  const render = (state, overrides, time) => renderApp(state, { ...ui, ...overrides }, {
    width: 140, height: 42, time, now, palette, theme,
  });

  const first = render(snapshot, {}, 0);
  const second = render(snapshot, {}, 700);
  assert.notEqual(first.text, second.text, 'motion frames differ over time');
  assert.notDeepEqual(kaomojiIn(first.text), kaomojiIn(second.text), 'kaomoji cycles over live time');
  const wireGlyphs = new Set(Object.values(WIRE_GLYPHS).filter(glyph => typeof glyph === 'string' && glyph.trim()));
  let wireDiffs = 0;
  let wireCells = 0;
  for (let y = 2; y < 42; y += 1) {
    for (let x = 0; x < 140; x += 1) {
      const before = first.canvas.cells[y][x];
      const after = second.canvas.cells[y][x];
      if (!wireGlyphs.has(before.ch)) continue;
      wireCells += 1;
      if (before.fg !== after.fg || before.flags !== after.flags) wireDiffs += 1;
    }
  }
  assert.ok(wireCells > 0, 'wire glyph cells are painted');
  assert.ok(wireDiffs > 0, 'wire shimmer style differs over live time');

  const stillA = render(snapshot, { motion: false }, 0);
  const stillB = render(snapshot, { motion: false }, 700);
  assert.equal(stillA.text, stillB.text, 'motion off freezes the frame');

  const saved = normalizeSnapshot({ ...snapshot, mode: 'saved', connected: false });
  const savedA = render(saved, {}, 0);
  const savedB = render(saved, {}, 700);
  assert.equal(stripAnsi(savedA.text), stripAnsi(savedB.text), 'saved capture text freezes');
  assert.match(stripAnsi(savedA.text), /SAVED/);
  assert.deepEqual(kaomojiIn(stripAnsi(savedA.text)), kaomojiIn(stripAnsi(savedB.text)));
  let savedBodyDiffs = 0;
  for (let y = 2; y < 42; y += 1) {
    for (let x = 0; x < 140; x += 1) {
      const before = savedA.canvas.cells[y][x];
      const after = savedB.canvas.cells[y][x];
      if (before.fg !== after.fg || before.flags !== after.flags) savedBodyDiffs += 1;
    }
  }
  assert.equal(savedBodyDiffs, 0, 'saved body animation freezes');

  const stale = normalizeSnapshot({
    ...snapshot,
    provenance: { origin: 'controller', capturedAt: new Date(now - 7_200_000).toISOString() },
  });
  const staleA = render(stale, {}, 0);
  const staleB = render(stale, {}, 700);
  assert.equal(stripAnsi(staleA.text), stripAnsi(staleB.text), 'stale capture text freezes');
  assert.match(stripAnsi(staleA.text), /STALE/);
  assert.deepEqual(kaomojiIn(stripAnsi(staleA.text)), kaomojiIn(stripAnsi(staleB.text)));
  let staleBodyDiffs = 0;
  for (let y = 2; y < 42; y += 1) {
    for (let x = 0; x < 140; x += 1) {
      const before = staleA.canvas.cells[y][x];
      const after = staleB.canvas.cells[y][x];
      if (before.fg !== after.fg || before.flags !== after.flags) staleBodyDiffs += 1;
    }
  }
  assert.equal(staleBodyDiffs, 0, 'stale body animation freezes');

  // Real PTY: motion on differs over live time; --no-motion/saved/stale freeze.
  const { dir, configDir } = makeTempRoot(t, 'dag-agent-anim-');
  const freshPath = join(dir, 'live.json');
  const savedPath = join(dir, 'saved.json');
  const stalePath = join(dir, 'stale.json');
  const wholeSecond = Math.floor(Date.now() / 1000) * 1000;
  writeFileSync(freshPath, JSON.stringify(snapshot));
  writeFileSync(savedPath, JSON.stringify({
    ...snapshot, mode: 'saved', connected: false,
    provenance: { origin: 'controller', capturedAt: new Date(wholeSecond - 3_600_000).toISOString() },
  }));
  writeFileSync(stalePath, JSON.stringify({
    ...snapshot,
    provenance: { origin: 'controller', capturedAt: new Date(wholeSecond - 7_200_000).toISOString() },
  }));
  writeFileSync(join(configDir, 'config.json'), JSON.stringify({ version: 1, language: 'en' }));
  const children = new Set();
  t.after(() => {
    for (const child of children) {
      if (typeof child.exitCode !== 'number' && typeof child.signalCode !== 'number') {
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
      }
    }
  });

  const livePty = ptyViewer({
    cols: 140, rows: 42, configDir,
    args: ['--state', freshPath, '--no-color', '--fps', '12'],
  });
  children.add(livePty.child);
  try {
    const agentFrame = await livePty.waitForFrame({
      predicate: text => text.includes('@forge') && text.includes('AGENTS'),
      timeoutMs: 8_000,
      label: 'live motion Agent frame',
    });
    const initialKaomoji = kaomojiIn(agentFrame.text);
    assert.ok(initialKaomoji.length > 0, 'kaomoji painted in live PTY');
    const deadline = agentFrame.at + 2_500;
    let moved = null;
    let previous = agentFrame;
    let cursor = agentFrame.index + 1;
    while (Date.now() < deadline) {
      let next;
      try {
        next = await livePty.waitForFrame({
          after: cursor,
          predicate: text => text.includes('@forge') || text.includes('@probe'),
          timeoutMs: Math.max(100, deadline - Date.now()),
          label: 'live motion next frame',
        });
      } catch {
        break;
      }
      if (next.at - previous.at >= KAOMOJI_INTERVAL_MS.running &&
          JSON.stringify(kaomojiIn(next.text)) !== JSON.stringify(kaomojiIn(previous.text))) {
        moved = { older: previous, newer: next };
        break;
      }
      if (next.at - agentFrame.at >= KAOMOJI_INTERVAL_MS.running &&
          JSON.stringify(kaomojiIn(next.text)) !== JSON.stringify(initialKaomoji)) {
        moved = { older: agentFrame, newer: next };
        break;
      }
      previous = next;
      cursor = next.index + 1;
    }
    assert.ok(moved, 'live PTY repaints different kaomoji over time');
    assert.notDeepEqual(kaomojiIn(moved.newer.text), kaomojiIn(moved.older.text));
    const livePid = livePty.pid;
    const liveExit = await livePty.close();
    children.delete(livePty.child);
    assert.equal(liveExit, 0, 'live motion PTY exits cleanly');
    assert.equal(processGone(livePid), true, 'live motion PTY child gone');

    const frozenCases = [
      { label: 'no-motion', args: ['--state', freshPath, '--no-motion', '--no-color', '--fps', '12'] },
      { label: 'saved', args: ['--state', savedPath, '--no-color', '--fps', '12'] },
      { label: 'stale', args: ['--state', stalePath, '--no-color', '--fps', '12'] },
    ];
    for (const scenario of frozenCases) {
      const pty = ptyViewer({ cols: 140, rows: 42, configDir, args: scenario.args });
      children.add(pty.child);
      await pty.waitForFrame({
        predicate: text => text.includes('AGENTS') && (text.includes('@forge') || text.includes('@probe')),
        timeoutMs: 8_000,
        label: `${scenario.label} initial`,
      });
      const pair = await frozenPair(pty, scenario.label);
      assert.equal(pair.first.text, pair.second.text, `${scenario.label}: PTY frames identical`);
      assert.ok(pair.second.at - pair.first.at >= KAOMOJI_INTERVAL_MS.running);
      assert.deepEqual(kaomojiIn(pair.first.text), kaomojiIn(pair.second.text));
      if (scenario.label === 'saved') assert.match(pair.first.text, /SAVED/);
      if (scenario.label === 'stale') assert.match(pair.first.text, /STALE/);
      const pid = pty.pid;
      const exit = await pty.close();
      children.delete(pty.child);
      assert.equal(exit, 0, `${scenario.label}: PTY exits cleanly`);
      assert.equal(processGone(pid), true, `${scenario.label}: PTY child gone`);
    }
  } finally {
    children.clear();
  }
  rmSync(dir, { recursive: true, force: true });
  assert.equal(existsSync(dir), false, 'animation temp dir removed');
});

// ---------------------------------------------------------------------------
// (h) Real PTY interaction at 140x42, 120x40, 70x24
// ---------------------------------------------------------------------------

test('real PTY at 140x42 drives station/task/Unassigned/virtual clicks, w switch, mouse-off wheel and keys', { timeout: 90_000 }, async t => {
  const { dir, configDir } = makeTempRoot(t, 'dag-agent-pty140-');
  const statePath = join(dir, 'snapshot.json');
  writeFileSync(statePath, JSON.stringify(interactionSnapshot()));
  writeFileSync(join(configDir, 'config.json'), JSON.stringify({ version: 1, language: 'en' }));
  removeSidecar(statePath);
  const pty = ptyViewer({
    cols: 140, rows: 42, configDir,
    args: ['--state', statePath, '--no-color', '--no-motion', '--fps', '12'],
  });
  t.after(async () => {
    if (typeof pty.child.exitCode !== 'number' && typeof pty.child.signalCode !== 'number') {
      try { pty.child.kill('SIGKILL'); } catch { /* already gone */ }
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const initial = await pty.waitForFrame({
    predicate: text => text.includes('AGENTS') && text.includes('AGENT TASKS · @forge') &&
      text.includes('build the HTTP API') && text.includes('62%'),
    label: 'PTY 140 default Agent launch',
  });
  assertExactWidths(initial.text, 140, 42, 'PTY 140 initial');
  assert.ok(initial.text.includes('@probe'));
  assert.ok(initial.text.includes('@scribe'));
  assert.ok(initial.text.includes('? Unas'));

  // w switches the whole frame Agent <-> DAG at 140x42.
  await sleep(120);
  pty.send('w');
  const dagFrame = await pty.waitForFrame({
    after: initial.index + 1,
    predicate: text => text.includes('▸ GRAPH') && text.includes('NAVIGATION') && !text.includes('AGENTS'),
    label: 'PTY 140 w -> DAG',
  });
  assert.equal(dagFrame.text.includes('@forge'), false);
  assert.equal(dagFrame.text.includes('AGENT TASKS'), false);
  assertExactWidths(dagFrame.text, 140, 42, 'PTY 140 DAG');
  await sleep(120);
  pty.send('w');
  await pty.waitForFrame({
    after: dagFrame.index + 1,
    predicate: text => text.includes('AGENTS') && text.includes('AGENT TASKS · @forge'),
    label: 'PTY 140 w -> Agent',
  });

  // Station -> rich failed task list -> task row updates details.
  await sleep(120);
  pty.clickText('@probe');
  const probeFrame = await pty.waitForFrame({
    predicate: text => text.includes('AGENT TASKS · @probe') && text.includes('run the test suite') &&
      text.includes('suite failed'),
    label: 'PTY 140 probe tasks',
  });
  await sleep(140);
  pty.clickText('run the test suite', { minX: 80 });
  const failedTask = await pty.waitForFrame({
    after: probeFrame.index + 1,
    predicate: text => text.includes('TASK · st_tests') && text.includes('acme/orion-reasoner') &&
      text.includes('suite failed'),
    label: 'PTY 140 failed task details',
  });

  // Multi-task station: polish UI row updates details.
  await sleep(140);
  pty.clickText('@forge');
  const forgeFrame = await pty.waitForFrame({
    predicate: text => text.includes('AGENT TASKS · @forge') && text.includes('build the HTTP API') &&
      text.includes('polish the UI'),
    label: 'PTY 140 forge tasks',
  });
  await sleep(140);
  pty.clickText('polish the UI', { minX: 80 });
  const uxTask = await pty.waitForFrame({
    after: forgeFrame.index + 1,
    predicate: text => text.includes('TASK · st_ux') && text.includes('polish the UI') &&
      text.includes('Pending'),
    label: 'PTY 140 polish details',
  });
  assert.match(uxTask.text, /TASK · st_ux/);

  // Unassigned station includes a task row and a node-only row.
  await sleep(140);
  pty.clickText('? Unas');
  const unassignedFrame = await pty.waitForFrame({
    predicate: text => text.includes('AGENT TASKS · ? Unassigned') &&
      text.includes('triage the queue') && text.includes('loose-node'),
    label: 'PTY 140 Unassigned tasks',
  });
  await sleep(140);
  pty.clickText('loose-node', { minX: 80 });
  await pty.waitForFrame({
    after: unassignedFrame.index + 1,
    predicate: text => /NODE · loose-node|TASK ·/.test(text) && text.includes('loose-node'),
    label: 'PTY 140 node-only details',
  });

  // Virtual orphan run via arrow, rich rows, row click details, arrow back.
  await sleep(140);
  pty.send('\x1b[C');
  const virtualFrame = await pty.waitForFrame({
    predicate: text => text.includes('@zephyr') && text.includes('AGENT TASKS · @zephyr') &&
      text.includes('Orphan alpha') && text.includes('Orphan beta'),
    label: 'PTY 140 virtual run',
  });
  await sleep(160);
  pty.clickText('Orphan alpha', { minX: 80 });
  const orphanTask = await pty.waitForFrame({
    after: virtualFrame.index + 1,
    predicate: text => text.includes('TASK · st_orphan_a') && text.includes('Orphan alpha') &&
      text.includes('acme/stream-1'),
    label: 'PTY 140 orphan task details',
  });
  await sleep(140);
  pty.send('\x1b[D');
  const backLive = await pty.waitForFrame({
    after: orphanTask.index + 1,
    predicate: text => text.includes('AGENTS') && text.includes('@forge') && text.includes('AGENT TASKS · @forge'),
    label: 'PTY 140 arrow back to live run',
  });

  // Mouse capture off: tracking sequence, footer hint, clicks and wheel still work.
  await sleep(140);
  pty.send('m');
  await pty.waitForRaw(raw => raw.includes('\x1b[?1002l\x1b[?1006l'), { label: 'mouse capture off sequence' });
  const mouseOffFrame = await pty.waitForFrame({
    after: backLive.index + 1,
    predicate: text => text.includes('Herdr select mode'),
    label: 'PTY 140 select-mode footer',
  });
  await sleep(160);
  pty.clickText('@scribe');
  const scribeFrame = await pty.waitForFrame({
    predicate: text => text.includes('AGENT TASKS · @scribe') && text.includes('write the docs'),
    label: 'PTY 140 mouse-off station click',
  });
  await sleep(160);
  pty.clickText('write the docs', { minX: 80 });
  const docsTask = await pty.waitForFrame({
    after: scribeFrame.index + 1,
    predicate: text => text.includes('TASK · st_docs') && text.includes('write the docs'),
    label: 'PTY 140 mouse-off task click',
  });
  await sleep(160);
  pty.clickText('@forge');
  const forgeBeforeWheel = await pty.waitForFrame({
    predicate: text => text.includes('AGENT TASKS · @forge') && text.includes('build the HTTP API') &&
      text.includes('polish the UI') && !text.includes('ship the release'),
    label: 'PTY 140 forge before wheel',
  });
  await sleep(140);
  const tasksLine = forgeBeforeWheel.text.split('\n').findIndex(line => line.includes('AGENT TASKS · @forge'));
  assert.ok(tasksLine >= 0);
  pty.clickPoint(130, tasksLine + 3, 65);
  const wheelFrame = await pty.waitForFrame({
    after: forgeBeforeWheel.index + 1,
    predicate: text => text.includes('AGENT TASKS · @forge') && text.includes('ship the release'),
    label: 'PTY 140 mouse-off wheel scroll',
  });
  assert.notEqual(wheelFrame.text, forgeBeforeWheel.text);

  await sleep(140);
  pty.send('m');
  await pty.waitForRaw(raw => raw.includes('\x1b[?1002h\x1b[?1006h'), { label: 'mouse capture on sequence' });
  await sleep(140);
  pty.send('2');
  const beforeStep = pty.frames.length;
  pty.send('n');
  await pty.waitForFrame({
    after: beforeStep,
    predicate: text => text.includes('AGENTS') && text.includes('@probe') && !text.includes('TASK · st_tests'),
    label: 'PTY 140 agents focus step n',
  });

  const pid = pty.pid;
  const exitCode = await pty.close();
  assert.equal(exitCode, 0, 'PTY 140 child exits cleanly');
  assert.equal(processGone(pid), true, 'PTY 140 child is gone');
  assert.equal(noViewerProcessFor(statePath), true, 'no lingering viewer process for PTY 140 state');
  assert.equal(pty.frames.length >= 12, true, 'PTY 140 produced frames for the transcript');
});

test('real PTY at 120x40 and 70x24 switches layers, handles arrows/clicks/keys, resizes and restores terminal on kill', { timeout: 90_000 }, async t => {
  const { dir, configDir } = makeTempRoot(t, 'dag-agent-pty-small-');
  const statePath = join(dir, 'snapshot.json');
  writeFileSync(statePath, JSON.stringify(interactionSnapshot()));
  writeFileSync(join(configDir, 'config.json'), JSON.stringify({ version: 1, language: 'en' }));
  removeSidecar(statePath);
  const children = new Set();
  t.after(async () => {
    for (const child of children) {
      if (typeof child.exitCode !== 'number' && typeof child.signalCode !== 'number') {
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
      }
    }
    rmSync(dir, { recursive: true, force: true });
  });

  // 120x40: w switch, arrows, task clicks, window resize, SIGTERM restore.
  const wide = ptyViewer({
    cols: 120, rows: 40, configDir,
    args: ['--state', statePath, '--no-color', '--no-motion', '--fps', '12'],
  });
  children.add(wide.child);
  const wideInitial = await wide.waitForFrame({
    predicate: text => text.includes('AGENTS') && text.includes('AGENT TASKS · @forge') &&
      text.includes('build the HTTP API'),
    label: 'PTY 120 initial',
  });
  assertExactWidths(wideInitial.text, 120, 40, 'PTY 120 initial');
  await sleep(120);
  wide.send('w');
  const wideDag = await wide.waitForFrame({
    after: wideInitial.index + 1,
    predicate: text => text.includes('▸ GRAPH') && !text.includes('AGENTS'),
    label: 'PTY 120 DAG',
  });
  await sleep(120);
  wide.send('w');
  await wide.waitForFrame({
    after: wideDag.index + 1,
    predicate: text => text.includes('AGENTS') && text.includes('AGENT TASKS · @forge'),
    label: 'PTY 120 Agent back',
  });
  await sleep(120);
  wide.send('\x1b[C');
  const wideVirtual = await wide.waitForFrame({
    predicate: text => text.includes('@zephyr') && text.includes('Orphan alpha'),
    label: 'PTY 120 virtual run',
  });
  await sleep(120);
  wide.send('\x1b[D');
  await wide.waitForFrame({
    after: wideVirtual.index + 1,
    predicate: text => text.includes('@forge') && text.includes('build the HTTP API'),
    label: 'PTY 120 live run back',
  });
  await sleep(120);
  wide.clickText('@probe');
  const wideProbe = await wide.waitForFrame({
    predicate: text => text.includes('AGENT TASKS · @probe') && text.includes('run the test suite'),
    label: 'PTY 120 probe click',
  });
  await sleep(140);
  wide.clickText('run the test suite');
  await wide.waitForFrame({
    after: wideProbe.index + 1,
    predicate: text => text.includes('TASK · st_tests'),
    label: 'PTY 120 task details',
  });

  // Window resize 120x40 -> 70x24 -> 120x40. The viewer repaints the new layout.
  const beforeResize = wide.frames.length;
  wide.resize(70, 24);
  const narrowResized = await withTestTimeout(
    wide.waitForFrame({
      after: beforeResize,
      predicate: text => text.includes('AGENT TASKS · @probe') && frameLines(text).every(line => textWidth(line) <= 70),
      timeoutMs: 5_000,
      label: 'PTY 120 -> 70 resize',
    }),
    6_000,
    'resize to 70x24 timed out',
  );
  assert.equal(frameLines(narrowResized.text).length, 24, 'resized 70x24 frame height');
  assertExactWidths(narrowResized.text, 70, 24, 'PTY resized 70x24');
  wide.resize(120, 40);
  const wideAgain = await wide.waitForFrame({
    after: narrowResized.index + 1,
    predicate: text => text.includes('AGENT TASKS · @probe') && frameLines(text).every(line => textWidth(line) <= 120),
    timeoutMs: 5_000,
    label: 'PTY 70 -> 120 resize',
  });
  assertExactWidths(wideAgain.text, 120, 40, 'PTY resized back 120x40');

  const widePid = wide.pid;
  wide.child.kill('SIGTERM');
  const wideExit = await withTestTimeout(wide.exited(wide.child), 4_000, 'PTY SIGTERM exit');
  children.delete(wide.child);
  assert.equal(wideExit, 0, 'SIGTERM exits cleanly');
  assert.equal(processGone(widePid), true, 'SIGTERM child is gone');
  assert.ok(
    wide.raw().includes('\x1b[?1002l\x1b[?1006l\x1b[?25h\x1b[?1049l'),
    'SIGTERM restores terminal (mouse off, cursor, alternate screen)',
  );

  // 70x24: default Agent launch, clicks, task details, w narrow toggle, arrows, q.
  const narrow = ptyViewer({
    cols: 70, rows: 24, configDir,
    args: ['--state', statePath, '--no-color', '--no-motion', '--fps', '12'],
  });
  children.add(narrow.child);
  const narrowInitial = await narrow.waitForFrame({
    predicate: text => text.includes('AGENTS') && text.includes('AGENT TASKS · @forge') &&
      text.includes('build the HTTP API') && text.includes('62%'),
    label: 'PTY 70 initial',
  });
  assertExactWidths(narrowInitial.text, 70, 24, 'PTY 70 initial');
  await sleep(140);
  narrow.clickText('@probe');
  const narrowProbe = await narrow.waitForFrame({
    predicate: text => text.includes('AGENT TASKS · @probe') && text.includes('run the test suite'),
    label: 'PTY 70 probe click',
  });
  await sleep(150);
  narrow.clickText('run the test suite');
  const narrowTask = await narrow.waitForFrame({
    after: narrowProbe.index + 1,
    predicate: text => text.includes('TASK · st_tests') && text.includes('test-suite'),
    label: 'PTY 70 task details',
  });
  await sleep(140);
  narrow.send('w');
  const narrowDag = await narrow.waitForFrame({
    after: narrowTask.index + 1,
    predicate: text => text.includes('CELLS ·') && text.includes('CURRENT NODE') && !text.includes('AGENTS'),
    label: 'PTY 70 w -> DAG narrow',
  });
  assertExactWidths(narrowDag.text, 70, 24, 'PTY 70 DAG');
  await sleep(140);
  narrow.send('w');
  const narrowAgent = await narrow.waitForFrame({
    after: narrowDag.index + 1,
    predicate: text => text.includes('AGENTS') && text.includes('AGENT TASKS · @probe'),
    label: 'PTY 70 w -> Agent narrow',
  });
  await sleep(140);
  narrow.send('\x1b[C');
  await narrow.waitForFrame({
    after: narrowAgent.index + 1,
    predicate: text => text.includes('@zephyr') && text.includes('Orphan alpha'),
    label: 'PTY 70 virtual run',
  });
  await sleep(140);
  narrow.send('2');
  await sleep(120);
  narrow.send('n');
  const beforeNarrowN = narrow.frames.length;
  narrow.send('n');
  await narrow.waitForFrame({
    after: beforeNarrowN,
    predicate: text => text.includes('AGENTS'),
    label: 'PTY 70 roster step',
  });
  const narrowPid = narrow.pid;
  const narrowExit = await narrow.close();
  children.delete(narrow.child);
  assert.equal(narrowExit, 0, 'PTY 70 exits cleanly');
  assert.equal(processGone(narrowPid), true, 'PTY 70 child is gone');
  assert.equal(noViewerProcessFor(statePath), true, 'no lingering viewer process for small PTY states');
});

test('real PTY historical checkpoint run shows overview and task details in both layers and preserves them across w', { timeout: 90_000 }, async t => {
  const { dir, configDir } = makeTempRoot(t, 'dag-agent-ptyhist-');
  const snapshot = await checkpointHistoricalSnapshot(dir);
  const statePath = join(dir, 'snapshot.json');
  writeFileSync(statePath, JSON.stringify(snapshot));
  writeFileSync(join(configDir, 'config.json'), JSON.stringify({ version: 1, language: 'en' }));
  removeSidecar(statePath);
  const pty = ptyViewer({
    cols: 140, rows: 42, configDir,
    args: ['--state', statePath, '--no-color', '--no-motion', '--fps', '12'],
  });
  t.after(async () => {
    if (typeof pty.child.exitCode !== 'number' && typeof pty.child.signalCode !== 'number') {
      try { pty.child.kill('SIGKILL'); } catch { /* already gone */ }
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const initial = await pty.waitForFrame({
    predicate: text => text.includes('AGENTS') && text.includes('@forge') && text.includes('Live build task'),
    label: 'PTY historical initial live run',
  });
  await sleep(140);
  pty.send('\x1b[C');
  const histRun = await pty.waitForFrame({
    after: initial.index + 1,
    predicate: text => text.includes('Checkpoint historical run') && text.includes('@historian') &&
      text.includes('Checkpoint plan task'),
    label: 'PTY historical run arrow',
  });
  await sleep(160);
  pty.clickText('Checkpoint plan task', { minX: 80 });
  const histTask = await pty.waitForFrame({
    after: histRun.index + 1,
    predicate: text => text.includes('TASK · ot_plan') && text.includes('acme/archive-1'),
    label: 'PTY historical task details',
  });
  await sleep(140);
  pty.send('w');
  const histDag = await pty.waitForFrame({
    after: histTask.index + 1,
    predicate: text => text.includes('▸ GRAPH') && text.includes('Checkpoint historical run') &&
      text.includes('Checkpoint plan task') && text.includes('acme/archive-1') &&
      !text.includes('AGENTS'),
    label: 'PTY historical DAG task details',
  });
  assert.match(histDag.text, /NODE · hist-plan|CURRENT NODE · hist-plan|TASK · ot_plan/);
  await sleep(140);
  pty.send('w');
  const histAgent = await pty.waitForFrame({
    after: histDag.index + 1,
    predicate: text => text.includes('AGENTS') && text.includes('TASK · ot_plan') &&
      text.includes('@historian'),
    label: 'PTY historical Agent task details back',
  });
  await sleep(160);
  const histRow = pty.clickText('▸ ✓ Checkpoint');
  const histOverview = await pty.waitForFrame({
    after: histAgent.index + 1,
    predicate: text => (text.includes('RUN SUMMARY') || text.includes('RUN · Checkpoint historical run')) &&
      text.includes('Select an agent station to inspect'),
    label: 'PTY historical run overview',
  });
  assert.ok(histRow.y >= 3);
  assert.match(histOverview.text, /Select an agent station to inspect/);
  await sleep(140);
  pty.send('w');
  const overviewDag = await pty.waitForFrame({
    after: histOverview.index + 1,
    predicate: text => text.includes('NAVIGATION') && text.includes('GRAPH') &&
      text.includes('Checkpoint historical run') && !text.includes('AGENTS'),
    label: 'PTY historical overview DAG',
  });
  assert.match(overviewDag.text, /RUN SUMMARY|RUN · Checkpoint historical run/);
  await sleep(140);
  pty.send('w');
  const overviewAgent = await pty.waitForFrame({
    after: overviewDag.index + 1,
    predicate: text => text.includes('AGENTS') && text.includes('AGENT TASKS') &&
      text.includes('Select an agent station to inspect'),
    label: 'PTY historical overview Agent back',
  });
  assert.match(overviewAgent.text, /Checkpoint historical run/);
  await sleep(140);
  pty.send('\x1b[D');
  const overviewLive = await pty.waitForFrame({
    after: overviewAgent.index + 1,
    predicate: text => text.includes('Live multi-agent run') && text.includes('Select an agent station to inspect'),
    label: 'PTY historical left arrow live overview',
  });
  assert.ok(overviewLive.text.includes('AGENTS'));
  await sleep(140);
  pty.send('\x1b[C');
  await pty.waitForFrame({
    after: overviewLive.index + 1,
    predicate: text => text.includes('Checkpoint historical run') &&
      (text.includes('RUN SUMMARY') || text.includes('RUN · Checkpoint historical run')),
    label: 'PTY historical right arrow historical overview',
  });
  const pid = pty.pid;
  const exitCode = await pty.close();
  assert.equal(exitCode, 0, 'PTY historical child exits cleanly');
  assert.equal(processGone(pid), true, 'PTY historical child is gone');
  assert.equal(noViewerProcessFor(statePath), true, 'no lingering viewer process for PTY historical state');
  assert.ok(pty.frames.length >= 5, 'PTY historical produced transcript frames');
});
