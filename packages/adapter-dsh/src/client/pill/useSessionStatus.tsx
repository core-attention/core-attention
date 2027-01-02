/**
 * React data hook for the runtime status pill.
 *
 * Owns the `/session-status` request lifecycle: initial load on mount/session
 * change, 3s polling only while the popover is open, refresh on visibility and
 * session activity changes, abort/timer cleanup, single in-flight request with
 * latest-request race protection, and last-successful-data retention on errors.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { HostApiError, isAbortedError } from '../host-api.js'
import type { HostApi, SessionControlResult } from '../host-api.js'
import { normalizeSessionStatus } from './pill-model.js'
import type { NormalizedSessionStatus } from './pill-model.js'

export interface SessionStatusError {
	code: string
	message: string
}

export interface SessionStatusState {
	data: NormalizedSessionStatus | null
	loading: boolean
	error: SessionStatusError | null
}

export interface UseSessionStatusOptions {
	sessionId: string | undefined
	api: HostApi
	enabled: boolean
	popoverOpen: boolean
	activityKey?: string
	pollIntervalMs?: number
}

export interface UseSessionStatusResult {
	view: NormalizedSessionStatus | null
	loading: boolean
	error: SessionStatusError | null
	refresh: () => Promise<void>
	applyControlResult: (result: SessionControlResult) => void
	patchView: (patch: Partial<NormalizedSessionStatus>, expectedSessionId?: string) => void
}

function toSessionError(error: unknown): SessionStatusError {
	if (error instanceof HostApiError) return { code: error.code, message: error.message }
	if (error instanceof Error) return { code: 'unavailable', message: error.message }
	return { code: 'unavailable', message: String(error) }
}

export function useSessionStatus(options: UseSessionStatusOptions): UseSessionStatusResult {
	const { sessionId, api, enabled, popoverOpen, activityKey } = options
	const pollIntervalMs = Math.max(500, options.pollIntervalMs ?? 3000)

	const [state, setState] = useState<SessionStatusState>({ data: null, loading: false, error: null })
	const mountedRef = useRef(true)
	const enabledRef = useRef(enabled && typeof sessionId === 'string' && sessionId !== '')
	const sessionRef = useRef(sessionId)
	const controllerRef = useRef<AbortController | null>(null)
	const seqRef = useRef(0)
	const lastActivityRef = useRef<string | undefined>(undefined)

	enabledRef.current = enabled && typeof sessionId === 'string' && sessionId !== ''

	const abortCurrent = useCallback((): void => {
		const controller = controllerRef.current
		controllerRef.current = null
		if (controller !== null) {
			try {
				controller.abort()
			} catch {
				// ignore abort failures
			}
		}
	}, [])

	const performLoad = useCallback(
		async (): Promise<void> => {
			const id = sessionRef.current
			if (id === undefined || id === '' || !enabledRef.current || !mountedRef.current) return
			// At most one in-flight request: abort the previous one before starting.
			abortCurrent()
			const seq = seqRef.current + 1
			seqRef.current = seq
			const controller = new AbortController()
			controllerRef.current = controller
			setState((previous) => ({ ...previous, loading: true }))
			try {
				const raw = await api.sessionStatus(id, { signal: controller.signal })
				if (
					!mountedRef.current ||
					seq !== seqRef.current ||
					sessionRef.current !== id ||
					controller.signal.aborted
				) {
					return
				}
				const view = normalizeSessionStatus(raw, id)
				setState({ data: view, loading: false, error: null })
			} catch (error) {
				if (!mountedRef.current || seq !== seqRef.current || sessionRef.current !== id) {
					return
				}
				if (controller.signal.aborted || isAbortedError(error)) {
					// Aborted by popover close/disable with no replacement request: clear busy.
					setState((previous) => ({ ...previous, loading: false }))
					return
				}
				setState((previous) => ({ ...previous, loading: false, error: toSessionError(error) }))
			} finally {
				if (controllerRef.current === controller) controllerRef.current = null
			}
		},
		[abortCurrent, api],
	)

	// Mounted lifecycle: abort in-flight requests and timers on unmount.
	useEffect(() => {
		mountedRef.current = true
		return () => {
			mountedRef.current = false
			seqRef.current += 1
			abortCurrent()
		}
	}, [abortCurrent])

	// Initial load and reset on session / visibility-enabled changes.
	useEffect(() => {
		sessionRef.current = sessionId
		lastActivityRef.current = undefined
		seqRef.current += 1
		abortCurrent()
		setState({ data: null, loading: false, error: null })
		if (sessionId !== undefined && sessionId !== '' && enabled) {
			void performLoad()
		}
		return () => {
			seqRef.current += 1
			abortCurrent()
		}
	}, [sessionId, enabled, performLoad, abortCurrent])

	// Poll only while the popover is open; refresh immediately when it opens.
	useEffect(() => {
		if (!popoverOpen || sessionId === undefined || sessionId === '' || !enabled) return
		void performLoad()
		const timer = setInterval(() => {
			void performLoad()
		}, pollIntervalMs)
		return () => {
			clearInterval(timer)
			abortCurrent()
		}
	}, [popoverOpen, sessionId, enabled, pollIntervalMs, performLoad, abortCurrent])

	// Refresh when the tab/window becomes visible again.
	useEffect(() => {
		if (sessionId === undefined || sessionId === '' || !enabled) return
		if (typeof document === 'undefined') return
		const onVisibility = (): void => {
			if (document.visibilityState === 'visible') void performLoad()
		}
		document.addEventListener('visibilitychange', onVisibility)
		return () => {
			document.removeEventListener('visibilitychange', onVisibility)
		}
	}, [sessionId, enabled, performLoad])

	// Refresh once when the standard session activity (running/idle/open) changes.
	useEffect(() => {
		const previous = lastActivityRef.current
		lastActivityRef.current = activityKey
		if (previous === undefined || activityKey === undefined || previous === activityKey) return
		if (sessionId === undefined || sessionId === '' || !enabled) return
		void performLoad()
	}, [activityKey, sessionId, enabled, performLoad])

	const refresh = useCallback((): Promise<void> => performLoad(), [performLoad])

	const applyControlResult = useCallback((result: SessionControlResult): void => {
		const id = sessionRef.current
		if (id === undefined || id === '') return
		if (typeof result.sessionId === 'string' && result.sessionId !== '' && result.sessionId !== id) return
		setState((previous) => {
			if (previous.data === null || previous.data.sessionId !== id) return previous
			return {
				...previous,
				data: {
					...previous.data,
					available: result.available !== false,
					frozen: result.frozen === true,
					overridePreset:
						typeof result.overridePreset === 'string' && result.overridePreset.trim() !== ''
							? result.overridePreset.trim()
							: null,
					effectivePreset:
						typeof result.effectivePreset === 'string' && result.effectivePreset.trim() !== ''
							? result.effectivePreset.trim()
							: previous.data.effectivePreset,
					clampedFrom: null,
				},
			}
		})
	}, [])

	const patchView = useCallback(
		(patch: Partial<NormalizedSessionStatus>, expectedSessionId?: string): void => {
			setState((previous) => {
				if (previous.data === null) return previous
				if (expectedSessionId !== undefined && previous.data.sessionId !== expectedSessionId) return previous
				return { ...previous, data: { ...previous.data, ...patch } }
			})
		},
		[],
	)

	return {
		view: state.data,
		loading: state.loading,
		error: state.error,
		refresh,
		applyControlResult,
		patchView,
	}
}
