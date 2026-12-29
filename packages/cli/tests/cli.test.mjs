/**
 * Tests for `@core-attention/cli`: ledger inspection, offline convergence-gate
 * replay through the real `SessionWindow`, CLI argument handling, and the
 * compiled `dist/bin.js` subprocess entry point.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
	formatInspectionReport,
	formatReplayReport,
	parseLedgerFile,
	replayLedger,
	runCli,
	summarizeLedger,
} from '../dist/index.js'
import { SessionWindow, resolvePlan, windowCap } from '@core-attention/core'

const here = dirname(fileURLToPath(import.meta.url))
const binPath = resolve(here, '..', 'dist', 'bin.js')
const root = mkdtempSync(join(tmpdir(), 'core-attention-cli-'))

after(() => {
	rmSync(root, { recursive: true, force: true })
})

function writeLedger(name, records, { trailing } = {}) {
	const path = join(root, name)
	const body = records.map((record) => JSON.stringify(record)).join('\n')
	writeFileSync(path, body + '\n' + (trailing ?? ''), 'utf8')
	return path
}

function captureIo() {
	const out = []
	const err = []
	return {
		out,
		err,
		io: {
			stdout: (chunk) => out.push(chunk),
			stderr: (chunk) => err.push(chunk),
		},
		stdout: () => out.join(''),
		stderr: () => err.join(''),
	}
}

// Multi-session ledger exercising window, transition, decision (incl. guard
// reasons and offload commits), and usage records (both flat camelCase and
// exclusive DSH `totalTokens` shape).
const SESSION_A = [
	{
		ts: 1,
		kind: 'window',
		sessionId: 'sess-a',
		total: 180000,
		work: 70000,
		cap: 172032,
		overBudget: true,
		tierTokens: { HEAVY: 60000, MID: 30000, LIGHT: 0 },
	},
	{
		ts: 2,
		kind: 'window',
		sessionId: 'sess-a',
		total: 140000,
		work: 40000,
		cap: 172032,
		overBudget: false,
		tierTokens: { HEAVY: 70000, MID: 30000, LIGHT: 0 },
	},
	{
		ts: 3,
		kind: 'transition',
		sessionId: 'sess-a',
		op: 'demote',
		to: 'MID',
		fromTokens: 20000,
		shadowedTokens: 12000,
	},
	{
		ts: 4,
		kind: 'transition',
		sessionId: 'sess-a',
		op: 'merge',
		to: 'HEAVY',
		fromTokens: 15000,
		shadowedTokens: 9000,
	},
	{
		ts: 5,
		kind: 'decision',
		sessionId: 'sess-a',
		action: 'commit',
		op: 'demote',
		reason: 'demoted',
		step: 1,
	},
	{
		ts: 6,
		kind: 'decision',
		sessionId: 'sess-a',
		action: 'decline',
		op: 'demote',
		reason: 'offload-size',
		step: 2,
	},
	{
		ts: 7,
		kind: 'decision',
		sessionId: 'sess-a',
		action: 'decline',
		op: 'demote',
		reason: 'demoted',
		step: 3,
	},
	{
		ts: 8,
		kind: 'decision',
		sessionId: 'sess-a',
		action: 'decline',
		op: 'demote',
		reason: 'merged',
		step: 4,
	},
	{
		ts: 9,
		kind: 'decision',
		sessionId: 'sess-a',
		action: 'decline',
		op: 'merge',
		reason: 'retains-tail',
		step: 5,
	},
	{
		ts: 10,
		kind: 'decision',
		sessionId: 'sess-a',
		action: 'decline',
		op: 'merge',
		reason: 'reasoning-protected',
		step: 6,
	},
	{
		ts: 11,
		kind: 'decision',
		sessionId: 'sess-a',
		action: 'commit',
		op: 'offload',
		reason: 'offload-size',
		step: 7,
	},
	{
		ts: 12,
		kind: 'decision',
		sessionId: 'sess-a',
		action: 'observe',
		reason: 'would-demote',
		step: 8,
	},
	{
		ts: 13,
		kind: 'decision',
		sessionId: 'sess-a',
		action: 'failed',
		reason: 'compact-error',
		step: 9,
	},
	{
		ts: 14,
		kind: 'usage',
		sessionId: 'sess-a',
		inputTokens: 1000,
		outputTokens: 100,
		cacheReadTokens: 800,
		cacheWriteTokens: 50,
	},
	{
		ts: 15,
		kind: 'usage',
		sessionId: 'sess-a',
		// Exclusive DSH shape: inputTokens is uncached; totalTokens is the sum.
		inputTokens: 200,
		outputTokens: 100,
		cacheReadTokens: 600,
		cacheWriteTokens: 100,
		totalTokens: 1000,
	},
]

const SESSION_B = [
	{
		ts: 20,
		kind: 'window',
		sessionId: 'sess-b',
		total: 50000,
		work: 10000,
		cap: 172032,
		overBudget: false,
		tierTokens: { HEAVY: 0, MID: 0, LIGHT: 0 },
	},
	{
		ts: 21,
		kind: 'decision',
		sessionId: 'sess-b',
		action: 'commit',
		op: 'offload',
		reason: 'offload-size',
	},
	{
		ts: 22,
		kind: 'usage',
		sessionId: 'sess-b',
		inputTokens: 500,
		outputTokens: 50,
		cacheReadTokens: 100,
	},
]

// ------------------------------------------------------------------ inspect

test('inspect summarizes multi-session JSONL with window, transition, decision, and usage records', () => {
	const file = writeLedger('multi.jsonl', [...SESSION_A, ...SESSION_B])
	const { records, malformedLines } = parseLedgerFile(file)
	assert.equal(malformedLines, 0)
	assert.equal(records.length, SESSION_A.length + SESSION_B.length)

	const report = summarizeLedger(records)
	assert.equal(report.sessions.length, 2)
	assert.equal(report.recordCount, SESSION_A.length + SESSION_B.length)

	const sessionA = report.sessions.find((s) => s.sessionId === 'sess-a')
	const sessionB = report.sessions.find((s) => s.sessionId === 'sess-b')
	assert.ok(sessionA && sessionB)

	// window
	assert.deepEqual(sessionA.window, {
		samples: 2,
		cap: 172032,
		peakTotal: 180000,
		finalTotal: 140000,
		peakWork: 70000,
		finalWork: 40000,
		overBudgetSteps: 1,
		finalTiers: { HEAVY: 70000, MID: 30000, LIGHT: 0 },
	})

	// transitions: two transition records + one offload commit decision
	assert.equal(sessionA.transitions.demote, 1)
	assert.equal(sessionA.transitions.merge, 1)
	assert.equal(sessionA.transitions.offload, 1)
	assert.equal(sessionA.transitions.shadowedTokens, 21000)

	// decisions
	assert.equal(sessionA.decisions.commits, 2)
	assert.equal(sessionA.decisions.declines, 5)
	assert.equal(sessionA.decisions.observes, 1)
	assert.equal(sessionA.decisions.failures, 1)
	assert.deepEqual(sessionA.decisions.byReason, {
		demoted: 2,
		'offload-size': 2,
		merged: 1,
		'retains-tail': 1,
		'reasoning-protected': 1,
		'would-demote': 1,
		'compact-error': 1,
	})

	// cache: weighted aggregate over both usage records, DSH exclusive shape included.
	// Record 1: inputTokens=1000, cacheRead=800, cacheWrite=50, output=100
	// Record 2 (exclusive): rawInput=200 + cacheRead=600 + cacheWrite=100 => input=900,
	//   uncached=200, cacheRead=600, output=100
	// Totals: input=1900, cacheRead=1400, cacheWrite=150, output=200, uncached=500
	assert.deepEqual(sessionA.cache, {
		requests: 2,
		inputTokens: 1900,
		outputTokens: 200,
		cacheReadTokens: 1400,
		cacheWriteTokens: 150,
		uncachedInputTokens: 500,
		cacheHitRate: 1400 / 1900,
	})
	assert.equal(sessionA.cache.requests, 2)

	// session B is isolated
	assert.equal(sessionB.recordCount, 3)
	assert.equal(sessionB.window.samples, 1)
	assert.equal(sessionB.window.overBudgetSteps, 0)
	assert.equal(sessionB.transitions.offload, 1)
	assert.equal(sessionB.decisions.commits, 1)
	assert.equal(sessionB.cache.requests, 1)
	assert.equal(sessionB.cache.cacheHitRate, 100 / 500)

	// aggregate covers both sessions
	assert.equal(report.window.samples, 3)
	assert.equal(report.transitions.offload, 2)
	assert.equal(report.decisions.commits, 3)
	assert.equal(report.cache.requests, 3)
	assert.equal(report.cache.inputTokens, 2400)
	assert.equal(report.cache.cacheReadTokens, 1500)
	assert.equal(report.cache.cacheHitRate, 1500 / 2400)

	const text = formatInspectionReport(report)
	assert.match(text, /Session sess-a/)
	assert.match(text, /Session sess-b/)
	assert.match(text, /Aggregate \(all sessions\)/)
	assert.match(text, /reasoning-protected=1/)
	assert.match(text, /hitRate=62\.5%/)
})

test('inspect --session filters cleanly and tolerates blank + malformed lines', () => {
	const path = join(root, 'filter.jsonl')
	const lines = [
		JSON.stringify(SESSION_A[0]),
		'',
		'   ',
		JSON.stringify(SESSION_B[0]),
		JSON.stringify(SESSION_A[1]),
		'{ "kind": "window", "sessionId": "sess-a", "total": ', // truncated trailing JSON
	]
	writeFileSync(path, lines.join('\n') + '\n', 'utf8')

	const parsed = parseLedgerFile(path)
	assert.equal(parsed.malformedLines, 1)
	assert.equal(parsed.records.length, 3)

	const report = summarizeLedger(parsed.records, { sessionId: 'sess-a' })
	assert.equal(report.sessions.length, 1)
	assert.equal(report.sessions[0].sessionId, 'sess-a')
	assert.equal(report.recordCount, 2)
	assert.equal(report.sessionId, 'sess-a')
	assert.equal(report.window.samples, 2)

	const c = captureIo()
	const code = runCli(['inspect', path, '--session', 'sess-a'], c.io)
	assert.equal(code, 0)
	const out = c.stdout()
	assert.match(out, /Session sess-a/)
	assert.doesNotMatch(out, /Session sess-b/)
	assert.match(out, /skipped 1 malformed line/)
})

test('inspect --json emits valid parseable JSON', () => {
	const file = writeLedger('json.jsonl', [...SESSION_A, ...SESSION_B])
	const c = captureIo()
	const code = runCli(['inspect', file, '--json'], c.io)
	assert.equal(code, 0)
	const parsed = JSON.parse(c.stdout())
	assert.equal(parsed.sessions.length, 2)
	assert.equal(parsed.sessions[0].sessionId, 'sess-a')
	assert.equal(parsed.sessions[1].sessionId, 'sess-b')
	assert.equal(parsed.recordCount, SESSION_A.length + SESSION_B.length)
	assert.equal(parsed.malformedLines, 0)
	assert.equal(parsed.window.overBudgetSteps, 1)
})

// ------------------------------------------------------------------ replay

test('replay exercises SessionWindow hysteresis (no-growth / cooldown / under-budget) with custom --work and --growth-floor', () => {
	// cap = core 0 + heavy 0 + mid 0 + light 0 + work 100000 = 100000
	// growthFloorTokens = 10000; default minStepsBetweenTransitions = 2
	const totals = [50000, 150000, 120000, 160000, 130000, 175000, 180000]
	const records = totals.map((total) => ({ kind: 'window', sessionId: 'sess-r', total }))
	const file = writeLedger('replay.jsonl', records)

	// Exact step-by-step outcome against the real SessionWindow:
	//   1: 50,000  -> under-budget
	//   2: 150,000 -> ok (shrink 20,000 -> lastTokens = 130,000, lastStep = 2)
	//   3: 120,000 -> no-growth (< 130,000 + 10,000)
	//   4: 160,000 -> ok (growth floor cleared and cooldown elapsed; lastTokens = 136,000, lastStep = 4)
	//   5: 130,000 -> no-growth
	//   6: 175,000 -> ok (step 6 - lastStep 4 >= minStepsBetweenTransitions 2; lastTokens = 145,000, lastStep = 6)
	//   7: 180,000 -> cooldown (step 7 - lastStep 6 < 2)
	const direct = replayLedger(records, {
		planOverrides: { window: { work: 100000, mid: 0, heavy: 0, coreMemory: 0 }, growthFloorTokens: 10000 },
	})
	assert.equal(direct.cap, 100000)
	assert.equal(direct.steps, totals.length)
	assert.equal(direct.crossings, 3)
	assert.deepEqual(direct.events, [2, 4, 6])
	assert.equal(direct.hypotheticalTransitions, 3)
	assert.deepEqual(direct.declinesByReason, {
		'under-budget': 1,
		'no-growth': 2,
		cooldown: 1,
	})

	// CLI with the same flags produces the same JSON shape.
	const c = captureIo()
	const code = runCli(
		[
			'replay',
			file,
			'--work',
			'100000',
			'--mid',
			'0',
			'--heavy',
			'0',
			'--core',
			'0',
			'--light',
			'0',
			'--growth-floor',
			'10000',
			'--json',
		],
		c.io,
	)
	assert.equal(code, 0)
	const report = JSON.parse(c.stdout())
	assert.equal(report.cap, 100000)
	assert.equal(report.steps, totals.length)
	assert.equal(report.crossings, direct.crossings)
	assert.deepEqual(report.events, direct.events)
	assert.equal(report.declinesByReason['no-growth'], direct.declinesByReason['no-growth'])
	assert.equal(report.declinesByReason.cooldown, direct.declinesByReason.cooldown)
	assert.equal(report.declinesByReason['under-budget'], direct.declinesByReason['under-budget'])

	// Verify exact step-by-step outcome against the real SessionWindow.
	const plan = resolvePlan({ window: { work: 100000, mid: 0, heavy: 0, coreMemory: 0 }, growthFloorTokens: 10000 })
	assert.equal(windowCap(plan), 100000)
	const win = new SessionWindow(plan)
	const expected = []
	for (const total of totals) {
		win.noteStep()
		const verdict = win.shouldCompact(total, plan)
		expected.push(verdict.reason)
		if (verdict.allowed) {
			const excess = Math.max(0, total - 100000)
			const shrink = Math.max(1, Math.round(excess * 0.4))
			win.recordTransition({ beforeTokens: total, afterTokens: Math.max(0, total - shrink) })
		}
	}
	assert.equal(expected[0], 'under-budget')
	assert.equal(expected[1], 'ok')
	assert.equal(expected[2], 'no-growth')
	assert.equal(expected[3], 'ok')
	assert.equal(expected[4], 'no-growth')
	assert.equal(expected[5], 'ok')
	assert.equal(expected[6], 'cooldown')

	const human = formatReplayReport(direct)
	assert.match(human, /Replay cap 100,000/)
	assert.match(human, /work=100,000/)
	assert.match(human, /growthFloor=10,000/)
	assert.match(human, /no-growth=/)
	assert.match(human, /cooldown=/)
	assert.match(human, /under-budget=1/)
})

test('replay format is emitted in human-readable mode and rejects bad numeric flags', () => {
	const file = writeLedger('replay-human.jsonl', [{ kind: 'window', sessionId: 's', total: 200000 }])
	const c = captureIo()
	assert.equal(runCli(['replay', file, '--work', '50000'], c.io), 0)
	assert.match(c.stdout(), /Replay cap/)
	assert.match(c.stdout(), /crossings=1/)
	assert.match(c.stdout(), /hypotheticalTransitions=1/)

	const bad = captureIo()
	assert.equal(runCli(['replay', file, '--work', 'not-a-number'], bad.io), 1)
	assert.match(bad.stderr(), /invalid value for --work/)
})

// ------------------------------------------------------------------ CLI exit codes

test('--help, --version, missing file, and unknown command return expected exit codes', () => {
	const help = captureIo()
	assert.equal(runCli(['--help'], help.io), 0)
	assert.match(help.stdout(), /core-attention inspect/)

	const shortHelp = captureIo()
	assert.equal(runCli(['-h'], shortHelp.io), 0)
	assert.match(shortHelp.stdout(), /Usage:/)

	const version = captureIo()
	assert.equal(runCli(['--version'], version.io), 0)
	assert.equal(version.stdout().trim(), '0.1.1')

	const shortVersion = captureIo()
	assert.equal(runCli(['-v'], shortVersion.io), 0)
	assert.equal(shortVersion.stdout().trim(), '0.1.1')

	const missing = captureIo()
	assert.equal(runCli(['inspect', join(root, 'does-not-exist.jsonl')], missing.io), 1)
	assert.match(missing.stderr(), /error:/)

	const unknown = captureIo()
	assert.equal(runCli(['bogus-command'], unknown.io), 1)
	assert.match(unknown.stderr(), /unknown command/)

	const noFiles = captureIo()
	assert.equal(runCli(['inspect'], noFiles.io), 1)
	assert.match(noFiles.stderr(), /requires at least one ledger file/)
})

// ------------------------------------------------------------------ subprocess smoke

test('subprocess smoke: node packages/cli/dist/bin.js inspect <tmp.jsonl> --json', () => {
	const file = writeLedger('smoke.jsonl', [...SESSION_A, ...SESSION_B])
	const stdout = execFileSync(process.execPath, [binPath, 'inspect', file, '--json'], {
		encoding: 'utf8',
	})
	const report = JSON.parse(stdout)
	assert.equal(report.sessions.length, 2)
	assert.equal(report.recordCount, SESSION_A.length + SESSION_B.length)

	const help = execFileSync(process.execPath, [binPath, '--help'], { encoding: 'utf8' })
	assert.match(help, /Usage:/)
})
