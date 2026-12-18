#!/usr/bin/env node
// Minimal devin CLI stub: exits 0 immediately for any invocation.
// Used by integration tests that exercise shell scripts invoking the devin CLI.
if (process.argv.includes('models') && process.argv.includes('list')) {
  console.log('swe-2-high  SWE-2 High  [262K context, Free]');
}
process.exit(0);
