/**
 * Pure `update_task_plan` tool definition builder.
 *
 * Kept free of `@deepseek-ai/*` imports so schema/validation/execution can be
 * unit-tested offline; `dsh-tools.ts` wraps the definition with `defineTool`.
 *
 * @module @core-attention/dsh/task-plan-tool
 */

import { PLAN_TOOL } from '@core-attention/core'
import type { AttentionOrchestrator } from '@core-attention/runtime'
import { DshSessionLogPort } from './dsh-log-port.js'
import type { DshSession } from './dsh-log-port.js'
import { observeTool } from './tool-observer.js'
import type { ToolObserver } from './tool-observer.js'

export interface UpdateTaskPlanToolResult {
	updated: boolean
	tokens: number
	chapters: number
	subtasks: number
	error?: string
}

export interface TaskPlanToolOptions {
	onDebug?: ToolObserver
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
			'Create or REPLACE the structured task plan (main goal -> 1-6 chapters -> 1-8 short subtasks each). ' +
			'Call this before starting a non-trivial task, then update it as work proceeds: mark a subtask `active` when you start it, ' +
			'and `done` with a 1-2 line outcome (result, key decision, remaining issue) when you finish it. ' +
			'At most one subtask may be active. Keep the plan short and current; trivial tasks can skip it. ' +
			'Compaction uses completed chapters/subtasks as units, so timely updates let the system compact finished work as a whole.',
		parameters: {
			goal: {
				type: 'string',
				required: true,
				description: 'The main task goal (non-empty, <= 200 chars).',
			},
			chapters: {
				type: 'array',
				required: true,
				description: '1-6 chapters, each with 1-8 subtasks.',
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
							description: '1-8 subtasks in this chapter.',
							items: {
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
										required: true,
										enum: ['pending', 'active', 'done'],
										description: 'Current status of the subtask.',
									},
									outcome: {
										type: 'string',
										description: '1-2 line outcome when done (result/key decision/remaining issue, <= 200 chars).',
									},
								},
							},
						},
					},
				},
			},
		},
		output: {
			schema: {
				type: 'object',
				additionalProperties: false,
				properties: {
					updated: { type: 'boolean', required: true },
					tokens: { type: 'number', required: true },
					chapters: { type: 'number', required: true },
					subtasks: { type: 'number', required: true },
					error: { type: 'string' },
				},
			},
			render: (_args: unknown, value: UpdateTaskPlanToolResult) => [
				{
					type: 'text',
					text: value?.updated
						? `Task plan updated (~${value.tokens} tokens): ${value.chapters} chapters, ${value.subtasks} subtasks. It is now rendered in the context protocol.`
						: `Task plan NOT updated: ${value?.error ?? 'invalid plan'}. The previous plan (if any) is unchanged.`,
				},
			],
		},
		execute(args: { goal?: unknown; chapters?: unknown }, exec: { agent?: { session?: DshSession } }) {
			return observeTool(
				PLAN_TOOL,
				options.onDebug,
				exec,
				() => {
					const session = exec?.agent?.session
					if (!session) throw new Error(`${PLAN_TOOL} requires an active session (exec.agent was undefined)`)
					const input =
						args !== null && typeof args === 'object'
							? { goal: args.goal, chapters: args.chapters }
							: { goal: undefined, chapters: undefined }
					return orchestrator.updateTaskPlan(new DshSessionLogPort(session), input)
				},
				(value: UpdateTaskPlanToolResult) => ({
					ok: value?.updated !== false,
					tokens: typeof value?.tokens === 'number' ? value.tokens : 0,
					chapters: typeof value?.chapters === 'number' ? value.chapters : 0,
					subtasks: typeof value?.subtasks === 'number' ? value.subtasks : 0,
					...(value?.error !== undefined ? { error: value.error } : {}),
				}),
			)
		},
		presentCall(args: { chapters?: unknown }) {
			const chapters = Array.isArray(args?.chapters) ? args.chapters.length : 0
			return {
				card: 'generic',
				title: `Update task plan (${chapters} chapter${chapters === 1 ? '' : 's'})`,
				kind: 'write',
			}
		},
	}
}
