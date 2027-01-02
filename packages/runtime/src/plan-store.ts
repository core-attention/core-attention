/**
 * Task-plan state and completed semantic boundaries reconstructed from the
 * append-only session log (`update_task_plan` tool calls).
 *
 * Mirrors `CoreMemoryStore`: no external state, incremental scan, fail-open on
 * malformed input.
 *
 * @module @core-attention/runtime/plan-store
 */

import { PLAN_TOOL, validateTaskPlan } from '@core-attention/core'
import type { PlanItemStatus, SessionLogPort, TaskPlan } from '@core-attention/core'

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

export function parsePlanArguments(raw: unknown): TaskPlan | null {
	if (typeof raw !== 'string' || raw.length === 0) return null
	try {
		const parsed = JSON.parse(raw) as unknown
		const validation = validateTaskPlan(parsed)
		return validation.ok ? validation.plan : null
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
			const plan = parsePlanArguments(event.arguments)
			if (!plan) continue
			try {
				applyUpdate(state, plan, seq)
				this.updates += 1
			} catch {
				// Fail-open: keep the previous valid plan state.
			}
		}
		state.scannedTo = total
		return deriveState(state)
	}

	forget(sessionId: string): void {
		this.sessions.delete(String(sessionId))
	}
}
