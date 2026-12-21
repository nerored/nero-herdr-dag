# Herdr DAG Studio

**English** | [中文](README_ZH.md)

An animated, three-pane workflow dashboard for **OmO** workflows inside
**Herdr**. It uses the proven "extension writes a snapshot, viewer reads it"
architecture, then adds a much richer terminal UI:

![Herdr DAG Studio demo run](docs/assets/demo.PNG)

*Demo mode: a running integration review with the selected node's details.*

## Features

- **Layers** — the viewer opens on the **Agent** layer at every width, and `w`
  switches the whole frame between Agent and the **DAG** graph layer in one
  keypress. The chosen layer is remembered per session in `.view.json`; the
  legacy `graphPerspective` field is validated and preserved but ignored.
- **Agent cockpit (wide, ≥112 columns)** — a three-column layout: a left
  history `RUNS` rail, the center `AGENTS` workstation room, and a right
  inspector with `AGENT TASKS` above `DETAILS`. The room keeps the station
  grid, animated kaomoji, task monitors, and directed handoff wires. Selecting
  any station shows its complete task list — every member, including
  multi-task agents, the labeled Unassigned station, and full virtual orphan
  membership past the 4,096 display cap — with status, honest percent/progress,
  status-aware activity/result/error, recorded telemetry, dependencies, and
  subtask evidence.
- **Agent stack (narrow, <112 columns)** — a one-line `RUNS` strip, a compact
  `AGENTS` roster, rich two-line `AGENT TASKS` rows for the selected station,
  and a compact duty body. Below 16 body rows it falls back to the details-only
  compact body. Focus keys are `1 runs · 2 agents · 3 tasks · 4 details`.
- **DAG layer** — the existing dependency view as its own whole-frame layer:
  wide task-card graph (three-pane sidebar/graph/details) and narrow duty
  `RUNS`/`CELLS`/optional orphan `TASKS`/details with focus keys
  `1 runs · 2 cells · 3 details · 4 tasks`. It paints task cards only; the old
  graph-border view tabs and in-graph agent view are retired.
- **Navigation and history** — active, failed, checkpoint-restored, and
  completed runs with mini progress bars; run titles follow the OmO TODO item
  that was in progress when the run was created. Historical runs stay reachable
  through the RUNS rail/strip, `←/→`, the finder, and `x/X/u`; selecting a run
  opens its run overview and refreshes the Agent workspace, task list, and
  details in both layers.
- **Graph** — the DAG layer's topological graph has animated wire-glyph
  recoloring, running spinners, pulsing running borders, per-node progress,
  folded node mode, and scroll follow. Mission cards are 7 rows at 22 columns
  or more, 5 rows when the card box is narrower, and 3 rows when folded. Full
  7-row cards carry status glyph/border/text, percent and progress or `—`,
  status-aware activity/result, agent/model identity, recorded
  tokens/turns/tools/retries, a sparkline when recorded, and subtask evidence.
  5-row cards keep status, progress, and activity/result; folded 3-row cards
  keep only title/status and percent.
- **Details** — status, elapsed time, agent/model, tokens in/out, turns, tools,
  retries, live activity, token-rate sparkline, dependencies, subtasks, errors,
  bounded model reasoning and reply excerpts, and verbose recent logs. Selecting
  a run shows a run summary on wide layouts and taller narrow duty bodies
  (the ≤6-row compact duty body omits that section): tokens, cost, cache hit
  rate, wall/busy time, critical path, and parallelism, with an explicit
  `seen/total` coverage marker when node evidence is partial. Spawned and plan tasks add a task contract:
  host summary, owner, execution mode, model chain, run stats, and the
  extracted plan path/role.
- **Animation** — 60 fps while a run, task, or scroll is active in interactive
  terminals (`--fps N` sets 2 to 120). Wide investigation layouts (both layers,
  112 columns or more) use a 24 fps idle floor so ambient animation stays
  smooth; frame-cost caps (10/15/30 fps), a lower `--fps`, saved, disconnected,
  or stale snapshots, the pager, `--no-motion`, and narrow layouts use lower
  rates. Narrow duty/Agent layouts idle at 1 fps, the pager suspends frames,
  and input/state changes repaint immediately. `--no-motion` keeps the 1 fps
  clock tick. Spinner, breathing status colors, wire-glyph glow, progress
  shimmer, smooth Page Up/Down and mouse-wheel scrolling, and a LIVE pulse are
  included. State changes appear in the footer so they never cover graph or
  detail content.
- **Demo data** — a deterministic fake workflow that runs without OmO or Herdr,
  so the UI can be inspected in any terminal. It includes a 15-node Goldbach
  proof-attempt campaign with 21 Goldbach-themed tasks and 25 subtasks, plus
  ten standalone tasks (four general and six Goldbach).
- **Themes** — the five themes OmO lists: `system`, `dark`, `light`,
  `grok-day`, and `grok-night`, with OmO's colors. `system` follows the
  terminal's light/dark appearance and leaves page surfaces and body text at
  the terminal defaults, so the terminal's background (including transparency)
  shows through. Until you pick one in the studio, the viewer follows OmO's own
  `theme` setting; switch with `s` → Theme. The choice is saved to
  `~/.config/nero-herdr-dag/config.json`.
- **Language** — English and Simplified Chinese UI chrome, selected with `s`
  or the `⚙ SETTINGS` button at the far right of the footer. The choice is saved to
  `~/.config/nero-herdr-dag/config.json` and restored on the next launch.

## Quick start

Requires **Bun 1.4+**. The installed viewer prefers Bun and falls back to
Node.js 24+ when Bun is unavailable.

```bash
bun install
bun run demo
```

That launches the built-in demo in the current terminal. To render one plain
frame for inspection or CI:

```bash
bun run demo:once
# equivalently
bun src/viewer.mjs --demo --once --no-color --width 120 --height 40
```

Write the fake snapshot to disk without starting the TUI:

```bash
bun run make-demo
# demo/snapshot.json
```

## Demo scenario

The fake data is generated by `src/demo.mjs` on a repeating 160-second timeline:

| Node | Window | Depends on |
| --- | --- | --- |
| intake | 0–6s | — |
| scaffold | 6–18s | intake |
| build-api | 18–70s | scaffold |
| build-ui | 18–75s | scaffold |
| security-review | 18–40s | scaffold |
| test-coverage | 70–88s | build-api |
| write-docs | 75–98s | build-api, build-ui |
| verify-evidence | 98–118s | test-coverage, security-review, write-docs |
| release | 118–138s | verify-evidence |

The run is completed from 138–160s, then the cycle restarts. Three static runs
(`Goldbach proof attempt`, `docs polish`, `release audit`) add a failed proof
campaign plus completed and failed/error examples. There are ten standalone
tasks (four general and six Goldbach) showing running, completed, pending,
paused, and failed statuses. Subtasks are attached to API, test, docs, and
Goldbach tasks. The viewer groups those standalone tasks into an
`UNATTACHED TASKS` run; `demo/snapshot.json` itself still holds the four
producer runs.

### Goldbach proof attempt

The demo also includes a synthetic **Goldbach proof attempt** campaign. Its
15-node DAG covers statement formalization, a verified prime sieve, exhaustive
small-case checks, finite pair search through 4e18, Lean formalization and
kernel checking, counterexample hunting, an analytic exceptional-set bound,
an induction step, independent review, evidence packaging, and publication.
It carries 21 Goldbach-themed tasks (15 linked to the run plus 6 standalone)
and 25 subtasks.
The analytic and induction nodes fail with explicit gaps, downstream nodes are
blocked, and the publication claim is cancelled. This is an illustrative proof
campaign, **not** a real proof of Goldbach's conjecture, which remains open.

Use `←/→` or click the run in the sidebar to inspect it. Its linked tasks appear
in node details; the sidebar also has Goldbach-themed standalone tasks such as
`Audit prime sieve checksum`, `Benchmark pair-search shard`, and
`Review Lean induction lemma`.

Start the demo 32 seconds into the cycle for a screen full of parallel work:

```bash
bun src/viewer.mjs --demo             # default start: 32s into the cycle
bun src/viewer.mjs --demo --scenario early
bun src/viewer.mjs --demo --scenario late
```

## Controls

| Key | Action |
| --- | --- |
| `↑/↓`, `j/k` | Scroll the focused region one line |
| `PageUp` / `PageDown` (`PgUp` / `PgDn`) | Scroll the focused region one page: the graph and AGENTS workspace move by their viewport height minus 4 rows, other regions by half a viewport. In Help, one page |
| `g` / `G`, `Home` / `End` | Jump the focused region to top/bottom |
| `Tab` / `Shift-Tab` | Select the next/previous station or agent task row (depending on focus) in the Agent layer, or graph node or task in the DAG layer |
| Click | Select a run (opens the run overview), an agent station (its displayed/primary member), an agent task row, a DAG node, or a task |
| `m` | Toggle mouse capture. Released, Herdr handles drag-select and copy; press again to restore viewer mouse controls |
| Mouse wheel | Scroll the region under the pointer (graph and AGENTS workspace: viewport height minus 4 rows; other regions: half a viewport). While the finder is open it moves the selection, and while Help is open it pages Help |
| `←` / `→` | Switch run |
| `Space` / `Enter` | Fold or unfold the selected DAG graph node (persisted per run) or the selected Agent station in the wide AGENTS workspace (session-only and never written to `.view.json`; the narrow roster keeps showing every station and does not paint fold state). While details are focused, `Enter` collapses or expands the current section; in the tour, Space or Enter advances the step |
| `d` | Toggle verbose details on wide or expanded layouts; duty layouts show a toast instead |
| `e` / `Esc` | `e` expands details. `Esc` clears a graph filter/focus, or collapses the expanded details when neither is active |
| `v` or `/` | Open the finder for runs, nodes, and tasks. Type to filter, `↑/↓` or `j/k` to move, `PageUp/PageDown` and `Home/End` to jump, `Backspace` to delete, `Ctrl-U` to clear, Enter to select, and `Esc` or `v` to close |
| `:` | Open the command palette. Type to filter, Enter runs the command, `Esc` or `:` closes it. The 18 entries include Start tour, Open run summary, and `view-task` / `view-agent` (`Switch to DAG graph layer` / `Switch to Agent view`; Chinese `切换到 DAG 图谱层` / `切换到代理视图`) |
| `w` | Switch the whole frame between the Agent and DAG graph layers at every width. The palette's `view-task` / `view-agent` commands do the same. Switching preserves the selected run, canonical node/task identity, filter, follow, details subject, and per-layer focus/scroll (`details` stays focused when it owned focus); the layer persists per session in `.view.json` for interactive state-path sessions (demo, `--once`, no-statePath, and pending hydration never write) |
| `f` | Toggle auto-follow |
| `s` | Open settings (theme, animation, language). `↑/↓` or Tab moves, Enter changes, `Esc` closes |
| `S` | Toggle the left RUNS rail (Agent layer) or the navigation sidebar (DAG layer) at 112 columns or more; narrower terminals show a toast |
| `t` | On the wide investigation layout with the sidebar visible, toggle the sidebar task scope between run and all. In the DAG layer this changes the visible sidebar task list; in the wide Agent layer it toggles the same shared scope value (used when switching to DAG) with no visible Agent change and never opens the finder. The virtual orphan group keeps its derived scope in either layer. When the layout is narrow or expanded, or the sidebar is hidden, it opens the finder instead. It never drops rows from the Agent task list |
| `T` | Collapse or expand completed tasks in the sidebar task list; the Agent task list always keeps all station members |
| `1-5` | With a run summary open, filter the graph to all, failed, blocked, running, or critical path (task-level filtering applies in both layers, highlighting matching stations and marking non-matching task rows `~`) |
| `1` / `2` / `3` / `4` | Focus a region: Agent layer `1 runs · 2 agents · 3 tasks · 4 details`; DAG layer `1 runs · 2 cells · 3 details · 4 tasks` (narrow duty names; on wide DAG they resolve to the painted sidebar tasks, graph, details, and tasks regions) |
| `z` | Focus the selected node and its direct neighbors; press again to clear the focus (task-level subgraph applies in both layers) |
| `n` / `N` | Select the next/previous node in graph order (DAG graph/cells), or the next/previous station (AGENTS focus) or row of the selected station's task list (AGENT TASKS focus) in the Agent layer |
| `[` / `]` | Previous/next details section while details are focused. `Enter` collapses or expands the current section |
| `x` / `X` / `u` | `x` hides finished runs and root tasks outside the five-minute recent window from this view; `X` restores every hidden item; `u` undoes the last hide |
| `c` / `p` / `o` | Copy the diagnosis bundle, copy artifact paths, or open the record in the pager. The current selection needs a diagnosis or record |
| `Backspace` | Return from details to the run summary; in the finder or palette it deletes one character |
| `r` | Restart the demo cycle (demo mode only) |
| `?` / `Esc` | Open or close Help. Help takes the keyboard, has 33 grouped rows including `w` (`switch UI layer (Agent / DAG graph)` / `切换界面层（代理 / DAG 图谱）`) and the active layer's `1 / 2 / 3 / 4` focus row, and scrolls with `↑/↓`, `PageUp/PageDown`, `g/G`, and `Home/End` |
| `q`, `Ctrl+C`, `Ctrl+D` | Quit. Close Help first |

The footer keeps the legend (`●run ✓done ×fail ◌wait`), followed by the
clickable `? Help`, `m select`, and `x clear` hints, with `⚙ Settings` at the far
right. Layer/focus hints end with `w layer` (`w 界面` in Chinese): overview
`1–5 filter · z focus · : commands · w layer`, graph
`z focus · n/N nodes · 1–5 filter · / find · w layer`, agents
`n/N agents · Tab next · Space fold · w layer`, agent tasks
`Enter open · Tab next · t scope · / find · w layer`, runs
`↑↓ runs · Enter open · 1–5 filter · w layer`, tasks
`Enter open · t scope · x clear · / find · w layer`, and details
`j/k scroll · [ ] sections · c copy · : commands · w layer` (localized in
Chinese). The legend uses words from 70 columns and collapses to `● ✓ × ◌`
below 70. `m select` and `x clear` keep their action names from 54 columns
and show only their keys below 54; the `? Help` and `⚙ Settings` words stay
from 40 columns and collapse to `?` / `⚙` below 40. The focus hint is still
drawn and clipped to the remaining width. There are no graph-border view
tabs: the palette offers `view-task` / `view-agent` and `w` switches the whole
frame. While Help
is open it owns the keyboard: background actions are
blocked and `?`, `Esc`, or a left click closes it. Settings are grouped in one
popup: Theme, Animation, and Language. Theme and Language persist in
`config.json`; Animation is session-only and the popup labels it `this session`.
Hiding finished items is view-only; `X` restores every hidden item, `u` undoes
the last hide, and no snapshot or record file is deleted. In Herdr, `m` is the path to native text
selection; with the default `copy_on_select = true`, releasing the drag copies
the selection.

## Layers

The viewer has two whole-frame layers that share one canonical run, node/task
identity, selection, details, filtering, focus, follow, folding, scrolling, and
hitbox resolution. The default layer is **Agent** at every width; `w` (or the
palette's `view-task` / `view-agent`) switches the entire frame to the **DAG**
graph layer and back. Switching preserves the selected run, canonical
node/task identity, filter, follow, details subject, and per-layer focus/scroll;
focus stays on `details` when details owned focus. The legacy `.view.json`
`graphPerspective` field is validated and preserved untouched but never changes
rendering; only `viewLayer` selects a layer.

### Agent layer

- **Wide cockpit (112 columns or more)** — three columns: a left `RUNS` history
  rail with two-line rows (status icon, run name, mini progress bar, percent,
  done/total), the center `AGENTS` workstation workspace, and a right inspector
  split into `AGENT TASKS` above `DETAILS`. The workspace keeps the station
  grid, deterministic nameplates, fixed-display-width animated Chinese/Tieba-QQ
  kaomoji (compact 9-column and full 14-column tiers; each state cycles four
  frames with a different face inside the parentheses), concrete task monitors
  (`now`/`last`/`wait`/`seen`, status glyph, label, percent, progress,
  activity/error), task count, secondary-task strip, and directed handoff wires
  (ordered-pair dedupe, opposite directions preserved, internal-edge counts,
  fallback/unrouted accounting, hidden-station counts). Missing or blank agent
  data goes into one collision-free Unassigned station; only recorded
  agent/model/category-or-plan-role evidence is shown, and nothing is
  fabricated. Station placement is cycle-safe and never calls the task
  topological layering, so cyclic handoffs render safely. `S` hides or restores
  the left rail. Handoff wire status aggregates the underlying node-edge
  statuses (uniform or `mixed`), and any failed endpoint station forces every
  incident handoff to `failed`; status markers (`✓`/`×`/`◌`/`▽`/`▼`/`◆`) sit on the
  wire body while the target end paints only a direction arrow
  (`↑`/`↓`/`←`/`→`), so they cannot be read as station badges. A failed
  station's first row shows failed/total and the failed member (for example
  `× Failed 1/6 · herdr`), its bottom row shows internal-edge failures
  (`+5 · ↔5(×1)`), and the failed member is preferred as the station's primary
  display.
- **Narrow stack (<112 columns)** — a one-line `RUNS` strip, an `AGENTS` roster
  with one-line station rows (kaomoji, `@agent`, aggregate status, task count,
  primary task label, status icon and percent; the roster uses the 14-column
  full kaomoji tier at 72 columns or more and the 9-column compact tier below),
  `AGENT TASKS` with two-line rich rows, and `DETAILS` with the compact duty
  body. The selected roster row paints a flowing 7-color rainbow background
  only for working and waiting stations: running stations flow fastest and
  waiting/pending/blocked stations slower at the full animation frame rate so
  the slow gradient stays smooth; stopped stations keep the flat `selection`
  background without flow. The shared motion gate freezes active flow on
  no-motion, saved, disconnected, or stale snapshots. When the body has fewer than 16 rows (for example 20x12 or 54x20), the
  Agent layer falls back to a details-only compact body. Focus keys are
  `1 runs · 2 agents · 3 tasks · 4 details`.
- **Selected-agent task list** — selecting a station (click, keyboard/cycle,
  Tab, `n`/`N`, or switcher) shows the complete task list for that station in
  the selected run. Membership is the full station roster: multi-task agents,
  Unassigned, every virtual orphan member even past the 4,096 display-node cap,
  nodes without a `taskId`, and duplicate `taskId`s kept node-scoped. Rows sort
  running first, then by label/key. Every row carries a selected marker (`▸`),
  a `~` marker when it does not match the active graph filter, status
  glyph/label, label, percent or an honest `—`, a progress track, and
  status-aware activity/result/error text (live activity only for running rows
  of a connected, fresh snapshot; terminal rows never claim live activity).
  Wide rows show three lines at content widths below 28 columns, four lines
  from 28 columns (adding model, recorded tokens in/out, turns, tools, retries
  when non-zero, and a sparkline when recorded), and five lines from 40 columns
  (adding dependency in/out counts and subtask done/total evidence). Narrow
  rows use two lines with the same label/percent plus compact telemetry
  (recorded tokens, turns, tools, non-zero retries, subtask count, dependency
  counts). Selecting a row (click, Tab, `n`/`N`) updates the canonical
  node/task identity, details subject, and scroll reveal; duplicate task ids
  stay on the exact clicked node, node-only rows select the node and clear the
  task subject, virtual post-cap rows select an unlinked task, and a run
  overview shows the empty prompt. Filter and station fold never remove rows
  from the station list, and `taskScope`/`completedCollapsed` never drop them
  either; non-matches stay visible with `~`. Pointer hits resolve against the
  currently painted frame, so a stale station or task row hit is rejected
  instead of selecting a different subject.
- **Historical runs** — every producer run in the snapshot (live,
  checkpoint-restored, and the view-only orphan group last) is reachable via the
  RUNS rail/strip, `←/→`, the finder, and `x/X/u`. Clicking a RUNS row opens the
  run overview — the details panel title is `RUN · name` in both layers, with
  a `RUN SUMMARY` section in the body on wide layouts and taller narrow duty
  bodies (the ≤6-row compact duty body omits it) — and clears the station/task
  subject so the Agent task list shows the empty prompt; `Backspace` returns from a
  node/task subject to the run overview. Selecting a historical run via `←/→`
  refreshes stations, roster, task list, and details in the current
  layer/layout; `w` round-trips preserve that historical run, overview/selection,
  and filter. Pin, follow, and hide/restore rules stay intact in both layers.
  There is no cross-snapshot archive: only runs present in the
  current snapshot plus the view-only orphan projection are selectable.

### DAG graph layer

- **Wide (112 columns or more)** — the existing three-pane layout: sidebar
  `NAVIGATION` (RUNS and TASKS, with `t` task scope, `T` completed collapse,
  and `S` sidebar toggle), the task-only `GRAPH` with mission cards (7 rows at
  22 columns or more, 5 rows when the card box is narrower, 3 rows when
  folded), filters, `z` focus, follow, folding, and scroll, and `DETAILS`.
  Full 7-row cards carry redundant status (glyph, border, label),
  percent/progress or `—`, status-aware activity/result, agent/model identity,
  recorded telemetry, a sparkline when recorded, and subtask evidence. 5-row
  cards keep status, progress, and activity/result; folded 3-row cards keep
  title/status and percent only.
- **Narrow (<112 columns)** — the duty surface: `RUNS`, `CELLS`, an optional
  orphan `TASKS` list (painted when the snapshot has tasks no run links to, or
  when there are no runs), and the subject details panel (`TASK · id`,
  `CURRENT NODE · label`, or `RUN · name`) with the compact duty body that
  falls back to four lines at six or fewer viewport rows. Focus keys are
  `1 runs · 2 cells · 3 details · 4 tasks`; on wide DAG the same keys resolve
  to the painted sidebar tasks, graph, details, and tasks regions.
- Selection, filters, focus, follow, folds, and details remain canonical with
  the Agent layer. Clicking a station selects its displayed/primary member,
  selecting a task highlights its owning station, `Space` folds the selected
  Agent station for the current run session only, `n`/`N` walk stations or task
  rows in reading order depending on focus, and sidebar/finder task selection
  highlights the owning station. DAG node folds persist per run in `.view.json`;
  virtual orphan nodes are never foldable and stale virtual fold keys are
  pruned. The graph animation and kaomoji share one motion gate
  (`ui.motion !== false`, active snapshot, not stale): live/fresh views
  animate, while `--no-motion`, saved, disconnected, or stale snapshots freeze
  to the first frame.

### Persistence and compatibility

The optional `<state>.view.json` sidecar is version 1:

```json
{
  "version": 1,
  "sessionId": "0123456789abcdef01234567",
  "expanded": { "[\"run\",\"node\"]": false },
  "viewLayer": "agent"
}
```

`expanded` maps a JSON `[runId,nodeId]` key to a boolean for DAG node folds.
`viewLayer` is optional and accepts `"agent"` or `"dag"`; a missing field opens
the Agent layer. Invalid `viewLayer` values or malformed sidecar JSON/schema throw
`Invalid DAG view preferences.`; the viewer keeps running on the Agent default
and shows a `view preferences:` toast. A legacy `graphPerspective` field is
optional, validated as `"task"` or `"agent"`, preserved untouched when the
sidecar is rewritten, and ignored by the viewer. A sidecar from another
session id loads as the empty state. Interactive viewers with a real state path
write `viewLayer` through the tracked atomic sidecar write (including a
pre-hydration toggle, saved once the matching session state loads); write
failures show a toast. Demo mode, sessions without `--state`, pending hydration,
and `--once` never write the sidecar, and `--once` does not create it when
absent. Station folds stay session-only; DAG node folds and `viewLayer` are the
only persisted view preferences. No CLI flag, config flag, new dependency, or
producer/snapshot format change is added.

## Inspecting your own snapshot

The viewer accepts the current v3 snapshot plus the v2 and original v1 snapshots
from `omo-herdr-dag`:

```bash
bun src/viewer.mjs --state /path/to/snapshot.json
# High-refresh terminal: opt in to 120 fps (default 60)
bun src/viewer.mjs --state /path/to/snapshot.json --fps 120
```

The file is watched and the dashboard refreshes when the producer replaces it.
The viewer opens on the Agent layer at every width; press `w` for the DAG graph
layer. Use `--once` for a single frame (it never writes `.view.json` or creates
it when absent). `--fps` accepts 2 to 120. `--no-color` and `--no-motion` are
available for accessibility and deterministic output.

## Install from npm

The published package ships the built extension, the viewer, and the
`dag-studio` CLI. Install the OmO extension with one command:

```bash
bunx herdr-dag-studio install
```

Or install the CLI globally and run its installer:

```bash
bun add -g herdr-dag-studio
dag-studio install
dag-studio --version
```

Both steps can also be one shell line:

```bash
bun add -g herdr-dag-studio && dag-studio install
```

`dag-studio install` defaults to `~/.omo/agent` and accepts `--agent-dir PATH`
when OmO uses another directory. `bun add` alone only installs the CLI; it does
not register the OmO extension, and Bun does not run dependency install hooks
by default, so `dag-studio install` stays explicit.

To inspect the viewer or keep the dependency inside one project:

```bash
bunx herdr-dag-studio --help
bun add herdr-dag-studio
bunx dag-studio --help
```

Maintainers publish with `bunx npm login` once, then `bun publish`. The
`prepublishOnly` script runs the test suite, and `prepare` rebuilds `dist/`
before Bun packs the tarball.

## Install as an OmO extension

Install directly from the source checkout with the Makefile:

```bash
make install
make update
make uninstall
```

`make install` runs `bun install`, builds `dist/`, and installs a new extension
generation. `make update` reinstalls the current checkout; it does not pull from
Git. `make uninstall` removes the managed wrapper and integration directory but
preserves user config and state.

The equivalent explicit commands are:

```bash
bun install
bun run build
bun scripts/install.mjs --dry-run
bun scripts/install.mjs
```

Or use the CLI:

```bash
bun bin/dag-studio.mjs install --agent-dir /path/to/agent
bun bin/dag-studio.mjs uninstall --agent-dir /path/to/agent
```

The install lifecycle targets (`make install`, `make update`, `make uninstall`)
accept `AGENT_DIR=/path/to/agent` for a non-default agent directory. `make test`,
`make build`, and `make check` run the Bun test/build workflow.

The installer selects the agent directory in this order:

1. `--agent-dir PATH`
2. `OMO_CODING_AGENT_DIR`
3. `SENPI_CODING_AGENT_DIR`
4. `~/.omo/agent`

It creates a new generation under `<agent-dir>/herdr-dag-studio/integration/`
and a stable wrapper at `<agent-dir>/extensions/omo-herdr-dag-studio.js`.
Each install gets a fresh module URL, so `/reload` loads the changed extension
modules. The installer keeps the newest two generations by default and prunes
older ones; `--keep-generations N` changes the window, and the generation
pointed to by `current.json` is always kept. `uninstall` rejects
`--keep-generations`.

`/reload` does not restart the viewer. The graph pane is a separate Node
subprocess that keeps the generation it was launched with, and `/dag-studio`
reuses a live pane instead of replacing it. After installing, start a new OmO
session (or close the DAG pane and run `/dag-studio` again) to run the new
viewer. If `/dag-studio` reopens a pane whose recorded generation is older than
`current.json`, it warns once and reuses that pane; it never closes the pane for
you. Then use:

```text
/dag-studio
```

The extension only activates when all of these are true:

- `HERDR_ENV=1`
- `HERDR_PANE_ID` and `HERDR_SOCKET_PATH` are set
- the socket path exists
- a real `herdr` binary is found via `HERDR_BIN_PATH` or `PATH`

The controller splits the pane through its Herdr wrapper with
`herdr split --pane <parentPane> --direction right --ratio 0.6666666666666666 --cwd <cwd> --no-focus`
(the wrapper runs `herdr pane split ...`, with `ratio = 2 / 3` serialized by
`String(ratio)`). Herdr's ratio is the source pane's share, so the source keeps
two-thirds and the embedded viewer takes one-third of the width. It opens on
the Agent layer: while narrow it stacks a RUNS strip, the AGENTS roster, AGENT
TASKS, and the compact details panel, with a focus glyph on the active pane;
press `w` for the DAG layer's narrow duty surface (RUNS, CELLS, optional orphan
TASKS, and subject details). Widening or zooming the pane to full screen uses
the wide layout for the active layer (the three-column Agent cockpit or the DAG
sidebar/graph/details). A live viewer is reused; a manually closed
viewer stays closed until `/dag-studio` is run. The controller watches the task
store and every `dag/runs` checkpoint directory, so a new run reaches a live
pane without rerunning `/dag-studio`.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `OMO_HERDR_DAG_STUDIO_STATE_DIR` | `<agent-dir>/herdr-dag-studio` (`~/.omo/agent/herdr-dag-studio` by default) | Snapshot, pane-record, and view-preference directory. An empty value is kept as written |
| `OMO_HERDR_DAG_STUDIO_TASK_STATE_DIRS` | unset | Task store roots separated by the platform path delimiter (`:` on POSIX, `;` on Windows). When set, it overrides `..._TASK_STATE_DIR` and automatic discovery. Each item is trimmed, `~` is expanded, and a trailing separator is removed |
| `OMO_HERDR_DAG_STUDIO_TASK_STATE_DIR` | unset | One explicit task store root, used only when `..._TASK_STATE_DIRS` is empty. With neither set, the controller discovers the current project's marked `.omo/senpi-task` (`.in-project` marker plus a matching session record), the session store, and the host project store `~/.omo/agent/projects/<project-key>/senpi-task`. It also adds legacy `<agent-dir>/senpi-task` only when that store contains a record whose `parent_session_id` matches the current session |
| `OMO_HERDR_DAG_STUDIO_RUNTIME` | probed Bun 1.4+ or Node 24+ | Explicit viewer runtime. `OMO_HERDR_DAG_STUDIO_NODE` is a compatibility alias; `RUNTIME` wins |
| `OMO_HERDR_DAG_STUDIO_NODE` | unset | Compatibility alias for `..._RUNTIME` |
| `OMO_HERDR_DAG_STUDIO_OMO_SETTINGS` | `<agent-dir>/settings.json` | OmO settings file read for the initial theme; its directory also anchors the appearance cache at `<settings-dir>/cache/terminal-theme.json`. It wins over the `NERO_` alias |
| `NERO_HERDR_DAG_OMO_SETTINGS` | unset | Compatibility alias for `..._OMO_SETTINGS` |
| `NERO_HERDR_DAG_CONFIG_DIR` | `~/.config/nero-herdr-dag` | UI config directory. `config.json` stores language and theme |
| `OMO_HERDR_DAG_STUDIO_STALE_MS` | `60000` | Capture age in ms before a connected snapshot is marked `▲ STALE`. Empty, non-numeric, or non-positive values use the default |
| `OMO_HERDR_DAG_STUDIO_RETENTION_DAYS` | `14` | Retention in days for owned snapshot, pane-record, and view-sidecar files. Unset uses 14; empty, non-numeric, zero, or negative values disable pruning. The current session's files are always kept |
| `OMO_CODING_AGENT_DIR` | `~/.omo/agent` | OmO agent directory. It wins over the `SENPI_` alias and anchors the default state and task store paths |
| `SENPI_CODING_AGENT_DIR` | `~/.omo/agent` | Compatibility alias for `OMO_CODING_AGENT_DIR` |
| `HERDR_ENV` | unset | Must be exactly `1` for the extension to activate |
| `HERDR_PANE_ID` | unset | Source Herdr pane id. Required for activation and the pane key |
| `HERDR_SOCKET_PATH` | unset | Herdr socket path. It must exist for activation |
| `HERDR_BIN_PATH` | unset | Explicit `herdr` executable. When unset or not executable, the viewer searches `PATH` |
| `PATH` | process `PATH` | Searched for `herdr` and for the pager executable |
| `PAGER` | `less -R`, then `more` | Pager used by `o` to open a record. Only one executable plus flags from a read-only allowlist (less, more, most, pg, lv, bat, batcat, cat) is accepted |

A connected capture older than `OMO_HERDR_DAG_STUDIO_STALE_MS` renders
`▲ STALE` in the header and the source section, and its elapsed clock stops at
the capture time instead of growing. Below 48 columns the header keeps the age
as a compact unit (`8h`). While the controller is running it heartbeats a live
snapshot's capture time at half the stale threshold (at least 250 ms), so a
quiet but live session stays fresh; a stopped or stalled controller still ages
into `▲ STALE`. An unreadable source store stays visible under
`SOURCE` with its counts, root, scan age, and error; retry counts name
their provenance (`derived from turns`, `recorded from failed turns`, or
`not recorded`); token rates distinguish `(instant)`, `(average (lifetime))`,
`(constant)`, `(tick-sampled)`, and `(history)`.

`src/env.mjs` (`readEnv`) is the single parser for the studio's own settings and
paths, `PAGER`, the agent directory, and `PATH` lookup. `PAGER` is validated in
`src/clipboard.mjs` (one read-only executable plus safe flags), and that module
builds the OSC 52 payloads used by `c` and `p`. The pager only opens records via
`o`, with no pager copy fallback. Terminal variables stay with their readers:
`NO_COLOR` in the viewer, `COLORFGBG`, `COLORTERM`, `TERM`, and `WT_SESSION` in
the theme layer, and display-home shortening (`HOME`) in text formatting.

The viewer respects `NO_COLOR`, and `--no-color` forces plain output.
`COLORFGBG` selects the terminal's light/dark appearance, while truecolor
detection uses `TERM`, `COLORTERM`, and `WT_SESSION`. Until a theme is chosen in
the studio, `src/omo.mjs` reads the OmO theme from the settings file and the
cached appearance from `<settings-dir>/cache/terminal-theme.json` (the directory
of `OMO_HERDR_DAG_STUDIO_OMO_SETTINGS` when set, otherwise `<agent-dir>`),
falling back to `COLORFGBG` when that cache is missing.

The language can also be changed with `s`, or from the `⚙ SETTINGS` button at the
far right of the footer.
Workflow-provided labels, task descriptions, and logs are displayed as-is;
only the interface chrome is translated.

## Architecture

```text
OmO process                                  Herdr viewer process
┌──────────────────────────────┐             ┌───────────────────────────────┐
│ extension.mjs                │  snapshot   │ viewer.mjs                    │
│  ├─ omo.dag.updated          │ ──────────> │  ├─ fs.watch + 60 fps loop    │
│  ├─ omo.task.updated         │   JSON      │  ├─ model / graph layout      │
│  ├─ task store watcher       │             │  ├─ canvas + theme + panels   │
│  ├─ DAG checkpoint restore   │             │  ├─ keys, follow, folds       │
│  └─ stream tap (child agents)│             │  └─ .view.json sidecar        │
│            │                 │             └───────────────────────────────┘
│            └─ herdr pane split/rename/run/close
└──────────────────────────────┘
```

Modules are grouped by role. Every module in `src/` is listed once below.

**Data and normalization**

- `src/model.mjs` normalizes v1, v2, and v3 snapshots, derives mode and field
  provenance, sanitizes text, and computes topological layers, run statistics,
  and selection lookups.
- `src/orphan-run.mjs` projects visible root orphan tasks into one view-only
  run appended after real runs, keeping full membership for stats while the
  display nodes stay capped and flat, and exposes its pure virtual-node
  projection.
- `src/graph-scene.mjs` projects a run into a cycle-safe, memoized agent
  workstation scene and full station roster, memoizes complete per-station
  task rows in a WeakMap, and builds uncached selection/filter overlays.
- `src/normalize.mjs` is the one implementation of each host-value primitive:
  text, number, integer, ISO timestamp, byte length, and defined fields.
- `src/evidence.mjs` normalizes host evidence once, covering reasoning and
  reply excerpts, rate history, retries, and turns, for both snapshot and
  task-store readers.
- `src/task-data.mjs` reads and merges task stores and parent/child records.
- `src/dir-watch.mjs` watches a store directory that may not exist yet: it
  follows ancestor creation, re-arms the watch, and retries a dead handle with
  bounded backoff.
- `src/run-summary.mjs` aggregates node windows, durations, and totals for the
  run overview without I/O or a hidden clock.
- `src/demo.mjs` produces the deterministic fake world.
- `src/limits.mjs` owns the shared numeric ceilings: the 4 MiB record read
  cap, the 64 MiB state read cap, the 8-file scan batch, and snapshot
  cardinality limits.
- `src/records.mjs` resolves raw task and checkpoint records through bounded,
  root-checked reads.
- `src/viewer-snapshot.mjs` reads state files under a hard byte ceiling, checks
  snapshot limits before mapping, and builds the placeholder and evidence for a
  failed read, plus session identity and change detection.

**Presentation primitives**

- `src/text.mjs` measures grapheme-aware width and fits, pads, and wraps text.
- `src/theme.mjs` maps OmO palettes onto the dashboard, resolves light/dark
  appearance from `COLORFGBG` and truecolor from `TERM`/`COLORTERM`/`WT_SESSION`,
  and emits truecolor or 256-color output with color interpolation.
- `src/graph-cells.mjs` paints width-safe task/workstation cells, card field
  rows, and state-driven kaomoji; it depends only on neutral data, theme, text,
  and i18n leaves, never on graph or viewer layers.
- `src/canvas.mjs` paints a cell canvas with borders, clipping, and ANSI output.
- `src/frame-primitives.mjs` owns reusable cell grids for one frame, plus
  panels, pills, scrollbars, detail rows, and metric formatting.
- `src/graph.mjs` lays out task mission cards and cycle-safe agent station grids,
  routes directed handoff wires, and draws animated edges.
- `src/i18n.mjs` contains the English/Chinese message tables (including layer,
  Agent cockpit, task-list, help, and footer copy) and interpolation.

**Frame composition**

- `src/render.mjs` composes the active layer's frame (Agent cockpit or DAG
  sidebar/graph/details), paints shared chrome and details, and exports
  `renderApp`.
- `src/render-agent.mjs` paints the wide RUNS rail, AGENTS workstation canvas,
  and rich AGENT TASKS inspector plus the narrow RUNS/AGENTS/task-list stack.
- `src/render-view.mjs` owns the pure view helpers: layer and responsive layout
  geometry (including Agent cockpit, roster, history, and task-row geometry),
  shared graph-viewport orchestration, list and pointer lookups, freshness and
  age labels, selection and record resolution, and the navigation re-exports.
  It holds no state, input, or terminal; subject-resolution memoization and its
  counters live in the derived cache.
- `src/render-panels.mjs` paints the shared progress block and the empty,
  source-health, and source panels used by the shell, duty, and subject
  painters.
- `src/render-chrome.mjs` paints the header brand, breadcrumb and status, plus
  the layer/focus-aware footer legend, hints, and settings entry.
- `src/render-duty.mjs` paints the narrow DAG RUNS/CELLS/DUTY surface (with
  orphan TASKS when present) and the compact duty subject body used by narrow
  Agent, tiny Agent, and DAG narrow-duty details (expanded layouts use the
  shared details painter instead), reusing subject labels, failure-state
  helpers, summary metrics, and diagnosis cards.
- `src/render-subject.mjs` builds node and task subjects and paints the wide
  details-pane subject body.
- `src/render-summary.mjs` paints metric cards, the run summary, and warnings.
- `src/render-diagnosis.mjs` paints diagnosis cards, the error source, and the
  full reason.
- `src/render-overlays.mjs` paints the command palette, switcher, tour,
  layer-aware help, and settings overlays, and invalidates their hitboxes.

**Interaction**

- `src/view-model.mjs` is the seam between orchestration and the frame
  renderer. It holds the snapshot, UI state, and last frame, and reconciles
  selection, layer-aware focus, folds, scrolling, Agent station/task
  transitions, and pointer targets.
- `src/viewer-session.mjs` owns the snapshot lifecycle, state transitions,
  selection and navigation commands, layer switching/hydration, tracked
  `.view.json` writes, and the viewer's per-layer UI fields and scroll state.
- `src/viewer-input.mjs` dispatches keys, mouse reports, and modal actions, and
  turns pointer hits into run, station, agent-task, node, or task selection
  requests.
- `src/viewer-selection.mjs` holds the selection reducers shared by clicks,
  keys, switcher rows, and follow updates, including layer-aware run focus and
  Agent station/task row selection.
- `src/viewer-keymap.mjs` normalizes key spellings and movement, defines the
  ordered modal and global key tables, maps layer-aware `1`–`4` focus keys, and
  models the 33-row Help viewport.
- `src/scroll.mjs` maps keys to scroll intents, sizes scrollbars, and applies
  exponential easing.
- `src/mouse.mjs` parses SGR and X10 mouse reports.
- `src/view-state.mjs` loads and saves the `.view.json` sidecar (folded nodes,
  optional `viewLayer`, validated legacy `graphPerspective`), owns the
  112-column breakpoint, and models run, task, and switcher selection.
- `src/commands.mjs` lists the 18 localized command palette entries, including
  the `view-task` / `view-agent` layer switches.
- `src/cockpit.mjs` holds the pure failure, blocked, and critical triage rules,
  graph filters, focused subgraphs, and node stepping shared by the renderer
  and viewer.

**Performance and memory**

- `src/bounded-cache.mjs` provides the bounded LRU cache and dedupe set for
  session-lifetime state, with exact caps and eviction counters.
- `src/derived-cache.mjs` memoizes per-frame pure derivations by snapshot, run,
  or task identity (navigation tasks, linked ids, run stats, progress counts,
  run summary, and subject-resolution cache/counters), so a replaced snapshot
  is collected with its entries.

**Host and runtime**

- `src/viewer.mjs` wires options and dependencies, draws frames with layer-aware
  focus and scroll, and exposes the viewer API and CLI.
- `src/viewer-source.mjs` loads the state file under bounds, installs the
  watch, and retries a dead watch with backoff.
- `src/viewer-runtime.mjs` owns terminal setup and restore, frame pacing and
  timers, the pager, and close ordering.
- `src/controller.mjs` serializes events into snapshots, heartbeats live
  snapshots, and manages the Herdr pane.
- `src/omo.mjs` resolves the OmO agent directory and project key, reads the OmO
  theme, and loads the `<settings-dir>/cache/terminal-theme.json` light/dark
  appearance cache, falling back to `COLORFGBG`.
- `src/config.mjs` loads and atomically saves the language and theme, and
  resolves the stale threshold.
- `src/env.mjs` centralizes parsing for the studio's own settings and paths,
  PAGER, agent-dir, and PATH lookup. Terminal variables (`NO_COLOR`,
  `COLORFGBG`, `COLORTERM`, `TERM`, `WT_SESSION`) and display-home shortening
  stay with the modules that read them.
- `src/herdr.mjs` resolves the herdr binary and wraps its pane commands.
- `src/layout.mjs` owns the installed generation tree paths, generation naming
  and parsing, and the `current.json` pointer the installer writes and the
  extension reads.
- `src/session-path.mjs` parses the `/senpi-task/` boundary for child-session
  detection, child task ids, and session store roots.
- `src/runtime.mjs` probes for Bun 1.4+ or Node 24+.
- `src/storage.mjs` reads and atomically writes JSON.
- `src/retention.mjs` prunes only owned snapshot, pane-record, and view-sidecar
  files past the retention window, always keeping the current session's files.
- `src/stream-tap.mjs` captures live activity from child agents.
- `src/todo-title.mjs` matches run titles to OmO TODO events.
- `src/diagnosis.mjs` owns the diagnosis model, text, and copyable evidence
  bundle.
- `src/clipboard.mjs` builds the OSC 52 clipboard payloads used for copy actions
  and validates the read-only pager command through `readEnv`; the pager only
  opens records via `o`, with no pager copy fallback. It also re-exports the
  diagnosis and path guards for older embedders.
- `src/safe-path.mjs` validates absolute paths and keeps record reads inside a
  trusted root.

Frame composition stays in one owner. It builds the active layer's layout (the
Agent cockpit or the DAG sidebar/graph/details shell), paints shared chrome and
details, then calls the extracted painters. The subject painter turns a node or
task into a subject and draws the wide details-pane body. The duty painter
draws its own compact duty body and reuses the subject label and failure-state
helpers, the summary metric and warning sections, and the compact diagnosis
card, so the two layers cannot describe a task differently.

The viewer keeps only wiring: it builds the session, input, source, and runtime
adapters, then exposes the command surface and CLI. The source adapter reads
bounded snapshots and owns the watch, the session reconciles selection, focus,
folds, layers, and scroll, the keymap resolves modal and global keys, and the
runtime handles the terminal and timers.

Code comments follow one bilingual policy: public identifiers and API comments
stay in English, while concise Chinese comments explain non-obvious invariants,
state machines, cache and limit rules, and why decisions, with English
identifiers kept inline.

### v3 snapshot

```json
{
  "version": 3,
  "sessionId": "demo-7f3a",
  "mode": "live",
  "connected": true,
  "updatedAt": "2026-11-09T09:00:00.000Z",
  "provenance": {
    "origin": "controller",
    "statePath": "/home/me/.omo/agent/herdr-dag-studio/0123456789abcdef01234567.json",
    "taskStateDir": "/home/me/.omo/agent/projects/my-repo-d1641f7e/senpi-task",
    "capturedAt": "2026-11-09T09:00:00.000Z",
    "view": "watch"
  },
  "sources": [{
    "id": "agent-project-1234abcd", "label": "host store", "origin": "agent-project",
    "root": "/home/me/.omo/agent/projects/my-repo-d1641f7e/senpi-task", "status": "ok",
    "tasks": { "files": 12, "accepted": 12, "foreign": 0, "invalid": 0 },
    "runs": { "files": 4, "accepted": 4, "foreign": 0, "invalid": 0 },
    "scannedAt": "2026-11-09T09:00:00.000Z"
  }],
  "runs": [{ "id": "run", "name": "integration review", "status": "running",
    "nodes": [{ "id": "api", "label": "build-api", "state": "running", "taskId": "st_api" }],
    "edges": [{ "from": "api", "to": "tests" }] }],
  "tasks": [{ "id": "st_api", "description": "Build the API", "status": "running",
    "percent": 72, "tokensIn": 12400, "tokensOut": 3100, "turns": 8, "toolCalls": 21,
    "activity": { "phase": "text", "text": "editing routes", "since": 0, "lastAt": 0 } }]
}
```

`mode` is `live` for a connected controller feed, `saved` for a disconnected
capture, and `demo` for the built-in demo data. `provenance` records the
snapshot's origin (`controller`, `demo-engine`, `legacy-snapshot`, or
`viewer-placeholder`), the state path, the task store root, the capture time,
and whether the viewer is watching or rendering once. `sources` lists every
task and checkpoint store the controller scanned, with per-store counts, scan
time, and an error when a store is unreadable. The viewer derives per-field
provenance (`recorded`, `derived`, `simulated`, `unavailable`, or `unknown`)
from the records behind each value.

Only an explicit field whitelist is persisted for tasks. Prompts, full output,
full final responses, and transcripts are never copied into snapshots. The
detail panel includes only bounded, sanitized reasoning and reply excerpts.

### Virtual orphan run

Standalone root tasks that no run node links to stay in the TASKS list. The
viewer also groups them into one view-only run named `orphan:tasks` (`#2`,
`#3`, and so on when a real run already uses that id). The group is appended
after every real run, so real run indexes and the default selection don't move.

That run belongs to the visible session only. The viewer builds it after hidden
items are filtered: `viewer.snapshot` and the painted frame include it, while
`viewer.fullSnapshot`, the state file, and the v1/v2/v3 snapshot contract stay
raw. `--once` paints the visible snapshot, so it shows the group too. No CLI
flag, saved field, or public viewer key is added.

Selecting the group paints a flat graph: one display node per member, zero
edges, and no synthetic root. Membership and run stats use every member even
when the graph paints the first 4,096 display nodes; the rest are reported as
omitted. The run and its switcher row use the localized `UNATTACHED TASKS`
label (`未归属任务` in Chinese), and the wide TASKS scope is labelled
`unattached` and lists the full membership, not just the painted nodes.

Graph focus on a display node inspects that task, but the group never owns it.
TASKS selection stays unlinked (`no node`) after focus moves to RUNS or CELLS,
folds are disabled for the group, and no fold key for `orphan:tasks` is written
to the view sidecar. Hiding finished items never stores the virtual run id; the
group is rebuilt from the member tasks that remain visible. With no visible
orphan tasks the session snapshot is the raw snapshot and the frame is
unchanged.

## Performance

`bun run bench` runs the committed benchmark against five deterministic
fixtures:

| Fixture | Nodes / edges | Budget |
| --- | --- | --- |
| `demo` | committed demo snapshot | warm frame <= 8 ms |
| `demo/motion` | animated demo snapshot at 750 ms | no timing budget; pixel equality and flow allocation are hard gates |
| `100/185` | 100 / 185 | layout <= 200 ms, warm frame <= 8 ms |
| `300/560` | 300 / 560 | warm frame <= 8 ms |
| `500/990` | 500 / 990 | warm frame <= 3 ms |

The four timing budgets are release gates: `scripts/bench.mjs` compares the
median and exits non-zero when a row misses. The `300/560` and `500/990` warm
limits are viewport-paint gates added on top of the original demo/100 budgets;
warm frames reuse the cached layout when geometry matches. The animated
`demo/motion` row has no timing budget (its timings are report-only), but cold
and warm frames must paint identical pixels and its flow-cell allocation count
must equal the cached flow-cell count; both are hard gates.

Timings are medians of a handful of samples, so machine load moves them. Rerun
on an idle machine before calling a miss a regression. The memory probe is a
gate and does not get that excuse.

The five fixture rows run first. After the five fixture rows, the memory probe
renders 10,000 frames with a fresh snapshot identity on every frame, forcing
the per-snapshot caches to churn. Heap is sampled after a forced collection
every 1,000 frames, and retained growth must stay within 4 MB. The probe also asserts the caps on the text, theme, subject,
wire-raster, and task-store caches. Agent station scenes and full-membership
task rows are WeakMap-memoized by run identity, and the viewer retains at most
one graph layout and one wire raster, so run/layer switches never keep stale
geometry alive.

### Frame pacing

The demo engine produces a new world every frame, but the viewer accepts a demo
snapshot at most 10 times per second. Animation still runs on the frame clock;
full normalization does not run at 60 Hz.

The viewer starts at 60 fps (`--fps` accepts 2 to 120) and only asks for full
rate while something can change: an active run or task, a scroll in progress
(including AGENTS and AGENT TASKS), or demo mode. A stale capture idles, and so
does a quiet task list. Wide investigation layouts (both layers, 112 columns or
more) use a 24 fps idle floor so ambient animation stays smooth. Saved,
disconnected, or stale snapshots, an active pager, `--no-motion`, and narrow
duty/Agent layouts all drop the idle tick to 1 fps. A lower `--fps` value and
the frame-cost caps below can reduce the rate further. Input and state changes
repaint immediately instead of waiting for the idle tick.

The previous frame's render cost also caps the next request, including the
wide idle floor: 40 ms or more drops to 10 fps, 25 ms to 15 fps, 12 ms to
30 fps, otherwise the preferred rate. No frame is scheduled closer than 8 ms
apart.

### Graph caps and badges

The graph is bounded so one oversized snapshot cannot pin the frame loop.

- Layout height is capped at 4,096 rows. Nodes past the cap are not painted,
  and each one is counted as hidden.
- Each edge gets a corridor search of `max(5,000, 1,000,000 / edges)` states.
  An edge that runs out of budget falls back to a deterministic stub wire.
- Neither loss is silent. The graph panel badge names it:

| Badge | Meaning |
| --- | --- |
| `⚠ capped · N hidden` | N nodes were left off the canvas by the layout row cap |
| `⚠ N fallback wires` | N edges use fallback stub routing after the search budget ran out |
| `⚠ N unrouted wires` | N agent handoff wires could not be routed |
| `⚠ N stations hidden` | N agent stations were omitted by the station cap |
| `⚠ N dropped` | N invalid, duplicate, or unknown records were dropped during snapshot normalization |

Badge parts join with ` · `, so one panel can show several at once. The AGENTS
workspace badge also reports virtual orphan node/omitted/hidden counts and the
station/task/handoff summary. The run summary still reports `seen/total`, so a
capped graph never looks like the whole workflow.

## Development

```bash
bun test            # run the full behavior suite
bun run build       # syntax-check and assemble dist/
bun run check       # test + build
```

The tests cover snapshot normalization, topological layers, the demo timeline,
responsive rendering at 112/120/140/160/111/90/70/54 columns and
tiny/duty/wide breakpoints, ANSI/no-color and theme transparency output,
view-state and `viewLayer` sidecar persistence with legacy `graphPerspective`
compatibility, English/Chinese message parity, layer-localized help, palette,
and footer copy, language config persistence, the settings menu, connector
corner/obstacle routing, shared connector corridors, smooth scroll easing, the
complex Goldbach demo campaign, Agent cockpit/layout/task-list/interaction
coverage, historical-run and cross-layer selection sync, real-viewer/headless/
PTY two-layer integration, memory bounds and frame-cache caps, and controller
pane reuse/failure behavior.

## Limitations

- The extension consumes OmO/Senpi internal event and task-store contracts.
  Future OmO versions may change those contracts.
- The viewer prefers Bun 1.4+ and falls back to Node.js 24+. A compiled
  OmO/Bun executable is not used as a general JavaScript interpreter.
- The demo is intentionally synthetic; it does not execute agents or workflows.
- The Agent task list reflects the selected run's station roster only; there is
  no cross-snapshot run archive.

## License

MIT.
