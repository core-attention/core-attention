# 修复 Node 20 CI 测试发现（node --test 引号 glob）

## Goal

修复 `main` 分支 CI 在 Node 20 上 `pnpm check` 失败的问题：6 个 workspace 包的 `test` 脚本把带引号的 glob 传给 `node --test`，Node 20 不支持 glob（Node 21 才引入），导致测试在 Node 20 上一个都没执行就失败。保持 Node 20/22 测试矩阵与 `engines.node >=20` 不变，让测试在 Node 20、22、24 与本地环境都能发现并运行。

## 背景与调研结论

详细调研见 `research/node-test-glob-node20.md`（含 exa 检索到的社区案例与官方文档）。

- 现状脚本（6 个包一致）：`"test": "node --test \"tests/*.test.mjs\""`
- 根因：Node 20 下 `node --test` 把引号内的 glob 当字面路径，报 `Could not find '.../tests/*.test.mjs'`；Node 22/24 支持内建 glob 所以通过。CI 失败是版本差异，与代码/Build 无关。
- 社区解法对比：
  - A 去引号让 shell 展开：可行但依赖 shell（Windows `cmd` 不展开）。
  - **B 裸 `node --test` 自动发现（推荐）**：Node 18+ 内建发现规则，不依赖 shell，跨平台/跨版本一致；本仓库已核查测试文件只在 `packages/*/tests/*.test.mjs`，没有会被误发现的匹配文件。
  - C `node --test tests`：Node 20 可用但 Node 21+ 把目录当文件报错，不可取。
  - D 放弃 Node 20 矩阵/提升 engines：超出本次修复范围，改变支持承诺，不采用。

## 范围

### In Scope
- 将以下 6 个包的 `scripts.test` 从引号 glob 改为裸 `node --test`：
  - `packages/core/package.json`
  - `packages/runtime/package.json`
  - `packages/adapter-dsh/package.json`
  - `packages/cli/package.json`
  - `packages/retriever-hybrid/package.json`
  - `packages/conformance/package.json`
- 用 Node 20 实际运行各包测试（`npx -y node@20 --test` 或容器）与当前 Node 验证；确认测试数量/结果一致。
- 提交并推送修复；验证 GitHub Actions CI 的 Node 20 与 Node 22 两个 job 均通过。

### Out of Scope
- 不改 CI 矩阵（保留 `node: ['20', '22']`）与 `engines.node`。
- 不改测试内容、构建脚本、Release 工作流。
- 不发新版本（本次为 CI/测试脚本修复，不涉及发布包行为；是否发 patch 版本另行决定）。

## 验收标准

- [ ] 上述 6 个 `package.json` 的 `test` 脚本均为 `node --test`（无路径参数、无引号 glob）。
- [ ] 本地当前 Node 下 `pnpm check` 通过，且各包测试数量与修改前一致（约 core 8 文件 / runtime 5 / adapter-dsh 8 / cli 1 / hybrid 1 / conformance 1）。
- [ ] 使用 Node 20 实际运行（`npx -y node@20` 对每个包 `--test` 或等价容器命令）所有包测试全部通过，不再出现 `Could not find '.../tests/*.test.mjs'`。
- [ ] 推送后 GitHub Actions CI 的 Node 20 与 Node 22 任务均绿。
- [ ] 不修改 `.phronia/spec/**`（如无新规范知识则不创建 spec-delta）。
