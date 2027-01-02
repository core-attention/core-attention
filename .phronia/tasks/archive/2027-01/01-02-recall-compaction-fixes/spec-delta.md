# Spec Delta
## Target files
- `.phronia/spec/runtime/backend/quality-guidelines.md`
- `.phronia/spec/dsh/backend/quality-guidelines.md`
## Intended changes
- 记录 Channel-1 recall 注入的卫生规则：
  - 宿主注入的 `compact-checkpoint` / recall 块必须在日志投影中标记 `injected: true`；
  - `_latestUserQuery` 与 `LogIndex` 必须排除注入事件/recall 文本，避免自反馈与索引污染；
  - `_injectRecallBlock` 必须过滤仍在当前 surface 的命中；`renderRecallBlock` 对 top hit 同样施加 `maxBlockTokens` 上限；
  - recall 注入块在 DSH surface 分类为 `kind:'work', type:'recall'`（不是 LIGHT 摘要节点）；
  - `accounted > cap` 且常规规划无 transition 时必须走 `planOverBudgetDemote` 兜底并在决策中记录原因；`0 < guards.stopLineTokens < windowCap(plan)` 需给出配置 warning。
## Rationale
- 复盘 session-50733bea 发现：注入消息被当作最新用户 query 导致每步重复注入（53 次、474K 字符、LIGHT 占 52%）；`light:0` 预设下注入块不可 merge 且计入 cap，导致 21 步 `no-transition` 并超预算 36%。上述规则能防止同类自反馈/账目失配再次出现。
## Verification
- `pnpm build && pnpm test` 全绿（core 117、runtime 44、cli 7、retriever-hybrid 11、conformance 6、adapter-dsh 63）。
- 新增测试覆盖：injected 查询跳过、surface 命中过滤、LogIndex 排除、top-hit 截断、work/recall 分类、`planOverBudgetDemote`、stopLine warning。
