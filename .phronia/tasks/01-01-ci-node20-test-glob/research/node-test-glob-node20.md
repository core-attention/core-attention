# 调研：Node 20 下 `node --test "tests/*.test.mjs"` 失败与社区解法

## 现象

- CI `Build & Test (Node 20)` 在 `pnpm check` → `pnpm -r run test` 阶段失败：
  ```
  packages/core test: Could not find '/home/runner/work/core-attention/core-attention/packages/core/tests/*.test.mjs'
  ```
- 同样的提交在 Release 工作流（Node 24）以及本机 Node 25 上通过。
- 6 个 workspace 包（core / runtime / adapter-dsh / cli / retriever-hybrid / conformance）的 `test` 脚本都是：
  ```json
  "test": "node --test \"tests/*.test.mjs\""
  ```
- 仓库根 `engines.node` 为 `>=20.0.0`，CI 矩阵为 `node: ['20', '22']`（`.github/workflows/ci.yml`）。
- 仓库内所有测试文件均在 `packages/*/tests/*.test.mjs`；其他位置没有匹配 Node 默认测试发现模式的文件。

## 根因（社区与官方文档一致）

1. **Node 20 的 `node --test` 不支持 glob 参数**：glob 支持在 Node 21 引入（nodejs/node PR #47653），因 semver-major 未回移到 Node 20。Node 20 把传入的路径当字面量；找不到名为 `tests/*.test.mjs` 的文件/目录就报 `Could not find '...'`，测试根本没执行。
   - nodejs/node issue #50658（v20.9.0）：明确解释“Glob support for the test runner is unfortunately not part of Node.js 20. You need to use Node.js 21. The reason it works in the terminal is that your shell performs the glob. You can verify this by putting the glob pattern in quotes - it should stop working.”
   - nodejs/node issue #50287：Node 20 用 `node --test src` 可用、Node 21+ 反而报错；没有单一目录参数同时兼容 20 与 21+。
2. **引号阻止 shell 展开**：`"tests/*.test.mjs"` 加了双引号，shell 不会展开；Node 22/24 自己会展开，所以本机与 Release 通过、Node 20 失败。
3. **官方文档**：Node Test runner 文档列出默认发现模式 `**/*.test.{cjs,mjs,js}`、`**/test/**/*.{cjs,mjs,js}` 等；并建议命令行显式传 glob 时加引号以防 shell 展开，但该建议只适用于支持 glob 的 Node 版本。

## 社区常见解法与取舍

| 方案 | 做法 | 优点 | 注意 |
| --- | --- | --- | --- |
| A. 去掉引号，让 shell 展开 | `node --test tests/*.test.mjs` | 改动最小；Node 18/20/22/24 都收到真实文件路径；CI（Ubuntu bash/sh）与 macOS 正常 | 依赖 shell glob 展开；Windows `cmd.exe` 不展开，交叉平台项目需小心 |
| B. 裸 `node --test` 自动发现（推荐） | `node --test` | 官方内建发现规则自 Node 18 起稳定；不依赖 shell，Windows 也一致；不用维护 glob | 会匹配整个包内符合默认模式的文件（本仓库检查后仅 `tests/*.test.mjs`，无意外匹配） |
| C. 显式传目录 | `node --test tests` | Node 20 可用 | Node 21+ 把目录当文件报错（社区已踩坑：OpenMasjidAPPS commit） |
| D. 升级/移除 Node 20 矩阵 | 只跑 Node 22+ | 简单 | 改变支持范围/CI 意图；根 `engines` 声明 >=20，不应为了测试脚本静默放弃 Node 20 |

### 具体参考

- BetaNYC/nyc-record-mcp `.github/workflows/ci.yml` 注释：显式提醒 glob 必须不引号，Node 20 不支持 glob、裸目录参数在新版本失效，“Shell expansion is the one form that works across the whole supported range”。
- OpenMasjid-Solutions/OpenMasjidAPPS commit `7ecae8b`：实测 Node 20 vs Node 24：
  - `node --test`：两者均通过
  - `node --test scripts/__tests__`：Node 20 通过、Node 24 失败
  - `node --test "scripts/.../*.test.mjs"`：Node 20 not found、Node 24 通过
  最终改为裸 `node --test`。
- DEV 文章 *node --test only learned about globs in Node 21*：建议 `node --test` 自动发现，跨 Node 18/20/22 与多平台一致。
- SmileBuild/dsh-planchart commit `e63a635`、DamianFKao/operations-blueprint commit `c4e938d`：采用方案 A（去引号）解决 Node 20 CI 失败。
- nodejs/node #50658、#50287；Node.js Test runner 文档（默认发现模式）。
- 本地 Node 缺失 Node 20（仅 Homebrew Node 25），实现阶段应使用 `npx -y node@20` 或容器对 Node 20 做一次实际验证（至少 `node --version` 确认版本 20 后运行全部包测试）。

## 建议

采用 **方案 B：把 6 个包的 `test` 脚本统一改为 `node --test`（无路径参数）**。

理由：
- 完全避开 Node 20 无 glob 支持、Node 21+ 目录参数行为变化、引号阻止 shell 展开三个问题；
- 不依赖 shell，CI（Ubuntu）与本地 macOS/Windows 行为一致；
- 已核查仓库内没有 `tests/` 目录之外匹配默认发现模式的测试文件，不会误跑或漏跑；
- 不改 CI 矩阵与 `engines` 声明，保留 Node 20 支持承诺。
