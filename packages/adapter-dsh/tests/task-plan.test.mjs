import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { AttentionOrchestrator } from '@core-attention/runtime'
import { createUpdateTaskPlanDefinition } from '../dist/task-plan-tool.js'
import { buildSemanticGroundingText, prefixSemanticLabel, semanticLabel } from '../dist/semantic-summary.js'

function makeSession(id = 'tool-session') {
	return {
		id,
		seq: 0,
		surface: { nodes: [] },
		eventAt() {
			return null
		},
		deriveEventMessage() {
			return null
		},
		append() {},
	}
}

describe('@core-attention/dsh update_task_plan tool definition', () => {
	it('exposes the expected schema, execution result, and presentCall title', async () => {
		const debug = []
		const orchestrator = new AttentionOrchestrator({ config: {} })
		const definition = createUpdateTaskPlanDefinition(orchestrator, { onDebug: (event) => debug.push(event) })
		assert.equal(definition.name, 'update_task_plan')
		assert.equal(definition.parameters.goal.required, true)
		assert.equal(definition.parameters.chapters.type, 'array')
		const subtasks = definition.parameters.chapters.items.properties.subtasks
		assert.equal(subtasks.type, 'array')
		assert.deepEqual(subtasks.items.properties.status.enum, ['pending', 'active', 'done'])
		assert.equal(definition.output.schema.properties.updated.required, true)
		assert.equal(typeof definition.output.render, 'function')
		assert.equal(typeof definition.presentCall, 'function')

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
		assert.equal(result.error, undefined)
		assert.ok(result.tokens > 0)
		assert.equal(result.chapters, 1)
		assert.equal(result.subtasks, 2)

		const rendered = definition.output.render({}, result)
		assert.ok(rendered[0].text.includes('Task plan updated'))
		assert.ok(rendered[0].text.includes('1 chapters, 2 subtasks'))

		assert.equal(definition.presentCall({ chapters: [{}, {}] }).title, 'Update task plan (2 chapters)')
		assert.equal(definition.presentCall({ chapters: [{}] }).title, 'Update task plan (1 chapter)')
		assert.equal(definition.presentCall({}).title, 'Update task plan (0 chapters)')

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

		assert.equal(debug.length, 1)
		assert.equal(debug[0].ok, false)
		assert.ok(debug[0].error.length > 0)
		assert.equal(typeof debug[0].durationMs, 'number')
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
