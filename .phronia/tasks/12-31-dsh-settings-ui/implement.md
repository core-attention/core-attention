# 实施清单：客户端设置界面

## 前置

- [ ] 确认后端路由与配置字段（子任务 `12-31-dsh-settings-backend`）已实现/契约冻结；确认父任务 5 个待确认问题。
- [ ] 读取 DSH 本机 client 类型：`dsh-client-ui-settings`（`configForms`/`ConfigForm`/`SettingsPathOpView`）、`dsh-client-ui-plugin-manager`（`PluginConfigViewProps`、`plugins.bundle.config` 契约）、`dsh-client-ui-conversation`（slot 契约）、以及 `dsh-client-ui-locale` 的 `ctx.locale` 接口，确保注入与类型匹配。

## 步骤（按顺序）

- [ ] 1. 构建链：在 `packages/adapter-dsh` 添加 esbuild devDependency、`scripts/build-client.mjs`、`tsconfig.client.json`、`src/client/` 骨架；更新 `package.json`（`dsh.client`、`exports["./client"]`、optional React peers、`build` 脚本、`typecheck:client`）。验证 `pnpm --filter @core-attention/dsh build` 产出合法 `dist/client.js`。
- [ ] 2. 样式与 i18n 基础：`styles.ts`（DSH token 变量、布局/控件/状态样式、暗色兼容、reduced-motion）、`i18n.ts`（zh/en 字典、`ctx.locale.register` + 绑定）；用宿主插件页/设置页核对 token 实际名称（必要时加 fallback）。
- [ ] 3. 状态与数据层：`settings-model.ts`（字段/分组/默认值/校验/嵌套路径/写策略）、`host-api.ts`（status/embedding/update/storage/debug 封装、超时/Abort）、`format.ts`（token/字节/ms/版本展示）。
- [ ] 4. `SettingsCard` 与分组组件：`StatusStrip`、`PresetSection`、`WindowSection`（含窗口堆叠条与专家折叠）、`RecallSection`（模板/测试连接/专家）、`OffloadSection`、`AuditDebugSection`（ledger/storage/debug 状态/最近记录/清空/复制）、`UpdateSection`；`controls.tsx`（Switch/Segmented/NumberField/TextField/TagList/Collapsible/InlineButton）。
- [ ] 5. 宿主注册：`index.tsx` 实现 `apply(ctx)`：locale 注册、configForms 绑定（entryId 探测 `core-attention-compaction` → `@core-attention/dsh`）、`forms.whileServed` + `plugins.bundle.config` 注册（防重复/HMR 清理）、只读/不可用降级。
- [ ] 6. 扩展原生表单：补 `config-schema.ts` 描述若后端未做（由后端负责）；`locale/zh.json`、`en.json` 补充插件 meta 文案。
- [ ] 7. 客户端纯逻辑测试（node:test）：`settings-model` 校验/路径/草稿、`format`、错误 code 映射；不依赖 DOM 的模块与宿主解耦。
- [ ] 8. 视觉验收准备：在任务目录创建仅用于验收的本地 fixture（复用组件样式与真实样例数据，不随包发布），或直接启动 DSH Web：
  - `node <oil-ui-pro>/scripts/shoot.mjs <fixture.html> --size desktop,mobile --out .phronia/tasks/12-31-dsh-settings-ui/shots`
  - 用 `--steps` 截取：Embedding 测试中/失败、更新结果、debug 最近记录展开、清空确认、长路径、只读。
  - 先过 `lint`，再人工看图修正层级、间距、换行、窄屏主操作可见性。
- [ ] 9. 真实 DSH 冒烟：在隔离 profile 安装本地 `./packages/adapter-dsh`，启动 DSH Web/桌面，打开插件详情页：
  - 卡片渲染无控制台错误；修改字段保存 → 刷新/重开读回；
  - 测试连接（本地 mock 服务）成功/失败；检查更新（mock registry 或离线）结果；
  - debug 开启后 `/debug/tail`、清空、`/storage/stats` 展示；
  - 只读模式（模拟 configForms unavailable）降级；
  - 窄窗口检查无横向溢出。
- [ ] 10. 独立评审：按 `oil-ui-pro` 派视觉评审（工作区领域补充 `workspace-review.md`）与轻量 UX 走查；修复影响最大的问题并复看；在交付说明记录评审结果。
- [ ] 11. 运行验证：

```bash
pnpm --filter @core-attention/dsh typecheck:client
pnpm --filter @core-attention/dsh build
pnpm --filter @core-attention/dsh test
pnpm check
```

- [ ] 12. 自查：无硬编码主题色、无横向溢出、焦点/键盘/Esc、请求清理、无密钥回显、`core/runtime` 无 React 依赖；`task.py validate 12-31-dsh-settings-ui`。

## 回滚点

- 客户端 bundle 与 `dsh.client` 声明为增量；移除声明/恢复旧 package.json 即可回到 host-only 插件。
- 样式注入单实例且可 effect 清理；不修改 core/runtime 源码。
