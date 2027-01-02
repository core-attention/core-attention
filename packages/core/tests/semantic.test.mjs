import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { defaultPlan, planNextTransition, planSemanticTransition } from '../dist/index.js'

function work(seq, tokens = 60) {
	return { seq, tokens, kind: 'work', tier: null }
}

function tier(seq, tokens = 60, level = 'MID') {
	return { seq, tokens, kind: 'tier', tier: level }
}

describe('@core-attention/core semantic boundary planning', () => {
	const plan = { ...defaultPlan(), minViableShadowTokens: 50, light: 0, work: 100, mid: 100, heavy: 100 }
	const nodes = Array.from({ length: 10 }, (_, i) => work(i + 1, 60))

	it('picks the oldest completed unit first and preserves chapter granularity', () => {
		const units = [
			{ kind: 'section', chapterIndex: 0, subtaskIndex: 0, title: 'Section A', startSeq: 1, endSeq: 2 },
			{ kind: 'chapter', chapterIndex: 0, title: 'Chapter A', outcome: 'done A', startSeq: 1, endSeq: 5 },
			{ kind: 'chapter', chapterIndex: 1, title: 'Chapter B', startSeq: 6, endSeq: 10 },
		]
		const transition = planSemanticTransition(nodes, plan, units)
		assert.equal(transition?.op, 'demote')
		assert.equal(transition?.to, 'MID')
		assert.equal(transition?.start, 1)
		assert.equal(transition?.end, 5)
		assert.equal(transition?.fromTok, 300)
		assert.equal(transition?.fromCount, 5)
		assert.deepEqual(transition?.semantic, {
			kind: 'chapter',
			chapterIndex: 0,
			title: 'Chapter A',
			outcome: 'done A',
		})
	})

	it('orders multiple units oldest-first by endSeq then startSeq', () => {
		const units = [
			{ kind: 'section', chapterIndex: 1, subtaskIndex: 0, title: 'Later', startSeq: 6, endSeq: 8 },
			{ kind: 'section', chapterIndex: 0, subtaskIndex: 1, title: 'Earlier', startSeq: 3, endSeq: 5 },
			{ kind: 'section', chapterIndex: 0, subtaskIndex: 0, title: 'SameEnd', startSeq: 1, endSeq: 5 },
		]
		const transition = planSemanticTransition(nodes, plan, units)
		assert.equal(transition?.semantic?.title, 'SameEnd')
		assert.equal(transition?.start, 1)
		assert.equal(transition?.end, 5)
	})

	it('protects the active section and skips candidates ending at or after activeStartSeq', () => {
		const units = [
			{ kind: 'chapter', chapterIndex: 0, title: 'Old', startSeq: 1, endSeq: 5 },
			{ kind: 'chapter', chapterIndex: 1, title: 'Current', startSeq: 6, endSeq: 10 },
		]
		const picksOld = planSemanticTransition(nodes, plan, units, undefined, undefined, 6)
		assert.equal(picksOld?.semantic?.title, 'Old')
		assert.equal(planSemanticTransition(nodes, plan, units, undefined, undefined, 5), null)
		assert.equal(planSemanticTransition(nodes, plan, units, undefined, undefined, 1), null)
	})

	it('skips spans containing tier nodes (no summary-of-summary), unbalanced spans, and short spans', () => {
		const mixed = nodes.map((node) => (node.seq === 3 ? tier(3, 60) : node))
		const units = [
			{ kind: 'chapter', chapterIndex: 0, title: 'HasTier', startSeq: 1, endSeq: 5 },
			{ kind: 'chapter', chapterIndex: 1, title: 'Clean', startSeq: 6, endSeq: 10 },
		]
		const transition = planSemanticTransition(mixed, plan, units)
		assert.equal(transition?.semantic?.title, 'Clean')
		assert.equal(transition?.start, 6)
		assert.equal(transition?.end, 10)

		const unbalBefore = planSemanticTransition(
			nodes,
			plan,
			units,
			(seq) => seq !== 1,
			() => true,
		)
		assert.equal(unbalBefore?.semantic?.title, 'Clean')

		const unbalAfter = planSemanticTransition(
			nodes,
			plan,
			units,
			() => true,
			(seq) => seq !== 10,
		)
		assert.equal(unbalAfter?.semantic?.title, 'HasTier')

		const shortNodes = [{ seq: 1, tokens: 10, kind: 'work', tier: null }]
		assert.equal(
			planSemanticTransition(shortNodes, plan, [
				{ kind: 'section', chapterIndex: 0, title: 'Tiny', startSeq: 1, endSeq: 1 },
			]),
			null,
			'below minViableShadowTokens',
		)
	})

	it('targets LIGHT when enabled and trims transition bounds to actual surface nodes', () => {
		const sparse = [
			work(1, 100),
			work(3, 60),
			work(7, 60),
			work(9, 100),
		]
		const units = [
			{ kind: 'section', chapterIndex: 0, subtaskIndex: 0, title: 'Sparse', startSeq: 2, endSeq: 8 },
		]
		const transition = planSemanticTransition(sparse, { ...plan, light: 50 }, units)
		assert.equal(transition?.to, 'LIGHT')
		assert.equal(transition?.start, 3)
		assert.equal(transition?.end, 7)
		assert.equal(transition?.fromTok, 120)
		assert.equal(transition?.fromCount, 2)
		assert.equal(planSemanticTransition(nodes, plan, []), null)
		assert.equal(
			planSemanticTransition(nodes, plan, [
				{ kind: 'chapter', chapterIndex: 0, title: 'No nodes', startSeq: 20, endSeq: 30 },
			]),
			null,
		)
	})

	it('limits legacy demote endpoints with maxEndSeq while keeping unprotected behavior', () => {
		const legacyPlan = {
			...defaultPlan(),
			coreMemory: 0,
			heavy: 0,
			mid: 100,
			light: 0,
			work: 100,
			triggerRatio: 1,
			minViableShadowTokens: 50,
		}
		const surface = [work(5, 40), work(6, 40), work(7, 100)]
		const unrestricted = planNextTransition(surface, legacyPlan)
		assert.equal(unrestricted?.start, 5)
		assert.equal(unrestricted?.end, 6)
		assert.equal(unrestricted?.fromTok, 80)

		const same = planNextTransition(surface, legacyPlan, undefined, undefined, 6)
		assert.equal(same?.end, 6)

		const limited = planNextTransition(surface, legacyPlan, undefined, undefined, 5)
		assert.equal(limited, null, 'not enough work before the active section start')
	})
})
