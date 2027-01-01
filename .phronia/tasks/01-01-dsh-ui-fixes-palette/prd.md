# 修复 DSH 设置页与运行态胶囊 UI 问题并更新配色方案

## Goal

修复 `@core-attention/dsh` 客户端在 DSH 0.4 中的可见 UI 缺陷（设置页主按钮文字不可见、运行态胶囊与浮层字号层级突兀等），并在 oil-ui-pro 视角下完成一轮 UI 审查，重做 Core Memory / HEAVY / MID / LIGHT / Work 分层配色，使其在亮色与暗色主题下都清晰、有层级、与宿主界面协调。

## 背景与调查结论（已完成仓库/宿主核查）

1. **保存按钮像一块纯黑、没有文字**
   - 根因在 `packages/adapter-dsh/src/client/styles.ts`：通用重置 `.ca-root button, .ca-root input, .ca-root select, .ca-root textarea { font: inherit; color: inherit; }`（特异性 0,1,1）压过了 `.ca-btn-primary { color: var(--dsw-alias-label-primary-foreground) }`（0,1,0），导致按钮文字继承 `--dsw-alias-label-primary`（亮色近黑），黑底黑字不可见。
   - 同一特异性问题还影响 `.ca-btn-danger`、`.ca-link-btn`（设置页链接和浮层“打开 Core Attention 设置”变黑）、以及 `.ca-pill-root button` 对 `.ca-status-pill` / `.ca-pop-icon-btn` / `.ca-pop-retry-btn` / `.ca-pop-link` 配色的覆盖。
   - 宿主 DSH 0.4 已确认定义 `--dsw-alias-button-primary-fill`、`--dsw-alias-button-primary-hover`、`--dsw-alias-label-primary-foreground`，无需兜底硬编码即可修复。

2. **运行态浮窗与底部百分比文字大小突兀**
   - 底部胶囊当前 28px 高、12.5px 字号，主数值 `font-weight: 500` 且用主文字色；宿主底栏（`31.4K tok · 缓存命中 50%`、`2%`）约 22px 高、11px 左右、次级灰色，胶囊在底栏里明显偏大偏重。
   - 浮层（360px 宽）混用 12 / 12.5 / 13 / 14 / 15px 五档字号，主数值 14px、标题 15px、指标值 14px，整体比宿主紧凑型 UI 偏大且层级跳跃。
   - 浮层“缓存命中率”副说明 `15,488 / 31,174 tokens · 2 次请求` 在双列宽度下把“2 次请求”拆成难看的半行换行。
   - 另审查发现：开关滑块垂直偏下 1px（`top: 4px`，轨道高 22px、滑块 16px，应为 3px）；`.ca-pill-root` 缺少 `--ca-success-text` 定义；分层颜色在设置预览条、图例圆点、胶囊 mini bar、浮层堆叠条/图例四处重复定义且 `core/heavy/mid/light` 只是主文字色的灰度混合、`work` 直接复用宿主蓝。

3. **配色方案需求（已确认：D 石墨灰 + 蓝 Work）**
   - Core Memory（最重要）使用严肃的墨色锚点。
   - Work（最活跃）使用鲜亮的蓝色（`#3b82f6` 亮色 / `#60a5fa` 暗色），不引入橙色或其他高攻击性暖色。
   - HEAVY / MID / LIGHT 使用中性石墨灰阶（亮色 `#374151` / `#6b7280` / `#d1d5db`，暗色 `#cbd5e1` / `#94a3b8` / `#64748b`），按明度递减表达层重要性；不引入绿/青等其他色相。
   - `other` 保持中性灰。
   - 分层配色统一为 `--ca-tier-*` 语义变量，同时覆盖亮色与 `body[data-ds-dark-theme]` 暗色主题，并复用到设置页预览条/图例、胶囊 mini bar、浮层堆叠条/图例。
   - 期间生成的效果图：`prototype/shots/graphite/light.png`、`prototype/shots/graphite/dark.png`（最终方案 D）；历史备选（暖色、蓝调、蓝绿、蓝灰）在 `prototype/shots/` 根目录与 `blue/`、`calm/`、`steel/` 子目录，仅作参考。

## 范围

### In Scope
- 修复 `styles.ts` 中按钮/输入/链接/胶囊控件被通用重置覆盖的颜色问题（改用零特异性 `:where()` 重置），确保保存按钮、危险按钮、链接、浮层图标按钮/重试/设置链接颜色正确。
- 重做运行态胶囊（`StatusPill`）与浮层（`StatusPopover`）的字号、行高、间距、高度：贴合宿主底栏与紧凑浮层的密度，建立稳定字号档位，消除“2 次请求”异常换行。
- 审查并修复本轮可见范围内的小 UI 缺陷：开关滑块 1px 偏移、`--ca-success-text` 缺失、浮层缓存指标文案布局。
- 新增 `--ca-tier-core / heavy / mid / light / work / other` 分层变量（含暗色主题值），替换四处重复颜色定义；更新设置页窗口预览、图例、胶囊 mini bar、浮层堆叠条与图例的着色。
- 同步检查相关文案（必要时调整 i18n 键但不改变语义，保持 zh/en 完整）。
- 运行构建、类型检查与现有测试；用可复现的页面截图（亮/暗主题、设置页保存栏、胶囊、浮层）验证。

### Out of Scope
- 不改业务逻辑、Host API、配置 schema、路由、会话状态机。
- 不改变设置页整体信息架构、Tab 划分、字段集合与交互流程。
- 不替换 DSH 宿主组件库/图标库，不修改宿主自身样式。
- 不把设置页的全局强调色（选中卡片、开关、焦点环、链接）改为 Work 蓝或其他自定义色；强调色仍用宿主 business 色，分层色只用于数据层。
- 不新增未在本任务中列出的页面或新功能。

## 验收标准

- [x] 亮色与暗色主题下，设置页“保存更改”主按钮文字清晰可见（黑底白字 / 白底黑字），禁用态可辨识；`还原`、链接按钮、危险按钮颜色符合设计。
- [x] 浮层内“暂停压缩”、关闭按钮、重试按钮、“打开 Core Attention 设置”链接恢复其预期前景色，不再被强制为主文字色。
- [x] 底部胶囊高度、字号、字重与宿主底栏协调（目标：24px 高、11.5px 字号、mini bar 更紧凑），主数值与副信息层级清楚，无突兀大号粗体。
- [x] 浮层形成统一紧凑字号档位（标题 14px、主数值 13–14px、正文/辅助 11.5–12px 等），整体明显比现状紧凑且层级稳定；缓存指标副信息不再出现“2 / 次请求”式断行。
- [x] 分层配色在设置页窗口预算预览条与图例、胶囊 mini bar、浮层堆叠条与图例四处一致；亮/暗主题下各段与背景对比可辨。
- [x] Core Memory 为严肃墨色，Work 为鲜亮蓝色，HEAVY/MID/LIGHT 为中性石墨灰阶且按明度递减，不出现绿/青/橙等额外色相，other 为中性灰。
- [x] 开关滑块在轨道内垂直居中；`--ca-success-text` 在浮层作用域可用。
- [x] `pnpm --filter @core-attention/dsh build`、`typecheck:client`、`pnpm --filter @core-attention/dsh test` 通过；不破坏其他包构建/测试。
- [x] 经 oil-ui-pro 视角完成一次主 Agent 自查（改动处及相邻元素、亮暗主题、窄宽度不溢出）；交付说明列出已修/未做事项。
