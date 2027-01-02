import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { AttentionOrchestrator } from '@core-attention/runtime'
import { createUpdateTaskPlanDefinition } from '../dist/task-plan-tool.js'
import { buildSemanticGroundingText, prefixSemanticLabel, semanticLabel } from '../dist/semantic-summary.js'

function makeSession(id = 'tool-session') {
	const events = []
	return {
		id,
		get seq() {
			return events.length
		},
		events,
		surface: { nodes: [] },
		eventAt(seq) {
			return events[seq] ?? null
		},
		deriveEventMessage() {
			return null
		},
		/** Simulate DSH appending the assistant/message carrying the tool/call BEFORE execute() runs. */
		appendPlanCall(callId, payload) {
			const seq = events.length
			events.push({
				type: 'tool/call',
				data: { name: 'update_task_plan', arguments: JSON.stringify(payload), callId },
			})
			return seq
		},
		appendPlanResult(callId, text = 'ok') {
			const seq = events.length
			events.push({
				type: 'tool/result',
				data: { name: 'update_task_plan', message: { content: [{ type: 'text', text }], source: { callId } } },
			})
			return seq
		},
		appendText(text) {
			const seq = events.length
			events.push({ type: 'assistant/message', data: { content: [{ type: 'text', text }] } })
			return seq
		},
		append() {},
	}
}

describe('@core-attention/dsh update_task_plan tool definition', () => {
	it('exposes the incremental schema, description, render, and presentCall', async () => {
		const debug = []
		const orchestrator = new AttentionOrchestrator({ config: {} })
		const definition = createUpdateTaskPlanDefinition(orchestrator, { onDebug: (event) => debug.push(event) })
		assert.equal(definition.name, 'update_task_plan')
		assert.ok(definition.description.includes('op: "init"'))
		assert.ok(definition.description.includes('op: "advance"'))
		assert.ok(definition.description.includes('op: "add_chapter"'))
		assert.ok(definition.description.includes('op: "revise"'))
		assert.ok(definition.description.includes('op: "history"'))
		assert.ok(definition.description.includes('[TASK PLAN FOCUS]'))
		assert.ok(definition.description.includes('0%'))

		// Schema: op enum; goal/chapters are optional (only required for init/replace).
		assert.equal(definition.parameters.goal.required, undefined)
		assert.equal(definition.parameters.chapters.required, undefined)
		assert.deepEqual(definition.parameters.op.enum, [
			'init',
			'advance',
			'add_chapter',
			'revise',
			'history',
			'replace',
		])
		assert.equal(definition.parameters.chapters.type, 'array')
		const subtasks = definition.parameters.chapters.items.properties.subtasks
		assert.equal(subtasks.type, 'array')
		assert.ok(subtasks.items)
		assert.equal(definition.parameters.outcome.type, 'string')
		assert.equal(definition.parameters.title.type, 'string')
		assert.equal(definition.parameters.subtasks.type, 'array')
		assert.equal(definition.parameters.activate.type, 'boolean')
		assert.equal(definition.parameters.chapter.type, 'number')

		const outProps = definition.output.schema.properties
		assert.equal(outProps.updated.required, true)
		assert.equal(outProps.tokens.required, true)
		assert.equal(outProps.chapters.required, true)
		assert.equal(outProps.subtasks.required, true)
		assert.equal(outProps.op.type, 'string')
		assert.equal(outProps.focusBlock.type, 'string')
		assert.equal(outProps.historyBlock.type, 'string')
		assert.equal(typeof definition.output.render, 'function')
		assert.equal(typeof definition.presentCall, 'function')

		// presentCall crisp short titles for each incremental op.
		assert.equal(definition.presentCall({ op: 'init' }).title, 'Init task plan')
		assert.equal(definition.presentCall({ op: 'advance' }).title, 'Advance task plan')
		assert.equal(definition.presentCall({ op: 'add_chapter' }).title, 'Add plan chapter')
		assert.equal(definition.presentCall({ op: 'revise' }).title, 'Revise task plan')
		assert.equal(definition.presentCall({ op: 'history' }).title, 'Inspect task plan history')
		assert.equal(definition.presentCall({ op: 'replace' }).title, 'Update task plan')
		assert.equal(definition.presentCall({ chapters: [{}, {}] }).title, 'Update task plan')

		// Legacy full replace still works (no op, goal + chapters).
		const session = makeSession()
		const result = await definition.execute(
			{
				goal: 'ship feature',
				chapters: [
					{
						title: 'Ch1',
						subtasks: [
							{ title: 'S1', status: 'done', outcome: 'o1' },
							{ title: 'S2', status: 'active' },
						],
					},
				],
			},
			{ agent: { session } },
		)
		assert.equal(result.updated, true)
		assert.equal(result.op, 'replace')
		assert.equal(result.error, undefined)
		assert.ok(result.tokens > 0)
		assert.equal(result.chapters, 1)
		assert.equal(result.subtasks, 2)
		assert.ok(result.focusBlock.includes('[TASK PLAN FOCUS]'))

		const rendered = definition.output.render({}, result)
		assert.equal(rendered[0].text, result.focusBlock)

		assert.equal(debug.length, 1)
		assert.equal(debug[0].name, 'update_task_plan')
		assert.equal(debug[0].ok, true)
		assert.equal(debug[0].tokens, result.tokens)
		assert.equal(debug[0].chapters, 1)
		assert.equal(debug[0].subtasks, 2)
		const serialized = JSON.stringify(debug)
		assert.equal(serialized.includes('ship feature'), false, 'debug events do not echo plan content')
		assert.equal(serialized.includes('o1'), false)
	})

	it('runs the incremental init → advance → add_chapter → revise → history workflow and renders tail blocks', async () => {
		const orchestrator = new AttentionOrchestrator({ config: {} })
		const definition = createUpdateTaskPlanDefinition(orchestrator)
		const session = makeSession('incremental-session')
		const exec = (callId) => ({ agent: { session }, toolCallId: callId })

		// init: subtasks can be short strings; auto-activates Ch.1 subtask 1.
		const initArgs = {
			op: 'init',
			goal: 'ship v0.5.0',
			chapters: [
				{ title: 'Ch1', subtasks: ['S1', 'S2'] },
				{ title: 'Ch2', subtasks: ['S3'] },
			],
		}
		session.appendPlanCall('c-init', initArgs)
		const initRes = await definition.execute(initArgs, exec('c-init'))
		session.appendPlanResult('c-init')
		assert.equal(initRes.updated, true)
		assert.equal(initRes.op, 'init')
		assert.equal(initRes.chapters, 2)
		assert.equal(initRes.subtasks, 3)
		assert.ok(initRes.focusBlock.includes('[TASK PLAN FOCUS]'))
		assert.ok(initRes.focusBlock.includes('Active: Ch.1 Ch1'))
		assert.ok(initRes.focusBlock.includes('[active] S1 <-- focus'))
		assert.equal(definition.output.render({}, initRes)[0].text, initRes.focusBlock)

		// advance: the in-flight tool/call is already appended to the session (anti-double-advance).
		session.appendText('work s1')
		const adv1Args = { op: 'advance', outcome: 'S1 done' }
		session.appendPlanCall('c-adv-1', adv1Args)
		const adv1 = await definition.execute(adv1Args, exec('c-adv-1'))
		session.appendPlanResult('c-adv-1')
		assert.equal(adv1.updated, true)
		assert.equal(adv1.op, 'advance')
		assert.ok(adv1.focusBlock.includes('- [done] S1 — S1 done'))
		assert.ok(adv1.focusBlock.includes('- [active] S2 <-- focus'), 'S2 is active, not double-advanced')

		// A second advance finishes S2 and completes Ch1 -> Ch2 S3 becomes active.
		session.appendText('work s2')
		const adv2Args = { op: 'advance', outcome: 'S2 done' }
		session.appendPlanCall('c-adv-2', adv2Args)
		const adv2 = await definition.execute(adv2Args, exec('c-adv-2'))
		session.appendPlanResult('c-adv-2')
		assert.ok(adv2.focusBlock.includes('Recent: [done] Ch.1 Ch1 — S1 done | S2 done'))
		assert.ok(adv2.focusBlock.includes('Active: Ch.2 Ch2'))
		assert.ok(adv2.focusBlock.includes('[active] S3 <-- focus'))

		// add_chapter: append newly discovered phase (appends without switching focus by default).
		session.appendText('discovered phase 3')
		const addArgs = {
			op: 'add_chapter',
			title: 'Ch3',
			subtasks: [{ title: 'S4', status: 'pending' }, { title: 'S5', status: 'pending' }],
		}
		session.appendPlanCall('c-add', addArgs)
		const added = await definition.execute(addArgs, exec('c-add'))
		session.appendPlanResult('c-add')
		assert.equal(added.updated, true)
		assert.equal(added.op, 'add_chapter')
		assert.equal(added.chapters, 3)
		assert.equal(added.subtasks, 5)

		// revise: adjust an upcoming chapter by 1-based index.
		const revArgs = { op: 'revise', chapter: 3, title: 'Ch3 (revised)', subtasks: [{ title: 'S4', status: 'pending' }] }
		session.appendPlanCall('c-rev', revArgs)
		const revised = await definition.execute(revArgs, exec('c-rev'))
		session.appendPlanResult('c-rev')
		assert.equal(revised.updated, true)
		assert.equal(revised.op, 'revise')
		assert.equal(revised.chapters, 3)
		assert.equal(revised.subtasks, 4)

		// history: full one-line chapter directory, non-mutating.
		const histArgs = { op: 'history' }
		session.appendPlanCall('c-hist', histArgs)
		const hist = await definition.execute(histArgs, exec('c-hist'))
		session.appendPlanResult('c-hist')
		assert.equal(hist.updated, false, 'history does not mutate the plan')
		assert.equal(hist.op, 'history')
		assert.ok(hist.historyBlock.includes('[TASK PLAN HISTORY]'))
		assert.ok(hist.historyBlock.includes('Ch.3 [pending] Ch3 (revised)'))
		const histRendered = definition.output.render({}, hist)
		assert.equal(histRendered[0].text, hist.historyBlock, 'history render prefers historyBlock')
	})

	it('returns a structured validation error without mutating the session', async () => {
		const debug = []
		const orchestrator = new AttentionOrchestrator({ config: {} })
		const definition = createUpdateTaskPlanDefinition(orchestrator, { onDebug: (event) => debug.push(event) })
		const session = makeSession()

		const result = await definition.execute(
			{
				goal: 'ship feature',
				chapters: [
					{ title: 'Ch1', subtasks: [{ title: 'S1', status: 'active' }] },
					{ title: 'Ch2', subtasks: [{ title: 'S2', status: 'active' }] },
				],
			},
			{ agent: { session } },
		)
		assert.equal(result.updated, false)
		assert.equal(result.tokens, 0)
		assert.equal(result.chapters, 0)
		assert.equal(result.subtasks, 0)
		assert.match(result.error, /one subtask may be active/i)
		const rendered = definition.output.render({}, result)
		assert.ok(rendered[0].text.includes('NOT updated'))
		assert.ok(rendered[0].text.includes(result.error))

		// advance with no active plan returns an op-tagged structured error.
		const noPlan = await definition.execute({ op: 'advance', outcome: 'x' }, { agent: { session: makeSession('empty') } })
		assert.equal(noPlan.updated, false)
		assert.equal(noPlan.op, 'advance')
		assert.match(noPlan.error, /no active task plan/i)

		assert.equal(debug.length, 2)
		assert.equal(debug[0].ok, false)
		assert.ok(debug[0].error.length > 0)
		assert.equal(typeof debug[0].durationMs, 'number')
	})

	it('op="replace" without goal inherits the active plan goal, and fails cleanly without a plan', async () => {
		const orchestrator = new AttentionOrchestrator({ config: {} })
		const definition = createUpdateTaskPlanDefinition(orchestrator)
		const session = makeSession('replace-inherit-session')
		const exec = (callId) => ({ agent: { session }, toolCallId: callId })

		// No active plan: replace without goal fails cleanly.
		const noPlanArgs = {
			op: 'replace',
			chapters: [{ title: 'Ch1', subtasks: [{ title: 'S1', status: 'active' }] }],
		}
		session.appendPlanCall('c-replace-empty', noPlanArgs)
		const noPlan = await definition.execute(noPlanArgs, exec('c-replace-empty'))
		session.appendPlanResult('c-replace-empty')
		assert.equal(noPlan.updated, false)
		assert.equal(noPlan.op, 'replace')
		assert.match(noPlan.error, /goal must be a non-empty string/)

		// Establish an active plan via init.
		const initArgs = {
			op: 'init',
			goal: 'ship v0.5.2',
			chapters: [{ title: 'Ch1', subtasks: ['S1', 'S2'] }],
		}
		session.appendPlanCall('c-init', initArgs)
		const initRes = await definition.execute(initArgs, exec('c-init'))
		session.appendPlanResult('c-init')
		assert.equal(initRes.updated, true)
		assert.ok(initRes.focusBlock.includes('Goal: ship v0.5.2'))

		// Replace without goal inherits the current goal.
		const replaceArgs = {
			op: 'replace',
			chapters: [{ title: 'Ch2', subtasks: [{ title: 'S3', status: 'active' }] }],
		}
		session.appendPlanCall('c-replace', replaceArgs)
		const replaced = await definition.execute(replaceArgs, exec('c-replace'))
		session.appendPlanResult('c-replace')
		assert.equal(replaced.updated, true)
		assert.equal(replaced.op, 'replace')
		assert.equal(replaced.error, undefined)
		assert.ok(replaced.focusBlock.includes('[TASK PLAN FOCUS]'))
		assert.ok(replaced.focusBlock.includes('Goal: ship v0.5.2'))
		assert.ok(replaced.focusBlock.includes('Active: Ch.1 Ch2'))

		// Replace WITH a new goal still updates it.
		const newGoalArgs = {
			op: 'replace',
			goal: 'new goal',
			chapters: [{ title: 'Ch3', subtasks: [{ title: 'S4', status: 'active' }] }],
		}
		session.appendPlanCall('c-replace-goal', newGoalArgs)
		const newGoal = await definition.execute(newGoalArgs, exec('c-replace-goal'))
		session.appendPlanResult('c-replace-goal')
		assert.equal(newGoal.updated, true)
		assert.ok(newGoal.focusBlock.includes('Goal: new goal'))
	})

	it('declares only DSH-tools-supported JSON schema constructs (no type:"union")', () => {
		const orchestrator = new AttentionOrchestrator({ config: {} })
		const definition = createUpdateTaskPlanDefinition(orchestrator)
		const ALLOWED_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'null', 'array', 'object', 'json'])

		const validateNode = (node, path, allowRequired = false) => {
			assert.ok(node && typeof node === 'object' && !Array.isArray(node), `${path} must be an object`)
			if (!allowRequired) {
				assert.equal(Object.hasOwn(node, 'required'), false, `${path} cannot set required outside property map`)
			}
			if (Object.hasOwn(node, 'oneOf')) {
				assert.equal(Object.hasOwn(node, 'type'), false, `${path} cannot declare both type and oneOf`)
				assert.ok(Array.isArray(node.oneOf) && node.oneOf.length >= 2, `${path}.oneOf must have >= 2 branches`)
				node.oneOf.forEach((branch, idx) => validateNode(branch, `${path}.oneOf[${idx}]`, false))
				return
			}
			assert.ok(ALLOWED_TYPES.has(node.type), `${path}.type (${String(node.type)}) is not supported by @deepseek-ai/dsh-tools`)
			if (node.type === 'object') {
				assert.equal(typeof node.additionalProperties, 'boolean', `${path}.additionalProperties must be boolean`)
				if (node.properties) {
					for (const [k, prop] of Object.entries(node.properties)) {
						validateNode(prop, `${path}.properties.${k}`, true)
					}
				}
			} else if (node.type === 'array' && node.items) {
				validateNode(node.items, `${path}.items`, false)
			}
		}

		for (const [k, prop] of Object.entries(definition.parameters)) {
			validateNode(prop, `parameters.${k}`, true)
		}
		validateNode(definition.output.schema, 'output.schema', false)
	})

	it('requires an active session for execution', async () => {
		const orchestrator = new AttentionOrchestrator({ config: {} })
		const definition = createUpdateTaskPlanDefinition(orchestrator)
		await assert.rejects(
			() =>
				definition.execute(
					{
						goal: 'g',
						chapters: [{ title: 'Ch', subtasks: [{ title: 'S', status: 'pending' }] }],
					},
					{},
				),
			/requires an active session/,
		)
	})
})

describe('@core-attention/dsh semantic summary anchoring', () => {
	it('builds exact chapter/section labels and grounding instructions', () => {
		const chapter = { kind: 'chapter', chapterIndex: 0, title: 'Implement', outcome: 'shipped API' }
		const section = {
			kind: 'section',
			chapterIndex: 1,
			subtaskIndex: 0,
			title: 'Tests',
			outcome: 'all green',
		}
		assert.equal(semanticLabel(chapter), '[CHAPTER Implement]')
		assert.equal(semanticLabel(section), '[SECTION Tests]')
		assert.equal(semanticLabel(null), '')

		const grounding = buildSemanticGroundingText(section)
		assert.ok(grounding.includes('[SEMANTIC BOUNDARY'))
		assert.ok(grounding.includes('section: Tests'))
		assert.ok(grounding.includes('Outcome: all green'))
		assert.ok(grounding.includes('[SECTION Tests]'))
		assert.ok(grounding.includes('Preserve'))

		const noOutcome = buildSemanticGroundingText({ kind: 'chapter', chapterIndex: 0, title: 'A' })
		assert.ok(noOutcome.includes('Outcome: (none recorded)'))

		assert.equal(prefixSemanticLabel('summary body', section), '[SECTION Tests]\nsummary body')
		assert.equal(prefixSemanticLabel('[SECTION Tests]\nsummary body', section), '[SECTION Tests]\nsummary body')
		assert.equal(prefixSemanticLabel('is a [SECTION Tests] summary', section), 'is a [SECTION Tests] summary')
		assert.equal(prefixSemanticLabel('summary body', undefined), 'summary body')
	})
})
