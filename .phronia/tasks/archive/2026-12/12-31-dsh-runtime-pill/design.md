# 客户端设计：运行时状态浮窗

## 1. 意图与设计（oil-ui-pro）

- **意图**：存量项目 / 加新功能；视觉沿用 DSH 输入区与浮层语言。
- **立场**：顺手——用户在看会话/输入时原地看到状态并控制，不新开页面。
- **方向**：安静的运行态仪表。胶囊常态只有一条迷你堆叠条 + 两个数字，不抢输入区注意力；详情在点击后的一次性浮层里完整展开；只在超预算或冻结时用文字/图标 + 状态色提示。
- **六行对应**：
  1. 用户与任务：DSH Web/Desktop 会话用户，在长会话中查看压缩状态、在敏感会话中临时暂停压缩。主视口桌面会话窗口，窄屏可用。
  2. 主角与主动作：胶囊（用量/上限·命中率）为主角，主动作点击展开；浮层内主动作是 Freeze/恢复，其余为查看/次级操作。
  3. 基线与偏离：沿用 composer dock 的 ambient 单行区域与宿主浮层行为（portal、翻转、Esc、焦点归还）；偏离：dock 中常驻一个业务状态胶囊，但保持高度与低调样式，不挤压输入栏。
  4. 方向："把压缩状态与控制权放在离会话最近的地方，安静地显示、明确地控制。"
  5. 字体/色彩/主视觉：继承宿主字体与 `--dsw-*` token；主视觉是迷你堆叠条（中性灰阶 + 唯一强调色，与设置页窗口条一致）；状态色只给超预算/冻结并配文字/图标。
  6. 动效与状态：展开 120–180ms ease-out；加载保留上次值；失败就地重试；超预算静态警示；Freeze 显示暂停标记；reduced-motion 移除过渡。
- **方案卡**：见父任务 `design.md` §4.4。

## 2. 组件结构

```
packages/adapter-dsh/src/client/
  pill/
    index.tsx          // registerDockPill(ctx, hooks)
    StatusPill.tsx     // 胶囊 button + mini stacked bar
    StatusPopover.tsx  // portal dialog：用量、堆叠条、统计、Core Memory、控制
    pill-model.ts      // 数据映射/格式化/状态派生（纯函数，可单测）
    useSessionStatus.ts// 轮询/事件触发刷新、Abort、缓存上次成功数据
```

- 复用设置 UI 子任务的 `styles.ts` token 规则与 `host-api.ts`（或各自独立后在集成时抽出共享 `client/shared`）。
- 注册：
  ```ts
  ctx.slots.inject('conversation.composer.dock', () =>
    ctx.slots.register(
      { name: 'conversation.composer.dock', id: 'core-attention-status', order: 10, locale: NS, inject: (sessionId) => ({ hooks: { ... } }) },
      props => h(StatusPill, props)
    ))
  ```
  仅当 `sessionId` 存在时渲染；用 `entrySeated`/一次性 effect 防止 HMR 重复注册。
- `ui.showStatusPill`：通过 `configForms`（与设置 UI 相同的 entryId 探测）读取；快照 unavailable 时默认显示；变化即时显隐（不在渲染中抛错，组件卸载时清理轮询）。

## 3. 数据与状态

### 3.1 数据模型

Host `/session-status` 返回（见父 `design.md` §3.3）：
```ts
interface SessionStatusValue {
  sessionId: string
  available?: boolean
  asOf?: number
  total: number
  cap: number
  overBudget: boolean
  tiers: Record<string, { tokens: number; count: number }>
  transitions: { demotions: number; merges: number; localFolds: number; llmFolds: number; offloads: number }
  declined: Record<string, number>
  saturated: boolean
  cache?: { requests: number; inputTokens: number; cacheReadTokens: number; uncachedInputTokens: number; cacheHitRate: number }
  frozen: boolean
  overridePreset: string | null
  effectivePreset: string
  coreMemory?: string
}
```
- 映射到视图模型（`pill-model.ts`）：
  - `usageLabel = formatTokens(total) + ' / ' + formatTokens(cap)`；
  - `hitRate = cache && cache.requests > 0 ? (cache.cacheHitRate * 100).toFixed(1) + '%' : '—'`；
  - 分层条：配置额度来自 `/status`（`effectiveSettings.plan`）或使用 `tiers` 实际值？设计：堆叠条以**实际用量** `tiers` 为主（`system`/`work`/`HEAVY`/`MID`/`LIGHT` + 其他归并），并在标题显示总用量/上限；配置额度可由 `/status` 的 plan 提供用于上限标注。若 `/status` 不可用只显示实际用量条；不伪造 coreMemory 用量（`coreMemory` 是配置额度，实际文本含在 system 中，图中可用图例/标注说明）。
  - `declinedTotal = sum(declined values)`；`transitionList` 只显示 >0 的项。
  - Freeze 状态来自 `frozen`；临时预设显示 `overridePreset ?? effectivePreset ?? '默认'`。
- 纯函数单测：`formatTokens`（K/M 边界）、`hitRate`（无 cache/0 请求）、`buildSegments`（未知 kind 归并、light=0 隐藏）、`declinedTotal`、`derivePillState`（正常/超预算/冻结/不可用/加载/失败）。

### 3.2 刷新策略

- `useSessionStatus(sessionId, enabled)`：
  - 挂载/`sessionId` 变化时立即请求；无 sessionId 不请求。
  - 触发刷新：DSH 标准 props 中的 `useSession`/`useSessionStatus` 状态变化（running/idle 等变化时触发一次）、popover 打开期间每 3s 轮询、窗口 `visibilitychange` 恢复可见时。
  - 关闭 popover 时停止轮询；组件卸载/切换 session 时 `AbortController.abort()` + 清 timer。
  - 并发控制：同一时刻至多一个 in-flight 请求；只接受最新 session/请求序号的响应（避免晚到覆盖）。
  - 失败：保留上次成功数据，`error` 状态 + 重试按钮；首次失败且无数据时胶囊显示 `—`（不可用时显示不可用态，不抛出）。
- 控制动作：`freeze/unfreeze` 与 `set-preset/clear-preset` 调 `/session-control`；请求期间对应控件 disabled + busy；成功用返回值更新本地状态并再拉一次 `/session-status`；失败恢复原状态并显示错误文案（就地）。

## 4. 界面结构（视觉/布局）

### 4.1 胶囊（`conversation.composer.dock` 内）

```
[ ▁▂▁▂  54K / 90K · 97.4% ]      [⏸ 已暂停]（仅 frozen）
```
- 容器：`display:inline-flex; align-items:center; gap:8px; height:28px; padding:0 10px; border-radius:14px;` 背景/边框用宿主浮层/次级面 token（如 `--dsw-alias-bg-layer-2`、`--dsw-alias-border-l2`），与 dock 其他内容对齐；不占满整行，最多一行；dock 内可与其他 ambient 项并排，必要时 `flex-wrap`。
- 迷你堆叠条：宽 28–36px、高 6px，圆角 3px；段颜色：核心/work 用强调色或中性，tier 用不同灰阶；`aria-hidden`（数值已有文本）。
- 文本：`tabular-nums`，13px/1.4；超预算时数值加告警色 + `超预算` 文字（可用小标签）；frozen 显示暂停图标（内联 SVG）+ `已暂停`。
- 交互：button 语义，hover 背景 `--dsw-alias-interactive-bg-hover`，focus-visible 宿主焦点环；`aria-haspopup="dialog"`、`aria-expanded`、`title`/tooltip 显示完整 `total / cap` 与命中率。
- 失败：小重试图标按钮（或胶囊内 `重试` 文字按钮，不弹 toast）；无数据/不可用：不渲染或显示 `Core Attention —` 的静态胶囊（避免闪烁跳动）。

### 4.2 浮层（portal 到 `document.body`）

```
┌ Core Attention · 当前会话 ─────────────── × ┐
│ 窗口用量  54,120 / 90,112 tokens            │
│ [Core][HEAVY][MID][LIGHT][Work]  ← 堆叠条   │
│ 图例：HEAVY 8K · MID 8K · LIGHT 0 · Work 36K · 其他 2K │
│ 缓存命中率 97.4%  (52K / 54K · 3 次请求)     │
│ 本会话：降级 1 · 合并 0 · 本地折叠 2 · 卸载 1 · 拒绝 4 │
│ ┌ Core Memory 只读预览 ──────────────────┐ │
│ │ ...（限高滚动/截断）                     │ │
│ └────────────────────────────────────────┘ │
│ [暂停压缩]  [临时预设: 跟随全局（fusion）▾]   │
│ 打开 Core Attention 设置 →                  │
└─────────────────────────────────────────────┘
```
- 尺寸：宽 `min(360px, calc(100vw - 16px))`，内容自适应高度；最大高度 `min(60vh, 480px)`，正文区域 `overflow:auto`（唯一滚动区，避免整页滚动）；标题栏固定、底部动作区固定。
- 定位：以胶囊 `getBoundingClientRect()` 计算，优先显示在胶囊上方（dock 在底部，空间不足翻转下方），水平与胶囊对齐并 clamp 到视口 8px 安全边距；`position: fixed`；监听 resize/scroll（捕获滚动容器）重新定位；胶囊消失时关闭。
- 背景/边框/阴影使用宿主浮层 token（`--dsw-alias-bg-layer-1`、`--dsw-alias-border-l2`、`--dsw-shadow-lv2` 等）；圆角与宿主 popover 一致（8–12px）。
- 交互：`role="dialog"`、`aria-labelledby` 指向标题；打开时焦点到关闭按钮或首个可操作控件；Esc 关闭并归还胶囊焦点；点击外部关闭；关闭清理 listeners；不做多层嵌套浮层/确认框（Freeze 可逆直接执行，无需确认；临时预设选完即关下拉或留在浮层）。
- 状态：
  - 加载首次：骨架占位保持最终高度（数值 `—`）。
  - 刷新中：保留旧值，标题旁小 loading 指示（不整块替换）。
  - 失败：局部错误条 + 重试；保留旧数据可用。
  - 超预算：用量数字告警色 + `超预算` 文案。
  - 冻结：明显但不刺眼的状态行 `已暂停压缩（常规压缩跳过，overflow 仍兜底）`，按钮文字变 `恢复压缩`。
  - 不可用：`当前会话不可用` 空态 + 关闭按钮。
  - Core Memory 空：`尚未写入 Core Memory` 说明。
- 可访问性：所有按钮可键盘操作；自定义下拉（临时预设）用原生 `<select>` 样式化或实现 listbox 键盘语义，简单优先原生 select；焦点环可见；颜色不作为唯一状态表达。

### 4.3 设置入口

- `打开 Core Attention 设置`：`ctx.get('pluginNavigation')?.openBundle?.('@core-attention/dsh')`；不可用时隐藏该入口（不显示死按钮）。若设置卡片尚未实现，链接仍可打开插件详情页。

## 5. 验证与评审（oil-ui-pro）

- 本地 fixture 用真实结构/样例数据截取：胶囊常态、超预算、冻结、加载、失败；浮层默认、长 Core Memory、窄屏（390px）。先 `shoot.mjs` lint 再人工看图。
- 真实 DSH Web 冒烟：
  - 对比 `/session-status` 与 `window_status` 工具返回值一致；
  - 触发压力/或构造测试配置验证 Freeze 时不再压缩、恢复后继续；
  - 临时预设仅影响当前会话（另一会话/设置页全局不变）；
  - 切换会话、关闭/重开浮层、快速连续打开无定时器/请求泄漏（可在 devtools/日志确认）；
  - Esc 焦点归还、点击外部关闭、滚动/缩放重定位、窄屏无溢出。
- 独立视觉评审（工作区领域补充）一轮 + 轻量 UX 走查；按影响修复并复看。
- 交付说明：方向/改动/动效/评审结果/证据位置；标明未做项（如不持久化 Freeze 状态、不提供跨会话概览）。
