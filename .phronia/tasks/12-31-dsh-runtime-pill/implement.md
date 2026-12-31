# 实施清单：会话运行态浮窗

## 前置

- [ ] 确认后端 `/session-status`、`/session-control` 契约已冻结/实现（子任务 `12-31-dsh-settings-backend`）；确认 Freeze 对 `context-overflow` 的语义（默认建议：Freeze 跳过常规压力压缩，`context-overflow` 保留基础兜底并在 UI 说明）。
- [ ] 复用或对齐设置 UI 子任务的客户端构建链、token 样式与 `host-api` 封装；若并行开发，先在本任务内实现独立模块，集成时抽共享。

## 步骤（按顺序）

- [ ] 1. 接入客户端骨架：在 `src/client/pill/` 实现 `pill-model.ts`（格式/分段/状态派生/declined 汇总）、`useSessionStatus.ts`（请求、轮询、Abort、竞态保护）、`host-api` 控制调用。
- [ ] 2. 实现 `StatusPill.tsx`：dock 单行胶囊、迷你堆叠条、数字/命中率/超预算/冻结/失败/无数据状态、button 语义与 aria 属性。
- [ ] 3. 实现 `StatusPopover.tsx`：portal dialog、定位/翻转/重定位、标题栏/正文/底部动作、分层图例、缓存与统计、Core Memory 只读预览、Freeze 控件、临时预设 select、设置入口、加载/失败/空态。
- [ ] 4. 注册与显隐：`conversation.composer.dock`（id `core-attention-status`，order 10，locale `core-attention`），`ui.showStatusPill` 读取与即时显隐；HMR 防重复注册；无 session 不渲染。
- [ ] 5. 交互细节：Esc/点击外部关闭并归还焦点、打开焦点管理、滚动/缩放重定位、请求清理、控制按钮 busy/失败回滚、内联错误。
- [ ] 6. 单测：`pill-model`（formatTokens/hitRate/segments/derivePillState/declined 汇总）、`useSessionStatus` 纯逻辑可抽出的部分（可选）与错误映射；确保可在 node:test 运行（不依赖 DOM）。
- [ ] 7. 视觉验收：本地 fixture + `shoot.mjs` 截胶囊与浮层各状态（desktop 1280×800、mobile 390×844）；先过 lint 再人工看图；按需读取 `oil-ui-pro/references/visual-polish.md`、`layout-surfaces.md`、`interaction-and-state.md`。
- [ ] 8. 真实 DSH 冒烟：
  - 胶囊数值与 `/session-status`/`window_status` 一致；`ui.showStatusPill=false` 隐藏；
  - Freeze → 触发压力场景不产生新压缩/卸载；恢复后可压缩；
  - 临时预设仅当前会话生效、清除恢复；
  - 会话切换/浮层开关/快速操作无泄漏、无控制台错误；窄屏/Esc/焦点检查。
- [ ] 9. 独立视觉评审（工作区领域补充 `workspace-review.md`）+ 轻量 UX 走查；按影响修复并复看；交付说明记录证据位置。
- [ ] 10. 运行验证：

```bash
pnpm --filter @core-attention/dsh typecheck:client
pnpm --filter @core-attention/dsh build
pnpm --filter @core-attention/dsh test
pnpm check
```

- [ ] 11. 自查：无硬编码主题色、无横向溢出、浮层不被 composer 裁切、定时器/监听器/请求在卸载与关闭后清理、无 React/DOM 进入 core/runtime；`task.py validate 12-31-dsh-runtime-pill`。

## 回滚点

- `ui.showStatusPill=false` 可立即隐藏胶囊；移除 `conversation.composer.dock` 注册/客户端 bundle 可回退。
- 控制状态在 Host 内存，重启清空；后端失败时胶囊保留只读状态显示。
