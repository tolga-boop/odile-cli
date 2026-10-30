#!/usr/bin/env node
import { main } from '../lib/odile.mjs'

process.exitCode = await main(process.argv.slice(2))
