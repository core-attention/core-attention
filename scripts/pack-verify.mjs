#!/usr/bin/env node
/**
 * Release preflight verifier for packed `@core-attention/*` tarballs.
 *
 * Usage:
 *   node scripts/pack-verify.mjs <tarball-dir> [--expect-version 0.1.0]
 *
 * Verifies:
 *   - All 5 publishable `@core-attention/*` tarballs exist and share one version
 *   - `workspace:` protocol specifiers are fully rewritten by `pnpm pack`
 *   - `publishConfig.access === 'public'` on every package
 *   - Required files (`LICENSE`, `README.md`, `dist/index.js`, `dist/index.d.ts`,
 *     plus `cordis.patch.yml` & `locale/*.json` for `@core-attention/dsh`,
 *     `dist/bin.js` shebang for `@core-attention/cli`) are packed
 *   - `@deepseek-ai/*` stays strictly in `peerDependencies` (never `dependencies`)
 *   - Zero forbidden/private strings appear in packed manifests or READMEs
 */

import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const EXPECTED_PACKAGES = [
	'@core-attention/core',
	'@core-attention/runtime',
	'@core-attention/retriever-hybrid',
	'@core-attention/dsh',
	'@core-attention/cli',
]

// Assembled as fragments so this verifier itself never contains literal strings.
const FORBIDDEN = ['deep' + 'forget', 'open' + 'tby', 'gca' + 'ble', 'tby' + '_api_key', 'magic' + 'dian']

function fail(message) {
	console.error(`pack-verify FAIL: ${message}`)
	process.exit(1)
}

function tarList(tgzPath) {
	return execFileSync('tar', ['-tzf', tgzPath], { encoding: 'utf8' })
		.split(/\r?\n/)
		.map((s) => s.trim())
		.filter(Boolean)
}

function tarRead(tgzPath, entry) {
	return execFileSync('tar', ['-xOf', tgzPath, entry], { encoding: 'utf8' })
}

const argv = process.argv.slice(2)
const dirArg = argv.find((a) => !a.startsWith('-'))
if (!dirArg) {
	fail('Usage: node scripts/pack-verify.mjs <tarball-dir> [--expect-version <ver>]')
}
let expectVersion = null
const vIdx = argv.indexOf('--expect-version')
if (vIdx >= 0 && argv[vIdx + 1]) {
	expectVersion = argv[vIdx + 1].replace(/^v/, '')
}

const dir = resolve(dirArg)
const tarballs = readdirSync(dir)
	.filter((f) => f.endsWith('.tgz'))
	.sort()
	.map((f) => join(dir, f))

if (tarballs.length === 0) {
	fail(`no .tgz files found in ${dir}`)
}

const found = new Map()
const versions = new Set()

for (const tgz of tarballs) {
	const entries = new Set(tarList(tgz))
	if (!entries.has('package/package.json')) {
		fail(`${tgz}: missing package/package.json`)
	}
	const pkgText = tarRead(tgz, 'package/package.json')
	const pkg = JSON.parse(pkgText)
	const name = pkg.name
	found.set(name, { tgz, pkg, entries })
	versions.add(pkg.version)

	if (pkg.private === true) {
		fail(`${name}: marked private: true`)
	}
	if (pkg.publishConfig?.access !== 'public') {
		fail(`${name}: publishConfig.access must be "public", got ${JSON.stringify(pkg.publishConfig)}`)
	}

	// Verify no workspace:* specifiers leaked into packed manifest.
	for (const section of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
		const deps = pkg[section] ?? {}
		for (const [depName, range] of Object.entries(deps)) {
			if (String(range).startsWith('workspace:')) {
				fail(`${name}: unresolved ${section}.${depName} = ${range}`)
			}
		}
	}

	// Verify common required files.
	for (const required of ['package/LICENSE', 'package/README.md', 'package/dist/index.js', 'package/dist/index.d.ts']) {
		if (!entries.has(required)) {
			fail(`${name}: missing required packed file ${required}`)
		}
	}

	// Verify no test or tsbuildinfo leakage.
	for (const entry of entries) {
		if (entry.endsWith('.tsbuildinfo') || entry.startsWith('package/tests/')) {
			fail(`${name}: unexpected file in tarball: ${entry}`)
		}
	}

	// Package-specific invariants.
	if (name === '@core-attention/dsh') {
		for (const req of ['package/cordis.patch.yml', 'package/locale/en.json', 'package/locale/zh.json', 'package/dist/client.js']) {
			if (!entries.has(req)) fail(`${name}: missing ${req}`)
		}
		const clientText = tarRead(tgz, 'package/dist/client.js')
		if (!clientText.includes('window.__ModuleLoader__.load') || !clientText.includes('@core-attention/dsh')) {
			fail(`${name}: dist/client.js is not a valid DSH client bundle`)
		}
		const clientExport = pkg.exports?.['./client']
		const clientTarget = typeof clientExport === 'string' ? clientExport : clientExport?.default
		if (clientTarget !== './dist/client.js') {
			fail(`${name}: exports["./client"] must target ./dist/client.js, got ${JSON.stringify(clientExport)}`)
		}
		if (pkg.dsh?.client?.platform !== 'web') {
			fail(`${name}: dsh.client.platform must be "web"`)
		}
		for (const depName of Object.keys(pkg.dependencies ?? {})) {
			if (depName.startsWith('@deepseek-ai/')) {
				fail(`${name}: ${depName} must stay in peerDependencies, never dependencies`)
			}
		}
		const patchText = tarRead(tgz, 'package/cordis.patch.yml')
		if (!patchText.includes('sessionScope: all')) {
			fail(`${name}: expected cordis.patch.yml to set sessionScope: all`)
		}
	}

	if (name === '@core-attention/cli') {
		if (!entries.has('package/dist/bin.js')) {
			fail(`${name}: missing package/dist/bin.js`)
		}
		const binText = tarRead(tgz, 'package/dist/bin.js')
		if (!binText.startsWith('#!/usr/bin/env node')) {
			fail(`${name}: dist/bin.js missing node shebang`)
		}
		if (pkg.bin?.['core-attention'] !== './dist/bin.js') {
			fail(`${name}: bin.core-attention mismatch`)
		}
	}

	// Hygiene check on manifest, README, and LICENSE.
	for (const checkFile of ['package/package.json', 'package/README.md', 'package/LICENSE']) {
		const content = tarRead(tgz, checkFile).toLowerCase()
		for (const token of FORBIDDEN) {
			if (content.includes(token)) {
				fail(`${name}: forbidden string detected in ${checkFile}`)
			}
		}
	}
}

for (const expected of EXPECTED_PACKAGES) {
	if (!found.has(expected)) {
		fail(`missing expected tarball for ${expected}`)
	}
}

if (versions.size !== 1) {
	fail(`inconsistent package versions across tarballs: ${[...versions].join(', ')}`)
}
const [releaseVersion] = [...versions]
if (expectVersion && releaseVersion !== expectVersion) {
	fail(`version mismatch: tag expects ${expectVersion}, packages have ${releaseVersion}`)
}

console.log(`pack-verify OK: ${EXPECTED_PACKAGES.length} packages verified at v${releaseVersion}:`)
for (const name of EXPECTED_PACKAGES) {
	const { pkg, entries } = found.get(name)
	const deps = Object.entries(pkg.dependencies ?? {})
		.map(([k, v]) => `${k}@${v}`)
		.join(', ')
	console.log(`  - ${name}@${pkg.version} (${entries.size} files${deps ? `; deps: ${deps}` : '; zero deps'})`)
}
