/**
 * Hard safety guards evaluated before a planned transition commits.
 *
 * @module @core-attention/core/guards
 */

import { TIERS } from './extractive.js'
import type { ClassifiedNode, Transition } from './protocol.js'

export interface GuardPolicy {
	minPrefixTokens: number
	retainTailTokens: number
	stopLineTokens: number
	protectReasoningPrefix?: boolean
}

export const DEFAULT_GUARD_POLICY: Readonly<GuardPolicy> = Object.freeze({
	minPrefixTokens: 0,
	retainTailTokens: 0,
	stopLineTokens: 0,
	protectReasoningPrefix: true,
})

const NUMERIC_GUARD_KEYS = ['minPrefixTokens', 'retainTailTokens', 'stopLineTokens'] as const

export function resolveGuardPolicy(
	config: Record<string, unknown> | GuardPolicy | undefined = {},
	defaults: GuardPolicy = DEFAULT_GUARD_POLICY,
): GuardPolicy {
	const raw = config as Record<string, unknown> | undefined
	const source = ((raw && typeof raw.guards === 'object' && raw.guards !== null ? raw.guards : raw) ??
		{}) as Record<string, unknown>
	const base = defaults ?? DEFAULT_GUARD_POLICY
	const policy: GuardPolicy = {
		minPrefixTokens: 0,
		retainTailTokens: 0,
		stopLineTokens: 0,
		protectReasoningPrefix: true,
	}
	for (const key of NUMERIC_GUARD_KEYS) {
		const baseVal = base[key]
		const fallback =
			typeof baseVal === 'number' && Number.isFinite(baseVal) && baseVal >= 0
				? baseVal
				: DEFAULT_GUARD_POLICY[key]
		const value = source[key]
		policy[key] = typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback
	}
	const fallbackReasoning =
		typeof base.protectReasoningPrefix === 'boolean'
			? base.protectReasoningPrefix
			: DEFAULT_GUARD_POLICY.protectReasoningPrefix
	policy.protectReasoningPrefix =
		typeof source.protectReasoningPrefix === 'boolean' ? source.protectReasoningPrefix : fallbackReasoning
	return policy
}

/** Tokens strictly before `startSeq`. */
export function prefixTokensBefore(nodes: readonly ClassifiedNode[] | null | undefined, startSeq: number): number {
	if (!Array.isArray(nodes)) return 0
	let total = 0
	for (const node of nodes) {
		if (!node || !(node.seq < startSeq)) continue
		if (typeof node.tokens === 'number' && Number.isFinite(node.tokens)) total += node.tokens
	}
	return total
}

/** Work-region tokens strictly after `endSeq`. */
export function retainedWorkTailTokens(nodes: readonly ClassifiedNode[] | null | undefined, endSeq: number): number {
	if (!Array.isArray(nodes)) return 0
	let total = 0
	for (const node of nodes) {
		if (!node || node.kind !== 'work' || !(node.seq > endSeq)) continue
		if (typeof node.tokens === 'number' && Number.isFinite(node.tokens)) total += node.tokens
	}
	return total
}

/** Whether the accounted window has reached the configured emergency stop line. */
export function isEmergency(accountedTokens: number, policy: GuardPolicy = DEFAULT_GUARD_POLICY): boolean {
	const stopLine = policy?.stopLineTokens ?? 0
	return stopLine > 0 && accountedTokens >= stopLine
}

export type GuardVerdictReason =
	| 'ok'
	| 'invalid-span'
	| 'prefix-protected'
	| 'retains-tail'
	| 'reasoning-protected'

/** Whether any node on the active surface carries signed/encrypted reasoning blocks. */
export function hasProtectedReasoningInSurface(nodes: readonly ClassifiedNode[] | null | undefined): boolean {
	if (!Array.isArray(nodes)) return false
	return nodes.some((node) => node?.hasProtectedReasoning === true)
}

export interface GuardVerdict {
	allowed: boolean
	reason: GuardVerdictReason
	prefixTokens: number
	retainedTailTokens: number
}

/** Evaluate hard guards for one planned transition (fail-closed). */
export function evaluateTransitionGuards({
	nodes,
	transition,
	accountedTokens: _accountedTokens,
	policy = DEFAULT_GUARD_POLICY,
}: {
	nodes: readonly ClassifiedNode[]
	transition: Transition | null | undefined
	accountedTokens?: number
	policy?: GuardPolicy
}): GuardVerdict {
	const start = transition?.start
	const end = transition?.end
	const startFinite = typeof start === 'number' && Number.isFinite(start)
	const endFinite = typeof end === 'number' && Number.isFinite(end)

	const prefixTokens = startFinite ? prefixTokensBefore(nodes, start) : 0
	const retainedTailTokens = endFinite ? retainedWorkTailTokens(nodes, end) : 0
	const rejected = (reason: GuardVerdictReason): GuardVerdict => ({
		allowed: false,
		reason,
		prefixTokens,
		retainedTailTokens,
	})

	if (!Array.isArray(nodes) || !transition) return rejected('invalid-span')
	if (!startFinite || !endFinite || start > end) return rejected('invalid-span')
	if (!TIERS.includes(transition.to)) return rejected('invalid-span')

	let spanNodes = 0
	let spanTokens = 0
	for (const node of nodes) {
		if (!node || !(node.seq >= start && node.seq <= end)) continue
		spanNodes += 1
		if (typeof node.tokens === 'number' && Number.isFinite(node.tokens)) spanTokens += node.tokens
	}
	if (spanNodes === 0 || spanTokens <= 0) return rejected('invalid-span')

	const guardPolicy = policy ?? DEFAULT_GUARD_POLICY
	if (guardPolicy.protectReasoningPrefix !== false && hasProtectedReasoningInSurface(nodes)) {
		return rejected('reasoning-protected')
	}
	if (guardPolicy.minPrefixTokens > 0 && prefixTokens < guardPolicy.minPrefixTokens) {
		return rejected('prefix-protected')
	}
	if (
		transition.op === 'demote' &&
		guardPolicy.retainTailTokens > 0 &&
		retainedTailTokens < guardPolicy.retainTailTokens
	) {
		return rejected('retains-tail')
	}

	return { allowed: true, reason: 'ok', prefixTokens, retainedTailTokens }
}
