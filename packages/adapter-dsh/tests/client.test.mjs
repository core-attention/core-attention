/**
 * Pure-logic tests for the DSH client settings UI modules (built under
 * `dist/client/`): presets/window mapping, normalization, validation, atomic
 * ops, formatting, i18n/error mapping, host API error classification, and the
 * configForms fallback source. No DOM or React rendering involved.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PRESETS as CORE_PRESETS, windowCap } from '@core-attention/core'

import { createFallbackFormSource, FALLBACK_NAMESPACES, UNAVAILABLE_SNAPSHOT } from '../dist/client/fallback-form.js'
import {
	formatBytes,
	formatClock,
	formatInt,
	formatKibTokens,
	formatLatency,
	formatPresetBreakdown,
	formatTokens,
	formatVersion,
	formatWhen,
	isSameLocalDay,
} from '../dist/client/format.js'
import { API_PATHS, HostApiError, createHostApi } from '../dist/client/host-api.js'
import { createTranslator, dictionaryParity, en, errorKeyFor, formatError, interpolate, zh } from '../dist/client/i18n.js'
import {
	DEBUG_EVENT_CATEGORIES,
	DEFAULT_DEBUG_EVENTS,
	EMBEDDING_TEMPLATES,
	FIELD_ORDER,
	PRESET_ORDER,
	PRESET_PROFILES,
	addWorkspacePaths,
	applyEmbeddingTemplate,
	applyPreset,
	buildSettingsOps,
	draftsEqual,
	draftFromStatusSummary,
	embeddingTestPayload,
	fieldDomId,
	firstErrorPath,
	hasExplicitWindowOverride,
	isAbsoluteWorkspacePath,
	isAdvancedField,
	isHttpUrl,
	isPresetSelected,
	isWindowCustom,
	matchingPreset,
	modeFromStatusSummary,
	modeSettingsOp,
	normalizeSettings,
	normalizeSettingsMode,
	restorePresetWindow,
	statusWindowCap,
	tabForField,
	toggleDebugEvent,
	validateDraft,
	validateEmbeddingForTest,
	windowEqualsPreset,
	windowTotal,
} from '../dist/client/settings-model.js'

/* ---------- presets / window mapping ---------- */

test('client preset profiles mirror @core-attention/core PRESETS and documented caps', () => {
	assert.deepEqual(PRESET_ORDER, ['tight', 'fusion', 'long', 'ultra'])
	const expectedCaps = { tight: 45056, fusion: 90112, long: 163840, ultra: 245760 }
	for (const name of PRESET_ORDER) {
		const profile = PRESET_PROFILES[name]
		const coreWindow = CORE_PRESETS[name].window
		assert.deepEqual(profile.window, coreWindow, `${name} window matches core`)
		assert.equal(profile.total, expectedCaps[name], `${name} total`)
		assert.equal(windowTotal(profile.window), expectedCaps[name])
		assert.equal(windowCap(profile.window), expectedCaps[name])
		assert.equal(windowEqualsPreset(profile.window, name), true)
		assert.equal(matchingPreset(profile.window), name)
	}
})

test('format helpers match the prototype conventions', () => {
	assert.equal(formatTokens(90112), '90K')
	assert.equal(formatTokens(45056), '45K')
	assert.equal(formatTokens(163840), '163K')
	assert.equal(formatTokens(245760), '245K')
	assert.equal(formatTokens(8192), '8K')
	assert.equal(formatTokens(999), '999')
	assert.equal(formatTokens(Number.NaN), '—')
	assert.equal(formatInt(90112), '90,112')
	assert.equal(formatKibTokens(106496), '104K')
	assert.equal(formatPresetBreakdown(PRESET_PROFILES.tight.window), 'Core 2K · H 4K · M 6K · Work 32K')
	assert.equal(formatPresetBreakdown(PRESET_PROFILES.fusion.window), 'Core 4K · H 8K · M 12K · Work 64K')
	assert.equal(formatPresetBreakdown(PRESET_PROFILES.long.window), 'Core 8K · H 16K · M 16K · L 16K · Work 104K')
	assert.equal(formatPresetBreakdown(PRESET_PROFILES.ultra.window), 'Core 8K · H 24K · M 24K · L 24K · Work 160K')
	assert.equal(formatBytes(0), '0 B')
	assert.equal(formatBytes(1024), '1 KB')
	assert.equal(formatBytes(2457600), '2.3 MB')
	assert.equal(formatBytes(8388608), '8 MB')
	assert.equal(formatLatency(128.4), '128 ms')
	assert.equal(formatVersion(' 0.1.2 '), '0.1.2')
	assert.equal(formatVersion(undefined), '—')

	const sameDay = new Date(2026, 11, 31, 9, 12, 0).getTime()
	const later = new Date(2026, 11, 31, 18, 30, 0).getTime()
	const otherDay = new Date(2026, 11, 30, 9, 12, 0).getTime()
	assert.equal(isSameLocalDay(sameDay, later), true)
	assert.equal(isSameLocalDay(sameDay, otherDay), false)
	assert.equal(formatClock(sameDay), '09:12')
	const t = createTranslator(zh)
	assert.equal(formatWhen(sameDay, later, t), '今天 09:12')
	assert.match(formatWhen(otherDay, later, t), /^2026-12-30 09:12$/)
})

/* ---------- normalization ---------- */

test('normalizeSettings fills DSH patch/core defaults from an empty config value', () => {
	const { draft, settingsMode, rawPreset } = normalizeSettings({})
	assert.equal(settingsMode, 'simple')
	assert.equal(rawPreset, null)
	assert.equal(draft.preset, 'ultra')
	assert.deepEqual(draft.window, PRESET_PROFILES.ultra.window)
	assert.equal(draft.observeOnly, false)
	assert.equal(draft.auto, true)
	assert.equal(draft.localFold, true)
	assert.equal(draft.sessionScope, 'all')
	assert.deepEqual(draft.disabledWorkspaces, [])
	assert.equal(draft.triggerRatio, 1)
	assert.equal(draft.maxTransitionsPerCall, 4)
	assert.equal(draft.maxTransitionsPerTurn, 6)
	assert.equal(draft.growthFloorTokens, 8192)
	assert.equal(draft.minStepsBetweenTransitions, 2)
	assert.equal(draft.minShrinkRatio, 0.1)
	assert.equal(draft.minViableShadowTokens, 700)
	assert.equal(draft.mergeFloorTokens, 12000)
	assert.equal(draft.allowHeavySelfMerge, false)
	assert.equal(draft.lightLogFraction, 0.5)
	assert.equal(draft.lightLocalCapTokens, 8192)
	assert.equal(draft.localShrinkRatio, 0.85)
	assert.deepEqual(draft.guards, {
		minPrefixTokens: 0,
		retainTailTokens: 8192,
		stopLineTokens: 0,
		protectReasoningPrefix: true,
	})
	assert.deepEqual(draft.offload, {
		enabled: true,
		thresholdTokens: 4096,
		errorThresholdTokens: 3072,
		hardCharLimit: 200000,
	})
	assert.equal(draft.recall.enabled, true)
	assert.equal(draft.recall.topK, 8)
	assert.equal(draft.recall.injectTopK, 3)
	assert.equal(draft.recall.maxBlockTokens, 1024)
	assert.equal(draft.recall.salienceWeight, null)
	assert.equal(draft.recall.halfLifeSeqs, null)
	assert.deepEqual(draft.recall.embedding, {
		enabled: false,
		baseURL: '',
		model: '',
		apiKeyEnv: '',
		apiKey: '',
		dimensions: 0,
		timeoutMs: 5000,
		vectorWeight: 0.6,
		rrfK: 60,
	})
	assert.deepEqual(draft.ledger, { enabled: true, path: '', maxBytes: 0, rotateKeep: 0 })
	assert.deepEqual(draft.storage, { maxBytes: 16777216, rotateKeep: 3 })
	assert.equal(draft.debug.enabled, false)
	assert.equal(draft.debug.level, 'summary')
	assert.deepEqual(draft.debug.events, [...DEFAULT_DEBUG_EVENTS])
	assert.equal(draft.debug.includeContent, false)
	assert.equal(draft.debug.maxPreviewChars, 200)
	assert.equal(draft.debug.path, '')
	assert.equal(draft.debug.maxBytes, 8388608)
	assert.equal(draft.debug.rotateKeep, 2)
	assert.deepEqual(draft.update, { channel: 'latest', autoCheck: true, registry: '' })
	assert.deepEqual(draft.ui, { showStatusPill: true })
	assert.deepEqual(validateDraft(draft), {})
})

test('normalizeSettings maps legacy preset observe and keeps explicit observeOnly precedence', () => {
	const legacy = normalizeSettings({ preset: 'observe' })
	assert.equal(legacy.draft.preset, 'ultra')
	assert.equal(legacy.draft.observeOnly, true)
	assert.equal(legacy.rawPreset, 'observe')

	const explicit = normalizeSettings({ preset: 'observe', observeOnly: false })
	assert.equal(explicit.draft.preset, 'ultra')
	assert.equal(explicit.draft.observeOnly, false)
	assert.equal(explicit.rawPreset, 'observe')

	const unknown = normalizeSettings({ preset: 'nope' })
	assert.equal(unknown.draft.preset, 'ultra')
	assert.equal(unknown.rawPreset, 'nope')
})

test('normalizeSettings overlays explicit window fields and never echoes secrets', () => {
	const { draft } = normalizeSettings({
		preset: 'fusion',
		window: { work: 40000, light: 1024, heavy: -5 },
		recall: {
			embedding: {
				enabled: true,
				baseURL: ' http://127.0.0.1:8000/v1 ',
				model: ' bge-m3 ',
				apiKeyEnv: ' KEY_ENV ',
				apiKey: 'sk-should-not-echo',
				dimensions: 1024,
			},
			salienceWeight: 0.25,
			halfLifeSeqs: 40,
		},
		debug: { enabled: true, level: 'VERBOSE', events: ['window', 'tool', 'error', 'window'] },
		update: { channel: 'beta', autoCheck: false, registry: ' https://example.test ' },
		ui: { showStatusPill: false, settingsMode: ' Advanced ' },
		disabledWorkspaces: [' /a ', '/a', '', 42, '/b'],
	})
	assert.equal(draft.window.work, 40000)
	assert.equal(draft.window.light, 1024)
	assert.equal(draft.window.heavy, PRESET_PROFILES.fusion.window.heavy)
	assert.equal(windowEqualsPreset(draft.window, 'fusion'), false)
	assert.equal(draft.recall.embedding.apiKey, '')
	assert.equal(draft.recall.embedding.baseURL, 'http://127.0.0.1:8000/v1')
	assert.equal(draft.recall.embedding.model, 'bge-m3')
	assert.equal(draft.recall.embedding.apiKeyEnv, 'KEY_ENV')
	assert.equal(draft.recall.embedding.dimensions, 1024)
	assert.equal(draft.recall.salienceWeight, 0.25)
	assert.equal(draft.recall.halfLifeSeqs, 40)
	assert.equal(draft.debug.level, 'verbose')
	assert.deepEqual(draft.debug.events, ['window', 'tools', 'errors'])
	assert.equal(draft.update.channel, 'beta')
	assert.equal(draft.update.autoCheck, false)
	assert.equal(draft.update.registry, 'https://example.test')
	assert.deepEqual(draft.ui, { showStatusPill: false })
	assert.deepEqual(draft.disabledWorkspaces, ['/a', '/b'])
	assert.equal(normalizeSettings({ ui: { settingsMode: ' Advanced ' } }).settingsMode, 'advanced')
	assert.equal(normalizeSettingsMode('advanced'), 'advanced')
	assert.equal(normalizeSettingsMode('other'), 'simple')
})

test('draftFromStatusSummary maps the /status effectiveSettings summary', () => {
	const draft = draftFromStatusSummary({
		preset: 'tight',
		observeOnly: true,
		windowOverridden: false,
		window: { coreMemory: 4096, heavy: 4096, mid: 4096, light: 0, work: 32768 },
		budget: { maxTokens: 45056 },
		auto: false,
		localFold: true,
		convergence: {
			triggerRatio: 1.5,
			growthFloorTokens: 4096,
			minStepsBetweenTransitions: 3,
			maxTransitionsPerCall: 2,
			maxTransitionsPerTurn: 5,
			minShrinkRatio: 0.2,
			minViableShadowTokens: 500,
			mergeFloorTokens: 9000,
			allowHeavySelfMerge: true,
			lightLogFraction: 0.25,
			lightLocalCapTokens: 4096,
			localShrinkRatio: 0.75,
		},
		sessionScope: 'subagent',
		disabledWorkspaces: ['/sensitive'],
		guards: { minPrefixTokens: 10, retainTailTokens: 100, stopLineTokens: 1000, protectReasoningPrefix: false },
		offload: { enabled: false, thresholdTokens: 1, errorThresholdTokens: 2, hardCharLimit: 3 },
		recall: {
			enabled: false,
			topK: 4,
			injectTopK: 2,
			maxBlockTokens: 512,
			salienceWeight: 0.3,
			halfLifeSeqs: 20,
			embedding: {
				enabled: true,
				baseURL: 'http://localhost:9000/v1',
				model: 'm',
				apiKeyEnv: 'M_KEY',
				hasApiKey: true,
				dimensions: 768,
				timeoutMs: 2500,
				vectorWeight: 0.4,
				rrfK: 30,
			},
		},
		ledger: { enabled: false, path: '/tmp/ledger.jsonl', maxBytes: 1000, rotateKeep: 2 },
		storage: { maxBytes: 4194304, rotateKeep: 6 },
		debug: {
			enabled: true,
			level: 'verbose',
			events: ['window', 'config'],
			includeContent: true,
			maxPreviewChars: 300,
			path: '/tmp/debug.jsonl',
			maxBytes: 2000,
			rotateKeep: 1,
		},
		update: { channel: 'beta', autoCheck: false, registry: 'https://r.test' },
		ui: { showStatusPill: false, settingsMode: 'advanced' },
	})
	assert.equal(draft.preset, 'tight')
	assert.equal(draft.window.work, 32768)
	assert.equal(draft.observeOnly, true)
	assert.equal(draft.auto, false)
	assert.equal(draft.triggerRatio, 1.5)
	assert.equal(draft.allowHeavySelfMerge, true)
	assert.equal(draft.lightLogFraction, 0.25)
	assert.equal(draft.lightLocalCapTokens, 4096)
	assert.equal(draft.localShrinkRatio, 0.75)
	assert.equal(draft.sessionScope, 'subagent')
	assert.deepEqual(draft.disabledWorkspaces, ['/sensitive'])
	assert.equal(draft.guards.protectReasoningPrefix, false)
	assert.equal(draft.offload.enabled, false)
	assert.equal(draft.recall.embedding.apiKey, '')
	assert.equal(draft.recall.embedding.baseURL, 'http://localhost:9000/v1')
	assert.equal(draft.recall.embedding.dimensions, 768)
	assert.equal(draft.recall.salienceWeight, 0.3)
	assert.equal(draft.ledger.path, '/tmp/ledger.jsonl')
	assert.equal(draft.storage.maxBytes, 4194304)
	assert.equal(draft.storage.rotateKeep, 6)
	assert.equal(draft.debug.enabled, true)
	assert.equal(draft.debug.maxPreviewChars, 300)
	assert.equal(draft.update.channel, 'beta')
	assert.equal(draft.ui.showStatusPill, false)
	assert.equal(modeFromStatusSummary({ ui: { settingsMode: 'advanced' } }), 'advanced')
	assert.equal(statusWindowCap({ budget: { maxTokens: 45056 }, window: { work: 1 } }), 45056)
	assert.equal(statusWindowCap({ window: { coreMemory: 1, heavy: 2, mid: 3, light: 4, work: 5 } }), 15)
})

/* ---------- presets / window editing ---------- */

test('applyPreset and restorePresetWindow sync window values and custom-window detection', () => {
	const base = normalizeSettings({ preset: 'fusion' }).draft
	const tight = applyPreset(base, 'tight')
	assert.equal(tight.preset, 'tight')
	assert.deepEqual(tight.window, PRESET_PROFILES.tight.window)
	assert.equal(isPresetSelected(tight, 'tight'), true)
	assert.equal(isPresetSelected(tight, 'fusion'), false)
	assert.equal(isWindowCustom(tight, undefined, false), false)

	const edited = { ...tight, window: { ...tight.window, work: 20000 } }
	assert.equal(isPresetSelected(edited, 'tight'), false)

	// Switching to a larger preset clears a stale stopLineTokens below the new cap back to 0 (auto).
	const legacy = normalizeSettings({ preset: 'fusion', guards: { stopLineTokens: 131072 } }).draft
	const upgraded = applyPreset(legacy, 'ultra')
	assert.equal(upgraded.guards.stopLineTokens, 0, 'legacy 131072 stop line resets to auto for ultra 245K')
	const highExplicit = normalizeSettings({ preset: 'fusion', guards: { stopLineTokens: 500000 } }).draft
	assert.equal(applyPreset(highExplicit, 'ultra').guards.stopLineTokens, 500000, 'stop line above cap is preserved')
	assert.equal(isWindowCustom(edited, undefined, false), true)
	assert.equal(matchingPreset(edited.window), null)
	const restored = restorePresetWindow(edited)
	assert.deepEqual(restored.window, PRESET_PROFILES.tight.window)
	assert.equal(isWindowCustom(restored, undefined, false), false)

	const userOverride = { window: { work: 65536 } }
	const fusion = normalizeSettings({}).draft
	assert.equal(hasExplicitWindowOverride(userOverride), true)
	assert.equal(hasExplicitWindowOverride({ window: { work: -1 } }), false)
	assert.equal(hasExplicitWindowOverride({ window: null }), false)
	assert.equal(hasExplicitWindowOverride(undefined), false)
	assert.equal(isWindowCustom(fusion, userOverride, false), true)
	assert.equal(isWindowCustom(fusion, userOverride, true), false)
	assert.equal(isWindowCustom(edited, userOverride, true), true)
})

test('embedding templates and small helpers', () => {
	const base = normalizeSettings({}).draft
	const omlx = applyEmbeddingTemplate(base, 'omlx')
	assert.equal(omlx.recall.embedding.baseURL, EMBEDDING_TEMPLATES.omlx.baseURL)
	assert.equal(omlx.recall.embedding.model, EMBEDDING_TEMPLATES.omlx.model)
	assert.equal(omlx.recall.embedding.apiKeyEnv, '')
	assert.equal(omlx.recall.embedding.dimensions, 1024)
	assert.equal(omlx.recall.embedding.enabled, false)
	const ollama = applyEmbeddingTemplate(base, 'ollama')
	assert.equal(ollama.recall.embedding.baseURL, 'http://127.0.0.1:11434/v1')
	assert.equal(ollama.recall.embedding.model, 'bge-m3')
	const openai = applyEmbeddingTemplate(base, 'openai')
	assert.equal(openai.recall.embedding.baseURL, 'https://api.openai.com/v1')
	assert.equal(openai.recall.embedding.model, 'text-embedding-3-small')
	assert.equal(openai.recall.embedding.apiKeyEnv, 'OPENAI_API_KEY')
	assert.equal(openai.recall.embedding.dimensions, 1024)

	// Template labels and embedding-test validation keys must resolve in both dictionaries.
	const zhT = createTranslator(zh)
	const enT = createTranslator(en)
	for (const id of ['omlx', 'ollama', 'openai']) {
		const label = EMBEDDING_TEMPLATES[id].labelKey
		assert.notEqual(zhT(label), label)
		assert.notEqual(enT(label), label)
	}
	assert.equal(zhT('embedding.test.missingUrl'), zh['embedding.test.missingUrl'])
	assert.equal(enT('embedding.test.missingModel'), en['embedding.test.missingModel'])

	assert.deepEqual(toggleDebugEvent(['window'], 'window'), [])
	assert.deepEqual(toggleDebugEvent(['window'], 'decision'), ['window', 'decision'])
	assert.deepEqual(addWorkspacePaths(['/a'], '/b\n/c, /a'), ['/a', '/b', '/c'])
	assert.equal(isAbsoluteWorkspacePath('/Users/x'), true)
	assert.equal(isAbsoluteWorkspacePath('C:\\work\\x'), true)
	assert.equal(isAbsoluteWorkspacePath('relative/path'), false)
	assert.equal(isAbsoluteWorkspacePath(''), false)
	assert.equal(isHttpUrl('http://127.0.0.1:8000/v1'), true)
	assert.equal(isHttpUrl('https://api.example.com/v1'), true)
	assert.equal(isHttpUrl('ftp://example.com'), false)
	assert.equal(isHttpUrl('not a url'), false)
	assert.equal(isHttpUrl(''), false)

	assert.equal(isAdvancedField('window.work'), true)
	assert.equal(isAdvancedField('recall.embedding.dimensions'), true)
	assert.equal(isAdvancedField('debug.events'), true)
	assert.equal(isAdvancedField('update.registry'), true)
	assert.equal(isAdvancedField('auto'), false)
	assert.equal(isAdvancedField('recall.embedding.enabled'), false)
	assert.equal(isAdvancedField('debug.level'), false)
	assert.equal(tabForField('recall.embedding.baseURL'), 'recall')
	assert.equal(tabForField('ledger.path'), 'audit')
	assert.equal(tabForField('debug.path'), 'audit')
	assert.equal(tabForField('window.work'), 'basic')
	assert.equal(tabForField('update.registry'), 'basic')
})

/* ---------- validation ---------- */

test('validateDraft reports field-level validation keys', () => {
	const base = normalizeSettings({}).draft
	const copy = () => structuredClone(base)

	const badWindow = copy()
	badWindow.window.work = -1
	badWindow.window.coreMemory = 1.5
	assert.equal(validateDraft(badWindow)['window.work'], 'validation.nonNegativeInteger')
	assert.equal(validateDraft(badWindow)['window.coreMemory'], 'validation.nonNegativeInteger')
	assert.equal(firstErrorPath(validateDraft(badWindow)), 'window.coreMemory')

	const zeroWindow = copy()
	zeroWindow.window = { coreMemory: 0, heavy: 0, mid: 0, light: 0, work: 0 }
	const zeroErrors = validateDraft(zeroWindow)
	assert.equal(zeroErrors.window, 'validation.windowTotal')
	assert.equal(firstErrorPath(zeroErrors), 'window')

	const ratios = copy()
	ratios.minShrinkRatio = 1.2
	ratios.lightLogFraction = -0.1
	ratios.localShrinkRatio = 1
	ratios.recall.embedding.vectorWeight = 2
	const ratioErrors = validateDraft(ratios)
	assert.equal(ratioErrors.minShrinkRatio, 'validation.ratio')
	assert.equal(ratioErrors.lightLogFraction, 'validation.ratio')
	assert.equal(ratioErrors.localShrinkRatio, undefined)
	assert.equal(ratioErrors['recall.embedding.vectorWeight'], 'validation.ratio')

	const misc = copy()
	misc.debug.maxPreviewChars = 2001
	misc.recall.topK = 0
	misc.recall.injectTopK = 1.5
	misc.recall.salienceWeight = -1
	misc.recall.halfLifeSeqs = 0
	misc.recall.embedding.baseURL = 'ftp://example.com/v1'
	misc.update.registry = 'not a url'
	misc.disabledWorkspaces = ['relative/path']
	misc.debug.maxBytes = 1.5
	const miscErrors = validateDraft(misc)
	assert.equal(miscErrors['debug.maxPreviewChars'], 'validation.previewChars')
	assert.equal(miscErrors['recall.topK'], 'validation.positive')
	assert.equal(miscErrors['recall.injectTopK'], 'validation.positiveInteger')
	assert.equal(miscErrors['recall.salienceWeight'], 'validation.nonNegative')
	assert.equal(miscErrors['recall.halfLifeSeqs'], 'validation.positive')
	assert.equal(miscErrors['recall.embedding.baseURL'], 'validation.url')
	assert.equal(miscErrors['update.registry'], 'validation.url')
	assert.equal(miscErrors.disabledWorkspaces, 'validation.absolutePath')
	assert.equal(miscErrors['debug.maxBytes'], 'validation.nonNegativeInteger')

	const windowsPathAllowed = copy()
	windowsPathAllowed.disabledWorkspaces = ['C:\\work']
	assert.equal(validateDraft(windowsPathAllowed).disabledWorkspaces, undefined)

	const emptyUrlAllowed = copy()
	emptyUrlAllowed.recall.embedding.baseURL = ''
	emptyUrlAllowed.update.registry = ''
	assert.deepEqual(validateDraft(emptyUrlAllowed), {})

	// triggerRatio accepts decimals (prototype input step is 0.05) but must stay positive.
	const fractionalTrigger = copy()
	fractionalTrigger.triggerRatio = 0.8
	assert.equal(validateDraft(fractionalTrigger).triggerRatio, undefined)
	const zeroTrigger = copy()
	zeroTrigger.triggerRatio = 0
	assert.equal(validateDraft(zeroTrigger).triggerRatio, 'validation.positive')

	assert.equal(fieldDomId('window.coreMemory'), 'ca-field-window-coreMemory')
	assert.equal(fieldDomId('recall.embedding.baseURL'), 'ca-field-recall-embedding-baseURL')
	assert.ok(FIELD_ORDER.includes('window.work'))
	assert.equal(DEBUG_EVENT_CATEGORIES.length, 9)
})

test('embedding test validation and draft payload omit empty inline keys', () => {
	const draft = normalizeSettings({}).draft
	assert.deepEqual(validateEmbeddingForTest(draft), {
		field: 'recall.embedding.baseURL',
		errorKey: 'embedding.test.missingUrl',
	})
	draft.recall.embedding.baseURL = 'http://127.0.0.1:8000/v1'
	assert.deepEqual(validateEmbeddingForTest(draft), {
		field: 'recall.embedding.model',
		errorKey: 'embedding.test.missingModel',
	})
	draft.recall.embedding.model = ' bge-m3 '
	draft.recall.embedding.apiKeyEnv = ' MY_KEY '
	draft.recall.embedding.dimensions = 1024
	draft.recall.embedding.timeoutMs = 2000
	assert.equal(validateEmbeddingForTest(draft), null)
	assert.deepEqual(embeddingTestPayload(draft), {
		baseURL: 'http://127.0.0.1:8000/v1',
		model: 'bge-m3',
		apiKeyEnv: 'MY_KEY',
		dimensions: 1024,
		timeoutMs: 2000,
	})
	draft.recall.embedding.apiKey = '  sk-draft  '
	assert.deepEqual(embeddingTestPayload(draft), {
		baseURL: 'http://127.0.0.1:8000/v1',
		model: 'bge-m3',
		apiKeyEnv: 'MY_KEY',
		dimensions: 1024,
		timeoutMs: 2000,
		apiKey: 'sk-draft',
	})
	assert.equal('apiKey' in embeddingTestPayload(normalizeSettings({}).draft), false)
})

/* ---------- atomic ops ---------- */

test('buildSettingsOps diffs scalar, nested, array, optional and secret fields', () => {
	const baseline = normalizeSettings({}).draft
	assert.deepEqual(buildSettingsOps({ baseline, draft: structuredClone(baseline) }), [])

	const draft = structuredClone(baseline)
	draft.auto = false
	draft.recall.embedding.enabled = true
	draft.recall.embedding.baseURL = '  http://127.0.0.1:8000/v1  '
	draft.debug.events = ['window', 'decision']
	draft.disabledWorkspaces = ['/a']
	draft.debug.path = ' /tmp/debug.jsonl '
	draft.ui.showStatusPill = false
	const ops = buildSettingsOps({ baseline, draft })
	const byKey = new Map(ops.map((op) => [`${op.op}:${op.path.join('.')}`, op]))
	assert.deepEqual(byKey.get('set:auto'), { op: 'set', path: ['auto'], value: false })
	assert.deepEqual(byKey.get('set:recall.embedding.enabled'), {
		op: 'set',
		path: ['recall', 'embedding', 'enabled'],
		value: true,
	})
	assert.deepEqual(byKey.get('set:recall.embedding.baseURL'), {
		op: 'set',
		path: ['recall', 'embedding', 'baseURL'],
		value: 'http://127.0.0.1:8000/v1',
	})
	assert.deepEqual(byKey.get('set:debug.events'), {
		op: 'set',
		path: ['debug', 'events'],
		value: ['window', 'decision'],
	})
	assert.deepEqual(byKey.get('set:disabledWorkspaces'), { op: 'set', path: ['disabledWorkspaces'], value: ['/a'] })
	assert.deepEqual(byKey.get('set:debug.path'), { op: 'set', path: ['debug', 'path'], value: '/tmp/debug.jsonl' })
	assert.deepEqual(byKey.get('set:ui.showStatusPill'), {
		op: 'set',
		path: ['ui', 'showStatusPill'],
		value: false,
	})
	assert.equal(ops.length, 7)

	// Optional fields set and unset.
	const withOptional = structuredClone(baseline)
	withOptional.recall.salienceWeight = 0.5
	withOptional.recall.halfLifeSeqs = 25
	const setOptional = buildSettingsOps({ baseline, draft: withOptional })
	assert.deepEqual(setOptional, [
		{ op: 'set', path: ['recall', 'salienceWeight'], value: 0.5 },
		{ op: 'set', path: ['recall', 'halfLifeSeqs'], value: 25 },
	])
	const clearedOptional = buildSettingsOps({ baseline: withOptional, draft: baseline })
	assert.deepEqual(clearedOptional, [
		{ op: 'unset', path: ['recall', 'salienceWeight'] },
		{ op: 'unset', path: ['recall', 'halfLifeSeqs'] },
	])

	// Write-only inline key: only emitted when typed; never cleared implicitly.
	const withKey = structuredClone(baseline)
	withKey.recall.embedding.apiKey = '  sk-new-secret  '
	assert.deepEqual(buildSettingsOps({ baseline, draft: withKey }), [
		{ op: 'set', path: ['recall', 'embedding', 'apiKey'], value: 'sk-new-secret' },
	])
	withKey.recall.embedding.apiKey = '   '
	assert.deepEqual(buildSettingsOps({ baseline, draft: withKey }), [])
})

test('buildSettingsOps handles preset switching, custom windows, restore and legacy observe', () => {
	const fusion = normalizeSettings({}).draft

	// Plain preset switch: set preset only (no overrides to clear).
	const tightDraft = applyPreset(fusion, 'tight')
	assert.deepEqual(buildSettingsOps({ baseline: fusion, draft: tightDraft }), [
		{ op: 'set', path: ['preset'], value: 'tight' },
	])
	assert.deepEqual(
		buildSettingsOps({ baseline: fusion, draft: tightDraft, userLayer: { window: { work: 65536 } } }),
		[
			{ op: 'set', path: ['preset'], value: 'tight' },
			{ op: 'unset', path: ['window', 'work'] },
		],
	)

	// Preset switch + custom window edit on one layer: set wins for that layer, unset the rest of user overrides.
	const customDraft = {
		...applyPreset(fusion, 'long'),
		window: { ...PRESET_PROFILES.long.window, work: 90000 },
	}
	const customOps = buildSettingsOps({
		baseline: fusion,
		draft: customDraft,
		userLayer: { window: { work: 65536, heavy: 8192 } },
	})
	assert.deepEqual(customOps, [
		{ op: 'set', path: ['preset'], value: 'long' },
		{ op: 'unset', path: ['window', 'heavy'] },
		{ op: 'set', path: ['window', 'work'], value: 90000 },
	])

	// Manual window edit without preset change.
	const manual = { ...fusion, window: { ...fusion.window, work: 50000 } }
	assert.deepEqual(buildSettingsOps({ baseline: fusion, draft: manual }), [
		{ op: 'set', path: ['window', 'work'], value: 50000 },
	])

	// Restore preset values: clear explicit user overrides even when values already match the profile.
	const restoredOps = buildSettingsOps({
		baseline: fusion,
		draft: fusion,
		userLayer: { window: { work: 65536, light: 0 } },
		windowResetRequested: true,
	})
	assert.deepEqual(restoredOps, [
		{ op: 'unset', path: ['window', 'light'] },
		{ op: 'unset', path: ['window', 'work'] },
	])

	// Legacy preset: observe is normalized to fusion on the next save while
	// persisting observeOnly=true explicitly so canonicalizing never disables it.
	const legacy = normalizeSettings({ preset: 'observe' })
	const legacyDraft = { ...legacy.draft, auto: false }
	const legacyOps = buildSettingsOps({
		baseline: legacy.draft,
		draft: legacyDraft,
		rawValue: { preset: 'observe' },
	})
	assert.deepEqual(legacyOps, [
		{ op: 'set', path: ['preset'], value: 'ultra' },
		{ op: 'set', path: ['auto'], value: false },
		{ op: 'set', path: ['observeOnly'], value: true },
	])

	// Toggling observeOnly off under legacy observe behaves the same way.
	const legacyOffDraft = { ...legacy.draft, observeOnly: false }
	assert.deepEqual(
		buildSettingsOps({ baseline: legacy.draft, draft: legacyOffDraft, rawValue: { preset: 'observe' } }),
		[
			{ op: 'set', path: ['preset'], value: 'ultra' },
			{ op: 'set', path: ['observeOnly'], value: false },
		],
	)

	// Unknown stored preset names normalize to the default profile on save.
	const unknown = normalizeSettings({ preset: 'turbo' })
	const unknownDraft = { ...unknown.draft, auto: false }
	assert.deepEqual(
		buildSettingsOps({ baseline: unknown.draft, draft: unknownDraft, rawValue: { preset: 'turbo' } }),
		[
			{ op: 'set', path: ['preset'], value: 'ultra' },
			{ op: 'set', path: ['auto'], value: false },
		],
	)

	// Editing a custom window back to the preset value clears the override.
	const customFusion = normalizeSettings({ preset: 'fusion', window: { work: 40000 } }).draft
	const backToPreset = { ...customFusion, window: { ...customFusion.window, work: 65536 } }
	assert.deepEqual(
		buildSettingsOps({
			baseline: customFusion,
			draft: backToPreset,
			userLayer: { window: { work: 40000 } },
		}),
		[{ op: 'unset', path: ['window', 'work'] }],
	)

	// Mode preference op is independent of the draft save.
	assert.deepEqual(modeSettingsOp('advanced'), { op: 'set', path: ['ui', 'settingsMode'], value: 'advanced' })
	assert.equal(draftsEqual(fusion, structuredClone(fusion)), true)
	assert.equal(draftsEqual(fusion, tightDraft), false)
})

/* ---------- i18n / error mapping ---------- */

test('zh/en dictionaries are complete and error mapping is stable', () => {
	assert.deepEqual(dictionaryParity(zh, en), [])
	assert.ok(Object.keys(zh).length > 200)
	assert.equal(interpolate('total {a} / {b}', { a: 1, b: 'x' }), 'total 1 / x')
	assert.equal(interpolate('keep {missing}', { a: 1 }), 'keep {missing}')
	const t = createTranslator(zh)
	assert.equal(t('tabs.basic'), '基础设置')
	assert.equal(t('missing.key'), 'missing.key')
	const enT = createTranslator(en)
	assert.equal(enT('tabs.basic'), 'Basics')

	assert.equal(errorKeyFor('embedding', 'unauthorized'), 'error.embedding.unauthorized')
	assert.equal(errorKeyFor('embedding', 'nope'), null)
	assert.equal(errorKeyFor('update', 'missing-tag'), 'error.update.missingTag')
	assert.equal(errorKeyFor('route', 'unavailable'), 'error.route.unavailable')
	assert.equal(errorKeyFor('route', 'aborted'), null)

	assert.equal(formatError('embedding', 'timeout', 'raw server message', t), t('error.embedding.timeout'))
	assert.equal(formatError('update', 'connection-failed', 'raw', t), t('error.update.connectionFailed'))
	assert.equal(formatError('route', 'unavailable', 'raw', t), t('error.route.unavailable'))
	assert.equal(formatError('embedding', 'unknown-code', 'fallback message', t), 'fallback message')
	assert.equal(formatError('embedding', 'unknown-code', '', t), t('error.unknown'))
	for (const [dictName, dict] of [['zh', zh], ['en', en]]) {
		for (const key of Object.keys(dict)) {
			assert.equal(typeof dict[key], 'string', `${dictName}.${key}`)
			assert.notEqual(dict[key].trim(), '', `${dictName}.${key} non-empty`)
		}
	}
})

/* ---------- host API ---------- */

function jsonResponse(value, status = 200) {
	return {
		status,
		ok: status >= 200 && status < 300,
		async text() {
			return JSON.stringify(value)
		},
	}
}

test('host API posts envelopes to the expected paths and classifies errors', async () => {
	const calls = []
	const api = createHostApi({
		fetchImpl: async (path, init) => {
			calls.push({ path, init })
			if (path === API_PATHS.status) return jsonResponse({ ok: true, value: { version: '0.1.2' } })
			if (path === API_PATHS.embeddingTest) return jsonResponse({ ok: true, value: { ok: false, error: { code: 'timeout', message: 'slow' } } })
			if (path === API_PATHS.updateCheck) return jsonResponse({ ok: false, error: { code: 'invalid-registry', message: 'bad' } }, 400)
			if (path === API_PATHS.storageStats) return jsonResponse({ error: 'not-json' }, 404)
			if (path === API_PATHS.debugTail) return { status: 500, ok: false, async text() { return 'boom' } }
			if (path === API_PATHS.debugClear) return { status: 200, ok: true, async text() { return 'not json' } }
			return jsonResponse({ ok: true, value: null })
		},
	})

	const status = await api.status()
	assert.equal(status.version, '0.1.2')
	assert.equal(calls[0].path, '/api/core-attention/status')
	assert.equal(calls[0].init.method, 'POST')
	assert.equal(calls[0].init.headers['content-type'], 'application/json')
	assert.equal(calls[0].init.body, '{}')

	const probe = await api.embeddingTest({ baseURL: 'http://x/v1', model: 'm', apiKey: 'sk-x', timeoutMs: 1000 })
	assert.equal(probe.ok, false)
	const probeBody = JSON.parse(calls[1].init.body)
	assert.deepEqual(probeBody, {
		baseURL: 'http://x/v1',
		model: 'm',
		timeoutMs: 1000,
		apiKey: 'sk-x',
	})
	await api.embeddingTest({ baseURL: 'http://x/v1', model: 'm', apiKey: '   ' })
	assert.equal('apiKey' in JSON.parse(calls[2].init.body), false)

	await assert.rejects(
		() => api.updateCheck({ channel: 'beta', registry: 'https://r.test', force: true }),
		(error) => error instanceof HostApiError && error.code === 'invalid-registry' && error.message === 'bad' && error.status === 400,
	)
	assert.deepEqual(JSON.parse(calls[3].init.body), {
		channel: 'beta',
		registry: 'https://r.test',
		force: true,
	})

	await assert.rejects(
		() => api.storageStats(),
		(error) => error instanceof HostApiError && error.code === 'unavailable' && error.status === 404,
	)
	await assert.rejects(
		() => api.debugTail(25),
		(error) => error instanceof HostApiError && error.code === 'http-error' && error.status === 500,
	)
	assert.deepEqual(JSON.parse(calls[5].init.body), { lines: 25 })
	await assert.rejects(
		() => api.debugClear(),
		(error) => error instanceof HostApiError && error.code === 'bad-response',
	)
})

test('host API classifies network failures, timeouts and external aborts', async () => {
	const unavailable = createHostApi({
		fetchImpl: async () => {
			throw new TypeError('fetch failed: ECONNREFUSED')
		},
	})
	await assert.rejects(
		() => unavailable.status(),
		(error) => error instanceof HostApiError && error.code === 'unavailable' && /ECONNREFUSED/.test(error.message),
	)

	const timedOut = createHostApi({
		timeoutMs: 15,
		fetchImpl: async (_path, init) =>
			new Promise((_resolve, reject) => {
				init.signal.addEventListener('abort', () => {
					const error = new Error('aborted')
					error.name = 'AbortError'
					reject(error)
				})
			}),
	})
	await assert.rejects(
		() => timedOut.status(),
		(error) => error instanceof HostApiError && error.code === 'timeout',
	)

	const controller = new AbortController()
	const abortable = createHostApi({
		timeoutMs: 5000,
		fetchImpl: async (_path, init) =>
			new Promise((_resolve, reject) => {
				init.signal.addEventListener('abort', () => {
					const error = new Error('aborted')
					error.name = 'AbortError'
					reject(error)
				})
			}),
	})
	const pending = abortable.status({ signal: controller.signal })
	controller.abort()
	await assert.rejects(
		() => pending,
		(error) => error instanceof HostApiError && error.code === 'aborted',
	)
	await assert.rejects(
		() => abortable.status({ signal: controller.signal }),
		(error) => error instanceof HostApiError && error.code === 'aborted',
	)
})

/* ---------- configForms fallback ---------- */

function makeFakeForm(initial) {
	let snapshot = {
		status: 'loading',
		value: undefined,
		base: undefined,
		user: undefined,
		revision: undefined,
		writable: false,
		...initial,
	}
	const listeners = new Set()
	const calls = []
	return {
		calls,
		getSnapshot: () => snapshot,
		subscribe(listener) {
			listeners.add(listener)
			return () => {
				listeners.delete(listener)
			}
		},
		mutate: async (ops, revision) => {
			calls.push({ ops, revision })
			return true
		},
		set(next) {
			snapshot = { ...snapshot, ...next }
			for (const listener of [...listeners]) listener()
		},
	}
}

test('fallback form source prefers core-attention-compaction then package namespace', async () => {
	const source = createFallbackFormSource()
	assert.equal(source.getSnapshot(), UNAVAILABLE_SNAPSHOT)
	assert.equal(await source.mutate([]), false)
	assert.deepEqual(FALLBACK_NAMESPACES, ['core-attention-compaction', '@core-attention/dsh'])

	const rowForm = makeFakeForm({ status: 'loading' })
	const bundleForm = makeFakeForm({ status: 'unavailable' })
	const service = {
		get(namespace) {
			if (namespace === 'core-attention-compaction') return rowForm
			if (namespace === '@core-attention/dsh') return bundleForm
			throw new Error(`unexpected namespace ${namespace}`)
		},
	}

	let notifications = 0
	const unsubscribe = source.subscribe(() => {
		notifications += 1
	})
	source.attach(service)
	assert.equal(source.getSnapshot().status, 'loading')

	rowForm.set({ status: 'ready', value: { preset: 'tight' }, revision: 3, writable: true })
	assert.equal(source.getSnapshot().status, 'ready')
	assert.deepEqual(source.getSnapshot().value, { preset: 'tight' })
	assert.equal(source.getSnapshot().revision, 3)
	assert.ok(notifications >= 2)

	assert.equal(await source.mutate([{ op: 'set', path: ['auto'], value: false }], 3), true)
	assert.deepEqual(rowForm.calls[0], {
		ops: [{ op: 'set', path: ['auto'], value: false }],
		revision: 3,
	})

	// First namespace disappears: fall back to the package namespace when ready/loading.
	rowForm.set({ status: 'unavailable' })
	bundleForm.set({ status: 'ready', value: { preset: 'ultra' }, revision: 7, writable: true })
	assert.equal(source.getSnapshot().status, 'ready')
	assert.deepEqual(source.getSnapshot().value, { preset: 'ultra' })
	await source.mutate([{ op: 'unset', path: ['window', 'work'] }], 7)
	assert.deepEqual(bundleForm.calls[0], {
		ops: [{ op: 'unset', path: ['window', 'work'] }],
		revision: 7,
	})

	// If the first becomes ready again, it wins.
	rowForm.set({ status: 'ready', value: { preset: 'fusion' }, revision: 9, writable: true })
	assert.deepEqual(source.getSnapshot().value, { preset: 'fusion' })

	source.detach(service)
	assert.equal(source.getSnapshot(), UNAVAILABLE_SNAPSHOT)
	assert.equal(await source.mutate([]), false)
	unsubscribe()
})
