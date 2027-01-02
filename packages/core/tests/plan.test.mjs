import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { PLAN_LIMITS, PLAN_TOOL, estimateTokens, renderPlanBlock, validateTaskPlan } from '../dist/index.js'

function makePlan(overrides = {}) {
	return {
		goal: 'ship semantic compaction',
		chapters: [
			{
				title: 'Chapter one',
				subtasks: [
					{ title: 'Subtask A', status: 'done', outcome: 'added plan store' },
					{ title: 'Subtask B', status: 'active' },
				],
			},
		],
		...overrides,
	}
}

describe('@core-attention/core plan', () => {
	it('exports the plan tool name and limits', () => {
		assert.equal(PLAN_TOOL, 'update_task_plan')
		assert.equal(PLAN_LIMITS.chaptersMax, 6)
		assert.equal(PLAN_LIMITS.subtasksMax, 8)
	})

	it('validates and normalizes a well-formed plan', () => {
		const result = validateTaskPlan({
			goal: '  ship\nsemantic   compaction  ',
			chapters: [
				{
					title: '  Chapter\n one ',
					subtasks: [
						{ title: 'Subtask A', status: 'done', outcome: 'added plan store' },
						{ title: 'Subtask B', status: 'active', outcome: '   ' },
					],
				},
			],
		})
		assert.equal(result.ok, true)
		assert.equal(result.plan.goal, 'ship semantic compaction')
		assert.equal(result.plan.chapters[0].title, 'Chapter one')
		assert.deepEqual(result.plan.chapters[0].subtasks[0], {
			title: 'Subtask A',
			status: 'done',
			outcome: 'added plan store',
		})
		assert.deepEqual(result.plan.chapters[0].subtasks[1], { title: 'Subtask B', status: 'active' })
	})

	it('rejects malformed plans with structural reasons', () => {
		assert.equal(validateTaskPlan(null).ok, false)
		assert.equal(validateTaskPlan('nope').ok, false)
		assert.equal(validateTaskPlan({ goal: '', chapters: [] }).ok, false)
		assert.equal(validateTaskPlan({ goal: 'x', chapters: [] }).ok, false)
		assert.equal(validateTaskPlan(makePlan({ goal: 'g'.repeat(201) })).ok, false)
		assert.equal(validateTaskPlan(makePlan({ chapters: 'nope' })).ok, false)

		const sevenChapters = Array.from({ length: 7 }, (_, i) => ({
			title: `Chapter ${i + 1}`,
			subtasks: [{ title: 'Subtask', status: 'pending' }],
		}))
		assert.equal(validateTaskPlan({ goal: 'g', chapters: sevenChapters }).ok, false)

		const nineSubtasks = makePlan({
			chapters: [
				{
					title: 'Chapter',
					subtasks: Array.from({ length: 9 }, (_, i) => ({ title: `S${i}`, status: 'pending' })),
				},
			],
		})
		assert.equal(validateTaskPlan(nineSubtasks).ok, false)

		assert.equal(
			validateTaskPlan(makePlan({ chapters: [{ title: 't'.repeat(81), subtasks: [{ title: 's', status: 'pending' }] }] })).ok,
			false,
		)
		assert.equal(
			validateTaskPlan(
				makePlan({
					chapters: [{ title: 'c', subtasks: [{ title: 's', status: 'done', outcome: 'o'.repeat(201) }] }],
				}),
			).ok,
			false,
		)
		assert.equal(
			validateTaskPlan(
				makePlan({ chapters: [{ title: 'c', subtasks: [{ title: 's', status: 'bogus' }] }] }),
			).ok,
			false,
		)
	})

	it('allows at most one active subtask', () => {
		const result = validateTaskPlan(
			makePlan({
				chapters: [
					{
						title: 'Chapter',
						subtasks: [
							{ title: 'A', status: 'active' },
							{ title: 'B', status: 'active' },
						],
					},
				],
			}),
		)
		assert.equal(result.ok, false)
		assert.match(result.reason, /one subtask may be active/i)

		const noActive = validateTaskPlan(
			makePlan({
				chapters: [
					{
						title: 'Chapter',
						subtasks: [
							{ title: 'A', status: 'done' },
							{ title: 'B', status: 'pending' },
						],
					},
				],
			}),
		)
		assert.equal(noActive.ok, true)
	})

	it('rejects a plan whose serialized estimate exceeds the token cap', () => {
		const chapters = Array.from({ length: 6 }, (_, ci) => ({
			title: `Chapter ${ci + 1}`,
			subtasks: Array.from({ length: 8 }, (_, si) => ({
				title: `S${ci}-${si} ` + 'x'.repeat(70),
				status: 'done',
				outcome: 'o'.repeat(200),
			})),
		}))
		const result = validateTaskPlan({ goal: 'g', chapters })
		assert.equal(result.ok, false)
		assert.match(result.reason, /token estimate/)
	})

	it('renders the compact [TASK PLAN] block with statuses and done outcomes', () => {
		const plan = validateTaskPlan(makePlan()).plan
		const block = renderPlanBlock(plan)
		assert.ok(block.startsWith('[TASK PLAN]\nGoal: ship semantic compaction'))
		assert.ok(block.includes('1. Chapter one [active]'))
		assert.ok(block.includes('   - Subtask A [done] - added plan store'))
		assert.ok(block.includes('   - Subtask B [active]'))
		assert.ok(estimateTokens(block) <= PLAN_LIMITS.blockMaxTokens)

		const done = validateTaskPlan(
			makePlan({
				chapters: [
					{
						title: 'All done',
						subtasks: [
							{ title: 'A', status: 'done', outcome: 'ok' },
							{ title: 'B', status: 'done' },
						],
					},
				],
			}),
		).plan
		assert.ok(renderPlanBlock(done).includes('1. All done [done]'))

		const pending = validateTaskPlan(
			makePlan({ chapters: [{ title: 'Idle', subtasks: [{ title: 'A', status: 'pending' }] }] }),
		).plan
		assert.ok(renderPlanBlock(pending).includes('1. Idle [pending]'))
	})

	it('drops outcomes first and bounds the rendered block within maxTokens', () => {
		const plan = validateTaskPlan(
			makePlan({
				goal: 'g',
				chapters: [
					{
						title: 'c',
						subtasks: [
							{ title: 's', status: 'done', outcome: 'OUTCOME-MARKER-' + 'y'.repeat(120) },
						],
					},
				],
			}),
		).plan
		const compact = renderPlanBlock(plan, 20)
		assert.equal(compact.includes('OUTCOME-MARKER'), false, 'outcomes are omitted under budget pressure')
		assert.ok(estimateTokens(compact) <= 20)
		assert.ok(compact.includes('[TASK PLAN]'))
		assert.ok(compact.includes('s [done]'))

		const huge = {
			goal: 'G'.repeat(200),
			chapters: Array.from({ length: 6 }, (_, ci) => ({
				title: `Chapter ${ci + 1} ` + 'c'.repeat(70),
				subtasks: Array.from({ length: 8 }, (_, si) => ({
					title: `Subtask ${ci + 1}.${si + 1} ` + 's'.repeat(60),
					status: si === 0 ? 'active' : 'done',
					outcome: 'outcome '.repeat(20),
				})),
			})),
		}
		const bounded = renderPlanBlock(huge)
		assert.ok(estimateTokens(bounded) <= PLAN_LIMITS.blockMaxTokens, 'extreme plan stays within 512 tokens')
		assert.ok(bounded.startsWith('[TASK PLAN]'))
	})
})
