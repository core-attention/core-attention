/**
 * Canonical Service Provider Interface (SPI) and shared domain types for Core Attention.
 *
 * Every harness adapter (DeepSeek Harness, Pi, custom agent loops) translates its
 * native session log, surface representation, and compaction commit mechanism into
 * these minimal, harness-free contracts.
 *
 * @module @core-attention/core/protocol
 */

/** Pyramid summary tier labels, youngest/cheapest first. */
export type Tier = 'LIGHT' | 'MID' | 'HEAVY'

/** Surface node classification role. */
export type SurfaceNodeKind = 'system' | 'tier' | 'work'

/** One classified node on the active conversation surface. */
export interface ClassifiedNode {
	/** Monotonic session sequence number identifying this surface entry. */
	seq: number
	/** Routed token price of this node. */
	tokens: number
	/** Role in the attention pyramid. */
	kind: SurfaceNodeKind
	/** Tier label when `kind === 'tier'`, otherwise `null`. */
	tier: Tier | null
	/** Canonical event kind or mechanism tag (e.g. `'tool/result'`, `'offload'`). */
	type?: string | null
	/** True when this surface node carries signed/encrypted reasoning or thinking blocks. */
	hasProtectedReasoning?: boolean
}

/** Semantic task-plan anchor attached to a compaction transition. */
export interface SemanticAnchor {
	/** Completed semantic unit granularity. */
	kind: 'chapter' | 'section'
	/** Zero-based chapter index in the task plan. */
	chapterIndex: number
	/** Zero-based subtask index (sections only). */
	subtaskIndex?: number
	/** Chapter or subtask title used as the summary label. */
	title: string
	/** 1-2 line completion outcome, when recorded. */
	outcome?: string
}

/** One planned tier transition on the surface. */
export interface Transition {
	/** Demote verbatim work into a tier, or merge two contiguous siblings. */
	op: 'demote' | 'merge'
	/** Inclusive first surface seq of the span to replace. */
	start: number
	/** Inclusive last surface seq of the span to replace. */
	end: number
	/** Destination tier for the produced summary segment. */
	to: Tier
	/** Total tokens currently occupied by the span. */
	fromTok: number
	/** Number of surface nodes covered by the span. */
	fromCount: number
	/** Present when the span aligns with a completed task-plan unit. */
	semantic?: SemanticAnchor
}

/** Canonical event kinds recognized by the runtime index and core memory store. */
export type CanonicalEventKind =
	| 'user/message'
	| 'developer/message'
	| 'assistant/message'
	| 'system/message'
	| 'tool/call'
	| 'tool/result'
	| (string & {})

/**
 * Harness-agnostic view of one append-only session log event.
 * Adapters map their native log entry shapes into this contract.
 */
export interface CanonicalEvent {
	/** Monotonic zero-based sequence number. */
	seq: number
	/** Canonical event kind. */
	kind: CanonicalEventKind
	/** Rendered text content for messages or tool results. */
	text: string
	/** Tool name when `kind` is `'tool/call'` or `'tool/result'`. */
	name?: string
	/** Raw JSON argument string when `kind` is `'tool/call'`. */
	arguments?: string
	/** Whether a `'tool/result'` event represents a tool failure. */
	isError?: boolean
	/** Optional tool call identifier correlating calls and results. */
	callId?: string
	/** Optional provider-reported token usage attached to assistant or compaction events. */
	usage?: unknown
	/**
	 * True when the event was injected by the host/plugin (e.g. a compaction
	 * checkpoint or the Channel-1 recall block) rather than authored by the user.
	 */
	injected?: boolean
}

/**
 * Read-only view of an append-only verbatim session log.
 * Implemented once per harness adapter (e.g., DSH durable log, Pi JSONL tree).
 */
export interface SessionLogPort {
	/** Stable session identifier. */
	readonly id: string
	/** Exclusive upper bound on sequence numbers (current event count). */
	readonly length: number
	/** Read one canonical event by sequence number, or null if absent/non-content. */
	eventAt(seq: number): CanonicalEvent | null
}

/** Ranked score entry returned by a pluggable {@link Retriever}. */
export interface RetrieverMatch {
	id: string
	score: number
}

/**
 * Pluggable per-session lexical or semantic retriever contract.
 * BM25 is the built-in default; embedding/HTTP retrievers may implement the
 * same interface asynchronously by returning Promises from `add`/`search`.
 */
export interface Retriever {
	/** Add or replace a document by stable id. */
	add(id: string, text: string): void | Promise<void>
	/**
	 * Score documents matching `query`. May return a `Map` or ranked match
	 * array, synchronously or as a Promise.
	 */
	search(
		query: string,
		topK?: number,
	): Map<string, number> | RetrieverMatch[] | Promise<Map<string, number> | RetrieverMatch[]>
	/** Optional non-blocking background pre-indexing hook. */
	warm?(): void | Promise<void>
	/** Optional lifecycle hook called when a session is disposed. */
	dispose?(): void
}

/** Active model context-window metadata supplied by the host harness. */
export interface ModelWindowInfo {
	/** Provider/model total context window in tokens (e.g. 65536, 128000, 1000000). */
	contextWindow: number
	/** Configured or model max output tokens (optional). */
	maxTokens?: number
	/** Optional fixed prompt overhead outside accounted surface (system/tool schemas). */
	fixedOverheadTokens?: number
}

/** Factory producing one isolated {@link Retriever} instance per session. */
export type RetrieverFactory = () => Retriever

/** Commit payload handed by the orchestrator to the host harness. */
export type SpanCommitRequest =
	| {
			kind: 'transition'
			op: 'demote' | 'merge'
			start: number
			end: number
			tier: Tier
			shadowedTokens: number
			/** Semantic task-plan anchor for grounded summary labels. */
			semantic?: SemanticAnchor
	  }
	| {
			kind: 'offload'
			seq: number
			previewText: string
			shadowedTokens: number
			reason: string
	  }

/** Result returned by the host after durably committing a surface span replacement. */
export interface SpanCommitResult {
	shadowedTokenCount?: number | null
	raw?: unknown
}

/**
 * Host harness capabilities required by the harness-agnostic `AttentionOrchestrator`
 * for one session step.
 */
export interface HarnessHostPort {
	/** Stable session identifier. */
	readonly sessionId: string
	/** Session origin (e.g. `'subagent'`, `'main'`, etc.) used by `sessionScope`. */
	readonly origin?: string
	/** Working directory used by `disabledWorkspaces` opt-out. */
	readonly cwd?: string
	/** Read-only view of the append-only verbatim session log. */
	readonly log: SessionLogPort
	/** Classify and price every node on the active conversation surface. */
	classifySurface(): ClassifiedNode[]
	/** Whether cutting immediately before `seq` keeps tool-call pairing balanced. */
	isBalancedBefore(seq: number): boolean
	/** Whether cutting immediately after `seq` keeps tool-call pairing balanced. */
	isBalancedAfter(seq: number): boolean
	/** Optional cheap pre-compaction tool-result pruner provided by the host. */
	pruneToolResults?(): void
	/** Append/replace the persistent Channel-1 recall block on the surface. */
	injectRecallBlock(text: string): void
	/** Durably replace `[start, end]` on the surface via the host's compaction commit path. */
	commitSpan(request: SpanCommitRequest, signal?: AbortSignal): Promise<SpanCommitResult>
	/** Emit a non-fatal diagnostic warning through the host logger. */
	warn?(message: string, error?: unknown): void
	/** Optional host callback returning active model window metadata. */
	modelWindow?(): ModelWindowInfo | null
}

/** Per-tier accounting bucket exposed in `window_status`. */
export interface TierSummary {
	tokens: number
	count: number
}

/** Read-only snapshot of a session's window accounting and convergence counters. */
export interface WindowSnapshot {
	total: number
	cap: number
	overBudget: boolean
	tiers: Record<string, TierSummary>
	transitions: {
		demotions: number
		merges: number
		localFolds: number
		llmFolds: number
		offloads: number
	}
	declined: Record<string, number>
	saturated: boolean
	/** Effective budget preset after any model-window clamping. */
	effectivePreset?: string
	/** Preset that was clamped down to fit the model window, or null when unclamped. */
	clampedFrom?: string | null
	/** Active model context window in tokens, or null when unknown. */
	modelContextWindow?: number | null
	cache?: {
		requests: number
		inputTokens: number
		outputTokens: number
		cacheReadTokens: number
		cacheWriteTokens: number
		uncachedInputTokens: number
		cacheHitRate: number
	}
}

/** Audit decision actions recorded in the ledger. */
export type DecisionAction = 'decline' | 'commit' | 'observe' | 'failed' | (string & {})

/** Decision audit record payload. */
export interface DecisionEvent {
	action?: DecisionAction
	reason?: string
	sessionId?: string
	step?: number
	op?: 'demote' | 'merge' | 'offload'
	to?: Tier | null
	span?: [number, number]
	fromTokens?: number
	accountedTokens?: number | null
	cap?: number
	prefixTokens?: number
	retainedTailTokens?: number
	preset?: string
	observeOnly?: boolean
	detail?: string
	[key: string]: unknown
}
