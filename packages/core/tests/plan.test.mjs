import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
	PLAN_LIMITS,
	PLAN_TOOL,
	applyTaskPlanOp,
	estimateTokens,
	parseTaskPlanOp,
	renderPlanBlock,
	renderPlanFocusBlock,
	renderPlanHistory,
	validateTaskPlan,
} from '../dist/index.js'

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

function parseOp(input) {
	const parsed = parseTaskPlanOp(input)
	assert.equal(parsed.ok, true, `parseTaskPlanOp failed: ${parsed.ok ? '' : parsed.reason}`)
	return parsed.op
}

describe('@core-attention/core plan', () => {
	it('exports the plan tool name and limits', () => {
		assert.equal(PLAN_TOOL, 'update_task_plan')
		assert.equal(PLAN_LIMITS.chaptersMax, 128)
		assert.equal(PLAN_LIMITS.subtasksMax, 12)
		assert.equal(PLAN_LIMITS.maxTokens, 16384)
		assert.equal(PLAN_LIMITS.blockMaxTokens, 384)
		assert.equal(PLAN_LIMITS.historyMaxTokens, 1536)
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

		const tooManyChapters = Array.from({ length: 129 }, (_, i) => ({
			title: `Chapter ${i + 1}`,
			subtasks: [{ title: 'Subtask', status: 'pending' }],
		}))
		assert.equal(validateTaskPlan({ goal: 'g', chapters: tooManyChapters }).ok, false)
		const tooManySubtasks = makePlan({
			chapters: [
				{
					title: 'Chapter',
					subtasks: Array.from({ length: 13 }, (_, i) => ({ title: `S${i}`, status: 'pending' })),
				},
			],
		})
		assert.equal(validateTaskPlan(tooManySubtasks).ok, false)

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
		const chapters = Array.from({ length: 128 }, (_, ci) => ({
			title: `Chapter ${ci + 1}`,
			subtasks: Array.from({ length: 12 }, (_, si) => ({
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

describe('@core-attention/core task plan incremental ops', () => {
	it('parseTaskPlanOp rejects non-object input and unknown ops', () => {
		assert.equal(parseTaskPlanOp(null).ok, false)
		assert.equal(parseTaskPlanOp('nope').ok, false)
		assert.equal(parseTaskPlanOp([]).ok, false)
		const unknown = parseTaskPlanOp({ op: 'rewind' })
		assert.equal(unknown.ok, false)
		assert.match(unknown.reason, /unknown task plan op/i)
	})

	it('parseTaskPlanOp treats legacy { goal, chapters } (no op) and op="replace" as replace', () => {
		const legacy = parseOp({
			goal: 'ship it',
			chapters: [{ title: 'Ch 1', subtasks: [{ title: 'A', status: 'active' }] }],
		})
		assert.equal(legacy.op, 'replace')
		assert.deepEqual(legacy.chapters[0].subtasks[0], { title: 'A', status: 'active' })

		const explicit = parseOp({
			op: 'replace',
			goal: 'ship it',
			chapters: [{ title: 'Ch 1', subtasks: [{ title: 'A', status: 'done' }] }],
		})
		assert.equal(explicit.op, 'replace')

		const bad = parseTaskPlanOp({ op: 'replace', goal: '', chapters: [] })
		assert.equal(bad.ok, false)
	})

	it('parseTaskPlanOp validates init with string shorthand and object subtasks', () => {
		const op = parseOp({
			op: 'init',
			goal: 'main goal',
			chapters: [
				{
					title: 'Ch 1',
					subtasks: ['plain string', { title: 'object sub' }, { title: 'active sub', status: 'active' }],
				},
			],
		})
		assert.equal(op.op, 'init')
		assert.deepEqual(op.chapters[0].subtasks[0], { title: 'plain string', status: 'pending' })
		assert.deepEqual(op.chapters[0].subtasks[1], { title: 'object sub', status: 'pending' })

		// more than one active is rejected
		const twoActive = parseTaskPlanOp({
			op: 'init',
			goal: 'g',
			chapters: [
				{
					title: 'Ch',
					subtasks: [
						{ title: 'A', status: 'active' },
						{ title: 'B', status: 'active' },
					],
				},
			],
		})
		assert.equal(twoActive.ok, false)

		// empty chapters rejected
		assert.equal(parseTaskPlanOp({ op: 'init', goal: 'g', chapters: [] }).ok, false)
		// too many subtasks rejected
		const thirteen = parseTaskPlanOp({
			op: 'init',
			goal: 'g',
			chapters: [{ title: 'c', subtasks: Array.from({ length: 13 }, (_, i) => `S${i}`) }],
		})
		assert.equal(thirteen.ok, false)
	})

	it('parseTaskPlanOp validates advance, add_chapter, revise, history', () => {
		const advance = parseOp({ op: 'advance', outcome: 'shipped' })
		assert.equal(advance.op, 'advance')
		assert.equal(advance.outcome, 'shipped')
		assert.equal(parseTaskPlanOp({ op: 'advance', outcome: 'x'.repeat(201) }).ok, false)

		const add = parseOp({ op: 'add_chapter', title: 'Ch 2', subtasks: ['a', 'b'] })
		assert.equal(add.op, 'add_chapter')
		assert.equal(add.activate, undefined)
		assert.equal(parseTaskPlanOp({ op: 'add_chapter', title: '', subtasks: ['a'] }).ok, false)
		assert.equal(parseTaskPlanOp({ op: 'add_chapter', title: 'c', subtasks: [] }).ok, false)
		assert.equal(parseTaskPlanOp({ op: 'add_chapter', title: 'c', subtasks: ['a'], activate: 'yes' }).ok, false)

		const revise = parseOp({ op: 'revise', chapter: 2, title: 'Renamed' })
		assert.equal(revise.op, 'revise')
		assert.equal(revise.chapter, 2)
		assert.equal(parseTaskPlanOp({ op: 'revise', chapter: 0, title: 'x' }).ok, false)
		assert.equal(parseTaskPlanOp({ op: 'revise', chapter: 1.5, title: 'x' }).ok, false)
		assert.equal(parseTaskPlanOp({ op: 'revise', chapter: 1 }).ok, false) // needs title or subtasks

		const history = parseOp({ op: 'history' })
		assert.equal(history.op, 'history')
	})

	it('applyTaskPlanOp init normalizes shorthand and auto-activates first pending', () => {
		const op = parseOp({
			op: 'init',
			goal: 'continuous work',
			chapters: [
				{ title: 'Ch 1', subtasks: ['first sub', 'second sub'] },
				{ title: 'Ch 2', subtasks: ['third sub'] },
			],
		})
		const res = applyTaskPlanOp(null, op)
		assert.equal(res.ok, true)
		assert.equal(res.mutated, true)
		assert.equal(res.plan.chapters[0].subtasks[0].status, 'active')
		assert.equal(res.plan.chapters[0].subtasks[1].status, 'pending')
		assert.equal(res.plan.chapters[1].subtasks[0].status, 'pending')

		// explicit active is preserved
		const explicit = applyTaskPlanOp(null, parseOp({
			op: 'init',
			goal: 'g',
			chapters: [{ title: 'Ch', subtasks: ['pending one', { title: 'active one', status: 'active' }] }],
		}))
		assert.equal(explicit.ok, true)
		assert.equal(explicit.plan.chapters[0].subtasks[0].status, 'pending')
		assert.equal(explicit.plan.chapters[0].subtasks[1].status, 'active')
	})

	it('applyTaskPlanOp fails cleanly without a current plan for op-dependent actions', () => {
		for (const input of [{ op: 'advance' }, { op: 'add_chapter', title: 'c', subtasks: ['a'] }, { op: 'revise', chapter: 1, title: 't' }]) {
			const res = applyTaskPlanOp(null, parseOp(input))
			assert.equal(res.ok, false)
			assert.match(res.reason, /no active task plan/i)
		}
		const history = applyTaskPlanOp(null, parseOp({ op: 'history' }))
		assert.equal(history.ok, false)
		assert.match(history.reason, /no task plan recorded/i)
	})

	it('applyTaskPlanOp advance moves across subtasks and chapters, recording outcomes and completion metadata', () => {
		let plan = applyTaskPlanOp(null, parseOp({
			op: 'init',
			goal: 'g',
			chapters: [
				{ title: 'Ch 1', subtasks: ['A', 'B'] },
				{ title: 'Ch 2', subtasks: ['C'] },
			],
		})).plan

		// complete A (Ch1 s0) -> B becomes active, chapter not yet complete
		const step1 = applyTaskPlanOp(plan, parseOp({ op: 'advance', outcome: 'did A' }))
		assert.equal(step1.ok, true)
		assert.deepEqual(step1.completed, { chapterIndex: 0, subtaskIndex: 0, chapterCompleted: false })
		plan = step1.plan
		assert.equal(plan.chapters[0].subtasks[0].status, 'done')
		assert.equal(plan.chapters[0].subtasks[0].outcome, 'did A')
		assert.equal(plan.chapters[0].subtasks[1].status, 'active')

		// complete B (last of Ch1) -> Ch1 complete, C in Ch2 becomes active
		const step2 = applyTaskPlanOp(plan, parseOp({ op: 'advance', outcome: 'did B' }))
		assert.equal(step2.ok, true)
		assert.deepEqual(step2.completed, { chapterIndex: 0, subtaskIndex: 1, chapterCompleted: true })
		plan = step2.plan
		assert.equal(plan.chapters[1].subtasks[0].status, 'active')

		// complete C (last subtask overall) -> all done
		const step3 = applyTaskPlanOp(plan, parseOp({ op: 'advance', outcome: 'did C' }))
		assert.equal(step3.ok, true)
		assert.deepEqual(step3.completed, { chapterIndex: 1, subtaskIndex: 0, chapterCompleted: true })
		plan = step3.plan
		assert.equal(plan.chapters[1].subtasks[0].status, 'done')

		// no work left -> error directing to add_chapter
		const exhausted = applyTaskPlanOp(plan, parseOp({ op: 'advance' }))
		assert.equal(exhausted.ok, false)
		assert.match(exhausted.reason, /already done.*add_chapter/i)
	})

	it('applyTaskPlanOp add_chapter handles activate, auto-activation, and conflicts', () => {
		let plan = applyTaskPlanOp(null, parseOp({
			op: 'init',
			goal: 'g',
			chapters: [{ title: 'Ch 1', subtasks: ['A'] }],
		})).plan
		assert.equal(plan.chapters[0].subtasks[0].status, 'active')

		// adding a chapter with an explicit active subtask while one is already active fails
		const conflict = applyTaskPlanOp(plan, parseOp({
			op: 'add_chapter',
			title: 'Ch 2',
			subtasks: [{ title: 'X', status: 'active' }],
		}))
		assert.equal(conflict.ok, false)
		assert.match(conflict.reason, /pass activate: true/i)

		// plain add without activate leaves existing active untouched
		const plain = applyTaskPlanOp(plan, parseOp({ op: 'add_chapter', title: 'Ch 2', subtasks: ['X'] }))
		assert.equal(plain.ok, true)
		plan = plain.plan
		assert.equal(plan.chapters[0].subtasks[0].status, 'active')
		assert.equal(plan.chapters[1].subtasks[0].status, 'pending')

		// activate: true demotes previous active and focuses the new chapter
		const switched = applyTaskPlanOp(plan, parseOp({ op: 'add_chapter', title: 'Ch 3', subtasks: ['Y', 'Z'], activate: true }))
		assert.equal(switched.ok, true)
		plan = switched.plan
		assert.equal(plan.chapters[0].subtasks[0].status, 'pending')
		assert.equal(plan.chapters[2].subtasks[0].status, 'active')

		// when no active exists, a new chapter auto-activates its first pending subtask
		const noActive = applyTaskPlanOp(null, parseOp({
			op: 'init',
			goal: 'g',
			chapters: [{ title: 'Ch 1', subtasks: [{ title: 'A', status: 'done' }, { title: 'B', status: 'done' }] }],
		})).plan
		assert.equal(noActive.chapters[0].subtasks.every((s) => s.status === 'done'), true)
		const added = applyTaskPlanOp(noActive, parseOp({ op: 'add_chapter', title: 'Ch 2', subtasks: ['N'] }))
		assert.equal(added.ok, true)
		assert.equal(added.plan.chapters[1].subtasks[0].status, 'active')
	})

	it('applyTaskPlanOp revise updates title/subtasks and preserves the single-active invariant', () => {
		let plan = applyTaskPlanOp(null, parseOp({
			op: 'init',
			goal: 'g',
			chapters: [
				{ title: 'Ch 1', subtasks: ['A'] },
				{ title: 'Ch 2', subtasks: [{ title: 'B', status: 'done' }, { title: 'C', status: 'done' }] },
			],
		})).plan
		assert.equal(plan.chapters[0].subtasks[0].status, 'active')

		// revise title only
		const renamed = applyTaskPlanOp(plan, parseOp({ op: 'revise', chapter: 2, title: 'New Ch 2' }))
		assert.equal(renamed.ok, true)
		plan = renamed.plan
		assert.equal(plan.chapters[1].title, 'New Ch 2')
		assert.equal(plan.chapters[0].subtasks[0].status, 'active')

		// revise out of range fails
		const oob = applyTaskPlanOp(plan, parseOp({ op: 'revise', chapter: 5, title: 'x' }))
		assert.equal(oob.ok, false)
		assert.match(oob.reason, /out of range/i)

		// revising the active chapter's subtasks with no explicit active re-activates first pending
		const revised = applyTaskPlanOp(plan, parseOp({ op: 'revise', chapter: 1, subtasks: ['A1', 'A2'] }))
		assert.equal(revised.ok, true)
		assert.equal(revised.plan.chapters[0].subtasks[0].status, 'active')
		assert.equal(revised.plan.chapters[0].subtasks[1].status, 'pending')

		// revising another chapter to claim active while Ch1 holds one fails
		const conflict = applyTaskPlanOp(
			revised.plan,
			parseOp({ op: 'revise', chapter: 2, subtasks: [{ title: 'X', status: 'active' }] }),
		)
		assert.equal(conflict.ok, false)
		assert.match(conflict.reason, /one subtask may be active/i)
	})

	it('applyTaskPlanOp never mutates the current plan and clones on history', () => {
		const initial = applyTaskPlanOp(null, parseOp({
			op: 'init',
			goal: 'g',
			chapters: [{ title: 'Ch 1', subtasks: ['A', 'B'] }],
		})).plan
		const snapshot = JSON.stringify(initial)

		const advanced = applyTaskPlanOp(initial, parseOp({ op: 'advance', outcome: 'o' }))
		assert.equal(advanced.ok, true)
		assert.equal(JSON.stringify(initial), snapshot, 'current plan was not mutated')

		const history = applyTaskPlanOp(initial, parseOp({ op: 'history' }))
		assert.equal(history.ok, true)
		assert.equal(history.mutated, false)
		assert.deepEqual(history.plan, initial)
		assert.notEqual(history.plan, initial, 'history returns a detached clone')
	})

	it('applyTaskPlanOp replace accepts a full legacy plan', () => {
		const res = applyTaskPlanOp(null, parseOp({
			goal: 'replace me',
			chapters: [{ title: 'Ch', subtasks: [{ title: 'A', status: 'active' }] }],
		}))
		assert.equal(res.ok, true)
		assert.equal(res.mutated, true)
		assert.equal(res.plan.goal, 'replace me')
	})

	it('parseTaskPlanOp accepts op="replace" without goal but still rejects a no-goal legacy call', () => {
		const op = parseOp({
			op: 'replace',
			chapters: [{ title: 'Ch 1', subtasks: [{ title: 'A', status: 'active' }] }],
		})
		assert.equal(op.op, 'replace')
		assert.equal('goal' in op, false)
		assert.equal(op.chapters.length, 1)

		// Invalid explicit goal is still rejected.
		const badGoal = parseTaskPlanOp({
			op: 'replace',
			goal: '',
			chapters: [{ title: 'Ch 1', subtasks: [{ title: 'A', status: 'active' }] }],
		})
		assert.equal(badGoal.ok, false)

		// Legacy omitted-op call without goal still fails like validateTaskPlan.
		const legacyNoGoal = parseTaskPlanOp({
			chapters: [{ title: 'Ch 1', subtasks: [{ title: 'A', status: 'active' }] }],
		})
		assert.equal(legacyNoGoal.ok, false)
		assert.match(legacyNoGoal.reason, /goal must be a non-empty string/)
	})

	it('applyTaskPlanOp replace without goal inherits the active plan goal', () => {
		const current = applyTaskPlanOp(null, parseOp({
			op: 'init',
			goal: 'ship v0.5.2',
			chapters: [{ title: 'Ch 1', subtasks: ['A'] }],
		})).plan
		const res = applyTaskPlanOp(current, parseOp({
			op: 'replace',
			chapters: [{ title: 'Ch 1 (new)', subtasks: [{ title: 'B', status: 'active' }] }],
		}))
		assert.equal(res.ok, true)
		assert.equal(res.mutated, true)
		assert.equal(res.plan.goal, 'ship v0.5.2', 'goal is inherited from the active plan')
		assert.equal(res.plan.chapters[0].title, 'Ch 1 (new)')

		// Supplying a new goal still updates it.
		const updated = applyTaskPlanOp(current, parseOp({
			op: 'replace',
			goal: 'new goal',
			chapters: [{ title: 'Ch 2', subtasks: [{ title: 'C', status: 'active' }] }],
		}))
		assert.equal(updated.ok, true)
		assert.equal(updated.plan.goal, 'new goal')

		// No active plan and no goal -> clean validation failure.
		const noPlan = applyTaskPlanOp(null, parseOp({
			op: 'replace',
			chapters: [{ title: 'Ch 1', subtasks: [{ title: 'A', status: 'active' }] }],
		}))
		assert.equal(noPlan.ok, false)
		assert.match(noPlan.reason, /goal must be a non-empty string/)
	})
})

describe('@core-attention/core task plan LOD focus rendering', () => {
	it('renders the focus view for a small plan (no archived chapters)', () => {
		const plan = applyTaskPlanOp(null, parseOp({
			op: 'init',
			goal: 'ship v0.5.0',
			chapters: [
				{ title: 'Ch 1', subtasks: ['A', 'B'] },
				{ title: 'Ch 2', subtasks: ['C'] },
			],
		})).plan
		const block = renderPlanFocusBlock(plan)
		assert.ok(block.startsWith('[TASK PLAN FOCUS]'))
		assert.ok(block.includes('Goal: ship v0.5.0'))
		assert.ok(block.includes('Active: Ch.1 Ch 1 [active]'))
		assert.ok(block.includes('  - [active] A <-- focus'))
		assert.ok(block.includes('  - [pending] B'))
		assert.ok(block.includes('Next: Ch.2 Ch 2 (1 subtasks)'))
		assert.ok(estimateTokens(block) <= PLAN_LIMITS.blockMaxTokens)
	})

	it('shows archived counter, recent summaries with seq ranges, expanded focus, and bounded budget across 20 chapters', () => {
		// Build a 20-chapter plan incrementally: init + add_chapter + advance.
		let plan = applyTaskPlanOp(null, parseOp({
			op: 'init',
			goal: 'continuous 20-chapter evolution',
			chapters: [{ title: 'Chapter 1', subtasks: ['Sub 1.1', 'Sub 1.2'] }],
		})).plan

		for (let n = 2; n <= 20; n += 1) {
			const added = applyTaskPlanOp(plan, parseOp({
				op: 'add_chapter',
				title: `Chapter ${n}`,
				subtasks: [`Sub ${n}.1`, `Sub ${n}.2`],
			}))
			assert.equal(added.ok, true, `add_chapter ${n}`)
			plan = added.plan
		}
		assert.equal(plan.chapters.length, 20)

		// Advance through chapters 1..19 completely (2 subtasks each = 38 advances).
		for (let i = 0; i < 38; i += 1) {
			const advanced = applyTaskPlanOp(plan, parseOp({ op: 'advance', outcome: `outcome ${i + 1}` }))
			assert.equal(advanced.ok, true, `advance ${i + 1}`)
			plan = advanced.plan
		}
		// We are now inside Chapter 20 with the first subtask active.
		assert.equal(plan.chapters[19].subtasks[0].status, 'active')
		assert.equal(plan.chapters[0].subtasks.every((s) => s.status === 'done'), true)

		const boundaries = []
		let seq = 1
		for (let ci = 0; ci < 19; ci += 1) {
			boundaries.push({
				kind: 'chapter',
				chapterIndex: ci,
				title: plan.chapters[ci].title,
				outcome: plan.chapters[ci].subtasks.map((s) => s.outcome).join(' | '),
				startSeq: seq,
				endSeq: seq + 2,
			})
			seq += 3
		}

		const focus = renderPlanFocusBlock(plan, { boundaries })

		// O(1) bounded
		assert.ok(estimateTokens(focus) <= PLAN_LIMITS.blockMaxTokens, `focus tokens ${estimateTokens(focus)} <= ${PLAN_LIMITS.blockMaxTokens}`)
		assert.ok(focus.startsWith('[TASK PLAN FOCUS]'))
		assert.ok(focus.includes('Goal: continuous 20-chapter evolution'))

		// Ch.1-Ch.17 archived into one counter line
		assert.ok(focus.includes('Archived: Ch.1-Ch.17 (17 chapters'), `archived line missing:\n${focus}`)

		// Ch.18 and Ch.19 rendered as recent one-line summaries with seq ranges
		assert.ok(focus.includes('Recent: [done] Ch.18 Chapter 18'), `recent Ch.18 missing:\n${focus}`)
		assert.ok(focus.includes('Recent: [done] Ch.19 Chapter 19'), `recent Ch.19 missing:\n${focus}`)
		assert.ok(/Recent: \[done\] Ch\.18 Chapter 18.*\(seq \d+\.\.\d+\)/.test(focus), `Ch.18 seq range missing:\n${focus}`)
		assert.ok(/Recent: \[done\] Ch\.19 Chapter 19.*\(seq \d+\.\.\d+\)/.test(focus), `Ch.19 seq range missing:\n${focus}`)

		// Ch.20 expanded with subtasks
		assert.ok(focus.includes('Active: Ch.20 Chapter 20 [active]'), `focus chapter header missing:\n${focus}`)
		assert.ok(focus.includes('  - [active] Sub 20.1 <-- focus'))
		assert.ok(focus.includes('  - [pending] Sub 20.2'))

		// No upcoming beyond focus for last chapter
		assert.equal(focus.includes('Next:'), false)

		// Full history lists all 20 chapters
		const history = renderPlanHistory(plan, boundaries)
		assert.ok(history.startsWith('[TASK PLAN HISTORY]'))
		assert.ok(history.includes('Goal: continuous 20-chapter evolution'))
		for (let n = 1; n <= 20; n += 1) {
			assert.ok(history.includes(`Ch.${n} `), `history missing Ch.${n}`)
		}
		assert.ok(estimateTokens(history) <= PLAN_LIMITS.historyMaxTokens, `history tokens ${estimateTokens(history)} <= ${PLAN_LIMITS.historyMaxTokens}`)
	})

	it('bounds focus block under a tiny maxTokens budget', () => {
		const plan = applyTaskPlanOp(null, parseOp({
			op: 'init',
			goal: 'G'.repeat(200),
			chapters: [
				{
					title: 'c'.repeat(80),
					subtasks: Array.from({ length: 12 }, (_, i) => ({ title: `Subtask ${i} ` + 's'.repeat(60), status: i === 0 ? 'active' : 'done', outcome: 'outcome '.repeat(20) })),
				},
			],
		})).plan
		const tiny = renderPlanFocusBlock(plan, { maxTokens: 40 })
		assert.ok(estimateTokens(tiny) <= 40)
		assert.ok(tiny.startsWith('[TASK PLAN FOCUS]'))
	})

	it('previews upcoming chapters with remaining count', () => {
		const plan = applyTaskPlanOp(null, parseOp({
			op: 'init',
			goal: 'g',
			chapters: Array.from({ length: 6 }, (_, i) => ({ title: `Chapter ${i + 1}`, subtasks: [`S${i + 1}`] })),
		})).plan
		const focus = renderPlanFocusBlock(plan, { upcomingChapters: 1 })
		assert.ok(focus.includes('Active: Ch.1 Chapter 1 [active]'))
		assert.ok(focus.includes('Next: Ch.2 Chapter 2 (1 subtasks)'))
		assert.ok(focus.includes('Upcoming: +4 more chapters'), `remaining count missing:\n${focus}`)
	})
})
