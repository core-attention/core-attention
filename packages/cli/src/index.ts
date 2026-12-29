/**
 * `@core-attention/cli` — inspect Core Attention session ledgers and replay
 * window convergence policies offline.
 */

export { parseLedgerFile, summarizeLedger, formatInspectionReport } from './inspect.js'
export type {
	CacheInspection,
	DecisionInspection,
	LedgerInspectionReport,
	LedgerRecord,
	ParsedLedger,
	SessionInspection,
	SessionLedgerInspection,
	SummarizeLedgerOptions,
	TransitionInspection,
	WindowInspection,
} from './inspect.js'
export { replayLedger, formatReplayReport } from './replay.js'
export type { ReplayOptions, ReplayReport, SessionReplayResult } from './replay.js'
export { runCli, CLI_VERSION } from './cli.js'
export type { CliIO } from './cli.js'
