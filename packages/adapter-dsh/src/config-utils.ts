/**
 * Harness-free config helpers: volatile schema wrapping, recursive volatile
 * reference unwrapping, and hot-reload reload-required detection.
 *
 * @module @core-attention/dsh/config-utils
 */

import type { ResolvedSettings } from '@core-attention/core'

/**
 * Wrap a schemastery field with `.volatile()` when supported so DSH
 * configForms can project it. Older schemastery builds lack the helper.
 */
export function volatileField<T>(field: T): T {
	const volatile = (field as unknown as { volatile?: () => T } | null | undefined)?.volatile
	return typeof volatile === 'function' ? volatile.call(field) : field
}

/**
 * Attach `.description()` when supported by the installed schemastery build.
 */
export function describeField<T>(field: T, description: string): T {
	const describe = (field as unknown as { description?: (text: string) => T } | null | undefined)
		?.description
	return typeof describe === 'function' ? describe.call(field, description) : field
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
	const proto = Object.getPrototypeOf(value)
	return proto === Object.prototype || proto === null
}

/**
 * Recursively unwrap DSH Volatile references (objects exposing `.get()`) from
 * config values. Plain objects/arrays are walked; class instances are kept.
 */
export function unwrapVolatile(value: unknown, depth = 0): unknown {
	if (value === null || value === undefined || depth > 32) return value
	if (typeof value !== 'object') return value
	if (!Array.isArray(value)) {
		const getter = (value as { get?: unknown }).get
		if (typeof getter === 'function') {
			try {
				const resolved = Reflect.apply(getter, value, [])
				if (resolved !== value) return unwrapVolatile(resolved, depth + 1)
				return resolved
			} catch {
				return value
			}
		}
	}
	if (Array.isArray(value)) return value.map((entry) => unwrapVolatile(entry, depth + 1))
	if (!isPlainObject(value)) return value
	const out: Record<string, unknown> = {}
	for (const [key, entry] of Object.entries(value)) {
		out[key] = unwrapVolatile(entry, depth + 1)
	}
	return out
}

/** Unwrap a top-level DSH config record (including nested volatile refs). */
export function unwrapConfig(config: unknown): Record<string, unknown> {
	const unwrapped = unwrapVolatile(config)
	return isPlainObject(unwrapped) ? (unwrapped as Record<string, unknown>) : {}
}

/**
 * Raw config keys owned by `BasicCompactionEngine` whose changes require a full
 * plugin reload (they are captured by the parent constructor, not hot-applied).
 */
export const RELOAD_REQUIRED_CONFIG_KEYS = Object.freeze([
	'maxTokens',
	'headroomTokens',
	'thresholdRatio',
	'retainRatio',
	'retainTokens',
	'summarizationProvider',
	'summarizationModel',
	'compactionRetries',
	'maxOverflowRetries',
	'modelPolicies',
	'searchTopK',
])

function stableValue(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(stableValue)
	if (isPlainObject(value)) {
		const out: Record<string, unknown> = {}
		for (const key of Object.keys(value).sort()) out[key] = stableValue(value[key])
		return out
	}
	return value
}

function sameRawField(a: unknown, b: unknown): boolean {
	return JSON.stringify(stableValue(a)) === JSON.stringify(stableValue(b))
}

/**
 * Compute config field paths that cannot be hot-applied and need a full plugin
 * reload. The orchestrator receives all resolved settings; only parent-engine
 * constructor-captured keys and `recall.enabled` (tool registration) require
 * reload.
 */
export function requiresReloadFields(
	previousSettings: ResolvedSettings,
	nextSettings: ResolvedSettings,
	previousRawConfig: Record<string, unknown> = {},
	nextRawConfig: Record<string, unknown> = {},
): string[] {
	const fields: string[] = []
	for (const key of RELOAD_REQUIRED_CONFIG_KEYS) {
		if (!sameRawField(previousRawConfig[key], nextRawConfig[key])) fields.push(key)
	}
	if (previousSettings.recall.enabled !== nextSettings.recall.enabled) fields.push('recall.enabled')
	return fields
}
