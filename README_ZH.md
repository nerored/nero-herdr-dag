# Herdr DAG Studio

[English](README.md) | **中文**

面向 **OmO** workflow 的动画化三栏终端仪表盘，运行在 **Herdr** 侧栏中。
架构延续“扩展写快照、viewer 读快照”的方式，但重写了展示层。

![Herdr DAG Studio 演示运行](docs/assets/demo.PNG)

*演示模式：运行中的 integration review，右侧显示选中节点的详情。*

## 特性

- **图层**：viewer 在任意宽度默认打开 **Agent** 图层，按 `w` 即把整个画面切换到 **DAG** 图谱层，再按一次切回。所选图层按会话保存在 `.view.json`；旧字段 `graphPerspective` 只做校验并原样保留，不参与渲染。
- **宽屏 Agent 座舱（≥112 列）**：三栏布局，左侧历史 `RUNS` 轨道，中间 `AGENTS` 工作站房间，右侧检查器上方为 `AGENT TASKS`、下方为 `DETAILS`。工作站房间保留网格、动态颜文字、任务监视器和定向交接连线。选中任意工作站即可看到其完整任务列表——包括多任务 agent、带标签的“未分配”工作站，以及超过 4,096 显示上限的虚拟孤立任务完整成员——并显示状态、诚实的百分比/进度、状态相关活动/结果/错误、记录到的遥测、依赖和子任务证据。
- **窄屏 Agent 堆叠（<112 列）**：单行 `RUNS` 条、紧凑 `AGENTS` 名册、所选工作站的富文本两行 `AGENT TASKS` 行，以及紧凑 duty 正文。正文不足 16 行时回退为仅详情的紧凑正文。焦点按键为 `1 运行 · 2 代理 · 3 任务 · 4 详情`。
- **DAG 图层**：把原有依赖视图作为独立整帧层：宽屏任务卡图谱（侧栏/图谱/详情三栏），窄屏 duty 的 `RUNS`/`CELLS`/可选孤立 `TASKS`/详情，焦点按键为 `1 运行 · 2 节点 · 3 详情 · 4 任务`。该层只画任务卡；旧的边框视图标签和图内 agent 视图已退役。
- **导航与历史**：活动/失败/checkpoint 恢复/已完成 run 列表、迷你进度条；run 标题取自创建 run 时 OmO TODO 中正在进行的条目。历史 run 仍可通过 RUNS 轨道/条、`←/→`、查找器以及 `x/X/u` 访问；选中 run 会打开运行汇总，并在两层中刷新 Agent 工作站、任务列表和详情。
- **DAG 画布**：DAG 层绘制拓扑分层、自适应换行、边流动点、运行 spinner、呼吸边框、进度微光、折叠节点、自动跟随滚动。任务卡为 7 行（卡片宽小于 22 列时 5 行，折叠时 3 行），显示状态图标/边框/文字、百分比与进度、全部状态的动态活动/结果、agent/model、记录到的 token/轮次/工具/重试、sparkline、依赖提示和子任务证据。
- **详情面板**：状态、耗时、agent/model、token 输入输出、轮次、工具调用、
  重试次数、实时活动、token 速率 sparkline、依赖、子任务、错误、模型思考/回复摘录；
  按 `d` 进入详细模式时显示最近日志。选中 run 时，宽屏和较高的窄屏 duty 正文显示运行汇总
  （≤6 行紧凑 duty 正文省略该区块）：token、成本、缓存命中率、墙钟/忙碌时长、关键路径
  与并行度；节点证据不完整时标注 `seen/total`。
  被委派或计划任务会显示任务契约：宿主摘要、归属、执行方式、模型链、运行统计，
  以及提取出的计划路径与角色。
- **动画**：有运行中任务、活动滚动或 demo 时按 60 fps 播放（可用 `--fps N` 提升到 120）；宽屏 investigation 布局（两层，112 列及以上）至少保持 24 fps，窄屏 duty/Agent 布局空闲时为 1 fps，pager 暂停帧循环；输入/状态变化会立即重绘；`--no-motion` 保留 1 fps 时钟刷新。包含平滑 PageUp/PageDown 与鼠标滚轮滚动、LIVE 呼吸点。状态变化提示显示在 footer，不会覆盖画布或详情。
- **与 OmO 一致的主题**：system、dark、light、grok-day、grok-night 五套，使用 OmO 的配色；
  `system` 按终端明暗外观切换，页面背景与正文使用终端默认色，因此终端的背景设置
  （包括半透明效果）会直接透出。未在设置中手动选择前，默认跟随 OmO 的 `theme` 设置。
  按 `s` 打开设置切换，选择保存到 `~/.config/nero-herdr-dag/config.json`。
- **中英文界面**：按 `s` 打开“设置 / SETTINGS”弹窗，或点击 footer 最右侧的 `⚙ 设置`；可选择 English 或中文；
  选择会保存到 `~/.config/nero-herdr-dag/config.json`，下次启动自动恢复。
- **复杂演示用例**：内置 15 节点的“Goldbach 证明尝试”campaign，包含 21 个
  Goldbach 主题任务和 25 个子任务，用于展示大规模失败 workflow。
- **零运行时依赖**：仅使用 Node.js 内置模块。

## 快速开始

需要 **Bun 1.4+**。安装后的 viewer 优先使用 Bun，找不到 Bun 时回退到 Node.js 24+。

```bash
bun install
bun run demo
```

直接在当前终端启动假数据演示。单帧渲染：

```bash
bun run demo:once
bun src/viewer.mjs --demo --once --no-color --width 120 --height 40
```

生成假数据快照：

```bash
bun run make-demo
# demo/snapshot.json
```

## 演示数据

`src/demo.mjs` 在 160 秒周期内生成完整 workflow：

- `intake → scaffold → build-api / build-ui / security-review`
- `build-api → test-coverage / write-docs`
- `test-coverage + security-review + write-docs → verify-evidence → release`
- 另外三个静态 run：`Goldbach proof attempt`（失败）、`docs polish`（全部完成）、
  `release audit`（失败 + 取消）
- 独立任务：运行中、已完成、等待中、暂停中、失败；viewer 会把它们归入
  `未归属任务` run，而 `demo/snapshot.json` 本身仍是 4 个生产者 run
- API / 测试 / 文档 / Goldbach 任务带子任务

默认从周期第 32 秒开始，因此一启动就能看到多个并行节点。
`--scenario early` 从头开始，`--scenario late` 从周期后段开始。

### Goldbach 证明尝试

演示还包含一个合成的 **Goldbach 证明尝试** campaign，15 个节点覆盖：
命题形式化、素数筛、小范围穷举、到 4e18 的有限区间配对搜索、Lean 形式化与
kernel 检查、反例搜索、解析例外集估计、归纳步骤、独立评审、证据打包与发布。
该 campaign 包含 21 个 Goldbach 主题任务和 25 个子任务。
解析估计和归纳步骤显式失败，下游节点被阻塞，发布声明被取消。

这是一个用于展示复杂 workflow 的合成用例，**不是**对哥德巴赫猜想的真实证明
——该猜想目前仍未解决。启动 demo 后可按 `←/→` 或点击侧栏中的 run 查看；
关联任务显示在节点详情里，侧栏还有 `Audit prime sieve checksum`、
`Benchmark pair-search shard`、`Review Lean induction lemma` 等独立任务。

## 按键

| 按键 | 作用 |
| --- | --- |
| `↑/↓`、`j/k` | 当前聚焦区域向上/向下滚动一行 |
| `PageUp` / `PageDown`（`PgUp` / `PgDn`） | 当前聚焦区域翻一页：图谱按视口高度减 4 行，其他区域翻半个视口。帮助层内翻一页 |
| `g` / `G`、`Home` / `End` | 当前聚焦区域跳到顶部/底部 |
| `Tab` / `Shift-Tab` | 在 Agent 层按当前焦点选择下一个/上一个工作站或代理任务行；在 DAG 层选择下一个/上一个图谱节点或任务 |
| 鼠标点击 | 选中运行（打开运行汇总）、工作站（其显示/主成员）、代理任务行、DAG 节点或任务 |
| `m` | 开关鼠标捕获。释放后由 Herdr 接管拖选和复制；再按一次恢复 viewer 鼠标操作 |
| 鼠标滚轮 | 滚动指针所在区域（图谱：视口高度减 4 行；其他区域：半个视口）。查找器打开时移动选中项，帮助打开时翻页 |
| `←` / `→` | 切换运行 |
| `Space` / `Enter` | 折叠或展开选中 DAG 节点（按 run 持久化）或宽屏 AGENTS 工作区中选中的 Agent 工作站（仅当前运行会话有效，不写入 `.view.json`；窄屏名册始终显示全部工作站，不绘制折叠状态）。详情聚焦时 `Enter` 折叠或展开当前段落；导览中 Space 或 Enter 进入下一步 |
| `d` | 在宽屏或展开布局切换详细模式；duty 布局只显示提示 |
| `e` / `Esc` | `e` 展开详情。`Esc` 清除图谱过滤/聚焦，两者都没有时收起已展开的详情 |
| `v` 或 `/` | 打开查找（运行/节点/任务）。输入过滤，`↑/↓` 或 `j/k` 移动，`PageUp/PageDown`、`Home/End` 跳转，`Backspace` 删除，`Ctrl-U` 清空，Enter 选中，`Esc` 或 `v` 关闭 |
| `:` | 打开命令面板。输入过滤，Enter 执行命令，`Esc` 或 `:` 关闭。18 个条目包含“开始导览”、“打开运行汇总”以及 `view-task` / `view-agent`（`切换到 DAG 图谱层` / `切换到代理视图`） |
| `w` | 在任意宽度整帧切换 Agent 与 DAG 图谱层；命令面板的 `view-task` / `view-agent` 效果相同。切换保留选中的 run、规范节点/任务身份、过滤、跟随、详情对象，以及各图层焦点/滚动（详情拥有焦点时仍保持 `details` 焦点）；交互式且有真实状态路径的会话会把图层按会话保存到 `.view.json`（demo、`--once`、无 statePath 和尚未完成 hydration 时不写） |
| `f` | 开关自动跟随 |
| `s` | 打开设置（主题、动画、语言）。`↑/↓` 或 Tab 移动，Enter 修改，`Esc` 关闭 |
| `S` | 宽屏（112 列及以上）开关左侧 RUNS 轨道（Agent 层）或导航侧栏（DAG 层）；更窄时显示提示 |
| `t` | 宽屏 investigation 布局且侧栏可见时切换侧栏任务范围（运行/全部）：在 DAG 层改变可见侧栏任务列表；在宽屏 Agent 层只更新同一份共享范围值（切到 DAG 时生效），Agent 面板不会变化且绝不打开查找器。虚拟未归属分组在两层都保持派生范围。窄屏、展开布局或侧栏隐藏时改为打开查找。永远不会删除 Agent 任务列表中的行 |
| `T` | 折叠或展开侧栏任务列表中的已完成任务；Agent 任务列表始终保留工作站全部成员 |
| `1-5` | 打开运行汇总时过滤图谱：全部、失败、阻塞、运行中、关键路径（任务级过滤在两层均生效，高亮匹配工作站并用 `~` 标记不匹配的任务行） |
| `1` / `2` / `3` / `4` | 聚焦区域：Agent 层 `1 运行 · 2 代理 · 3 任务 · 4 详情`；DAG 层 `1 运行 · 2 节点 · 3 详情 · 4 任务`（窄屏 duty 名称；宽屏 DAG 会映射到实际绘制出的侧栏任务、图谱、详情和任务区域） |
| `z` | 聚焦选中节点及其直接邻居；再按一次清除聚焦（任务级子图在两层均生效） |
| `n` / `N` | 按图谱顺序选择下一个/上一个节点（DAG 图谱/cells），或在 Agent 层按焦点遍历工作站（AGENTS 焦点）或所选工作站任务列表的行（AGENT TASKS 焦点） |
| `[` / `]` | 详情聚焦时切换到上一个/下一个详情段落。`Enter` 折叠或展开当前段落 |
| `x` / `X` / `u` | `x` 从当前视图隐藏不在五分钟最近窗口内的已结束运行和根任务；`X` 恢复全部隐藏项；`u` 撤销上一次隐藏 |
| `c` / `p` / `o` | 复制诊断、复制产物路径，或用 pager 打开记录。当前选中项需要有诊断或记录 |
| `Backspace` | 从详情返回运行汇总；在查找器或命令面板中删除一个字符 |
| `r` | 重开演示周期（仅 demo 模式） |
| `?` / `Esc` | 打开或关闭帮助。帮助接管键盘，包含 33 行分组条目，其中有 `w`（`切换界面层（代理 / DAG 图谱）`）和当前图层的 `1 / 2 / 3 / 4` 焦点行，可用 `↑/↓`、`PageUp/PageDown`、`g/G`、`Home/End` 滚动 |
| `q`、`Ctrl+C`、`Ctrl+D` | 退出。先关闭帮助 |

footer 保留图例（`●运行 ✓完成 ×失败 ◌等待`），后面是可点击的 `? 帮助`、`m 选区`、`x 清除` 提示，`⚙ 设置` 始终在最右侧。图层/焦点提示末尾为 `w 界面`（英文 `w layer`）：汇总 `1–5 过滤 · z 聚焦 · : 命令 · w 界面`，图谱 `z 聚焦 · n/N 节点 · 1–5 过滤 · / 查找 · w 界面`，代理 `n/N 代理 · Tab 下一个 · Space 折叠 · w 界面`，代理任务 `Enter 打开 · Tab 下一个 · t 范围 · / 查找 · w 界面`，运行 `↑↓ 运行 · Enter 打开 · 1–5 过滤 · w 界面`，任务 `Enter 打开 · t 范围 · x 清除 · / 查找 · w 界面`，详情 `j/k 滚动 · [ ] 段落 · c 复制 · : 命令 · w 界面`。70 列起图例使用文字，窄于 70 列收缩为 `● ✓ × ◌`；`m 选区` 与 `x 清除` 在 54 列及以上保留操作名称，窄于 54 列只显示按键；`? 帮助` 与 `⚙ 设置` 的文字在 40 列及以上保留，窄于 40 列收缩为 `?` / `⚙`。焦点提示仍会绘制并按剩余宽度裁剪。图谱边框不再有视图标签：命令面板提供 `view-task` / `view-agent`，`w` 切换整个画面。帮助打开时由它接管键盘：后台按键被阻止，按 `?`、`Esc` 或左键关闭。
设置统一收在一个弹窗中：主题、动画、语言。主题和语言会保存到
`config.json`；动画仅对本次 viewer 会话生效，弹窗中标注为“本会话”。
隐藏已结束项只影响当前视图，`X` 恢复全部隐藏项，`u` 撤销上一次隐藏，不会删除快照或记录文件。
在 Herdr 中按 `m` 后即可原生拖选；默认 `copy_on_select = true` 时松开鼠标即复制。

## 图层

viewer 提供两个整帧图层，共享同一套规范 run、节点/任务身份、选择、详情、过滤、聚焦、跟随、折叠、滚动与命中区域。默认图层在任意宽度都是 **Agent**；按 `w`（或命令面板的 `view-task` / `view-agent`）把整个画面切到 **DAG** 图谱层，再切回。切换保留选中的 run、规范节点/任务身份、过滤、跟随、详情对象，以及各图层焦点/滚动；详情拥有焦点时继续保持 `details` 焦点。旧 `.view.json` 的 `graphPerspective` 字段只做校验并原样保留，永远不决定渲染；只有 `viewLayer` 选择图层。

### Agent 层

- **宽屏座舱（112 列及以上）**：三栏。左侧 `RUNS` 历史轨道使用两行条目（状态图标、run 名、迷你进度条、百分比、完成/总数）；中间是 `AGENTS` 工作站工作区；右侧检查器上方为 `AGENT TASKS`、下方为 `DETAILS`。工作区保留工作站网格、确定性铭牌、固定显示宽度中文/Tieba-QQ 动态颜文字（9 列紧凑 / 14 列完整两档）、具体任务监视器（`现在`/`最近`/`等待`/`已见`，状态图标、标签、百分比、进度、活动/错误）、任务数、次要任务条和定向交接连线（有序对去重、保留反向、站内边计数、回退/未布线/隐藏工作站统计）。缺失或空白 agent 数据归入唯一且不冲突的“未分配”工作站；只展示记录到的 agent/model/category 或 planRole 证据，不捏造字段。工作站布局采用循环安全网格，不调用任务拓扑分层，因此循环交接也能安全渲染。`S` 隐藏或恢复左侧轨道。
- **窄屏堆叠（<112 列）**：单行 `RUNS` 条、单行 `AGENTS` 名册（颜文字、`@agent`、聚合状态、任务数、主任务标签、状态图标和百分比；名册在 72 列及以上使用 14 列完整颜文字，以下使用 9 列紧凑档）、两行富文本 `AGENT TASKS` 行，以及使用紧凑 duty 正文的 `DETAILS`。正文不足 16 行时（例如 20x12 或 54x20）Agent 层回退为仅详情的紧凑正文。焦点按键为 `1 运行 · 2 代理 · 3 任务 · 4 详情`。
- **所选工作站任务列表**：选中工作站（点击、键盘/循环、Tab、`n`/`N` 或切换器）会显示该工作站当前 run 的完整任务列表。成员来自完整工作站名册：多任务 agent、“未分配”、即使超过 4,096 显示节点上限的全部虚拟孤立成员、没有 `taskId` 的节点，以及按节点区分（node-scoped）的重复 `taskId`。排序为运行中优先，其次按标签/键。每行都有选中标记（`▸`）、当前图谱过滤不匹配时的 `~` 标记、状态图标/标签、标签、百分比或诚实的 `—`、进度条和状态相关活动/结果/错误文本（仅已连接且新鲜快照中的运行中行显示实时活动；终止状态的行绝不声称仍在活动）。宽屏行在内容宽度小于 28 列时为 3 行，28 列及以上为 4 行（增加 model、记录到的输入/输出 token、轮次、工具、非零重试、记录到历史时的 sparkline），40 列及以上为 5 行（再增加依赖入/出计数和子任务完成/总数证据）。窄屏行固定两行，显示相同的标签/百分比加紧凑遥测（记录到的 token、轮次、工具、非零重试、子任务数、依赖计数）。选择一行（点击、Tab、`n`/`N`）会更新规范节点/任务身份、详情对象和滚动显露；重复 task id 保持在精确点击的节点上，仅节点行选择节点并清除任务对象，虚拟上限外行选择未关联任务，运行汇总显示空列表提示。过滤与工作站折叠绝不会从任务列表删除行，`taskScope`/`completedCollapsed` 也不会；不匹配行保留并标记 `~`。指针命中按当前绘制帧解析，过期的工作站或任务行命中会被拒绝，不会误选其他对象。
- **历史 run**：当前快照中的每个生产者 run（实时、checkpoint 恢复，以及排最后的视图专用未归属分组）都可通过 RUNS 轨道/条、`←/→`、查找器和 `x/X/u` 访问。点击 RUNS 行会打开运行汇总——详情面板标题在两层中始终为 `RUN · name`，宽屏和较高的窄屏 duty 正文含 `RUN SUMMARY` 区块（≤6 行紧凑 duty 正文省略该区块）——并清除工作站/任务对象，因此 Agent 任务列表显示空提示；`Backspace` 可从节点/任务对象返回运行汇总。用 `←/→` 选择历史 run 会在当前图层/布局刷新工作站、名册、任务列表和详情；`w` 往返保留历史 run、汇总/选择和过滤。固定（pin）/跟随/隐藏恢复规则在两层保持不变。不存在跨快照归档：只能选择当前快照中的 run 以及视图专用未归属投影。

### DAG 图谱层

- **宽屏（112 列及以上）**：原有三栏布局：侧栏 `NAVIGATION`（RUNS 和 TASKS，支持 `t` 任务范围、`T` 折叠已完成、`S` 侧栏开关）、只画任务卡的 `GRAPH`（卡片宽 ≥22 列时 7 行任务卡，<22 列时 5 行，折叠时 3 行；支持过滤、`z` 聚焦、跟随、折叠和滚动）以及 `DETAILS`。卡片显示冗余状态（图标、边框、文字）、百分比/进度或诚实的 `—`、状态相关活动/结果、agent/model 身份、记录到的遥测、有记录时的 sparkline、依赖/折叠提示以及空间允许时的子任务证据。
- **窄屏（<112 列）**：duty 界面：`RUNS`、`CELLS`、可选的孤立 `TASKS` 列表（当快照中存在未被任何 run 节点关联的任务，或没有任何 run 时绘制），以及主体详情面板（`TASK · id`、`CURRENT NODE · label` 或 `RUN · name`），正文为紧凑 duty 正文，在视口不超过 6 行时回退为四行。焦点按键为 `1 运行 · 2 节点 · 3 详情 · 4 任务`；宽屏 DAG 下相同按键映射到实际绘制的侧栏任务、图谱、详情和任务区域。
- 选择、过滤、聚焦、跟随、折叠和详情在两层之间保持规范一致。点击工作站选中其显示/主成员，选中任务高亮所属工作站，`Space` 仅在当前运行会话折叠选中的 Agent 工作站，`n`/`N` 按焦点遍历工作站或任务行，侧栏/查找器选择任务会高亮所属工作站。DAG 节点折叠按 run 持久化到 `.view.json`；虚拟孤立节点不可折叠，旧的虚拟折叠键会被清理。图谱动画与颜文字共用统一运动门控（`ui.motion !== false`、活跃快照、非过期）：实时/新快照播放动画，`--no-motion`、已保存、断开或过期快照冻结在首帧。

### 持久化与兼容

可选 sidecar `<state>.view.json` 为 version 1：

```json
{
  "version": 1,
  "sessionId": "0123456789abcdef01234567",
  "expanded": { "[\"run\",\"node\"]": false },
  "viewLayer": "agent"
}
```

`expanded` 把 JSON `[runId,nodeId]` 键映射为布尔值，用于 DAG 节点折叠。`viewLayer` 为可选字段，取值 `"agent"` 或 `"dag"`；缺失时打开 Agent 层。非法 `viewLayer` 或格式错误的 sidecar JSON/schema 会抛出 `Invalid DAG view preferences.`，viewer 继续以 Agent 默认层运行并显示 `视图偏好：` 提示。旧字段 `graphPerspective` 为可选，取值只能是 `"task"` 或 `"agent"`，重写 sidecar 时原样保留，viewer 忽略该字段。其他 session id 的 sidecar 会按空状态加载。有真实状态路径的交互式 viewer 通过受跟踪的原子 sidecar 写入保存 `viewLayer`（包括 hydration 前的切换：在匹配的会话状态加载后补写）；写入失败会显示提示。demo 模式、没有 `--state` 的会话、尚未完成 hydration 以及 `--once` 从不写入 sidecar，`--once` 也不会在文件缺失时创建它。工作站折叠仅当前会话有效；DAG 节点折叠和 `viewLayer` 是唯二持久化的视图偏好。没有新增 CLI 参数、配置开关、依赖，也没有修改生产者或快照格式。

## 从 npm 安装

发布包包含构建后的扩展、viewer 和 `dag-studio` CLI。一条命令安装 OmO 扩展：

```bash
bunx herdr-dag-studio install
```

或者全局安装 CLI 后执行安装器：

```bash
bun add -g herdr-dag-studio
dag-studio install
dag-studio --version
```

也可以合并成一行：

```bash
bun add -g herdr-dag-studio && dag-studio install
```

`dag-studio install` 默认写入 `~/.omo/agent`，OmO 使用其他目录时传
`--agent-dir PATH`。`bun add` 只安装 CLI，不会注册 OmO 扩展；Bun 默认也不
执行依赖的安装钩子，所以 `dag-studio install` 必须显式执行。

只查看 viewer 或把依赖装进当前项目：

```bash
bunx herdr-dag-studio --help
bun add herdr-dag-studio
bunx dag-studio --help
```

维护者先执行一次 `bunx npm login`，之后运行 `bun publish`；`prepublishOnly`
会跑测试，`prepare` 会在打包前重新构建 `dist/`。

## 安装为 OmO 扩展

使用 Makefile 安装、更新或卸载：

```bash
make install
make update
make uninstall
```

`make install` 会执行 `bun install`、构建 `dist/` 并安装新的扩展 generation；
`make update` 重新安装当前 checkout（不会自动 git pull）；`make uninstall`
只删除受管理的 wrapper 和 integration 目录，保留用户配置与状态。

等价的显式命令：

```bash
bun install
bun run build
bun scripts/install.mjs --dry-run
bun scripts/install.mjs

# 或使用 CLI
bun bin/dag-studio.mjs install --agent-dir /path/to/agent
bun bin/dag-studio.mjs uninstall --agent-dir /path/to/agent
```

安装生命周期的目标（`make install`、`make update`、`make uninstall`）都支持
`AGENT_DIR=/path/to/agent` 指定非默认 agent 目录；`make test`、`make build`、
`make check` 分别运行 Bun 测试、构建和完整检查。

安装目录优先级：

1. `--agent-dir PATH`
2. `OMO_CODING_AGENT_DIR`
3. `SENPI_CODING_AGENT_DIR`
4. `~/.omo/agent`

安装器会在 `<agent-dir>/herdr-dag-studio/integration/` 下创建新的
generation，并写入稳定入口 `<agent-dir>/extensions/omo-herdr-dag-studio.js`。
每次安装使用新的模块路径，因此 `/reload` 会加载更新后的扩展模块；旧 generation
保留为备份。

`/reload` 不会重启 viewer。图形 pane 是独立的 Node 子进程，会保持启动时使用的
generation；`/dag-studio` 会复用仍在运行的 pane，而不是替换它。安装后请启动
新的 OmO 会话（或关闭 DAG pane 后再次运行 `/dag-studio`）以使用新的 viewer。
如果 `/dag-studio` 复用的 pane 所记录的 generation 早于 `current.json`，它会
只警告一次并继续复用该 pane，绝不会替你关闭它。控制器会监听任务存储和每个
`dag/runs` checkpoint 目录，因此新出现的 run 会直接进入正在运行的 pane，
无需重新执行 `/dag-studio`。然后使用：

```text
/dag-studio
```

扩展激活条件：

- `HERDR_ENV=1`
- 设置 `HERDR_PANE_ID`、`HERDR_SOCKET_PATH`
- socket 路径存在
- 能通过 `HERDR_BIN_PATH` 或 `PATH` 找到真实 `herdr`

viewer 通过 `herdr pane split --ratio 0.667 --no-focus` 并带 `--pane` 标志打开。
Herdr 的 ratio 是原 pane 的占比，所以原 pane 保留三分之二，嵌入 viewer pane
占整体宽度三分之一。viewer 默认打开 Agent 层：窄 pane 纵向堆叠 RUNS 条、AGENTS
名册、AGENT TASKS 和紧凑详情面板，活动面板带有焦点字形；按 `w` 切到 DAG 层的窄屏
duty 界面（RUNS、CELLS、可选孤立 TASKS 和主体详情）。放大或全屏后使用当前图层的
宽屏布局（三栏 Agent 座舱或 DAG 侧栏/图谱/详情）。手动关闭的 pane 不会被后台事件
重新打开，只有 `/dag-studio` 会强制重开。

## 配置

| 变量 | 默认值 | 用途 |
| --- | --- | --- |
| `OMO_HERDR_DAG_STUDIO_STATE_DIR` | `<agent-dir>/herdr-dag-studio`（默认 `~/.omo/agent/herdr-dag-studio`） | 快照、pane 记录和视图偏好目录。空值会原样保留 |
| `OMO_HERDR_DAG_STUDIO_TASK_STATE_DIRS` | 未设置 | 以平台路径分隔符分隔的任务存储根目录（POSIX 为 `:`，Windows 为 `;`）。设置后覆盖 `..._TASK_STATE_DIR` 和自动发现。每项会去除首尾空白、展开 `~`、去掉末尾分隔符 |
| `OMO_HERDR_DAG_STUDIO_TASK_STATE_DIR` | 未设置 | 单个显式任务存储根目录，仅在 `..._TASK_STATE_DIRS` 为空时使用。两者都未设置时，controller 会发现当前项目带标记的 `.omo/senpi-task`、会话存储，以及宿主项目存储 `~/.omo/agent/projects/<project-key>/senpi-task` |
| `OMO_HERDR_DAG_STUDIO_RUNTIME` | 探测 Bun 1.4+ 或 Node 24+ | 显式 viewer 运行时。`OMO_HERDR_DAG_STUDIO_NODE` 是兼容别名；`RUNTIME` 优先 |
| `OMO_HERDR_DAG_STUDIO_NODE` | 未设置 | `..._RUNTIME` 的兼容别名 |
| `OMO_HERDR_DAG_STUDIO_OMO_SETTINGS` | `<agent-dir>/settings.json` | 读取初始主题的 OmO 设置文件；优先于 `NERO_` 别名 |
| `NERO_HERDR_DAG_OMO_SETTINGS` | 未设置 | `..._OMO_SETTINGS` 的兼容别名 |
| `NERO_HERDR_DAG_CONFIG_DIR` | `~/.config/nero-herdr-dag` | 界面配置目录。`config.json` 保存语言和主题 |
| `OMO_HERDR_DAG_STUDIO_STALE_MS` | `60000` | 连接快照超过该毫秒数标记 `▲ STALE`。空值、非数字或非正值使用默认值 |
| `OMO_HERDR_DAG_STUDIO_RETENTION_DAYS` | `14` | 快照保留天数。未设置时使用 14；空值、非数字、0 或负数关闭清理 |
| `OMO_CODING_AGENT_DIR` | `~/.omo/agent` | OmO agent 目录。优先于 `SENPI_` 别名；也是默认状态和任务存储路径的基准 |
| `SENPI_CODING_AGENT_DIR` | `~/.omo/agent` | `OMO_CODING_AGENT_DIR` 的兼容别名 |
| `HERDR_ENV` | 未设置 | 必须正好为 `1`，扩展才会激活 |
| `HERDR_PANE_ID` | 未设置 | 源 Herdr pane id。激活和 pane key 都需要 |
| `HERDR_SOCKET_PATH` | 未设置 | Herdr socket 路径。必须存在才能激活 |
| `HERDR_BIN_PATH` | 未设置 | 显式 `herdr` 可执行文件。未设置或不可执行时搜索 `PATH` |
| `PATH` | 进程 `PATH` | 用于搜索 `herdr` 和 pager 可执行文件 |
| `PAGER` | 先用 `less -R`，再用 `more` | `o` 打开诊断记录时使用的 pager。只接受一个可执行文件加只读白名单内的参数（less、more、most、pg、lv、bat、batcat、cat） |

连接状态的快照超过 `OMO_HERDR_DAG_STUDIO_STALE_MS` 后，header 和来源区块会显示
`▲ STALE`，已用时间冻结在采集时刻而不再增长；窄于 48 列时 header 保留紧凑年龄
（如 `8h`）。不可读的来源存储会持续显示在 `来源` 下，并列出计数、根目录、
扫描时间和错误；重试次数会标明来源（`derived from turns`、`recorded from failed turns`
或 `not recorded`）；token 速率区分为 `(instant)`、`(average (lifetime))`、`(constant)`、
`(tick-sampled)` 和 `(history)`。

viewer 也会遵守 `NO_COLOR`，并根据 `TERM`、`COLORTERM`、`COLORFGBG`、`WT_SESSION`
判断颜色能力。这些是终端变量，不属于 studio 设置；`--no-color` 可强制纯文本输出。

语言也可以按 `s` 修改，或点击 footer 最右侧的 `⚙ 设置`。workflow 提供的标签、任务描述和日志
保持原样，只翻译界面固定文案。

## 架构

```text
OmO 进程                                  Herdr viewer 进程
┌──────────────────────────────┐          ┌──────────────────────────────┐
│ extension.mjs                │ snapshot │ viewer.mjs                   │
│  ├─ omo.dag.updated          │ ───────> │  ├─ fs.watch + 60fps 循环    │
│  ├─ omo.task.updated         │   JSON   │  ├─ model / graph layout     │
│  ├─ 任务存储 watcher         │          │  ├─ canvas + theme + panels  │
│  ├─ DAG checkpoint 恢复      │          │  ├─ keys / follow / folds    │
│  └─ stream tap（子 agent）   │          │  └─ .view.json sidecar       │
│            │                 │          └──────────────────────────────┘
│            └─ herdr pane split/rename/run/close
└──────────────────────────────┘
```

模块按职责分组，下列每个 `src/` 模块只出现一次。

**数据与归一化**

- `src/model.mjs`：归一化 v1/v2/v3 快照，推导 mode 与字段来源，清理文本，
  计算拓扑层、run 统计和选择查找。
- `src/orphan-run.mjs`：把可见的根孤立任务投影成一个视图专用 run，追加在真实
  run 之后；统计使用完整成员，显示节点保持扁平并有上限，并导出纯虚拟节点投影。
- `src/graph-scene.mjs`：把 run 投影成循环安全的 agent 工作站场景和完整工作站名册，
  在 WeakMap 中按 run/工作站记忆化完整任务行，并提供不缓存的选择/过滤覆盖层。
- `src/graph-cells.mjs`：绘制宽度安全的任务/工作站单元和状态驱动颜文字，不依赖 graph 或 viewer 层。
- `src/normalize.mjs`：宿主值原语只有这一份实现，覆盖文本、数字、整数、
  ISO 时间、字节长度和已定义字段。
- `src/evidence.mjs`：统一归一化宿主证据，包括思考/回复摘录、速率历史、
  重试和轮次，快照与任务存储读取共用。
- `src/task-data.mjs`：读取并合并任务存储与父子记录。
- `src/dir-watch.mjs`：监听可能尚未创建的存储目录，跟随父目录创建重新挂载，
  并对失效监听做有界退避重试。
- `src/run-summary.mjs`：为 run 概览聚合节点时间窗、时长和总计，不读 I/O，
  也不隐藏时钟。
- `src/demo.mjs`：生成确定性的演示数据。
- `src/limits.mjs`：共享数值上限的所有者，包括 4 MiB 记录读取上限、64 MiB 状态读取上限、8 文件扫描批次和快照基数限制。
- `src/records.mjs`：在字节上限和根目录校验下解析原始任务/checkpoint 记录。
- `src/viewer-snapshot.mjs`：以硬性字节上限读取状态文件，映射前检查快照
  上限，读取失败时给出占位与证据，并处理会话标识和状态变化。

**呈现基础**

- `src/text.mjs`：按字素测量宽度，并负责裁剪、填充和换行。
- `src/theme.mjs`：把 OmO 调色板映射到面板，输出 truecolor/256 色并做颜色插值。
- `src/canvas.mjs`：单元格画布，支持边框、裁剪和 ANSI 输出。
- `src/frame-primitives.mjs`：管理单帧复用的单元格网格，并提供面板、药丸、
  滚动条、详情行和指标格式化。
- `src/graph.mjs`：任务卡与循环安全工作站网格布局、定向交接连线与动画边。
- `src/i18n.mjs`：英文/中文文案表（含图层、Agent 座舱、任务列表、帮助与 footer 文案）和插值。

**画面组装**

- `src/render.mjs`：组装当前图层的画面（Agent 座舱或 DAG 侧栏/图谱/详情），
  绘制共享 chrome 和详情，并导出 `renderApp`。
- `src/render-agent.mjs`：绘制宽屏 RUNS 轨道、AGENTS 工作站画布和富文本 AGENT TASKS
  检查器，以及窄屏 RUNS/AGENTS/代理任务列表堆叠，不依赖渲染入口。
- `src/render-view.mjs`：纯视图辅助函数，负责图层与响应式布局几何（含 Agent 座舱、
  名册、历史与任务行几何）、共享图谱视口编排、列表与指针命中、新鲜度与时长标签、
  选择与记录解析，并重新导出导航选择器；不持有状态、输入或终端，主体解析缓存与
  计数归属 derived-cache。
- `src/render-panels.mjs`：绘制共享进度块，以及外壳、duty 和对象绘制共用的
  空状态、来源健康与来源面板。
- `src/render-chrome.mjs`：绘制 header 的品牌、面包屑和状态，以及随图层/焦点变化的
  footer 图例、提示和设置入口。
- `src/render-duty.mjs`：绘制窄屏 DAG RUNS/CELLS/DUTY 界面（存在孤立任务时含 TASKS）
  以及窄屏 Agent、tiny Agent 和 DAG 窄屏 duty 详情使用的紧凑 duty 正文（展开布局改用
  共享详情绘制），并复用对象标签、失败状态辅助函数、摘要指标和诊断卡。
- `src/render-subject.mjs`：构建节点/任务对象，并绘制宽屏详情面板的对象正文。
- `src/render-summary.mjs`：绘制指标卡、run 摘要和警告。
- `src/render-diagnosis.mjs`：绘制诊断卡、错误来源和完整原因。
- `src/render-overlays.mjs`：绘制命令面板、切换器、tour、随图层变化的帮助和设置层，并
  失效浮层点击区域。

**交互**

- `src/view-model.mjs`：编排与画面渲染器之间的接缝。持有快照、UI 状态和
  上一帧，负责选择重建、随图层变化的焦点、折叠、滚动、Agent 工作站/任务转换和指针目标。
- `src/viewer-session.mjs`：持有快照生命周期、状态迁移、选择与导航命令、图层切换/
hydration、受跟踪的 `.view.json` 写入，以及 viewer 的分图层 UI 字段和滚动状态。
- `src/viewer-input.mjs`：分发按键、鼠标报文和模态操作，把指针命中转换为
  run、工作站、代理任务、节点或任务选择请求。
- `src/viewer-selection.mjs`：点击、按键、切换器行和 follow 更新共用的选择
  reducer，包含随图层变化的 run 焦点和 Agent 工作站/任务行选择。
- `src/viewer-keymap.mjs`：归一化按键拼写和移动，定义有序的模态/全局按键表，
  映射随图层变化的 `1`–`4` 焦点键，并建模 33 行帮助视口。
- `src/scroll.mjs`：把按键映射为滚动意图，计算滚动条尺寸，并应用指数缓动。
- `src/mouse.mjs`：解析 SGR 与 X10 鼠标报文。
- `src/view-state.mjs`：加载/保存 `.view.json` sidecar（折叠节点、可选 `viewLayer`、
  校验旧字段 `graphPerspective`），维护 112 列断点，并建模 run、任务和切换器选择。
- `src/commands.mjs`：列出 18 个本地化命令面板条目，含 `view-task` / `view-agent` 图层切换。
- `src/cockpit.mjs`：保存渲染器与 viewer 共用的失败、阻塞、关键节点分类规则，
  以及图谱过滤、聚焦子图和节点步进。

**性能与内存**

- `src/bounded-cache.mjs`：会话级状态共用的有界 LRU 缓存与去重集合，容量精确，
  并记录淘汰计数。
- `src/derived-cache.mjs`：按快照、run 或任务身份记忆化逐帧纯派生结果（导航任务、
  关联 id、run 统计、进度计数、run 汇总，以及主体解析缓存与计数），快照被替换后
  条目随之回收。

**宿主与运行时**

- `src/viewer.mjs`：连接选项与依赖，绘制带图层焦点与滚动的帧，并暴露 viewer 公共 API 和 CLI。
- `src/viewer-source.mjs`：在有界校验下读取状态文件，安装文件监听，并对失效
  监听做退避重试。
- `src/viewer-runtime.mjs`：负责终端初始化与恢复、帧节奏与定时器、pager 和
  关闭顺序。
- `src/controller.mjs`：事件串行队列、快照写入、Herdr pane 生命周期。
- `src/omo.mjs`：解析 OmO agent 目录、项目键、主题和明暗外观。
- `src/config.mjs`：读取并原子保存语言与主题，解析过期阈值。
- `src/env.mjs`：集中解析 studio 设置/路径、PAGER、agent-dir 与 PATH 查找；`NO_COLOR`、`COLORFGBG`、`COLORTERM`、`TERM`、`WT_SESSION` 等终端变量和 home 显示缩短仍由读取它们的模块处理。
- `src/herdr.mjs`：解析 herdr 二进制并封装 pane 命令。
- `src/layout.mjs`：定义安装代际目录、代际命名/解析与 `current.json` 指针路径，安装器、扩展、viewer 和 controller 共用。
- `src/session-path.mjs`：解析 `/senpi-task/` 边界，统一子会话判断、子任务 id 和会话存储根目录。
- `src/runtime.mjs`：探测 Bun 1.4+ 或 Node 24+。
- `src/storage.mjs`：读取并原子写入 JSON。
- `src/retention.mjs`：只清理超过保留期的自有快照文件。
- `src/stream-tap.mjs`：捕获子 agent 的流式活动。
- `src/todo-title.mjs`：把 run 标题匹配到 OmO TODO 事件。
- `src/diagnosis.mjs`：诊断模型、文案和可复制的证据包。
- `src/clipboard.mjs`：通过 OSC52 或 pager 复制证据，并为旧版嵌入方重新导出
  诊断与路径守卫。
- `src/safe-path.mjs`：校验绝对路径，并保证记录读取不超出可信根目录。

画面组装只有一个归属模块。它构建当前图层的布局（Agent 座舱或 DAG 侧栏/图谱/详情
外壳），绘制共享 chrome 与详情，再调用拆分出的绘制模块。对象绘制模块把节点或任务
包装成详情对象，并绘制宽屏详情正文。duty 绘制模块自己绘制紧凑的 duty 正文，复用
对象标签与失败状态辅助函数、摘要指标/警告区块和紧凑诊断卡，所以两层不会对同一个
任务给出不同说法。

viewer 只保留接线：它组装 session、input、source 和 runtime 适配器，再对外提供
命令接口与 CLI。source 适配器负责有界读取与文件监听，session 负责选择、焦点、
折叠、图层和滚动，keymap 负责模态与全局按键，runtime 负责终端与定时器。

快照只保存任务字段白名单；prompt、完整输出、完整 final response、transcript
不会写入快照；详情面板只显示有界、清理后的思考/回复摘录。

### 视图专用孤立任务 run

没有被任何 run 节点关联的根任务仍会出现在 TASKS 列表里，viewer 还会把它们
归入一个只属于当前视图的 run，id 为 `orphan:tasks`（真实 run 已占用该 id 时
依次使用 `#2`、`#3`）。该 run 追加在所有真实 run 之后，真实 run 的索引和
默认选中项不会移动。

这个 run 只存在于可见会话。viewer 先过滤隐藏项，再生成它：`viewer.snapshot`
和实际绘制的帧包含该 run，`viewer.fullSnapshot`、状态文件以及 v1/v2/v3
快照协议保持原始内容。`--once` 绘制的是可见快照，因此也会出现该分组。
没有新增 CLI 参数、持久化字段或公开 viewer 键。

选中该分组时，图谱是扁平的：每个成员一个显示节点，零条边，也没有合成的根
节点。成员和 run 统计始终使用全部成员，即使图谱只绘制前 4,096 个显示节点；
其余节点会标为省略。Agent 层的工作站名册和任务列表同样使用完整成员（包括超过
4,096 显示上限的任务），显示节点上限只影响扁平 node 图。该 run 及其切换器行使用
本地化标签 `未归属任务`（英文为 `UNATTACHED TASKS`），宽屏 TASKS 范围标为 `未归属`，
并列出全部成员，而不只是已绘制的节点。

图谱节点获得焦点时显示对应任务的详情，但该分组从不拥有任务。焦点移到 RUNS
或 CELLS 后，TASKS 选择仍保持未关联（`no node`）；该分组禁止折叠，也不会把
`orphan:tasks` 的折叠键写进视图 sidecar。隐藏已结束项时不会写入虚拟 run id，
分组会根据仍可见的成员任务重建。没有可见孤立任务时，会话快照就是原始快照，
帧保持不变。

## 性能

`bun run bench` 针对四组确定性 fixture 运行基准测试：

| fixture | 节点 / 边 | 预算 |
| --- | --- | --- |
| `demo` | 仓库内置演示快照 | warm 帧 <= 8 ms |
| `100/185` | 100 / 185 | 布局 <= 200 ms，warm 帧 <= 8 ms |
| `300/560` | 300 / 560 | warm 帧 <= 8 ms |
| `500/990` | 500 / 990 | warm 帧 <= 3 ms |

四组 fixture 的预算都是发布门槛：`scripts/bench.mjs` 比较中位数，任一行超限即
以非零状态退出。`300/560` 和 `500/990` 的 warm 上限是在原有 demo/100 预算之上新增的
视口绘制门槛；warm 帧在几何匹配时复用缓存布局。带动画的 `demo/motion` 行仅作报告：
它检查冷帧和 warm 帧像素一致，并报告连线路栅流量统计。

计时来自少量样本的中位数，机器负载会改变结果。怀疑回归前先在空闲机器上重跑；
内存探针是硬门槛，不受这条影响。

四组 fixture 之后，harness 会连续渲染 10,000 帧，并为每一帧换一个新的快照标识，
迫使按快照缓存的路径不断失效。每 1,000 帧强制回收一次后再采样堆内存，保留增长
必须不超过 4 MB。探针同时检查文本、主题、对象解析、连线路栅和任务存储缓存的
容量上限。Agent 工作站场景和完整成员任务行按 run 身份在 WeakMap 中记忆化，viewer
最多保留一份图谱布局和一份连线路栅，因此 run/图层切换不会残留旧几何。

### 帧节奏

演示引擎每帧都会生成新的世界，但 viewer 每秒最多接收 10 次演示快照。动画仍按
帧时钟播放，完整归一化不会以 60 Hz 运行。

viewer 默认 60 fps（`--fps` 可设为 2 到 120），只在画面可能变化时请求满帧：
有运行中的 run 或任务、正在滚动（含 AGENTS 与 AGENT TASKS），或处于 demo 模式。
过期快照会空闲，安静的任务列表也一样。窄屏 duty/Agent 布局空闲时为 1 fps；宽屏
investigation 布局（两层，112 列及以上）空闲时最多请求 24 fps，让环境动画保持
顺滑；pager 打开或使用 `--no-motion` 时保持 1 fps 空闲 tick。输入和状态变化会
立即重绘，不必等待空闲 tick。

上一帧的渲染耗时也会限制下一帧的请求频率：40 ms 及以上降到 10 fps，25 ms 降到
15 fps，12 ms 降到 30 fps，否则使用偏好值。两帧间隔不会小于 8 ms。

### 图谱上限与标记

图谱有硬上限，避免单个超大快照拖住帧循环。

- 布局高度上限为 4,096 行。超出上限的节点不会被绘制，并逐个计入隐藏数量。
- 每条边的走线预算为 `max(5,000, 1,000,000 / 边数)` 个状态。预算耗尽的边回退为
  确定性的短接线。
- 这两种损失都会显示，不会静默截断。图谱面板的标记会给出数量：

| 标记 | 含义 |
| --- | --- |
| `⚠ 已达上限 · 隐藏 N` | 布局行数上限导致 N 个节点未绘制 |
| `⚠ N 条回退连线` | 搜索预算耗尽后，N 条边改用回退短接线 |
| `⚠ N 条未路由连线` | N 条 agent 交接连线无法布线 |
| `⚠ 隐藏 N 个工作站` | N 个 agent 工作站被工作站上限省略 |
| `⚠ 丢弃 N` | 归一化快照时丢弃了 N 条无效、重复或状态未知的记录 |

多个标记会用 ` · ` 连接，可以同时出现。AGENTS 工作区徽标还会报告虚拟孤立节点/省略/
隐藏计数以及工作站/任务/交接汇总。运行汇总仍显示 `seen/total`，因此被截断的图谱
不会被当成完整 workflow。

## 开发与验证

```bash
bun test            # 运行完整行为测试套件
bun run build       # 语法检查 + 组装 dist/
bun run check       # test + build
```

测试覆盖：快照规范化、拓扑分层、演示时间轴、112/120/140/160/111/90/70/54 列响应式
渲染与 tiny/duty/wide 断点、ANSI/no-color 与主题透明输出、视图偏好与 `viewLayer` sidecar
持久化及旧字段 `graphPerspective` 兼容、中英文文案一致性、随图层变化的帮助/命令面板/
footer 文案、语言配置持久化、设置菜单、连线拐角与绕行障碍、共享连线通道、平滑滚动缓动、
复杂 Goldbach 演示用例、Agent 座舱/布局/任务列表/交互覆盖、历史 run 与跨图层选择同步、
真实 viewer/headless/PTY 两层集成测试、内存上限与帧缓存容量，以及 pane 复用与失败处理。

## 限制

- 依赖 OmO/Senpi 内部事件与任务存储契约，未来版本可能变化。
- viewer 优先使用 Bun 1.4+，找不到时回退到 Node.js 24+；不会用编译后的
  OmO/Bun 二进制当解释器。
- 演示数据完全合成，不执行真实 agent 或 workflow。
- Agent 任务列表只反映所选 run 的工作站名册；没有跨快照的 run 归档。

## 许可证

MIT。
