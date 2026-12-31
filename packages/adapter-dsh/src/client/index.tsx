/**
 * Client entry for `@core-attention/dsh`.
 *
 * Registers the `core-attention` locale dictionaries, injects the page styles,
 * binds the optional `configForms` fallback, registers the row config page
 * (`plugins.row.config`, key `@core-attention/dsh#core-attention-compaction`),
 * and registers the runtime status pill in `conversation.composer.dock`.
 *
 * Bundled to `dist/client.js` as a lazy-CJS `window.__ModuleLoader__.load`
 * registration by `scripts/build-client.mjs`; React/react-dom stay external.
 */
import { createElement } from 'react'
import type { ComponentType } from 'react'
import { SettingsPage } from './components/SettingsPage.js'
import type { ConfigPageFormLike, HostServices } from './components/types.js'
import { createFallbackFormSource } from './fallback-form.js'
import type { ConfigFormsServiceLike } from './fallback-form.js'
import { createHostApi } from './host-api.js'
import { DICTIONARIES, LOCALE_NAMESPACE } from './i18n.js'
import type { Translate } from './i18n.js'
import { registerDockPill } from './pill/index.js'
import { CLIENT_CSS, STYLE_ELEMENT_ATTRIBUTE, STYLE_ELEMENT_ID } from './styles.js'

export const ROW_CONFIG_KEY = '@core-attention/dsh#core-attention-compaction'
export const PACKAGE_NAME = '@core-attention/dsh'
export const name = PACKAGE_NAME

/** Minimal structural view of the client context services we touch. */
interface ClientScope {
	get?(name: string): unknown
	inject?(deps: string[], callback: (scope: ClientScope) => unknown): unknown
	effect?(callback: () => unknown, label?: string): unknown
	configForms?: ConfigFormsServiceLike
}

interface ClientLocale {
	register(ns: string, dicts: Record<string, Record<string, string>>): () => void
	bind(ns: string): Translate
}

interface ClientSlots {
	inject(name: string, callback: () => unknown): unknown
	register(options: Record<string, unknown>, component: unknown): unknown
	entries?(name: string): unknown
}

interface ClientContext extends ClientScope {
	logger?: { warn?(message: string): void }
	locale: ClientLocale
	slots: ClientSlots
}

interface RowConfigOwnerProps {
	view?: 'summary' | 'page'
	form?: ConfigPageFormLike | undefined
	t?: Translate
}

/** Services required before the plugin applies; `configForms` is optional (props.form/fallback). */
export const inject = ['slots', 'locale']

function warn(ctx: ClientContext, message: string, error?: unknown): void {
	const suffix = error === undefined ? '' : `: ${error instanceof Error ? error.message : String(error)}`
	try {
		ctx.logger?.warn?.(`core-attention: ${message}${suffix}`)
	} catch {
		// logging must never break apply
	}
}

function installStyles(): () => void {
	if (typeof document === 'undefined') return () => {}
	const existing = document.querySelector(`style[${STYLE_ELEMENT_ATTRIBUTE}]`)
	if (existing !== null) existing.remove()
	const style = document.createElement('style')
	style.id = STYLE_ELEMENT_ID
	style.setAttribute(STYLE_ELEMENT_ATTRIBUTE, '')
	style.textContent = CLIENT_CSS
	document.head.appendChild(style)
	return () => {
		if (style.parentNode !== null) style.parentNode.removeChild(style)
	}
}

async function copyToClipboard(text: string): Promise<boolean> {
	try {
		const nav = (globalThis as { navigator?: { clipboard?: { writeText?: (value: string) => Promise<void> } } })
			.navigator
		if (nav?.clipboard?.writeText !== undefined) {
			await nav.clipboard.writeText(text)
			return true
		}
	} catch {
		// fall through to execCommand
	}
	if (typeof document === 'undefined') return false
	try {
		const area = document.createElement('textarea')
		area.value = text
		area.setAttribute('readonly', '')
		area.style.position = 'fixed'
		area.style.top = '-1000px'
		area.style.opacity = '0'
		document.body.appendChild(area)
		area.select()
		const copied = typeof document.execCommand === 'function' ? document.execCommand('copy') : false
		area.remove()
		return copied
	} catch {
		return false
	}
}

function configFormsOf(scope: ClientScope): ConfigFormsServiceLike | undefined {
	// Cordis 4 proxies service properties and throws when an undeclared service
	// is read through property access (`ctx.configForms` without inject). Use
	// the injection-free `get()` accessor first and keep property access as a
	// guarded fallback for lightweight/plain test hosts.
	let candidate: unknown
	try {
		if (typeof scope.get === 'function') candidate = scope.get('configForms')
	} catch {
		candidate = undefined
	}
	if (candidate === undefined || candidate === null) {
		try {
			candidate = scope.configForms
		} catch {
			candidate = undefined
		}
	}
	if (candidate !== undefined && candidate !== null && typeof (candidate as ConfigFormsServiceLike).get === 'function') {
		return candidate as ConfigFormsServiceLike
	}
	return undefined
}

/**
 * Apply the Core Attention client plugin. Cordis disposes every `effect` and
 * `slots.inject`/`slots.register` registration when the plugin fiber unloads,
 * so HMR/reload does not leak styles or duplicate slot entries.
 */
export function apply(ctx: ClientContext): void {
	const effect = (callback: () => unknown, label: string): void => {
		try {
			if (typeof ctx.effect === 'function') {
				ctx.effect(callback, label)
				return
			}
			// Hosts without effect scopes cannot observe disposal; run once and keep the registration alive.
			callback()
		} catch (error) {
			warn(ctx, `could not run effect ${label}`, error)
		}
	}

	effect(() => ctx.locale.register(LOCALE_NAMESPACE, DICTIONARIES), 'core-attention: dictionaries')
	effect(installStyles, 'core-attention: styles')

	const fallback = createFallbackFormSource()
	const attachDirect = (): void => {
		const direct = configFormsOf(ctx as ClientScope)
		if (direct !== undefined) {
			try {
				fallback.attach(direct)
			} catch (error) {
				warn(ctx, 'could not attach configForms fallback', error)
			}
		}
	}
	attachDirect()
	if (typeof ctx.inject === 'function') {
		try {
			ctx.inject(['configForms'], (scope) => {
				const service = configFormsOf(scope)
				if (service === undefined) return undefined
				try {
					fallback.attach(service)
				} catch (error) {
					warn(ctx, 'could not attach configForms fallback', error)
					return undefined
				}
				return () => {
					fallback.detach(service)
				}
			})
		} catch (error) {
			warn(ctx, 'could not inject configForms fallback', error)
		}
	}

	const canOpenBundle = (): boolean => {
		let navigation:
			| { openBundle?: (packageName: string) => void }
			| undefined
		try {
			navigation = ctx.get?.('pluginNavigation') as typeof navigation
		} catch {
			navigation = undefined
		}
		return navigation !== undefined && typeof navigation.openBundle === 'function'
	}
	const host: HostServices = {
		fallback,
		api: createHostApi(),
		openBundle(): boolean {
			let navigation:
				| { openBundle?: (packageName: string) => void }
				| undefined
			try {
				navigation = ctx.get?.('pluginNavigation') as typeof navigation
			} catch {
				navigation = undefined
			}
			if (navigation === undefined || typeof navigation.openBundle !== 'function') return false
			try {
				navigation.openBundle(PACKAGE_NAME)
				return true
			} catch {
				return false
			}
		},
		canOpenBundle,
		copyText: (text: string) => copyToClipboard(text),
	}

	const fallbackT = ctx.locale.bind(LOCALE_NAMESPACE)
	const ConfigPage: ComponentType<RowConfigOwnerProps> = (props) => {
		const t = typeof props.t === 'function' ? props.t : fallbackT
		return createElement(SettingsPage, {
			view: props.view === 'page' ? 'page' : 'summary',
			form: props.form,
			host,
			t,
		})
	}

	const rowConfigSeated = (): boolean => {
		try {
			const entries = ctx.slots.entries?.('plugins.row.config')
			if (!Array.isArray(entries)) return false
			return entries.some((entry) => {
				const options = (entry as { options?: { key?: unknown; id?: unknown } } | null)?.options
				return options?.key === ROW_CONFIG_KEY || options?.id === ROW_CONFIG_KEY
			})
		} catch {
			return false
		}
	}

	const registerRowConfig = (): void => {
		if (rowConfigSeated()) return
		try {
			ctx.slots.inject('plugins.row.config', () =>
				ctx.slots.register(
					{
						name: 'plugins.row.config',
						key: ROW_CONFIG_KEY,
						locale: LOCALE_NAMESPACE,
					},
					ConfigPage,
				),
			)
		} catch (error) {
			warn(ctx, 'could not register plugins.row.config', error)
		}
	}
	// `slots.inject`/`slots.register` return the host-owned disposer and run via
	// ctx.effect internally; call them directly so the registration lives with
	// this plugin fiber (and disposes on unload/HMR).
	registerRowConfig()
	registerDockPill(ctx.slots, host, fallbackT, (message, error) => warn(ctx, message, error))

}
