/**
 * Inline SVG icons used by the runtime status pill and popover.
 * All icons use `currentColor` so they follow host light/dark tokens.
 */
import type { ReactNode } from 'react'

export function PauseIcon({ size = 10 }: { size?: number }): ReactNode {
	return (
		<svg width={size} height={size} viewBox="0 0 10 10" aria-hidden="true" focusable="false">
			<rect x="2" y="1.5" width="2.2" height="7" rx="0.6" fill="currentColor" />
			<rect x="5.8" y="1.5" width="2.2" height="7" rx="0.6" fill="currentColor" />
		</svg>
	)
}

export function RetryIcon({ size = 13 }: { size?: number }): ReactNode {
	return (
		<svg width={size} height={size} viewBox="0 0 14 14" aria-hidden="true" focusable="false">
			<path
				d="M11.5 7a4.5 4.5 0 1 1-1.4-3.25"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.4"
				strokeLinecap="round"
			/>
			<path d="M10.4 1.6v2.9H7.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
		</svg>
	)
}

export function CloseIcon({ size = 14 }: { size?: number }): ReactNode {
	return (
		<svg width={size} height={size} viewBox="0 0 14 14" aria-hidden="true" focusable="false">
			<path
				d="m3.2 3.2 7.6 7.6M10.8 3.2l-7.6 7.6"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
			/>
		</svg>
	)
}

export function ExternalLinkIcon({ size = 12 }: { size?: number }): ReactNode {
	return (
		<svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true" focusable="false">
			<path
				d="M5 2H2.5A.5.5 0 0 0 2 2.5v7a.5.5 0 0 0 .5.5h7a.5.5 0 0 0 .5-.5V7"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.2"
				strokeLinecap="round"
			/>
			<path d="M7 2h3v3M10 2 5.5 6.5" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
		</svg>
	)
}
