/**
 * Bundle the DSH client entry (`src/client/index.tsx`) into a lazy-CJS
 * module-loader registration at `dist/client.js`.
 *
 * The wrapper matches the host module loader contract:
 *   window.__ModuleLoader__.load({ id, factory: (require) => ... })
 * React and react-dom stay external and are resolved by the host loader.
 */
import { build } from 'esbuild'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const distDir = resolve(root, 'dist')
const outFile = resolve(distDir, 'client.js')

const MODULE_ID = '@core-attention/dsh'

const result = await build({
	absWorkingDir: root,
	entryPoints: ['src/client/index.tsx'],
	bundle: true,
	write: false,
	format: 'cjs',
	platform: 'browser',
	target: ['es2022'],
	jsx: 'automatic',
	external: ['react', 'react-dom', 'react/jsx-runtime'],
	legalComments: 'none',
	logLevel: 'warning',
})

const output = result.outputFiles?.[0]
if (!output) throw new Error('build-client: esbuild produced no output')
const body = output.text

const wrapped =
	`window.__ModuleLoader__.load({\n` +
	`  id: ${JSON.stringify(MODULE_ID)},\n` +
	`  factory: (require) => {\n` +
	`    var module = { exports: {} };\n` +
	`    var exports = module.exports;\n` +
	body +
	`\n    return module.exports;\n` +
	`  }\n` +
	`});\n`

mkdirSync(distDir, { recursive: true })
writeFileSync(outFile, wrapped, 'utf8')
console.log(`build-client: wrote ${outFile} (${Buffer.byteLength(wrapped)} bytes)`)
