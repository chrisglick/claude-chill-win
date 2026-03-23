#!/usr/bin/env node
/**
 * claude-chill-win
 *
 * PTY proxy that fixes Claude Code's terminal scroll-jumping on Windows.
 * Intercepts sync blocks, emulates screen state via xterm-headless,
 * and renders only changed lines with full color preservation.
 *
 * Architecture follows davidbeesley/claude-chill (Rust, Linux/macOS)
 * but reimplemented in TypeScript for Windows ConPTY compatibility.
 *
 * Usage:
 *   claude-chill-win claude              # Proxy claude command
 *   claude-chill-win claude -- -p "hi"   # Pass args to claude
 *   claude-chill-win --fps 30 claude     # Custom frame rate
 *   claude-chill-win -- any-command      # Proxy any command
 */

import { startProxy } from './proxy';

function main() {
  const argv = process.argv.slice(2);

  // Parse our own flags
  let fps = 20;

  const filteredArgs: string[] = [];
  let i = 0;
  while (i < argv.length) {
    if (argv[i] === '--fps' && argv[i + 1]) {
      fps = parseInt(argv[i + 1], 10);
      if (isNaN(fps) || fps < 1 || fps > 120) {
        console.error('Error: --fps must be between 1 and 120');
        process.exit(1);
      }
      i += 2;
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
    fps,
  });
}

function printUsage() {
  console.log(`
claude-chill-win — Fix terminal scroll-jumping for Claude Code on Windows

Usage:
  claude-chill-win [options] [--] <command> [args...]

Options:
  --fps <N>    Render frame rate (default: 20, range: 1-120)
  -h, --help   Show this help

Examples:
  claude-chill-win claude                   # Run Claude Code through proxy
  claude-chill-win --fps 30 claude          # Higher frame rate, more responsive
  claude-chill-win --fps 10 claude          # Lower frame rate, less CPU
  claude-chill-win -- claude -p "hello"     # Pass flags to claude

How it works:
  Spawns the target command in a pseudoterminal (ConPTY on Windows),
  intercepts Synchronized Output blocks (DEC mode 2026), feeds them
  through an xterm-headless VT emulator, and renders only changed
  lines with full SGR color reconstruction at a fixed frame rate.
  Non-sync output passes through directly for zero-latency echo.

  Based on davidbeesley/claude-chill (Rust, Linux/macOS), reimplemented
  in TypeScript for Windows compatibility.
`);
}

main();
