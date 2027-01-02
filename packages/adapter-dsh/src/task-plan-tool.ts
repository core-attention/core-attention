/**
 * `update_task_plan` tool definition builder.
 *
 * Kept free of `@deepseek-ai/*` imports so schema/validation/execution can be
 * unit-tested offline; `dsh-tools.ts` wraps the definition with `defineTool`.
 *
 * v0.5.0 low-token incremental workflow:
 * - `op: "init"` on Step 1 in parallel with the first exploration tool;
 * - `op: "advance"` with a 1-line outcome whenever a subtask/milestone finishes;
 * - `op: "add_chapter"` to append newly discovered phases;
 * - `op: "revise"` to adjust an active/upcoming chapter;
 * - `op: "history"` to inspect the full 1-line chapter directory on demand;
 * - legacy full replace (`{ goal, chapters }` or `op: "replace"`) stays accepted.
 *
 * Every call returns the compact O(1) `[TASK PLAN FOCUS]` view at the
 * conversation tail (0% System Prompt KV prefix cache invalidation), and older
 * archived chapter outcomes remain searchable via `search_history`.
 *
 * @module @core-attention/dsh/task-plan-tool
 */

import { PLAN_TOOL } from '@core-attention/core'
import type { AttentionOrchestrator } from '@core-attention/runtime'
import type { PlanEvalOptions } from '@core-attention/runtime'
import { DshSessionLogPort } from './dsh-log-port.js'
import type { DshSession } from './dsh-log-port.js'
import { observeTool } from './tool-observer.js'
import type { ToolObserver } from './tool-observer.js'

export interface UpdateTaskPlanToolInput {
	op?: unknown
	goal?: unknown
	chapters?: unknown
	outcome?: unknown
	title?: unknown
	subtasks?: unknown
	activate?: unknown
	chapter?: unknown
}

export interface UpdateTaskPlanToolResult {
	updated: boolean
	op?: string
	tokens: number
	chapters: number
	subtasks: number
	focusBlock?: string
	historyBlock?: string
	error?: string
}

export interface TaskPlanToolOptions {
	onDebug?: ToolObserver
}

type ExecWithCallId = {
	agent?: { session?: DshSession }
	toolCallId?: unknown
	callId?: unknown
}

function callIdFromExec(exec: ExecWithCallId | undefined): string | undefined {
	const raw = exec?.toolCallId ?? exec?.callId
	return typeof raw === 'string' && raw.length > 0 ? raw : undefined
}

function buildInput(args: unknown): Record<string, unknown> {
	if (args === null || typeof args !== 'object' || Array.isArray(args)) return {}
	const input: Record<string, unknown> = {}
	for (const key of ['op', 'goal', 'chapters', 'outcome', 'title', 'subtasks', 'activate', 'chapter'] as const) {
		const value = (args as Record<string, unknown>)[key]
		if (value !== undefined) input[key] = value
	}
	return input
}

function presentTitle(args: UpdateTaskPlanToolInput): string {
	const op = typeof args?.op === 'string' ? args.op : undefined
	switch (op) {
		case 'init':
			return 'Init task plan'
		case 'advance':
			return 'Advance task plan'
		case 'add_chapter':
			return 'Add plan chapter'
		case 'revise':
			return 'Revise task plan'
		case 'history':
			return 'Inspect task plan history'
		case 'replace':
			return 'Update task plan'
		default:
			return 'Update task plan'
	}
}

/**
 * Build the DSH `ToolDefinition` for `update_task_plan` without calling
 * `defineTool`, so the definition is plain data and testable in isolation.
 */
export function createUpdateTaskPlanDefinition(
	orchestrator: AttentionOrchestrator,
	options: TaskPlanToolOptions = {},
): Record<string, unknown> {
	return {
		name: PLAN_TOOL,
		description:
			'Low-token incremental task plan with a compact tail view. Use this for any multi-step task (>= 2 tool calls): ' +
			'1) `op: "init"` on Step 1 IN PARALLEL with your first exploration tool (goal + 1-6 initial chapters; subtasks can be short strings; auto-activates Ch.1 subtask 1). ' +
			'2) `op: "advance"` with a 1-line `outcome` (~30 tokens, zero KV cache cost) whenever a subtask/milestone finishes. ' +
			'3) `op: "add_chapter"` to append newly discovered phases in open-ended tasks (optional `activate: true` to switch focus). ' +
			'4) `op: "revise"` to adjust an upcoming/active chapter (1-based `chapter`, optional `title`/`subtasks`). ' +
			'5) `op: "history"` to view the full 1-line chapter directory on demand. ' +
			'Legacy full replace (`{ goal, chapters }` or `op: "replace"`) remains accepted for compatibility. ' +
			'Every call returns a compact O(1) [TASK PLAN FOCUS] view at the conversation tail (0% System Prompt KV prefix cache invalidation); ' +
			'older archived chapter outcomes stay indexed in the session log and remain searchable via search_history. ' +
			'At most one subtask may be active. Trivial 1-step replies can skip this tool.',
		parameters: {
			op: {
				type: 'string',
				enum: ['init', 'advance', 'add_chapter', 'revise', 'history', 'replace'],
				description:
					'Incremental operation (defaults to legacy full replace when omitted and goal+chapters are given). ' +
					'Use init on Step 1, advance at each finished subtask/milestone, add_chapter to extend, revise to adjust a chapter, history to inspect the chapter directory.',
			},
			goal: {
				type: 'string',
				description:
					'The main task goal (non-empty, <= 200 chars). Required for op="init"; optional for op="replace" when updating an existing plan (inherits the current goal).',
			},
			chapters: {
				type: 'array',
				description:
					'1-128 chapters, each with 1-12 subtasks (subtasks may be short strings or { title, status?, outcome? }). Required for op="init" and op="replace".',
				items: {
					type: 'object',
					additionalProperties: false,
					properties: {
						title: {
							type: 'string',
							required: true,
							description: 'Chapter title (non-empty, <= 80 chars).',
						},
						subtasks: {
							type: 'array',
							required: true,
							description:
								'1-12 subtasks in this chapter: a short title string, or an object with title and optional status/outcome.',
							items: {
								oneOf: [
									{
										type: 'string',
										description: 'Short subtask title (non-empty, <= 80 chars); defaults to pending (first defaults to active).',
									},
									{
										type: 'object',
										additionalProperties: false,
										properties: {
											title: {
												type: 'string',
												required: true,
												description: 'Short subtask title (non-empty, <= 80 chars).',
											},
											status: {
												type: 'string',
												enum: ['pending', 'active', 'done'],
												description: 'Current status of the subtask (defaults to pending).',
											},
											outcome: {
												type: 'string',
												description: '1-2 line outcome when done (result/key decision/remaining issue, <= 200 chars).',
											},
										},
									},
								],
							},
						},
					},
				},
			},
			outcome: {
				type: 'string',
				description: 'For op="advance": 1-line outcome for the finishing subtask (result/key decision/remaining issue, <= 200 chars).',
			},
			title: {
				type: 'string',
				description: 'For op="add_chapter" / op="revise": chapter title (non-empty, <= 80 chars).',
			},
			subtasks: {
				type: 'array',
				description:
					'For op="add_chapter" / op="revise": 1-12 subtasks (short strings, or { title, status?, outcome? }).',
				items: {
					oneOf: [
						{
							type: 'string',
							description: 'Short subtask title (non-empty, <= 80 chars).',
						},
						{
							type: 'object',
							additionalProperties: false,
							properties: {
								title: { type: 'string', required: true, description: 'Short subtask title (non-empty, <= 80 chars).' },
								status: { type: 'string', enum: ['pending', 'active', 'done'], description: 'Current status of the subtask.' },
								outcome: { type: 'string', description: '1-2 line outcome when done (<= 200 chars).' },
							},
						},
					],
				},
			},
			activate: {
				type: 'boolean',
				description: 'For op="add_chapter": switch focus to the new chapter\'s first subtask.',
			},
			chapter: {
				type: 'number',
				description: 'For op="revise": 1-based chapter index to adjust.',
			},
		},
		output: {
			schema: {
				type: 'object',
				additionalProperties: false,
				properties: {
					updated: { type: 'boolean', required: true },
					op: { type: 'string' },
					tokens: { type: 'number', required: true },
					chapters: { type: 'number', required: true },
					subtasks: { type: 'number', required: true },
					focusBlock: { type: 'string' },
					historyBlock: { type: 'string' },
					error: { type: 'string' },
				},
			},
			render: (_args: unknown, value: UpdateTaskPlanToolResult) => {
				if (value?.error) {
					return [
						{
							type: 'text',
							text: `Task plan NOT updated: ${value.error}. The previous plan (if any) is unchanged.`,
						},
					]
				}
				if (value?.historyBlock) return [{ type: 'text', text: value.historyBlock }]
				if (value?.focusBlock) return [{ type: 'text', text: value.focusBlock }]
				return [
					{
						type: 'text',
						text: value?.updated
							? `Task plan updated (~${value.tokens} tokens): ${value.chapters} chapters, ${value.subtasks} subtasks.`
							: 'Task plan NOT updated: invalid plan. The previous plan (if any) is unchanged.',
					},
				]
			},
		},
		execute(args: UpdateTaskPlanToolInput, exec: ExecWithCallId) {
			return observeTool(
				PLAN_TOOL,
				options.onDebug,
				exec,
				() => {
					const session = exec?.agent?.session
					if (!session) throw new Error(`${PLAN_TOOL} requires an active session (exec.agent was undefined)`)
					const log = new DshSessionLogPort(session)
					const callId = callIdFromExec(exec)
					const evalOptions: PlanEvalOptions | undefined = callId ? { excludeCallId: callId } : undefined
					const res = orchestrator.updateTaskPlan(buildInput(args), log, evalOptions)
					if (!res.ok) {
						return {
							updated: false,
							...(res.op ? { op: res.op } : {}),
							tokens: 0,
							chapters: 0,
							subtasks: 0,
							error: res.error,
						}
					}
					return {
						updated: res.mutated !== false,
						...(res.op ? { op: res.op } : {}),
						tokens: res.tokens,
						chapters: res.chapters,
						subtasks: res.subtasks,
						...(res.focusBlock ? { focusBlock: res.focusBlock } : {}),
						...(res.historyBlock ? { historyBlock: res.historyBlock } : {}),
					}
				},
				(value: UpdateTaskPlanToolResult) => ({
					ok: value?.error === undefined && (value?.updated !== false || value?.op === 'history'),
					tokens: typeof value?.tokens === 'number' ? value.tokens : 0,
					chapters: typeof value?.chapters === 'number' ? value.chapters : 0,
					subtasks: typeof value?.subtasks === 'number' ? value.subtasks : 0,
					...(value?.error !== undefined ? { error: value.error } : {}),
				}),
			)
		},
		presentCall(args: UpdateTaskPlanToolInput) {
			return {
				card: 'generic',
				title: presentTitle(args),
				kind: 'write',
			}
		},
	}
}
