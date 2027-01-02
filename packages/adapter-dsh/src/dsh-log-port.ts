/**
 * Harness-free `SessionLogPort` view over a DSH durable session object.
 * Separated from `@deepseek-ai/*` imports so log translation is unit-testable
 * with plain `node --test`.
 *
 * @module @core-attention/dsh/dsh-log-port
 */

import { isOffloadText, isRecallBlockText, tierOfText } from '@core-attention/core'
import type { CanonicalEvent, ClassifiedNode, SessionLogPort } from '@core-attention/core'

export interface DshMessage {
	content?: string | Array<{ type?: string; text?: string; [key: string]: unknown }>
	source?: unknown
	name?: string
	isError?: boolean
}

export interface DshEvent {
	type: string
	sourceEventSeqs?: number[]
	data?: {
		name?: string
		toolName?: string
		arguments?: string
		isError?: boolean
		error?: unknown
		usage?: unknown
		message?: {
			name?: string
			isError?: boolean
			usage?: unknown
			content?: DshMessage['content']
			source?: { callId?: string; [key: string]: unknown }
		}
		content?: DshMessage['content']
		source?: unknown
	}
}

/**
 * Structural check for a DSH `compact-checkpoint` message source.
 * Mirrors `@deepseek-ai/dsh-compaction`'s marker without importing the host
 * package, so log translation stays harness-free and unit-testable.
 */
export function isCompactCheckpointSourceLike(source: unknown): boolean {
	return (
		source !== null &&
		typeof source === 'object' &&
		(source as { kind?: unknown }).kind === 'compact-checkpoint'
	)
}

export interface DshSession {
	id: string | number
	seq: number
	header?: {
		origin?: string
		cwd?: string
	}
	surface: {
		nodes: number[]
	}
	eventAt(seq: number): DshEvent | null | undefined
	deriveEventMessage(event: DshEvent): DshMessage | null | undefined
	append(type: string, payload: unknown, options?: unknown): { seq?: number } | void
}

/**
 * Append one plugin-injected `user/message` to the session surface.
 *
 * DSH 0.4 requires an explicit `surfaceOp` marker on every surface-eligible
 * append (`session event "user/message" is surface-eligible and requires a
 * surfaceOp marker`); older DSH versions accept the same third options arg.
 */
export function appendInjectedUserMessage(session: DshSession, message: unknown): void {
	session.append('user/message', message, { surfaceOp: 'append' })
}

/** Flatten a DSH derived message's content blocks to plain text. */
export function messageText(message: DshMessage | null | undefined): string {
	if (!message) return ''
	const content = message.content
	if (typeof content === 'string') return content
	if (!Array.isArray(content)) return ''
	const parts: string[] = []
	for (const block of content) {
		if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
	}
	return parts.join('\n')
}

/**
 * Detect cryptographically signed or encrypted reasoning/thinking content blocks
 * (e.g. Anthropic signed thinking, redacted_thinking, OpenAI encrypted reasoning).
 * Unsigned plain reasoning blocks return false.
 */
export function hasProtectedReasoningBlocks(message: DshMessage | null | undefined): boolean {
	if (!message || !Array.isArray(message.content)) return false
	for (const block of message.content) {
		if (!block || typeof block !== 'object') continue
		const type = block.type
		if (type === 'redacted_thinking') return true
		if (type === 'thinking' || type === 'reasoning') {
			if (
				(typeof block.signature === 'string' && block.signature.length > 0) ||
				(typeof block.encrypted_content === 'string' && block.encrypted_content.length > 0) ||
				(typeof block.encrypted === 'string' && block.encrypted.length > 0) ||
				(typeof block.data === 'string' && block.data.length > 0)
			) {
				return true
			}
		}
	}
	return false
}

/** Read-only `SessionLogPort` view over a DSH durable session. */
export class DshSessionLogPort implements SessionLogPort {
	private readonly _session: DshSession

	constructor(session: DshSession) {
		this._session = session
	}

	get id(): string {
		return String(this._session.id)
	}

	get length(): number {
		return Number(this._session.seq)
	}

	eventAt(seq: number): CanonicalEvent | null {
		const event = this._session.eventAt(seq)
		if (!event || typeof event !== 'object') return null

		if (event.type === 'tool/call') {
			const callId =
				(event.data?.message?.source?.callId as string | undefined) ??
				(event.data?.source && typeof event.data.source === 'object'
					? ((event.data.source as { callId?: unknown }).callId as string | undefined)
					: undefined) ??
				((event.data as { callId?: unknown } | undefined)?.callId as string | undefined)
			return {
				seq,
				kind: 'tool/call',
				text: '',
				name: event.data?.name,
				arguments: typeof event.data?.arguments === 'string' ? event.data.arguments : '',
				...(typeof callId === 'string' ? { callId } : {}),
			}
		}

		let text = ''
		let derived: DshMessage | null | undefined
		if (typeof event.data === 'string') {
			text = event.data
		} else {
			derived = this._session.deriveEventMessage(event)
			text = messageText(derived)
			if (!text && event.data) {
				const fallbackContent = event.data.message?.content ?? event.data.content
				if (typeof fallbackContent === 'string') text = fallbackContent
				else if (Array.isArray(fallbackContent)) {
					text = fallbackContent
						.filter((b) => b && b.type === 'text' && typeof b.text === 'string')
						.map((b) => b.text)
						.join(' ')
				}
			}
		}

		const source =
			derived?.source ??
			(event.data && typeof event.data === 'object' ? event.data.message?.source ?? event.data.source : undefined)
		const injected = isCompactCheckpointSourceLike(source) || isRecallBlockText(text)

		const isError =
			event.data?.isError === true ||
			event.data?.error != null ||
			event.data?.message?.isError === true

		let name = event.data?.name ?? event.data?.toolName ?? event.data?.message?.name
		let isPrunedCopy = false
		if (event.type === 'tool/result' && Array.isArray(event.sourceEventSeqs)) {
			for (const srcSeq of event.sourceEventSeqs) {
				const srcEvent = this._session.eventAt(srcSeq)
				if (!srcEvent) continue
				if (srcEvent.type === 'tool/result') {
					isPrunedCopy = true
					if (!name && Array.isArray(srcEvent.sourceEventSeqs)) {
						for (const grandSeq of srcEvent.sourceEventSeqs) {
							const grandEvent = this._session.eventAt(grandSeq)
							if (grandEvent?.type === 'tool/call' && grandEvent.data?.name) {
								name = grandEvent.data.name
								break
							}
						}
					}
					break
				}
				if (!name && srcEvent.type === 'tool/call' && srcEvent.data?.name) {
					name = srcEvent.data.name
					break
				}
			}
		}

		return {
			seq,
			kind: isPrunedCopy ? 'tool/result/pruned' : event.type,
			text,
			...(injected ? { injected: true } : {}),
			name,
			isError,
			callId: event.data?.message?.source?.callId,
			usage: event.data?.usage ?? event.data?.message?.usage,
		}
	}
}

/**
 * Classify a DSH session's active surface into pyramid nodes priced by `tokenMeter`.
 * Injected Channel-1 recall blocks are classified as `work` with `type: 'recall'`
 * so they participate in work budgeting and can be demoted instead of remaining
 * permanently uncompactable LIGHT tier nodes.
 */
export function classifyDshSurface(
	session: DshSession,
	measure: (session: DshSession) => { nodes?: Array<{ seq: number; tokens: number }> },
): ClassifiedNode[] {
	const surfaceNodes = session.surface.nodes
	const measurement = measure(session)
	const priced = measurement.nodes ?? []
	const nodes: ClassifiedNode[] = []

	for (let i = 0; i < surfaceNodes.length; i += 1) {
		const seq = surfaceNodes[i]
		const tokens = priced[i]?.seq === seq ? priced[i].tokens : 0
		const event = session.eventAt(seq)
		if (!event) {
			nodes.push({ seq, tokens, kind: 'work', tier: null, type: null })
			continue
		}
		if (event.type === 'system/message') {
			nodes.push({ seq, tokens, kind: 'system', tier: null, type: event.type })
			continue
		}
		const message = session.deriveEventMessage(event)
		const hasProtectedReasoning = hasProtectedReasoningBlocks(message)
		if (message) {
			const text = messageText(message)
			if (
				message.source !== undefined &&
				message.source !== null &&
				isCompactCheckpointSourceLike(message.source)
			) {
				// Core Attention's Channel-1 recall blocks are injected as
				// `compact-checkpoint` messages with a dedicated compactionId. All
				// other checkpoints are genuine tier summaries and must never be
				// misclassified as offloads/work merely because their body quotes an
				// offload tag or recall marker.
				const compactionId = (message.source as { compactionId?: unknown }).compactionId
				if (compactionId === 'core-attention-recall' || isRecallBlockText(text)) {
					nodes.push({ seq, tokens, kind: 'work', tier: null, type: 'recall', hasProtectedReasoning })
					continue
				}
				nodes.push({
					seq,
					tokens,
					kind: 'tier',
					tier: tierOfText(text) ?? 'LIGHT',
					type: event.type,
					hasProtectedReasoning,
				})
				continue
			}
			if (isOffloadText(text)) {
				nodes.push({ seq, tokens, kind: 'work', tier: null, type: 'offload', hasProtectedReasoning })
				continue
			}
			if (isRecallBlockText(text)) {
				nodes.push({ seq, tokens, kind: 'work', tier: null, type: 'recall', hasProtectedReasoning })
				continue
			}
		}
		nodes.push({ seq, tokens, kind: 'work', tier: null, type: event.type, hasProtectedReasoning })
	}

	return nodes
}
