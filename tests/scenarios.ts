/**
 * Test scenario definitions.
 *
 * Each scenario runs a command through both direct PTY and proxied PTY,
 * then compares the final screen states cell-by-cell.
 */

import type { TestScenario } from './harness';
import * as path from 'path';
import * as fs from 'fs';

const fixtureDir = path.resolve(__dirname, 'fixtures');

/**
 * Resolve bash command — on Windows, find Git Bash explicitly
 * since cmd.exe may not have it in PATH or may find WSL bash.
 */
function resolveBash(): string {
  if (process.platform !== 'win32') return 'bash';

  const candidates = [
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  // Fall back to bare 'bash' and hope PATH resolves it
  return 'bash';
}

const bashCmd = resolveBash();

export const scenarios: TestScenario[] = [
  // === Basic Output ===
  {
    name: 'Simple echo',
    command: 'echo',
    args: ['Hello, claude-chill-win!'],
    idleTimeout: 1000,
    maxTimeout: 8000,
  },

  {
    name: 'Multi-line output',
    // On Windows, cmd.exe doesn't interpret \n — use bash for actual multi-line
    command: bashCmd,
    args: ['-c', 'echo "Line 1"; echo "Line 2"; echo "Line 3"; echo "Line 4"; echo "Line 5"'],
    idleTimeout: 1000,
    maxTimeout: 8000,
  },

  // === ANSI Colors ===
  {
    name: 'ANSI color codes (16-color + extended + truecolor)',
    command: bashCmd,
    args: [path.join(fixtureDir, 'ansi-colors.sh')],
    idleTimeout: 1000,
    maxTimeout: 8000,
  },

  // === Cursor Movement ===
  {
    name: 'Cursor movement and repositioning',
    command: bashCmd,
    args: [path.join(fixtureDir, 'cursor-movement.sh')],
    idleTimeout: 1000,
    maxTimeout: 8000,
  },

  // === Rapid Output ===
  {
    name: 'Rapid output (50 lines burst)',
    command: bashCmd,
    args: [path.join(fixtureDir, 'rapid-output.sh')],
    idleTimeout: 2000,
    maxTimeout: 10000,
  },

  // === Wide Characters ===
  {
    name: 'Long line wrapping',
    command: 'echo',
    args: ['A'.repeat(200)],
    cols: 80,
    rows: 24,
    idleTimeout: 1000,
    maxTimeout: 8000,
  },

  // === Empty Output ===
  {
    name: 'Command with no output (true)',
    command: 'true',
    args: [],
    idleTimeout: 1000,
    maxTimeout: 5000,
  },

  // === Claude Code (non-interactive) ===
  {
    name: 'Claude Code version check',
    command: 'claude',
    args: ['--version'],
    idleTimeout: 2000,
    maxTimeout: 10000,
    skip: false, // Set to true if claude is not installed
  },

  {
    name: 'Claude Code one-shot prompt',
    command: 'claude',
    args: ['-p', 'respond with exactly: PROXY_TEST_OK'],
    idleTimeout: 5000,
    maxTimeout: 30000,
    skip: true, // Enable manually — costs API credits
  },
];
