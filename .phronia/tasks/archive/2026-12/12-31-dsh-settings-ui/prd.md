# DSH 客户端设置界面（oil-ui-pro 设计）

## Goal

为 `@core-attention/dsh` 新增 `dsh.client` 浏览器入口与构建链，在 DSH 插件详情页实现类似 `dsh-context` 的全功能设置页：按「基础设置 / 召回增强 / 审计与调试」三个 Tab 拆分，顶部支持「简单模式（默认）/ 高级模式」切换，支持 Embedding 测试、更新通道、debug 日志与存储治理，并通过行配置 `form`/`configForms` 读取/保存配置。

## 范围

- 客户端构建：`dsh.client` 声明、`./client` 导出、esbuild 客户端打包脚本与类型检查、React 可选 peerDependencies。
- 客户端入口：注册 locale、绑定 `configForms`、注册 `plugins.bundle.config` 卡片；不实现会话浮窗（由 `12-31-dsh-runtime-pill` 负责）。
- 设置界面（全部规划分组）：基础与预设、工作窗口与预算、卸载与护栏、混合召回与 Embedding、审计/存储/debug、更新通道、存储与日志治理。
- 交互：即改即存（通过 `form.set`/`mutate`）、字段校验、加载/只读/错误状态、Embedding 测试、检查更新、debug 日志状态/最近记录/清空、复制路径。
- i18n：中/英文文案（客户端字典 + 现有 `locale/zh.json`、`locale/en.json` 扩展）。

## 界面方案（oil-ui-pro）

- **意图**：存量项目 / 加新功能（新增设置界面）；视觉沿用 DSH 宿主现有系统，不另做设计语言。
- **六行方向**：见父任务 `design.md` §4.3；设置界面按 §4.5 的结构实现。
- **方案卡**：见父任务 `design.md` §4.4（立场：专用；入口：插件详情页 Configuration；即改即存；错误保留草稿）。
- **视觉约束**：只用 DSH `--dsw-*` token（颜色、边框、背景、字色、强调/告警/成功、阴影、过渡），不写死十六进制颜色；暗色/亮色跟随宿主；字体继承宿主；数字用 `tabular-nums`；图标尽量少，用内联 SVG 且线宽/尺寸与宿主一致，不引入新图标库。
- **布局**：卡片随宿主内容列；每个分组用微明度面块/留白分层，不套重边框；行式 label 左、控件右，窄容器（<560px）纵向堆叠；长路径/模型名可换行或截断并保留完整值 tooltip。
- **状态覆盖**：配置加载（骨架）、可编辑、只读（`writable=false` / namespace 不可用 / 路由不可用）、字段写失败（字段下错误 + 草稿保留）、探活（空闲/测试中/成功/失败）、更新检查（空闲/检查中/有更新/最新/失败）、debug 日志（无文件/有文件/读取失败/清空中）、清空确认。
- **可访问性**：label 与控件关联、键盘操作、可见焦点环、`role=alert`/`aria-live` 报错、折叠区 `aria-expanded`、分段控件 aria-pressed/radio 语义、点击区域 ≥44px（触屏）/≥24px（桌面）。
- **评审**：实现阶段用 `shoot.mjs` 截桌面与窄屏关键状态，先过 lint 再人工看图；派独立视觉评审（工作区领域补充）与轻量 UX 走查。

## 需求

- R1 新增客户端入口与构建：`package.json` 声明 `dsh.client`（inject 列表涵盖 locale、ui-settings、ui-conversation 等必要宿主包，`platform: "web"`）、`exports["./client"]`、`files` 包含 `dist/client.js`；`build` 产出合法 lazy-CJS banner 客户端 bundle；`react`/`react-dom` 为 optional peerDependencies。
- R2 设置页面注册：通过 `plugins.row.config` 注册行级配置页（key `@core-attention/dsh#core-attention-compaction`，`view === 'page'` 渲染完整设置页，`summary` 返回简短说明）；直接使用页面传入的 `props.form`（`{ state, mutate }`）读写该行配置，`props.form` 缺失时回退 `ctx.configForms.get('core-attention-compaction')` / `'@core-attention/dsh'`；都不可用时显示只读提示并展示 Host `/status` 数据。页面带自己的保存操作（保存/还原）或按 DSH 约定提交，保存后显示结果与需重载提示（如有）。
- R3 配置读写：读取 `form.state`（`status/value/base/user/revision/writable`）；控件变更写入本地草稿，`mutate` 原子提交（路径操作如 `{ op:'set', path:['window','work'], value }`；按 DSH `SettingsPathOpView` 类型实现）；支持恢复默认（unset/清除覆盖）；保存失败保留草稿并显示字段错误；保存成功原位反馈。切换预设档位时同步更新该档位拥有的窗口字段（或清除覆盖），若检测到显式窗口覆盖则显示"自定义窗口"标记与"恢复预设值"。
- R4 控件与分组：按父任务 `design.md` §2 的设置项清单实现全部字段（保留隐藏兼容字段 `searchTopK` 或仅保留读取）。设置页采用**三个功能 Tab**：`基础设置` / `召回增强` / `审计与调试`；顶部提供**简单模式（默认）/ 高级模式**切换（`ui.settingsMode`，简单模式只显示常用字段，高级模式显示全部；切换不丢草稿）。预设档位用 4 张卡片展示 `tight`(≈45K)/`fusion`(≈90K，默认)/`long`(≈172K)/`ultra`(≈245K)，数值为 Core 4/8/16/32K、HEAVY/MID 收敛、Work 增大（详见父设计 §2.1）；`observeOnly` 为独立"只观察模式"开关；`auto` 暂缓不展示。窗口堆叠条随草稿实时更新。
- R5 Embedding 卡片：模板按钮填充草稿字段；"测试连接"用当前草稿值调用 `/embedding/test`（未保存也可测），展示延迟/维度或分类错误，不回显密钥；`apiKey` 为密码输入且显示"已配置/未配置"状态（secret 只写不回显；若 configForms 返回脱敏值需避免覆盖）。`apiKeyEnv` 提示优先。
- R6 更新卡片：显示当前版本、通道（latest/beta）、**默认开启的每日检查**开关、registry 专家项、上次检查时间、`检查更新` 按钮与结果；发现新版本显示目标版本、Release 链接与 `查看更新`（跳转 `pluginNavigation.openBundle('@core-attention/dsh')` 由 DSH 插件页更新确认流程完成下载/更新）；不自动下载或替换。离线/超时显示可恢复错误与重试。
- R7 Debug/存储卡片：ledger/storage 行；Debug 开关关闭时只显示一行摘要，**打开后展开 debug 设置面板**（级别 `summary`/`verbose`、事件类别多选、`includeContent` 开关与隐私警示、`maxPreviewChars`、路径、轮转），默认 `summary` 只记元数据；展示解析后的 debug 路径/大小/条数（`/storage/stats`）、`/debug/tail` 最近记录预览、`/debug/clear` 二次确认清空、复制路径。
- R8 状态与降级：路由不可用（404/网络错误）时相关区块显示"宿主接口不可用"并可重试，不影响配置表单；`form` 不可用/只读时禁用写入并解释；加载时骨架；卸载时清理定时器/请求（AbortController）。保存后 Host 返回 `requiresReload` 时在页面内明确提示需完整重载插件的字段与原因。
- R9 i18n：注册 locale namespace `core-attention`，提供 zh/en 字典；新增设置字段/预设说明/错误映射在客户端字典中完整覆盖；`locale/zh.json`/`en.json` 保留插件 meta 并可补充。
- R10 测试：客户端纯逻辑（格式化、校验、预设档位与窗口值映射、草稿/保存、错误分类映射）有 node 单测；构建与类型检查通过；不引入 React/DOM 到 core/runtime。

## 界面效果图

- 已创建可交互 HTML 效果图：入口 `prototype/index.html`，设置页 `prototype/settings.html`，运行态浮窗 `prototype/pill.html`，共享样式 `prototype/shared.css`；截图证据在 `prototype/shots/`。用于用户确认，确认后再进入实现。

## 验收标准

- [ ] `pnpm --filter @core-attention/dsh build` 生成 `dist/client.js`，内容为 `window.__ModuleLoader__.load({ id: '@core-attention/dsh', factory: ... })` 形式；React 被 external 化；host `tsc` 构建不受影响。
- [ ] 在 DSH Web/Desktop 插件详情页的 `core-attention-compaction` 行出现"配置"入口，打开行配置页看到 `基础设置 / 召回增强 / 审计与调试` 三个 Tab 与顶部 `简单模式 / 高级模式` 切换；所有规划字段可在对应 Tab/模式中找到（只读环境除外）。
- [ ] 简单模式默认只显示常用字段（预设卡片、窗口预览、自动压缩/本地折叠/只观察、Embedding 主字段与测试连接、账本开关、Debug 开关/级别/状态操作、更新通道）；切换到高级模式后窗口数值、收敛/护栏/卸载、sessionScope/工作区、完整 Embedding 调优、Debug 事件/内容摘要/路径/轮转全部可见，切换不丢草稿，刷新后保持模式选择。
- [ ] 预设切换：点击 4 档卡片后窗口字段/堆叠条/总上限同步变化并与后端 cap 一致（tight 45,056 / fusion 90,112 / long 172,032 / ultra 245,760，Core 4/8/16/32K）；显式覆盖窗口时显示"自定义窗口"；`observeOnly` 独立开关生效；旧 `preset: observe` 兼容。
- [ ] 保存字段后热更新生效（不重载插件）；刷新页面/重开行配置页能读回相同值；写失败时草稿保留并显示字段错误；只读状态有解释且控件不可写；需要完整重载的字段有明确提示。
- [ ] Debug 开关关闭时隐藏详细项；打开后展开 debug 设置面板，默认 `summary`，切换 `verbose`/类别/内容摘要可保存；`includeContent` 默认关闭且有隐私提示。
- [ ] 测试连接：mock/真实本地 Embedding 服务返回延迟与维度；401/404/连接拒绝/超时/坏 JSON 分别显示可读错误；响应/控制台无 apiKey。
- [ ] 更新检查：mock registry 通道 latest/beta 正确返回并展示；每日检查默认开启、可关闭；发现更新提示用户手动点击查看/去更新跳转插件页；离线/超时错误可重试。
- [ ] Debug 存储：路径与大小显示正确；最近记录可查看；清空有确认且幂等；关闭状态不产生日志。
- [ ] 窄屏 390px 与桌面 1280px 无横向溢出/重叠/裁切；长路径换行；键盘可操作，焦点可见，报错可被读屏感知；暗色/亮色 token 正常。
- [ ] 完成 `oil-ui-pro` 截图 lint 与独立评审一轮，阻断问题修复并复看；交付说明列出未做事项。
- [ ] `pnpm check` 与客户端类型检查通过。
