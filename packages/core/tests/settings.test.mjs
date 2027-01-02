/**
 * Unit tests for centralized settings resolution (`lib/core/settings.js`).
 *
 * The module is Harness-free and pure, so every case runs with plain
 * `node --test` by injecting a synthetic environment object. The pins here
 * cover the precedence contract (explicit config > env > preset > default),
 * the built-in defaults the engine previously read inline, invalid-value
 * handling, budget reconciliation, and input immutability.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { resolvePlan, windowCap } from '../dist/index.js'
import {
	BUDGET_PRESETS,
	DEFAULT_DEBUG_EVENTS,
	DEFAULT_PRESET,
	ENV,
	PRESETS,
	parseEnv,
	resolveBudget,
	resolveEffectiveWindow,
	resolveEmbeddingApiKey,
	resolveSettings,
} from '../dist/index.js'

const ULTRA_CAP = 245760 // ultra: 8192 + 24576 + 24576 + 24576 + 163840
const DEFAULT_CAP = ULTRA_CAP
const TIGHT_CAP = 45056 // tight: 2048 + 4096 + 6144 + 0 + 32768
const FUSION_CAP = 90112 // fusion: 4096 + 8192 + 12288 + 0 + 65536
const LONG_CAP = 163840 // long: 8192 + 16384 + 16384 + 16384 + 106496

const EXPECTED_PRESET_WINDOWS = {
	tight: { coreMemory: 2048, heavy: 4096, mid: 6144, light: 0, work: 32768 },
	fusion: { coreMemory: 4096, heavy: 8192, mid: 12288, light: 0, work: 65536 },
	long: { coreMemory: 8192, heavy: 16384, mid: 16384, light: 16384, work: 106496 },
	ultra: { coreMemory: 8192, heavy: 24576, mid: 24576, light: 24576, work: 163840 },
}

const EXPECTED_PRESET_FLOORS = {
	tight: { growthFloorTokens: 4096, retainTailTokens: 6144 },
	fusion: { growthFloorTokens: 8192, retainTailTokens: 8192 },
	long: { growthFloorTokens: 12288, retainTailTokens: 12288 },
	ultra: { growthFloorTokens: 16384, retainTailTokens: 16384 },
}

// ------------------------------------------------------------------ defaults

test('defaults resolve to the ultra profile with progressive 3-tier LOD and preset guard floors', () => {
	const settings = resolveSettings({}, {})
	const expectedPlan = resolvePlan({ window: EXPECTED_PRESET_WINDOWS.ultra })

	assert.equal(settings.preset, 'ultra')
	assert.equal(settings.observeOnly, false)
	assert.equal(settings.windowOverridden, false)
	for (const key of ['coreMemory', 'heavy', 'mid', 'light', 'work', 'triggerRatio', 'maxTransitionsPerCall', 'minStepsBetweenTransitions', 'maxTransitionsPerTurn', 'minShrinkRatio', 'auto', 'localFold', 'lightLogFraction', 'lightLocalCapTokens', 'localShrinkRatio', 'minViableShadowTokens', 'mergeFloorTokens', 'allowHeavySelfMerge']) {
		assert.equal(settings.plan[key], expectedPlan[key], `plan.${key} matches the ultra plan`)
	}
	assert.equal(settings.plan.growthFloorTokens, 16384)
	assert.deepEqual(settings.plan.guards, {
		minPrefixTokens: 0,
		retainTailTokens: 16384,
		stopLineTokens: 0,
		protectReasoningPrefix: true,
	})
	assert.deepEqual(settings.plan.offload, { enabled: false, thresholdTokens: 12000 })
	assert.deepEqual(settings.guards, {
		minPrefixTokens: 0,
		retainTailTokens: 16384,
		stopLineTokens: 0,
		protectReasoningPrefix: true,
	})
	assert.deepEqual(settings.offload, {
		enabled: false,
		thresholdTokens: 12000,
		errorThresholdTokens: 8000,
		hardCharLimit: 200000,
	})
	assert.deepEqual(settings.recall, {
		enabled: true,
		topK: 8,
		injectTopK: 3,
		maxBlockTokens: 1024,
		salienceWeight: undefined,
		halfLifeSeqs: undefined,
		embedding: {
			enabled: false,
			baseURL: '',
			model: '',
			apiKeyEnv: '',
			apiKey: '',
			dimensions: 0,
			timeoutMs: 5000,
			vectorWeight: 0.6,
			rrfK: 60,
		},
	})
	assert.deepEqual(settings.ledger, { enabled: true, path: '', maxBytes: 0, rotateKeep: 3 })
	assert.deepEqual(settings.storage, { maxBytes: 0, rotateKeep: 3 })
	assert.deepEqual(settings.debug, {
		enabled: false,
		level: 'summary',
		events: [...DEFAULT_DEBUG_EVENTS],
		includeContent: false,
		maxPreviewChars: 200,
		path: '',
		maxBytes: 8388608,
		rotateKeep: 2,
	})
	assert.deepEqual(settings.update, { channel: 'latest', autoCheck: true, registry: '' })
	assert.deepEqual(settings.ui, { showStatusPill: true, settingsMode: 'simple' })
	assert.equal(settings.sessionScope, 'all')
	assert.deepEqual(settings.disabledWorkspaces, [])
	assert.deepEqual(settings.budget, {
		maxTokens: DEFAULT_CAP,
		headroomTokens: DEFAULT_CAP,
		thresholdRatio: undefined,
		explicit: { maxTokens: false, headroomTokens: false, thresholdRatio: false },
	})
	assert.equal(settings.budgetReconciled, true)
	assert.deepEqual(settings.warnings, [])
})

test('exported constants are frozen and named as documented', () => {
	assert.equal(DEFAULT_PRESET, 'ultra')
	assert.deepEqual(BUDGET_PRESETS, ['tight', 'fusion', 'long', 'ultra'])
	assert.deepEqual(DEFAULT_DEBUG_EVENTS, [
		'window',
		'decision',
		'transition',
		'offload',
		'recall',
		'embedding',
		'tools',
		'errors',
		'config',
	])
	assert.ok(Object.isFrozen(PRESETS))
	for (const name of ['tight', 'fusion', 'long', 'ultra']) {
		assert.ok(Object.isFrozen(PRESETS[name]), `${name} preset is frozen`)
		assert.ok(Object.isFrozen(PRESETS[name].window), `${name} preset window is frozen`)
		assert.ok(Object.isFrozen(PRESETS[name].guards), `${name} preset guards are frozen`)
		assert.deepEqual(PRESETS[name], {
			window: EXPECTED_PRESET_WINDOWS[name],
			growthFloorTokens: EXPECTED_PRESET_FLOORS[name].growthFloorTokens,
			guards: { retainTailTokens: EXPECTED_PRESET_FLOORS[name].retainTailTokens },
		})
	}
	assert.ok(Object.isFrozen(PRESETS.observe))
	assert.deepEqual(PRESETS.observe, { observeOnly: true })
	assert.ok(Object.isFrozen(ENV))
	for (const name of Object.values(ENV)) assert.equal(typeof name, 'string')
	assert.equal(ENV.preset, 'CORE_ATTENTION_PRESET')
	assert.equal(ENV.offloadThreshold, 'CORE_ATTENTION_OFFLOAD_THRESHOLD')
	assert.equal(ENV.debugEnabled, 'CORE_ATTENTION_DEBUG')
	assert.equal(ENV.debugLevel, 'CORE_ATTENTION_DEBUG_LEVEL')
	assert.equal(ENV.debugPath, 'CORE_ATTENTION_DEBUG_PATH')
	assert.equal(ENV.debugIncludeContent, 'CORE_ATTENTION_DEBUG_INCLUDE_CONTENT')
	assert.equal(ENV.debugMaxBytes, 'CORE_ATTENTION_DEBUG_MAX_BYTES')
	assert.equal(ENV.debugRotateKeep, 'CORE_ATTENTION_DEBUG_ROTATE_KEEP')
	assert.equal(ENV.updateChannel, 'CORE_ATTENTION_UPDATE_CHANNEL')
	assert.equal(ENV.updateAutoCheck, 'CORE_ATTENTION_UPDATE_AUTO_CHECK')
	assert.equal(ENV.uiShowStatusPill, 'CORE_ATTENTION_UI_SHOW_STATUS_PILL')
	assert.equal(ENV.uiSettingsMode, 'CORE_ATTENTION_UI_SETTINGS_MODE')
})

// --------------------------------------------------------------- precedence

test('explicit config wins over environment', () => {
	const settings = resolveSettings(
		{ window: { work: 12345 }, recall: { topK: 12 }, observeOnly: true, sessionScope: 'all' },
		{
			CORE_ATTENTION_WORK: '9999',
			CORE_ATTENTION_RECALL_TOP_K: '5',
			CORE_ATTENTION_OBSERVE_ONLY: 'false',
			CORE_ATTENTION_SESSION_SCOPE: 'subagent',
		},
	)
	assert.equal(settings.plan.work, 12345)
	assert.equal(settings.recall.topK, 12)
	assert.equal(settings.observeOnly, true)
	assert.equal(settings.sessionScope, 'all')
	assert.deepEqual(settings.warnings, [])
})

test('environment wins over preset', () => {
	const observe = resolveSettings({ preset: 'observe' }, { CORE_ATTENTION_OBSERVE_ONLY: 'false' })
	assert.equal(observe.preset, 'ultra')
	assert.equal(observe.observeOnly, false)

	const tight = resolveSettings({ preset: 'tight' }, { CORE_ATTENTION_WORK: '80000' })
	assert.equal(tight.plan.work, 80000, 'env work overrides the tight preset work')

	const chosen = resolveSettings({ preset: 'tight' }, { CORE_ATTENTION_PRESET: 'observe' })
	assert.equal(chosen.preset, 'tight', 'explicit preset wins over env preset')
	assert.equal(chosen.observeOnly, false)
})

test('preset observe sets observeOnly and normalizes to ultra; explicit false still wins', () => {
	const legacy = resolveSettings({ preset: 'observe' }, {})
	assert.equal(legacy.preset, 'ultra')
	assert.equal(legacy.observeOnly, true)
	assert.equal(windowCap(legacy.plan), DEFAULT_CAP)
	assert.equal(resolveSettings({ preset: 'observe', observeOnly: false }, {}).observeOnly, false)
	assert.equal(resolveSettings({ preset: 'observe', observeOnly: false }, { CORE_ATTENTION_OBSERVE_ONLY: 'true' }).observeOnly, false)
	const fromEnv = resolveSettings({}, { CORE_ATTENTION_PRESET: 'observe' })
	assert.equal(fromEnv.preset, 'ultra')
	assert.equal(fromEnv.observeOnly, true)
})

test('preset tight is a full 45K profile', () => {
	const settings = resolveSettings({ preset: 'tight' }, {})
	assert.equal(settings.preset, 'tight')
	assert.equal(settings.plan.work, 32768)
	assert.equal(settings.plan.mid, 6144)
	assert.equal(settings.plan.heavy, 4096)
	assert.equal(settings.plan.coreMemory, 2048)
	assert.equal(settings.plan.light, 0)
	assert.equal(settings.plan.growthFloorTokens, 4096)
	assert.equal(settings.guards.retainTailTokens, 6144)
	assert.equal(windowCap(settings.plan), TIGHT_CAP)
	assert.equal(settings.budget.maxTokens, TIGHT_CAP)
	assert.equal(settings.budget.headroomTokens, TIGHT_CAP)
	assert.equal(settings.budgetReconciled, true)
	assert.equal(settings.windowOverridden, false)
})

test('all four budget presets carry complete window profiles, caps, and guard floors', () => {
	const cases = [
		['tight', TIGHT_CAP],
		['fusion', FUSION_CAP],
		['long', LONG_CAP],
		['ultra', ULTRA_CAP],
	]
	for (const [preset, cap] of cases) {
		const settings = resolveSettings({ preset }, {})
		assert.equal(settings.preset, preset)
		assert.deepEqual(
			{
				coreMemory: settings.plan.coreMemory,
				heavy: settings.plan.heavy,
				mid: settings.plan.mid,
				light: settings.plan.light,
				work: settings.plan.work,
			},
			EXPECTED_PRESET_WINDOWS[preset],
			`${preset} window profile`,
		)
		assert.equal(settings.plan.growthFloorTokens, EXPECTED_PRESET_FLOORS[preset].growthFloorTokens)
		assert.equal(settings.guards.retainTailTokens, EXPECTED_PRESET_FLOORS[preset].retainTailTokens)
		assert.equal(windowCap(settings.plan), cap, `${preset} cap`)
		assert.equal(settings.budget.maxTokens, cap)
		assert.equal(settings.budget.headroomTokens, cap)
		assert.equal(settings.windowOverridden, false)
	}
})

test('explicit config and env guard/growth overrides beat preset floors', () => {
	const explicit = resolveSettings(
		{ preset: 'ultra', growthFloorTokens: 2048, guards: { retainTailTokens: 1024 } },
		{},
	)
	assert.equal(explicit.plan.growthFloorTokens, 2048)
	assert.equal(explicit.guards.retainTailTokens, 1024)

	const fromEnv = resolveSettings(
		{ preset: 'fusion' },
		{ CORE_ATTENTION_GUARDS_RETAIN_TAIL: '2048' },
	)
	assert.equal(fromEnv.guards.retainTailTokens, 2048)

	const envGrowth = resolveSettings(
		{ preset: 'tight' },
		{ growthFloorTokens: '999' },
	)
	// env can supply top-level growthFloorTokens through parseEnv? No dedicated env var;
	// verify explicit config wins over env guards instead.
	assert.equal(envGrowth.plan.growthFloorTokens, 4096)
})

test('explicit window fields override the preset and mark windowOverridden', () => {
	const explicit = resolveSettings({ preset: 'tight', window: { work: 40000 } }, {})
	assert.equal(explicit.plan.work, 40000)
	assert.equal(explicit.plan.heavy, 4096)
	assert.equal(explicit.windowOverridden, true)
	assert.equal(explicit.budget.maxTokens, windowCap(explicit.plan))

	const fromEnv = resolveSettings({ preset: 'fusion' }, { CORE_ATTENTION_WORK: '70000' })
	assert.equal(fromEnv.plan.work, 70000)
	assert.equal(fromEnv.windowOverridden, true)

	const invalidOnly = resolveSettings({ preset: 'fusion', window: { work: -5 } }, {})
	assert.equal(invalidOnly.plan.work, 65536)
	assert.equal(invalidOnly.windowOverridden, false)
})

test('deep merge keeps explicit nested fields and fills only missing ones', () => {
	// Preset supplies window.work; explicit supplies window.heavy.
	const presetPlusPartial = resolveSettings({ preset: 'tight', window: { heavy: 9000 } }, {})
	assert.equal(presetPlusPartial.plan.work, 32768)
	assert.equal(presetPlusPartial.plan.heavy, 9000)
	assert.equal(presetPlusPartial.plan.mid, 6144)

	// Different nesting levels across layers: env fills recall.enabled,
	// explicit fills recall.topK, defaults supply the rest.
	const recall = resolveSettings(
		{ recall: { topK: 4 } },
		{ CORE_ATTENTION_RECALL_ENABLED: 'false' },
	)
	assert.equal(recall.recall.enabled, false)
	assert.equal(recall.recall.topK, 4)
	assert.equal(recall.recall.injectTopK, 3)

	// Ledger and storage merge independently.
	const ledger = resolveSettings(
		{ ledger: { path: '/tmp/x.jsonl' }, storage: { rotateKeep: 9 } },
		{ CORE_ATTENTION_LEDGER_ENABLED: 'false', CORE_ATTENTION_STORAGE_MAX_BYTES: '2048' },
	)
	assert.equal(ledger.ledger.enabled, false)
	assert.equal(ledger.ledger.path, '/tmp/x.jsonl')
	assert.equal(ledger.ledger.maxBytes, 2048)
	assert.equal(ledger.ledger.rotateKeep, 9)
})

test('unknown preset falls back to the default preset (ultra) with a warning', () => {
	const fromConfig = resolveSettings({ preset: 'nope' }, {})
	assert.equal(fromConfig.preset, 'ultra')
	assert.ok(fromConfig.warnings.some((warning) => warning.includes('nope') && warning.includes('preset')))

	const fromEnv = resolveSettings({}, { CORE_ATTENTION_PRESET: 'turbo' })
	assert.equal(fromEnv.preset, 'ultra')
	assert.ok(fromEnv.warnings.some((warning) => warning.includes('turbo')))
	assert.equal(fromEnv.plan.work, 163840)
	assert.equal(windowCap(fromEnv.plan), DEFAULT_CAP)
})

// -------------------------------------------------------------- env parsing

test('parseEnv parses booleans case-insensitively', () => {
	for (const raw of ['1', 'true', 'TRUE', 'yes', 'Yes', 'on', 'ON']) {
		const parsed = parseEnv({ CORE_ATTENTION_OBSERVE_ONLY: raw })
		assert.equal(parsed.config.observeOnly, true, `${raw} -> true`)
		assert.deepEqual(parsed.warnings, [])
	}
	for (const raw of ['0', 'false', 'FALSE', 'no', 'No', 'off', 'OFF']) {
		const parsed = parseEnv({ CORE_ATTENTION_RECALL_ENABLED: raw })
		assert.equal(parsed.config.recall.enabled, false, `${raw} -> false`)
		assert.deepEqual(parsed.warnings, [])
	}
	// Surrounding whitespace is trimmed.
	assert.equal(parseEnv({ CORE_ATTENTION_AUTO: '  yes  ' }).config.auto, true)

	const invalid = parseEnv({ CORE_ATTENTION_OBSERVE_ONLY: 'maybe' })
	assert.equal(invalid.config.observeOnly, undefined)
	assert.equal(invalid.warnings.length, 1)
	assert.ok(invalid.warnings[0].includes('CORE_ATTENTION_OBSERVE_ONLY'))
})

test('parseEnv parses numbers, trims strings, and rejects invalid values', () => {
	const valid = parseEnv({
		CORE_ATTENTION_WORK: ' 4096 ',
		CORE_ATTENTION_HEAVY: '65536',
		CORE_ATTENTION_RECALL_TOP_K: '3',
		CORE_ATTENTION_LEDGER_PATH: '  /tmp/core-attention.jsonl  ',
		CORE_ATTENTION_SESSION_SCOPE: ' all ',
		CORE_ATTENTION_PRESET: ' tight ',
	})
	assert.deepEqual(valid.warnings, [])
	assert.deepEqual(valid.config, {
		preset: 'tight',
		sessionScope: 'all',
		window: { work: 4096, heavy: 65536 },
		recall: { topK: 3 },
		ledger: { path: '/tmp/core-attention.jsonl' },
	})

	for (const raw of ['abc', '', 'NaN', 'Infinity', '-1', '-0.5']) {
		const parsed = parseEnv({ CORE_ATTENTION_WORK: raw })
		assert.equal(parsed.config.window, undefined, `${JSON.stringify(raw)} is ignored`)
		assert.equal(parsed.warnings.length, 1, `${JSON.stringify(raw)} warns`)
	}

	// Positive-only variables reject 0.
	for (const name of [ENV.recallTopK, ENV.offloadThreshold]) {
		const parsed = parseEnv({ [name]: '0' })
		assert.equal(parsed.warnings.length, 1)
	}
	// Zero is valid for non-negative budgets/guards.
	const zero = parseEnv({
		CORE_ATTENTION_WORK: '0',
		CORE_ATTENTION_GUARDS_MIN_PREFIX: '0',
		CORE_ATTENTION_STORAGE_MAX_BYTES: '0',
	})
	assert.deepEqual(zero.warnings, [])
	assert.equal(zero.config.window.work, 0)
	assert.equal(zero.config.guards.minPrefixTokens, 0)
	assert.equal(zero.config.storage.maxBytes, 0)

	// An empty ledger path is valid (memory-only).
	const emptyPath = parseEnv({ CORE_ATTENTION_LEDGER_PATH: '' })
	assert.deepEqual(emptyPath.warnings, [])
	assert.equal(emptyPath.config.ledger.path, '')

	// Empty preset/sessionScope strings are ignored with a warning.
	for (const name of [ENV.preset, ENV.sessionScope]) {
		const parsed = parseEnv({ [name]: '   ' })
		assert.equal(parsed.warnings.length, 1)
	}
})

test('invalid env values are ignored without poisoning defaults', () => {
	const settings = resolveSettings(
		{},
		{
			CORE_ATTENTION_WORK: 'abc',
			CORE_ATTENTION_RECALL_ENABLED: 'maybe',
			CORE_ATTENTION_RECALL_TOP_K: '-2',
			CORE_ATTENTION_HEAVY: '50000',
		},
	)
	assert.equal(settings.plan.work, 163840, 'invalid work falls back to default')
	assert.equal(settings.plan.heavy, 50000, 'valid sibling env still applies')
	assert.equal(settings.recall.enabled, true)
	assert.equal(settings.recall.topK, 8)
	assert.equal(settings.warnings.length, 3)
	assert.ok(settings.warnings.some((warning) => warning.includes('CORE_ATTENTION_WORK')))
	assert.ok(settings.warnings.some((warning) => warning.includes('CORE_ATTENTION_RECALL_ENABLED')))
	assert.ok(settings.warnings.some((warning) => warning.includes('CORE_ATTENTION_RECALL_TOP_K')))
})

// ------------------------------------------------------------------ budget

test('budget reconciles derived and explicit values', () => {
	const derived = resolveSettings({}, {})
	assert.equal(derived.budget.maxTokens, DEFAULT_CAP)
	assert.equal(derived.budget.headroomTokens, DEFAULT_CAP)
	assert.equal(derived.budget.thresholdRatio, undefined)
	assert.equal(derived.budget.explicit.thresholdRatio, false)
	assert.equal(derived.budgetReconciled, true)

	const maxOnly = resolveSettings({ maxTokens: 50000 }, {})
	assert.equal(maxOnly.budget.maxTokens, 50000)
	assert.equal(maxOnly.budget.headroomTokens, ULTRA_CAP)
	assert.deepEqual(maxOnly.budget.explicit, { maxTokens: true, headroomTokens: false, thresholdRatio: false })
	assert.equal(maxOnly.budgetReconciled, false, 'one layer explicitly disagrees with the other')

	const bothSame = resolveSettings({ maxTokens: 50000, headroomTokens: 50000 }, {})
	assert.equal(bothSame.budget.maxTokens, 50000)
	assert.equal(bothSame.budget.headroomTokens, 50000)
	assert.deepEqual(bothSame.budget.explicit, { maxTokens: true, headroomTokens: true, thresholdRatio: false })
	assert.equal(bothSame.budgetReconciled, true)

	const ratio = resolveSettings({ thresholdRatio: 0.8 }, {})
	assert.equal(ratio.budget.thresholdRatio, 0.8)
	assert.equal(ratio.budget.explicit.thresholdRatio, true)
	assert.equal(ratio.budget.maxTokens, DEFAULT_CAP)
	assert.equal(ratio.budgetReconciled, true)

	// Explicit value equal to the plan cap still counts as reconciled and explicit.
	const equalToCap = resolveSettings({ maxTokens: DEFAULT_CAP }, {})
	assert.equal(equalToCap.budget.maxTokens, DEFAULT_CAP)
	assert.equal(equalToCap.budget.explicit.maxTokens, true)
	assert.equal(equalToCap.budgetReconciled, true)
})

test('invalid explicit budget values fall back to the derived cap', () => {
	const settings = resolveSettings(
		{ maxTokens: 0, headroomTokens: -5, thresholdRatio: 'wide' },
		{},
	)
	assert.equal(settings.budget.maxTokens, DEFAULT_CAP)
	assert.equal(settings.budget.headroomTokens, DEFAULT_CAP)
	assert.equal(settings.budget.thresholdRatio, undefined)
	assert.deepEqual(settings.budget.explicit, { maxTokens: false, headroomTokens: false, thresholdRatio: false })
	assert.equal(settings.budgetReconciled, true)

	const nan = resolveSettings({ maxTokens: Number.NaN, headroomTokens: Number.POSITIVE_INFINITY }, {})
	assert.equal(nan.budget.maxTokens, DEFAULT_CAP)
	assert.equal(nan.budget.headroomTokens, DEFAULT_CAP)
})

test('resolveBudget is pure over an arbitrary plan and config', () => {
	const plan = resolvePlan({ window: { work: 1000 } })
	const cap = windowCap(plan)
	assert.deepEqual(resolveBudget(plan), {
		maxTokens: cap,
		headroomTokens: cap,
		thresholdRatio: undefined,
		explicit: { maxTokens: false, headroomTokens: false, thresholdRatio: false },
	})
	assert.deepEqual(resolveBudget(plan, { maxTokens: 50, headroomTokens: 60, thresholdRatio: 0.5 }), {
		maxTokens: 50,
		headroomTokens: 60,
		thresholdRatio: 0.5,
		explicit: { maxTokens: true, headroomTokens: true, thresholdRatio: true },
	})
})

// ------------------------------------------------------------ session scope

test('sessionScope is validated with all as the fallback', () => {
	assert.equal(resolveSettings({}, {}).sessionScope, 'all')
	assert.equal(resolveSettings({ sessionScope: 'subagent' }, {}).sessionScope, 'subagent')
	assert.equal(resolveSettings({}, { CORE_ATTENTION_SESSION_SCOPE: 'subagent' }).sessionScope, 'subagent')

	const invalidConfig = resolveSettings({ sessionScope: 'every' }, {})
	assert.equal(invalidConfig.sessionScope, 'all')
	assert.ok(invalidConfig.warnings.some((warning) => warning.includes('sessionScope') && warning.includes('every')))

	const invalidEnv = resolveSettings({}, { CORE_ATTENTION_SESSION_SCOPE: 'bogus' })
	assert.equal(invalidEnv.sessionScope, 'all')
	assert.ok(invalidEnv.warnings.some((warning) => warning.includes('sessionScope') && warning.includes('bogus')))
})

// --------------------------------------------------------- recall & ledger

test('recall settings map from config and env with defaults for invalid fields', () => {
	const full = resolveSettings(
		{
			recall: {
				enabled: false,
				topK: 5,
				injectTopK: 2,
				maxBlockTokens: 512,
				salienceWeight: 0,
				halfLifeSeqs: 256,
			},
		},
		{},
	)
	assert.deepEqual(full.recall, {
		enabled: false,
		topK: 5,
		injectTopK: 2,
		maxBlockTokens: 512,
		salienceWeight: 0,
		halfLifeSeqs: 256,
		embedding: {
			enabled: false,
			baseURL: '',
			model: '',
			apiKeyEnv: '',
			apiKey: '',
			dimensions: 0,
			timeoutMs: 5000,
			vectorWeight: 0.6,
			rrfK: 60,
		},
	})

	const invalid = resolveSettings(
		{
			recall: {
				enabled: 'no',
				topK: 0,
				injectTopK: -1,
				maxBlockTokens: Number.NaN,
				salienceWeight: -2,
				halfLifeSeqs: 0,
			},
		},
		{},
	)
	assert.deepEqual(invalid.recall, {
		enabled: true,
		topK: 8,
		injectTopK: 3,
		maxBlockTokens: 1024,
		salienceWeight: undefined,
		halfLifeSeqs: undefined,
		embedding: {
			enabled: false,
			baseURL: '',
			model: '',
			apiKeyEnv: '',
			apiKey: '',
			dimensions: 0,
			timeoutMs: 5000,
			vectorWeight: 0.6,
			rrfK: 60,
		},
	})

	const fromEnv = resolveSettings(
		{},
		{ CORE_ATTENTION_RECALL_ENABLED: 'false', CORE_ATTENTION_RECALL_TOP_K: '5' },
	)
	assert.equal(fromEnv.recall.enabled, false)
	assert.equal(fromEnv.recall.topK, 5)

	const explicit = resolveSettings({ recall: { topK: 11 } }, { CORE_ATTENTION_RECALL_TOP_K: '5' })
	assert.equal(explicit.recall.topK, 11)
})

test('ledger settings map from config, storage fallback, and env', () => {
	const full = resolveSettings(
		{
			ledger: { enabled: false, path: '/tmp/ledger.jsonl', maxBytes: 2048, rotateKeep: 5 },
		},
		{},
	)
	assert.deepEqual(full.ledger, {
		enabled: false,
		path: '/tmp/ledger.jsonl',
		maxBytes: 2048,
		rotateKeep: 5,
	})

	const storage = resolveSettings({ storage: { maxBytes: 1024, rotateKeep: 7 } }, {})
	assert.equal(storage.ledger.maxBytes, 1024)
	assert.equal(storage.ledger.rotateKeep, 7)
	assert.equal(storage.ledger.enabled, true)
	assert.deepEqual(storage.storage, { maxBytes: 1024, rotateKeep: 7 })

	const ledgerWins = resolveSettings(
		{ ledger: { maxBytes: 100, rotateKeep: 2 }, storage: { maxBytes: 1024, rotateKeep: 7 } },
		{},
	)
	assert.equal(ledgerWins.ledger.maxBytes, 100)
	assert.equal(ledgerWins.ledger.rotateKeep, 2)

	const env = resolveSettings(
		{},
		{
			CORE_ATTENTION_LEDGER_ENABLED: 'false',
			CORE_ATTENTION_LEDGER_PATH: '/tmp/env.jsonl',
			CORE_ATTENTION_STORAGE_MAX_BYTES: '4096',
		},
	)
	assert.equal(env.ledger.enabled, false)
	assert.equal(env.ledger.path, '/tmp/env.jsonl')
	assert.equal(env.ledger.maxBytes, 4096)
	assert.equal(env.ledger.rotateKeep, 3)

	const configBeatsEnv = resolveSettings(
		{ storage: { maxBytes: 200 } },
		{ CORE_ATTENTION_STORAGE_MAX_BYTES: '4096' },
	)
	assert.equal(configBeatsEnv.ledger.maxBytes, 200)

	const invalid = resolveSettings({ ledger: { path: 42, maxBytes: -1, rotateKeep: -2 } }, {})
	assert.equal(invalid.ledger.path, '')
	assert.equal(invalid.ledger.maxBytes, 0)
	assert.equal(invalid.ledger.rotateKeep, 3)
})

// ----------------------------------------------------------- guards & offload

test('guards resolve from config and env with 0 defaults', () => {
	const config = resolveSettings(
		{ guards: { minPrefixTokens: 500, retainTailTokens: 1000, stopLineTokens: 350000 } },
		{ CORE_ATTENTION_GUARDS_MIN_PREFIX: '111' },
	)
	assert.deepEqual(config.guards, {
		minPrefixTokens: 500,
		retainTailTokens: 1000,
		stopLineTokens: 350000,
		protectReasoningPrefix: true,
	})
	assert.deepEqual(config.plan.guards, config.guards)

	const env = resolveSettings(
		{},
		{
			CORE_ATTENTION_GUARDS_MIN_PREFIX: '100',
			CORE_ATTENTION_GUARDS_RETAIN_TAIL: '200',
			CORE_ATTENTION_GUARDS_STOP_LINE: '300000',
			CORE_ATTENTION_GUARDS_PROTECT_REASONING: 'false',
		},
	)
	assert.deepEqual(env.guards, {
		minPrefixTokens: 100,
		retainTailTokens: 200,
		stopLineTokens: 300000,
		protectReasoningPrefix: false,
	})
	assert.deepEqual(env.plan.guards, env.guards)

	const zeroExplicit = resolveSettings(
		{ guards: { minPrefixTokens: 0, retainTailTokens: 0, stopLineTokens: 0 } },
		{},
	)
	assert.deepEqual(zeroExplicit.guards, {
		minPrefixTokens: 0,
		retainTailTokens: 0,
		stopLineTokens: 0,
		protectReasoningPrefix: true,
	})

	const invalid = resolveSettings(
		{ guards: { minPrefixTokens: -1, retainTailTokens: Number.NaN } },
		{ CORE_ATTENTION_GUARDS_STOP_LINE: 'oops' },
	)
	assert.deepEqual(invalid.guards, {
		minPrefixTokens: 0,
		retainTailTokens: 0,
		stopLineTokens: 0,
		protectReasoningPrefix: true,
	})
	assert.ok(invalid.warnings.some((warning) => warning.includes('CORE_ATTENTION_GUARDS_STOP_LINE')))
})

test('guards.stopLineTokens below the window cap emits a diagnostic warning without changing behavior', () => {
	const settings = resolveSettings({ preset: 'long', guards: { stopLineTokens: 131072 } }, {})
	assert.equal(settings.guards.stopLineTokens, 131072)
	assert.equal(settings.plan.guards.stopLineTokens, 131072)
	assert.equal(windowCap(settings.plan), LONG_CAP)
	assert.ok(
		settings.warnings.some(
			(warning) => warning.includes('guards.stopLineTokens') && warning.includes(String(LONG_CAP)),
		),
		'warning identifies the stop line and the window cap',
	)

	assert.deepEqual(resolveSettings({ preset: 'long', guards: { stopLineTokens: 0 } }, {}).warnings, [])
	assert.deepEqual(resolveSettings({ preset: 'long', guards: { stopLineTokens: LONG_CAP } }, {}).warnings, [])
	assert.deepEqual(resolveSettings({ preset: 'long', guards: { stopLineTokens: LONG_CAP + 1 } }, {}).warnings, [])

	const fromEnv = resolveSettings({ preset: 'long' }, { CORE_ATTENTION_GUARDS_STOP_LINE: '131072' })
	assert.ok(fromEnv.warnings.some((warning) => warning.includes('guards.stopLineTokens')))
})

test('offload resolves from config and env with offload.js defaults', () => {
	const config = resolveSettings(
		{
			offload: {
				enabled: true,
				thresholdTokens: 5000,
				errorThresholdTokens: 3000,
				hardCharLimit: 100000,
			},
		},
		{ CORE_ATTENTION_OFFLOAD_THRESHOLD: '7777' },
	)
	assert.deepEqual(config.offload, {
		enabled: true,
		thresholdTokens: 5000,
		errorThresholdTokens: 3000,
		hardCharLimit: 100000,
	})
	assert.deepEqual(config.plan.offload, { enabled: true, thresholdTokens: 5000 })

	const env = resolveSettings(
		{},
		{ CORE_ATTENTION_OFFLOAD_ENABLED: 'true', CORE_ATTENTION_OFFLOAD_THRESHOLD: '7000' },
	)
	assert.equal(env.offload.enabled, true)
	assert.equal(env.offload.thresholdTokens, 7000)
	assert.deepEqual(env.plan.offload, { enabled: true, thresholdTokens: 7000 })

	const explicit = resolveSettings(
		{ offload: { enabled: false, thresholdTokens: 9999 } },
		{ CORE_ATTENTION_OFFLOAD_ENABLED: 'true', CORE_ATTENTION_OFFLOAD_THRESHOLD: '7000' },
	)
	assert.equal(explicit.offload.enabled, false)
	assert.equal(explicit.offload.thresholdTokens, 9999)

	const invalid = resolveSettings(
		{
			offload: {
				enabled: 'yes',
				thresholdTokens: 0,
				errorThresholdTokens: -5,
				hardCharLimit: Number.NaN,
			},
		},
		{ CORE_ATTENTION_OFFLOAD_THRESHOLD: '0' },
	)
	assert.deepEqual(invalid.offload, {
		enabled: false,
		thresholdTokens: 12000,
		errorThresholdTokens: 8000,
		hardCharLimit: 200000,
	})
	assert.ok(invalid.warnings.some((warning) => warning.includes('CORE_ATTENTION_OFFLOAD_THRESHOLD')))
})

// -------------------------------------------------------- plan auto/localFold

test('auto and localFold reach the plan from config and env', () => {
	assert.equal(resolveSettings({}, {}).plan.auto, true)
	assert.equal(resolveSettings({}, {}).plan.localFold, true)
	assert.equal(resolveSettings({ auto: false }, {}).plan.auto, false)
	assert.equal(resolveSettings({}, { CORE_ATTENTION_AUTO: 'false' }).plan.auto, false)
	assert.equal(resolveSettings({ auto: true }, { CORE_ATTENTION_AUTO: 'false' }).plan.auto, true)
	assert.equal(resolveSettings({}, { CORE_ATTENTION_LOCAL_FOLD: 'off' }).plan.localFold, false)
	assert.equal(resolveSettings({ localFold: true }, { CORE_ATTENTION_LOCAL_FOLD: 'off' }).plan.localFold, true)
})

// ------------------------------------------------------------ immutability

test('resolveSettings never mutates its inputs and detaches its output', () => {
	const config = {
		preset: 'tight',
		window: { work: 40000, heavy: 9000 },
		recall: { enabled: true, topK: 4 },
		ledger: { path: '/tmp/a.jsonl', maxBytes: 100 },
		storage: { rotateKeep: 5 },
		guards: { minPrefixTokens: 100 },
		offload: { enabled: true, thresholdTokens: 6000 },
		disabledWorkspaces: ['/tmp/off'],
		maxTokens: 50000,
	}
	const env = {
		CORE_ATTENTION_HEAVY: '7000',
		CORE_ATTENTION_RECALL_TOP_K: '6',
		CORE_ATTENTION_GUARDS_RETAIN_TAIL: '200',
		CORE_ATTENTION_OFFLOAD_THRESHOLD: '8000',
	}
	const configSnapshot = structuredClone(config)
	const envSnapshot = structuredClone(env)

	const settings = resolveSettings(config, env)
	assert.deepEqual(config, configSnapshot, 'config snapshot unchanged')
	assert.deepEqual(env, envSnapshot, 'env snapshot unchanged')

	// Output nested structures are fresh objects, not aliases of config.
	assert.notEqual(settings.disabledWorkspaces, config.disabledWorkspaces)
	assert.notEqual(settings.guards, config.guards)
	assert.notEqual(settings.ledger, config.ledger)
	assert.notEqual(settings.plan.guards, settings.guards)
	assert.notEqual(settings.plan.offload, settings.offload)

	// Mutating every output branch must not leak back into inputs or presets.
	settings.plan.work = 1
	settings.plan.guards.minPrefixTokens = 99
	settings.plan.offload.enabled = false
	settings.guards.minPrefixTokens = 88
	settings.offload.enabled = false
	settings.recall.topK = 77
	settings.ledger.path = '/mutated'
	settings.disabledWorkspaces.push('/mutated')
	settings.budget.maxTokens = 1
	settings.budget.explicit.maxTokens = false
	assert.deepEqual(config, configSnapshot)
	assert.equal(PRESETS.tight.window.work, 32768, 'preset constant not mutated by resolution')
})

// ---------------------------------------------------------- recall.embedding

const EMBEDDING_DEFAULTS = {
	enabled: false,
	baseURL: '',
	model: '',
	apiKeyEnv: '',
	apiKey: '',
	dimensions: 0,
	timeoutMs: 5000,
	vectorWeight: 0.6,
	rrfK: 60,
}

test('recall.embedding resolves defaults with strict env names', () => {
	const settings = resolveSettings({}, {})
	assert.deepEqual(settings.recall.embedding, EMBEDDING_DEFAULTS)
	assert.equal(ENV.embeddingEnabled, 'CORE_ATTENTION_EMBEDDING_ENABLED')
	assert.equal(ENV.embeddingBaseURL, 'CORE_ATTENTION_EMBEDDING_BASE_URL')
	assert.equal(ENV.embeddingModel, 'CORE_ATTENTION_EMBEDDING_MODEL')
	assert.equal(ENV.embeddingApiKeyEnv, 'CORE_ATTENTION_EMBEDDING_API_KEY_ENV')
	assert.equal(ENV.embeddingApiKey, 'CORE_ATTENTION_EMBEDDING_API_KEY')
	assert.equal(ENV.embeddingDimensions, 'CORE_ATTENTION_EMBEDDING_DIMENSIONS')
	assert.equal(ENV.embeddingTimeoutMs, 'CORE_ATTENTION_EMBEDDING_TIMEOUT_MS')
	assert.equal(ENV.embeddingVectorWeight, 'CORE_ATTENTION_EMBEDDING_VECTOR_WEIGHT')
	assert.equal(ENV.embeddingRrfK, 'CORE_ATTENTION_EMBEDDING_RRF_K')
})

test('recall.embedding maps explicit config values and trims strings', () => {
	const settings = resolveSettings(
		{
			recall: {
				embedding: {
					enabled: true,
					baseURL: '  http://localhost:8080/v1  ',
					model: '  text-embedding-local  ',
					apiKeyEnv: '  MY_EMBED_KEY  ',
					apiKey: '  inline-secret  ',
					dimensions: 768,
					timeoutMs: 9000,
					vectorWeight: 0.35,
					rrfK: 40,
				},
			},
		},
		{},
	)
	assert.deepEqual(settings.recall.embedding, {
		enabled: true,
		baseURL: 'http://localhost:8080/v1',
		model: 'text-embedding-local',
		apiKeyEnv: 'MY_EMBED_KEY',
		apiKey: 'inline-secret',
		dimensions: 768,
		timeoutMs: 9000,
		vectorWeight: 0.35,
		rrfK: 40,
	})
	assert.deepEqual(settings.warnings, [])
})

test('recall.embedding env wins over defaults and loses to explicit config', () => {
	const fromEnv = resolveSettings(
		{},
		{
			CORE_ATTENTION_EMBEDDING_ENABLED: 'true',
			CORE_ATTENTION_EMBEDDING_BASE_URL: ' http://127.0.0.1:9000/v1 ',
			CORE_ATTENTION_EMBEDDING_MODEL: 'local-embed-v1',
			CORE_ATTENTION_EMBEDDING_API_KEY_ENV: 'LOCAL_EMBED_TOKEN',
			CORE_ATTENTION_EMBEDDING_API_KEY: ' sk-inline ',
			CORE_ATTENTION_EMBEDDING_DIMENSIONS: '1024',
			CORE_ATTENTION_EMBEDDING_TIMEOUT_MS: '2500',
			CORE_ATTENTION_EMBEDDING_VECTOR_WEIGHT: '0.75',
			CORE_ATTENTION_EMBEDDING_RRF_K: '30',
		},
	)
	assert.deepEqual(fromEnv.recall.embedding, {
		enabled: true,
		baseURL: 'http://127.0.0.1:9000/v1',
		model: 'local-embed-v1',
		apiKeyEnv: 'LOCAL_EMBED_TOKEN',
		apiKey: 'sk-inline',
		dimensions: 1024,
		timeoutMs: 2500,
		vectorWeight: 0.75,
		rrfK: 30,
	})
	assert.deepEqual(fromEnv.warnings, [])

	const explicitWins = resolveSettings(
		{
			recall: {
				embedding: {
					enabled: false,
					baseURL: 'http://explicit/v1',
					model: 'explicit-model',
					dimensions: 256,
					timeoutMs: 1000,
					vectorWeight: 0.2,
					rrfK: 10,
				},
			},
		},
		{
			CORE_ATTENTION_EMBEDDING_ENABLED: 'true',
			CORE_ATTENTION_EMBEDDING_BASE_URL: 'http://env/v1',
			CORE_ATTENTION_EMBEDDING_MODEL: 'env-model',
			CORE_ATTENTION_EMBEDDING_DIMENSIONS: '1024',
			CORE_ATTENTION_EMBEDDING_TIMEOUT_MS: '2500',
			CORE_ATTENTION_EMBEDDING_VECTOR_WEIGHT: '0.75',
			CORE_ATTENTION_EMBEDDING_RRF_K: '30',
		},
	)
	assert.equal(explicitWins.recall.embedding.enabled, false)
	assert.equal(explicitWins.recall.embedding.baseURL, 'http://explicit/v1')
	assert.equal(explicitWins.recall.embedding.model, 'explicit-model')
	assert.equal(explicitWins.recall.embedding.dimensions, 256)
	assert.equal(explicitWins.recall.embedding.timeoutMs, 1000)
	assert.equal(explicitWins.recall.embedding.vectorWeight, 0.2)
	assert.equal(explicitWins.recall.embedding.rrfK, 10)
})

test('recall.embedding vectorWeight is clamped to [0, 1] from config and env', () => {
	assert.equal(resolveSettings({ recall: { embedding: { vectorWeight: 0 } } }, {}).recall.embedding.vectorWeight, 0)
	assert.equal(resolveSettings({ recall: { embedding: { vectorWeight: 1 } } }, {}).recall.embedding.vectorWeight, 1)
	assert.equal(resolveSettings({ recall: { embedding: { vectorWeight: -0.5 } } }, {}).recall.embedding.vectorWeight, 0)
	assert.equal(resolveSettings({ recall: { embedding: { vectorWeight: 2.5 } } }, {}).recall.embedding.vectorWeight, 1)
	assert.equal(
		resolveSettings({}, { CORE_ATTENTION_EMBEDDING_VECTOR_WEIGHT: '3' }).recall.embedding.vectorWeight,
		1,
	)
	assert.equal(
		resolveSettings({}, { CORE_ATTENTION_EMBEDDING_VECTOR_WEIGHT: '-2' }).recall.embedding.vectorWeight,
		0,
	)
})

test('recall.embedding invalid numbers produce warnings and fall back to defaults', () => {
	const settings = resolveSettings(
		{},
		{
			CORE_ATTENTION_EMBEDDING_DIMENSIONS: 'abc',
			CORE_ATTENTION_EMBEDDING_TIMEOUT_MS: '0',
			CORE_ATTENTION_EMBEDDING_VECTOR_WEIGHT: 'half',
			CORE_ATTENTION_EMBEDDING_RRF_K: '-5',
		},
	)
	assert.deepEqual(settings.recall.embedding, EMBEDDING_DEFAULTS)
	assert.equal(settings.warnings.length, 4)
	assert.ok(settings.warnings.some((w) => w.includes('CORE_ATTENTION_EMBEDDING_DIMENSIONS')))
	assert.ok(settings.warnings.some((w) => w.includes('CORE_ATTENTION_EMBEDDING_TIMEOUT_MS')))
	assert.ok(settings.warnings.some((w) => w.includes('CORE_ATTENTION_EMBEDDING_VECTOR_WEIGHT')))
	assert.ok(settings.warnings.some((w) => w.includes('CORE_ATTENTION_EMBEDDING_RRF_K')))

	// Non-integer dimensions are rejected.
	const fractional = resolveSettings({}, { CORE_ATTENTION_EMBEDDING_DIMENSIONS: '12.5' })
	assert.equal(fractional.recall.embedding.dimensions, 0)
	assert.ok(fractional.warnings.some((w) => w.includes('CORE_ATTENTION_EMBEDDING_DIMENSIONS')))

	// Zero dimensions is valid (model default).
	const zeroDims = resolveSettings({}, { CORE_ATTENTION_EMBEDDING_DIMENSIONS: '0' })
	assert.equal(zeroDims.recall.embedding.dimensions, 0)
	assert.deepEqual(zeroDims.warnings, [])

	// Invalid explicit values fall back to defaults too.
	const invalidExplicit = resolveSettings(
		{
			recall: {
				embedding: {
					dimensions: -4,
					timeoutMs: Number.NaN,
					vectorWeight: 'heavy',
					rrfK: 0,
				},
			},
		},
		{},
	)
	assert.deepEqual(invalidExplicit.recall.embedding, EMBEDDING_DEFAULTS)
})

test('CORE_ATTENTION_EMBEDDING_API_KEY accepts empty strings and never leaks into warnings', () => {
	const parsedEmpty = parseEnv({ CORE_ATTENTION_EMBEDDING_API_KEY: '   ' })
	assert.deepEqual(parsedEmpty.warnings, [])
	assert.equal(parsedEmpty.config.recall.embedding.apiKey, '')

	const secret = 'sk-super-secret-value-do-not-echo-12345'
	const settings = resolveSettings(
		{},
		{
			CORE_ATTENTION_EMBEDDING_API_KEY: secret,
			CORE_ATTENTION_EMBEDDING_TIMEOUT_MS: 'oops',
			CORE_ATTENTION_EMBEDDING_DIMENSIONS: 'bad',
		},
	)
	assert.equal(settings.recall.embedding.apiKey, secret)
	for (const warning of settings.warnings) {
		assert.equal(warning.includes(secret), false, 'raw apiKey must never appear in warnings')
	}
	const parsed = parseEnv({ CORE_ATTENTION_EMBEDDING_API_KEY: secret })
	assert.deepEqual(parsed.warnings, [])
	for (const warning of parsed.warnings) assert.equal(warning.includes(secret), false)
})

test('resolveEmbeddingApiKey prefers apiKey, then apiKeyEnv, then empty string', () => {
	const env = { EMBED_TOKEN: '  from-env  ', EMPTY_TOKEN: '', BLANK_TOKEN: '   ' }

	assert.equal(
		resolveEmbeddingApiKey({ apiKey: '  inline  ', apiKeyEnv: 'EMBED_TOKEN' }, env),
		'inline',
		'non-empty inline apiKey wins over env lookup',
	)
	assert.equal(
		resolveEmbeddingApiKey({ apiKey: '   ', apiKeyEnv: '  EMBED_TOKEN  ' }, env),
		'from-env',
		'blank inline apiKey falls back to trimmed env lookup',
	)
	assert.equal(resolveEmbeddingApiKey({ apiKey: '', apiKeyEnv: 'MISSING' }, env), '')
	assert.equal(resolveEmbeddingApiKey({ apiKey: '', apiKeyEnv: 'EMPTY_TOKEN' }, env), '')
	assert.equal(resolveEmbeddingApiKey({ apiKey: '', apiKeyEnv: 'BLANK_TOKEN' }, env), '')
	assert.equal(resolveEmbeddingApiKey({ apiKey: '', apiKeyEnv: '' }, env), '')
	assert.equal(resolveEmbeddingApiKey({ apiKey: '', apiKeyEnv: 'EMBED_TOKEN' }, {}), '')
})

test('resolveEmbeddingApiKey works end-to-end with resolveSettings', () => {
	const secret = 'sk-end-to-end-secret-xyz'
	const inline = resolveSettings(
		{},
		{ CORE_ATTENTION_EMBEDDING_API_KEY: secret, CORE_ATTENTION_EMBEDDING_API_KEY_ENV: 'OTHER_TOKEN' },
	)
	assert.equal(
		resolveEmbeddingApiKey(inline.recall.embedding, { OTHER_TOKEN: 'from-other' }),
		secret,
	)
	for (const warning of inline.warnings) assert.equal(warning.includes(secret), false)

	const byEnv = resolveSettings({}, { CORE_ATTENTION_EMBEDDING_API_KEY: '', CORE_ATTENTION_EMBEDDING_API_KEY_ENV: 'OTHER_TOKEN' })
	assert.equal(resolveEmbeddingApiKey(byEnv.recall.embedding, { OTHER_TOKEN: ' from-other ' }), 'from-other')

	const none = resolveSettings({}, {})
	assert.equal(resolveEmbeddingApiKey(none.recall.embedding, {}), '')
})

// ------------------------------------------------------- debug / update / ui

test('debug defaults, explicit config, and env overrides resolve with validation', () => {
	const configured = resolveSettings(
		{
			debug: {
				enabled: true,
				level: 'verbose',
				events: ['window', 'decision', 'window', 'bogus', 'tool', 'error'],
				includeContent: true,
				maxPreviewChars: 0,
				path: '/tmp/debug.jsonl',
				maxBytes: 1024,
				rotateKeep: 0,
			},
		},
		{},
	)
	assert.deepEqual(configured.debug, {
		enabled: true,
		level: 'verbose',
		events: ['window', 'decision', 'tools', 'errors'],
		includeContent: true,
		maxPreviewChars: 0,
		path: '/tmp/debug.jsonl',
		maxBytes: 1024,
		rotateKeep: 0,
	})
	assert.deepEqual(configured.warnings, [])

	const fromEnv = resolveSettings(
		{},
		{
			CORE_ATTENTION_DEBUG: 'true',
			CORE_ATTENTION_DEBUG_LEVEL: 'verbose',
			CORE_ATTENTION_DEBUG_PATH: '  /tmp/env-debug.jsonl  ',
			CORE_ATTENTION_DEBUG_INCLUDE_CONTENT: 'yes',
			CORE_ATTENTION_DEBUG_MAX_BYTES: '2048',
			CORE_ATTENTION_DEBUG_ROTATE_KEEP: '4',
		},
	)
	assert.equal(fromEnv.debug.enabled, true)
	assert.equal(fromEnv.debug.level, 'verbose')
	assert.equal(fromEnv.debug.path, '/tmp/env-debug.jsonl')
	assert.equal(fromEnv.debug.includeContent, true)
	assert.equal(fromEnv.debug.maxBytes, 2048)
	assert.equal(fromEnv.debug.rotateKeep, 4)
	assert.deepEqual(fromEnv.debug.events, [...DEFAULT_DEBUG_EVENTS])
	assert.deepEqual(fromEnv.warnings, [])

	const explicitWins = resolveSettings(
		{ debug: { enabled: false, level: 'summary', maxPreviewChars: 50 } },
		{ CORE_ATTENTION_DEBUG: 'true', CORE_ATTENTION_DEBUG_LEVEL: 'verbose', CORE_ATTENTION_DEBUG_MAX_BYTES: '999' },
	)
	assert.equal(explicitWins.debug.enabled, false)
	assert.equal(explicitWins.debug.level, 'summary')
	assert.equal(explicitWins.debug.maxPreviewChars, 50)
	assert.equal(explicitWins.debug.maxBytes, 999)

	const emptyPath = parseEnv({ CORE_ATTENTION_DEBUG_PATH: '' })
	assert.deepEqual(emptyPath.warnings, [])
	assert.equal(emptyPath.config.debug.path, '')

	const invalid = resolveSettings(
		{ debug: { level: 'loud', events: 'window', maxPreviewChars: -1, maxBytes: 1.5, rotateKeep: -2 } },
		{ CORE_ATTENTION_DEBUG_LEVEL: '', CORE_ATTENTION_DEBUG_MAX_BYTES: 'abc' },
	)
	assert.equal(invalid.debug.level, 'summary')
	assert.deepEqual(invalid.debug.events, [...DEFAULT_DEBUG_EVENTS])
	assert.equal(invalid.debug.maxPreviewChars, 200)
	assert.equal(invalid.debug.maxBytes, 8388608)
	assert.equal(invalid.debug.rotateKeep, 2)
	assert.ok(invalid.warnings.some((w) => w.includes('debug.level')))
	assert.ok(invalid.warnings.some((w) => w.includes('debug.events')))
	assert.ok(invalid.warnings.some((w) => w.includes('debug.maxPreviewChars')))
	assert.ok(invalid.warnings.some((w) => w.includes('debug.maxBytes')))
	assert.ok(invalid.warnings.some((w) => w.includes('debug.rotateKeep')))
	assert.ok(invalid.warnings.some((w) => w.includes('CORE_ATTENTION_DEBUG_LEVEL')))
	assert.ok(invalid.warnings.some((w) => w.includes('CORE_ATTENTION_DEBUG_MAX_BYTES')))

	// Explicit empty events array is honoured (disables every category).
	assert.deepEqual(resolveSettings({ debug: { events: [] } }, {}).debug.events, [])
})

test('update settings default to latest + autoCheck enabled and validate channel', () => {
	const defaults = resolveSettings({}, {})
	assert.deepEqual(defaults.update, { channel: 'latest', autoCheck: true, registry: '' })

	const configured = resolveSettings(
		{ update: { channel: 'beta', autoCheck: false, registry: ' https://registry.npmmirror.com/ ' } },
		{},
	)
	assert.deepEqual(configured.update, {
		channel: 'beta',
		autoCheck: false,
		registry: 'https://registry.npmmirror.com/',
	})
	assert.deepEqual(configured.warnings, [])

	const fromEnv = resolveSettings(
		{},
		{
			CORE_ATTENTION_UPDATE_CHANNEL: 'beta',
			CORE_ATTENTION_UPDATE_AUTO_CHECK: 'false',
		},
	)
	assert.equal(fromEnv.update.channel, 'beta')
	assert.equal(fromEnv.update.autoCheck, false)

	const explicitWins = resolveSettings(
		{ update: { channel: 'latest', autoCheck: true } },
		{ CORE_ATTENTION_UPDATE_CHANNEL: 'beta', CORE_ATTENTION_UPDATE_AUTO_CHECK: 'false' },
	)
	assert.equal(explicitWins.update.channel, 'latest')
	assert.equal(explicitWins.update.autoCheck, true)

	const invalid = resolveSettings({ update: { channel: 'canary' } }, {})
	assert.equal(invalid.update.channel, 'latest')
	assert.ok(invalid.warnings.some((w) => w.includes('update.channel')))
})

test('ui settings default to status pill on + simple mode and validate values', () => {
	const defaults = resolveSettings({}, {})
	assert.deepEqual(defaults.ui, { showStatusPill: true, settingsMode: 'simple' })

	const configured = resolveSettings({ ui: { showStatusPill: false, settingsMode: 'advanced' } }, {})
	assert.deepEqual(configured.ui, { showStatusPill: false, settingsMode: 'advanced' })

	const fromEnv = resolveSettings(
		{},
		{ CORE_ATTENTION_UI_SHOW_STATUS_PILL: 'false', CORE_ATTENTION_UI_SETTINGS_MODE: 'advanced' },
	)
	assert.deepEqual(fromEnv.ui, { showStatusPill: false, settingsMode: 'advanced' })

	const explicitWins = resolveSettings(
		{ ui: { showStatusPill: true, settingsMode: 'simple' } },
		{ CORE_ATTENTION_UI_SHOW_STATUS_PILL: 'false', CORE_ATTENTION_UI_SETTINGS_MODE: 'advanced' },
	)
	assert.deepEqual(explicitWins.ui, { showStatusPill: true, settingsMode: 'simple' })

	const invalid = resolveSettings({ ui: { settingsMode: 'expert' } }, {})
	assert.equal(invalid.ui.settingsMode, 'simple')
	assert.ok(invalid.warnings.some((w) => w.includes('ui.settingsMode')))
})

// ------------------------------------------------------- window-aware clamping

test('resolveEffectiveWindow leaves plan unclamped without a usable model window', () => {
	const plan = resolvePlan(PRESETS.ultra)
	const guards = { minPrefixTokens: 0, retainTailTokens: 16384, stopLineTokens: 0, protectReasoningPrefix: true }
	for (const modelWindow of [undefined, null, { contextWindow: 0 }, { contextWindow: -1 }, { contextWindow: Number.NaN }]) {
		const result = resolveEffectiveWindow({ plan, guards, preset: 'ultra', modelWindow })
		assert.equal(result.clamped, false)
		assert.equal(result.clampedFrom, null)
		assert.equal(result.effectivePreset, 'ultra')
		assert.equal(result.originalCap, ULTRA_CAP)
		assert.equal(result.effectiveCap, ULTRA_CAP)
		assert.equal(result.modelContextWindow, null)
		assert.equal(result.usableWindow, null)
		assert.equal(result.autoStopLineTokens, null)
		assert.equal(result.guards.stopLineTokens, 0)
		assert.deepEqual(result.plan, plan)
	}
})

test('resolveEffectiveWindow probes 32K, 64K, 128K, 200K and 1M model windows', () => {
	const plan = resolvePlan(PRESETS.ultra)
	const guards = { minPrefixTokens: 0, retainTailTokens: 16384, stopLineTokens: 0, protectReasoningPrefix: true }

	// 32K: even tight (45056) exceeds safeCap (~23263), so tight is scaled down
	// proportionally while every structural tier stays positive.
	const m32 = resolveEffectiveWindow({ plan, guards, preset: 'ultra', modelWindow: { contextWindow: 32768 } })
	assert.equal(m32.clamped, true)
	assert.equal(m32.clampedFrom, 'ultra')
	assert.equal(m32.effectivePreset, 'tight')
	assert.equal(m32.modelContextWindow, 32768)
	assert.ok(m32.effectiveCap <= 24000)
	assert.ok(m32.plan.work > 0 && m32.plan.mid > 0 && m32.plan.heavy > 0 && m32.plan.coreMemory > 0)
	assert.ok(m32.guards.retainTailTokens < 6144, 'guards scale down with the squeezed window')
	assert.equal(m32.autoStopLineTokens, m32.guards.stopLineTokens)

	// 64K: safeCap (~46526) fits tight (45056) cleanly.
	const m64 = resolveEffectiveWindow({ plan, guards, preset: 'ultra', modelWindow: { contextWindow: 65536 } })
	assert.equal(m64.clamped, true)
	assert.equal(m64.effectivePreset, 'tight')
	assert.equal(m64.effectiveCap, TIGHT_CAP)
	assert.equal(m64.plan.light, 0)
	assert.equal(m64.guards.retainTailTokens, 6144)

	// 128K (128000): safeCap (~90869) fits fusion (90112) cleanly.
	const m128 = resolveEffectiveWindow({ plan, guards, preset: 'ultra', modelWindow: { contextWindow: 128000 } })
	assert.equal(m128.clamped, true)
	assert.equal(m128.effectivePreset, 'fusion')
	assert.equal(m128.effectiveCap, FUSION_CAP)
	assert.equal(m128.plan.work, 65536)
	assert.equal(m128.guards.retainTailTokens, 8192)

	// 160K: safeCap fits fusion (90112).
	const m160 = resolveEffectiveWindow({ plan, guards, preset: 'ultra', modelWindow: { contextWindow: 160000 } })
	assert.equal(m160.clamped, true)
	assert.equal(m160.effectivePreset, 'fusion')
	assert.equal(m160.effectiveCap, FUSION_CAP)
	assert.equal(m160.plan.work, 65536)
	assert.equal(m160.guards.retainTailTokens, 8192)

	// 200K: safeCap (~143539) still fits fusion (90112) but not long (163840).
	const m200 = resolveEffectiveWindow({ plan, guards, preset: 'ultra', modelWindow: { contextWindow: 200000 } })
	assert.equal(m200.clamped, true)
	assert.equal(m200.effectivePreset, 'fusion')
	assert.equal(m200.effectiveCap, FUSION_CAP)

	// 256K (262144): safeCap (~194249) fits long (163840).
	const m260 = resolveEffectiveWindow({ plan, guards, preset: 'ultra', modelWindow: { contextWindow: 262144 } })
	assert.equal(m260.clamped, true)
	assert.equal(m260.effectivePreset, 'long')
	assert.equal(m260.effectiveCap, LONG_CAP)
	assert.equal(m260.plan.light, 16384)

	// 1M: ultra fits with room to spare, no clamping.
	const m1m = resolveEffectiveWindow({ plan, guards, preset: 'ultra', modelWindow: { contextWindow: 1000000 } })
	assert.equal(m1m.clamped, false)
	assert.equal(m1m.clampedFrom, null)
	assert.equal(m1m.effectivePreset, 'ultra')
	assert.equal(m1m.effectiveCap, ULTRA_CAP)
	assert.equal(m1m.plan.light, 24576)
})

test('resolveEffectiveWindow computes dynamic auto stop line and clamps high explicit stop lines to the OOM ceiling', () => {
	const plan = resolvePlan(PRESETS.ultra)
	const autoGuards = { minPrefixTokens: 0, retainTailTokens: 16384, stopLineTokens: 0, protectReasoningPrefix: true }
	const m1m = resolveEffectiveWindow({ plan, guards: autoGuards, preset: 'ultra', modelWindow: { contextWindow: 1000000 } })
	assert.equal(m1m.autoStopLineTokens, Math.min(Math.floor(850000 * 0.92), Math.max(Math.ceil(ULTRA_CAP * 1.15), Math.floor(850000 * 0.8))))
	assert.equal(m1m.guards.stopLineTokens, m1m.autoStopLineTokens)

	// Explicit stopLine below the usable ceiling is preserved verbatim.
	const explicit = resolveEffectiveWindow({
		plan,
		guards: { ...autoGuards, stopLineTokens: 150000 },
		preset: 'ultra',
		modelWindow: { contextWindow: 200000 },
	})
	assert.equal(explicit.autoStopLineTokens, null)
	assert.equal(explicit.guards.stopLineTokens, 150000)

	// Explicit stopLine above the usable ceiling is clamped to floor(usable * 0.92).
	const oversized = resolveEffectiveWindow({
		plan,
		guards: { ...autoGuards, stopLineTokens: 999999 },
		preset: 'ultra',
		modelWindow: { contextWindow: 200000 },
	})
	const usable = 200000 - Math.floor(200000 * 0.15)
	assert.equal(oversized.guards.stopLineTokens, Math.floor(usable * 0.92))
})

test('resolveEffectiveWindow respects custom maxTokens and fixedOverheadTokens', () => {
	const plan = resolvePlan(PRESETS.ultra)
	const guards = { minPrefixTokens: 0, retainTailTokens: 16384, stopLineTokens: 0, protectReasoningPrefix: true }
	const result = resolveEffectiveWindow({
		plan,
		guards,
		preset: 'ultra',
		modelWindow: { contextWindow: 65536, maxTokens: 8192, fixedOverheadTokens: 4096 },
	})
	const usable = 65536 - 8192
	assert.equal(result.usableWindow, usable)
	assert.equal(result.autoStopLineTokens, Math.min(Math.floor(usable * 0.92), Math.max(Math.ceil(result.effectiveCap * 1.15), Math.floor(usable * 0.8))))
})

test('resolveEffectiveWindow never raises user-configured tighter guard floors', () => {
	const plan = resolvePlan(PRESETS.ultra)
	const result = resolveEffectiveWindow({
		plan,
		guards: { minPrefixTokens: 0, retainTailTokens: 2048, stopLineTokens: 0, protectReasoningPrefix: true },
		preset: 'ultra',
		modelWindow: { contextWindow: 160000 },
	})
	assert.equal(result.effectivePreset, 'fusion')
	assert.equal(result.guards.retainTailTokens, 2048, 'tighter explicit retainTail is never raised')
})

test('resolveSettings clamps the plan to the model window when modelWindow is supplied', () => {
	const settings = resolveSettings({}, {}, { modelWindow: { contextWindow: 160000 } })
	assert.equal(settings.preset, 'ultra')
	assert.equal(settings.effectiveWindow.clamped, true)
	assert.equal(settings.effectiveWindow.effectivePreset, 'fusion')
	assert.equal(settings.effectiveWindow.originalCap, ULTRA_CAP)
	assert.equal(settings.effectiveWindow.effectiveCap, FUSION_CAP)
	assert.equal(settings.effectiveWindow.modelContextWindow, 160000)
	assert.equal(windowCap(settings.plan), FUSION_CAP)
	assert.equal(settings.budget.maxTokens, FUSION_CAP)
	assert.equal(settings.guards.stopLineTokens, settings.effectiveWindow.autoStopLineTokens)
	assert.ok(settings.guards.stopLineTokens > 0)
})
