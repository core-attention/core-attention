/**
 * Secret-free summary of resolved settings for the debug `config` record and
 * the `/status` host route. Never includes `apiKey` (only `hasApiKey`).
 *
 * @module @core-attention/dsh/settings-summary
 */

import { resolveEmbeddingApiKey } from '@core-attention/core'
import type { ResolvedSettings } from '@core-attention/core'

export function summarizeSettings(
	settings: ResolvedSettings,
	env: Record<string, string | undefined> = process.env,
): Record<string, unknown> {
	const plan = settings.plan
	const embedding = settings.recall.embedding
	const hasApiKey =
		(typeof embedding.apiKey === 'string' && embedding.apiKey.trim() !== '') ||
		resolveEmbeddingApiKey(embedding, env) !== ''
	return {
		preset: settings.preset,
		observeOnly: settings.observeOnly,
		windowOverridden: settings.windowOverridden === true,
		window: {
			coreMemory: plan.coreMemory,
			heavy: plan.heavy,
			mid: plan.mid,
			light: plan.light,
			work: plan.work,
		},
		budget: {
			maxTokens: settings.budget.maxTokens,
			headroomTokens: settings.budget.headroomTokens,
			thresholdRatio: settings.budget.thresholdRatio ?? null,
			explicit: { ...settings.budget.explicit },
			reconciled: settings.budgetReconciled,
		},
		auto: plan.auto,
		localFold: plan.localFold,
		convergence: {
			triggerRatio: plan.triggerRatio,
			growthFloorTokens: plan.growthFloorTokens,
			minStepsBetweenTransitions: plan.minStepsBetweenTransitions,
			maxTransitionsPerCall: plan.maxTransitionsPerCall,
			maxTransitionsPerTurn: plan.maxTransitionsPerTurn,
			minShrinkRatio: plan.minShrinkRatio,
			minViableShadowTokens: plan.minViableShadowTokens,
			mergeFloorTokens: plan.mergeFloorTokens,
			allowHeavySelfMerge: plan.allowHeavySelfMerge,
			lightLogFraction: plan.lightLogFraction,
			lightLocalCapTokens: plan.lightLocalCapTokens,
			localShrinkRatio: plan.localShrinkRatio,
		},
		sessionScope: settings.sessionScope,
		disabledWorkspaces: [...settings.disabledWorkspaces],
		guards: { ...settings.guards },
		offload: { ...settings.offload },
		recall: {
			enabled: settings.recall.enabled,
			topK: settings.recall.topK,
			injectTopK: settings.recall.injectTopK,
			maxBlockTokens: settings.recall.maxBlockTokens,
			salienceWeight: settings.recall.salienceWeight ?? null,
			halfLifeSeqs: settings.recall.halfLifeSeqs ?? null,
			embedding: {
				enabled: embedding.enabled,
				baseURL: embedding.baseURL,
				model: embedding.model,
				apiKeyEnv: embedding.apiKeyEnv,
				hasApiKey,
				dimensions: embedding.dimensions,
				timeoutMs: embedding.timeoutMs,
				vectorWeight: embedding.vectorWeight,
				rrfK: embedding.rrfK,
			},
		},
		ledger: { ...settings.ledger },
		storage: { ...settings.storage },
		debug: {
			enabled: settings.debug.enabled,
			level: settings.debug.level,
			events: [...settings.debug.events],
			includeContent: settings.debug.includeContent,
			maxPreviewChars: settings.debug.maxPreviewChars,
			path: settings.debug.path,
			maxBytes: settings.debug.maxBytes,
			rotateKeep: settings.debug.rotateKeep,
		},
		update: { ...settings.update },
		ui: { ...settings.ui },
	}
}
