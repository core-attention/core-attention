/**
 * Per-session convergence state for the automatic pressure trigger.
 *
 * Encodes three invariants:
 * 1. Hysteresis (`lastTokens + growthFloorTokens`) for idempotency on unchanged input.
 * 2. Progress (`saturated` & `fruitless`) so non-shrinking or failing transitions never spin.
 * 3. Per-turn transition budget (`maxTransitionsPerTurn`, reset at turn boundaries).
 *
 * @module @core-attention/core/session-window
 */

import { windowCap } from './pyramid.js'
import type { WindowPlan } from './pyramid.js'

export type GateReason =
	| 'under-budget'
	| 'no-growth'
	| 'saturated'
	| 'fruitless'
	| 'cooldown'
	| 'turn-budget'
	| 'ok'

export interface GateVerdict {
	allowed: boolean
	reason: GateReason
}

export interface SessionWindowStats {
	demotions: number
	merges: number
	localFolds: number
	llmFolds: number
	declined: number
	offloads: number
	[key: string]: number
}

export interface SessionWindowSnapshot {
	lastTokens: number
	lastStep: number | null
	step: number
	saturated: boolean
	fruitless: boolean
	transitionsThisTurn: number
	stats: SessionWindowStats
}

export class SessionWindow {
	plan: WindowPlan
	lastTokens = 0
	lastStep: number | null = null
	step = 0
	saturated = false
	fruitless = false
	transitionsThisTurn = 0
	stats: SessionWindowStats = {
		demotions: 0,
		merges: 0,
		localFolds: 0,
		llmFolds: 0,
		declined: 0,
		offloads: 0,
	}

	constructor(plan: WindowPlan) {
		this.plan = plan
	}

	/** Advance the monotonic step counter once per pressure check. */
	noteStep(): void {
		this.step += 1
	}

	/**
	 * Anchor the growth floor after a failed transition attempt so the identical
	 * failing span is not retried until genuine growth arrives.
	 */
	noteFailedAttempt(accountedTokens = 0): void {
		this.fruitless = true
		this.lastTokens = Math.max(this.lastTokens, accountedTokens)
	}

	/** Reset per-turn transition budget and saturation flag at turn boundary. */
	resetTurn(): void {
		this.transitionsThisTurn = 0
		this.saturated = false
	}

	/** Decide whether a transition may run for the current accounted window. */
	shouldCompact(
		accountedTokens: number,
		plan: WindowPlan = this.plan,
		options: { emergency?: boolean } = {},
	): GateVerdict {
		const emergency = options?.emergency === true
		if (!emergency && accountedTokens <= windowCap(plan) * plan.triggerRatio) {
			return { allowed: false, reason: 'under-budget' }
		}
		if (!emergency && accountedTokens < this.lastTokens + plan.growthFloorTokens) {
			return { allowed: false, reason: 'no-growth' }
		}
		if (this.saturated) {
			this.saturated = false
			return { allowed: false, reason: 'saturated' }
		}
		if (this.fruitless) {
			this.fruitless = false
			return { allowed: false, reason: 'fruitless' }
		}
		if (
			!emergency &&
			this.lastStep !== null &&
			this.step - this.lastStep < plan.minStepsBetweenTransitions
		) {
			return { allowed: false, reason: 'cooldown' }
		}
		if (this.transitionsThisTurn >= plan.maxTransitionsPerTurn) {
			return { allowed: false, reason: 'turn-budget' }
		}
		return { allowed: true, reason: 'ok' }
	}

	/** Record one committed transition and return whether the session became saturated. */
	recordTransition({ beforeTokens, afterTokens }: { beforeTokens: number; afterTokens: number }): boolean {
		this.lastTokens = afterTokens
		this.lastStep = this.step
		this.transitionsThisTurn += 1
		const shrunk = beforeTokens - afterTokens
		const floor = (this.plan?.minShrinkRatio ?? 0) * beforeTokens
		if (shrunk < floor) this.saturated = true
		return this.saturated
	}

	/** Plain detached snapshot for ledger and status reporting. */
	snapshot(): SessionWindowSnapshot {
		return {
			lastTokens: this.lastTokens,
			lastStep: this.lastStep,
			step: this.step,
			saturated: this.saturated,
			fruitless: this.fruitless,
			transitionsThisTurn: this.transitionsThisTurn,
			stats: { ...this.stats },
		}
	}
}
