/**
 * Thin DeepSeek Harness `defineTool` bindings over `AttentionOrchestrator`.
 *
 * @module @core-attention/dsh/dsh-tools
 */

import { CORE_MEMORY_TOOL } from '@core-attention/runtime'
import type { AttentionOrchestrator } from '@core-attention/runtime'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { DshSessionLogPort } from './dsh-port.js'
import type { DshSession } from './dsh-port.js'
import type CoreAttentionDshEngine from './engine.js'

export interface ToolDebugEvent {
	name: string
	ok: boolean
	durationMs: number
	sessionId?: string
	hits?: number
	seqs?: number
	tokens?: number
	error?: string
}

export type ToolObserver = (event: ToolDebugEvent) => void

function safeObserve(observer: ToolObserver | undefined, event: ToolDebugEvent): void {
	if (typeof observer !== 'function') return
	try {
		observer(event)
	} catch {
		// Tool debug observers must never affect tool execution.
	}
}

function errorText(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error)
	return message.slice(0, 200)
}

async function observeTool<T>(
	name: string,
	observer: ToolObserver | undefined,
	exec: { agent?: { session?: DshSession } } | undefined,
	run: () => T | Promise<T>,
	summarize: (value: T) => Partial<ToolDebugEvent> = () => ({}),
): Promise<T> {
	const startedAt = Date.now()
	const session = exec?.agent?.session
	const sessionId = session?.id !== undefined && session?.id !== null ? String(session.id) : undefined
	try {
		const value = await run()
		safeObserve(observer, {
			name,
			ok: true,
			durationMs: Math.max(0, Date.now() - startedAt),
			...(sessionId !== undefined ? { sessionId } : {}),
			...summarize(value),
		})
		return value
	} catch (error) {
		safeObserve(observer, {
			name,
			ok: false,
			durationMs: Math.max(0, Date.now() - startedAt),
			...(sessionId !== undefined ? { sessionId } : {}),
			error: errorText(error),
		})
		throw error
	}
}

export function searchHistoryTool(
	orchestrator: AttentionOrchestrator,
	options: { topK?: number; onDebug?: ToolObserver } = {},
): unknown {
	return defineTool({
		name: 'search_history',
		description:
			'Search the FULL verbatim transcript of this session, including everything that has been compressed out of your context window. Returns exact excerpts with their session sequence position. Use it whenever you need an older detail precisely — a file path, identifier, numeric threshold, error string, or an earlier decision and its reason — instead of guessing or re-reading files.',
		parameters: {
			query: {
				type: 'string',
				required: true,
				description:
					'Search terms. Distinctive identifiers, paths, numbers and error strings work better than full sentences.',
			},
		},
		output: {
			schema: {
				type: 'object',
				additionalProperties: false,
				properties: {
					text: { type: 'string', required: true },
					hits: { type: 'number', required: true },
				},
			},
			render: (_args: unknown, value: { text: string }) => [{ type: 'text', text: String(value.text) }],
		},
		async execute(args: { query?: string }, exec: { agent?: { session?: DshSession } }) {
			return await observeTool(
				'search_history',
				options.onDebug,
				exec,
				async () => {
					const session = exec.agent?.session
					if (!session) throw new Error('search_history requires an active session (exec.agent was undefined)')
					const query = String(args.query ?? '')
					return options.topK === undefined
						? await orchestrator.searchHistoryAsync(new DshSessionLogPort(session), query)
						: await orchestrator.searchHistoryAsync(new DshSessionLogPort(session), query, options.topK)
				},
				(value: { hits?: number }) => ({ hits: typeof value?.hits === 'number' ? value.hits : 0 }),
			)
		},
		presentCall(args: { query?: string }) {
			return {
				card: 'generic',
				title: `Search history: ${String(args.query ?? '').slice(0, 60)}`,
				kind: 'read',
				rawInput: args.query,
			}
		},
	})
}

export function readHistoryTool(
	orchestrator: AttentionOrchestrator,
	options: { onDebug?: ToolObserver } = {},
): unknown {
	return defineTool({
		name: 'read_history',
		description:
			'Retrieve exact full verbatim events by session sequence number. Use this after search_history or an offloaded tool-output preview names a seq: it returns the whole event text (tool-call arguments, complete tool result, or full message), not an excerpt.',
		parameters: {
			seq: {
				type: 'number',
				required: true,
				description: 'Session sequence number (from search_history or an offload preview).',
			},
			count: {
				type: 'number',
				description: 'Number of consecutive events to read starting at seq (default 1, max 5).',
			},
		},
		output: {
			schema: {
				type: 'object',
				additionalProperties: false,
				properties: {
					text: { type: 'string', required: true },
					seqs: { type: 'array', items: { type: 'number' }, required: true },
				},
			},
			render: (args: { seq?: number }, value: { text?: string }) => [
				{
					type: 'text',
					text:
						String(value.text ?? '') ||
						`No events found at seq ${String(args?.seq ?? '?')} (the session log may not extend that far).`,
				},
			],
		},
		execute(args: { seq?: number; count?: number }, exec: { agent?: { session?: DshSession } }) {
			return observeTool(
				'read_history',
				options.onDebug,
				exec,
				() => {
					const session = exec.agent?.session
					if (!session) throw new Error('read_history requires an active session (exec.agent was undefined)')
					const seq = args?.seq
					if (typeof seq !== 'number' || !Number.isFinite(seq) || !Number.isInteger(seq) || seq < 0) {
						throw new Error(
							`read_history requires seq to be a finite non-negative integer (got ${JSON.stringify(seq)})`,
						)
					}
					return orchestrator.readHistory(new DshSessionLogPort(session), { seq, count: args?.count })
				},
				(value: { seqs?: number[] }) => ({ seqs: Array.isArray(value?.seqs) ? value.seqs.length : 0 }),
			)
		},
		presentCall(args: { seq?: number; count?: number }) {
			const countPart = args?.count ? ` x${args.count}` : ''
			return {
				card: 'generic',
				title: `Read history: seq ${args?.seq}${countPart}`,
				kind: 'read',
				rawInput: args?.seq,
			}
		},
	})
}

export function updateCoreMemoryTool(
	orchestrator: AttentionOrchestrator,
	options: { onDebug?: ToolObserver } = {},
): unknown {
	return defineTool({
		name: CORE_MEMORY_TOOL,
		description:
			'REPLACE the [CORE MEMORY] block, which is kept verbatim at the top of your context window and is never compressed at any tier. Put constraints that must never be violated (with their reason), naming and interface conventions, and decisions later work depends on. Keep it short and current: it is paid for on every request, and editing it invalidates the prompt cache from its position onward.',
		parameters: {
			content: {
				type: 'string',
				required: true,
				description: 'The complete new contents of the core-memory block. This replaces the previous block entirely.',
			},
		},
		output: {
			schema: {
				type: 'object',
				additionalProperties: false,
				properties: {
					updated: { type: 'boolean', required: true },
					tokens: { type: 'number', required: true },
				},
			},
			render: (_args: unknown, value: { tokens: number }) => [
				{
					type: 'text',
					text: `core memory updated (~${value.tokens} tokens). It will be present verbatim at the top of your context on every subsequent request.`,
				},
			],
		},
		execute(args: { content?: string }, exec: { agent?: { session?: DshSession } }) {
			return observeTool(
				CORE_MEMORY_TOOL,
				options.onDebug,
				exec,
				() => {
					const session = exec.agent?.session
					if (!session) throw new Error(`${CORE_MEMORY_TOOL} requires an active session (exec.agent was undefined)`)
					return orchestrator.updateCoreMemory(new DshSessionLogPort(session), String(args.content ?? ''))
				},
				(value: { tokens?: number }) => ({ tokens: typeof value?.tokens === 'number' ? value.tokens : 0 }),
			)
		},
		presentCall(args: { content?: string }) {
			return {
				card: 'generic',
				title: `Update core memory (${String(args.content ?? '').length} chars)`,
				kind: 'write',
				rawInput: args.content,
			}
		},
	})
}

export function windowStatusTool(
	engine: CoreAttentionDshEngine,
	options: { onDebug?: ToolObserver } = {},
): unknown {
	return defineTool({
		name: 'window_status',
		description:
			'INSPECT the context window accounting: per-tier token usage against the configured budget, remaining headroom, committed transitions (demote/merge/fold), and convergence-gate decline counters. Read-only; use it to decide whether to rely on recall (search_history) or let the window manager compact.',
		parameters: {},
		output: {
			schema: {
				type: 'object',
				additionalProperties: false,
				properties: {
					total: { type: 'number', required: true },
					cap: { type: 'number', required: true },
					overBudget: { type: 'boolean', required: true },
					tiers: { type: 'object', required: true, additionalProperties: true },
					transitions: { type: 'object', required: true, additionalProperties: true },
					declined: { type: 'object', required: true, additionalProperties: true },
					saturated: { type: 'boolean', required: true },
					cache: { type: 'object', additionalProperties: true },
				},
			},
			render: (
				_args: unknown,
				value: {
					total: number
					cap: number
					overBudget: boolean
					tiers: Record<string, { tokens: number; count: number }>
					transitions: Record<string, number>
					declined: Record<string, number>
					cache?: {
						requests: number
						inputTokens: number
						cacheReadTokens: number
						uncachedInputTokens: number
						cacheHitRate: number
					}
				},
			) => [
				{
					type: 'text',
					text:
						`window ${value.total} / cap ${value.cap} tokens (${value.overBudget ? 'OVER budget' : 'within budget'})\n` +
						Object.entries(value.tiers)
							.map(([tier, info]) => `  ${tier}: ${info.tokens} tokens across ${info.count} nodes`)
							.join('\n') +
						`\n  transitions: ` +
						Object.entries(value.transitions)
							.filter(([, n]) => n > 0)
							.map(([op, n]) => `${op} ${n}`)
							.join(', ') +
						`\n  declined: ` +
						Object.entries(value.declined)
							.filter(([, n]) => n > 0)
							.map(([reason, n]) => `${reason} ${n}`)
							.join(', ') +
						(value.cache && value.cache.requests > 0
							? `\n  cache: ${value.cache.cacheReadTokens}/${value.cache.inputTokens} read (${(value.cache.cacheHitRate * 100).toFixed(1)}% hit, ${value.cache.uncachedInputTokens} uncached across ${value.cache.requests} requests)`
							: ''),
				},
			],
		},
		execute(_args: unknown, exec: { agent?: { session?: DshSession } }) {
			return observeTool(
				'window_status',
				options.onDebug,
				exec,
				() => {
					const session = exec.agent?.session
					if (!session) throw new Error('window_status requires an active session (exec.agent was undefined)')
					return engine.windowSnapshot(session)
				},
				(value: { total?: number }) => ({ tokens: typeof value?.total === 'number' ? value.total : 0 }),
			)
		},
		presentCall() {
			return { card: 'generic', title: 'Inspect window status', kind: 'read' }
		},
	})
}
