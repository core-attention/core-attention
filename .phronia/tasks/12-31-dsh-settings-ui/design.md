# 客户端设计：设置界面（oil-ui-pro）

## 1. 意图、基线与设计约束（oil-ui-pro）

- **意图**：存量项目 / 加新功能。视觉沿用宿主 DSH Web/Desktop 的既有设置页与插件页（无自有 `DESIGN.md`，以宿主 token 和实际界面为基线）。
- **六行方案**：见父任务 `design.md` §4.3。核心：设置卡片为主角、即改即存；分组表单 + 微明度分层；只用 `--dsw-*` tokens；主视觉为纯 CSS 窗口堆叠条；150ms 左右状态过渡、尊重 reduced-motion。
- **方案卡**：见父任务 `design.md` §4.4（立场：专用；入口：插件详情页 Configuration；修掉"字段无分组/说明"和"系统已知却让用户手工验证"）。
- **产品习惯**：沿用 DSH 设置页的纵向分组、行式标签控件、返回/关闭/Esc 习惯；不引入新顶层导航；配置即改即存，不新增全局保存按钮。
- **现状基线**：实施前在 DSH 插件页与设置页截取同视口基线，记录 token 变量（颜色/边框/字号/间距/圆角/阴影/过渡）实际取值；不硬编码新值，优先使用宿主现有变量。

## 2. 客户端结构与构建

### 2.1 目录（建议）

```
packages/adapter-dsh/
  src/client/
    index.tsx            // apply(ctx): locale、configForms、slot 注册
    settings-model.ts    // 配置字段定义、分组、默认值、校验、草稿/写入映射
    format.ts            // token/字节/时长格式化、版本比较展示
    host-api.ts          // /api/core-attention/* 客户端封装（超时/Abort）
    i18n.ts              // zh/en 字典 + ctx.locale 绑定
    components/
      SettingsCard.tsx
      StatusStrip.tsx
      PresetSection.tsx
      WindowSection.tsx
      RecallSection.tsx
      OffloadSection.tsx
      AuditDebugSection.tsx
      UpdateSection.tsx
      controls.tsx       // Switch/Segmented/NumberField/TextField/Collapsible/TagList
      PrimitiveIcon.tsx  // 少量内联 SVG
    styles.ts            // CSS 文本注入（--dsw-* token 驱动）
  scripts/build-client.mjs  // esbuild 打包 + lazy-CJS 包装
  tsconfig.client.json
```

### 2.2 package.json / 构建

- `exports`: `"."` host → `./dist/index.js`；`"./client"` → `./dist/client.js`；`"./package.json"`；`"./locale/*.json"`。
- `dsh.client`:
  ```json
  {
    "platform": "web",
    "inject": [
      "@deepseek-ai/dsh-client-locale",
      "@deepseek-ai/dsh-client-ui-settings",
      "@deepseek-ai/dsh-client-ui-conversation",
      "@deepseek-ai/dsh-client-connection"
    ]
  }
  ```
  实现时对照本机 DSH 0.2.2 与 dsh-context 的 inject 列表补全所需（`@deepseek-ai/dsh-api-remotes` 若 configForms 不需要可省；`@deepseek-ai/dsh-client-ui-plugin-manager` 不作为硬依赖，slot 通过 `ctx.slots.inject` 等待，导航通过 `ctx.get('pluginNavigation')` 可选读取）。
- `peerDependencies`: `react`、`react-dom` 可选（`^18.3.1 || ^19.3.1`），与 dsh-context 一致；`peerDependenciesMeta` optional true。
- devDependencies：`esbuild`（版本固定在根或包内）、`@types/react`、`@types/react-dom`（仅开发）。
- `scripts/build-client.mjs`：
  - 入口 `src/client/index.tsx`；`bundle: true`, `format: 'cjs'`, `platform: 'browser'`, `target: ['es2022']`, `jsx: 'automatic'`, `external: ['react','react-dom','react/jsx-runtime','react-dom/jsx-runtime']`；`define` 注入版本号；输出字符串。
  - 包装：`window.__ModuleLoader__.load({ id: '@core-attention/dsh', factory: (require) => { var module = { exports: {} }; var exports = module.exports; <body>; return module.exports; } });`
  - 输出 `dist/client.js`；`build` 脚本串行 `tsc -b && node scripts/build-client.mjs`；`typecheck:client` 用 `tsconfig.client.json`（`jsx: react-jsx`, `module: ESNext`, `moduleResolution: Bundler`, `noEmit`, ambient types for host client services）。
  - `files` 加入 `dist`（已含）即可随包发布 `dist/client.js`。
- 样式：`styles.ts` 导出 CSS 字符串，客户端 `apply` 时用 `ctx.effect` 注入一个 `<style data-core-attention>`（卸载时移除）；保持单实例，避免 HMR 重复注入。全部颜色/边框/背景/字色通过 `var(--dsw-..., fallback)`；不得写死主题色。

### 2.3 宿主接入

- `apply(ctx)`：
  - `ctx.effect(() => ctx.locale.register(NS, DICTS), 'core-attention: dictionaries')`；用 `ctx.locale.bind(NS)` 得到 `t`。
  - `ctx.inject(['configForms'], raw => { ... })`：获取 `forms = raw.configForms`；`const entryForm = forms.get('core-attention-compaction')` 或回退 `forms.get('@core-attention/dsh')`；用 `forms.whileServed(['core-attention-compaction', '@core-attention/dsh'], () => slots.inject('plugins.bundle.config', () => slots.register({ name:'plugins.bundle.config', key:'@core-attention/dsh', locale: NS, inject: () => ({ hooks: { settings: formStore }, set: ... }) }, props => h(SettingsCard, props))))`。
  - 若 `forms.get` 返回的 snapshot 一直 `unavailable`，卡片仍展示只读 `/status` 数据与"配置表单不可用"说明。
  - 防重复注册：用 `entrySeated(ctx, 'plugins.bundle.config', ...)` 或保存 disposer（参考 dsh-context `entrySeated`/effect）；效果销毁时释放。
- 设置状态模型（`settings-model.ts`）：
  - `SettingsState`：`status`、`writable`、`formValue`（来自 configForms 快照）、`draft`（局部文本/数字草稿）、`statusInfo`（来自 `/status`，含 version、warnings、resolvedPaths）、`routeStatus`（各接口可用性）、`fieldErrors`。
  - 写策略：select/switch 立即 `form.set('path.to.field', value)`；文本/数字在 blur 或 Enter 提交；复合字段（如 `disabledWorkspaces` 数组）一次性 `set` 整个数组；提交中禁用该控件并保留旧显示；失败后恢复/保留草稿并显示错误。
  - 嵌套路径：确认 DSH `settings` 的字段写法。`configForms.set(field, value)` 接受标量字段名（0.2.2 类型注释），嵌套可能需要 `form.mutate([{ op:'set', path:['window','work'], value }, ...])` 或 `set('window.work', value)`；实现前读 `@deepseek-ai/dsh-client-ui-settings/lib/types/client/schema.d.ts` 与 `SettingsPathOpView` 确认。若只能标量，`mutate` 用路径数组。
  - 乐观/权威：以 configForms 快照为权威；提交成功后用新快照刷新控件；`update` 类字段（debug/update/ui）即改即生效，核心配置变更保存后显示"保存后重载插件生效"提示（分组标题旁小字/信息图标，不用弹窗打断）。

## 3. 设置卡片布局与组件

### 3.1 页面骨架（工作区骨架：配置一组参数）

- 顶部 `StatusStrip`（只读概览，微明度面块）：`运行中` 状态点/文字、`窗口上限 90K`、`当前预设 fusion`、`版本 0.1.2`；右侧如只读则显示 `只读` 标记及原因。数据来自 `/status`（加载失败时显示 `—`，不阻塞表单）。
- 根容器：`display:flex; flex-direction:column; gap: 16px;` 无外边框；随宿主内容宽度；padding 与 DSH 插件页现有配置卡片一致（参考 dsh-context `.lc-settings-prefs` 的紧凑节奏：分组内 8px、分组间 18px + 细分隔或微明度面块）。
- 分组顺序与默认展开：
  1. `基础与预设`（展开）：预设分段卡片 + 三个开关行 + `仅子代理/全部会话` 分段 + 禁用工作区标签输入 + 窗口预览条 + 常用窗口数字 + `专家项` 折叠（触发/收敛/本地折叠/护栏）。
  2. `混合召回与 Embedding`（展开）：召回开关与数字；Embedding 开关、模板按钮组、字段网格（2 列宽屏/1 列窄屏）、`测试连接` 按钮与结果行；`专家项` 折叠（salienceWeight/halfLifeSeqs/rrfK/vectorWeight）。
  3. `卸载与护栏`（折叠，标题行右侧摘要 `已启用 · 阈值 12K`）：offload 4 项、guards 4 项、local fold 3 项。
  4. `审计、存储与调试`（展开）：ledger/storage 行；debug 分组（开关、级别分段、事件类别 chips、内容摘要开关+警示、maxPreviewChars、路径显示、状态与操作按钮：复制路径 / 最近记录 / 清空）；最近记录用行内可展开区域或 modal（max-height + 自身滚动，不嵌套滚动）。
  5. `更新通道`（折叠，标题行摘要 `当前 0.1.2 · latest`）：通道分段、自动检查开关、registry 输入（专家项）、检查按钮与结果行。
- 分组容器使用 `<section aria-labelledby>` + 标题按钮（折叠时 `aria-expanded=false`，内容 `hidden`）；标题层级保持 h3/h4（匹配宿主插件页）。
- 控件组件规范（`controls.tsx`）：
  - `Switch`：原生 `<input type="checkbox" role="switch">` 样式化，label 点击可切换；禁用/只读有可见状态。
  - `Segmented`：原生 radio 组（视觉为分段按钮），含键盘方向键切换与 aria-checked；选项多时换行而非横向滚动。
  - `NumberField`/`TextField`：常驻 label（上方或左侧），`aria-describedby` 关联说明/错误；数字带 min/max/step 与单位（tokens、ms、chars、bytes）；错误在下方 `role="alert"`。
  - `TagList`（disabledWorkspaces）：输入添加 + 可删除 chip；支持粘贴多行/逗号分隔；空态说明"未禁用任何工作区"。
  - `Collapsible`：button 全宽带头图标旋转（reduced-motion 下不旋转），右侧可显示摘要。
  - `InlineButton`：次级文字按钮用于模板/复制/测试/检查/清空；清空用危险样式并在原位展开确认（"清空调试日志？[取消][清空]"），不使用模态框。
- 窗口堆叠条（主视觉）：
  - 配置段：按 `window.coreMemory/heavy/mid/light/work` 比例绘制，每段用不同明度/强调色并带文字标签（窄宽度下标签换行或只显示图例）；总上限数字 `tabular-nums`；编辑数字时即时重算（草稿值）；`light=0` 不渲染该段。
  - 颜色：accent 用于 work 或当前主段；其余用中性灰阶 + 1 个辅助色；不给每段彩虹色；颜色之外提供文字图例。
- Embedding 测试结果行：`role="status"`/`aria-live="polite"`，成功显示 `✓ 128ms · 维度 1024 · model`，失败显示错误文本 + 重试按钮；测试中按钮显示 `测试中…` 并保持宽度。
- 更新结果行：有更新显示 `发现新版本 vX` + Release 链接 + 更新指引；已最新显示 `已是最新版本`；失败显示原因 + 重试；不自动跳转/安装。
- Debug 最近记录：点击"最近记录"调用 `/debug/tail?lines=50`（POST body `{ lines: 50 }`），在卡片内展开一个限高滚动区域（等宽小字、每行 JSON、可复制）；空文件显示"暂无调试记录"；读取失败显示原因+重试。清空后刷新状态。
- 路径展示：解析后的绝对路径与自定义路径（若设置）在 `code` 样式小字段中换行显示（`overflow-wrap:anywhere`），复制按钮带 aria-label 与 1.5s 内"已复制"反馈（`writeClipboard` 或 navigator.clipboard fallback）。

### 3.2 响应式与边界

- 设置卡片随宿主容器宽度；使用容器查询或窗口断点：容器 < 560px 时控件行纵向堆叠、字段网格单列、分段按钮可换行、状态条换行；≥ 560px 两列字段网格（Embedding）。
- 长路径/模型名/工作区路径：允许 `overflow-wrap:anywhere` 或截断 + title/复制；不撑破卡片产生横向滚动。
- 触摸目标：按钮/开关/分段高度 ≥ 36px（桌面），窄屏可点区域 ≥ 44px；相邻目标间距 ≥ 8px。
- 滚动：页面由宿主滚动；"最近记录" 区域自身限高滚动（有明确任务边界，允许）；不嵌套多层滚动。

### 3.3 状态与错误

| 状态 | 表现 |
| --- | --- |
| 配置加载中 | 与最终结构一致的骨架/占位，控件禁用；`StatusStrip` 显示 loading 占位 |
| 可编辑 | 正常控件；变更提交中该控件轻量 busy（不整页转圈） |
| 只读（writable=false / namespace unavailable） | 顶部 `只读` 标记 + 原因说明；控件禁用/只读文本，不假装可改 |
| 字段校验失败 | 字段下方红色/告警文字 + 说明如何改；提交失败聚焦首个错误字段 |
| 配置写失败 | 字段下方 `保存失败：<原因>` + 重试；保留草稿；不丢用户输入 |
| 路由不可用 | 相关卡片局部显示 `接口不可用` + 重试；配置表单仍可用 |
| Embedding 测试 | 空闲 / 测试中（按钮 busy）/ 成功（延迟·维度）/ 失败（分类原因 + 重试） |
| 更新检查 | 空闲 / 检查中 / 有更新（版本+链接+指引）/ 已最新 / 失败（原因+重试） |
| 调试日志 | 无文件（空态+说明）/ 有文件（大小+行数）/ 读取失败 / 清空确认 / 已清空 |
| 超预算等运行状态 | 仅设置页不展示实时运行态（由浮窗负责）；状态条不伪造数据 |

## 4. 数据来源与 Host API 使用

- `/api/core-attention/status`：顶部状态条、版本、warnings、解析路径（读一次 + 手动刷新/重试）。
- `/api/core-attention/embedding/test`：草稿值作为 body；响应展示；失败分类映射为文案。
- `/api/core-attention/update/check`：当前 channel/registry + 可选草稿 registry。
- `/api/core-attention/storage/stats`、`/debug/tail`、`/debug/clear`：审计/调试区。
- 所有请求带超时（AbortController，8–10s），组件卸载时 abort；不缓存敏感响应（apiKey 不存在于任何响应）；不写 localStorage（避免浏览器私有副本，配置以 Host 为准）。
- 客户端不读取 `process.env`（浏览器无此对象）；默认路径由 Host `/status` 返回。

## 5. i18n

- 客户端字典键结构：`settings.group.*`、`settings.field.*`、`settings.hint.*`、`settings.preset.*`、`settings.embedding.*`、`settings.debug.*`、`settings.update.*`、`settings.storage.*`、`settings.state.*`、`settings.action.*`、`settings.error.*`；zh 为源，en 完整对照。
- 服务端状态/错误以 `code` 返回，客户端按 code 映射本地化文案，不直接展示英文原始消息（未知 code 回退 message）。

## 6. 验证与评审计划（oil-ui-pro）

1. 实施前：在 DSH 插件页/设置页取基线截图与 token 实测（记录使用的 `--dsw-*` 变量与宿主间距/圆角）。
2. 实现后用 `shoot.mjs` 对本地 fixture（用宿主 token 复现卡片）与真实 DSH Web 截取：1280×800、390×844；状态：默认、加载/只读、字段错误、长路径、Embedding 成功/失败、更新结果、debug 空/有记录、清空确认。
3. 先过 `shoot.mjs` 的 `lint`（控制台错误、横向溢出、对比度等），再人工看图检查层级/呼吸/长文本/窄屏主操作可见。
4. 保存类操作手动走"保存 → 刷新 → 读回"与一次失败恢复。
5. 派独立视觉评审（提供 `oil-ui-pro/references/workspace-review.md` 路径与领域说明），同轮加一次轻量 UX 走查（表单提交/失败恢复/Embedding 测试流程）；按影响处理阻断问题并复看。
6. 交付说明记录：选定方向与理由、改了什么/没做什么、动效、评审处理、证据文件位置。
