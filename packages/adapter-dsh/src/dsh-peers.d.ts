/**
 * Minimal structural ambient types for DeepSeek Harness runtime peer packages.
 *
 * `@deepseek-ai/*` are intentionally declared ONLY in `peerDependencies` (`"*"`)
 * so the host DSH launcher binds them to its single runtime copy (preserving
 * Cordis `Service` identity). These ambient types allow strict offline TypeScript
 * compilation without vendoring or installing physical `@deepseek-ai/*` packages.
 */

declare module '@deepseek-ai/schemastery' {
	interface SchemaNode {
		required(): SchemaNode
		default?(value: unknown): SchemaNode
		description?(text: string): SchemaNode
		volatile?(): SchemaNode
		role?(value: string): SchemaNode
	}
	interface SchemasteryStatic {
		object(shape: Record<string, SchemaNode>): SchemaNode
		number(): SchemaNode
		string(): SchemaNode
		boolean(): SchemaNode
		array(item: SchemaNode): SchemaNode
		const(value: unknown): SchemaNode
		union(items: SchemaNode[]): SchemaNode
	}
	const z: SchemasteryStatic
	export default z
}

declare module '@deepseek-ai/dsh-llm' {
	export interface TextBlock {
		type: 'text'
		text: string
	}
	export interface Message {
		content?: string | Array<{ type?: string; text?: string; [key: string]: unknown }>
		source?: unknown
		name?: string
		isError?: boolean
		[key: string]: unknown
	}
	export interface ResolvedModelInfo {
		contextWindow?: number
		maxTokens?: number
		[key: string]: unknown
	}
	export interface LlmService {
		resolveModelInfo?(provider: string, model: string, signal?: AbortSignal): Promise<ResolvedModelInfo | null> | ResolvedModelInfo | null
	}
	export function createUserMessage(input: { content: TextBlock[]; source?: unknown }): unknown
	export function freezeMessage<T extends Message>(message: T): T
}

declare module '@deepseek-ai/dsh-compaction' {
	export type CompactionTrigger = 'pressure' | 'context-overflow'
	export interface CompactionResult {
		shadowedTokenCount?: number
		[key: string]: unknown
	}
	export function isCompactCheckpointSource(source: unknown): boolean
	export function compactCheckpointSource(id: string): unknown
	export function toolPairingBalancedBefore(session: unknown, seq: number): boolean
	export function toolPairingBalancedAfter(session: unknown, seq: number): boolean
}

declare module '@deepseek-ai/dsh-compaction-basic' {
	import type { CompactionResult, CompactionTrigger } from '@deepseek-ai/dsh-compaction'
	import type { Message, TextBlock } from '@deepseek-ai/dsh-llm'

	export interface SummarizationInput {
		messages?: Message[]
		[key: string]: unknown
	}

	export interface SummaryResult {
		summary: TextBlock[]
		rawOutput: TextBlock[]
		provider?: string
		model?: string
		localFold?: boolean
		[key: string]: unknown
	}

	export interface DshContext {
		logger?: {
			info?(msg: string): void
			warn?(msg: string): void
			error?(msg: string): void
		}
		tokenMeter: {
			measure(session: unknown): { nodes?: Array<{ seq: number; tokens: number }> }
			estimateMessage?(message: unknown): number
		}
		tools: {
			register(tool: unknown): () => void
		}
		systemPrompt: {
			section(spec: { name: string; order: number; text: (context?: unknown) => string }): void
		}
		get?(name: string): unknown
		on(event: string, listener: (...args: any[]) => unknown): void
		effect?(callback: () => unknown, label?: string): unknown
	}

	export default class BasicCompactionEngine {
		static inject: string[]
		static Config: unknown
		ctx: DshContext
		constructor(ctx: DshContext, config?: Record<string, unknown>)
		compactIfNeeded(agent: any, trigger: CompactionTrigger, signal?: AbortSignal): Promise<CompactionResult | null>
		compactRegion(start: number, end: number, agent: any, signal?: AbortSignal): Promise<CompactionResult>
		summarize(input: SummarizationInput, agent: any, signal?: AbortSignal): Promise<SummaryResult>
	}
}

declare module '@deepseek-ai/dsh-tools' {
	export function defineTool(definition: Record<string, unknown>): unknown
}
