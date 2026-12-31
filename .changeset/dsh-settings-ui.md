---
'@core-attention/core': minor
'@core-attention/runtime': minor
'@core-attention/retriever-hybrid': minor
'@core-attention/dsh': minor
---

Add the DSH settings page, runtime status pill, and opt-in debug JSONL logging.

- Settings: four budget profiles (`tight` 45K / `fusion` 90K / `long` 172K / `ultra` 245K) with Core Memory scaled 4/8/16/32K, independent observe-only mode, `debug`/`update`/`ui` settings, and hot-reload `reconfigure` support.
- DSH client UI: `plugins.row.config` settings page (基础设置 / 召回增强 / 审计与调试 tabs, simple/advanced modes), Embedding connectivity test, update channel checks, debug log status/tail/clear, and a `conversation.composer.dock` runtime status pill with freeze and temporary preset controls.
- Host APIs: `/api/core-attention/{status,session-status,session-control,embedding/test,update/check,storage/stats,debug/tail,debug/clear}` with fail-open timeouts and secret redaction.
- Runtime: `DebugLog` bounded JSONL sink with level/event filtering and content-preview redaction; session freeze/temporary preset overrides and hot-reloadable orchestrator settings.
