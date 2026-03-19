/**
 * Core PTY proxy.
 *
 * Spawns a child process (e.g. `claude`) in a pseudoterminal,
 * batches output with a throttle, and wraps each batch in
 * Synchronized Output escape sequences for atomic rendering.
 *
 * Uses debounce + max-age flushing: output is batched during rapid
 * bursts (debounce), but forced out after maxAgeMs even during
 * sustained streaming to prevent viewport smooshing from giant dumps.
 */

import * as pty from 'node-pty';
import { SYNC_BEGIN, SYNC_END } from './sync-output';

/** Max pending output buffer size in bytes before forced flush */
const MAX_BUFFER_SIZE = 64 * 1024; // 64KB

export interface ProxyOptions {
  command: string;
  args: string[];
  /** Render throttle in ms. Higher = less flicker, more latency. Default: 50 */
  throttleMs?: number;
  /** Enable synchronized output wrapping. Default: true */
  syncOutput?: boolean;
}

export function startProxy(options: ProxyOptions): void {
  const { command, args, throttleMs = 50, syncOutput = true } = options;

  // Get terminal dimensions
  const cols = process.stdout.columns || 80;
  const rows = process.stdout.rows || 24;

  // On Windows, wrap command through cmd.exe for PATH resolution
  let spawnCmd = command;
  let spawnArgs = args;
  if (process.platform === 'win32') {
    spawnCmd = 'cmd.exe';
    // Quote command if it contains spaces (e.g., full path with spaces)
    const quotedCmd = command.includes(' ') ? `"${command}"` : command;
    spawnArgs = ['/c', quotedCmd, ...args];
  }

  // Spawn child process in PTY
  const child = pty.spawn(spawnCmd, spawnArgs, {
    name: 'xterm-256color',
    cols,
    rows,
    cwd: process.cwd(),
    env: {
      ...process.env,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
    } as Record<string, string>,
  });

  // Set stdin to raw mode so we get keystrokes directly
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
  }
  process.stdin.resume();

  // === Input: user → child PTY ===
  process.stdin.on('data', (data: Buffer) => {
    child.write(data.toString());
  });

  // === Output: child PTY → batch → sync-wrap → real terminal ===
  //
  // Two-timer strategy:
  //   debounceTimer — resets on every data event (coalesces bursts)
  //   maxAgeTimer  — fires after maxAgeMs even during sustained output
  //                  (prevents giant dumps that smoosh the viewport)
  //
  // Buffer cap: if pendingData exceeds MAX_BUFFER_SIZE, flush immediately
  // regardless of timers (prevents OOM on high-throughput output).

  let pendingData = '';
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let maxAgeTimer: ReturnType<typeof setTimeout> | null = null;
  const maxAgeMs = throttleMs * 3; // Max time before forced flush

  function flushRender() {
    if (!pendingData) return;

    const batch = pendingData;
    pendingData = '';

    // Clear both timers
    if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
    if (maxAgeTimer) { clearTimeout(maxAgeTimer); maxAgeTimer = null; }

    if (syncOutput) {
      process.stdout.write(SYNC_BEGIN + batch + SYNC_END);
    } else {
      process.stdout.write(batch);
    }
  }

  child.onData((data: string) => {
    pendingData += data;

    // Buffer cap: force flush if too large (prevents OOM)
    if (pendingData.length > MAX_BUFFER_SIZE) {
      flushRender();
      return;
    }

    // Debounce: reset on each data event to coalesce rapid bursts
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(flushRender, throttleMs);

    // Max-age: start a non-resetting timer on first data in this batch.
    // This ensures output renders within maxAgeMs even during sustained
    // streaming, preventing the "one giant dump" problem.
    if (!maxAgeTimer) {
      maxAgeTimer = setTimeout(flushRender, maxAgeMs);
    }
  });

  // === Resize handling ===
  process.stdout.on('resize', () => {
    const newCols = process.stdout.columns || 80;
    const newRows = process.stdout.rows || 24;
    child.resize(newCols, newRows);
  });

  // === Crash-safe raw mode restoration ===
  function restoreTerminal() {
    try {
      if (process.stdin.isTTY) {
        process.stdin.setRawMode(false);
      }
    } catch {
      // stdin may already be destroyed
    }
  }

  process.on('uncaughtException', (err) => {
    restoreTerminal();
    console.error('claude-chill-win: uncaught exception:', err.message);
    process.exit(1);
  });

  process.on('unhandledRejection', (reason) => {
    restoreTerminal();
    console.error('claude-chill-win: unhandled rejection:', reason);
    process.exit(1);
  });

  // === Exit handling ===
  child.onExit(({ exitCode }) => {
    // Flush any remaining output
    if (debounceTimer) clearTimeout(debounceTimer);
    if (maxAgeTimer) clearTimeout(maxAgeTimer);

    function cleanup() {
      restoreTerminal();
      process.stdin.pause();
      process.exit(exitCode);
    }

    if (pendingData) {
      const data = pendingData;
      pendingData = '';
      process.stdout.write(data, () => {
        setTimeout(cleanup, 50);
      });
    } else {
      setTimeout(cleanup, 50);
    }
  });

  // Handle Ctrl+C gracefully — let the child handle it via PTY
  process.on('SIGINT', () => {
    // node-pty forwards Ctrl+C to the child process via the PTY
  });

  // Handle terminal close
  process.on('SIGHUP', () => {
    child.kill();
  });
}
