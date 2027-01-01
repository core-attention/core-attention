# 调研记录：DSH 0.4 客户端 UI 问题与宿主 token

## 证据来源

- 用户提供的两张 DSH 0.4 截图（设置页底部保存栏、会话底栏胶囊与浮层）。
- 仓库代码：`packages/adapter-dsh/src/client/styles.ts`、`components/SettingsPage.tsx`、`pill/StatusPill.tsx`、`pill/StatusPopover.tsx`、`i18n.ts`。
- 宿主安装包：`/Applications/DeepSeek Harness.app/Contents/Resources/app.asar`（字符串检索确认 DSH 0.4 的 CSS 变量与主题选择器）。
- 上一条 UI 任务归档：`.phronia/tasks/archive/2026-12/12-31-dsh-settings-ui/`（原型与 token 基线）。

## 宿主 DSH 0.4 已确认的 token（无需硬编码兜底）

| Token | 亮色/暗色定义 |
| --- | --- |
| `--dsw-alias-button-primary-fill` | `var(--dsw-alias-brand-primary)` |
| `--dsw-alias-brand-primary` | 亮色 `var(--dsw-static-neutral-bluish-1000)` (#0f1115 附近)；暗色 `var(--dsw-static-neutral-bluish-50)` (#f9fafb) |
| `--dsw-alias-label-primary-foreground` | 亮色 `bluish-00` (#fff)；暗色 `bluish-1000` (#0f1115) |
| `--dsw-alias-label-primary` | 亮色近黑，暗色近白 |
| `--dsw-alias-label-secondary` / `tertiary` | 次级/三级文字灰 |
| `--dsw-alias-state-business-primary` / `tertiary` | DeepSeek 品牌蓝及其浅底 |
| 暗色主题选择器 | `body[data-ds-dark-theme]`（宿主 bundle 中确认） |

## 缺陷清单

### 1. 按钮/链接颜色被通用重置覆盖（P1，用户可见）

`styles.ts`：

```css
.ca-root button,
.ca-root input,
.ca-root select,
.ca-root textarea {
  font: inherit;
  color: inherit;
}
```

`.ca-root button` 特异性为 (0,1,1)，压过后续单类选择器 (0,1,0)：

- `.ca-btn-primary { color: var(--dsw-alias-label-primary-foreground) }` → 被覆盖为继承的主文字色（亮色近黑），黑底黑字 → **保存按钮看起来是一块纯黑**。
- `.ca-btn-danger`、`.ca-link-btn` → 同样失效（链接变主文字色）。
- `.ca-pill-root button` (0,1,1) → 覆盖 `.ca-status-pill`（次级灰/不可用态）、`.ca-pop-icon-btn`（关闭按钮）、`.ca-pop-retry-btn`、`.ca-pop-link`（“打开 Core Attention 设置”链接本应为 link 色）。

修复方向：把重置改为零特异性 `.ca-root :where(button, input, select, textarea) { font: inherit; color: inherit; }`（及 `.ca-pill-root :where(button, select)`），后续类选择器按源码顺序生效。宿主 token 已存在，不需要 `!important` 或新硬编码颜色。

### 2. 胶囊与浮层字号偏大、层级跳跃（用户可见）

现状（CSS）：

- `.ca-status-pill`：高 28px，字号 12.5px/20px，`.ca-pill-number` 主文字色 + `font-weight: 500`；`.ca-pill-minibar` 30×6px。
- 宿主底栏截图：`2 轮 2 步 · 203 tok/s`、`31.4K tok · 缓存命中 50%`、`2%` 约为 22px 高、11px 左右、次级灰；胶囊明显更大更重。
- `.ca-status-popover`：宽 360px，字号混用 12 / 12.5 / 13 / 14 / 15px；标题 15px/24px、窗口用量 14px、指标值 14px/22px、正文 13px。
- 浮层缓存指标副说明 `15,488 / 31,174 tokens · 2 次请求` 在双列（每列约 158px）下把“2 次请求”拆成“2 / 次请求”。

修复方向：

- 胶囊：高 24px，内边距 0 8px，gap 6px，字号 11.5px/16px；mini bar 24×5px；保持 `.ca-pill-number` 500 字重但缩小字号；错误重试按钮 22px。
- 浮层：宽度 340px；基底 12px；标题 14px/20px；用量主数值 13px/18px 600；指标值 13px/18px 500；标签/图例/副说明 11.5px/16px；eyebrow 11px；代码/预览正文 12px/1.55。
- 缓存指标：把请求次数移到指标标签行右侧（新键 `popover.metric.cacheRequests`），副说明只保留 `{read} / {input} tokens`，消除半行换行。
- 收紧浮层内边距与控件高度：select 28px、freeze 按钮 28px/12px、footer link 12px。

### 3. 其他 UI 小缺陷

- 开关滑块：`.ca-switch .ca-track` 高 22px、滑块 16px，`top: 4px` 使滑块中心偏下 1px → 改为 `top: 3px`。
- `.ca-pill-root` 缺少 `--ca-success-text` 定义（仅 `.ca-root` 定义）。
- 分层颜色四份重复定义：`.ca-window-seg.*`、`.ca-legend-dot.*`、`.ca-pill-seg.is-*`、`.ca-pop-seg.is-*` + `.ca-legend-dot.is-*`；且 core/heavy/mid/light 仅为主文字色灰度混合，work 复用宿主蓝。

### 4. 配色决定（用户已确认：D 石墨灰 + 蓝 Work）

调研过程：先提出暖色梯度（橙 Work）→ 用户反馈橙色太有攻击性；再对比蓝色系 A/B → 用户反馈 MID 偏青像绿色；再对比 C 蓝灰梯度 / D 石墨灰+蓝 Work → 用户选定 D。历史预览保存在 `prototype/shots/` 各子目录，最终方案为 `prototype/shots/graphite/`。

亮色主题：

| 层级 | 值 | 角色 |
| --- | --- | --- |
| Core Memory | `var(--dsw-alias-label-primary)` (#0f1115) | 墨色，严肃锚点 |
| HEAVY | `#374151` | 中性石墨深灰 |
| MID | `#6b7280` | 中性石墨中灰 |
| LIGHT | `#d1d5db` | 中性浅灰，低存在感 |
| Work | `#3b82f6` | 鲜亮蓝，最活跃，唯一彩色层 |
| other | `color-mix(label-tertiary 68%, bg-base)` | 未知层中性灰 |

暗色主题（`body[data-ds-dark-theme]`）：

| 层级 | 值 |
| --- | --- |
| Core Memory | `var(--dsw-alias-label-primary)` (#f9fafb) |
| HEAVY | `#cbd5e1` |
| MID | `#94a3b8` |
| LIGHT | `#64748b` |
| Work | `#60a5fa` |
| other | 同亮色公式 |

统一变量的定义放在 `.ca-root, .ca-pill-root` 与 `body[data-ds-dark-theme] .ca-root, body[data-ds-dark-theme] .ca-pill-root`，四处消费方全部改为 `var(--ca-tier-*)`。

设置页的全局交互强调色（选中卡片边框/底色、开关、焦点环、链接）保持宿主 `state-business-*` 蓝，不改成自定义层色；分层色只用于数据层。不引入绿/青/橙等额外色相。
