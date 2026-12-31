# 实施清单：客户端设置界面

## 前置

- [ ] 确认后端路由与配置字段（子任务 `12-31-dsh-settings-backend`）已实现/契约冻结；确认用户对 HTML 效果图与 4 档预设数值的确认。
- [ ] 读取 DSH 本机 client 类型：`dsh-client-ui-settings`（`configForms`/`ConfigForm`/`SettingsPathOpView`）、`dsh-client-ui-plugin-manager`（`PluginConfigViewProps`、`ConfigPageForm`、`plugins.row.config` 契约）、`dsh-client-ui-conversation`（slot 契约）、以及 `dsh-client-ui-locale` 的 `ctx.locale` 接口，确保注入与类型匹配。

## 步骤（按顺序）

- [ ] 1. 构建链：在 `packages/adapter-dsh` 添加 esbuild devDependency、`scripts/build-client.mjs`、`tsconfig.client.json`、`src/client/` 骨架；更新 `package.json`（`dsh.client`、`exports["./client"]`、optional React peers、`build` 脚本、`typecheck:client`）。验证 `pnpm --filter @core-attention/dsh build` 产出合法 `dist/client.js`。
- [ ] 2. 样式与 i18n 基础：`styles.ts`（DSH token 变量、布局/控件/状态样式、暗色兼容、reduced-motion）、`i18n.ts`（zh/en 字典、`ctx.locale.register` + 绑定）；用宿主行配置页/设置页核对 token 实际名称（必要时加 fallback）。
- [ ] 3. 状态与数据层：`settings-model.ts`（字段/分组/Tab 与简单-高级可见性/默认值/校验/预设档位 4 张卡片与窗口值映射——Core 4/8/16/32K、long/ultra 收敛 HEAVY/MID/草稿与 mutate ops/自定义窗口识别/写失败处理）、`host-api.ts`（status/embedding/update/storage/debug 封装、超时/Abort）、`format.ts`（token/字节/ms/版本展示）。
- [ ] 4. `SettingsPage` 与组件：`StatusStrip`、`TabBar`（基础设置/召回增强/审计与调试，role=tablist 键盘可切）、`ModeToggle`（简单默认/高级，`ui.settingsMode`）、`BasicTab`（预设 4 档卡片/窗口堆叠条/窗口数值、运行模式、高级的生效范围/工作区/卸载护栏/收敛与本地折叠、更新通道）、`RecallTab`（历史召回、Embedding 模板/字段/测试连接、高级调优）、`AuditTab`（ledger/storage、Debug 开关展开面板、状态/最近记录/清空/复制）、底部保存栏（保存/还原/requiresReload 提示）；`controls.tsx`（Switch/Segmented/NumberField/TextField/TagList/Collapsible/InlineButton）；简单模式隐藏 `.advanced-only`（窗口数值、收敛/护栏/卸载、sessionScope/工作区、Embedding 调优、Debug 事件/内容摘要/路径/轮转、ledger/storage 完整参数、update registry），切换不丢草稿。
- [ ] 5. 宿主注册：`index.tsx` 实现 `apply(ctx)`：locale 注册、`plugins.row.config` 注册（key `@core-attention/dsh#core-attention-compaction`，`view` 处理 page/summary）、`props.form` 优先 + `configForms` 回退（`core-attention-compaction` → `@core-attention/dsh`）、防重复/HMR 清理、只读/不可用降级。
- [ ] 6. 扩展原生表单：补 `config-schema.ts` 描述若后端未做（由后端负责）；`locale/zh.json`、`en.json` 补充插件 meta 文案。
- [ ] 7. 客户端纯逻辑测试（node:test）：`settings-model` 校验/路径/预设映射/草稿/ops、`format`、错误 code 映射；不依赖 DOM 的模块与宿主解耦。
- [ ] 8. 视觉验收：以已确认的 `prototype/index.html` 为基线实现；用 `shoot.mjs` 对本地 fixture 与真实 DSH Web 截取：
  - `node <oil-ui-pro>/scripts/shoot.mjs <fixture.html> --size desktop,mobile --out .phronia/tasks/12-31-dsh-settings-ui/shots`
  - 用 `--steps` 截取：基础设置（简单/高级）、召回增强、审计与调试、预设切换/自定义窗口、debug 开关展开/收起、Embedding 测试中/失败、更新结果、最近记录展开、清空确认、长路径、只读、保存失败/需重载提示。
  - 先过 `lint`，再人工看图修正层级、间距、换行、窄屏主操作可见性。
- [ ] 9. 真实 DSH 冒烟：在隔离 profile 安装本地 `./packages/adapter-dsh`，启动 DSH Web/桌面，打开插件页 `core-attention-compaction` 行的"配置"：
  - 页面渲染无控制台错误；修改预设/窗口/召回并保存 → 热更新生效（不等重载）→ 刷新/重开读回；
  - 测试连接（本地 mock 服务）成功/失败；检查更新（mock registry 或离线）结果与每日检查开关；`查看更新` 跳转插件页；
  - debug 开关展开面板、保存后 `/debug/tail`、清空、`/storage/stats` 展示；
  - 只读模式（模拟 form unavailable）降级；`requiresReload` 提示（如可模拟）；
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
