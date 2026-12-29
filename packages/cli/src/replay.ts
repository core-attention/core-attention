/**
 * Offline replay of recorded window trajectories against candidate
 * `WindowPlan` budgets using the real `SessionWindow` state machine.
 *
 * Each recorded `window.total` is fed into `SessionWindow.shouldCompact()` so
 * hysteresis (`growthFloorTokens`), cooldown (`minStepsBetweenTransitions`),
 * saturation (`minShrinkRatio`), fruitless attempts, and the per-turn budget
 * are exercised authentically rather than approximated.
 *
 * @module @core-attention/cli/replay
 */

import { SessionWindow, resolvePlan, windowCap } from '@core-attention/core'
import type { GateReason, WindowPlan } from '@core-attention/core'

/** One decoded JSON object from a JSONL ledger. */
export type LedgerRecord = Record<string, unknown>

/** Options for {@link replayLedger}. */
export interface ReplayOptions {
	/** Partial config passed to `resolvePlan`. */
	planOverrides?: Record<string, unknown>
	/**
	 * Fraction of the over-cap excess a hypothetical transition frees.
	 * Defaults to `0.4`.
	 */
	assumedShrinkRatio?: number
	/** Restrict replay to one session identifier. */
	sessionId?: string
}

/** Replay result for one session trajectory. */
export interface SessionReplayResult {
	/** Session identifier (`'unknown'` when absent from the record). */
	sessionId: string
	/** Number of recorded window steps replayed. */
	steps: number
	/** Window cap implied by the candidate plan. */
	cap: number
	/** Number of steps whose verdict was `allowed: true`. */
	crossings: number
	/** Number of hypothetical transitions committed after a gate opened. */
	hypotheticalTransitions: number
	/** Map of `GateReason -> count` for every declined step. */
	declinesByReason: Record<string, number>
	/** 1-based step indices where the gate would open. */
	events: number[]
}

/** Complete replay report returned by {@link replayLedger}. */
export interface ReplayReport {
	/** The candidate plan that was replayed. */
	plan: WindowPlan
	/** Assumed shrink ratio applied to each hypothetical transition. */
	assumedShrinkRatio: number
	/** Per-session replay results. */
	sessions: SessionReplayResult[]
	/** Aggregate across all replayed sessions. */
	steps: number
	/** Window cap implied by the candidate plan. */
	cap: number
	/** Total number of gate-open crossings. */
	crossings: number
	/** Total number of hypothetical transitions. */
	hypotheticalTransitions: number
	/** Aggregate `GateReason -> count` across all sessions. */
	declinesByReason: Record<string, number>
	/** Aggregate 1-based step indices where the gate would open, per session concatenated. */
	events: number[]
	/** Plan overrides requested for this replay, if any. */
	planOverrides?: Record<string, unknown>
}

const DEFAULT_SHRINK_RATIO = 0.4
const UNKNOWN_SESSION = 'unknown'

function isRecord(value: unknown): value is LedgerRecord {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function finiteNonNegative(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function stringValue(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function normalizeShrinkRatio(value: unknown): number {
	const numeric = typeof value === 'number' ? value : Number(value)
	if (!Number.isFinite(numeric) || numeric <= 0) return DEFAULT_SHRINK_RATIO
	return Math.min(1, numeric)
}

interface ExtractedTrajectory {
	sessionId: string
	totals: number[]
}

function extractTrajectories(
	records: readonly LedgerRecord[],
	sessionFilter: string | undefined,
): ExtractedTrajectory[] {
	const bySession = new Map<string, number[]>()
	for (const record of records) {
		if (!isRecord(record) || record.kind !== 'window') continue
		const sessionId = stringValue(record.sessionId) ?? UNKNOWN_SESSION
		if (sessionFilter !== undefined && sessionId !== sessionFilter) continue
		const total = finiteNonNegative(record.total)
		if (total === undefined) continue
		let trajectory = bySession.get(sessionId)
		if (trajectory === undefined) {
			trajectory = []
			bySession.set(sessionId, trajectory)
		}
		trajectory.push(total)
	}

	const trajectories: ExtractedTrajectory[] = []
	for (const [sessionId, totals] of bySession) {
		trajectories.push({ sessionId, totals })
	}
	trajectories.sort((a, b) => a.sessionId.localeCompare(b.sessionId))
	return trajectories
}

function replayTrajectory(
	sessionId: string,
	totals: readonly number[],
	plan: WindowPlan,
	assumedShrinkRatio: number,
): SessionReplayResult {
	const win = new SessionWindow(plan)
	const cap = windowCap(plan)
	const declinesByReason: Record<string, number> = {}
	const events: number[] = []
	let crossings = 0
	let hypotheticalTransitions = 0

	for (let index = 0; index < totals.length; index += 1) {
		const stepIndex = index + 1
		win.noteStep()
		const simulatedTotal = totals[index]
		const verdict = win.shouldCompact(simulatedTotal, plan)

		if (!verdict.allowed) {
			const reason: GateReason | string = verdict.reason
			declinesByReason[reason] = (declinesByReason[reason] ?? 0) + 1
			continue
		}

		crossings += 1
		events.push(stepIndex)

		// Simulate a hypothetical transition that frees a fraction of the excess,
		// then record it so cooldown / saturation / turn-budget are exercised.
		const excess = Math.max(0, simulatedTotal - cap)
		const shrink = Math.max(1, Math.round(excess * assumedShrinkRatio))
		const afterTokens = Math.max(0, simulatedTotal - shrink)
		win.recordTransition({ beforeTokens: simulatedTotal, afterTokens })
		hypotheticalTransitions += 1
	}

	return {
		sessionId,
		steps: totals.length,
		cap,
		crossings,
		hypotheticalTransitions,
		declinesByReason,
		events,
	}
}

/** Replay recorded `window.total` trajectories through the real `SessionWindow` gate. */
export function replayLedger(
	records: readonly LedgerRecord[],
	options: ReplayOptions = {},
): ReplayReport {
	const plan = resolvePlan(options.planOverrides ?? {})
	const assumedShrinkRatio = normalizeShrinkRatio(options.assumedShrinkRatio)
	const trajectories = extractTrajectories(records, options.sessionId)

	const sessions: SessionReplayResult[] = trajectories.map((trajectory) =>
		replayTrajectory(trajectory.sessionId, trajectory.totals, plan, assumedShrinkRatio),
	)

	const declinesByReason: Record<string, number> = {}
	const events: number[] = []
	let steps = 0
	let crossings = 0
	let hypotheticalTransitions = 0
	for (const session of sessions) {
		steps += session.steps
		crossings += session.crossings
		hypotheticalTransitions += session.hypotheticalTransitions
		events.push(...session.events)
		for (const [reason, count] of Object.entries(session.declinesByReason)) {
			declinesByReason[reason] = (declinesByReason[reason] ?? 0) + count
		}
	}

	const report: ReplayReport = {
		plan,
		assumedShrinkRatio,
		sessions,
		steps,
		cap: windowCap(plan),
		crossings,
		hypotheticalTransitions,
		declinesByReason,
		events,
	}
	if (options.planOverrides !== undefined) report.planOverrides = options.planOverrides
	return report
}

// ------------------------------------------------------------------ formatting

function formatInteger(value: number): string {
	return Math.round(value).toLocaleString('en-US')
}

function formatParam(value: number | boolean): string {
	if (typeof value !== 'number') return String(value)
	return Number.isInteger(value) ? formatInteger(value) : String(value)
}

function formatDecisions(byReason: Record<string, number>): string {
	const entries = Object.entries(byReason).sort(([a], [b]) => a.localeCompare(b))
	if (entries.length === 0) return '(none)'
	return entries.map(([reason, count]) => `${reason}=${count}`).join(', ')
}

const PLAN_PARAM_KEYS = [
	['coreMemory', 'core'],
	['heavy', 'heavy'],
	['mid', 'mid'],
	['light', 'light'],
	['work', 'work'],
	['triggerRatio', 'trigger'],
	['growthFloorTokens', 'growthFloor'],
	['minStepsBetweenTransitions', 'minSteps'],
	['maxTransitionsPerTurn', 'maxPerTurn'],
	['minShrinkRatio', 'minShrink'],
] as const

function renderPlan(plan: WindowPlan, shrinkRatio: number): string[] {
	const parts = PLAN_PARAM_KEYS.map(([key, label]) => `${label}=${formatParam(plan[key])}`)
	parts.push(`shrinkRatio=${shrinkRatio}`)
	return [`  plan          ${parts.join(' ')}`]
}

/** Render a replay report as a concise human-readable summary. */
export function formatReplayReport(report: ReplayReport): string {
	const lines: string[] = []
	lines.push(`Replay cap ${formatInteger(report.cap)} across ${report.sessions.length} session(s)`)
	lines.push(...renderPlan(report.plan, report.assumedShrinkRatio))

	if (report.sessions.length === 0) {
		lines.push('No window records found to replay.')
		return lines.join('\n')
	}

	for (const session of report.sessions) {
		lines.push('')
		lines.push(`Session ${session.sessionId}`)
		lines.push(
			`  steps=${session.steps} cap=${formatInteger(session.cap)} ` +
				`crossings=${session.crossings} hypotheticalTransitions=${session.hypotheticalTransitions}`,
		)
		lines.push(`  declines      ${formatDecisions(session.declinesByReason)}`)
		lines.push(
			`  events        ${session.events.length > 0 ? session.events.join(', ') : '(none)'}`,
		)
	}

	if (report.sessions.length > 1) {
		lines.push('')
		lines.push('Aggregate')
		lines.push(
			`  steps=${report.steps} cap=${formatInteger(report.cap)} ` +
				`crossings=${report.crossings} hypotheticalTransitions=${report.hypotheticalTransitions}`,
		)
		lines.push(`  declines      ${formatDecisions(report.declinesByReason)}`)
	}

	return lines.join('\n')
}
