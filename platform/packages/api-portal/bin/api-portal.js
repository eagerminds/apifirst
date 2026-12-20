#!/usr/bin/env node
// api-portal: writes the project of the corporate portal, which gathers the published portals of several APIs (see portal.yaml).
import { portalMain } from '../dist/src/portal.js';

process.exitCode = await portalMain(process.argv.slice(2));
