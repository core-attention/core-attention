/**
 * Shared tool-observation helper for DSH tool definitions. Pure: no
 * `@deepseek-ai/*` imports so it is unit-testable offline.
 *
 * @module @core-attention/dsh/tool-observer
 */

export interface ToolDebugEvent {
	name: string
	ok: boolean
	durationMs: number
	sessionId?: string
	hits?: number
	seqs?: number
	tokens?: number
	chapters?: number
	subtasks?: number
	error?: string
}

export type ToolObserver = (event: ToolDebugEvent) => void

export function safeObserve(observer: ToolObserver | undefined, event: ToolDebugEvent): void {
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

export async function observeTool<T>(
	name: string,
	observer: ToolObserver | undefined,
	exec: { agent?: { session?: unknown } } | undefined,
	run: () => T | Promise<T>,
	summarize: (value: T) => Partial<ToolDebugEvent> = () => ({}),
): Promise<T> {
	const startedAt = Date.now()
	const session = exec?.agent?.session as { id?: string | number } | undefined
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
