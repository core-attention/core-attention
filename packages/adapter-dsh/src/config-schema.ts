/**
 * DeepSeek Harness schemastery Config schema.
 *
 * Unknown keys (such as `BasicCompactionEngine` pass-through keys like
 * `thresholdRatio`, `headroomTokens`, `maxTokens`, `summarizationModel`) are
 * preserved by schemastery and forwarded to the parent engine.
 *
 * @module @core-attention/dsh/config-schema
 */

import z from '@deepseek-ai/schemastery'

export function configSchema(extra: Record<string, any> = {}): unknown {
	return z.object({
		window: z.object({
			coreMemory: z.number(),
			heavy: z.number(),
			mid: z.number(),
			light: z.number(),
			work: z.number(),
		}),
		triggerRatio: z.number(),
		maxTransitionsPerCall: z.number(),
		growthFloorTokens: z.number(),
		minStepsBetweenTransitions: z.number(),
		maxTransitionsPerTurn: z.number(),
		minShrinkRatio: z.number(),
		minViableShadowTokens: z.number(),
		mergeFloorTokens: z.number(),
		allowHeavySelfMerge: z.boolean(),
		auto: z.boolean(),
		localFold: z.boolean(),
		preset: z.string(),
		observeOnly: z.boolean(),
		guards: z.object({
			minPrefixTokens: z.number(),
			retainTailTokens: z.number(),
			stopLineTokens: z.number(),
			protectReasoningPrefix: z.boolean(),
		}),
		offload: z.object({
			enabled: z.boolean(),
			thresholdTokens: z.number(),
			errorThresholdTokens: z.number(),
			hardCharLimit: z.number(),
		}),
		lightLogFraction: z.number(),
		lightLocalCapTokens: z.number(),
		localShrinkRatio: z.number(),
		recall: z.object({
			enabled: z.boolean(),
			topK: z.number(),
			injectTopK: z.number(),
			maxBlockTokens: z.number(),
			salienceWeight: z.number(),
			halfLifeSeqs: z.number(),
			embedding: z.object({
				enabled: z.boolean(),
				baseURL: z.string(),
				model: z.string(),
				apiKeyEnv: z.string(),
				apiKey: z.string(),
				dimensions: z.number(),
				timeoutMs: z.number(),
				vectorWeight: z.number(),
				rrfK: z.number(),
			}),
		}),
		ledger: z.object({
			enabled: z.boolean(),
			path: z.string(),
			maxBytes: z.number(),
			rotateKeep: z.number(),
		}),
		storage: z.object({
			maxBytes: z.number(),
			rotateKeep: z.number(),
		}),
		sessionScope: z.union([z.const('subagent').required(), z.const('all').required()]).required(),
		disabledWorkspaces: z.array(z.string()),
		...extra,
	})
}
