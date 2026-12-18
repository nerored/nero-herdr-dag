# Herdr DAG Studio — 设计与实施计划

## 1. 产品定位

`herdr-dag-studio` 是一个面向 OmO workflow 的 **Herdr 侧栏 TUI**，参考
`jc01rho/omo-herdr-dag` 的“扩展采集 + 独立 viewer 读快照”架构，但重写展示层：

- 默认 Agent 图层 + 整帧 `w` 切换：任意宽度默认打开 Agent 层；按 `w`（或命令面板
  `view-task` / `view-agent`）把整个画面切到 DAG 图谱层再切回，保留 run、规范节点/
  任务身份、过滤、跟随、详情对象和各层焦点/滚动。图层按会话保存在 `.view.json`
  sidecar 的可选 `viewLayer`；旧 `graphPerspective` 只校验、保留并忽略。
- Agent 宽屏三栏座舱（≥112 列）：左侧历史 RUNS 轨道、中间 AGENTS 工作站工作区
  （网格、颜文字、任务监视器、交接连线、选择/折叠/过滤/聚焦/跟随）、右侧检查器
  上方 AGENT TASKS、下方 DETAILS。选中工作站显示其完整任务列表（全部成员、未分配、
  超过 4,096 显示上限的虚拟孤立成员、无 `taskId` 节点、重复 `taskId` 按节点区分；
  状态/诚实百分比/进度/活动/结果/错误/遥测/依赖/子任务；行选择更新规范身份与详情；
  过滤/折叠/taskScope/completedCollapsed 不删行，不匹配标 `~`）。
- Agent 窄屏堆叠（<112 列）：单行 RUNS 条、紧凑 AGENTS 名册、两行富文本 AGENT TASKS、
  紧凑 DETAILS；正文 h<16 回退仅详情紧凑正文；焦点键 `1 运行 · 2 代理 · 3 任务 · 4 详情`。
- DAG 图层：宽屏沿用侧栏（RUNS+TASKS）/任务卡图谱/详情三栏，只画任务卡（旧标签和
  图内 agent 视图已退役）；窄屏 duty 为 RUNS/CELLS/可选孤立 TASKS/主体详情，焦点键
  `1 运行 · 2 节点 · 3 详情 · 4 任务`。
- 历史 run：实时、checkpoint 恢复和视图专用未归属分组（末位）都可通过 RUNS、`←/→`、
  查找器、`x/X/u` 访问；点击 run 打开运行汇总并刷新工作站/名册/任务列表/详情，两层可
  往返；不跨快照归档。
- 持续动画：运行呼吸色、spinner、连线字形微光重着色（无圆点）、整条进度条单格
  `▓` 扫描、选中态重线彩虹环与窄屏选中代理行 7 彩流光背景（仅运行/等待代理：运行较快、等待较慢且保持全速动画帧率顺滑；停止代理沿用原选中背景）、footer 状态提示、平滑滚动（无过冲）。
- 更完整的细节：耗时、token、轮次、工具调用、重试、活动阶段、
  模型思考/回复摘录、最近日志（详细模式）、依赖、子任务、错误、运行级统计。
- 自适应布局：宽屏 investigation 布局；窄屏或紧凑 pane 使用 Agent 堆叠或 DAG duty
  断点，不横向溢出；`S` 在 112 列及以上生效。
- 演示模式：无需 OmO/Herdr，直接在当前终端用确定性假数据渲染并持续演化。
- 中英文界面：footer 右侧的 `⚙ 设置` 打开设置菜单，语言选择持久化到
  `~/.config/nero-herdr-dag/config.json`。
- 兼容参考插件的 v1 和 v2 快照；自己的扩展写出 v3 快照。

产品名：**Herdr DAG Studio**  
包名：`herdr-dag-studio`  
命令：`dag-studio`  
OmO 扩展入口：源码为 `extension.mjs`，安装后为 `<agent-dir>/extensions/omo-herdr-dag-studio.js`

## 2. 设计原则

1. **展示层与采集层解耦**：viewer 只读快照，扩展只写快照。
2. **整帧图层而非同屏挤压**：Agent 为默认层，`w` 整帧切换到 DAG；两层共享规范
   run/节点/任务身份、过滤、聚焦、跟随、折叠、滚动与详情，并分别保存图层焦点与
   滚动位置。
3. **动画服务于状态理解**：只让运行中、最近变化、选中目标动；
   在设置中关闭动画（或使用 `--no-motion`）后信息仍然完整。
4. **细节不打断总览**：主区域（Agent 座舱或 DAG 画布）始终可见，详情面板按选中项
   切换；选中 run 时清晰显示运行汇总。
5. **真实优先**：任务列表使用完整成员，不因过滤/折叠/范围丢弃行；百分比/进度诚实
   显示未知 `—`；终止状态行绝不声称实时活动；只展示记录到的 agent/model 等证据，
   不虚构角色或可用性。
6. **窄终端先保信息**：紧凑名册、两行任务行、正文不足 16 行回退详情，不横向溢出。
7. **确定性**：假数据由时间函数和固定种子生成，任意时刻可复现。
8. **零运行时依赖**：只用 Node.js 内置模块。
9. **安全**：所有外部文本清理 ANSI/控制字符；不落盘 prompt、完整输出、完整回复或 transcript；只为详情面板保留有界、清理后的思考/回复摘录。
10. **注释语言**：公共标识符与 API 注释保留英文；复杂不变量、状态机、缓存/上限规则和 why 注释用简明中文说明，不逐行翻译。

## 3. 界面布局

宽屏 Agent 层（≥112 列，示意图）：

```text
╭─ DAG STUDIO ────────────────────────────────────────────────────────────────────────────────╮
│ integration review › build-api › st_api · RUNNING · 2/9 done · 3 running                   │
╰─────────────────────────────────────────────────────────────────────────────────────────────╯
╭─ RUNS 3 ──────────╮ ╭─ AGENTS ─────────────────────────────── 8 · 9 · 10 ─╮ ╭─ AGENT TASKS · @forge ───────── 2 ─╮
│▸ ● integration …   │ │ ╔═(๑•̀ω•́๑)   @forge═════╗  ╭─(・ω・)  @review…───╮ │ │ ▸  ⠋ build the HTTP API         27% │
│  ███── 35% · 2/9   │ │ ║▶ ● 运行中 2 个任务     ║  │  ○ 待处理 1 个任务   │ │ │   ████████░░░░ Running 1/3          │
│  ○ docs polish     │ │ ║⌂ atlas-code            ║  │⌂ agent not recorded │ │ │   ✎ editing routes                  │
│  ████████ 100%     │ │ ║现在 ⠋ build-api    27% ║  │wait ○ test-suite 0% │ │ │   acme/atlas-code · 5064/1217 tok…  │
│  × release audit   │ │ ║███████░░░░░░░░░░░░░░░░║  │░░░░░░░░░░░░░░░░░░░░░│ │ │   ←1 →2 · 0/3 subtasks              │
│                    │ │ ╚═══════════════════════╝  ╰─────────────────────╯ │ │   ✓ Create the package skeleton 100%│
│                    │ │               ▼                      ▼              │ ╰─────────────────────────────────────╯
│                    │ │               └──────────────────────┘              │ ╭─ NODE · build-api ─────── Running ──╮
│                    │ │                                                     │ │ ● RUNNING 00:02:20 attempt 1        │
│                    │ │  8 tasks · 10 handoffs  ·  workspace footer         │ │ build the HTTP API                  │
│                    │ │                                                     │ │ forge · acme/atlas-code · st_api    │
│                    │ │                                                     │ │ ███████████░░░░░░ 27%               │
│                    │ │                                                     │ │ METRICS / ACTIVITY / CONNECTIONS…   │
╰────────────────────╯ ╰─────────────────────────────────────────────────────╯ ╰─────────────────────────────────────╯
────────────────────────────────────────────────────────────────────────────────────────────────────
 ●run ✓done ×fail ◌wait ? Help m select x clear  n/N agents · Tab next · Space fold · w layer ● FOLLOW ON 60fps ⚙ SETTINGS
```

### 布局断点

- `width >= 112`：宽屏 investigation 布局。
  - Agent 层：左侧 RUNS 轨道宽 `clamp(round(W*0.18), 20, 28)`；右侧检查器宽
    `clamp(round(W*0.34), 38, 50)`；中间 AGENTS 占剩余宽度（1 列间隔）；检查器内
    AGENT TASKS 高 `clamp(round(body.h*0.44), 9, 18)`，其余为 DETAILS。`S` 隐藏/
    恢复左侧 RUNS 轨道，AGENTS 自动扩展。
  - DAG 层：侧栏宽 `clamp(round(W*0.22), 26, 34)`，详情宽
    `clamp(round(W*0.30), 34, 44)`，中间为 GRAPH；`S` 隐藏/恢复侧栏。
- `width < 112`：窄屏单列布局。
  - Agent 层：`body.h >= 16` 时依次堆叠 RUNS（高约 16%，3–5 行）、AGENTS、AGENT
    TASKS、DETAILS（高约 28%，4–12 行），剩余高度在 AGENTS 与 AGENT TASKS 之间分配，
    AGENT TASKS 至少 4 行；`body.h < 16` 时进入 tiny 回退，只绘制紧凑详情正文。
  - DAG 层：duty 布局依次为 RUNS、CELLS、可选 TASKS（仅当存在无 run 关联的孤立任务，
    或没有任何 run 时绘制）和主体详情面板；详情视口 ≤6 行时使用四行紧凑正文。
  - Agent 焦点键 `1 运行 · 2 代理 · 3 任务 · 4 详情`；DAG 焦点键
    `1 运行 · 2 节点 · 3 详情 · 4 任务`（宽屏 DAG 下映射到实际绘制的侧栏任务、图谱、
    详情和任务区域）。
- `--pane` 启动时优先紧凑；pane 变宽/全屏后自动恢复宽屏布局；仍可用 `S` 手动切换。
- controller 通过 `herdr split --pane <parentPane> --direction right --ratio 0.6666666666666666 --cwd <cwd> --no-focus` 打开 pane（`ratio = 2 / 3`，包装层实际执行 `herdr pane split ...`；ratio 是原 pane 的占比）。

### 面板

1. **Header**：渐变标题、当前 run 面包屑、状态徽章、LIVE 脉搏点、时钟、会话短 ID。
2. **Agent 层**：
   - **RUNS 轨道/条**：宽屏两行条目（状态图标、run 名、迷你进度条、百分比、完成/总数）；
     窄屏单行条目（状态图标、run 名、百分比或运行中数量、虚拟组徽标）。点击 RUNS 行
     打开运行汇总并清空工作站/任务对象；`←/→` 切换 run（汇总已打开时保持汇总，否则
     选择该 run 的节点对象）。
   - **AGENTS 工作区/名册**：宽屏绘制循环安全工作站网格，每个精确记录到的 agent 名称
     为一个工作站，含确定性铭牌、按聚合状态驱动的中文/Tieba-QQ 动态颜文字（9 列紧凑/
     14 列完整固定宽度）、具体任务监视器（`现在`/`最近`/`等待`/`已见`、状态图标、标签、
     百分比、进度、活动/错误）、任务数、`+N` 次要任务条和定向交接连线（有序对去重、
     保留反向、站内边计数、回退/未布线/隐藏工作站计数）；缺失/空白 agent 归入唯一
     “未分配”工作站。窄屏名册使用单行工作站条目（颜文字、`@agent`、聚合状态、任务数、
     主任务标签、状态图标与百分比；72 列及以上用 14 列完整颜文字，以下用 9 列紧凑档）。
     宽屏工作站支持折叠（仅当前会话；窄屏名册不读取折叠状态，始终显示全部工作站）；
     两种宽度都保留过滤（不匹配标 `~`）、选择、聚焦、跟随和滚动。
   - **AGENT TASKS 检查器**：标题 `AGENT TASKS · @agent` 与行数徽标；无选中工作站或运行
     汇总时显示空提示。成员来自完整工作站名册（含多任务、未分配、超过 4,096 显示上限
     的虚拟孤立成员、无 `taskId` 节点，以及按节点区分的重复 `taskId`），运行中优先再按
     标签/键排序。宽屏每行 3/4/5 行（内容宽 <28 / ≥28 / ≥40 列）：标签、诚实百分比或
     `—`、进度条、状态图标/标签、状态相关活动/结果/错误；4 行起增加 model、记录到的
     token/轮次/工具/非零重试/sparkline；5 行起增加依赖入出计数和子任务完成/总数证据。
     窄屏固定两行，第二行含状态、进度条、活动/结果与紧凑遥测（token、轮次、工具、非零
     重试、子任务数、依赖计数）。选中行 `▸` 高亮并滚动显露；点击/选择更新规范节点/任务
     身份与详情；过滤/折叠/taskScope/completedCollapsed 不删除行，不匹配保留并标 `~`；
     鼠标点击只接受当前帧精确命中。
   - **DETAILS**：共享详情正文，含状态、耗时、agent/model、进度条、token 输入输出、
     轮次、工具调用、重试、活动阶段、模型思考/回复摘录、token 速率 sparkline、前驱/后继、
     子任务、错误；选中 run 时，宽屏和较高窄屏 duty 正文显示运行汇总（token、成本、
     缓存命中、墙钟/忙碌时长、关键路径、并行度与证据覆盖度；≤6 行紧凑正文省略该区块）；
     被委派或计划任务显示任务契约；窄屏/tiny 使用紧凑 duty 正文并保留诊断卡。
3. **DAG 层**：
   - 宽屏 **NAVIGATION** 侧栏（RUNS 与 TASKS；`t` 在运行/全部范围切换，`T` 折叠已完成
     任务，`S` 开关侧栏），中间 **GRAPH** 只绘制任务卡（卡片宽 ≥22 列 7 行，<22 列
     5 行，折叠 3 行）。7 行完整卡含状态图标/边框/文字、百分比与进度或 `—`、全部
     状态的活动/结果、agent/model、token/轮次/工具/重试、sparkline 与子任务证据；
     5 行卡保留状态、进度与活动/结果；折叠 3 行卡只保留标题/状态与百分比；右侧
     **DETAILS**。
   - 窄屏 duty：**RUNS**（单行）、**CELLS**（当前 run 节点单行）、可选孤立 **TASKS**
     和主体详情（标题 `TASK · id` / `CURRENT NODE · label` / `RUN · name`）。
4. **Footer**：左侧图例、可点击的 `? 帮助`、`m` 选区、`x` 清除、随图层/焦点变化的提示
   （末尾为 `w 界面`，英文 `w layer`），右侧跟随状态与 fps，最右侧 `⚙ 设置` 入口；
   session 显示在 header，不在 footer。
5. **Footer 状态提示**：状态变化显示在 footer 右侧 5 秒；`?` 帮助仍为覆盖层。

### 图层、交互与持久化

- **默认 Agent 与整帧切换**：任意宽度默认 Agent 层；`w` 或命令面板 `view-task` /
  `view-agent` 整帧切换 Agent / DAG。切换保留 run、规范节点/任务身份、过滤、跟随、
  详情对象和各层焦点/滚动；详情拥有焦点时仍保持 `details`。旧图边框标签和图内 agent
  视图不再渲染。
- **选中工作站任务列表**：点击工作站（其显示/主成员）、键盘/循环、Tab、`n`/`N` 和
  查找器选择都会更新选中工作站，AGENT TASKS 始终列出该工作站完整成员；重复 task id
  保持节点作用域，仅节点行选择节点并清除任务对象，虚拟上限外任务行选择未关联任务；
  行选择同步规范身份、详情对象与滚动显露。终止状态行不显示实时活动。
- **历史 run**：实时、checkpoint 恢复和虚拟未归属分组（末位）都可通过 RUNS、`←/→`、
  查找器、`x/X/u` 访问；点击 RUNS 行打开运行汇总并清空工作站/任务对象和任务列表，
  详情面板标题在两层均为 `RUN · name`，宽屏与较高窄屏 duty 正文含 `RUN SUMMARY`
  区块（≤6 行紧凑 duty 正文省略该区块）；`←/→` 切换 run 时若汇总已打开则保持汇总，
  否则选择该 run 的节点对象；`Backspace` 可从节点/任务对象返回运行汇总；历史 run
  切换刷新工作站、名册、任务列表与详情，`w` 往返保留历史 run、汇总/选择/过滤；
  固定/跟随/隐藏恢复规则保持不变；不跨快照归档。
- **DAG 层**：宽屏任务卡图谱与窄屏 duty 共享规范选择、详情、过滤、聚焦和跟随；宽屏
  DAG 节点折叠按 run 存入 sidecar，虚拟孤立节点不可折叠且旧虚拟键会被清理；Agent
  工作站折叠（宽屏工作区可见）仅当前会话有效，不写入 sidecar。
- **`viewLayer` sidecar 与旧字段**：`<state>.view.json` 为 version 1
  `{version, sessionId, expanded, viewLayer?}`；`viewLayer` 可选，取值 `"agent"` 或
  `"dag"`，缺失默认 Agent，非法值/格式错误抛出 `Invalid DAG view preferences.`（viewer
  保持 Agent 默认并 toast，不崩溃）；旧 `graphPerspective` 可选，仅接受 `"task"` 或
  `"agent"`，原样保留但不参与渲染；其他 session id 返回空状态。交互式真实状态路径的
  切换通过受跟踪的原子写入保存（包括 hydration 前切换在状态加载后补写，失败 toast）；
  demo、无 statePath、pending hydration 和 `--once` 不写 sidecar，`--once` 缺失时不创建。
- **帮助/命令/本地化**：Help 有 33 行分组条目，包含 `w`（`切换界面层（代理 / DAG 图谱）`
  / `switch UI layer (Agent / DAG graph)`）且 `1 / 2 / 3 / 4` 行随当前图层变化（Agent
  `1 运行 · 2 代理 · 3 任务 · 4 详情`；DAG `1 运行 · 2 节点 · 3 详情 · 4 任务`）；命令
  面板 18 个 id，含 `view-task`（`切换到 DAG 图谱层`）与 `view-agent`（`切换到代理视图`）；
  footer 焦点/图层提示末尾为 `w 界面`（英文 `w layer`）；中英文文案完整对齐。
- **不新增范围**：无 CLI/配置参数或依赖新增，不改变生产者/快照格式。

## 4. 动画系统

交互终端只在有活动动画（运行中任务、滚动、demo）时按 60 fps 刷新；宽屏 investigation 布局（两层，≥112 列）空闲时使用 24 fps 下限。帧耗上限（≥40 ms 降到 10 fps、≥25 ms 降到 15 fps、≥12 ms 降到 30 fps）、更低的 `--fps`、已保存/断开/过期快照、pager 和 `--no-motion` 都会限制该下限，窄屏 duty/Agent 布局空闲时为 1 fps，pager 暂停帧循环；输入/状态变化立即请求一帧。`--fps N` 可在 2-120 之间设置偏好帧率（实际帧率受终端刷新率、帧耗上限与终端尺寸影响）；所有动画由 `now` 推导，不依赖帧计数累积。AGENTS 和 AGENT TASKS 的滚动同样触发活动帧率。

| 动画 | 实现 |
| --- | --- |
| 运行 spinner | 10 帧 braille 循环（每帧 90ms） |
| 运行呼吸 | 边框/状态色在基色与亮色间正弦插值（仅运行中且开启动画时） |
| 边流动 | 连线字形重着色（无圆点标记）：11 格 raised-cosine 微光带每 2 秒沿 Manhattan 走线扫过带 10 格 padding 的路径 |
| 进度微光 | 整条进度条上单格 `▓` 每 180ms 循环扫描，仅当 0 < percent < 100 且开启动画 |
| 选中态 | 工作站为加粗重线 7 彩单线彩虹环；窄屏选中代理行背景仅为运行中/等待中代理铺沿整行流动的 7 彩彩虹（运行中 1000ms、等待中 3200ms 一个周期，等待态保持全速动画帧率以避免掉帧；停止代理沿用原来的扁平 `selection` 背景）；选中任务行为 `selection` 背景；统一运动门控下冻结于静态彩虹 |
| 状态变化 | footer 状态提示（5s 后消失）；无节点边框 flash 实现 |
| 平滑滚动 | 基于时间常数的指数缓动，无过冲；`↑↓` 一行；PageUp/PageDown 与鼠标滚轮使用同一分区步长：图谱和 AGENTS 工作区为视口高度减 4 行，其他区域为半个视口 |
| 时钟 | 每秒更新 |
| LIVE 点 | 颜色脉冲周期约 4.4s（`pulse(good, time / 700, 0.4)`） |
| 工作站颜文字 | 固定 9/14 列显示宽度，按聚合状态选择中文/Tieba-QQ 帧表（running 360ms，failed 340ms，completed 480ms，waiting/blocked 600ms），帧切换不移动边框 |
| 状态提示 | 显示在 footer 右侧，5s 后消失，不覆盖面板内容 |

在设置菜单关闭 Animation（或使用 `--no-motion`）后保留静态状态图标与完整信息。图谱动画与工作站颜文字共用统一运动门控：`ui.motion !== false`、快照处于活跃状态且未过期时播放；`--no-motion`、已保存、断开或过期快照冻结在首帧。controller 运行期间每半个 STALE 阈值（至少 250ms，默认 30s）写一次在线快照心跳，使长时间无新事件的活跃会话不会被误判过期而冻结动画；controller 停止或卡死后仍按阈值转为过期。

## 5. 假数据场景

`src/demo.mjs` 提供确定性的 `DemoEngine`，周期 160 秒，时间轴如下：

| 节点 | 开始 | 时长 | 依赖 |
| --- | --- | --- | --- |
| intake | 0 | 6s | — |
| scaffold | 6 | 12s | intake |
| api | 18 | 52s | scaffold |
| ui | 18 | 57s | scaffold |
| security | 18 | 22s | scaffold |
| tests | 70 | 18s | api |
| docs | 75 | 23s | api, ui |
| gate | 98 | 20s | tests, security, docs |
| release | 118 | 20s | gate |
| 完成保持 | 138 | 22s | — |

状态由绝对时间推导：未到开始时间且依赖未完成 = `blocked`，
依赖完成但未开始 = `pending`，区间内 = `running`，超过 = `completed`。
运行中节点进度、token、轮次、工具数、活动文本随时间增长。
周期末尾全部完成，随后重置并产生一组 toast。

另外两条非 Goldbach 静态 run 提供已完成/失败样本（Goldbach run 见下节）：

- `docs polish`：4 节点全部完成。
- `release audit`：5 节点，一个 `failed`（含错误），一个 `cancelled`。

非 Goldbach 独立任务（4 个）：

- `refresh dependency index`：running，35% 起，循环。
- `cleanup stale branches`：completed。
- `probe GPU runner`：pending。
- `Replay flaky history test`：paused，1 次重试。

子任务：`build-api` 下挂 lint / typecheck / unit tests，`test-coverage` 下挂 unit suite / coverage report，`write-docs` 下挂 spellcheck docs，Goldbach 任务共 25 个子任务；状态随父进度变化。

`bun run demo` 直接进入演示；`bun run make-demo` 写出
`demo/snapshot.json` 供静态检查。

### Goldbach 证明尝试

默认 demo 还包含一个静态的 `run_goldbach`（`Goldbach proof attempt`）用例：
15 个节点、16 条边、21 个 Goldbach 主题任务（15 个关联节点 + 6 个独立任务）和
25 个子任务。节点覆盖命题形式化、素数筛、小范围穷举、4e18 有限验证、配对搜索、
Lean 形式化与 kernel 检查、反例搜索、解析例外集估计、归纳步骤、评审、证据和发布。

该 run 被标记为 `failed`：`analytic-bound` 和 `induction-step` 分别失败，
评审/证据/报告被阻塞，发布声明取消。这是复杂失败 workflow 的展示样本，
不是对哥德巴赫猜想的真实证明（该猜想仍未解决）。

Goldbach 独立任务（6 个）：`Audit prime sieve checksum`（running）、
`Benchmark pair-search shard`（running）、`Review Lean induction lemma`（failed）、
`Rebuild Goldbach corpus`（paused）、`Package Goldbach evidence`（pending）、
`Write Goldbach proof appendix`（completed）。加上 4 个非 Goldbach 独立任务，
演示共 10 个独立任务；子任务挂在 API、测试、文档和 Goldbach 任务上。

## 6. 快照协议 v3

```json
{
  "version": 3,
  "sessionId": "0123456789abcdef01234567",
  "mode": "live",
  "connected": true,
  "updatedAt": "2026-11-09T…",
  "provenance": {
    "origin": "controller",
    "statePath": "/home/me/.omo/agent/herdr-dag-studio/0123456789abcdef01234567.json",
    "taskStateDir": "/home/me/.omo/agent/projects/my-repo-d1641f7e/senpi-task",
    "capturedAt": "2026-11-09T…",
    "view": "watch"
  },
  "sources": [{
    "id": "agent-project-1234abcd",
    "label": "host store",
    "origin": "agent-project",
    "root": "/home/me/.omo/agent/projects/my-repo-d1641f7e/senpi-task",
    "status": "ok",
    "tasks": {"files": 12, "accepted": 12, "foreign": 0, "invalid": 0},
    "runs": {"files": 4, "accepted": 4, "foreign": 0, "invalid": 0},
    "scannedAt": "2026-11-09T…"
  }],
  "runs": [{
    "id": "run_integration",
    "name": "integration review",
    "status": "running",
    "createdAt": "…",
    "updatedAt": "…",
    "nodes": [{
      "id": "api",
      "label": "build-api",
      "state": "running",
      "attempt": 1,
      "taskId": "st_api",
      "startedAt": "…",
      "completedAt": null,
      "error": null
    }],
    "edges": [{"from": "api", "to": "tests"}]
  }],
  "tasks": [{
    "id": "st_api",
    "description": "Build the API layer",
    "agent": "forge",
    "model": "acme/atlas-code",
    "status": "running",
    "progress": "editing src/api/routes.ts",
    "percent": 72,
    "tokensIn": 12400,
    "tokensOut": 3100,
    "tokenRate": [12, 18, 24, 31, 26],
    "turns": 8,
    "toolCalls": 21,
    "retries": 0,
    "startedAt": "…",
    "completedAt": null,
    "activity": {"phase": "text", "text": "…", "since": 0, "lastAt": 0},
    "thinking": "bounded reasoning excerpt…",
    "reply": "bounded reply excerpt…",
    "logs": ["…"],
    "children": [{"id": "st_lint", "description": "lint", "status": "completed"}]
  }]
}
```

viewer 同时接受参考插件的 v1 和 v2：缺省字段由 `model.normalizeSnapshot()` 补齐。

`mode` 为 `live`（连接的 controller 快照）、`saved`（断开连接的捕获）或 `demo`（内置演示）。`provenance` 记录来源（`controller`、`demo-engine`、`legacy-snapshot` 或 `viewer-placeholder`）、状态文件、任务存储根目录、采集时间和查看方式（`watch` 或 `once`）。`sources` 列出 controller 扫描的任务和 checkpoint 存储，以及各存储的计数、扫描时间和错误。

两个内置生产者写入的字段不同，viewer 必须容忍缺省：

| 字段 | controller (`src/controller.mjs`) | demo (`src/demo.mjs`) |
| --- | --- | --- |
| `updatedAt` | 每次保存写入的 ISO 时间 | 不写 |
| `language` | 不写，viewer 按 `en` 处理 | 固定写 `en` |
| `generatedAt` | 不写，viewer 回退到 `updatedAt`（与 `provenance.capturedAt` 是同一个保存时钟） | 与 `provenance.capturedAt` 同源的引擎时钟 |
| `sources` | 写扫描计数 | 不写 |
| `demo` / `provenance.demo` | 不写 | 写 `cycle`、`phase`、`cycleMs` |
| `provenance.statePath` / `provenance.taskStateDir` | 写 | 不写 |

viewer 解析 `generatedAt` 的顺序是：`generatedAt`、`updatedAt`、`generated_at`、`provenance.capturedAt`，最后只在已连接的 live 快照上取当前时间。viewer 会根据记录推导每个字段的来源（`recorded`、`derived`、`simulated`、`unavailable` 或 `unknown`）。

### 视图偏好 sidecar

每个会话的图层选择保存在状态文件旁的 `<state>.view.json` sidecar（version 1）中，与 DAG
折叠偏好共用同一文件，形状为 `{version: 1, sessionId, expanded, viewLayer?}`。
`viewLayer` 为可选字段，取值 `"agent"` 或 `"dag"`；缺失时打开 Agent 层，非法值或格式
错误的 sidecar 抛出 `Invalid DAG view preferences.`（viewer 保持 Agent 默认并显示 toast，
不崩溃）。旧字段 `graphPerspective` 为可选，取值只能是 `"task"` 或 `"agent"`，仅做
校验并在重写时原样保留，viewer 忽略该字段而不参与渲染；其他 `sessionId` 的 sidecar 返回
空状态。交互式真实状态路径的图层切换通过受跟踪的原子写入保存（hydration 前切换会在匹配
状态加载后补写，写入失败 toast）；demo、无 `statePath`、pending hydration 与 `--once` 不写
sidecar，`--once` 缺失时也不创建。工作站折叠（宽屏 AGENTS 工作区可见）只保存在当前
viewer 会话中，不写入 sidecar；DAG 节点折叠写入 `expanded`（JSON `[runId,nodeId]` 键，
虚拟 run 的旧折叠键会被清理）。
它不是快照协议字段：v1/v2/v3 快照、生产者写入字段和 CLI/配置参数均不改变。

### 视图专用孤立任务 run

`src/orphan-run.mjs` 在会话可见快照边界生成一个只用于显示的 run，id 为
`orphan:tasks`（与真实 run 冲突时追加 `#2`、`#3`），并排在所有真实 run 之后。
它收集没有被任何可见 run 节点关联的根任务；隐藏项先过滤，真实 run 的索引和
默认选择不变。

边界固定为两层：`viewer.snapshot` 和绘制帧包含该 run，`viewer.fullSnapshot`、
状态文件、v1/v2/v3 快照、CLI 参数与公开 viewer 键保持原样。`--once` 与 `--pane`
使用同一份可见快照，因此输出包含该分组。没有可见孤立任务时，可见快照与原始
快照是同一个对象，帧与直接渲染一致。

该 run 的图谱是扁平且零边的：每个成员一个显示节点，节点 id 等于任务 id，状态
取自任务状态，证据从任务继承，绝不生成合成根节点或依赖边。显示节点上限为
4,096；完整成员、`memberTaskIds`、统计和 TASKS 范围不受上限影响，溢出数量通过
`omittedNodes` 单独报告。Agent 层的工作站名册和所选工作站任务列表同样使用完整
成员（包括超过 4,096 显示上限的任务），显示节点上限只影响扁平 node 图。run 名称、
徽标、切换器行和 TASKS 范围都使用本地化文案（英文 `UNATTACHED TASKS` / `unattached`，
中文 `未归属任务` / `未归属`）。

选择该 run 会显示 run 概览和扁平图；点击显示节点只把该节点作为查看对象，不会
让任务变成已关联。TASKS 选择保持未关联（`no node`），即使焦点移到 RUNS 或
CELLS。虚拟节点不可折叠，恢复视图时也会丢弃该 run id 的旧折叠键；清除和隐藏
只作用于成员任务，不写入虚拟 run id。

演示数据的原始快照仍为 4 个 run；运行中的 demo 在可见快照末尾增加未归属分组。

## 7. 模块地图

```text
bin/dag-studio.mjs        CLI: demo / view / install / uninstall / --help / --version（-h、-v 为别名）
extension.mjs             OmO 生命周期、事件订阅、/dag-studio
src/model.mjs             快照 v1/v2/v3 规范化、模式与字段来源、运行排序、拓扑分层
src/orphan-run.mjs        可见根孤立任务的视图专用 run 投影（追加末位、扁平零边、显示上限、纯虚拟节点投影）
src/graph-scene.mjs       循环安全 agent 工作站场景、完整名册、按 run/工作站 WeakMap 记忆化的完整任务行与选择过滤覆盖层
src/normalize.mjs         宿主值原语（文本、数字、整数、ISO 时间、字节长度、已定义字段）
src/evidence.mjs          任务/运行证据字段的统一规范化（回复、错误、重试、turn、run_stats）
src/task-data.mjs         任务存储读取、合并、父子关系（自动发现含带标记项目存储、会话存储、宿主项目存储，以及仅在记录 `parent_session_id` 匹配当前会话时启用的 legacy `<agent-dir>/senpi-task`）
src/dir-watch.mjs         惰性创建目录的监听封装：跟随祖先创建、重新挂载、失效退避重试
src/run-summary.mjs       运行级聚合（token/成本/缓存/时长/关键路径/并行度）
src/demo.mjs              周期性假数据引擎
src/limits.mjs            共享数值上限（4 MiB 记录读取、64 MiB 状态读取、8 文件扫描批次、快照基数限制）
src/records.mjs           记录文件的有界读取、条目元数据与相对显示路径
src/viewer-snapshot.mjs   状态文件有界读取、快照上限校验、读取失败占位与证据、会话标识
src/text.mjs              grapheme、宽字符、fit/fitTail/wrap
src/theme.mjs             调色板、truecolor/256 色、颜色插值、`COLORFGBG` 明暗外观、`TERM`/`COLORTERM`/`WT_SESSION` truecolor 探测
src/canvas.mjs            单元格画布、边框、裁剪、ANSI 输出
src/frame-primitives.mjs  单帧单元格缓冲、面板/药丸/滚动条/详情行与指标格式化
src/graph-cells.mjs       宽度安全的任务/工作站单元、卡片字段行与状态驱动颜文字（只依赖 data/theme/text/i18n 中立叶子）
src/graph.mjs             任务卡与循环安全工作站网格布局、定向交接连线与连线微光重着色动画边
src/i18n.mjs              英文/中文文案表（图层、Agent 座舱、任务列表、帮助、footer）与插值
src/render.mjs            组装当前图层（Agent 座舱或 DAG 侧栏/图谱/详情）、共享 chrome 与详情，导出 renderApp
src/render-agent.mjs      宽屏 RUNS 轨道/AGENTS 工作站画布/AGENT TASKS 检查器与窄屏 RUNS/AGENTS/任务列表堆叠
src/render-view.mjs       纯视图辅助：图层与响应式布局几何（含 Agent 座舱/名册/历史/任务行）、共享图谱视口编排、列表/指针命中、新鲜度标签、选择与记录解析、导航再导出（主体解析缓存/计数归 derived-cache）
src/render-panels.mjs     共享进度块与空状态/来源健康/来源面板
src/render-chrome.mjs     header 品牌/面包屑/状态与随图层/焦点变化的 footer 图例/提示/设置入口
src/render-duty.mjs       窄屏 DAG RUNS/CELLS/DUTY 界面（含可选孤立 TASKS）与窄屏 Agent/tiny Agent/DAG 窄屏 duty 共用的紧凑 duty 正文（展开布局改用共享详情绘制）
src/render-subject.mjs    节点/任务对象构建与宽屏详情正文
src/render-summary.mjs    指标卡、run 摘要与警告
src/render-diagnosis.mjs  诊断卡、错误来源与完整原因
src/render-overlays.mjs   命令面板、切换器、tour、随图层变化的帮助、设置浮层与点击区域失效
src/view-model.mjs        编排与渲染器接缝：快照/UI 状态/上一帧、选择/随图层焦点/折叠/滚动/Agent 工作站任务转换/指针
src/viewer-session.mjs    快照生命周期、状态迁移、选择/导航命令、图层切换/hydration 与受跟踪 .view.json 写入、单条目图谱布局缓存、分层 UI 字段和滚动状态
src/viewer-input.mjs      按键/鼠标/模态分发与指针命中解析（run/工作站/代理任务/节点/任务）
src/viewer-selection.mjs  点击、按键、切换器行和 follow 共用的选择 reducer（含随图层 run 焦点与 Agent 工作站/任务行选择）
src/viewer-keymap.mjs     按键拼写与移动归一化、有序的模态/全局按键表、随图层的 1-4 焦点键、33 行帮助视口
src/scroll.mjs            滚动意图、区域命中、滚动条几何与指数缓动
src/mouse.mjs             SGR/X10 鼠标事件解析
src/view-state.mjs        .view.json sidecar 加载/保存（折叠、可选 viewLayer、校验旧 graphPerspective）、112 列断点、切换器选择
src/commands.mjs          18 个本地化命令面板条目（含 view-task/view-agent 图层切换）、标签与查询过滤
src/cockpit.mjs           图谱过滤、过滤计数、聚焦子图与节点步进、失败/阻塞分类
src/bounded-cache.mjs     有界 LRU 缓存与去重集合，达到上限时淘汰最久未用项
src/derived-cache.mjs     按快照/run/task 身份记忆化逐帧派生（navTasks、linked ids、runStats、progress counts、runSummary、主体解析缓存与计数）
src/viewer.mjs            选项/依赖接线、draw/main（含图层焦点与滚动）、公共 API 与 CLI
src/viewer-source.mjs     状态文件有界读取、监听安装与退避重试
src/viewer-runtime.mjs    终端初始化/恢复、帧节奏与定时器、pager、关闭顺序
src/controller.mjs        事件串行队列、快照写入与在线心跳、pane 生命周期（split ratio = 2/3）
src/omo.mjs               OmO agent 目录、project key、主题读取，以及 `<settings-dir>/cache/terminal-theme.json` 明暗外观缓存（缺失时回退 `COLORFGBG`）
src/config.mjs            语言/主题配置读取与串行原子保存（~/.config/nero-herdr-dag/config.json）、STALE 阈值
src/env.mjs               studio 设置/路径、`PAGER`、agent-dir 与 `PATH` 查找的共享解析入口（`PAGER` 由 clipboard 经 readEnv 校验；`NO_COLOR`、`COLORFGBG`、`COLORTERM`、`TERM`、`WT_SESSION` 与 home 缩短由读取模块处理）
src/herdr.mjs             herdr 二进制解析与 pane CLI 封装
src/layout.mjs            安装代际目录、代际命名/解析与 current.json 指针路径（安装器、扩展、viewer、controller 共用）
src/session-path.mjs      /senpi-task/ 边界解析：子会话判断、子任务 id、会话存储根目录
src/runtime.mjs           Bun 1.4+ / Node 24+ 探测
src/storage.mjs           原子 JSON 读写
src/retention.mjs         清理过期的自有快照、pane 记录与视图 sidecar 文件，始终保留当前会话文件
src/stream-tap.mjs        子任务流式活动捕获
src/todo-title.mjs        OmO TODO 事件到 run 标题的匹配
src/diagnosis.mjs         失败/阻塞诊断模型与可复制证据包
src/clipboard.mjs         构造 OSC 52 剪贴板负载并校验只读 pager 命令；pager 仅由 `o` 打开记录，无 pager 复制回退；诊断与路径函数的兼容再导出
src/safe-path.mjs         绝对路径校验、根目录内 JSON 记录的安全打开
scripts/install.mjs       分代安装
scripts/install-lib.mjs   安装/卸载共享参数解析、布局检查与文件系统守卫
scripts/uninstall.mjs     安全卸载（保留配置与状态）
Makefile                    install / update / uninstall 生命周期
scripts/build.mjs         语法检查 + dist
scripts/make-demo.mjs     生成 demo/snapshot.json
test/*.test.mjs           模型/演示/渲染单元测试
```

## 8. 实施清单

- [x] 设计文档与快照协议
- [x] 包、CLI、配置脚手架
- [x] 文本宽度、颜色主题
- [x] 单元格画布与边框
- [x] 模型规范化与拓扑
- [x] 确定性演示引擎
- [x] 响应式仪表盘布局
- [x] 动画 DAG 画布与边
- [x] 侧栏 run/task 面板
- [x] 详情面板与 sparkline
- [x] 模型思考/回复摘录与详细日志模式
- [x] header/footer/toast/help
- [x] 中英文界面、设置菜单、语言配置持久化
- [x] 复杂 Goldbach 证明尝试 demo（15 节点、21 个 Goldbach 主题任务、25 个子任务）
- [x] viewer 主循环、按键、跟随
- [x] 平滑滚动、鼠标滚轮与点击选中
- [x] 运行级汇总（token、成本、缓存、时长、关键路径、并行度）
- [x] 连线拐角对齐、共享通道与绕行障碍
- [x] 快照文件模式与演示模式
- [x] OmO 控制器、任务存储、流式捕获
- [x] Herdr pane 生命周期与 Node 探测
- [x] 安装器、构建、README
- [x] 两层 Agent 优先界面：默认 Agent 层、整帧 `w` 切换与 `viewLayer` sidecar 持久化（旧 `graphPerspective` 校验/保留/忽略）
- [x] Agent 宽屏三栏座舱（RUNS / AGENTS / AGENT TASKS + DETAILS）与窄屏堆叠（名册/两行任务/紧凑详情）
- [x] 选中工作站完整任务列表（完整成员、诚实字段、过滤不折叠不删行、点击/键盘选择与滚动显露）
- [x] DAG 图层（宽屏任务卡图谱、窄屏 duty）、历史 run 选择/运行汇总与跨层同步
- [x] 缓存/内存上限与 bench 预算、模块地图与文档同步
- [x] 单元测试
- [x] PTY 内实际渲染检查
- [x] 按键/缩放/动画/退出检查
- [x] 最终审查与交付

## 9. 验收标准

1. `bun run demo` 在当前终端进入全屏仪表盘并默认打开 Agent 层；demo 持续动画时按 60 fps 运行，可用 `--fps N` 在 2-120 之间调整；宽屏 investigation 布局（两层）空闲时使用 24 fps 下限，帧耗上限（10/15/30 fps）、更低的 `--fps`、已保存/断开/过期快照、pager、`--no-motion` 会降低速率，窄屏降到 1 fps。
2. 112/120/140/160/111/90/70/54 列与 tiny 回退（如 54×20）在 en/zh 下无横向溢出、无崩溃。
3. 运行中节点有 spinner/呼吸边框/连线微光重着色；完成时有 toast。
4. `←/→` 切 run，Tab/点击选工作站/任务/节点，`↑↓` 平滑滚动，`Space` 折叠（DAG 节点持久化 / Agent 工作站仅会话），`d` 详细模式，`f` 跟随，`s` 设置（主题/动画/语言），`?` 帮助，`w` 整帧切换图层，`q` 退出。
5. 切换语言后界面立即刷新；重启 viewer 后语言保持不变；帮助、命令面板和 footer 文案随图层变化且中英文一致。
6. `--once --no-color --width 120 --height 40` 输出稳定、可断言；`--once` 不创建也不写入 `.view.json`。
7. 快照文件模式可被扩展写入并实时刷新；v1、v2、v3 都能读；`--once --state` 能读取缺失默认 Agent、保存的 `viewLayer: dag` 和 `viewLayer: agent`，非法 sidecar 不崩溃并提示。
8. 选中 run 时详情标题为 `RUN · name`，宽屏与较高窄屏 duty 正文显示 `RUN SUMMARY` 区块（≤6 行紧凑 duty 正文省略该区块）；token/成本/时长与节点详情对得上，缺失数据标注覆盖度；历史 checkpoint run 在两层中均可选并往返 `w`。
9. 选中 Agent 工作站显示完整任务列表（全部成员、虚拟超 4,096 成员、无 taskId 节点、重复 taskId 按节点）；行选择更新规范身份/详情，过滤/折叠不删行，终止状态不声称实时活动。
10. Agent 层默认在任意宽度生效：宽屏三栏座舱、窄屏 `RUNS/AGENTS/AGENT TASKS/DETAILS` 堆叠与焦点键 `1 运行 · 2 代理 · 3 任务 · 4 详情`；DAG 层宽屏只画任务卡、窄屏 duty 焦点键 `1 运行 · 2 节点 · 3 详情 · 4 任务`。
11. `.view.json` 可选 `viewLayer`（`"agent"`/`"dag"`，缺失默认 agent，非法抛错）；旧 `graphPerspective` 校验后原样保留但不参与渲染；工作站折叠仅会话有效。
12. `bun test`、`bun run build` 通过；`test/module-map.test.mjs` 验证三份文档模块地图对全部 `src/*.mjs` 恰好覆盖一次且中英结构一致。

## 10. 验证方法

- 单元与模块测试：拓扑、周期检测、演示时间轴、宽字符裁剪、分图层响应式几何、
  Agent 任务行成员/字段/排序/过滤、Agent 工作站与任务选择交互、历史 run 与跨层同步、
  `viewLayer` sidecar 与旧 `graphPerspective` 校验/保留、中英文文案与命令面板、
  33 行帮助与 footer 提示、缓存/内存上限以及三份文档模块地图覆盖。
- PTY 实测：`bun src/viewer.mjs --demo` 以及 `--state` 在 140×42 / 120×40 / 70×24 的 PTY 中运行，
  用屏幕快照检查布局、颜色和动画；发送 `w` 验证整帧 Agent<->DAG 切换、历史 run 往返、
  工作站/任务点击、颜文字随时间变化，并验证 `--no-motion`/已保存/过期帧冻结和子进程退出清理。
- 静态帧：`--once` 输出到文本，检查每行显示宽度和关键区块；`--once --state` 配合匹配的
  `.view.json` 覆盖 112/120/140/160/111/90/70/54 列与 en/zh 的 Agent/DAG 两层帧；
  金标准帧矩阵为 9 surfaces / 90 fixtures。
- 集成测试：`test/agent-view-integration.test.mjs` 与 `test/graph-views-integration.test.mjs`
  覆盖真实 viewer/session、headless `--once --state`、真实 PTY、NO_COLOR/主题/CJK 宽度、
  历史 checkpoint run、mouse-capture-off 点击/滚轮、256-run/100+ station 压力与虚拟孤立上限。
- 性能/内存：`test/memory-bounds.test.mjs`、`test/frame-cache.test.mjs` 与 `bun run bench`
  验证五行 fixture 预算（demo/100/300/500 计时门槛、`demo/motion` 像素一致与流单元分配硬门槛）、
  内存增长 <=4 MB 与各级缓存上限。
- 文档核对：`bun test test/module-map.test.mjs test/i18n.test.mjs`，以及只读命令
  `bun bin/dag-studio.mjs install --dry-run --agent-dir ' /tmp/x '`、
  `bun src/viewer.mjs --demo --once --no-color`、`bun src/viewer.mjs --help`、
  `bun bin/dag-studio.mjs --help` 核对 README/README_ZH/docs/PLAN 的示例与事实。
- 构建：`bun scripts/build.mjs` 使用 Bun transpiler 检查全部模块并生成 dist；
  `bun test test/module-map.test.mjs test/package.test.mjs` 验证文档地图与打包。
