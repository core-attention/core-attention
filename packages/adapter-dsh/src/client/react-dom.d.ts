/**
 * Minimal ambient declaration for `react-dom`'s `createPortal`, which the pill
 * popover uses to portal into `document.body`. `@types/react-dom` is not a
 * dependency; React itself stays an external peer resolved by the host loader.
 */
declare module 'react-dom' {
	import type { ReactNode, ReactPortal } from 'react'
	export function createPortal(
		children: ReactNode,
		container: Element | DocumentFragment,
		key?: string | null,
	): ReactPortal
}
