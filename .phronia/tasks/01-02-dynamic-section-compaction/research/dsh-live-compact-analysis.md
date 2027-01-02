# Research: dsh-live-compact 压缩逻辑分析及其对 core-attention 的参考价值

- Query: 调研 GitHub 项目 Tranquillitatis-Lab/dsh-live-compact 的压缩逻辑（触发/摘要/持久化/DSH 集成/动态摘要与任务分段），评估其对当前 core-attention 项目的参考价值。
- Scope: mixed（外部仓库源码 + 本仓库源码对照）
- Date: 2027-01-02

---

## 1. 仓库概览

| 项 | 值 |
|---|---|
| 仓库 | `Tranquillitatis-Lab/dsh-live-compact` |
| 版本 | `v1.4.4`（package.json） |
| Star / Fork | 630 / 44（GitHub API，2027-01-02 抓取） |
| Open Issues | 31 |
| License | MIT（改编自 Penro Loop 的部分为 Apache-2.0，见 `NOTICE` / `LICENSE-PENRO`） |
| 创建 / 最近推送 | 2026-11-03 / 2027-01-01 |
| 语言 | JavaScript（ESM，`"type": "module"`） |
| 规模 | 约 29.7k 行源码（不含测试）；`index.js` 7988 行、`shadow.js` 5623 行、`plan.js` 1980 行、`penro-fold.js` 1756 行、`raw.js` 1177 行、`penro-policy.js` 790 行、`gate.js` 790 行 |
| 定位 | DeepSeek Harness (DSH) 的"边做边压"（in-place newest-turn compaction）插件：替换宿主压缩后端，不改前缀字节 |
| 运行宿主 | DSH `>=0.2.0-rc.2 <0.3.0-0 || 0.2.2-rc.1 || >=0.3.0-rc.2 <=0.3.0 || >=0.4.0-alpha.1 <0.5.0-0 || >=0.4.1-alpha.1 <0.5.0-0`；Node `^22.19 || >=24` |
| peerDependencies | `@deepseek-ai/dsh-compaction`、`@deepseek-ai/dsh-compaction-basic`、`@deepseek-ai/dsh-llm`、`@deepseek-ai/schemastery`、`react` |
| 理论来源 | 融合自身 L1–L4 体系 + **Penro Loop v1.2.1**（arXiv:2612.27532，Xiangjin Xie）的缓存经济学决策模型 |
| 同源姐妹项目 | pi-live-compact (v0.4.3)、codex-live-compact (v0.3.2)、agy-live-compact (v0.3.2) |

一个关键事实：**本仓库没有任何"任务命名 / 章节拆解 / 进展摘要"机制**。`docs/next-version-plan.md` 里有一个**尚未实现**的 RFC（`// spine-intent:v1 {...}` 意图 marker，见 §5），代码中零引用。它的"分段"单位是**机械结构单位**（tool round / group / range），不是语义章节。

---

## 2. 压缩 / 触发 / 摘要 / 持久化 / 集成机制

整个设计是 **四层融合（L1/L2/L3/L4）**，README.md 第 75–80 行给出总览：

- **L1 入站无损归档**：工具结果进上下文前替换为结构化预览卡片
- **L2 确定性本地小切**：零模型调用，在完整工具步骤间折叠陈旧工具结果
- **L3 经济驱动阶段折叠**：模型通过工具调用写入摘要
- **L4 物理窗口刹车与会话级控制**：贴近窗口硬限时的紧急处理 + Freeze/Disable

### 2.1 触发机制

四层各有独立触发条件，**没有"按轮次/按用户消息"的直接触发**，主线是"按 token 占用 + 按缓存经济学 + 按完成的结构单位"。

#### L1（入站归档）：按单条工具结果的 token 与缓存成本

`penro-policy.js:65` `shouldOffloadMeasuredIngress(...)` 计算卸载阈值；README 第 373 行描述判定：

> 工具结果进入会话前，先判断预期缓存节省是否覆盖回读成本。命令、后台任务和 MCP 等输出按当前输入量、缓存费率和历史回读情况动态判断。主动读文件超过 12,000 token 才考虑归档，错误结果的动态门槛至少为 8,000 token。超过 200,000 字符的超长结果可直接尝试归档，预览必须更短。

另有 `append-only-pressure` 分支（README 第 476 行）：若原样追加会触到宿主压缩线、而完整预览能留在线上且预计省一半以上，允许提前归档该单条结果。

#### L2（本地小切）：按 token 水位 + 步距 + 步数预算

确定性、无 LLM。触发点有两个：**轮中（mid-turn，工具步骤之间）** 与 **轮末（turn-end）**。README 第 640–650 行给出精确规则：

- 轮中门槛：上下文 ≥ 48,000 token 且 ≥ `minTokens`，且 > `keepRoundTokens`（默认 32,000），且低于有效 `bigGate`；**每次请求前最多切一刀**
- 最近 `keepRounds`（默认 3）个完整工具轮保留原文，长 `read` 也计入
- 同一轮内两次选段至少间隔 4 个步骤；切成功后上下文需再增长 ≥ 8,000 token 才再尝试
- 净缩短量需 ≥ 8,000 token 并覆盖"从保留前缀末尾到新上下文末尾"的预计重写量
- `chunkMin` 默认 1,000：一刀至少 1,000 token，不够就跳过，"不回头凑"
- 同一轮最近 48 步内最多 6 次轮中小切，累计重写量 ≤ 96,000 token

代码侧：`index.js` `selectNewestChunk(...)`（第 1797 行起）做切段选择，`midTurnSkipReason(...)`（第 466 行）给出 skip 原因。

#### L3（阶段折叠）：按**缓存经济学**决定"是否值得折"，由**模型**执行折叠

这是最核心的部分。触发由 `PolicyController.decide()`（`penro-policy.js:320`）给出，不是一个固定 token 阈值：

```js
// penro-policy.js:320
decide(nodes, latestTokens, { quiet = false, postCompaction = false, allowUrgent = true, minimumRelief = 0, deferNotice = false } = {}) {
  const freezeRent = this.justCompacted || postCompaction;
  ...
  const economicReady = !postCompactionCooldown && (paper || latestTokens >= economicOccupancyFloor(this.cfg.usableWindow));
  const minRelief = paper ? 0 : minEconomicRelief(this.cfg.usableWindow);
  const doneDue = economicReady && netDone > 0 && netDone >= minRelief &&
    this.rentDone >= doneTotalCost && doneRent * donePaybackCalls >= doneTotalCost;
  const foldDue = economicReady && inv.summaryCount >= 2 && netFold > 0 &&
    (netFold >= minRelief || (inv.summaryCount >= 4 && netFold >= 4000)) &&
    this.rentSummary >= cFixFold && foldRent * maxPaybackCalls >= cFixFold;
```

要点（`penro-policy.js:175-181`）：

- 占用门槛：`economicOccupancyFloor(usableWindow) = min(0.45 * usableWindow, 96000, 16000 + 0.08 * usableWindow)`
- 最低净收益：`minEconomicRelief(usableWindow) = min(0.20 * usableWindow, max(12000, min(32000, 0.04 * usableWindow)))`
- 1M 窗口、默认 `latest` 预设下：**L3 从约 83,108 token 起检查收益**，L2 自适应起点约 251,658（README 第 448 行）
- **"租金"（rent）累积模型**：把"保留旧上下文的成本"累加起来，只有当租金 ≥ 折叠成本 × λ（成本倍率）且 `rent * paybackCalls >= cost` 时才发提示
- 三种触发：`doneDue`（已完成工作可折）、`activeDue`（活跃工作，需 `activeWorkHysteresis` 倍）需要 `foldDue`（合并多份摘要）
- 物理阀门 `hardUrgent`：`hardHeadroom <= brakingMargin` 时走"urgent"紧急折叠
- 价格阶梯 `cliff`：`cliffEligible` 时提前触发

L3 的**执行**通过"提示 + 授权窗口 + 模型工具调用"三步：

1. 在模型请求末尾**临时**附加 `<live_compact_notice>`（`penro-fold.js:1118`）：

```js
const entries = shown.map(({ first, last, tokens }) => {
  const ids = rangeName(first.id, last.id);
  const title = rangeTitle(first);
  return ids + " (" + tokens + " tokens, " + first.kind + (title ? ": " + title : "") + ")";
});
return "<live_compact_notice>Completed ranges: " + entries.join(", ") + ".\n" + guidance + "</live_compact_notice>";
```

2. 同时建立 `grant`（授权对象，`penro-fold.js:1155-1180`）：`authorizedIds`、`maxChanges`、`protectedTailStartId`、`spans`、`session: WeakRef`。授权**只有一次机会**，并且在这些情况下失效：
   - 新用户消息（`activeUserSeq(groups)` 变化）
   - 新 `system/message` 追加（`invalidateGrant()`）
   - `session.surface.contentGeneration` 变化（`onSurfaceChanged`）
   - 被使用/被拒绝/本回合暂停折叠

3. 模型必须**单独**调用 `live_compact_context({action:'fold'|'replace', changes:[...]})`。拒绝路径有计数：`turnFoldRejections`、`consecutiveFoldRejections`、`FOLD_REJECTION_COOLDOWN_STRIKES`——"同一轮内折叠被拒两次后，本轮不再提示或接受折叠"（README 第 270 行）。

**折叠单位的定义**（`penro-fold.js:143` `groupsOf`）——这是最重要的结构抽象：

```js
// penro-fold.js:155-176 (节选)
const kind = checkpoint(message) ? "summary" : e.type === "user/message" ? "user" : "work";
...
const group = { start, barrierBefore, end, id: groupId(kind, start), kind, settled,
  complete: settled && pairing.before(session, start), tokens, seqs, messages, tool: calls(message).length > 0 };
```

- 一个 group = 一个完整的"消息 + 其后的成对 tool/result"（`pairing.after` / `pairing.before` 保证工具对平衡）
- `barrierBefore`：遇到非 `assistant/message | tool/result | user/message` 事件（如 system 更新）就打一个分割点
- 相邻**同类** group 可合并成 `range`（`foldRanges`，`penro-fold.js:197`）
- 模型只能按提示里列出的 range 操作，不能跨 range、不能跨用户消息

#### L4（物理刹车）

- `hardUrgent`：贴近窗口上限时强制释放空间（`penro-policy.js:340` 区块）
- 宿主原生大压缩（DSH 自己的 `compactIfNeeded`）始终作为最后兜底；`gate.js` 接管预设时保留这条路径
- 会话级控制：`/live-compact disable|enable|freeze|unfreeze`；状态保存在 Shadow 目录，重载后继续生效

#### 冷却与节流（多层）

- `postFoldUntil`：L3 提交后 8 步暂停累积常规租金；L2 提交后至少 4 步
- `urgentCooldown`、`noticeCooldown`、`deadlineStep`（`penro-fold.js:1043-1060`）
- `cooldown.js`：官方压缩后的额外时间窗口（`SPINE_COOLDOWN_MS`）
- 每层互相让行："低压时 L3 授权仍有效或刚提交后的 4 步内，L2 让行"

### 2.2 摘要策略

**四种不同性质的"摘要"，按层区分：**

| 层 | 生成方式 | 保留什么 | 丢弃什么 |
|---|---|---|---|
| L1 | 确定性结构化预览（无 LLM） | 数值表（`@@json-layout`、`@@continued`）、可核验变化 delta（`liveCompact.table`）、诊断位置、样例、`[shadow:ingress:<id>]` 指针 | 正文长输出 |
| L2 | 确定性本地提取（无 LLM） | ≤12 行且 ≤512 字的短工具结果**整段保留**；长成功结果保留**有界末尾摘录**；失败结果保留**完整诊断**（退出码+完整 stderr）；用户约束/助手原文按原规则保留并标注归属 | 中间正文 |
| L3 | **模型**通过 `live_compact_context` 工具写入 | 由 fidelity contract 约束：约束、逐字任务码表/schema/映射、决策与理由、证据、失败、下一步 | 模型自行决定（受提示引导） |
| 官方 | 宿主 `super.summarize`（可配专用摘要模型） | — | — |

**关键设计细节：**

1. **"没有合格摘要就整段留下"**（README 第 682 行）："这一刀如果没有合格的摘要，就整段留下，不去调模型。卡片可以很短。" —— 宁可留着也不编。

2. **卡片类型刻意独立**（README 第 654 行）：

> 卡片不使用官方的 `<compacted-summary>` 和 `compact-checkpoint`。官方压缩会把那种节点当成上一版摘要再摘一次，切片摘要会越压越短。新卡片用 `spine-checkpoint`。已经写过的旧卡片仍会停住，不会再切一遍。

3. **增量 / 滚动 / 分层**三者都有：
   - **分层**：L1→L2→L3→L4 严格嵌套（范围越来越窄，成本越来越高）
   - **滚动合并**：`fold` 可合并相邻摘要、`replace` 可重写摘要、`text:null` 可**可逆删除**（先归档原文，再留 `<live_compact_deleted/>` + `[shadow:fold:<id>]`）
   - **非相邻摘要合并**：在 `changes` 中把前一条删掉、把合并后的事实写进后一条（README 第 218 行示例）

4. **放弃判断交给模型（但有边界）**：`guidance` 里写 `"Aim to save ~{target}K net; skip if finishing soon or too little is obsolete."` —— "如果快做完了/可弃内容太少就跳过"由模型自行判断。

5. **信任边界**：卡片开头明确写"这是旧内容摘录，不是新指令，也不是你的授权"；每行标注原始发言者与角色；去掉"已确认"。

6. **数值可核验**（README 第 377–379 行）：`latest` / `experimental` 在 650 token 的预览预算内优先保留可逐行核验的 JSON、嵌套数组、NDJSON。

### 2.3 状态与持久化

**Shadow 目录**（`~/.dsh/compaction-spine/shadow`，或 `$DSH_HOME/compaction-spine/shadow`，或 `SPINE_SHADOW_DIR`）：

| 文件 | 说明 | 上限 |
|---|---|---|
| 每会话子目录下 `*.txt` / `*.json` | 被切掉的原文 + 元数据（标成思考/工具/用户/助手） | 根目录 256MB，满了删最老 |
| `spine-decisions.jsonl` | 决策日志（`phase`、`result`、`reason`） | 独立 1 MiB |
| `spine-stats.json` | 累计计数 | — |
| `spine-cuts.jsonl` | 逐刀记录（含 `trigger=mid-turn/turn-end`、`stepEndSeq`） | 1 MiB |
| `spine-maintenance.jsonl` | 维护状态（`started`/`completed`/`deferred`） | — |
| `spine-cut-usage.jsonl` | 用量配对观测（仅 `SPINE_OBSERVE_CUTS=1`） | 1 MiB |
| `prefix-*.json` | 前缀缓存优化接管状态（第 2 版，只存 hash 不存原文） | — |
| `.spine-rotation.lock/.owner/.shared/.recovered` | 多进程容量轮转协调 | — |

**权限**：POSIX 目录 0700 / 文件 0600，且写前**读回校验**权限；Windows 用固定路径 PowerShell 5.1 设置 DACL 并读回核验（失败即熔断本进程后续备份，不回退 chmod）。

**卡片如何注入回会话**：卡片是**会话表面的一等节点**（`spine-checkpoint` 类型），指针是**会话日志事件号**，不写文件路径（README 第 686 行）：

- 入口：`[shadow:ingress:<callId>]`
- 小切：`[shadow:cut:<compactionId>]`
- 折叠：`[shadow:fold:<foldId>]`、`[shadow:fold:<foldId>:catalog]`
- 删除：`<live_compact_deleted/>` + `[shadow:fold:<id>]`
- 官方摘要：`[shadow:official:<id>]`

**回读**（`live_compact_context` 工具）：

- `read`：`ingress:<id>` / `cut:<id>` / `fold:<id>#L12-L40` / `fold:<id>:catalog` / `official:<id>` / `<toolCallId>#S<seq>`，支持 `offset`/`limit`/`column`/`query`
- `find`：按字面搜索，最多 8 个查询、20 条匹配
- 分层目录 `<penro_directory>` 写在折叠摘要里：`- <cue> [N tok] → fold:<id>:catalog`；`fold:index` 是顶层的可见摘要索引

**反馈回路**：`recordReread` / `recordArchiveMiss` —— 从归档回读成功记为 reuse，读不到记为 archive miss；`latest` 预设**累计 `archiveMisses`**用于"抑制过早折叠"（回读越多，后续折叠越谨慎）。

### 2.4 与 DSH 的集成方式

| 维度 | 做法 |
|---|---|
| 包形态 | cordis 插件；`main: shell.js`，`./engine` 导出 `index.js`，`./gate` 导出 `gate.js`，`./client` 导出 `client.js` |
| 配置 | `cordis.patch.yml`（bundle patch 注册 `compaction-spine` 组件） |
| 接管 | `gate.js` `installPresetGate(ctx, config)`：把标准预设（`standard`/`ptc`/`cordis`/`minimal`）里 `compaction` 隔离组的引擎替换为 Live Compact；失败保留原版（`@deepseek-ai/dsh-compaction-basic`）；支持 `takeoverPresets` / `presetEngines` |
| 入口 | `shell.js` `class LiveCompactEntry`；`ctx.effect` 注册资源释放 |
| 事件 | `gate.js`/`index.js` 内通过宿主 `ctx.on(...)` 订阅生命周期；`adapter.js` 解析宿主依赖（`loadBase`/`loadCompaction`/`loadLlm`/`loadSchema`/`loadV4Catalog`/`loadSessionLock`） |
| 工具 | 注册 `live_compact_context`（`penro-host.js:127` 给出完整工具描述与参数约定） |
| HTTP | `ctx.connection.fetch.register` 提供会话状态/控制接口 |
| 客户端 | `dsh.client`：`conversation.composer.dock` 状态胶囊 + `plugins.row.config` 设置页（4 分组） |
| 配置项 | `thresholdRatio`(0.8)、`headroomTokens`(65536)、`retainTokens`(8192)、`retainRatio`、`minTokens`、`keepRounds`(3)、`keepRoundTokens`(32000)、`chunkMin`(1000)、`chunkMax`(32000)、`bigGate`、`cooldownMs`、`penroPreset`(latest/paper-v1/experimental)、`activeWorkHysteresis`(2)、`billingMode`(auto/metered/local/flat)、`penroUsableWindow`、`localCut`、`ingressOffload`、`stageFold`、`firstStepPrefix`、`appendOnlyReasoningGuard`(auto/on/off)、`statelessResponsesRoutes`、`modelPolicies`、`summarizationProvider`/`summarizationModel`、`forceCurrentModel`、`maxOverflowRetries`、`penroUsableWindow` 等 |
| 环境变量 | `SPINE_MIN_TOKENS`、`SPINE_MID_TURN`、`SPINE_KEEP_ROUNDS`、`SPINE_CHUNK_MIN/MAX`、`SPINE_POINTER_TOKENS`、`SPINE_SHADOW_DIR`、`SPINE_SHADOW_MAX_BYTES`、`SPINE_PENRO_PRESET`、`SPINE_ACTIVE_WORK_HYSTERESIS`、`SPINE_ENGINE`、`SPINE_BILLING_MODE`、`SPINE_FIRST_STEP_PREFIX`、`SPINE_APPEND_ONLY_GUARD` 等（README 第 774–808 行） |
| 共存/让位 | 检测到 `penro-loop`、`billion-context`、`dsh-lcm`、`dsh-compaction-weave` 时自动让位（`gate.js` `activeCompactionPeers` / `compactionStandDown`） |
| 工具作者约定 | `presentCall(args)` 返回 `{card, kind, title}`；或 `output.presentationMeta` 返回 `{liveCompact:{ingress:"read"}}`；或版本化 `toolOperation`（`dsh-live-compact/tool-operation` 导出 `toolOperation({operation, mutates, resultKind})`） |
| 版本兼容 | 按 DSH 0.2/0.3/0.4 分别处理 `usableWindow` 压力线、`compactionRetries` / `maxOverflowRetries` 键名映射、`retainTail` 开关 |

### 2.5 "动态摘要 / 任务规划 / 小节 / checkpoint / 进展摘要"排查结论

**逐项核查结果：**

| 需求方向 | 是否存在 | 证据 |
|---|---|---|
| 让模型给当前任务命名 | ❌ 无 | 全仓 grep `title` 仅 `rangeTitle()`（机械派生，见下） |
| 任务拆解为章节/小节 | ❌ 无 | 单位是 `tool round` / `group` / `range`，机械结构 |
| 章节/小节完成时触发压缩 | ⚠️ 部分：以"用户轮次边界"和"工具轮完成"为界 | `isUserTurnBoundary`（`penro-policy.js:115`）+ `complete: settled && pairing.before(...)` |
| checkpoint 概念 | ✅ 有，但语义不同 | `isCheckpointKind`、`checkpointPointers`（`plan.js:31`）；指**压缩产生的检查点节点**（`spine-checkpoint`），不是"任务里程碑" |
| 进展摘要 | ⚠️ 以 `todo_write` 间接体现 | `visibleTodoUpdates` / `protectedTodoIndex`（`index.js:1755-1790`） |
| 模型先声明意图再动手 | ⚠️ 仅 RFC，未实现 | `docs/next-version-plan.md:42` `// spine-intent:v1 {"ref":"...","summary":"..."}` |

**最接近"任务分段感知"的两个真实实现：**

**A. `todo_write` 任务清单保护**（`index.js:1755-1790`，零 LLM，直接解析宿主工具调用）

```js
// index.js:1755-1780
// todo_write replaces the entire plan. The tool result contains counts only,
// so keep the last successful open plan in its original assistant role. ...
function visibleTodoUpdates(session, nodes) {
  const updates = [];
  ...
  if (block?.type !== "tool-call" || !block.id) continue;
  ...
  if (block.name !== "todo_write" || failed !== false) continue;
  const { todos } = parseToolArguments(block.arguments);
  if (!Array.isArray(todos) || todos.some(item => item?.status !== "completed")) open = true;
  updated = true;
}
```

```js
// index.js:1787-1793
function protectedTodoIndex(updates, start, end) {
  const latest = updates[0];
  if (!latest || latest.index < start || latest.index > end) return -1;
  if (latest.open || updates.find(update => update.index < start)?.open) return latest.index;
  return -1;
}
```

用处两处：

1. **L2 小切**：`index.js:2551` `protectedTodo` → 命中 open plan 的候选段被跳过（skip reason `open-todo`），或只能"只保留最近普通工作"地为它让路；`incomplete-tool-round` 是另一 skip reason。
2. **L3 折叠**：`penro-fold.js:1573-1577` —— `revivesTodo(updates, nodes, used)` 命中则抛错 `"Combined fold would remove or revive an open todo list"`。

这正是「任务拆解 → 未完成时不压缩 → 全部完成时允许折叠」的现成范式。

**B. `rangeTitle()` 机械命名**（`penro-fold.js:130-141`）

```js
function rangeTitle(group) {
  const message = group.messages[0];
  const call = calls(message)[0];
  if (!call) {
    const text = checkpoint(message) ? message.content?.[1]?.text : undefined;
    return cue((text ?? content(message)).slice(0, 150)).slice(0, 48);
  }
  const input = inputOf(call);
  const hint = input?.path ?? input?.file_path ?? input?.command ?? "";
  return cue(call.name + " " + (typeof hint === "string" ? hint : "")).slice(0, 48);
}
```

用首条工具调用的 `name + path/command`（或首 150 字文本）生成 ≤48 字盲标，**不调模型**。这是给模型看列表时的"锚点标签"。

---

## 3. 与 core-attention 的逐项对比

### 3.1 架构层面对照

| 维度 | core-attention（本仓库） | dsh-live-compact |
|---|---|---|
| 核心模型 | LOD 金字塔：`[system][HEAVY][MID][LIGHT][work]` 布局不变量；降级 + LSM 相邻合并 | 四层融合：L1 入站归档 / L2 本地小切 / L3 阶段折叠 / L4 物理刹车；**原位替换** |
| 压缩单位 | tier 节点（`ClassifiedNode`）与 `work` 节点；`Transition = {op:'demote'\|'merge', start, end, to, fromTok, fromCount}` | `group`（消息+成对 tool/result）+ `range`（相邻同类 group）；`changes = [{start_id, end_id?, text}]` |
| 触发 | 预算压力：`work > plan.work * triggerRatio` + `SessionWindow.shouldCompact`（hysteresis / cooldown / turn-budget / saturated / fruitless） | 经济驱动：`PolicyController.decide()`（rent 累积 ≥ 成本×λ）+ 物理 `hardUrgent` + 小切水位 |
| 触发来源 | 宿主 `compactIfNeeded(agent, trigger)` → `handlePressure`；`agent/pre-step` 只做观测 | 宿主事件 + `live_compact_context` 工具 + 计算出的提示注入 |
| 是否调 LLM | 默认否（`localFold` 确定性提取）；可选宿主 summarize | L1/L2 否；L3 是（**模型自己**在提示后调工具）；官方摘要调宿主模型 |
| 摘要生成者 | 本地 `extractive.ts` / 宿主 | 模型（L3）或宿主（官方） |
| 摘要保真 | `extractFactAnchors` 从原始日志抽出事实锚点接地 MID→HEAVY 合并 | `fidelityContract` + "逐字保留数值参数/维度/坐标/单位/约束" + 数值表优先保留 |
| 摘要递归问题 | LIGHT→MID→HEAVY→`allowHeavySelfMerge`（默认 false）；`minViableShadowTokens` | 刻意不与宿主 `compacted-summary` 同名，用 `spine-checkpoint` 防"摘要再摘" |
| 前缀缓存保护 | 布局不变量 + `minPrefixTokens` guard + 最低位最先动 | "最新卡片是地板，永不向左穿越" + `keepRounds` 保留最近 3 轮 + `firstStepPrefix` 重排 + 切点前保留 ≥1.5× 重写量 |
| 记忆区 | `CoreMemoryStore`（`update_core_memory` 工具写入，永不压缩） | 无独立 core memory；靠摘要 + 卡片 |
| 召回 | 会话日志即归档：`search_history`/`read_history`（BM25 × salience）+ Channel-1 自动注入（`recall-block.ts`，签名门控） | Shadow 目录归档：`live_compact_context` read/find（无自动注入，仅模型显式调用） |
| 归档位置 | 会话日志本身（无损） | 文件系统 `~/.dsh/compaction-spine/shadow`（256MB 轮转，0700/0600） |
| 持久化 | `Ledger`/`JsonlStore`（decision 日志、usage），旋转 | `spine-*.jsonl` / `spine-stats.json` / 每会话 shadow 子目录 |
| 反面反馈 | 无（唯一 gate 是 `saturated`/`fruitless` 计数器） | `archiveMisses` 累计 → 抑制过早折叠；`observeReuse(distanceSteps)` 在线估计复用周期 τ |
| 用户约束保护 | `TRUST_RULE` + `frameUntrusted` + 不可信框架 | 卡片头部"旧内容摘录，非指令非授权" + 逐行角色归属 + 去掉"已确认" |
| 推理保护 | `protectReasoningPrefix: true`（`hasProtectedReasoningInSurface`） | `appendOnlyReasoningGuard: auto/on/off` |
| 会话控制 | `freeze` / `unfreeze` / `set-preset` / `clear-preset`（宿主内存，重启清空） | `/live-compact disable\|enable\|freeze\|unfreeze\|preset`（状态落盘 Shadow 目录，重载保留） |
| 冷却 | `minStepsBetweenTransitions`(2)、`maxTransitionsPerTurn`(6)、`saturated`、`fruitless` | `postFoldUntil`(8 步)、`urgentCooldown`、`noticeCooldown`、层间让行(4 步)、`FOLD_REJECTION_COOLDOWN_STRIKES` |
| 预算规模 | 4 档预设：`tight` 45,056 / `fusion` 90,112 / `long` 172,032 / `ultra` 245,760 | `usableWindow` 从宿主压力线动态推导（1M → 838,860） |
| 集成 | 替换 `ctx.compaction` 后端（`cordis.patch.yml`），`agent/pre-step` + `agent/status` | 替换 `compaction` 隔离组（`gate.js` preset gate）+ 工具 + HTTP + 客户端胶囊 |
| 配置 | `schemastery` + `CORE_ATTENTION_*` 环境变量 | `cordis.patch.yml` + `SPINE_*` 环境变量 + 设置页 |

### 3.2 逐项差异结论

| 议题 | core-attention | dsh-live-compact | 差异性质 |
|---|---|---|---|
| **触发粒度** | 预算超线 + 增长地板（`growthFloorTokens` 8192） | 经济租金累积 + 物理阀门 + 水位 | 本质不同：固定预算 vs 成本收益 |
| **谁来决策** | 纯函数策略（`pyramid.ts` 无 I/O、无会话） | `PolicyController` 有状态估计器（τ、summaryRatio、payback、rent、archiveMisses） | 架构分层 vs 状态机 |
| **是否让模型参与** | 否（确定性） | L3 是（提示 + 工具 + 授权窗口） | 最大分歧点 |
| **分段语义** | 无；只有 tier 位置 | 有 `group`/`range` + 用户轮次边界 + open todo 保护 | 可借鉴 |
| **摘要递归** | `allowHeavySelfMerge=false` 规避 | `spine-checkpoint` 类型隔离规避 | 同一问题的两种解法 |
| **归档/回读** | 日志即归档（零额外存储） | 独立 shadow 树 + 指针 + 目录 | 本仓库更轻 |
| **反压机制** | `saturated`/`fruitless` 一次性闸门 | `archiveMisses` 累积反馈 + rent 衰减 | 可借鉴的反馈闭环 |
| **持久化健壮性** | 旋转 JSONL + `0744`/`0600`（`JsonlStore`） | 事务锁 + 轮转 + 权限熔断 + 多进程围栏（`shadow.js` 5623 行） | dsh-live-compact 重得多；本仓库当前量级足够 |

---

## 4. 对"动态摘要 / 任务分段压缩"设计的可借鉴点与风险

### 4.1 可借鉴的设计点（按价值排序）

#### ① "完成单位"的结构化定义 + 单位级收益门槛（最有价值）

`penro-fold.js:143-205` 的 `groupsOf` / `foldRanges` 给出一个不依赖模型的分段原语：

- 一个"可折单位"必须 **complete**：`settled && pairing.before(...)`，即已结束且工具调用/结果成对平衡
- 单位边界由 **用户消息**（`isUserTurnBoundary`）与 **系统消息**（`barrierBefore`）切分
- 相邻同类单位可合并为 range，但不能跨"未列出的组"
- 合并前先 `rangeCosts()`/`profitable()` 按单位校验"净减 ≥ max(256 token, 原段 1%)"（README 第 385 行）

对 core-attention 的意义：现有 `pyramid.ts` 的单位是"tier 位置"，与"任务小节完成"没有对应关系。可以直接把"complete group + 用户轮边界"作为"小节边界"的**确定性代理**——不改架构也能让压缩点在"小节完成"处对齐。再叠加"每单位自付检查点成本"的规则，避免为了省一点点重写大量缓存（本仓库现在的 `minShrinkRatio` 只按整体比例，不按单位）。

#### ② `todo_write` 式的"未完成任务保护"（零 LLM 的进展感知）

`index.js:1755-1793` + `penro-fold.js:1573-1577`：

- 读宿主已有的 `todo_write` 调用，识别最后一个**未全部 completed** 的计划
- L2 小切跳过含该计划的段（`open-todo` / `incomplete-tool-round`）
- L3 折叠若"删除或复活一个未完成计划"则直接拒绝（`revivesTodo`）

这是需求 3 中"让压缩决策更智能、尽量在任务完成后才压缩"的**现成先例**：不需要给模型加提示词，只要解析它在任务清单工具里已经写下的状态。core-attention 有现成的 `HarnessHostPort` 与 `ClassifiedNode`（含 `type`），可以在 `classifySurface`/`planNextTransition` 层加这个判断。

#### ③ 授权窗口（grant）模型：把"哪些段可动"做成一次性、可失效的凭证

`penro-fold.js:1155-1180` 的 `grant`：

- 精确列出可操作 id（`authorizedIds` / `allowed` / `spans`）
- 一次使用即消费；被拒绝有重试上限（同轮 2 次）
- 新用户消息 / 新系统消息 / `contentGeneration` 变化 → 立即失效
- 折叠前再校验一次 `grant.spans.get(id) === seqs.join(",")`，防止段被别的操作改写后越权

对 core-attention 的意义：如果采纳"让模型决定何时压缩/提供摘要"，这套"授权 + 失效条件 + 提交前复核"比"信任模型自报范围"安全得多，且它是在 `penro-fold.js` 里被大量测试覆盖的成熟写法。

#### ④ 模型可见的摘要提示词模板（可直接改写的 prompt 设计）

`penro-fold.js:1092-1114` 的 `guidance` 是一组可直接借鉴的指令，例如：

- `"Protected tail: <protectedTailStartId>."`
- `"Submit 1–{maxChanges} changes in one call."`
- `"r=work; x=summary. Select one contiguous block per kind in listed order, not numeric ID order."`
- `"Never span across entries or user/protected turns."`
- `"Use text:null to delete an obsolete entry."`
- `"Keep numeric parameters, dimensions, coordinates, units and constraints verbatim."`
- `"Preserve constraints, verbatim task codebooks/schemas/mappings, decisions, evidence, failures and next actions; never fabricate missing definitions."`
- `"Aim to save ~{target}K net; skip if finishing soon or too little is obsolete."`
- 紧急分支 `"Low headroom (~{headroom}K before limit). Fold now."` / `"Save at least {MIN_URGENT_RELIEF} net tokens after the fold call and result."`

其中 "skip if finishing soon" 正是"在小任务完成后再压缩"的提示侧表达，但**没有任何结构信号**支撑，纯靠模型判断。

#### ⑤ `archiveMisses` 累积反馈：用回读失败抑制过早压缩

`penro-fold.js` 的 `recordArchiveMiss` / `recordReread` 与 README 第 158 行：

> 默认 `latest` 累计本会话的 `archiveMisses`，用归档回读反馈抑制过早折叠。

本仓库 PRD 里提到的"Channel-1 recall 自反馈导致每步重复注入"正对应一个**缺失的反馈闭环**：`recall-block.ts` 目前只有 `recallSignature`（按 hits 签名去重，`recall-block.ts:26-36`），没有"这次注入的命中在后续被证明无用/有用"的累积统计。dsh-live-compact 的"回读即收益、回读失败即抑制"是一个可直接借用的阻尼设计。

#### ⑥ 卡片类型隔离避免"摘要再摘"

`spine-checkpoint` 与宿主 `compacted-summary`/`compact-checkpoint` 的类型隔离（README 第 654 行），直接对应本仓库 PRD 里 "LIGHT 节点无法压缩" 一类问题的根因：**识别/分类时把压缩产物当成普通节点**（`dsh-port.ts` `isCompactCheckpointSource` 正是按 source 判 tier）。为压缩产物使用独立、不可再压的节点类型，是一个便宜的防御。

#### ⑦ "无合格摘要就整段留下"

README 第 682 行："这一刀如果没有合格的摘要，就整段留下，不去调模型。" 与本仓库 `tryLocalFold` 失败时的处理（`orchestrator.ts` 走宿主 summarize 兜底）相比，更保守；可作为"宁可留着也不编造"的默认语义。

### 4.2 不适合 / 风险点

| 风险点 | 说明 | 证据 |
|---|---|---|
| **经济模型依赖价格卡** | L3 的决策全靠 `rates = [input, cached, output]`、`cacheWriteMultiplier`、`cliff`、`billingMode`、`penro-rates.js` 的费率表；本仓库没有供应商价格探测能力，也没有 `billingMode` 概念 | `penro-policy.js:25-57`、`penro-rates.js`、README 第 436–447 行 |
| **有状态估计器破坏纯函数分层** | `SessionEstimators` 在线学习 τ、`summaryRatio`、`getDonePaybackTau` 等；本仓库 `packages/core/src/pyramid.ts` 是纯函数、无会话（`@module` 注释明说 "Pure functions — no session, no I/O, no harness imports"），纳入会把纯策略层变成状态机 | `pyramid.ts:1-9`、`penro-estimators.js` |
| **L3 依赖 host 工具循环** | 需要注册工具、需要模型配合、需要 `snapshots`/`ptc`/`run_code` 各种传输适配（`ptcOnly`、`bridgeRoutes`、`soloCall`）——本仓库当前控制面只有 `search_history`/`read_history`/`update_core_memory`/`window_status`，没有"让模型执行压缩动作"的通道 | `penro-fold.js:1306-1340`、`penro-host.js` |
| **原位改写破坏 LOD 布局不变量** | dsh-live-compact 原位替换任意完成段；本仓库是 `[system][HEAVY][MID][LIGHT][work]` 严格布局，压缩只能"降级/合并"，不能任意位置留摘要节点 | `pyramid.ts:5-8`、`orchestrator.ts:850-960` |
| **shadow 存储量级过大** | `shadow.js` 5623 行处理多进程锁、容量轮转、Windows DACL、崩溃恢复；本仓库已有"会话日志即无损归档"路线（`LogIndex` + `search_history`），叠加 shadow 树是重复建设 | `shadow.js`、README 第 849–929 行 |
| **`spine-intent` 只是 RFC** | "让 agent 先声明意图/命名任务"在该仓库**未实现**，零代码引用；不能当作参考实现，只能当设计草案 | `docs/next-version-plan.md:42`，全仓 grep `spine-intent` 仅命中该文档 |
| **无章节/小节概念** | 通篇没有任何"chapter / section / milestone / subgoal"字段；只有 `group`/`range`/`todo` | 全仓检索 |

---

## 5. 明确的参考价值结论

**总体结论：参考价值中高，但"可借的"与"不能借的"界限很清楚。**

1. **能直接借的（高价值，低改造成本）**
   - **完成任务单位的结构化定义**（`groupsOf` / `foldRanges`：`complete` + 工具对平衡 + 用户轮次/系统消息为界）→ 可作为"小节边界"的确定性代理，落地到本仓库 `classifySurface` / `planNextTransition`
   - **`todo_write` 未完成计划保护**（`visibleTodoUpdates` / `protectedTodoIndex` / `revivesTodo`）→ 需求 3"任务完成后才压缩"的现成范式，零 LLM
   - **单位级收益门槛**（每段必须自付检查点成本，`profitable` / `minEconomicRelief` 的最小版本：≥256 token 且 ≥原段 1%）
   - **卡片类型隔离 + "没有合格摘要就原样保留"** → 缓解"摘要递归/摘要被当成普通节点再压"
   - **记录级 prompt 模板**（`Protected tail`、`Never span across entries`、`text:null`、`Keep numeric parameters ... verbatim`、`fidelityContract`）
   - **`archiveMisses` 累积反馈**（回读失败 → 抑制后续折叠）→ 可修本仓库 recall 自反馈问题的"阻尼"侧

2. **只能借思路、不能照搬的（成本高 / 与本仓库架构冲突）**
   - 全套缓存经济学（rates / cliff / billingMode / 在线 τ 估计）→ 需要价格与供应商信息，且会把 `packages/core` 的纯函数策略层变状态机；建议只借"单位级收益门槛"这一确定性近似
   - "模型通过工具执行折叠"的 L3 闭环（提示 + grant + 校验 ~1000 行）→ 本仓库没有这条控制通道，若要做需先加工具与授权基础设施，且与"确定性、无 LLM"的既有定位冲突
   - 独立 shadow 归档树 → 本仓库"日志即归档"更轻，重复建设不划算

3. **关于需求 3（先命名主线任务、拆解章节，章节完成时压缩）——没有现成参考实现**
   - 该仓库**没有**"任务命名 / 章节 / 小节 / 里程碑"机制，只有：
     - 机械结构边界（工具轮、用户轮），
     - `todo_write` 的"未完成计划保护"，
     - 一份**未实现**的 RFC（`spine-intent:v1` 意图 marker）。
   - 因此这是**空白区**：需要在本仓库自行设计。可借的设计先例只有两条：
     - "用宿主已有任务清单工具（`todo_write`）的状态作为分段/进展信号"（已实现，成熟）；
     - "让模型在动手前写一个固定格式的意图 marker，绑定到消息序号与工具调用"（RFC 草案，风险点见 `docs/next-version-plan.md` 的"副作用硬门禁"：不得写合成 user/assistant/turn/compaction 事件、不得污染 prefix cache 与官方压缩边界）。

4. **值得注意的一个反例**：该仓库自己也在文档里承认"让模型判断是否该折（skip if finishing soon）"只是一种提示侧的启发式，没有结构信号支撑。这从反面印证了"需要一个显式的任务/章节结构"这一需求方向是合理的——而它在该仓库里恰好是空白。

---

## 6. 参考文件清单

### 外部仓库（浅克隆于 `/tmp/dsh-live-compact-inspect`，未修改本仓库任何源码）

| 文件 | 作用 |
|---|---|
| `README.md`（931 行） | 完整的机制、阈值、配置、实测数据说明 |
| `README.en.md`（99 行） | 英文精简版 |
| `package.json` | 版本、peer 依赖、DSH 版本范围、导出表 |
| `index.js`（7988 行） | 主引擎：`selectNewestChunk`、`visibleTodoUpdates`、`protectedTodoIndex`、`handlePressure` 等 |
| `penro-fold.js`（1756 行） | **L3 核心**：`groupsOf`、`foldRanges`、`offer`、`execute`、`commit`、`<live_compact_notice>` |
| `penro-policy.js`（790 行） | **决策核心**：`PolicyController.decide`、`inventoryContext`、`isUserTurnBoundary`、`economicOccupancyFloor`、`minEconomicRelief` |
| `penro-estimators.js` | 在线估计器（τ、summaryRatio、payback 等） |
| `penro-rates.js` / `penro-presets.js` | 费率表与预设（latest / paper-v1 / experimental） |
| `shadow.js`（5623 行） | Shadow 归档、权限、轮转、事务锁、Windows DACL |
| `gate.js`（790 行） | 预设接管（`installPresetGate`）、共存让位 |
| `plan.js`（1980 行） | 工具轮切段、卡片构造、跳过长读、领班证据 |
| `raw.js`（1177 行） | 原始工具结果捕获/校验/回读 |
| `settings.js` / `summary-profile.js` / `cooldown.js` / `compact-prefix.js` | 配置解析、摘要档位、冷却、首步前缀优化 |
| `docs/next-version-plan.md` | **未实现 RFC**：`spine-intent:v1` 意图 marker、语义归档索引 |
| `CHANGELOG.md`（630 行） | 版本演进与社区 PR 记录 |

### 本仓库（对照用，只读）

| 文件 | 作用 |
|---|---|
| `packages/core/src/pyramid.ts` | 窗口预算、tier 分类、LSM 降级/合并（纯函数） |
| `packages/core/src/session-window.ts` | 收敛状态机：hysteresis / cooldown / turn-budget / saturated / fruitless |
| `packages/core/src/guards.ts` | 硬守卫：prefix / tail / reasoning / invalid-span |
| `packages/core/src/recall-block.ts` | Channel-1 召回块：签名门控与不可信渲染 |
| `packages/core/src/protocol.ts` | SPI 类型：`ClassifiedNode`、`Transition`、`HarnessHostPort`、`SessionLogPort` |
| `packages/runtime/src/orchestrator.ts` | `AttentionOrchestrator`：`handlePressure`、`observeStep`、`_injectRecallBlock`、`onTurnIdle` |
| `packages/runtime/src/prompt-protocol.ts` | `CONTEXT PROTOCOL` 系统提示段 |
| `packages/runtime/src/core-memory.ts` | `CoreMemoryStore`（`update_core_memory`） |
| `packages/adapter-dsh/src/engine.ts` | `compactIfNeeded` / `summarize` 覆写、`agent/pre-step`、`agent/status` 事件 |
| `packages/adapter-dsh/src/dsh-port.ts` | `classifyDshSurface`、`injectRecallBlock`、`commitSpan` |
| `packages/adapter-dsh/src/dsh-log-port.ts` | 事件读取与注入消息 |
| `packages/adapter-dsh/README.md`、`README.md`、`CHANGELOG.md` | 现状与版本说明 |
| `.phronia/tasks/01-02-dynamic-section-compaction/prd.md` | 当前任务 PRD |

### 相关 Spec

- `.phronia/spec/core/backend/`（策略层约束）
- `.phronia/spec/runtime/backend/`
- `.phronia/spec/dsh/backend/`
- `.phronia/spec/guides/`

## 7. Caveats / Not Found

- 外部仓库克隆于 2027-01-02 的最新 `main`（commit `d746c78`，标签 `v1.4.4`）；星标/issue 数为 GitHub API 当时快照。
- **未找到**任何"任务命名 / 章节拆解 / 小节"的实现或文档（除 `docs/next-version-plan.md` 的未实现 RFC `spine-intent`）。
- dsh-live-compact 的 `penro-*` 系列均改编自 Penro Loop v1.2.1，本报告只读其改编代码，未核对原论文 `arXiv:2612.27532` 的完整内容。
- `index.js` 体量极大（7988 行），本报告聚焦与压缩触发/摘要/持久化直接相关的路径，未逐行审计其 L2 切段算法（`selectNewestChunk` 内部的多个策略分支）。
