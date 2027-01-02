/**
 * Command-line entry point for `@core-attention/cli`.
 *
 * Commands:
 *   - `inspect <file...> [--json] [--session <id>]`
 *   - `replay  <file...> [--work n] [--mid n] [--heavy n] [--light n] [--core n]
 *                       [--growth-floor n] [--shrink-ratio n] [--session <id>] [--json]`
 *   - `--help` / `-h` / `help`
 *   - `--version` / `-v`
 *
 * Exit codes: `0` on success, `1` on missing files, bad flags, or unknown commands.
 *
 * @module @core-attention/cli/cli
 */

import { parseArgs } from 'node:util'
import { formatInspectionReport, parseLedgerFile, summarizeLedger } from './inspect.js'
import type { LedgerRecord } from './inspect.js'
import { formatReplayReport, replayLedger } from './replay.js'

export const CLI_VERSION = '0.4.2'

/** Output sinks for {@link runCli}. Defaults to `process.stdout` / `process.stderr`. */
export interface CliIO {
	stdout?: (chunk: string) => void
	stderr?: (chunk: string) => void
}

const HELP_TEXT = `core-attention — inspect ledgers and replay convergence policies offline

Usage:
  core-attention inspect <file...> [--json] [--session <id>]
  core-attention replay  <file...> [--work <n>] [--mid <n>] [--heavy <n>]
                                    [--light <n>] [--core <n>]
                                    [--growth-floor <n>] [--shrink-ratio <n>]
                                    [--session <id>] [--json]
  core-attention --help | -h | help
  core-attention --version | -v

Commands:
  inspect   Summarize session ledgers: window totals, pyramid transitions,
            decision reasons, and normalized cache/usage metrics.
  replay    Replay recorded window trajectories against a candidate WindowPlan
            using the real SessionWindow convergence gate.

Options:
  --session <id>        Restrict output to one session identifier
  --json                Emit machine-readable JSON instead of a table
  --work <n>            Override plan.work tokens
  --mid <n>             Override plan.mid tokens
  --heavy <n>           Override plan.heavy tokens
  --light <n>           Override plan.light tokens
  --core <n>            Override plan.coreMemory tokens
  --growth-floor <n>    Override plan.growthFloorTokens
  --shrink-ratio <n>    Assumed shrink ratio for hypothetical transitions (default 0.4)
  -h, --help            Show this help
  -v, --version         Show the CLI version
`

function writeStdout(io: CliIO | undefined, text: string): void {
	if (io?.stdout) io.stdout(text)
	else process.stdout.write(text)
}

function writeStderr(io: CliIO | undefined, text: string): void {
	if (io?.stderr) io.stderr(text)
	else process.stderr.write(text)
}

function line(text: string): string {
	return text.endsWith('\n') ? text : `${text}\n`
}

/** Parse a strict finite non-negative number flag, or throw a human-readable error. */
function parseNumberFlag(name: string, raw: string | undefined, fallback?: number): number | undefined {
	if (raw === undefined) return fallback
	const trimmed = String(raw).trim()
	const value = trimmed === '' ? Number.NaN : Number(trimmed)
	if (!Number.isFinite(value) || value < 0) {
		throw new Error(`invalid value for ${name}: ${JSON.stringify(raw)} (expected a finite number >= 0)`)
	}
	return value
}

function readLedgerFiles(files: readonly string[]): { records: LedgerRecord[]; malformedLines: number } {
	const records: LedgerRecord[] = []
	let malformedLines = 0
	for (const file of files) {
		const parsed = parseLedgerFile(file)
		records.push(...parsed.records)
		malformedLines += parsed.malformedLines
	}
	return { records, malformedLines }
}

function handleInspect(args: readonly string[], io: CliIO | undefined): number {
	let parsed
	try {
		parsed = parseArgs({
			args: [...args],
			allowPositionals: true,
			strict: true,
			options: {
				json: { type: 'boolean', default: false },
				session: { type: 'string' },
			},
		})
	} catch (error) {
		writeStderr(io, line(`error: ${error instanceof Error ? error.message : String(error)}`))
		return 1
	}

	const files = parsed.positionals
	if (files.length === 0) {
		writeStderr(io, line('error: inspect requires at least one ledger file'))
		return 1
	}

	let loaded: { records: LedgerRecord[]; malformedLines: number }
	try {
		loaded = readLedgerFiles(files)
	} catch (error) {
		writeStderr(io, line(`error: ${error instanceof Error ? error.message : String(error)}`))
		return 1
	}

	const options = parsed.values.session !== undefined ? { sessionId: parsed.values.session } : {}
	const report = summarizeLedger(loaded.records, options)

	if (parsed.values.json === true) {
		writeStdout(io, line(JSON.stringify({ ...report, malformedLines: loaded.malformedLines }, null, 2)))
	} else {
		const text = formatInspectionReport(report)
		const suffix =
			loaded.malformedLines > 0 ? `\n\nWarning: skipped ${loaded.malformedLines} malformed line(s).` : ''
		writeStdout(io, line(`${text}${suffix}`))
	}
	return 0
}

function handleReplay(args: readonly string[], io: CliIO | undefined): number {
	let parsed
	try {
		parsed = parseArgs({
			args: [...args],
			allowPositionals: true,
			strict: true,
			options: {
				json: { type: 'boolean', default: false },
				session: { type: 'string' },
				work: { type: 'string' },
				mid: { type: 'string' },
				heavy: { type: 'string' },
				light: { type: 'string' },
				core: { type: 'string' },
				'growth-floor': { type: 'string' },
				'shrink-ratio': { type: 'string' },
			},
		})
	} catch (error) {
		writeStderr(io, line(`error: ${error instanceof Error ? error.message : String(error)}`))
		return 1
	}

	const files = parsed.positionals
	if (files.length === 0) {
		writeStderr(io, line('error: replay requires at least one ledger file'))
		return 1
	}

	let work: number | undefined
	let mid: number | undefined
	let heavy: number | undefined
	let light: number | undefined
	let core: number | undefined
	let growthFloor: number | undefined
	let shrinkRatio: number | undefined
	try {
		work = parseNumberFlag('--work', parsed.values.work)
		mid = parseNumberFlag('--mid', parsed.values.mid)
		heavy = parseNumberFlag('--heavy', parsed.values.heavy)
		light = parseNumberFlag('--light', parsed.values.light)
		core = parseNumberFlag('--core', parsed.values.core)
		growthFloor = parseNumberFlag('--growth-floor', parsed.values['growth-floor'])
		shrinkRatio = parseNumberFlag('--shrink-ratio', parsed.values['shrink-ratio'])
	} catch (error) {
		writeStderr(io, line(`error: ${error instanceof Error ? error.message : String(error)}`))
		return 1
	}

	let loaded: { records: LedgerRecord[]; malformedLines: number }
	try {
		loaded = readLedgerFiles(files)
	} catch (error) {
		writeStderr(io, line(`error: ${error instanceof Error ? error.message : String(error)}`))
		return 1
	}

	const planOverrides: Record<string, unknown> = {}
	const windowConfig: Record<string, unknown> = {}
	if (work !== undefined) windowConfig.work = work
	if (mid !== undefined) windowConfig.mid = mid
	if (heavy !== undefined) windowConfig.heavy = heavy
	if (light !== undefined) windowConfig.light = light
	if (core !== undefined) windowConfig.coreMemory = core
	if (Object.keys(windowConfig).length > 0) planOverrides.window = windowConfig
	if (growthFloor !== undefined) planOverrides.growthFloorTokens = growthFloor

	const replayOptions: {
		planOverrides?: Record<string, unknown>
		assumedShrinkRatio?: number
		sessionId?: string
	} = {}
	if (Object.keys(planOverrides).length > 0) replayOptions.planOverrides = planOverrides
	if (shrinkRatio !== undefined) replayOptions.assumedShrinkRatio = shrinkRatio
	if (parsed.values.session !== undefined) replayOptions.sessionId = parsed.values.session

	const report = replayLedger(loaded.records, replayOptions)

	if (parsed.values.json === true) {
		writeStdout(io, line(JSON.stringify({ ...report, malformedLines: loaded.malformedLines }, null, 2)))
	} else {
		const text = formatReplayReport(report)
		const suffix =
			loaded.malformedLines > 0 ? `\n\nWarning: skipped ${loaded.malformedLines} malformed line(s).` : ''
		writeStdout(io, line(`${text}${suffix}`))
	}
	return 0
}

/**
 * Execute one CLI invocation. Returns the process exit code (`0` success, `1` failure)
 * and never throws for user-facing errors.
 */
export function runCli(argv: readonly string[], io: CliIO = {}): number {
	const args = [...argv]
	if (args.length === 0) {
		writeStdout(io, HELP_TEXT)
		return 0
	}

	const [command, ...rest] = args
	switch (command) {
		case '--help':
		case '-h':
		case 'help':
			writeStdout(io, HELP_TEXT)
			return 0
		case '--version':
		case '-v':
			writeStdout(io, line(CLI_VERSION))
			return 0
		case 'inspect':
			return handleInspect(rest, io)
		case 'replay':
			return handleReplay(rest, io)
		default:
			writeStderr(io, line(`error: unknown command ${JSON.stringify(command)} (try --help)`))
			return 1
	}
}
