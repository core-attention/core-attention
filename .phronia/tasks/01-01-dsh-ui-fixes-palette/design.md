# 设计：DSH 设置页与运行态胶囊 UI 修复 + 石墨灰 / 蓝 Work 分层配色

**意图**：优化 UI（存量项目）；**档位**：升级（重新决定字号层级与分层色彩，保留设置页结构、宿主 token 体系与 DSH 品牌资产）；**阶段**：设计完成，待用户确认后实现。

## 1. 规范体检结论

- 现有规范（宿主 `--dsw-*` token、上一条 `dsh-settings-ui` 任务的设置页结构、组件命名与无障碍约定）是好的品牌/系统资产，保留。
- 问题属于“页面没做到位 + 分层色彩是偶然默认值”：
  - 通用 CSS 重置特异性写错，导致按钮/链接颜色失效（实现缺陷）。
  - 胶囊/浮层字号未按宿主密度校准，混用多档偏大字号（实现缺陷）。
  - 分层颜色只是主文字色灰度 + 宿主蓝，未承担“Core 严肃 / Work 活跃”的语义（本轮按用户确认的 D 方案升级：Core 墨色 + HEAVY/MID/LIGHT 中性石墨灰阶 + Work 鲜亮蓝）。
- 不改设置页信息架构、Tab、字段与交互；不引入新的组件库/图标库/字体。

## 2. 修改文件与职责

| 文件 | 改动 |
| --- | --- |
| `packages/adapter-dsh/src/client/styles.ts` | 特异性修复；定义 `--ca-tier-*`（亮/暗）；统一分层色消费方；胶囊与浮层字号/间距/尺寸收紧；开关滑块居中；浮层作用域补 `--ca-success-text`；新增指标标签行样式。 |
| `packages/adapter-dsh/src/client/pill/StatusPopover.tsx` | 缓存指标结构：请求次数移到指标标签行右侧，副说明只显示 tokens 分母/分子。不触碰轮询或控制逻辑。 |
| `packages/adapter-dsh/src/client/i18n.ts` | 修改 `popover.metric.cacheSub` 为 `{read} / {input} tokens`；新增 `popover.metric.cacheRequests`（zh/en）。 |
| `packages/adapter-dsh/tests/styles.test.mjs`（新增） | 回归守卫：CSS 字符串包含零特异性 `:where(...)` 重置、包含 `--ca-tier-work` 亮/暗值、不再出现 `.ca-root button` 旧重置；所有分层消费方均使用 `var(--ca-tier-`。 |

不改动：`StatusPill.tsx`、`pill-model.ts`、`SettingsPage.tsx`、Host 路由/配置 schema/业务逻辑。若实现中发现必须改结构，先回到本设计更新。

## 3. CSS 设计

### 3.1 特异性修复

```css
.ca-root :where(button, input, select, textarea) {
  font: inherit;
  color: inherit;
}
```

```css
.ca-pill-root :where(button, select) {
  font: inherit;
  color: inherit;
}
```

- `:where()` 贡献 0 特异性，整体 (0,1,0)，与 `.ca-btn-primary` 等 (0,1,0) 相同；因重置位于样式表前部，后续类规则胜出。
- 不删除重置本身：`font: inherit` 仍是按钮/输入继承宿主字体的基础；只修正颜色覆盖。
- `cursor: pointer` 规则保留不影响颜色。

### 3.2 分层色 token

在 `.ca-root` 与 `.ca-pill-root` 共享作用域定义（两处各写一份，或合并为 `.ca-root, .ca-pill-root` 公共块；保持与现有分块结构兼容）：

```css
.ca-root,
.ca-pill-root {
  --ca-tier-core: var(--dsw-alias-label-primary);
  --ca-tier-heavy: #374151;
  --ca-tier-mid: #6b7280;
  --ca-tier-light: #d1d5db;
  --ca-tier-work: #3b82f6;
  --ca-tier-other: color-mix(in srgb, var(--dsw-alias-label-tertiary) 68%, var(--dsw-alias-bg-base));
}

body[data-ds-dark-theme] .ca-root,
body[data-ds-dark-theme] .ca-pill-root {
  --ca-tier-heavy: #cbd5e1;
  --ca-tier-mid: #94a3b8;
  --ca-tier-light: #64748b;
  --ca-tier-work: #60a5fa;
}
```

- 亮色：Core 墨色；HEAVY/MID/LIGHT 中性石墨灰阶（#374151 → #6b7280 → #d1d5db）按明度递减；Work 鲜亮蓝 `#3b82f6`，是整个分层里唯一的彩色。
- 暗色：Core 跟随 `label-primary` 自动反色为近白；HEAVY/MID/LIGHT 石墨灰阶改为在暗底上可辨的 `#cbd5e1` → `#94a3b8` → `#64748b`；Work 提亮为 `#60a5fa`。
- 不引入绿/青/橙等额外色相（此前暖色与蓝绿方案已按用户反馈否决）。
- other 使用 `--ca-tier-other` 公式，天然适配亮/暗。
- 消费方合并为单一规则组：

```css
.ca-window-seg.core, .ca-legend-dot.core,
.ca-pill-seg.is-core, .ca-pop-seg.is-core, .ca-legend-dot.is-core { background: var(--ca-tier-core); }
/* heavy / mid / light / work / other 同理 */
```

并删除原先的灰度 `color-mix(...)` 与 `state-business-primary` 分层色定义。

### 3.3 胶囊（StatusPill）排版

| 属性 | 现状 | 改为 |
| --- | --- | --- |
| `.ca-status-pill` 高度 | 28px | 24px |
| padding / gap | 0 10px / 8px | 0 8px / 6px |
| font-size / line-height | 12.5px / 20px | 11.5px / 16px |
| `.ca-pill-minibar` | 30×6px | 24×5px |
| `.ca-pill-values` gap | 5px | 4px |
| `.ca-pill-number` | 主文字色 500 | 保持颜色，字重 500，继承 11.5px |
| `.ca-pill-retry` | 24×24 | 22×22 |
| `.ca-pill-badge` gap/图标 | 3px / 11px | 2px，图标 10px（仅样式收紧，组件 size 可保持默认） |

不改变 pill 的 DOM、aria、title 与状态推导。

### 3.4 浮层（StatusPopover）排版

统一档位：11px（眉标/计数/版本/提示）/ 11.5px（标签、图例、副说明、注释）/ 12px（正文、选择器、链接）/ 13px（指标值、用量值）/ 14px（标题）。

| 选择器 | 现状 | 改为 |
| --- | --- | --- |
| `.ca-status-popover` | width min(360px, …), max-height min(60vh, 480px) | width min(340px, …), max-height min(60vh, 440px), border-radius 12px, 明确 `font-size: 12px; line-height: 18px;` |
| `.ca-pop-head` | padding 14 16 10 | 12 14 8 |
| `.ca-pop-eyebrow` | 12/18 | 11/16 |
| `.ca-pop-title` | 15/24 600 | 14/20 600 |
| `.ca-pop-icon-btn` | 28×28 radius 8 | 26×26 radius 7 |
| `.ca-pop-body` | padding 0 16 4 | 0 14 2 |
| `.ca-pop-usage-head` | margin-bottom 7 | 6 |
| `.ca-pop-usage-label` | 12.5/20 | 11.5/16 |
| `.ca-pop-usage-value` | 14/22 500 | 13/18 600 |
| `.ca-pop-usage-unit` | 12 | 11 |
| `.ca-pop-bar` | height 10 radius 5 | height 8 radius 4 |
| `.ca-pop-legend` | 12/18, gap 4 10, margin 7 | 11.5/16, gap 4 10, margin 6 |
| `.ca-legend-dot` | 8×8 | 7×7 |
| `.ca-pop-metrics` | margin 14, padding 12, gap 12 | margin 12, padding 10, gap 10 |
| `.ca-pop-metric-label` | 12/18 | 11.5/16 |
| 新增 `.ca-pop-metric-label-row` / `.ca-pop-metric-count` | — | flex 基线对齐、gap 6；count 11px secondary nowrap |
| `.ca-pop-metric-value` | 14/22 500 | 13/18 500 |
| `.ca-pop-metric-sub` | 12/18 | 11.5/16 |
| `.ca-pop-core` | margin 14 padding 12 | 12 / 10 |
| `.ca-pop-core-head` | 12.5/20 | 11.5/16 |
| `.ca-pop-core-count` | 12 | 11 |
| `.ca-pop-core-body` | 13/1.6, padding 8 10, max-height 108 | 12/1.55, padding 7 9, max-height 96 |
| `.ca-pop-core-empty` | 12.5/1.55, padding 8 10 | 11.5/1.5, padding 7 9 |
| `.ca-pop-footer-wrap` | padding 0 16 14 | 0 14 12 |
| `.ca-pop-controls` | padding-top 10 gap 8 | 8 / 6 |
| `.ca-pop-freeze` | min-width 92 | min-width 84; 捕获 `.ca-btn-sm` 为 28px 高、12px 字号 |
| `.ca-pop-preset .ca-field-label` | 12.5/20 | 11.5/16 |
| `.ca-pop-select` | height 32, font 12.5/20, padding 0 8 | height 28, font 12/16, padding 0 6, radius 7 |
| `.ca-pop-note` | 12/1.55 | 11/1.5 |
| `.ca-pop-footer` | margin 12 padding 10 | 10 / 8 |
| `.ca-pop-link` | 13/20 | 12/18 |
| `.ca-pop-version` | 12 | 11 |
| 错误/空/加载/横幅 | 12.5–13 | 11.5–12，同步收紧 padding |
| 移动端 `<=560px` | select 36/16 | select 32/16（保持可点） |

### 3.5 缓存指标布局（不对称换行）

`StatusPopover.tsx` 的缓存指标改为：

```tsx
<div className="ca-pop-metric">
  <span className="ca-pop-metric-label-row">
    <span className="ca-pop-metric-label">{t('popover.metric.cache')}</span>
    {cacheHasRequests ? (
      <span className="ca-pop-metric-count ca-tabular">
        {t('popover.metric.cacheRequests', { count: formatInt(view.cache.requests) })}
      </span>
    ) : null}
  </span>
  <span className="ca-pop-metric-value ca-tabular">{formatHitRate(view.cache)}</span>
  <span className="ca-pop-metric-sub ca-tabular">
    {cacheHasRequests
      ? t('popover.metric.cacheSub', { read: formatInt(view.cache.cacheReadTokens), input: formatInt(view.cache.inputTokens) })
      : t('popover.metric.cacheEmpty')}
  </span>
</div>
```

- `popover.metric.cacheSub`：zh/en 改为 `'{read} / {input} tokens'`。
- 新增 `popover.metric.cacheRequests`：zh `'{count} 次请求'`，en `'{count} requests'`。
- 340px 宽双列下 tokens 行约 135px，不再折行；数字很大时仍允许自然换行，不截断。

### 3.6 其他修复

- `.ca-switch .ca-track::after { top: 3px; }`（原 4px）。
- `.ca-pill-root` 增加 `--ca-success-text`（与 `.ca-root` 相同的 color-mix 公式）与 `--ca-tier-*` 声明。
- 保留 `prefers-reduced-motion`、容器查询、焦点环与 aria 语义不变。

## 4. 兼容性与风险

- 纯 CSS/展示文案修改，无 API/配置/状态变更；暗色主题依赖已确认的 `body[data-ds-dark-theme]`，若宿主未来改选择器，仅暗色分层色回退为亮色值，不影响可用性。
- 分层色使用固定的中性灰阶与蓝 hex 是用户确认的设计输入，其余 UI 仍全部走宿主 token；仅 4 个暗色覆写值。
- 视觉回归风险：字号收紧可能让浮层内容更矮、更紧凑；需在亮/暗、340px 浮层、390px 窄屏、设置页 1280px 桌面逐项截图检查无溢出/裁切。
- 回滚：单次提交内集中修改，`git revert` 即可恢复。

## 5. 验证计划

1. `pnpm --filter @core-attention/dsh build`（tsc + 客户端 esbuild）与 `pnpm --filter @core-attention/dsh run typecheck:client`。
2. `pnpm --filter @core-attention/dsh test`（含新增样式回归测试）；必要时 `pnpm --filter @core-attention/core test` 抽查。
3. 视觉验证：优先在本地 DSH web profile 加载重建后的插件实机截图；若不可行，用任务内临时 HTML 预览壳（注入构建出的 `CLIENT_CSS` 与 DSH token，复刻设置页保存栏、胶囊、浮层关键 DOM）配合 oil-ui-pro `shoot.mjs` 截取亮/暗主题与 1280/390 宽度，对比修改前后并自查相邻元素。
4. oil-ui-pro 主 Agent 自查：确认保存按钮文字可见、浮层链接/关闭按钮颜色恢复、胶囊不再突兀、四种视图分层色一致、暗色可辨、窄屏无横向溢出。

## 6. 验收对照

见 `prd.md` 验收标准逐项勾验；交付说明列明已修项与未独立评审说明（如未派隔离评审）。
