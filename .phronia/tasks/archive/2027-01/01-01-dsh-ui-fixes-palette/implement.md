# 执行计划：DSH UI 修复与石墨灰/蓝 Work 分层配色

前置：`task.py start` 之后开始；按顺序执行，每完成一项勾选。实现只改 `packages/adapter-dsh/src/client/` 下样式、i18n 与浮层缓存指标结构，以及新增样式回归测试；不改业务逻辑。

## Step 1 — CSS 特异性修复（styles.ts）

- [ ] 把 `.ca-root button, .ca-root input, .ca-root select, .ca-root textarea { font: inherit; color: inherit; }` 改为 `.ca-root :where(button, input, select, textarea) { ... }`。
- [ ] 把 `.ca-pill-root button, .ca-pill-root select { ... }` 改为 `.ca-pill-root :where(button, select) { ... }`。
- [ ] 核查 `.ca-btn-primary`、`.ca-btn-danger`、`.ca-link-btn`、`.ca-status-pill`、`.ca-pop-icon-btn`、`.ca-pop-retry-btn`、`.ca-pop-link` 的颜色规则在重置之后且能生效。
- [ ] 顺带把 `.ca-switch .ca-track::after` 的 `top: 4px` 改为 `3px`。

验证：搜索 CSS 字符串确认不再存在裸 `.ca-root button` / `.ca-root input` 的颜色重置。

## Step 2 — 分层色 token 与消费方统一（styles.ts）

- [ ] 在 `.ca-root` 与 `.ca-pill-root` 增加 `--ca-tier-core/heavy/mid/light/work/other`（值按 design §3.2）；`.ca-pill-root` 补 `--ca-success-text`。
- [ ] 增加 `body[data-ds-dark-theme] .ca-root, body[data-ds-dark-theme] .ca-pill-root` 暗色覆写（heavy `#cbd5e1` / mid `#94a3b8` / light `#64748b` / work `#60a5fa`）。
- [ ] 将 `.ca-window-seg.*`、`.ca-legend-dot.*`、`.ca-pill-seg.is-*`、`.ca-pop-seg.is-*`、`.ca-legend-dot.is-*` 的颜色全部替换为 `var(--ca-tier-*)`，删除旧灰度与 business 蓝定义，合并为按层级的规则组。
- [ ] 确认 `other` 使用 `--ca-tier-other`。

验证：`grep -n "ca-tier-" styles.ts` 看到定义 + 全部消费方；`grep -n "state-business-primary" styles.ts` 只在 UI 强调色（选中卡片、开关、焦点环、链接、chip pressed）出现，不出现在分层色规则。

## Step 3 — 胶囊排版收紧（styles.ts）

- [ ] 按 design §3.3 调整 `.ca-status-pill`（24px 高、padding 0 8px、gap 6px、11.5px/16px）、`.ca-pill-minibar`（24×5px）、`.ca-pill-values` gap 4px、`.ca-pill-retry` 22×22、badge 间距。
- [ ] 核对 aria/title/DOM 不动（不修改 StatusPill.tsx）。

## Step 4 — 浮层排版收紧 + 缓存指标布局（styles.ts / StatusPopover.tsx / i18n.ts）

- [ ] 按 design §3.4 调整 `.ca-status-popover` 及 `ca-pop-*` 字号、行高、间距、高度、宽度（340px、max-height 440px）。
- [ ] 新增 `.ca-pop-metric-label-row`、`.ca-pop-metric-count` 样式；`.ca-pop-freeze` 捕获 `.ca-btn-sm` 高度/字号。
- [ ] `StatusPopover.tsx` 缓存指标：请求次数放标签行右侧；副说明只显示 tokens；无请求时显示 `cacheEmpty`。
- [ ] `i18n.ts`：zh/en 的 `popover.metric.cacheSub` 改为 `{read} / {input} tokens`；新增 `popover.metric.cacheRequests`（zh `{count} 次请求` / en `{count} requests`）。
- [ ] 检查 `dictionaryParity` 测试仍通过（zh/en 键一致）。

## Step 5 — 回归测试（tests/styles.test.mjs）

- [ ] 新增 node:test：读取 `dist/client/styles.js`（或构建后的 `styles` 模块）中的 `CLIENT_CSS`，断言：
  - 包含 `.ca-root :where(button, input, select, textarea)` 重置，且不包含旧 `.ca-root button` 重置；
  - 包含 `--ca-tier-work` 亮色 `#3b82f6` 与暗色 `#60a5fa`；
  - 分层规则使用 `var(--ca-tier-`。
- [ ] 运行测试确认通过。

## Step 6 — 构建与检查

- [ ] `pnpm --filter @core-attention/dsh build`
- [ ] `pnpm --filter @core-attention/dsh run typecheck:client`
- [ ] `pnpm --filter @core-attention/dsh test`
- [ ] 如改动影响 monorepo 构建，再跑 `pnpm typecheck`（或 `pnpm build`）。

## Step 7 — 视觉验证与自查（oil-ui-pro）

- [ ] 在任务目录建临时预览（优先使用本机 `dsh` web/profile 实机；若不可行，建临时 HTML 壳注入 `CLIENT_CSS` + DSH token，复刻保存栏、胶囊、浮层 DOM），用 `/Users/magicdian/.agents/skills/oil-ui-pro/scripts/shoot.mjs` 或浏览器截图。
- [ ] 覆盖状态：亮色 + 暗色（`body[data-ds-dark-theme]`）、设置页保存栏（保存按钮/还原/链接）、胶囊（正常态）、浮层（用量/图例/指标/核心预览/控件/链接）、390px 窄屏。
- [ ] 自查：保存按钮文字清晰可见；浮层关闭/链接/重试颜色正常；胶囊与宿主底栏比例协调；浮层紧凑无异常换行；四处分层色一致；暗色可辨；无横向溢出或裁切。
- [ ] 修正发现的问题并复看。

## Step 8 — 审查与交付

- [ ] 用 oil-ui-pro 视角复核相邻元素与回归范围（设置页其他按钮、开关、图例、提示条）。
- [ ] 更新任务验收清单并勾选；如有必要更新 `.phronia/spec/dsh/frontend/` 记录本次设计约定（分量轻，保持简洁）。
- [ ] 汇报改动、验证结果、未做事项；按 Phronia 流程提交（需用户授权提交时）。

## 回滚点

- 每个 Step 后代码可构建；整体改动集中在 4 个源文件 + 1 个测试文件，回滚用 `git revert` 单提交。
