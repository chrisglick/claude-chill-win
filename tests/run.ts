#!/usr/bin/env node
/**
 * Test runner entry point.
 *
 * Usage:
 *   npx tsx tests/run.ts                    # Run all non-skipped scenarios
 *   npx tsx tests/run.ts --include-claude   # Include Claude Code scenarios
 *   npx tsx tests/run.ts --scenario "echo"  # Run matching scenarios only
 */

import { runAllScenarios } from './harness';
import { scenarios } from './scenarios';

const args = process.argv.slice(2);
const includeClaude = args.includes('--include-claude');
const scenarioFilter = args.find((_, i, a) => a[i - 1] === '--scenario');

let active = [...scenarios];

// Enable Claude scenarios if requested
if (includeClaude) {
  active = active.map(s => {
    if (s.command === 'claude') {
      return { ...s, skip: false };
    }
    return s;
  });
}

// Filter by name if specified
if (scenarioFilter) {
  active = active.filter(s =>
    s.name.toLowerCase().includes(scenarioFilter.toLowerCase())
  );
}

console.log('╔══════════════════════════════════════════════════════════╗');
console.log('║        claude-chill-win A/B Test Suite                  ║');
console.log('║                                                        ║');
console.log('║  Compares direct PTY vs proxied PTY screen states      ║');
console.log('║  cell-by-cell (char + fg + bg + bold + italic + uline) ║');
console.log('╚══════════════════════════════════════════════════════════╝');

runAllScenarios(active);
