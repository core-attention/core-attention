# DSH 客户端设置界面（oil-ui-pro 设计）

## Goal

为 `@core-attention/dsh` 新增 `dsh.client` 浏览器入口与构建链，在 DSH 插件详情页实现类似 `dsh-context` 的全功能设置卡片：设置项按任务分组、常用项优先、专家项折叠，支持 Embedding 测试、更新通道、debug 日志与存储治理，并通过 DSH `configForms` 读取/保存配置。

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
- R2 设置卡片注册：通过 `ctx.inject(['configForms'], ...)` + `forms.whileServed([entryId, '@core-attention/dsh'], ...)` 注册 `plugins.bundle.config`（key `@core-attention/dsh`）；`entryId` 优先 `core-attention-compaction`，回退包名；不可用时显示只读提示并仍可展示 Host `/status` 数据。
- R3 配置读写：读取 `form.getSnapshot()` 的 `{status, value, base, user, revision, writable}`；控件变更调用 `form.set(field, value)` 或 `form.mutate`；保存成功/失败原位反馈；支持 `unset` 恢复继承（可选：字段旁"恢复默认"）。嵌套字段用 DSH `SettingsPathOpView` 路径或 `mutate`（需按 DSH 形式实现）。
- R4 控件与分组：按父任务 `design.md` §2 的设置项清单实现全部字段（保留隐藏兼容字段 `searchTopK` 或仅保留读取）；常用项默认展开，专家项折叠；窗口堆叠条实时随草稿更新；预设选择显示对应上限与说明。
- R5 Embedding 卡片：模板按钮填充草稿字段；"测试连接"用当前草稿值调用 `/embedding/test`（未保存也可测），展示延迟/维度或分类错误，不回显密钥；`apiKey` 为密码输入且显示"已配置/未配置"状态（secret 只写不回显；若 configForms 返回脱敏值需避免覆盖）。`apiKeyEnv` 提示优先。
- R6 更新卡片：显示当前版本（来自 `/status` 或 `/update/check`）、通道切换、自动检查开关、registry 专家项、检查更新按钮与结果/Release 链接/更新指引。
- R7 Debug/存储卡片：展示 debug 开关、级别、事件类别、内容摘要开关与隐私警示、路径/状态（来自 `/storage/stats`）、`/debug/tail` 最近记录预览（最多 50/200 行）、`/debug/clear` 二次确认清空、复制路径；ledger 开关/路径/轮转、storage 轮转。
- R8 状态与降级：路由不可用（404/网络错误）时相关区块显示"宿主接口不可用"并可重试，不影响配置表单；`configForms` 不可用/只读时禁用写入并解释；加载时骨架；卸载时清理定时器/请求（AbortController）。
- R9 i18n：注册 locale namespace `core-attention`，提供 zh/en 字典；新增设置字段的标签/描述在客户端字典中完整覆盖；`locale/zh.json`/`en.json` 保留插件 meta 并可补充。
- R10 测试：客户端纯逻辑（格式化、校验、字段映射/预设上限、错误分类展示、轮转/草稿逻辑）有 node 单测；构建与类型检查通过；不引入 React/DOM 到 core/runtime。

## 验收标准

- [ ] `pnpm --filter @core-attention/dsh build` 生成 `dist/client.js`，内容为 `window.__ModuleLoader__.load({ id: '@core-attention/dsh', factory: ... })` 形式；React 被 external 化；host `tsc` 构建不受影响。
- [ ] 在 DSH Web/Desktop 插件详情页（Core Attention）看到设置卡片，分组、标签、说明、折叠区完整；所有规划字段可编辑（只读环境除外）。
- [ ] 修改字段保存后刷新页面/重开插件页能读回相同值；写失败时草稿保留并显示字段错误；只读状态有解释且控件不可写。
- [ ] 测试连接：mock/真实本地 Embedding 服务返回延迟与维度；401/404/连接拒绝/超时/坏 JSON 分别显示可读错误；响应/控制台无 apiKey。
- [ ] 检查更新：mock registry 通道 latest/beta 正确返回并展示；离线/超时报错可重试；通道切换保存后可读回。
- [ ] Debug：开关/级别/类别/内容摘要可配置；路径与大小显示正确；最近记录可查看；清空有确认且幂等；关闭状态不产生日志提示。
- [ ] 窄屏 390px 与桌面 1280px 无横向溢出/重叠/裁切；长路径换行；键盘可操作，焦点可见，报错可被读屏感知；暗色/亮色 token 正常。
- [ ] 完成 `oil-ui-pro` 截图 lint 与独立评审一轮，阻断问题修复并复看；交付说明列出未做事项。
- [ ] `pnpm check` 与客户端类型检查通过。
