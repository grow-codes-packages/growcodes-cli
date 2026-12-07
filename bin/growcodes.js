#!/usr/bin/env node
// Thin launcher for the compiled CLI (dist/main.js).
import { main } from '../dist/main.js';

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  () => {
    process.exitCode = 1;
  },
);
