/**
 * Task-plan state and completed semantic boundaries reconstructed from the
 * append-only session log (`update_task_plan` tool calls).
 *
 * Mirrors `CoreMemoryStore`: no external state, incremental scan, fail-open on
 * malformed input. Supports both legacy full-plan replacement and the
 * incremental low-token ops (`init`, `advance`, `add_chapter`, `revise`,
 * `history`) added in v0.5.0.
 *
 * @module @core-attention/runtime/plan-store
 */

import {
	PLAN_TOOL,
	applyTaskPlanOp,
	estimateTokens,
	parseTaskPlanOp,
	renderPlanFocusBlock,
	renderPlanHistory,
} from '@core-attention/core'
import type {
	PlanBoundarySummary,
	PlanItemStatus,
	SessionLogPort,
	TaskPlan,
	TaskPlanOp,
} from '@core-attention/core'

export interface PlanBoundary {
	kind: 'chapter' | 'subtask'
	chapterIndex: number
	subtaskIndex?: number
	title: string
	outcome?: string
	startSeq: number
	endSeq: number
}

export interface PlanState {
	plan: TaskPlan
	/** Completed semantic units; chapters appear only when every subtask is done. */
	boundaries: PlanBoundary[]
	/** Start seq of the currently active subtask (protected from non-urgent cuts). */
	activeStartSeq: number | null
}

/** Result of evaluating one `update_task_plan` operation against a session log. */
export interface PlanEvalResult {
	ok: boolean
	op?: TaskPlanOp['op']
	mutated: boolean
	plan?: TaskPlan
	boundaries?: PlanBoundary[]
	focusBlock: string
	historyBlock?: string
	tokens: number
	chapters: number
	subtasks: number
	error?: string
}

export interface PlanEvalOptions {
	/**
	 * Tool call id of the in-flight `update_task_plan` call (already appended to
	 * the log by the DSH assistant/message). That call is skipped when building
	 * the pre-op state so the operation is applied exactly once.
	 */
	excludeCallId?: string
}

interface SessionPlanState {
	scannedTo: number
	plan: TaskPlan | null
	lastUpdateSeq: number
	chapterStart: Map<number, number>
	subtaskStart: Map<string, number>
	subtaskDoneAt: Map<string, number>
}

function createSessionState(): SessionPlanState {
	return {
		scannedTo: 0,
		plan: null,
		lastUpdateSeq: 0,
		chapterStart: new Map(),
		subtaskStart: new Map(),
		subtaskDoneAt: new Map(),
	}
}

function subtaskKey(chapterIndex: number, subtaskIndex: number): string {
	return `${chapterIndex}:${subtaskIndex}`
}

function isStatus(value: unknown): value is PlanItemStatus {
	return value === 'pending' || value === 'active' || value === 'done'
}

function countSubtasks(plan: TaskPlan): number {
	let total = 0
	for (const chapter of plan.chapters) total += chapter.subtasks.length
	return total
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Parse raw `update_task_plan` tool arguments (a JSON string, or an already
 * decoded object) into a canonical incremental {@link TaskPlanOp}. Returns
 * `null` on malformed input.
 */
export function parsePlanOpArguments(raw: unknown): TaskPlanOp | null {
	let decoded: unknown
	if (typeof raw === 'string') {
		if (raw.length === 0) return null
		try {
			decoded = JSON.parse(raw) as unknown
		} catch {
			return null
		}
	} else {
		decoded = raw
	}
	const parsed = parseTaskPlanOp(decoded)
	return parsed.ok ? parsed.op : null
}

/** Legacy helper: parse a full `{ goal, chapters }` plan from raw arguments. */
export function parsePlanArguments(raw: unknown): TaskPlan | null {
	if (typeof raw !== 'string' || raw.length === 0) return null
	try {
		const parsed = JSON.parse(raw) as unknown
		if (!isRecord(parsed)) return null
		const op = parsePlanOpArguments(parsed)
		if (!op) return null
		if (op.op === 'replace') {
			if (typeof op.goal !== 'string') return null
			return { goal: op.goal, chapters: op.chapters }
		}
		if (op.op === 'init') {
			const applied = applyTaskPlanOp(null, op)
			return applied.ok ? applied.plan : null
		}
		return null
	} catch {
		return null
	}
}

function clearChapterTimings(state: SessionPlanState, chapterIndex: number): void {
	state.chapterStart.delete(chapterIndex)
	const prefix = `${chapterIndex}:`
	for (const key of [...state.subtaskStart.keys()]) {
		if (key.startsWith(prefix)) state.subtaskStart.delete(key)
	}
	for (const key of [...state.subtaskDoneAt.keys()]) {
		if (key.startsWith(prefix)) state.subtaskDoneAt.delete(key)
	}
}

function pruneStale(state: SessionPlanState, plan: TaskPlan): void {
	for (const key of [...state.chapterStart.keys()]) {
		if (key >= plan.chapters.length) state.chapterStart.delete(key)
	}
	for (const key of [...state.subtaskStart.keys()]) {
		const [ci, si] = key.split(':').map(Number)
		if (!(ci < plan.chapters.length) || !(si < plan.chapters[ci].subtasks.length)) {
			state.subtaskStart.delete(key)
		}
	}
	for (const key of [...state.subtaskDoneAt.keys()]) {
		const [ci, si] = key.split(':').map(Number)
		if (!(ci < plan.chapters.length) || !(si < plan.chapters[ci].subtasks.length)) {
			state.subtaskDoneAt.delete(key)
		}
	}
}

/**
 * Apply one validated plan version observed at `seq` (the tool/call seq).
 * Completion boundaries end at `seq - 1` because the plan-update tool call
 * itself belongs to the next section.
 */
function applyUpdate(state: SessionPlanState, plan: TaskPlan, seq: number): void {
	const previous = state.plan
	const previousUpdateSeq = state.lastUpdateSeq
	const endSeq = Math.max(-1, seq - 1)
	const isInitial = previous === null

	for (let ci = 0; ci < plan.chapters.length; ci += 1) {
		const chapter = plan.chapters[ci]
		const prevChapter = previous?.chapters[ci]
		const chapterChanged = isInitial || !prevChapter || prevChapter.title !== chapter.title
		if (chapterChanged) clearChapterTimings(state, ci)

		let anyStarted = false
		for (let si = 0; si < chapter.subtasks.length; si += 1) {
			const subtask = chapter.subtasks[si]
			const key = subtaskKey(ci, si)
			const prevSubtask = chapterChanged ? undefined : prevChapter.subtasks[si]
			const titleChanged = prevSubtask !== undefined && prevSubtask.title !== subtask.title
			if (titleChanged) {
				state.subtaskStart.delete(key)
				state.subtaskDoneAt.delete(key)
			}
			const prevStatus: PlanItemStatus | null = !titleChanged && prevSubtask ? prevSubtask.status : null

			if (isStatus(subtask.status) && (subtask.status === 'active' || subtask.status === 'done')) {
				anyStarted = true
			}

			if (subtask.status === 'active') {
				if (prevStatus !== 'active') {
					// Start of a new active section (creation, pending->active, or reactivation).
					state.subtaskStart.set(key, seq)
				}
				state.subtaskDoneAt.delete(key)
			} else if (subtask.status === 'done') {
				if (prevStatus !== 'done') {
					if (!state.subtaskStart.has(key)) {
						// Completed directly from pending without an explicit active update:
						// the work started after the previous plan update.
						state.subtaskStart.set(key, isInitial ? seq : previousUpdateSeq)
					}
					state.subtaskDoneAt.set(key, endSeq)
				}
			} else {
				// pending (including reverted done/active sections)
				state.subtaskDoneAt.delete(key)
				if (prevStatus === 'active' || prevStatus === 'done') state.subtaskStart.delete(key)
			}
		}

		if (anyStarted && !state.chapterStart.has(ci)) {
			let start: number | undefined
			for (let si = 0; si < chapter.subtasks.length; si += 1) {
				const value = state.subtaskStart.get(subtaskKey(ci, si))
				if (value !== undefined && (start === undefined || value < start)) start = value
			}
			state.chapterStart.set(ci, start ?? (isInitial ? seq : previousUpdateSeq))
		} else if (!anyStarted) {
			state.chapterStart.delete(ci)
		}
	}

	pruneStale(state, plan)
	state.plan = plan
	state.lastUpdateSeq = seq
}

function chapterOutcome(chapter: TaskPlan['chapters'][number]): string | undefined {
	const parts: string[] = []
	for (const subtask of chapter.subtasks) {
		if (subtask.status === 'done' && subtask.outcome) parts.push(subtask.outcome)
	}
	return parts.length > 0 ? parts.join(' | ') : undefined
}

function deriveState(state: SessionPlanState): PlanState | null {
	const plan = state.plan
	if (!plan) return null
	const boundaries: PlanBoundary[] = []
	let activeStartSeq: number | null = null

	for (let ci = 0; ci < plan.chapters.length; ci += 1) {
		const chapter = plan.chapters[ci]
		const chapterStart = state.chapterStart.get(ci)
		let earliestStart: number | undefined

		for (let si = 0; si < chapter.subtasks.length; si += 1) {
			const subtask = chapter.subtasks[si]
			const key = subtaskKey(ci, si)
			const start = state.subtaskStart.get(key)
			if (subtask.status === 'active') {
				const activeStart = start ?? chapterStart ?? state.lastUpdateSeq
				if (activeStartSeq === null || activeStart < activeStartSeq) activeStartSeq = activeStart
			}
			if (subtask.status !== 'pending' && start !== undefined) {
				if (earliestStart === undefined || start < earliestStart) earliestStart = start
			}
		}

		const allDone =
			chapter.subtasks.length > 0 && chapter.subtasks.every((subtask) => subtask.status === 'done')
		if (allDone) {
			let endSeq = -1
			for (let si = 0; si < chapter.subtasks.length; si += 1) {
				const doneAt = state.subtaskDoneAt.get(subtaskKey(ci, si))
				if (doneAt !== undefined && doneAt > endSeq) endSeq = doneAt
			}
			const startSeq = chapterStart ?? earliestStart ?? state.lastUpdateSeq
			const outcome = chapterOutcome(chapter)
			if (endSeq >= startSeq) {
				boundaries.push({
					kind: 'chapter',
					chapterIndex: ci,
					title: chapter.title,
					...(outcome !== undefined ? { outcome } : {}),
					startSeq,
					endSeq,
				})
			}
			continue
		}

		for (let si = 0; si < chapter.subtasks.length; si += 1) {
			const subtask = chapter.subtasks[si]
			if (subtask.status !== 'done') continue
			const key = subtaskKey(ci, si)
			const startSeq = state.subtaskStart.get(key) ?? chapterStart ?? earliestStart ?? state.lastUpdateSeq
			const endSeq = state.subtaskDoneAt.get(key) ?? (state.lastUpdateSeq - 1)
			if (endSeq < startSeq) continue
			boundaries.push({
				kind: 'subtask',
				chapterIndex: ci,
				subtaskIndex: si,
				title: subtask.title,
				...(subtask.outcome !== undefined && subtask.outcome !== '' ? { outcome: subtask.outcome } : {}),
				startSeq,
				endSeq,
			})
		}
	}

	return { plan, boundaries, activeStartSeq }
}

/** Composite key used by {@link exportBoundaries} / {@link importBoundaries}. */
const BOUNDARY_KEY = '__boundaryKey__'

/** Attach deterministic per-boundary keys so chapters and subtasks never collide. */
function exportBoundaries(boundaries: readonly PlanBoundary[]): PlanBoundarySummary[] {
	const seen = new Map<string, number>()
	return boundaries.map((boundary) => {
		const base = `${boundary.kind}:${boundary.chapterIndex}:${boundary.subtaskIndex ?? -1}`
		const ordinal = seen.get(base) ?? 0
		seen.set(base, ordinal + 1)
		return {
			kind: boundary.kind,
			chapterIndex: boundary.chapterIndex,
			...(boundary.subtaskIndex !== undefined ? { subtaskIndex: boundary.subtaskIndex } : {}),
			startSeq: boundary.startSeq,
			endSeq: boundary.endSeq,
			...(boundary.outcome !== undefined ? { outcome: boundary.outcome } : {}),
			[BOUNDARY_KEY]: `${base}#${ordinal}`,
		} as PlanBoundarySummary
	})
}

/**
 * Scan `log` from `0` to `total` into `state`, optionally skipping one
 * in-flight `update_task_plan` tool call. Malformed or unknown ops are ignored
 * fail-open.
 */
function scanLog(
	log: SessionLogPort,
	state: SessionPlanState,
	total: number,
	options: { skipCallId?: string; skipSeq?: number } = {},
): void {
	const { skipCallId, skipSeq } = options
	for (let seq = 0; seq < total; seq += 1) {
		if (skipSeq !== undefined && seq === skipSeq) continue
		let event
		try {
			event = log.eventAt(seq)
		} catch {
			continue
		}
		if (!event || event.kind !== 'tool/call' || event.name !== PLAN_TOOL) continue
		if (skipCallId !== undefined && event.callId === skipCallId) continue
		const op = parsePlanOpArguments(event.arguments)
		if (!op) continue
		try {
			const applied = applyTaskPlanOp(state.plan, op)
			if (!applied.ok || !applied.mutated) continue
			applyUpdate(state, applied.plan, seq)
		} catch {
			// Fail-open: keep the previous valid plan state.
		}
	}
	state.scannedTo = total
}

/**
 * Locate the `update_task_plan` tool/call that is currently in flight: the
 * most recent such call that has no matching `tool/result` after it yet.
 * Returns its seq and callId (if present), or `null` when none is pending.
 */
function findInFlightPlanCall(
	log: SessionLogPort,
	total: number,
	excludeCallId?: string,
): { seq: number; callId?: string } | null {
	let lastCallSeq = -1
	let lastCallId: string | undefined
	for (let seq = 0; seq < total; seq += 1) {
		let event
		try {
			event = log.eventAt(seq)
		} catch {
			continue
		}
		if (!event) continue
		if (event.kind === 'tool/call' && event.name === PLAN_TOOL) {
			lastCallSeq = seq
			lastCallId = event.callId
			continue
		}
		if (
			event.kind === 'tool/result' &&
			lastCallSeq !== -1 &&
			(event.callId !== undefined ? event.callId === lastCallId : event.name === PLAN_TOOL)
		) {
			lastCallSeq = -1
			lastCallId = undefined
		}
	}
	if (lastCallSeq === -1) return null
	if (excludeCallId !== undefined && lastCallId !== excludeCallId) return null
	return { seq: lastCallSeq, ...(lastCallId !== undefined ? { callId: lastCallId } : {}) }
}

export class PlanStore {
	readonly sessions = new Map<string, SessionPlanState>()
	updates = 0

	private _state(log: SessionLogPort): SessionPlanState {
		const id = String(log.id)
		let state = this.sessions.get(id)
		if (state === undefined) {
			state = createSessionState()
			this.sessions.set(id, state)
		}
		return state
	}

	/**
	 * Scan newly appended `update_task_plan` tool calls and return the latest
	 * plan plus its completed boundaries. Returns `null` when no valid plan has
	 * ever been recorded. Never throws: malformed entries are ignored.
	 *
	 * Each call is replayed as an incremental op (`init` / `advance` /
	 * `add_chapter` / `revise` / `replace`); non-mutating ops (`history`) leave
	 * the plan and boundary timings untouched.
	 */
	get(log: SessionLogPort): PlanState | null {
		let state: SessionPlanState
		let total: number
		try {
			state = this._state(log)
			total = Number(log.length)
			if (!Number.isFinite(total) || total < state.scannedTo) return deriveState(state)
		} catch {
			return null
		}
		for (let seq = state.scannedTo; seq < total; seq += 1) {
			let event
			try {
				event = log.eventAt(seq)
			} catch {
				continue
			}
			if (!event || event.kind !== 'tool/call' || event.name !== PLAN_TOOL) continue
			const op = parsePlanOpArguments(event.arguments)
			if (!op) continue
			try {
				const applied = applyTaskPlanOp(state.plan, op)
				if (!applied.ok) continue
				if (!applied.mutated) continue
				applyUpdate(state, applied.plan, seq)
				this.updates += 1
			} catch {
				// Fail-open: keep the previous valid plan state.
			}
		}
		state.scannedTo = total
		return deriveState(state)
	}

	/**
	 * Evaluate one `update_task_plan` operation against the session log,
	 * applying it exactly once to the pre-call plan state and rendering the
	 * compact LOD focus view (or the full history directory for `history`).
	 *
	 * When the in-flight call is already appended to `log` (DSH appends the
	 * assistant/message before `tool.execute()`), it is skipped while building
	 * the pre-call state so the op is not double-applied.
	 */
	evaluateOperation(
		log: SessionLogPort | null | undefined,
		input: unknown,
		options: PlanEvalOptions = {},
	): PlanEvalResult {
		const parsed = parseTaskPlanOp(input)
		if (!parsed.ok) {
			return {
				ok: false,
				mutated: false,
				focusBlock: '',
				tokens: 0,
				chapters: 0,
				subtasks: 0,
				error: parsed.reason,
			}
		}
		const op = parsed.op

		if (!log) {
			const applied = applyTaskPlanOp(null, op)
			if (!applied.ok) {
				return {
					ok: false,
					op: op.op,
					mutated: false,
					focusBlock: '',
					tokens: 0,
					chapters: 0,
					subtasks: 0,
					error: applied.reason,
				}
			}
			const focusBlock = renderPlanFocusBlock(applied.plan)
			return {
				ok: true,
				op: op.op,
				mutated: applied.mutated,
				plan: applied.plan,
				boundaries: [],
				focusBlock,
				...(op.op === 'history' ? { historyBlock: renderPlanHistory(applied.plan) } : {}),
				tokens: estimateTokens(focusBlock),
				chapters: applied.plan.chapters.length,
				subtasks: countSubtasks(applied.plan),
			}
		}

		const total = Number.isFinite(Number(log.length)) ? Math.max(0, Number(log.length)) : 0
		const inFlight = findInFlightPlanCall(log, total, options.excludeCallId)
		const preState = createSessionState()
		scanLog(log, preState, total, {
			...(inFlight !== null ? { skipSeq: inFlight.seq } : {}),
			...(options.excludeCallId !== undefined ? { skipCallId: options.excludeCallId } : {}),
		})

		const applied = applyTaskPlanOp(preState.plan, op)
		if (!applied.ok) {
			return {
				ok: false,
				op: op.op,
				mutated: false,
				focusBlock: '',
				tokens: 0,
				chapters: 0,
				subtasks: 0,
				error: applied.reason,
			}
		}

		const postState = createSessionState()
		copySessionState(preState, postState)
		const postSeq = inFlight !== null ? inFlight.seq : total
		if (applied.mutated) applyUpdate(postState, applied.plan, postSeq)
		const derived = deriveState(postState) ?? { plan: applied.plan, boundaries: [], activeStartSeq: null }
		const boundarySummaries = exportBoundaries(derived.boundaries)

		const focusBlock = renderPlanFocusBlock(applied.plan, { boundaries: boundarySummaries })
		const historyBlock =
			op.op === 'history' ? renderPlanHistory(applied.plan, boundarySummaries) : undefined

		const tokens = estimateTokens(focusBlock)
		return {
			ok: true,
			op: op.op,
			mutated: applied.mutated,
			plan: applied.plan,
			boundaries: derived.boundaries,
			focusBlock,
			...(historyBlock !== undefined ? { historyBlock } : {}),
			tokens,
			chapters: applied.plan.chapters.length,
			subtasks: countSubtasks(applied.plan),
		}
	}

	forget(sessionId: string): void {
		this.sessions.delete(String(sessionId))
	}
}

function copySessionState(source: SessionPlanState, target: SessionPlanState): void {
	target.scannedTo = source.scannedTo
	target.plan = source.plan
	target.lastUpdateSeq = source.lastUpdateSeq
	for (const [key, value] of source.chapterStart) target.chapterStart.set(key, value)
	for (const [key, value] of source.subtaskStart) target.subtaskStart.set(key, value)
	for (const [key, value] of source.subtaskDoneAt) target.subtaskDoneAt.set(key, value)
}
