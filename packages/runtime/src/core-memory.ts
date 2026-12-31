/**
 * Core memory — the sticky, never-compressed block derived incrementally from
 * the append-only session log.
 *
 * @module @core-attention/runtime/core-memory
 */

import { truncateForWindow } from '@core-attention/core'
import type { SessionLogPort } from '@core-attention/core'

export const CORE_MEMORY_TOOL = 'update_core_memory'

export class CoreMemoryStore {
	maxTokens: number
	readonly sessions = new Map<string, { text: string; scannedTo: number }>()
	updates = 0

	constructor(options: { maxTokens?: number } = {}) {
		this.maxTokens = options.maxTokens ?? 8192
	}

	/** Update the truncation budget live (settings hot-reload). */
	setMaxTokens(maxTokens: number): void {
		if (typeof maxTokens === 'number' && Number.isFinite(maxTokens) && maxTokens >= 0) {
			this.maxTokens = maxTokens
		}
	}

	private _state(log: SessionLogPort): { text: string; scannedTo: number } {
		const id = String(log.id)
		let state = this.sessions.get(id)
		if (state === undefined) {
			state = { text: '', scannedTo: 0 }
			this.sessions.set(id, state)
		}
		return state
	}

	get(log: SessionLogPort): string {
		const state = this._state(log)
		const total = Number(log.length)
		for (let seq = state.scannedTo; seq < total; seq += 1) {
			const event = log.eventAt(seq)
			if (!event || event.kind !== 'tool/call') continue
			if (event.name !== CORE_MEMORY_TOOL) continue
			const text = parseCoreMemoryArguments(event.arguments)
			if (text !== null) {
				state.text = text
				this.updates += 1
			}
		}
		state.scannedTo = total
		if (!state.text) return ''
		return truncateForWindow(state.text, this.maxTokens)
	}

	set(log: SessionLogPort, text: string): void {
		const state = this._state(log)
		state.text = text
		this.updates += 1
	}

	forget(sessionId: string): void {
		this.sessions.delete(String(sessionId))
	}
}

export function parseCoreMemoryArguments(raw: unknown): string | null {
	if (typeof raw !== 'string' || raw.length === 0) return null
	try {
		const parsed = JSON.parse(raw) as { content?: unknown }
		return typeof parsed?.content === 'string' ? parsed.content : null
	} catch {
		return null
	}
}
