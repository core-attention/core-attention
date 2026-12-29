/**
 * Bounded, permissioned append-only JSONL store (0700 dirs, 0600 files).
 *
 * @module @core-attention/runtime/storage
 */

import {
	appendFileSync,
	chmodSync,
	existsSync,
	mkdirSync,
	renameSync,
	statSync,
	unlinkSync,
} from 'node:fs'
import { dirname } from 'node:path'

export const DEFAULT_ROTATE_KEEP = 3
const MAX_ROTATED_SCAN = 64

export interface JsonlStoreOptions {
	path?: string
	maxBytes?: number
	rotateKeep?: number
}

export class JsonlStore {
	readonly path: string
	readonly maxBytes: number
	readonly rotateKeep: number
	private _ready = false

	constructor(options: JsonlStoreOptions = {}) {
		this.path = typeof options.path === 'string' ? options.path : ''
		this.maxBytes = options.maxBytes ?? 0
		this.rotateKeep = options.rotateKeep ?? DEFAULT_ROTATE_KEEP

		if (!Number.isFinite(this.maxBytes) || this.maxBytes < 0) {
			throw new RangeError(`maxBytes must be a finite number >= 0, got ${this.maxBytes}`)
		}
		if (!Number.isInteger(this.rotateKeep) || this.rotateKeep < 0) {
			throw new RangeError(`rotateKeep must be a finite integer >= 0, got ${this.rotateKeep}`)
		}
	}

	get enabled(): boolean {
		return this.path.length > 0
	}

	bytes(): number {
		if (!this.enabled) return 0
		try {
			return statSync(this.path).size
		} catch {
			return 0
		}
	}

	append(record: unknown): boolean {
		if (!this.enabled) return false

		const json = JSON.stringify(record)
		const line = `${json ?? 'null'}\n`
		const lineBytes = Buffer.byteLength(line, 'utf8')
		const existingBytes = this.bytes()

		if (this.maxBytes > 0 && existingBytes > 0 && existingBytes + lineBytes > this.maxBytes) {
			this._rotate()
		}

		this._ensureDir()
		const existed = existsSync(this.path)
		appendFileSync(this.path, line, { encoding: 'utf8', mode: 0o600 })
		if (!existed) {
			try {
				chmodSync(this.path, 0o600)
			} catch {
				// Best effort on platforms/filesystems without POSIX chmod.
			}
		}
		return true
	}

	close(): void {
		this._ready = false
	}

	private _ensureDir(): void {
		if (this._ready) return
		mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 })
		this._ready = true
	}

	private _rotate(): void {
		const keep = this.rotateKeep

		if (keep > 0) {
			for (let i = keep; i >= 1; i -= 1) {
				const source = i === 1 ? this.path : `${this.path}.${i - 1}`
				const target = `${this.path}.${i}`
				if (!existsSync(source)) continue
				if (existsSync(target)) {
					try {
						unlinkSync(target)
					} catch (err: unknown) {
						if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
					}
				}
				this._rename(source, target)
			}
		} else if (existsSync(this.path)) {
			this._rename(this.path, `${this.path}.1`)
		}

		for (let i = keep + 1; i <= keep + MAX_ROTATED_SCAN; i += 1) {
			const file = `${this.path}.${i}`
			if (!existsSync(file)) break
			try {
				unlinkSync(file)
			} catch (err: unknown) {
				if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
			}
		}
	}

	private _rename(source: string, target: string): void {
		try {
			renameSync(source, target)
		} catch (err: unknown) {
			if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
		}
	}
}
