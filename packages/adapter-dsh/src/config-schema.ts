/**
 * DeepSeek Harness schemastery Config schema.
 *
 * Unknown keys (such as `BasicCompactionEngine` pass-through keys like
 * `thresholdRatio`, `headroomTokens`, `maxTokens`, `summarizationModel`) are
 * preserved by schemastery and forwarded to the parent engine.
 *
 * Every field carries a `.description(...)` for the native DSH settings form
 * and is wrapped with `.volatile()` when the installed schemastery supports it
 * so `configForms` can project live editable fields.
 *
 * @module @core-attention/dsh/config-schema
 */

import z from '@deepseek-ai/schemastery'
import { describeField, volatileField } from './config-utils.js'

type SchemaNode = ReturnType<typeof z.string>

/** Field node: description + optional volatile wrapper (older schemastery compatible). */
function field(node: SchemaNode, description: string): SchemaNode {
	return volatileField(describeField(node, description))
}

/** Group/object node: description only (children are individually volatile). */
function group(node: SchemaNode, description: string): SchemaNode {
	return describeField(node, description)
}

export function configSchema(extra: Record<string, any> = {}): unknown {
	return z.object({
		window: group(
			z.object({
				coreMemory: field(
					z.number(),
					'Core Memory token budget kept verbatim at the top of every request (preset-driven; explicit value marks a custom window).',
				),
				heavy: field(z.number(), 'HEAVY summary tier token budget (preset-driven; explicit value marks a custom window).'),
				mid: field(z.number(), 'MID summary tier token budget (preset-driven; explicit value marks a custom window).'),
				light: field(z.number(), 'LIGHT summary tier token budget (0 disables LIGHT).'),
				work: field(z.number(), 'Verbatim working-context token budget (preset-driven; explicit value marks a custom window).'),
			}),
			'Window budget split across Core Memory / HEAVY / MID / LIGHT / Work.',
		),
		triggerRatio: field(z.number(), 'Pressure trigger ratio applied to the verbatim work budget (default 1).'),
		maxTransitionsPerCall: field(z.number(), 'Maximum number of transitions committed in a single pressure check.'),
		growthFloorTokens: field(z.number(), 'Hysteresis token growth required before retrying compaction.'),
		minStepsBetweenTransitions: field(z.number(), 'Minimum number of steps between committed transitions.'),
		maxTransitionsPerTurn: field(z.number(), 'Maximum number of transitions committed per turn.'),
		minShrinkRatio: field(z.number(), 'Minimum shrink ratio a transition must achieve to avoid saturation.'),
		minViableShadowTokens: field(z.number(), 'Minimum tokens a span must cover to be eligible for demotion/merge.'),
		mergeFloorTokens: field(z.number(), 'Minimum combined tokens required to merge two adjacent tier summaries.'),
		allowHeavySelfMerge: field(z.boolean(), 'Allow HEAVY tier summaries to merge with adjacent HEAVY summaries.'),
		auto: field(z.boolean(), 'Enable automatic pressure compaction.'),
		localFold: field(z.boolean(), 'Enable zero-LLM local extractive folding for log-like spans.'),
		preset: field(z.string(), 'Window budget profile: tight (45K) | fusion (90K) | long (160K) | ultra (245K, default, auto-clamps on smaller models).'),
		observeOnly: field(
			z.boolean(),
			'Observe-only mode: record window and decisions without compacting, offloading, or injecting recall (legacy preset "observe" maps here).',
		),
		guards: group(
			z.object({
				minPrefixTokens: field(z.number(), 'Hard-guard: never compact spans that would cut into this leading token prefix.'),
				retainTailTokens: field(z.number(), 'Hard-guard: always retain at least this many trailing work tokens.'),
				stopLineTokens: field(z.number(), 'Emergency stop-line token count that bypasses under-budget gates (0 = auto-derived from model window).'),
				protectReasoningPrefix: field(z.boolean(), 'Protect signed/encrypted reasoning/thinking blocks from compaction.'),
			}),
			'Hard safety guards evaluated before every transition.',
		),
		offload: group(
			z.object({
				enabled: field(z.boolean(), 'Enable ingress offloading of oversized tool results into bounded previews.'),
				thresholdTokens: field(z.number(), 'Tool result token threshold above which ingress offload applies.'),
				errorThresholdTokens: field(z.number(), 'Lower token threshold for failed/error tool results.'),
				hardCharLimit: field(z.number(), 'Absolute character limit that always triggers offload.'),
			}),
			'Ingress tool-output offloading policy.',
		),
		lightLogFraction: field(z.number(), 'LIGHT local-fold log-line fraction threshold (0-1).'),
		lightLocalCapTokens: field(z.number(), 'Maximum token budget for local extractive folding.'),
		localShrinkRatio: field(z.number(), 'Required shrink ratio for local extractive folding (0-1).'),
		recall: group(
			z.object({
				enabled: field(z.boolean(), 'Enable verbatim history recall tools and automatic recall injection.'),
				topK: field(z.number(), 'Default number of hits returned by search_history.'),
				injectTopK: field(z.number(), 'Number of hits injected into the automatic recall block.'),
				maxBlockTokens: field(z.number(), 'Maximum token budget for the injected recall block.'),
				salienceWeight: field(z.number(), 'Optional recency x importance salience weight (unset uses the default).'),
				halfLifeSeqs: field(z.number(), 'Optional salience recency half-life in session log events (unset uses the default).'),
				embedding: group(
					z.object({
						enabled: field(z.boolean(), 'Enable hybrid BM25 + embedding semantic recall (false = pure BM25).'),
						baseURL: field(z.string(), 'OpenAI-compatible API base URL ending at /v1, e.g. http://127.0.0.1:11434/v1.'),
						model: field(z.string(), 'Embedding model name, e.g. bge-m3 or text-embedding-3-small.'),
						apiKeyEnv: field(z.string(), 'Name of the environment variable holding the embedding API key (preferred over inline apiKey).'),
						apiKey: field(z.string(), 'Optional inline embedding API key (secret; prefer apiKeyEnv).'),
						dimensions: field(z.number(), 'Embedding vector dimensions (0 = model default).'),
						timeoutMs: field(z.number(), 'Embedding request timeout in milliseconds.'),
						vectorWeight: field(z.number(), 'Relative RRF weight of the vector leg (0-1).'),
						rrfK: field(z.number(), 'Reciprocal-rank-fusion smoothing constant.'),
					}),
					'OpenAI-compatible embedding settings for hybrid recall.',
				),
			}),
			'Lossless verbatim history recall and optional embedding settings.',
		),
		ledger: group(
			z.object({
				enabled: field(z.boolean(), 'Enable the decision audit ledger.'),
				path: field(z.string(), 'JSONL ledger path (empty = in-memory only).'),
				maxBytes: field(z.number(), 'Ledger rotation threshold in bytes (0 falls back to storage.maxBytes).'),
				rotateKeep: field(z.number(), 'Number of rotated ledger files to retain (0 falls back to storage.rotateKeep).'),
			}),
			'Decision audit ledger storage.',
		),
		storage: group(
			z.object({
				maxBytes: field(z.number(), 'Shared storage/ledger rotation threshold in bytes.'),
				rotateKeep: field(z.number(), 'Shared rotated-file retention count.'),
			}),
			'Shared rotation defaults for ledger and storage.',
		),
		debug: group(
			z.object({
				enabled: field(z.boolean(), 'Enable opt-in debug JSONL logging (disabled by default; zero I/O while off).'),
				level: field(z.string(), 'Debug detail level: summary (metadata only, default) or verbose (extra candidates/guards/timings).'),
				events: field(
					z.array(z.string()),
					'Recorded event categories: window, decision, transition, offload, recall, embedding, tools, errors, config.',
				),
				includeContent: field(
					z.boolean(),
					'Include redacted, truncated contentPreview snippets (privacy-sensitive; off by default).',
				),
				maxPreviewChars: field(z.number(), 'Maximum characters per contentPreview when includeContent is enabled (0 disables previews).'),
				path: field(z.string(), 'Debug JSONL path (empty = $DSH_HOME/storages/core-attention/debug.jsonl, or ~/.dsh/...).'),
				maxBytes: field(z.number(), 'Debug log rotation threshold in bytes (default 8 MiB).'),
				rotateKeep: field(z.number(), 'Number of rotated debug log files to retain (default 2).'),
			}),
			'Opt-in debug JSONL logging and rotation.',
		),
		update: group(
			z.object({
				channel: field(z.string(), 'Update channel: latest (stable, default) or beta (preview).'),
				autoCheck: field(
					z.boolean(),
					'Enable one low-frequency background update check per day with 24h cache (default true; never auto-downloads).',
				),
				registry: field(z.string(), 'Custom npm registry URL (empty = https://registry.npmjs.org).'),
			}),
			'Update channel and version check preferences.',
		),
		ui: group(
			z.object({
				showStatusPill: field(z.boolean(), 'Show the runtime status pill below the conversation composer.'),
				settingsMode: field(z.string(), 'Settings page density: simple (default) or advanced.'),
			}),
			'UI preferences for the settings page and runtime status pill.',
		),
		sessionScope: field(
			z.union([z.const('subagent').required(), z.const('all').required()]).required(),
			'Which sessions are managed: all (default) or subagent only.',
		),
		disabledWorkspaces: field(z.array(z.string()), 'Absolute workspace paths where Core Attention is disabled.'),
		...extra,
	})
}
