# DSH 会话运行态浮窗与快捷控制

## Goal

在 DSH 会话输入区挂载 Core Attention 运行时状态浮窗：单行胶囊展示当前窗口用量/上限与缓存命中率，展开浮层查看分层分布、压缩/卸载统计与 Core Memory 只读预览，并支持会话级暂停压缩（Freeze）与临时预设切换。

## 范围

- 客户端：注册 `conversation.composer.dock`（list, session scope）胶囊组件与 portal popover；复用设置界面子任务的构建链、样式与 Host API 封装（若并行开发则先按契约实现独立模块，集成时合并）。
- Host API（由后端子任务提供，本任务消费）：`/session-status`、`/session-control`。
- 不实现全局设置卡片本身（由 `12-31-dsh-settings-ui` 负责），只提供"打开设置"入口与 `ui.showStatusPill` 显隐判断。

## 界面方案（oil-ui-pro）

- **意图**：存量项目 / 加新功能（会话输入区新增运行态控件）；视觉沿用 DSH 输入区与浮层语言，不新开页面。
- **立场**：顺手（在会话原地查看与控制）；入口：composer 下方 dock（`conversation.composer.dock`）的胶囊；步骤：看到胶囊 → 点击展开浮层 → 查看分层/缓存/统计/Core Memory → Freeze/恢复或临时换预设 → 点击外部/Esc 关闭。
- **方向**：安静的运行态仪表——单行中性胶囊，只在超预算/已冻结时用状态色与文字提示；浮层是紧凑的一屏卡片式面板，不打断输入。
- **视觉**：沿用 DSH `--dsw-*` token；胶囊与浮层表面使用宿主浮层背景/边框/阴影 token；迷你堆叠条用中性灰阶 + 唯一强调色（与设置页窗口条一致）；数字 `tabular-nums`；状态不单靠颜色（配文字/图标）。
- **动效与状态**：胶囊常态无动效；hover/focus 有 100ms 反馈；浮层展开 120–180ms ease-out（reduced-motion 关闭）；加载保留上次值不跳动；失败显示小重试按钮；超预算静态警示；Freeze 显示暂停图标/文字。

## 需求

- R1 胶囊挂载：`conversation.composer.dock` 注册新 list entry（id `core-attention-status`，order 10，locale `core-attention`），不替换/遮蔽其他 slot；在无 session 或无 composer 场景不渲染/不报错。
- R2 显示：紧凑格式 `54K / 90K · 97.4%`（token 缩写、命中率一位小数）；有迷你堆叠条；超预算显示 `超预算` 文字/图标，Freeze 显示暂停标识；悬浮 tooltip 给完整数值；`ui.showStatusPill=false` 时隐藏（从 configForms 快照读取，配置不可用时默认显示）。
- R3 数据：通过 `/session-status` 获取 `total/cap/overBudget/tiers/transitions/declined/saturated/cache/frozen/overridePreset/effectivePreset/coreMemory`；会话切换/状态变化时刷新；popover 打开期间低频刷新（如 3s）并在关闭/卸载时清理定时器与 aborted 请求；失败保留最后数据 + 可重试。
- R4 浮层：portal 到 `document.body`，按胶囊矩形定位（空间不足翻转/平移，保留 8px 视口安全边距，窗口滚动/缩放重新定位）；内容包含：
  - 用量标题与 `总用量 / 上限`；
  - 分层堆叠条与图例/数值：Core Memory（配置额度与实际 system 归属需按后端字段映射）、HEAVY、MID、LIGHT、Work（及"其他"汇总实际 tiers 中未知 kind）；
  - 缓存命中率与 `cacheReadTokens/inputTokens`、请求数；
  - 本会话统计：demotions/merges/localFolds/llmFolds/offloads、declined 合计或主要拒绝原因；
  - Core Memory 只读预览（无内容显示空态；长文限高滚动或截断）；
  - 控制：`暂停压缩 / 恢复压缩` 开关（调用 `/session-control` `freeze`/`unfreeze`）；`临时预设` 选择（跟随全局 / tight / fusion 隐含于全局 / long / ultra，调用 `set-preset`/`clear-preset`；不包含 observe 模式，暂停用 Freeze），标注"仅当前会话，不改全局配置"；
  - `打开 Core Attention 设置` 链接（`pluginNavigation.openBundle('@core-attention/dsh')` 可选，不可用则隐藏或打开插件页失败提示）。
- R5 交互与可访问性：胶囊为原生 button，`aria-haspopup="dialog"`、`aria-expanded`、可访问名称含用量与命中率；浮层 `role="dialog"` + 标题关联；打开时焦点移入浮层（或首个可用控件），Esc 关闭并焦点归还胶囊，点击外部关闭；Tab 不逃出（或至少顺序合理，用简单 focus trap 或可访问 modal 语义）；控制按钮禁用期间保留尺寸并标注进行中。
- R6 错误与边界：session 不存在/已结束（`available:false`）时胶囊显示 `—`/不显示数值并可提示不可用；请求失败显示重试；Freeze 失败回滚 UI 状态并显示原因；临时预设非法值防御；Core Memory 长文本/包含换行安全渲染（纯文本，不执行 HTML）。
- R7 测试：格式化/映射/状态逻辑纯函数单测；构建与类型检查通过；手动在 DSH Web 验证数值与 `window_status`/`session-status` 一致、Freeze 生效与恢复、临时预设只影响当前会话、Esc/焦点/窄屏。

## 验收标准

- [ ] 会话输入区 dock 出现胶囊，显示 `用量 / 上限 · 命中率` 与迷你堆叠条；`ui.showStatusPill=false` 后隐藏。
- [ ] 展开浮层正确显示分层分布、缓存、统计、Core Memory 预览；数据与 Host `/session-status`（及 `window_status` 工具）一致。
- [ ] Freeze 后该会话不再触发常规压力压缩/卸载（context-overflow 兜底按设计语义），按钮变为恢复；恢复后重新允许压缩；状态与 UI 同步。
- [ ] 临时预设切换只影响当前会话，其他会话/设置页全局预设不变；清除覆盖后恢复全局预设。
- [ ] 请求失败保留上次数值并可重试；session 不可用时胶囊与浮层有明确空态；关闭浮层后无定时器/请求泄漏。
- [ ] 浮层 portal 到 body，不被 composer 裁切；窄屏（390px）不溢出；Esc 关闭并归还焦点；键盘可操作全部控件；无控制台错误。
- [ ] `pnpm --filter @core-attention/dsh build` / `typecheck:client` / `pnpm check` 通过；`core/runtime` 无 React/DOM 依赖。
