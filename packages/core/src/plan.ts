/**
 * Structured task plan model: main goal -> chapters -> subtasks.
 *
 * Pure data types and helpers shared by the runtime `PlanStore`, the task-plan
 * update tool, and semantic compaction planning. No I/O, no harness imports.
 *
 * Supports both legacy full-plan replacement and incremental low-token
 * operations (`init`, `advance`, `add_chapter`, `revise`, `history`) for
 * continuous long-running sessions, plus an O(1)-bounded LOD focus renderer.
 *
 * @module @core-attention/core/plan
 */

import { estimateTokens } from './text.js'

export type PlanItemStatus = 'pending' | 'active' | 'done'

export interface PlanSubtask {
	title: string
	status: PlanItemStatus
	outcome?: string
}

export interface PlanChapter {
	title: string
	subtasks: PlanSubtask[]
}

export interface TaskPlan {
	goal: string
	chapters: PlanChapter[]
}

/** Inline subtask shorthand accepted by incremental ops. */
export type PlanSubtaskInput =
	| string
	| { title: string; status?: PlanItemStatus; outcome?: string }

export interface PlanChapterInput {
	title: string
	subtasks: PlanSubtaskInput[]
}

/** Incremental low-token task-plan operation. */
export type TaskPlanOp =
	| { op: 'init'; goal: string; chapters: PlanChapterInput[] }
	| { op: 'advance'; outcome?: string }
	| { op: 'add_chapter'; title: string; subtasks: PlanSubtaskInput[]; activate?: boolean }
	| { op: 'revise'; chapter: number; title?: string; subtasks?: PlanSubtaskInput[] }
	| { op: 'history' }
	| { op: 'replace'; goal?: string; chapters: PlanChapter[] }

export type TaskPlanOpParseResult =
	| { ok: true; op: TaskPlanOp }
	| { ok: false; reason: string }

/** Transition metadata returned by an `advance` op. */
export interface PlanTransitionMeta {
	chapterIndex: number
	subtaskIndex: number
	chapterCompleted: boolean
}

export type ApplyTaskPlanOpResult =
	| { ok: true; plan: TaskPlan; mutated: boolean; completed?: PlanTransitionMeta }
	| { ok: false; reason: string }

/** Completed chapter/subtask span used to attach `(seq start..end)` pointers. */
export interface PlanBoundarySummary {
	kind: 'chapter' | 'subtask'
	chapterIndex: number
	subtaskIndex?: number
	startSeq: number
	endSeq: number
	outcome?: string
}

export interface RenderPlanFocusOptions {
	/** Number of recently completed chapters before the focus chapter to show as 1-line summaries. Default 2. */
	recentChapters?: number
	/** Number of upcoming chapters after the focus chapter to preview as 1-line titles. Default 1. */
	upcomingChapters?: number
	/** Maximum estimated token budget. Default PLAN_LIMITS.blockMaxTokens (384). */
	maxTokens?: number
	/** Optional chapter/subtask seq boundaries for attaching `(seq start..end)` pointers. */
	boundaries?: readonly PlanBoundarySummary[]
}

/** Tool name that records a new task plan version in the session log. */
export const PLAN_TOOL = 'update_task_plan'

export const PLAN_LIMITS = Object.freeze({
	goalMaxChars: 200,
	chaptersMin: 1,
	chaptersMax: 128,
	subtasksMin: 1,
	subtasksMax: 12,
	titleMaxChars: 80,
	outcomeMaxChars: 200,
	/** Upper bound on the estimated serialized plan size. */
	maxTokens: 16384,
	/** Default bounding budget for the compact LOD focus block. */
	blockMaxTokens: 384,
	/** Budget for the on-demand full chapter directory (`op="history"`). */
	historyMaxTokens: 1536,
})

export type PlanValidationResult =
	| { ok: true; plan: TaskPlan }
	| { ok: false; reason: string }

const STATUSES: ReadonlySet<string> = new Set(['pending', 'active', 'done'])

const NO_ACTIVE_TASK_PLAN = 'no active task plan; call update_task_plan with op="init" first'

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizeLine(value: string): string {
	return value.replace(/\s+/g, ' ').trim()
}

function charLength(value: string): number {
	return [...value].length
}

function clipChars(value: string, maxChars: number): string {
	if (maxChars <= 0 || charLength(value) <= maxChars) return value
	return `${[...value].slice(0, Math.max(1, maxChars - 1)).join('')}…`
}

function parseGoal(value: unknown): { ok: true; goal: string } | { ok: false; reason: string } {
	if (typeof value !== 'string') return { ok: false, reason: 'goal must be a non-empty string' }
	const goal = normalizeLine(value)
	if (!goal) return { ok: false, reason: 'goal must be a non-empty string' }
	if (charLength(goal) > PLAN_LIMITS.goalMaxChars) {
		return { ok: false, reason: `goal exceeds ${PLAN_LIMITS.goalMaxChars} characters` }
	}
	return { ok: true, goal }
}

function parseTitle(value: unknown, label: string): { ok: true; title: string } | { ok: false; reason: string } {
	if (typeof value !== 'string') return { ok: false, reason: `${label} must be a non-empty string` }
	const title = normalizeLine(value)
	if (!title) return { ok: false, reason: `${label} must be a non-empty string` }
	if (charLength(title) > PLAN_LIMITS.titleMaxChars) {
		return { ok: false, reason: `${label} exceeds ${PLAN_LIMITS.titleMaxChars} characters` }
	}
	return { ok: true, title }
}

function parseOutcome(
	value: unknown,
	label: string,
): { ok: true; outcome?: string } | { ok: false; reason: string } {
	if (value === undefined || value === null) return { ok: true }
	if (typeof value !== 'string') return { ok: false, reason: `${label} outcome must be a string` }
	const outcome = normalizeLine(value)
	if (!outcome) return { ok: true }
	if (charLength(outcome) > PLAN_LIMITS.outcomeMaxChars) {
		return { ok: false, reason: `${label} outcome exceeds ${PLAN_LIMITS.outcomeMaxChars} characters` }
	}
	return { ok: true, outcome }
}

function parseSubtask(
	value: unknown,
	label: string,
): { ok: true; subtask: PlanSubtask } | { ok: false; reason: string } {
	if (!isRecord(value)) return { ok: false, reason: `${label} must be an object` }
	const title = parseTitle(value.title, label)
	if (!title.ok) return title
	const status = value.status
	if (typeof status !== 'string' || !STATUSES.has(status)) {
		return { ok: false, reason: `${label} status must be pending, active, or done` }
	}
	const outcome = parseOutcome(value.outcome, label)
	if (!outcome.ok) return outcome
	return {
		ok: true,
		subtask: {
			title: title.title,
			status: status as PlanItemStatus,
			...(outcome.outcome !== undefined ? { outcome: outcome.outcome } : {}),
		},
	}
}

/**
 * Parse a subtask given either as a bare string title (defaults to `pending`)
 * or as an object `{ title, status?, outcome? }`. Omitted/invalid status is
 * only allowed to default when `allowDefaultStatus` is set; otherwise the
 * status must be present.
 */
function parseSubtaskInput(
	value: unknown,
	label: string,
	mode: 'default' | 'full',
): { ok: true; subtask: PlanSubtask } | { ok: false; reason: string } {
	if (typeof value === 'string') {
		const title = parseTitle(value, label)
		if (!title.ok) return title
		return { ok: true, subtask: { title: title.title, status: 'pending' } }
	}
	if (!isRecord(value)) {
		return { ok: false, reason: `${label} must be a string or an object` }
	}
	const title = parseTitle(value.title, label)
	if (!title.ok) return title
	const rawStatus = value.status
	let status: PlanItemStatus
	if (rawStatus === undefined) {
		if (mode === 'full') {
			return { ok: false, reason: `${label} status must be pending, active, or done` }
		}
		status = 'pending'
	} else if (typeof rawStatus !== 'string' || !STATUSES.has(rawStatus)) {
		return { ok: false, reason: `${label} status must be pending, active, or done` }
	} else {
		status = rawStatus as PlanItemStatus
	}
	const outcome = parseOutcome(value.outcome, label)
	if (!outcome.ok) return outcome
	return {
		ok: true,
		subtask: {
			title: title.title,
			status,
			...(outcome.outcome !== undefined ? { outcome: outcome.outcome } : {}),
		},
	}
}

function parseSubtasks(
	values: readonly unknown[],
	labelPrefix: string,
	mode: 'default' | 'full',
): { ok: true; subtasks: PlanSubtask[] } | { ok: false; reason: string } {
	if (values.length < PLAN_LIMITS.subtasksMin || values.length > PLAN_LIMITS.subtasksMax) {
		return {
			ok: false,
			reason: `${labelPrefix} must contain ${PLAN_LIMITS.subtasksMin}-${PLAN_LIMITS.subtasksMax} subtasks`,
		}
	}
	const parsed: PlanSubtask[] = []
	let activeCount = 0
	for (let si = 0; si < values.length; si += 1) {
		const parsedSubtask = parseSubtaskInput(values[si], `${labelPrefix} subtask ${si + 1}`, mode)
		if (!parsedSubtask.ok) return parsedSubtask
		if (parsedSubtask.subtask.status === 'active') activeCount += 1
		parsed.push(parsedSubtask.subtask)
	}
	if (activeCount > 1) return { ok: false, reason: 'at most one subtask may be active' }
	return { ok: true, subtasks: parsed }
}

function cloneSubtask(subtask: PlanSubtask): PlanSubtask {
	return {
		title: subtask.title,
		status: subtask.status,
		...(subtask.outcome !== undefined ? { outcome: subtask.outcome } : {}),
	}
}

function normalizeSubtaskInput(subtask: PlanSubtaskInput): PlanSubtask {
	if (typeof subtask === 'string') return { title: subtask, status: 'pending' }
	return cloneSubtask({
		title: subtask.title,
		status: subtask.status ?? 'pending',
		...(subtask.outcome !== undefined ? { outcome: subtask.outcome } : {}),
	})
}

function cloneChapter(chapter: PlanChapter): PlanChapter {
	return {
		title: chapter.title,
		subtasks: chapter.subtasks.map(cloneSubtask),
	}
}

function clonePlan(plan: TaskPlan): TaskPlan {
	return { goal: plan.goal, chapters: plan.chapters.map(cloneChapter) }
}

/** Find the first subtask index with `status`, or `null` when none matches. */
function findSubtaskIndex(chapter: PlanChapter, status: PlanItemStatus): number | null {
	for (let si = 0; si < chapter.subtasks.length; si += 1) {
		if (chapter.subtasks[si].status === status) return si
	}
	return null
}

function countActiveSubtasks(plan: TaskPlan): number {
	let count = 0
	for (const chapter of plan.chapters) {
		for (const subtask of chapter.subtasks) {
			if (subtask.status === 'active') count += 1
		}
	}
	return count
}

/**
 * Activate the first pending subtask of `chapter` when the chapter has none
 * active. Mutates `chapter` in place (callers pass a detached clone).
 */
function activateFirstPending(chapter: PlanChapter): boolean {
	const pending = findSubtaskIndex(chapter, 'pending')
	if (pending === null) return false
	chapter.subtasks[pending].status = 'active'
	return true
}

/** Demote any `active` subtasks back to `pending`. Returns true if any changed. */
function deactivateActiveSubtasks(plan: TaskPlan): boolean {
	let changed = false
	for (const chapter of plan.chapters) {
		for (const subtask of chapter.subtasks) {
			if (subtask.status === 'active') {
				subtask.status = 'pending'
				changed = true
			}
		}
	}
	return changed
}

/**
 * Validate and normalize untrusted task-plan input (e.g. tool arguments).
 * Enforces length/count limits, at most one active subtask, and a serialized
 * token budget. Returns a detached, cleaned plan on success.
 */
export function validateTaskPlan(input: unknown): PlanValidationResult {
	if (!isRecord(input)) return { ok: false, reason: 'task plan must be an object' }
	const goal = parseGoal(input.goal)
	if (!goal.ok) return goal

	const chapters = input.chapters
	if (!Array.isArray(chapters)) return { ok: false, reason: 'chapters must be an array' }
	if (chapters.length < PLAN_LIMITS.chaptersMin || chapters.length > PLAN_LIMITS.chaptersMax) {
		return { ok: false, reason: `chapters must contain ${PLAN_LIMITS.chaptersMin}-${PLAN_LIMITS.chaptersMax} chapters` }
	}

	const parsedChapters: PlanChapter[] = []
	let activeCount = 0
	for (let ci = 0; ci < chapters.length; ci += 1) {
		const rawChapter = chapters[ci]
		const chapterLabel = `chapter ${ci + 1}`
		if (!isRecord(rawChapter)) return { ok: false, reason: `${chapterLabel} must be an object` }
		const title = parseTitle(rawChapter.title, chapterLabel)
		if (!title.ok) return title
		const subtasks = rawChapter.subtasks
		if (!Array.isArray(subtasks)) return { ok: false, reason: `${chapterLabel} subtasks must be an array` }
		if (subtasks.length < PLAN_LIMITS.subtasksMin || subtasks.length > PLAN_LIMITS.subtasksMax) {
			return {
				ok: false,
				reason: `${chapterLabel} must contain ${PLAN_LIMITS.subtasksMin}-${PLAN_LIMITS.subtasksMax} subtasks`,
			}
		}
		const parsedSubtasks: PlanSubtask[] = []
		for (let si = 0; si < subtasks.length; si += 1) {
			const subtaskLabel = `chapter ${ci + 1} subtask ${si + 1}`
			const parsed = parseSubtask(subtasks[si], subtaskLabel)
			if (!parsed.ok) return parsed
			if (parsed.subtask.status === 'active') activeCount += 1
			parsedSubtasks.push(parsed.subtask)
		}
		parsedChapters.push({ title: title.title, subtasks: parsedSubtasks })
	}

	if (activeCount > 1) return { ok: false, reason: 'at most one subtask may be active' }

	const plan: TaskPlan = { goal: goal.goal, chapters: parsedChapters }
	const tokens = estimateTokens(JSON.stringify(plan))
	if (tokens > PLAN_LIMITS.maxTokens) {
		return { ok: false, reason: `plan exceeds the ~${PLAN_LIMITS.maxTokens} token estimate (got ${tokens})` }
	}
	return { ok: true, plan }
}

// --------------------------------------------------------------------- Incremental ops

/**
 * Validate the `chapters` array of a full-plan replacement. `goal` is validated
 * separately because `op: "replace"` may omit it and inherit the active plan's
 * goal.
 */
function parseReplaceChapters(
	chapters: unknown,
): { ok: true; chapters: PlanChapter[] } | { ok: false; reason: string } {
	if (!Array.isArray(chapters)) return { ok: false, reason: 'chapters must be an array' }
	if (chapters.length < PLAN_LIMITS.chaptersMin || chapters.length > PLAN_LIMITS.chaptersMax) {
		return { ok: false, reason: `chapters must contain ${PLAN_LIMITS.chaptersMin}-${PLAN_LIMITS.chaptersMax} chapters` }
	}

	const parsedChapters: PlanChapter[] = []
	let activeCount = 0
	for (let ci = 0; ci < chapters.length; ci += 1) {
		const rawChapter = chapters[ci]
		const chapterLabel = `chapter ${ci + 1}`
		if (!isRecord(rawChapter)) return { ok: false, reason: `${chapterLabel} must be an object` }
		const title = parseTitle(rawChapter.title, chapterLabel)
		if (!title.ok) return title
		const subtasks = rawChapter.subtasks
		if (!Array.isArray(subtasks)) return { ok: false, reason: `${chapterLabel} subtasks must be an array` }
		if (subtasks.length < PLAN_LIMITS.subtasksMin || subtasks.length > PLAN_LIMITS.subtasksMax) {
			return {
				ok: false,
				reason: `${chapterLabel} must contain ${PLAN_LIMITS.subtasksMin}-${PLAN_LIMITS.subtasksMax} subtasks`,
			}
		}
		const parsedSubtasks: PlanSubtask[] = []
		for (let si = 0; si < subtasks.length; si += 1) {
			const subtaskLabel = `chapter ${ci + 1} subtask ${si + 1}`
			const parsed = parseSubtask(subtasks[si], subtaskLabel)
			if (!parsed.ok) return parsed
			if (parsed.subtask.status === 'active') activeCount += 1
			parsedSubtasks.push(parsed.subtask)
		}
		parsedChapters.push({ title: title.title, subtasks: parsedSubtasks })
	}

	if (activeCount > 1) return { ok: false, reason: 'at most one subtask may be active' }
	return { ok: true, chapters: parsedChapters }
}

/**
 * Parse an untrusted `update_task_plan` argument object into a canonical
 * {@link TaskPlanOp}. Legacy full-plan calls (`{ goal, chapters }` with no `op`,
 * or `op: 'replace'`) remain fully supported. For `op: 'replace'`, `goal` may be
 * omitted: `applyTaskPlanOp` will inherit the active plan's goal.
 */
export function parseTaskPlanOp(input: unknown): TaskPlanOpParseResult {
	if (!isRecord(input)) return { ok: false, reason: 'task plan op must be an object' }

	const op = input.op
	if (op === undefined || op === 'replace') {
		const hasGoal = input.goal !== undefined
		let goal: string | undefined
		if (hasGoal) {
			const parsedGoal = parseGoal(input.goal)
			if (!parsedGoal.ok) return parsedGoal
			goal = parsedGoal.goal
		}
		const parsedChapters = parseReplaceChapters(input.chapters)
		if (!parsedChapters.ok) return parsedChapters
		const plan: TaskPlan = { goal: goal ?? '', chapters: parsedChapters.chapters }
		const tokens = estimateTokens(JSON.stringify(plan))
		if (tokens > PLAN_LIMITS.maxTokens) {
			return { ok: false, reason: `plan exceeds the ~${PLAN_LIMITS.maxTokens} token estimate (got ${tokens})` }
		}
		// Legacy calls without `op` and with no goal must still supply a goal,
		// matching `validateTaskPlan`. Explicit `op: 'replace'` is allowed to omit
		// goal and inherit the active plan's goal at apply time.
		if (op === undefined && goal === undefined) {
			return { ok: false, reason: 'goal must be a non-empty string' }
		}
		return {
			ok: true,
			op: { op: 'replace', ...(goal !== undefined ? { goal } : {}), chapters: parsedChapters.chapters },
		}
	}
	if (typeof op !== 'string') return { ok: false, reason: 'op must be a string' }

	switch (op) {
		case 'init': {
			const goal = parseGoal(input.goal)
			if (!goal.ok) return goal
			const chapters = input.chapters
			if (!Array.isArray(chapters)) return { ok: false, reason: 'chapters must be an array' }
			if (chapters.length < PLAN_LIMITS.chaptersMin || chapters.length > PLAN_LIMITS.chaptersMax) {
				return {
					ok: false,
					reason: `chapters must contain ${PLAN_LIMITS.chaptersMin}-${PLAN_LIMITS.chaptersMax} chapters`,
				}
			}
			const parsedChapters: PlanChapterInput[] = []
			let activeCount = 0
			for (let ci = 0; ci < chapters.length; ci += 1) {
				const rawChapter = chapters[ci]
				const chapterLabel = `chapter ${ci + 1}`
				if (!isRecord(rawChapter)) return { ok: false, reason: `${chapterLabel} must be an object` }
				const title = parseTitle(rawChapter.title, chapterLabel)
				if (!title.ok) return title
				const rawSubtasks = rawChapter.subtasks
				if (!Array.isArray(rawSubtasks)) {
					return { ok: false, reason: `${chapterLabel} subtasks must be an array` }
				}
				const parsedSubtasks = parseSubtasks(rawSubtasks, chapterLabel, 'default')
				if (!parsedSubtasks.ok) return parsedSubtasks
				for (const subtask of parsedSubtasks.subtasks) {
					if (subtask.status === 'active') activeCount += 1
				}
				parsedChapters.push({ title: title.title, subtasks: parsedSubtasks.subtasks })
			}
			if (activeCount > 1) return { ok: false, reason: 'at most one subtask may be active' }
			return { ok: true, op: { op: 'init', goal: goal.goal, chapters: parsedChapters } }
		}

		case 'advance': {
			const outcome = parseOutcome(input.outcome, 'advance')
			if (!outcome.ok) return outcome
			return { ok: true, op: { op: 'advance', ...(outcome.outcome !== undefined ? { outcome: outcome.outcome } : {}) } }
		}

		case 'add_chapter': {
			const title = parseTitle(input.title, 'chapter')
			if (!title.ok) return title
			const rawSubtasks = input.subtasks
			if (!Array.isArray(rawSubtasks)) return { ok: false, reason: 'chapter subtasks must be an array' }
			const parsedSubtasks = parseSubtasks(rawSubtasks, 'chapter', 'default')
			if (!parsedSubtasks.ok) return parsedSubtasks
			if (input.activate !== undefined && typeof input.activate !== 'boolean') {
				return { ok: false, reason: 'activate must be a boolean' }
			}
			return {
				ok: true,
				op: {
					op: 'add_chapter',
					title: title.title,
					subtasks: parsedSubtasks.subtasks,
					...(input.activate === true ? { activate: true } : {}),
				},
			}
		}

		case 'revise': {
			const chapter = input.chapter
			if (typeof chapter !== 'number' || !Number.isInteger(chapter) || chapter < 1) {
				return { ok: false, reason: 'chapter must be a positive integer (1-based)' }
			}
			const hasTitle = input.title !== undefined
			const hasSubtasks = input.subtasks !== undefined
			if (!hasTitle && !hasSubtasks) {
				return { ok: false, reason: 'revise requires at least one of title or subtasks' }
			}
			let title: string | undefined
			if (hasTitle) {
				const parsedTitle = parseTitle(input.title, 'chapter')
				if (!parsedTitle.ok) return parsedTitle
				title = parsedTitle.title
			}
			let subtasks: PlanSubtask[] | undefined
			if (hasSubtasks) {
				if (!Array.isArray(input.subtasks)) {
					return { ok: false, reason: 'chapter subtasks must be an array' }
				}
				const parsedSubtasks = parseSubtasks(input.subtasks as readonly unknown[], 'chapter', 'default')
				if (!parsedSubtasks.ok) return parsedSubtasks
				subtasks = parsedSubtasks.subtasks
			}
			return {
				ok: true,
				op: {
					op: 'revise',
					chapter,
					...(title !== undefined ? { title } : {}),
					...(subtasks !== undefined ? { subtasks } : {}),
				},
			}
		}

		case 'history':
			return { ok: true, op: { op: 'history' } }

		default:
			return { ok: false, reason: `unknown task plan op: ${op}` }
	}
}

/**
 * Apply one incremental {@link TaskPlanOp} to the current plan, returning a
 * detached next plan. Never mutates `current`.
 */
export function applyTaskPlanOp(current: TaskPlan | null, op: TaskPlanOp): ApplyTaskPlanOpResult {
	switch (op.op) {
		case 'replace': {
			// `op: "replace"` inherits the active plan's goal when omitted; a brand-new
			// plan still requires a non-empty goal.
			let effectiveGoal: string
			if (op.goal !== undefined) {
				const parsedGoal = parseGoal(op.goal)
				if (!parsedGoal.ok) return parsedGoal
				effectiveGoal = parsedGoal.goal
			} else if (current) {
				const parsedGoal = parseGoal(current.goal)
				if (!parsedGoal.ok) return parsedGoal
				effectiveGoal = parsedGoal.goal
			} else {
				return { ok: false, reason: 'goal must be a non-empty string' }
			}
			const next: TaskPlan = { goal: effectiveGoal, chapters: op.chapters.map(cloneChapter) }
			const validated = validateTaskPlan(next)
			if (!validated.ok) return validated
			return { ok: true, plan: validated.plan, mutated: true }
		}

		case 'init': {
			const chapters: PlanChapter[] = op.chapters.map((chapter) => ({
				title: chapter.title,
				subtasks: chapter.subtasks.map((subtask) => normalizeSubtaskInput(subtask)),
			}))
			const next: TaskPlan = { goal: op.goal, chapters }
			if (countActiveSubtasks(next) === 0) {
				activateFirstPending(next.chapters[0])
			}
			const validated = validateTaskPlan(next)
			if (!validated.ok) return validated
			return { ok: true, plan: validated.plan, mutated: true }
		}

		case 'advance': {
			if (!current) return { ok: false, reason: NO_ACTIVE_TASK_PLAN }
			const next = clonePlan(current)
			let ci = -1
			let si = -1
			for (let c = 0; c < next.chapters.length && ci === -1; c += 1) {
				const found = findSubtaskIndex(next.chapters[c], 'active')
				if (found !== null) {
					ci = c
					si = found
				}
			}
			if (ci === -1) {
				for (let c = 0; c < next.chapters.length && ci === -1; c += 1) {
					const found = findSubtaskIndex(next.chapters[c], 'pending')
					if (found !== null) {
						ci = c
						si = found
					}
				}
			}
			if (ci === -1) {
				return { ok: false, reason: 'all subtasks are already done; use op="add_chapter" to continue' }
			}
			const target = next.chapters[ci].subtasks[si]
			target.status = 'done'
			if (op.outcome !== undefined && op.outcome !== '') target.outcome = op.outcome

			let nextCi = -1
			let nextSi = -1
			for (let c = ci; c < next.chapters.length && nextCi === -1; c += 1) {
				const start = c === ci ? si + 1 : 0
				const chapter = next.chapters[c]
				for (let s = start; s < chapter.subtasks.length; s += 1) {
					if (chapter.subtasks[s].status === 'pending') {
						nextCi = c
						nextSi = s
						break
					}
				}
			}
			if (nextCi !== -1) {
				next.chapters[nextCi].subtasks[nextSi].status = 'active'
			}
			const chapterCompleted = next.chapters[ci].subtasks.every((subtask) => subtask.status === 'done')
			const validated = validateTaskPlan(next)
			if (!validated.ok) return validated
			return {
				ok: true,
				plan: validated.plan,
				mutated: true,
				completed: { chapterIndex: ci, subtaskIndex: si, chapterCompleted },
			}
		}

		case 'add_chapter': {
			if (!current) return { ok: false, reason: NO_ACTIVE_TASK_PLAN }
			if (current.chapters.length >= PLAN_LIMITS.chaptersMax) {
				return {
					ok: false,
					reason: `plan already has the maximum of ${PLAN_LIMITS.chaptersMax} chapters; use op="revise" instead`,
				}
			}
			const next = clonePlan(current)
			const hadActive = countActiveSubtasks(next) > 0
			const newChapter: PlanChapter = {
				title: op.title,
				subtasks: op.subtasks.map((subtask) => normalizeSubtaskInput(subtask)),
			}
			const newHasActive = newChapter.subtasks.some((subtask) => subtask.status === 'active')

			if (op.activate === true) {
				deactivateActiveSubtasks(next)
				if (!newHasActive) activateFirstPending(newChapter)
			} else if (!hadActive && !newHasActive) {
				activateFirstPending(newChapter)
			} else if (hadActive && newHasActive) {
				return { ok: false, reason: 'at most one subtask may be active; pass activate: true to switch focus' }
			}

			next.chapters.push(newChapter)
			const validated = validateTaskPlan(next)
			if (!validated.ok) return validated
			return { ok: true, plan: validated.plan, mutated: true }
		}

		case 'revise': {
			if (!current) return { ok: false, reason: NO_ACTIVE_TASK_PLAN }
			const idx = op.chapter - 1
			if (idx < 0 || idx >= current.chapters.length) {
				return {
					ok: false,
					reason: `chapter ${op.chapter} is out of range (plan has ${current.chapters.length} chapters)`,
				}
			}
			const next = clonePlan(current)
			const chapter = next.chapters[idx]
			if (op.title !== undefined) chapter.title = op.title
			if (op.subtasks !== undefined) {
				const hadActiveElsewhere = countActiveSubtasks(next) - (findSubtaskIndex(chapter, 'active') !== null ? 1 : 0) > 0
				const newActiveCount = op.subtasks.filter(
					(subtask) => typeof subtask !== 'string' && subtask.status === 'active',
				).length
				const newSubtaskActive = newActiveCount > 0
				if (newActiveCount > 1) {
					return { ok: false, reason: 'at most one subtask may be active' }
				}
				if (hadActiveElsewhere && newSubtaskActive) {
					return {
						ok: false,
						reason: 'at most one subtask may be active; another chapter already has an active subtask',
					}
				}
				chapter.subtasks = op.subtasks.map((subtask) => normalizeSubtaskInput(subtask))
				if (!hadActiveElsewhere && !newSubtaskActive) {
					activateFirstPending(chapter)
				}
			}
			const validated = validateTaskPlan(next)
			if (!validated.ok) return validated
			return { ok: true, plan: validated.plan, mutated: true }
		}

		case 'history': {
			if (!current) return { ok: false, reason: 'no task plan recorded yet' }
			return { ok: true, plan: clonePlan(current), mutated: false }
		}

		default: {
			const unknownOp = (op as { op?: unknown }).op
			return { ok: false, reason: `unknown task plan op: ${String(unknownOp)}` }
		}
	}
}

// --------------------------------------------------------------------- Rendering

function chapterStatus(chapter: PlanChapter): PlanItemStatus {
	if (chapter.subtasks.length > 0 && chapter.subtasks.every((subtask) => subtask.status === 'done')) return 'done'
	if (chapter.subtasks.some((subtask) => subtask.status === 'active' || subtask.status === 'done')) return 'active'
	return 'pending'
}

function chapterOutcomeGist(chapter: PlanChapter): string {
	const parts: string[] = []
	for (const subtask of chapter.subtasks) {
		if (subtask.status === 'done' && subtask.outcome) parts.push(subtask.outcome)
	}
	return parts.join(' | ')
}

function findChapterBoundary(
	boundaries: readonly PlanBoundarySummary[] | undefined,
	chapterIndex: number,
): PlanBoundarySummary | undefined {
	if (!boundaries) return undefined
	for (const boundary of boundaries) {
		if (boundary.kind === 'chapter' && boundary.chapterIndex === chapterIndex) return boundary
	}
	return undefined
}

function formatSeqRange(boundary: PlanBoundarySummary | undefined): string {
	if (!boundary) return ''
	return ` (seq ${boundary.startSeq}..${boundary.endSeq})`
}

function formatOutcomeSuffix(outcome: string | undefined): string {
	return outcome ? ` — ${outcome}` : ''
}

function renderPlanLines(
	plan: TaskPlan,
	options: { outcomes: boolean; clip: number },
): string[] {
	const clip = (text: string) => (options.clip > 0 ? clipChars(text, options.clip) : text)
	const lines = ['[TASK PLAN]', `Goal: ${clip(plan.goal)}`]
	for (let ci = 0; ci < plan.chapters.length; ci += 1) {
		const chapter = plan.chapters[ci]
		lines.push(`${ci + 1}. ${clip(chapter.title)} [${chapterStatus(chapter)}]`)
		for (const subtask of chapter.subtasks) {
			const outcome =
				options.outcomes && subtask.status === 'done' && subtask.outcome ? ` - ${subtask.outcome}` : ''
			lines.push(`   - ${clip(subtask.title)} [${subtask.status}]${outcome}`)
		}
	}
	return lines
}

function fitLines(lines: readonly string[], maxTokens: number): string {
	if (maxTokens <= 0) return ''
	const kept: string[] = []
	for (let i = 0; i < lines.length; i += 1) {
		const candidate = [...kept, lines[i]].join('\n')
		const hasMore = i < lines.length - 1
		const reserve = hasMore ? estimateTokens('…') : 0
		if (estimateTokens(candidate) + reserve > maxTokens) {
			if (kept.length === 0) {
				return clipChars(lines[i], Math.max(8, Math.floor(maxTokens * 3.5)))
			}
			kept.push('…')
			return kept.join('\n')
		}
		kept.push(lines[i])
	}
	return kept.join('\n')
}

/**
 * Render a compact `[TASK PLAN]` protocol block bounded to ~`maxTokens`.
 *
 * When the full render exceeds the budget, outcome details are dropped first;
 * if it still does not fit, titles are clipped and finally lines are truncated.
 */
export function renderPlanBlock(plan: TaskPlan, maxTokens: number = PLAN_LIMITS.blockMaxTokens): string {
	if (!plan || typeof plan !== 'object' || !Array.isArray(plan.chapters)) return ''
	const full = renderPlanLines(plan, { outcomes: true, clip: 0 }).join('\n')
	if (estimateTokens(full) <= maxTokens) return full

	const noOutcomes = renderPlanLines(plan, { outcomes: false, clip: 0 }).join('\n')
	if (estimateTokens(noOutcomes) <= maxTokens) return noOutcomes

	const clipped = renderPlanLines(plan, { outcomes: false, clip: 48 }).join('\n')
	if (estimateTokens(clipped) <= maxTokens) return clipped

	return fitLines(clipped.split('\n'), maxTokens)
}

function pickFocusChapter(plan: TaskPlan): number {
	for (let ci = 0; ci < plan.chapters.length; ci += 1) {
		if (findSubtaskIndex(plan.chapters[ci], 'active') !== null) return ci
	}
	for (let ci = 0; ci < plan.chapters.length; ci += 1) {
		if (findSubtaskIndex(plan.chapters[ci], 'pending') !== null) return ci
	}
	return plan.chapters.length - 1
}

/**
 * Render an O(1)-bounded LOD focus view of the task plan:
 * - older chapters collapse into a single archive counter line,
 * - recent completed chapters become one compact outcome line each,
 * - the active focus chapter expands all its subtasks,
 * - upcoming chapters preview only the next `upcomingChapters` titles.
 *
 * Output is strictly bounded to `maxTokens` (outcomes dropped first, then
 * titles clipped, then lines fit).
 */
export function renderPlanFocusBlock(plan: TaskPlan, options: RenderPlanFocusOptions = {}): string {
	if (!plan || typeof plan !== 'object' || !Array.isArray(plan.chapters)) return ''
	if (plan.chapters.length === 0) return ''
	const recentChapters = Math.max(0, options.recentChapters ?? 2)
	const upcomingChapters = Math.max(0, options.upcomingChapters ?? 1)
	const maxTokens = options.maxTokens ?? PLAN_LIMITS.blockMaxTokens
	const boundaries = options.boundaries

	const focusIdx = pickFocusChapter(plan)
	const recentStart = Math.max(0, focusIdx - recentChapters)
	const archivedCount = recentStart

	const render = (mode: { outcomes: boolean; clip: number }): string[] => {
		const clip = (text: string) => (mode.clip > 0 ? clipChars(text, mode.clip) : text)
		const lines = ['[TASK PLAN FOCUS]', `Goal: ${clip(plan.goal)}`]
		if (archivedCount > 0) {
			lines.push(
				`Archived: Ch.1-Ch.${archivedCount} (${archivedCount} chapters; recall via search_history or update_task_plan(op="history"))`,
			)
		}
		for (let ci = recentStart; ci < focusIdx; ci += 1) {
			const chapter = plan.chapters[ci]
			const boundary = findChapterBoundary(boundaries, ci)
			const gist = mode.outcomes ? chapterOutcomeGist(chapter) : ''
			const outcome = gist && mode.outcomes ? formatOutcomeSuffix(clip(gist)) : ''
			lines.push(`Recent: [done] Ch.${ci + 1} ${clip(chapter.title)}${outcome}${formatSeqRange(boundary)}`)
		}
		const focus = plan.chapters[focusIdx]
		lines.push(`Active: Ch.${focusIdx + 1} ${clip(focus.title)} [${chapterStatus(focus)}]`)
		for (const subtask of focus.subtasks) {
			const outcome = mode.outcomes ? formatOutcomeSuffix(clip(subtask.outcome ?? '')) : ''
			const focusMarker = subtask.status === 'active' ? ' <-- focus' : ''
			lines.push(`  - [${subtask.status}] ${clip(subtask.title)}${outcome}${focusMarker}`)
		}
		const upcomingEnd = Math.min(plan.chapters.length - 1, focusIdx + upcomingChapters)
		for (let ci = focusIdx + 1; ci <= upcomingEnd; ci += 1) {
			const chapter = plan.chapters[ci]
			lines.push(`Next: Ch.${ci + 1} ${clip(chapter.title)} (${chapter.subtasks.length} subtasks)`)
		}
		if (plan.chapters.length - 1 > focusIdx + upcomingChapters) {
			const remaining = plan.chapters.length - 1 - (focusIdx + upcomingChapters)
			lines.push(`Upcoming: +${remaining} more chapters`)
		}
		return lines
	}

	const full = render({ outcomes: true, clip: 0 }).join('\n')
	if (estimateTokens(full) <= maxTokens) return full

	const noOutcomes = render({ outcomes: false, clip: 0 }).join('\n')
	if (estimateTokens(noOutcomes) <= maxTokens) return noOutcomes

	const clipped = render({ outcomes: false, clip: 48 }).join('\n')
	if (estimateTokens(clipped) <= maxTokens) return clipped

	return fitLines(clipped.split('\n'), maxTokens)
}

/**
 * Render the full chapter directory (`[TASK PLAN HISTORY]`) on demand, one
 * compact line per chapter, bounded to `maxTokens`.
 */
export function renderPlanHistory(
	plan: TaskPlan,
	boundaries?: readonly PlanBoundarySummary[],
	maxTokens: number = PLAN_LIMITS.historyMaxTokens,
): string {
	if (!plan || typeof plan !== 'object' || !Array.isArray(plan.chapters)) return ''
	const render = (resolvedBoundaries: readonly PlanBoundarySummary[] | undefined, mode: { outcomes: boolean; clip: number }): string[] => {
		const clip = (text: string) => (mode.clip > 0 ? clipChars(text, mode.clip) : text)
		const lines = ['[TASK PLAN HISTORY]', `Goal: ${clip(plan.goal)}`]
		for (let ci = 0; ci < plan.chapters.length; ci += 1) {
			const chapter = plan.chapters[ci]
			const boundary = findChapterBoundary(resolvedBoundaries, ci)
			const gist = mode.outcomes ? chapterOutcomeGist(chapter) : ''
			const outcome = gist ? formatOutcomeSuffix(clip(gist)) : ''
			lines.push(
				`Ch.${ci + 1} [${chapterStatus(chapter)}] ${clip(chapter.title)}${formatSeqRange(boundary)}${outcome}`,
			)
		}
		return lines
	}

	const full = render(boundaries, { outcomes: true, clip: 0 }).join('\n')
	if (estimateTokens(full) <= maxTokens) return full

	const noOutcomes = render(boundaries, { outcomes: false, clip: 0 }).join('\n')
	if (estimateTokens(noOutcomes) <= maxTokens) return noOutcomes

	// Drop boundaries before clipping titles to preserve chapter identity.
	const noBoundaries = render(undefined, { outcomes: false, clip: 0 }).join('\n')
	if (estimateTokens(noBoundaries) <= maxTokens) return noBoundaries

	const clipped = render(undefined, { outcomes: false, clip: 48 }).join('\n')
	if (estimateTokens(clipped) <= maxTokens) return clipped

	return fitLines(clipped.split('\n'), maxTokens)
}
