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
  - 注册行配置页：`ctx.slots.inject('plugins.row.config', () => ctx.slots.register({ name: 'plugins.row.config', key: '@core-attention/dsh#core-attention-compaction', locale: NS }, props => h(SettingsPage, props)))`。
    - `props.view === 'summary'`：返回一行简介（如"窗口、召回、审计与调试设置"）。
    - `props.view === 'page'`：渲染完整设置页面；使用 `props.form`（`{ state, mutate }`）读写该行配置；`props.form` 缺失时在 `ctx.inject(['configForms'], ...)` 中用 `forms.get('core-attention-compaction')` 回退，再回退 `@core-attention/dsh`；都不可用则只读并展示 `/status`。
  - 保留 `ctx.inject(['configForms'], ...)` 仅作回退与 `ui.showStatusPill`（浮窗可能读取同一快照）；不注册 `plugins.bundle.config`（避免重复入口；如后续需要在 bundle 页展示摘要，可用 `plugins.detail.section` 只读摘要，不承载表单）。
  - 防重复注册：用 `entrySeated(ctx, 'plugins.row.config', ...)` 或保存 disposer（参考 dsh-context `entrySeated`/effect）；效果销毁时释放。
- 设置状态模型（`settings-model.ts`）：
  - `SettingsState`：`status`、`writable`、`formValue`（`form.state.value`）、`draft`（本地编辑副本）、`dirty`（与提交值差异）、`statusInfo`（来自 `/status`，含 version、warnings、resolvedPaths、requiresReload）、`routeStatus`（各接口可用性）、`fieldErrors`、`saving`。
  - 行配置页采用**草稿 + 保存**模式（与 DSH 行页 `form.state`/`mutate`、页面自带保存控件一致）：控件改动先进入本地草稿（即时校验、堆叠条实时预览），点击 `保存更改` 后用 `form.mutate(ops, expectedRevision)` 原子提交差异；`还原` 丢弃草稿恢复 `form.state.value`。若实现希望切换为即改即存（select/switch 立即提交），需保持同样的失败保留与错误提示逻辑；v1 以草稿+保存为主，避免大表单多次写入与 revision 抖动。
  - `ops` 构建：嵌套字段用 `SettingsPathOpView`（实现前读 `@deepseek-ai/dsh-api-remotes/client` 与 `dsh-client-ui-settings` 的 schema 类型确认 op 形状；预计 `{ op:'set', path:['window','work'], value }` 或 `set('window.work', value)`；优先用 `mutate` 一次提交所有改动）；切换预设档位时在同一次 mutate 中写 `preset` 与该档位窗口字段（或清除覆盖），确保一致。
  - 权威与冲突：以 `form.state` 为权威；`mutate` 返回 false 或抛错时保留草稿、显示字段/全局错误，并根据最新 snapshot 提示冲突（如 revision 变化）；保存成功后若 `/status` 返回 `requiresReload` 非空，在操作栏上方显示提示条列出字段与原因，否则提示"已保存并即时生效"。

## 3. 设置页面布局与组件

### 3.1 页面骨架（工作区骨架：配置一组参数）

- 页面为 DSH 行配置页（宿主已绘制返回面包屑、行标题/描述/模块名），本组件渲染配置正文；顶部放 `StatusStrip`（只读概览，微明度面块）：`运行中` 状态点/文字、`窗口上限 90K`、`当前预设 fusion`、`版本 0.1.2`；右侧如只读则显示 `只读` 标记及原因。数据来自 `/status`（加载失败时显示 `—`，不阻塞表单）。
- **信息架构（降低平铺压力）**：
  - `TabBar`：三个 Tab `基础设置` / `召回增强` / `审计与调试`（`role=tablist`，点击或方向键切换；切换不丢草稿；默认基础设置）；右侧 `设置模式` 分段 `简单 / 高级`（`ui.settingsMode` 持久化，读写走 `form`/兜底 configForms；切换不丢草稿）。
  - 简单模式（默认）只显示带 `★` 常用字段；高级模式显示带 `○` 字段。实现上用一个根容器 `data-mode="simple|advanced"` 配合 `.advanced-only { display:none }` 或条件渲染（字段状态保留在草稿中，不因切换丢失）。
  - 简单模式下显示一句轻提示："切换高级模式可调整窗口数值、专家参数与日志路径。"，不占大块空间。
- 根容器：`display:flex; flex-direction:column; gap: 16px;` 无外边框；随宿主内容宽度；padding 与 DSH 行配置页现有表单一致（参考 dsh-context `.lc-settings-prefs` 的紧凑节奏：分组内 8px、分组间 18px + 细分隔或微明度面块）。
- Tab 1 `基础设置`：
  1. `窗口预算`（`★` 预设卡片 + 窗口堆叠条预览；`○` 窗口 5 项数值 + 自定义窗口标记/恢复预设值）：
     - 4 张预算档位卡片（`tight` 45K / `fusion` 90K / `long` 172K / `ultra` 245K；每张显示档位名、总上限、各层分配摘要、适用场景；Core 4/8/16/32K、HEAVY/MID 收敛、Work 32/64/104/160K）；选中态清晰；当 `windowOverridden` 显示 `自定义窗口` + `恢复预设值`。
     - 窗口堆叠条预览（`★` 常显）；窗口值输入网格（`○` 仅高级）；在简单模式中提示如何切到高级调整数值。
  2. `运行模式`：`★` 自动压缩、本地折叠、只观察模式；`○` 生效范围分段、禁用工作区标签输入。
  3. `卸载与安全护栏`（`○` 仅高级）：offload 4 项、guards 4 项、local fold 3 项（直接展示，不再套专家折叠）。
  4. `更新通道`（`★`，折叠）：当前版本、通道分段、每日检查开关（默认开）、registry（`○` 高级）、上次检查时间、`检查更新` 与结果行；发现更新提供 `查看更新` 跳插件页。
- Tab 2 `召回增强`：
  - `历史召回` (`★` 开关；`○` topK / injectTopK / maxBlockTokens)。
  - `Embedding 混合语义召回` (`★` 开关 + 模板 + baseURL/model/apiKeyEnv/apiKey + 测试连接；`○` dimensions/timeoutMs/vectorWeight/rrfK/salienceWeight/halfLifeSeqs)。
  - 测试连接结果行、隐私/降级提示保留。
- Tab 3 `审计与调试`：
  - `审计账本` (`★` 开关；`○` path/maxBytes/rotateKeep、storage.maxBytes/rotateKeep；保留"路径留空=仅内存"提示)。
  - `Debug 日志` (`★` 开关 + 展开面板)：关闭时只显示一行摘要；打开后展开 `Debug 设置` 面板（150ms ease-out，reduced-motion 关闭）：
    - `★` 级别分段（`summary 摘要（默认）` / `verbose 详细`）；
    - `○` 事件类别 chips、`includeContent` 开关 + 隐私提示、`maxPreviewChars`、路径、`maxBytes`、`rotateKeep`；
    - `★` 状态行（解析路径、大小、条数、最近写入）+ 操作（复制路径 / 最近记录 / 清空二次确认）；最近记录展开 `.log-tail` 限高滚动。
- 底部操作栏（行配置页自带保存控件）：左侧显示未保存状态/错误摘要/`requiresReload` 提示；右侧主操作 `保存更改`（dirty 或可编辑时可用）与次级 `还原`；保存中保持按钮尺寸并显示进行中；保存成功原位提示"已保存并即时生效"1–2 秒或"已保存，部分字段需重载插件生效：…"（持久直到离开或下次修改）。若实现选择即改即存，则省略操作栏但保留同样的状态反馈。
- 分组容器使用 `<section aria-labelledby>` + 标题按钮；Tab 用 `<button role="tab">` + `<section role="tabpanel">`，键盘方向键切换、焦点可见；标题层级保持 h2/h3（匹配宿主插件页）。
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
- 更新结果行：有更新显示 `发现新版本 vX` + Release 链接 + `查看更新`（跳转 `pluginNavigation.openBundle('@core-attention/dsh')` 到 DSH 插件页的版本区块，由用户点击 DSH 原生"更新"并确认）；已最新显示 `已是最新版本`；失败显示原因 + 重试；不自动下载/安装。
- 需重载提示条：保存后如 `/status` 返回 `requiresReload` 非空，操作栏上方显示 `部分设置需完整重载插件后生效：<字段列表>（<原因>）`，不自动重载；为空则显示已即时生效。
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
| 可编辑 | 正常控件；保存提交中按钮 busy + 控件禁用但不整页转圈 |
| 有未保存改动 | 底部操作栏显示 `保存更改` 可用、`还原` 可用；离开页面前保留草稿或按宿主行为提示 |
| 只读（writable=false / namespace unavailable） | 顶部 `只读` 标记 + 原因说明；控件禁用/只读文本，不假装可改 |
| 字段校验失败 | 字段下方红色/告警文字 + 说明如何改；提交失败聚焦首个错误字段 |
| 配置写失败 | 字段下方/操作栏 `保存失败：<原因>` + 重试；保留草稿；不丢用户输入；revision 冲突提示并刷新权威值 |
| 保存成功 | 操作栏原位 `已保存并即时生效` 或 `需重载` 提示条；不弹 toast |
| 路由不可用 | 相关卡片局部显示 `接口不可用` + 重试；配置表单仍可用 |
| Embedding 测试 | 空闲 / 测试中（按钮 busy）/ 成功（延迟·维度）/ 失败（分类原因 + 重试） |
| 更新检查 | 空闲 / 检查中 / 有更新（版本+链接+查看更新）/ 已最新 / 失败（原因+重试） |
| Debug | 开关关（仅一行摘要）/ 开（展开设置面板）/ 无文件（空态+说明）/ 有文件（大小+行数）/ 读取失败 / 清空确认 / 已清空 |
| 超预算等运行状态 | 设置页不展示实时运行态（由浮窗负责）；状态条不伪造数据 |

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

1. 已产出可交互 HTML 效果图：`prototype/index.html`（入口），`prototype/settings.html`（设置页），`prototype/pill.html`（运行态浮窗）；并用 `shoot.mjs` 截图（`prototype/shots/`）自查 lint 与视觉；关键交互态（预设、自定义窗口、测试连接、检查更新、Debug 收起、最近记录、暂停压缩、深色）均已覆盖。若用户要求调整，先改效果图再确认。
2. 实施前：在 DSH 行配置页/设置页取基线截图与 token 实测（记录使用的 `--dsw-*` 变量与宿主间距/圆角）。
3. 实现后用 `shoot.mjs` 对本地 fixture 与真实 DSH Web 截取：1280×800、390×844；状态：默认、加载/只读、字段错误、长路径、Embedding 成功/失败、更新结果、debug 关/开/最近记录/清空确认、预设自定义窗口。
4. 先过 `shoot.mjs` 的 `lint`（控制台错误、横向溢出、对比度等），再人工看图检查层级/呼吸/长文本/窄屏主操作可见。
5. 保存类操作手动走"保存 → 热更新生效 → 刷新 → 读回"与一次失败恢复。
6. 派独立视觉评审（提供 `oil-ui-pro/references/workspace-review.md` 路径与领域说明），同轮加一次轻量 UX 走查（表单提交/失败恢复/Embedding 测试/预设切换/更新流程）；按影响处理阻断问题并复看。
7. 交付说明记录：选定方向与理由、改了什么/没做什么、动效、评审处理、证据文件位置。
