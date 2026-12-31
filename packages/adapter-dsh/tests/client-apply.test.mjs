/**
 * Client bundle apply compatibility tests for DSH 0.4's Cordis service proxy.
 *
 * The client bundle is loaded from `dist/client.js` exactly as the host module
 * loader does (lazy-CJS factory with external React modules), then applied to
 * a fake Cordis-like context whose undeclared `configForms` property access
 * throws. Apply must not abort before registering both slots.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const bundleSource = readFileSync(new URL('../dist/client.js', import.meta.url), 'utf8')

function loadClientBundle() {
	let entry
	const fakeWindow = {
		__ModuleLoader__: {
			load(value) {
				entry = value
			},
		},
	}
	new Function('window', bundleSource)(fakeWindow)
	assert.ok(entry, 'client bundle registers a module-loader entry')
	assert.equal(entry.id, '@core-attention/dsh')
	const reactStub = new Proxy(function reactStub() {}, {
		get(_target, property) {
			if (property === '__esModule') return true
			return () => null
		},
	})
	return entry.factory(() => reactStub)
}

function createFakeSlots() {
	const registered = []
	return {
		registered,
		slots: {
			entries: () => [],
			inject(_name, callback) {
				return callback()
			},
			register(options, component) {
				registered.push({ options, component })
				return () => {}
			},
		},
	}
}

function createFakeLocale() {
	return {
		register: () => () => {},
		bind: () => (key) => key,
	}
}

test('client apply does not read an undeclared configForms service as a property', () => {
	const bundle = loadClientBundle()
	const { slots, registered } = createFakeSlots()
	const base = {
		slots,
		locale: createFakeLocale(),
		effect(callback) {
			return callback()
		},
		inject(_deps, callback) {
			return callback(throwingScope)
		},
	}
	const throwingScope = new Proxy(
		{},
		{
			get(_target, property) {
				if (property === 'get') return () => undefined
				throw new Error(`cannot get property "${String(property)}" without inject`)
			},
		},
	)
	const ctx = new Proxy(base, {
		get(target, property) {
			if (property in target) return target[property]
			if (property === 'configForms') {
				throw new Error('cannot get property "configForms" without inject')
			}
			return undefined
		},
	})

	assert.doesNotThrow(() => bundle.apply(ctx))
	const row = registered.find((item) => item.options.name === 'plugins.row.config')
	assert.ok(row, 'registers the plugins.row.config slot')
	assert.equal(row.options.key, '@core-attention/dsh#core-attention-compaction')
	const pill = registered.find((item) => item.options.name === 'conversation.composer.dock')
	assert.ok(pill, 'registers the conversation.composer.dock slot')
	assert.equal(pill.options.id, 'core-attention-status')
})

test('client apply still detects a configForms service through get()', () => {
	const bundle = loadClientBundle()
	const { slots, registered } = createFakeSlots()
	const requested = []
	const form = {
		getSnapshot: () => ({
			status: 'unavailable',
			value: undefined,
			base: undefined,
			user: undefined,
			revision: undefined,
			writable: false,
		}),
		subscribe: () => () => {},
		mutate: async () => false,
	}
	const service = {
		get(namespace) {
			requested.push(namespace)
			return form
		},
	}
	const ctx = {
		slots,
		locale: createFakeLocale(),
		effect(callback) {
			return callback()
		},
		get(name) {
			return name === 'configForms' ? service : undefined
		},
		configForms: service,
	}

	assert.doesNotThrow(() => bundle.apply(ctx))
	assert.ok(requested.includes('core-attention-compaction'))
	assert.ok(registered.some((item) => item.options.name === 'plugins.row.config'))
	assert.ok(registered.some((item) => item.options.name === 'conversation.composer.dock'))
})
