#!/usr/bin/env node
// Entry point of the `yajob` CLI (`pnpm yajob <command>`). The REST API starts from `main.ts`.
import 'reflect-metadata';

import { runCli } from './cli/run-cli.js';

process.exitCode = await runCli(process.argv.slice(2));
