/**
 * Structured task plan model: main goal -> chapters -> subtasks.
 *
 * Pure data types and helpers shared by the runtime `PlanStore`, the task-plan
 * update tool, and semantic compaction planning. No I/O, no harness imports.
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

/** Tool name that records a new task plan version in the session log. */
export const PLAN_TOOL = 'update_task_plan'

export const PLAN_LIMITS = Object.freeze({
	goalMaxChars: 200,
	chaptersMin: 1,
	chaptersMax: 6,
	subtasksMin: 1,
	subtasksMax: 8,
	titleMaxChars: 80,
	outcomeMaxChars: 200,
	/** Upper bound on the estimated serialized plan size. */
	maxTokens: 1024,
	/** Default bounding budget for the compact `[TASK PLAN]` protocol block. */
	blockMaxTokens: 512,
})

export type PlanValidationResult =
	| { ok: true; plan: TaskPlan }
	| { ok: false; reason: string }

const STATUSES: ReadonlySet<string> = new Set(['pending', 'active', 'done'])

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

function chapterStatus(chapter: PlanChapter): PlanItemStatus {
	if (chapter.subtasks.length > 0 && chapter.subtasks.every((subtask) => subtask.status === 'done')) return 'done'
	if (chapter.subtasks.some((subtask) => subtask.status === 'active' || subtask.status === 'done')) return 'active'
	return 'pending'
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
