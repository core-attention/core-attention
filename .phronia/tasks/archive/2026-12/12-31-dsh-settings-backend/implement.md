# 实施清单：配置模型、debug 日志与宿主 API

## 步骤（按顺序）

- [ ] 1. 阅读并确认约束：`packages/adapter-dsh/src/{config-schema,engine,dsh-peers.d.ts}`, `packages/core/src/settings.ts`, `packages/runtime/src/{ledger,storage,orchestrator}.ts`, `packages/retriever-hybrid/src`（embedding 请求与错误处理）。
- [ ] 2. core settings：4 档预设完整 profile（tight/fusion/long/ultra；Core 4/8/16/32K，HEAVY/MID 收敛，Work 32/64/104/160K）、`observeOnly` 拆分与旧 `observe` 兼容、`windowOverridden`；新增 `debug`/`update`（autoCheck 默认 true）/`ui`（showStatusPill、settingsMode 默认 simple）类型、默认值、ENV、解析与 warnings；更新旧预设测试并补新测试（`packages/core/tests/settings.test.mjs`）。
- [ ] 3. runtime：新增 `debug-log.ts`（`DebugLog`、脱敏、轮转、`getSettings` live 读取），导出；补 `debug-log.test.mjs`。
- [ ] 4. runtime orchestrator：接入 debug 记录（window/decision/transition/offload/recall）；新增 per-session freeze + temporary preset API（`setSessionFrozen`/`isSessionFrozen`/`setSessionPreset`/`effectiveSettingsFor` 或等价），调整 `windowFor`/`windowSnapshot`/`handlePressure` 使用有效 plan；新增 `reconfigure(settings)` 热更新（plan/guards/offload/recall/retriever/coreMemory/ledger/connections）与资源释放；补测试。
- [ ] 5. retriever-hybrid：如需记录 embedding 请求级 debug，增加可选 `onDebug`/observer 回调（不带密钥），补测试；支持 orchestrator 替换 retriever factory 后清空/失效旧缓存；否则在 adapter 包装 retrieverFactory 记录摘要（优先可选 observer，避免重复请求）。
- [ ] 6. adapter config schema / patch：加入描述与 `debug`/`update`/`ui` 字段、volatile 辅助与 ambient 类型；实现 config 解包；清理 `cordis.patch.yml` 中显式 `window.*` 与 `observeOnly`（保留 `preset: fusion` 等非窗口字段）；更新 `config-schema` 与配置测试。
- [ ] 7. adapter engine：接入 DebugLog（默认路径解析、live settings、启动 config 记录、`_warn`/错误记录、tools 记录）；活跃 session 映射与 disposed 清理；Freeze 与临时预设接线；监听配置更新（`loader/volatile-update` 等）→ 重新解析 → `orchestrator.reconfigure` → 重建 retriever → 记录 `requiresReload` 并在 `/status` 暴露。
- [ ] 8. adapter routes：新增路由注册模块与 8 个 POST 路由（status/session-status/session-control/embedding/test/update/check/storage/stats/debug/tail/debug/clear），全部 fail-open、脱敏、超时；更新检查支持每日低频后台检查（`update.autoCheck` 默认 true、随机延迟、24h TTL、定时器清理/unref、失败静默）；补单测（本地 http server / mock fetch / fake timers）。
- [ ] 9. 文档：更新 `packages/adapter-dsh/README.md`（新配置、预设档位表、debug 日志路径与查看方式、更新检查/手动确认流程、安全边界）；更新 `locale/zh.json` / `en.json` 如有需要；`cordis.patch.yml` 注释示例中提及 debug/update（不默认开启 debug）。
- [ ] 10. 运行验证：

```bash
pnpm --filter @core-attention/core build && pnpm --filter @core-attention/core test
pnpm --filter @core-attention/runtime build && pnpm --filter @core-attention/runtime test
pnpm --filter @core-attention/retriever-hybrid build && pnpm --filter @core-attention/retriever-hybrid test
pnpm --filter @core-attention/dsh build && pnpm --filter @core-attention/dsh test
pnpm check
```

- [ ] 11. 手动冒烟：隔离 profile 启动 DSH；确认 debug 关闭时无文件、开启后 JSONL 生成；修改窗口/召回配置触发热更新或 `requiresReload` 提示；session-status/control 与 embedding/update 路由可用；默认 4 档预设 cap 正确。
- [ ] 12. 自查：参数校验、异常处理、无密钥泄漏、无 React/DOM 依赖、无定时器/句柄泄漏；提交前跑 `task.py validate 12-31-dsh-settings-backend`。

## 回滚点

- core settings 新增字段均为增量并有默认值；调试 sink 默认关闭。
- 路由注册失败只 warn 不影响插件；可按文件回退 `routes.ts` 注册。
- 临时预设/Freeze 状态在内存，重启即清空。
