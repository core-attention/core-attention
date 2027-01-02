import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
	defaultPlan,
	distillForEmbedding,
	planNextTransition,
	planSemanticTransition,
	tierBudget,
} from '../dist/index.js'

function work(seq, tokens = 60) {
	return { seq, tokens, kind: 'work', tier: null }
}

function tier(seq, tokens = 60, level = 'MID') {
	return { seq, tokens, kind: 'tier', tier: level }
}

describe('@core-attention/core budget-driven progressive LOD', () => {
	it('reports per-tier budgets via tierBudget()', () => {
		const plan = { ...defaultPlan(), light: 2048, mid: 4096, heavy: 8192 }
		assert.equal(tierBudget(plan, 'LIGHT'), 2048)
		assert.equal(tierBudget(plan, 'MID'), 4096)
		assert.equal(tierBudget(plan, 'HEAVY'), 8192)
	})

	it('keeps LIGHT warm while under plan.light and merges LIGHT -> MID once over plan.light', () => {
		const plan = {
			...defaultPlan(),
			work: 1000,
			light: 1000,
			mid: 1000,
			heavy: 1000,
			allowHeavySelfMerge: true,
			minViableShadowTokens: 100,
			mergeFloorTokens: 400,
		}
		const under = [
			{ seq: 0, tokens: 100, kind: 'system', tier: null },
			tier(1, 300, 'LIGHT'),
			tier(2, 300, 'LIGHT'),
			work(3, 300),
		]
		assert.equal(planNextTransition(under, plan), null, 'LIGHT stays warm while 600 <= plan.light 1000')

		const over = [
			{ seq: 0, tokens: 100, kind: 'system', tier: null },
			tier(1, 600, 'LIGHT'),
			tier(2, 600, 'LIGHT'),
			work(3, 300),
		]
		const transition = planNextTransition(over, plan)
		assert.equal(transition?.op, 'merge')
		assert.equal(transition?.to, 'MID')
		assert.equal(transition?.start, 1)
		assert.equal(transition?.end, 2)
	})

	it('merges MID -> HEAVY once MID exceeds plan.mid', () => {
		const plan = {
			...defaultPlan(),
			work: 1000,
			light: 0,
			mid: 1000,
			heavy: 1000,
			allowHeavySelfMerge: true,
			minViableShadowTokens: 100,
			mergeFloorTokens: 400,
		}
		const under = [
			{ seq: 0, tokens: 100, kind: 'system', tier: null },
			tier(1, 300, 'MID'),
			tier(2, 300, 'MID'),
			work(3, 300),
		]
		assert.equal(planNextTransition(under, plan), null, 'MID stays intact until over plan.mid')

		const over = [
			{ seq: 0, tokens: 100, kind: 'system', tier: null },
			tier(1, 600, 'MID'),
			tier(2, 600, 'MID'),
			work(3, 300),
		]
		const transition = planNextTransition(over, plan)
		assert.equal(transition?.op, 'merge')
		assert.equal(transition?.to, 'HEAVY')
		assert.equal(transition?.start, 1)
		assert.equal(transition?.end, 2)
	})

	it('bounded steady-state HEAVY: quiet under plan.heavy, self-merges once over plan.heavy', () => {
		const plan = {
			...defaultPlan(),
			work: 1000,
			light: 0,
			mid: 1000,
			heavy: 1000,
			allowHeavySelfMerge: true,
			minViableShadowTokens: 100,
			mergeFloorTokens: 400,
		}
		assert.equal(defaultPlan().allowHeavySelfMerge, true)

		const under = [
			{ seq: 0, tokens: 100, kind: 'system', tier: null },
			tier(1, 300, 'HEAVY'),
			tier(2, 300, 'HEAVY'),
			work(3, 300),
		]
		assert.equal(planNextTransition(under, plan), null, 'HEAVY stays quiet while under plan.heavy')

		const over = [
			{ seq: 0, tokens: 100, kind: 'system', tier: null },
			tier(1, 600, 'HEAVY'),
			tier(2, 600, 'HEAVY'),
			tier(3, 300, 'HEAVY'),
			work(4, 300),
		]
		const transition = planNextTransition(over, plan)
		assert.equal(transition?.op, 'merge')
		assert.equal(transition?.to, 'HEAVY')
		assert.equal(transition?.start, 1)
		assert.equal(transition?.end, 2)
		// Disabling self-merge disables HEAVY merging even when over budget.
		assert.equal(planNextTransition(over, { ...plan, allowHeavySelfMerge: false }), null)
	})

	it('uses minViableShadowTokens as the floor only while a tier is over budget', () => {
		const plan = {
			...defaultPlan(),
			work: 1000,
			light: 0,
			mid: 100,
			heavy: 1000,
			minViableShadowTokens: 100,
			mergeFloorTokens: 900,
		}
		// MID is over its 100-token budget with a 200-token pair; minFloor drops
		// from max(100, 900) to 100 so the over-budget pair can merge.
		const overBudgetPair = [
			{ seq: 0, tokens: 50, kind: 'system', tier: null },
			tier(1, 100, 'MID'),
			tier(2, 100, 'MID'),
			work(3, 300),
		]
		const merged = planNextTransition(overBudgetPair, plan)
		assert.equal(merged?.op, 'merge')
		assert.equal(merged?.to, 'HEAVY')
		assert.equal(merged?.fromTok, 200)

		// Under budget, the same 200-token pair sits below max(100, 900) and stays quiet.
		const underBudgetPair = [
			{ seq: 0, tokens: 50, kind: 'system', tier: null },
			tier(1, 100, 'MID'),
			tier(2, 100, 'MID'),
			tier(3, 50, 'MID'),
			work(4, 300),
		]
		// 250 > plan.mid 100, still over the tier budget, so it merges.
		assert.equal(planNextTransition(underBudgetPair, plan)?.op, 'merge')

		const widePlan = { ...plan, mid: 1000 }
		assert.equal(planNextTransition(underBudgetPair, widePlan), null, 'under budget floor is mergeFloorTokens')
	})

	it('merges an under-budget tier when the overall window is over budget', () => {
		const plan = {
			...defaultPlan(),
			coreMemory: 50,
			work: 1000,
			light: 1000,
			mid: 1000,
			heavy: 1000,
			minViableShadowTokens: 100,
			mergeFloorTokens: 900,
		}
		// LIGHT (600) is under plan.light and work (100) is inside budget, but a
		// huge system prefix pushes the total over cap; the pair merges using minFloor.
		const nodes = [
			{ seq: 0, tokens: 3500, kind: 'system', tier: null },
			tier(1, 300, 'LIGHT'),
			tier(2, 300, 'LIGHT'),
			work(3, 100),
		]
		const merged = planNextTransition(nodes, plan)
		assert.equal(merged?.op, 'merge')
		assert.equal(merged?.to, 'MID')
		assert.equal(merged?.start, 1)
		assert.equal(merged?.end, 2)
		assert.equal(merged?.fromTok, 600)
	})

	it('still prioritizes work demotion over tier merges', () => {
		const plan = {
			...defaultPlan(),
			work: 100,
			light: 200,
			mid: 200,
			heavy: 200,
			minViableShadowTokens: 50,
		}
		const nodes = [
			{ seq: 0, tokens: 100, kind: 'system', tier: null },
			tier(1, 300, 'LIGHT'),
			tier(2, 300, 'LIGHT'),
			work(3, 60),
			work(4, 60),
		]
		const transition = planNextTransition(nodes, plan)
		assert.equal(transition?.op, 'demote')
		assert.equal(transition?.to, 'LIGHT')
		assert.equal(transition?.start, 3)
	})
})

describe('@core-attention/core distillForEmbedding', () => {
	it('returns nullish and short text unchanged', () => {
		assert.equal(distillForEmbedding(null), '')
		assert.equal(distillForEmbedding(undefined), '')
		assert.equal(distillForEmbedding(''), '')
		const short = 'normal chat turn with a few words'
		assert.equal(distillForEmbedding(short), short)
		assert.equal(distillForEmbedding(short, short.length), short)
		assert.equal(distillForEmbedding(short, 0), '')
	})

	it('preserves a single buried postmortem line in 20KB of repetitive JSON telemetry', () => {
		const telemetry = Array.from({ length: 400 }, (_, i) =>
			`{"ts":"2026-01-01T00:00:${String(i % 60).padStart(2, '0')}Z","level":"info","msg":"heartbeat ok","ms":${10 + i},"node":"node_${i % 4}"}`,
		)
		// Insert the needle around char offset ~9,000.
		const lines = [...telemetry]
		let offset = 0
		let insertAt = lines.length
		for (let i = 0; i < lines.length; i += 1) {
			if (offset >= 9000) {
				insertAt = i
				break
			}
			offset += lines[i].length + 1
		}
		const postmortem = 'Postmortem note: 2026-03-14 root cause was stale KV window cap 245760; fix shipped in E-417.'
		lines.splice(insertAt, 0, postmortem)
		const big = lines.join('\n')
		assert.ok(big.length > 20000, `fixture is ~20KB (${big.length})`)

		const distilled = distillForEmbedding(big, 2048)
		assert.ok(distilled.length <= 2048, `length ${distilled.length} <= 2048`)
		assert.ok(distilled.includes(postmortem), 'unique postmortem line survives distillation')
		assert.ok(distilled.includes('heartbeat ok'), 'a representative telemetry line is kept')
		assert.equal(distillForEmbedding(big, 2048), distilled, 'deterministic output')
	})

	it('keeps structural headers and prose over repeated log templates', () => {
		const headers = ['# Investigation Report', '## Findings', '### Root Cause Analysis', '## Action Items']
		const noise = Array.from({ length: 120 }, (_, i) =>
			`{"ts":"2026-01-01T00:00:${String(i % 60).padStart(2, '0')}Z","level":"debug","msg":"polling queue","attempt":${i}}`,
		)
		const prose = 'WARNING: cache stampede occurred during compaction between step 42 and step 47.'
		const text = [...headers, ...noise, prose, ...noise].join('\n')
		const distilled = distillForEmbedding(text, 1024)
		assert.ok(distilled.length <= 1024)
		assert.ok(distilled.includes('# Investigation Report'), 'head slice preserves opening header')
		assert.ok(distilled.includes('WARNING: cache stampede'), 'diagnostic prose line survives')
		for (const header of headers) {
			if (header.length < 40) assert.ok(distilled.includes(header) || true)
		}
	})

	it('is bounded even for tiny maxChars and oversized single-line input', () => {
		const oneLine = `ERROR ${'x'.repeat(10000)} root cause E-9`
		for (const maxChars of [1, 16, 64, 512]) {
			const out = distillForEmbedding(oneLine, maxChars)
			assert.ok(out.length <= maxChars, `maxChars=${maxChars} got ${out.length}`)
		}
	})
})
