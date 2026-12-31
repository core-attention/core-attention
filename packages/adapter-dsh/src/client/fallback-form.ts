/**
 * Fallback binding to the host `configForms` service when a row config page
 * does not receive `props.form`.
 *
 * Probes `core-attention-compaction` first, then `@core-attention/dsh`, and
 * exposes one stable `ConfigFormLike` surface for the settings page. When the
 * service is absent or neither namespace is served the snapshot stays
 * `unavailable` (read-only degradation).
 *
 * @module @core-attention/dsh/client/fallback-form
 */

import type { SettingsPathOp } from './settings-model.js'

export interface ConfigFormSnapshotLike {
	status: 'loading' | 'ready' | 'unavailable'
	value: Record<string, unknown> | undefined
	base: unknown
	user: unknown
	revision: number | undefined
	writable: boolean
}

export interface ConfigFormLike {
	getSnapshot(): ConfigFormSnapshotLike
	subscribe(listener: () => void): () => void
	mutate(ops: readonly SettingsPathOp[], expectedRevision?: number): Promise<boolean>
}

export interface ConfigFormsServiceLike {
	get(entryId: string): ConfigFormLike
}

export const FALLBACK_NAMESPACES: readonly string[] = Object.freeze([
	'core-attention-compaction',
	'@core-attention/dsh',
])

export const UNAVAILABLE_SNAPSHOT: ConfigFormSnapshotLike = Object.freeze({
	status: 'unavailable',
	value: undefined,
	base: undefined,
	user: undefined,
	revision: undefined,
	writable: false,
})

export interface FallbackFormSource extends ConfigFormLike {
	attach(forms: ConfigFormsServiceLike): void
	detach(forms?: ConfigFormsServiceLike): void
}

function snapshotsEqual(a: ConfigFormSnapshotLike, b: ConfigFormSnapshotLike): boolean {
	return (
		a.status === b.status &&
		a.value === b.value &&
		a.base === b.base &&
		a.user === b.user &&
		a.revision === b.revision &&
		a.writable === b.writable
	)
}

/** Create a reactive fallback form source; attach it when `configForms` is available. */
export function createFallbackFormSource(): FallbackFormSource {
	let service: ConfigFormsServiceLike | undefined
	let candidates: ConfigFormLike[] = []
	let unsubscribers: Array<() => void> = []
	let chosen: ConfigFormLike | undefined
	let cached: ConfigFormSnapshotLike = UNAVAILABLE_SNAPSHOT
	const listeners = new Set<() => void>()

	const notify = (): void => {
		for (const listener of [...listeners]) {
			try {
				listener()
			} catch {
				// listeners must never break the form source
			}
		}
	}

	const pick = (): { form: ConfigFormLike | undefined; snapshot: ConfigFormSnapshotLike } => {
		let loading: { form: ConfigFormLike; snapshot: ConfigFormSnapshotLike } | undefined
		for (const candidate of candidates) {
			let snapshot: ConfigFormSnapshotLike
			try {
				snapshot = candidate.getSnapshot()
			} catch {
				continue
			}
			if (snapshot.status === 'ready') return { form: candidate, snapshot }
			if (snapshot.status === 'loading' && loading === undefined) loading = { form: candidate, snapshot }
		}
		if (loading !== undefined) return loading
		const first = candidates[0]
		if (first !== undefined) {
			try {
				return { form: first, snapshot: first.getSnapshot() }
			} catch {
				// fall through
			}
		}
		return { form: undefined, snapshot: UNAVAILABLE_SNAPSHOT }
	}

	const recompute = (force = false): void => {
		const next = pick()
		chosen = next.form
		if (force || !snapshotsEqual(cached, next.snapshot)) {
			cached = next.snapshot
			notify()
		}
	}

	const handleChange = (): void => {
		recompute()
	}

	const detach = (expected?: ConfigFormsServiceLike): void => {
		if (expected !== undefined && expected !== service) return
		for (const unsubscribe of unsubscribers) {
			try {
				unsubscribe()
			} catch {
				// ignore disposer failures
			}
		}
		unsubscribers = []
		candidates = []
		service = undefined
		recompute()
	}

	const attach = (forms: ConfigFormsServiceLike): void => {
		if (forms === service) return
		detach()
		service = forms
		const nextCandidates: ConfigFormLike[] = []
		for (const namespace of FALLBACK_NAMESPACES) {
			try {
				const form = forms.get(namespace)
				if (form && typeof form.getSnapshot === 'function') nextCandidates.push(form)
			} catch {
				// ignore misbehaving service lookups
			}
		}
		candidates = nextCandidates
		unsubscribers = candidates.map((candidate) => {
			try {
				return candidate.subscribe(handleChange)
			} catch {
				return () => {}
			}
		})
		recompute(true)
	}

	return {
		attach,
		detach,
		getSnapshot: () => cached,
		subscribe(listener) {
			listeners.add(listener)
			return () => {
				listeners.delete(listener)
			}
		},
		mutate(ops, expectedRevision) {
			if (chosen === undefined) return Promise.resolve(false)
			return chosen.mutate(ops, expectedRevision)
		},
	}
}
