/**
 * Small accessible form controls used by the settings page. All colors come
 * from injected `ca-*` classes (host `--dsw-*` tokens).
 */
import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { addWorkspacePaths, isAbsoluteWorkspacePath } from '../settings-model.js'

export function CheckIcon({ size = 15 }: { size?: number }): ReactNode {
	return (
		<svg width={size} height={size} viewBox="0 0 15 15" aria-hidden="true" focusable="false">
			<path
				d="m3 7.5 3 3 6-6"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.8"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	)
}

export function CheckCircleIcon({ size = 14 }: { size?: number }): ReactNode {
	return (
		<svg width={size} height={size} viewBox="0 0 14 14" aria-hidden="true" focusable="false">
			<path
				d="m3 7.4 2.5 2.5L11 4.4"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	)
}

export function ChevronRightIcon({ size = 12, className }: { size?: number; className?: string }): ReactNode {
	return (
		<svg className={className} width={size} height={size} viewBox="0 0 12 12" aria-hidden="true" focusable="false">
			<path
				d="M4.5 2.5 8 6l-3.5 3.5"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.4"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	)
}

export function WarnIcon({ size = 14 }: { size?: number }): ReactNode {
	return (
		<svg width={size} height={size} viewBox="0 0 14 14" aria-hidden="true" focusable="false">
			<path
				d="M7 1.8 12.4 11.2H1.6L7 1.8Z"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.2"
				strokeLinejoin="round"
			/>
			<path d="M7 5.2v2.9M7 9.8v.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
		</svg>
	)
}

export function ShieldIcon({ size = 14 }: { size?: number }): ReactNode {
	return (
		<svg width={size} height={size} viewBox="0 0 14 14" aria-hidden="true" focusable="false">
			<path
				d="M7 1.5 12 3.6v3.5c0 2.7-2 4.6-5 5.4-3-.8-5-2.7-5-5.4V3.6L7 1.5Z"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.2"
				strokeLinejoin="round"
			/>
			<path d="M7 4.4v2.7M7 9.3v.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
		</svg>
	)
}

export function DotIcon({ size = 14 }: { size?: number }): ReactNode {
	return (
		<svg width={size} height={size} viewBox="0 0 14 14" aria-hidden="true" focusable="false">
			<circle cx="7" cy="7" r="2.2" fill="currentColor" />
		</svg>
	)
}

export interface SectionProps {
	id: string
	title: string
	subtitle?: string
	extra?: ReactNode
	children: ReactNode
}

export function Section({ id, title, subtitle, extra, children }: SectionProps): ReactNode {
	return (
		<section className="ca-section" aria-labelledby={id}>
			<div className="ca-section-head">
				<div>
					<h2 className="ca-section-title" id={id}>
						{title}
					</h2>
					{subtitle ? <p className="ca-section-sub">{subtitle}</p> : null}
				</div>
				{extra ? <div className="ca-section-extra">{extra}</div> : null}
			</div>
			{children}
		</section>
	)
}

export interface SwitchRowProps {
	id: string
	label: string
	description?: string
	checked: boolean
	onChange: (next: boolean) => void
	disabled?: boolean
	error?: string
	ariaControls?: string
	ariaExpanded?: boolean
}

export function SwitchRow({
	id,
	label,
	description,
	checked,
	onChange,
	disabled = false,
	error,
	ariaControls,
	ariaExpanded,
}: SwitchRowProps): ReactNode {
	const errorId = `${id}-error`
	const describedBy = error ? errorId : undefined
	return (
		<div className="ca-row">
			<div className="ca-row-text">
				<label className="ca-row-label" htmlFor={id}>
					{label}
				</label>
				{description ? <span className="ca-row-desc">{description}</span> : null}
				{error ? (
					<span className="ca-field-error" id={errorId} role="alert">
						{error}
					</span>
				) : null}
			</div>
			<div className="ca-row-control">
				<label className="ca-switch">
					<input
						id={id}
						type="checkbox"
						role="switch"
						checked={checked}
						disabled={disabled}
						aria-describedby={describedBy}
						aria-controls={ariaControls}
						aria-expanded={ariaExpanded}
						onChange={(event) => {
							onChange(event.target.checked)
						}}
					/>
					<span className="ca-track" />
				</label>
			</div>
		</div>
	)
}

export interface SegmentedOption {
	value: string
	label: string
}

export interface SegmentedProps {
	labelledBy: string
	value: string
	options: readonly SegmentedOption[]
	onChange: (value: string) => void
	disabled?: boolean
}

export function Segmented({ labelledBy, value, options, onChange, disabled = false }: SegmentedProps): ReactNode {
	const buttonRefs = useRef<Array<HTMLButtonElement | null>>([])
	const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
		if (disabled || options.length === 0) return
		let nextIndex: number | null = null
		if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (index + 1) % options.length
		else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
			nextIndex = (index - 1 + options.length) % options.length
		} else if (event.key === 'Home') nextIndex = 0
		else if (event.key === 'End') nextIndex = options.length - 1
		if (nextIndex === null) return
		event.preventDefault()
		const next = options[nextIndex]
		if (next === undefined) return
		onChange(next.value)
		buttonRefs.current[nextIndex]?.focus()
	}
	return (
		<div className="ca-segmented" role="group" aria-labelledby={labelledBy}>
			{options.map((option, index) => (
				<button
					key={option.value}
					ref={(element) => {
						buttonRefs.current[index] = element
					}}
					type="button"
					aria-pressed={value === option.value}
					disabled={disabled}
					onClick={() => {
						onChange(option.value)
					}}
					onKeyDown={(event) => {
						onKeyDown(event, index)
					}}
				>
					{option.label}
				</button>
			))}
		</div>
	)
}

function describedBy(...ids: Array<string | undefined>): string | undefined {
	const parts = ids.filter((id): id is string => id !== undefined && id !== '')
	return parts.length > 0 ? parts.join(' ') : undefined
}

export interface NumberFieldProps {
	id: string
	label: string
	value: number | null
	onChange: (value: number | null) => void
	min?: number
	max?: number
	step?: number
	unit?: string
	hint?: string
	error?: string
	disabled?: boolean
	nullable?: boolean
	placeholder?: string
	inputMode?: 'numeric' | 'decimal'
}

export function NumberField({
	id,
	label,
	value,
	onChange,
	min,
	max,
	step,
	unit,
	hint,
	error,
	disabled = false,
	nullable = false,
	placeholder,
	inputMode = 'numeric',
}: NumberFieldProps): ReactNode {
	const inputRef = useRef<HTMLInputElement>(null)
	const [text, setText] = useState(value === null ? '' : String(value))
	const hintId = hint ? `${id}-hint` : undefined
	const errorId = error ? `${id}-error` : undefined

	useEffect(() => {
		if (typeof document !== 'undefined' && document.activeElement === inputRef.current) return
		setText(value === null ? '' : String(value))
	}, [value])

	const handleChange = (raw: string): void => {
		setText(raw)
		const trimmed = raw.trim()
		if (trimmed === '') {
			onChange(nullable ? null : 0)
			return
		}
		const parsed = Number(trimmed)
		if (Number.isFinite(parsed)) onChange(parsed)
	}

	const handleBlur = (): void => {
		const trimmed = text.trim()
		if (trimmed === '') {
			setText(nullable ? '' : String(value ?? 0))
			return
		}
		const parsed = Number(trimmed)
		if (!Number.isFinite(parsed)) {
			setText(value === null ? '' : String(value))
			return
		}
		setText(String(parsed))
	}

	return (
		<div className="ca-field">
			<label className="ca-field-label" htmlFor={id}>
				{label}
			</label>
			<div className={unit ? 'ca-input-wrap' : undefined}>
				<input
					ref={inputRef}
					id={id}
					className="ca-input ca-tabular"
					type="number"
					inputMode={inputMode}
					value={text}
					min={min}
					max={max}
					step={step}
					placeholder={placeholder}
					disabled={disabled}
					aria-invalid={error ? true : undefined}
					aria-describedby={describedBy(hintId, errorId)}
					onChange={(event) => {
						handleChange(event.target.value)
					}}
					onBlur={handleBlur}
				/>
				{unit ? <span className="ca-input-suffix">{unit}</span> : null}
			</div>
			{hint ? (
				<span className="ca-field-hint" id={hintId}>
					{hint}
				</span>
			) : null}
			{error ? (
				<span className="ca-field-error" id={errorId} role="alert">
					{error}
				</span>
			) : null}
		</div>
	)
}

export interface TextFieldProps {
	id: string
	label: string
	value: string
	onChange: (value: string) => void
	type?: 'text' | 'url' | 'password'
	placeholder?: string
	hint?: ReactNode
	error?: string
	disabled?: boolean
	mono?: boolean
	autoComplete?: string
	className?: string
}

export function TextField({
	id,
	label,
	value,
	onChange,
	type = 'text',
	placeholder,
	hint,
	error,
	disabled = false,
	mono = false,
	autoComplete,
	className,
}: TextFieldProps): ReactNode {
	const hintId = hint ? `${id}-hint` : undefined
	const errorId = error ? `${id}-error` : undefined
	return (
		<div className={className ?? 'ca-field'}>
			<label className="ca-field-label" htmlFor={id}>
				{label}
			</label>
			<input
				id={id}
				className={mono ? 'ca-input mono' : 'ca-input'}
				type={type}
				value={value}
				placeholder={placeholder}
				disabled={disabled}
				autoComplete={autoComplete ?? (type === 'password' ? 'new-password' : 'off')}
				spellCheck={type === 'text' && mono ? false : undefined}
				aria-invalid={error ? true : undefined}
				aria-describedby={describedBy(hintId, errorId)}
				onChange={(event) => {
					onChange(event.target.value)
				}}
			/>
			{hint ? (
				<span className="ca-field-hint" id={hintId}>
					{hint}
				</span>
			) : null}
			{error ? (
				<span className="ca-field-error" id={errorId} role="alert">
					{error}
				</span>
			) : null}
		</div>
	)
}

export interface TagListProps {
	id: string
	label: string
	values: readonly string[]
	onChange: (values: string[]) => void
	disabled?: boolean
	placeholder?: string
	addLabel: string
	emptyLabel: string
	hint?: string
	error?: string
	removeLabel: (path: string) => string
	inputAriaLabel?: string
	isValidEntry?: (value: string) => boolean
	invalidMessage?: string
}

export function TagList({
	id,
	label,
	values,
	onChange,
	disabled = false,
	placeholder,
	addLabel,
	emptyLabel,
	hint,
	error,
	removeLabel,
	inputAriaLabel,
	isValidEntry = isAbsoluteWorkspacePath,
	invalidMessage,
}: TagListProps): ReactNode {
	const inputId = id
	const [draft, setDraft] = useState('')
	const [localError, setLocalError] = useState<string | null>(null)
	const inputRef = useRef<HTMLInputElement>(null)
	const hintId = hint ? `${id}-hint` : undefined
	const errorId = error || localError ? `${id}-error` : undefined

	const showError = error ?? localError ?? undefined

	const add = (raw: string): void => {
		const candidates = raw
			.split(/[\n,]+/)
			.map((entry) => entry.trim())
			.filter((entry) => entry !== '')
		if (candidates.length === 0) return
		const invalid = candidates.find((candidate) => !isValidEntry(candidate))
		if (invalid !== undefined) {
			setLocalError(invalidMessage ?? null)
			inputRef.current?.focus()
			return
		}
		setLocalError(null)
		onChange(addWorkspacePaths(values, raw))
		setDraft('')
	}

	const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
		if (event.key === 'Enter') {
			event.preventDefault()
			add(draft)
		}
	}

	return (
		<div className="ca-field">
			<label className="ca-field-label" htmlFor={inputId}>
				{label}
			</label>
			<div className="ca-inline-add">
				<input
					ref={inputRef}
					id={inputId}
					className="ca-input"
					type="text"
					value={draft}
					placeholder={placeholder}
					disabled={disabled}
					aria-label={inputAriaLabel}
					aria-invalid={showError ? true : undefined}
					aria-describedby={describedBy(hintId, errorId)}
					onChange={(event) => {
						setDraft(event.target.value)
						if (localError !== null) setLocalError(null)
					}}
					onKeyDown={onKeyDown}
					onPaste={(event) => {
						const pasted = event.clipboardData.getData('text')
						if (/[\n,]/.test(pasted)) {
							event.preventDefault()
							add(draft.trim() === '' ? pasted : `${draft}\n${pasted}`)
						}
					}}
				/>
				<button
					type="button"
					className="ca-btn ca-btn-secondary ca-btn-sm"
					disabled={disabled || draft.trim() === ''}
					onClick={() => {
						add(draft)
					}}
				>
					{addLabel}
				</button>
			</div>
			{values.length === 0 ? (
				<span className="ca-field-hint">{emptyLabel}</span>
			) : (
				<div className="ca-workspaces" aria-label={label}>
					{values.map((entry) => (
						<span className="ca-workspace-chip" key={entry}>
							{entry}
							<button
								type="button"
								disabled={disabled}
								aria-label={removeLabel(entry)}
								onClick={() => {
									onChange(values.filter((value) => value !== entry))
								}}
							>
								×
							</button>
						</span>
					))}
				</div>
			)}
			{hint ? (
				<span className="ca-field-hint" id={hintId}>
					{hint}
				</span>
			) : null}
			{showError ? (
				<span className="ca-field-error" id={errorId} role="alert">
					{showError}
				</span>
			) : null}
		</div>
	)
}
