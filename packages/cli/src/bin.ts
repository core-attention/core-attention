#!/usr/bin/env node
/**
 * Executable shim for `@core-attention/cli`.
 */

import { runCli } from './cli.js'

process.exitCode = runCli(process.argv.slice(2))
