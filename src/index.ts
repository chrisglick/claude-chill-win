#!/usr/bin/env node
/**
 * claude-chill-win
 *
 * PTY proxy that fixes Claude Code's terminal scroll-jumping on Windows.
 * Batches terminal output with debounce + max-age flushing,
 * wraps in synchronized output for atomic rendering.
 *
 * Usage:
 *   claude-chill-win claude              # Proxy claude command
 *   claude-chill-win claude -- -p "hi"   # Pass args to claude
 *   claude-chill-win --throttle 100 claude  # Custom throttle (ms)
 *   claude-chill-win -- any-command      # Proxy any command
 */

import { startProxy } from './proxy';

function main() {
  const argv = process.argv.slice(2);

  // Parse our own flags
  let throttleMs = 50;
  let syncOutput = true;

  const filteredArgs: string[] = [];
  let i = 0;
  while (i < argv.length) {
    if (argv[i] === '--throttle' && argv[i + 1]) {
      throttleMs = parseInt(argv[i + 1], 10);
      if (isNaN(throttleMs) || throttleMs < 0) {
        console.error('Error: --throttle must be a non-negative integer');
        process.exit(1);
      }
      i += 2;
    } else if (argv[i] === '--no-sync') {
      syncOutput = false;
      i += 1;
    } else if (argv[i] === '--help' || argv[i] === '-h') {
      printUsage();
      process.exit(0);
    } else if (argv[i] === '--') {
      // Everything after -- is the command + args
      filteredArgs.push(...argv.slice(i + 1));
      break;
    } else {
      // First non-flag arg is the command, rest are its args
      filteredArgs.push(...argv.slice(i));
      break;
    }
  }

  if (filteredArgs.length === 0) {
    // Default to running claude
    filteredArgs.push('claude');
  }

  const [command, ...args] = filteredArgs;

  startProxy({
    command,
    args,
    throttleMs,
    syncOutput,
  });
}

function printUsage() {
  console.log(`
claude-chill-win — Fix terminal scroll-jumping for Claude Code on Windows

Usage:
  claude-chill-win [options] [--] <command> [args...]

Options:
  --throttle <ms>  Render throttle in milliseconds (default: 50)
  --no-sync        Disable Synchronized Output wrapping
  -h, --help       Show this help

Examples:
  claude-chill-win claude                   # Run Claude Code through proxy
  claude-chill-win --throttle 100 claude    # Slower updates, less flicker
  claude-chill-win -- claude -p "hello"     # Pass flags to claude

How it works:
  Spawns the target command in a pseudoterminal (ConPTY on Windows),
  batches rapid output bursts, and wraps each batch in Synchronized
  Output escape sequences for atomic rendering. This prevents the
  viewport jumping caused by Ink's cursor-repositioning render cycle.
`);
}

main();
