/**
 * Core PTY proxy — VT-emulation architecture.
 *
 * Follows davidbeesley/claude-chill's design:
 *   1. Spawn child process (claude) in a pseudoterminal
 *   2. Intercept sync blocks (DEC mode 2026h/2026l)
 *   3. Feed sync block content into VT emulator (xterm-headless)
 *   4. Diff screen state at fixed FPS (20 fps = 50ms)
 *   5. Emit only changed lines with full SGR reconstruction
 *   6. Non-sync output passes through directly
 *
 * The VT emulator sees ALL output (sync and non-sync) so it always
 * has accurate screen state. But only sync blocks get the diff
 * treatment — non-sync output goes straight to the real terminal
 * for zero-latency echo.
 */

import * as pty from 'node-pty';
import { DiffEngine } from './diff';

// ─── Sync block markers (DEC private mode 2026) ─────────────────────

const SYNC_BEGIN = '\x1b[?2026h';
const SYNC_END = '\x1b[?2026l';

// ─── OSC sequence stripping ─────────────────────────────────────────

/**
 * Strip Operating System Command (OSC) sequences from terminal data.
 *
 * OSC sequences (like OSC 133 shell integration marks) cause Windows
 * Terminal to create collapsible "pinned" sections with expandable
 * 3-dot markers. Since the VT emulator doesn't need OSC for cell
 * rendering (OSC only carries metadata like window titles and shell
 * marks), we strip them before feeding data to the diff engine.
 *
 * OSC format: ESC ] <payload> (BEL | ST)
 *   - BEL = \x07
 *   - ST  = ESC \  (\x1b\x5c)
 *
 * Also handles C1 OSC (0x9D) which some terminals emit.
 * Buffers partial OSC sequences that span across data events.
 */
class OscStripper {
  private partial = '';

  strip(data: string): string {
    const input = this.partial + data;
    this.partial = '';

    let result = '';
    let i = 0;

    while (i < input.length) {
      // Check for OSC start: ESC ] or C1 OSC (0x9D)
      if ((input[i] === '\x1b' && input[i + 1] === ']') || input[i] === '\x9d') {
        const oscStart = i;
        i += (input[i] === '\x1b') ? 2 : 1;

        // Scan for terminator: BEL (\x07) or ST (\x1b\x5c)
        let terminated = false;
        while (i < input.length) {
          if (input[i] === '\x07') {
            // BEL terminator — skip entire OSC sequence
            i++;
            terminated = true;
            break;
          }
          if (input[i] === '\x1b' && input[i + 1] === '\\') {
            // ST terminator — skip entire OSC sequence
            i += 2;
            terminated = true;
            break;
          }
          i++;
        }

        if (!terminated) {
          // Partial OSC at end of chunk — buffer it for next event
          this.partial = input.substring(oscStart);
          return result;
        }
        // OSC fully consumed — don't append anything to result
      } else {
        result += input[i];
        i++;
      }
    }

    return result;
  }
}

// ─── Configuration ──────────────────────────────────────────────────

export interface ProxyOptions {
  command: string;
  args: string[];
  /** Render FPS. Default: 20 (50ms per frame), matching claude-chill */
  fps?: number;
}

// ─── Sync block parser ──────────────────────────────────────────────

/**
 * Stateful parser that splits child PTY output into sync and non-sync
 * segments. Sync blocks are delimited by DEC mode 2026h (begin) and
 * 2026l (end). Content between these markers is accumulated and
 * returned as 'sync' segments. Everything else is 'passthrough'.
 *
 * Handles partial marker delivery — if a marker is split across
 * two data events, the partial is buffered until the next event.
 */
class SyncBlockParser {
  private inSync = false;
  private partial = ''; // Holds partial data that might contain an incomplete marker

  /**
   * Parse a chunk of child output into segments.
   * Returns array of { type: 'sync' | 'passthrough', data: string }
   */
  parse(chunk: string): Array<{ type: 'sync' | 'passthrough'; data: string }> {
    const segments: Array<{ type: 'sync' | 'passthrough'; data: string }> = [];
    let data = this.partial + chunk;
    this.partial = '';

    while (data.length > 0) {
      if (this.inSync) {
        // Inside a sync block — look for SYNC_END
        const endIdx = data.indexOf(SYNC_END);
        if (endIdx === -1) {
          // Check if data ends with a partial SYNC_END marker
          const partialMatch = this.findPartialMarker(data, SYNC_END);
          if (partialMatch > 0) {
            // Buffer the potential partial marker
            if (data.length - partialMatch > 0) {
              segments.push({ type: 'sync', data: data.substring(0, data.length - partialMatch) });
            }
            this.partial = data.substring(data.length - partialMatch);
            return segments;
          }
          // No end marker — entire chunk is sync content
          segments.push({ type: 'sync', data });
          return segments;
        }
        // Found end marker
        if (endIdx > 0) {
          segments.push({ type: 'sync', data: data.substring(0, endIdx) });
        }
        this.inSync = false;
        data = data.substring(endIdx + SYNC_END.length);
      } else {
        // Outside sync block — look for SYNC_BEGIN
        const beginIdx = data.indexOf(SYNC_BEGIN);
        if (beginIdx === -1) {
          // Check for partial SYNC_BEGIN at end
          const partialMatch = this.findPartialMarker(data, SYNC_BEGIN);
          if (partialMatch > 0) {
            if (data.length - partialMatch > 0) {
              segments.push({ type: 'passthrough', data: data.substring(0, data.length - partialMatch) });
            }
            this.partial = data.substring(data.length - partialMatch);
            return segments;
          }
          // No begin marker — entire chunk is passthrough
          segments.push({ type: 'passthrough', data });
          return segments;
        }
        // Found begin marker
        if (beginIdx > 0) {
          segments.push({ type: 'passthrough', data: data.substring(0, beginIdx) });
        }
        this.inSync = true;
        data = data.substring(beginIdx + SYNC_BEGIN.length);
      }
    }

    return segments;
  }

  /**
   * Check if `data` ends with a partial prefix of `marker`.
   * Returns the length of the partial match (0 if none).
   */
  private findPartialMarker(data: string, marker: string): number {
    // Check if data ends with a 1..N-1 char prefix of the marker
    const maxCheck = Math.min(data.length, marker.length - 1);
    for (let len = maxCheck; len >= 1; len--) {
      if (data.endsWith(marker.substring(0, len))) {
        return len;
      }
    }
    return 0;
  }
}

// ─── Proxy core ─────────────────────────────────────────────────────

export function startProxy(options: ProxyOptions): void {
  const { command, args, fps = 20 } = options;
  const frameMs = Math.round(1000 / fps);

  // Get terminal dimensions
  const cols = process.stdout.columns || 80;
  const rows = process.stdout.rows || 24;

  // On Windows, wrap command through cmd.exe for PATH resolution
  let spawnCmd = command;
  let spawnArgs = args;
  if (process.platform === 'win32') {
    spawnCmd = 'cmd.exe';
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

  // Initialize VT emulator + diff engine
  const diffEngine = new DiffEngine(cols, rows);
  const syncParser = new SyncBlockParser();
  const oscStripper = new OscStripper();

  // Set stdin to raw mode so we get keystrokes directly
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
  }
  process.stdin.resume();

  // === Input: user → child PTY (zero latency) ===
  process.stdin.on('data', (data: Buffer) => {
    child.write(data.toString());
  });

  // === Output: child PTY → sync parser → VT emulator → diff render ===
  //
  // ALL output (sync and non-sync) goes through the VT emulator exclusively.
  // The render loop is the sole writer to stdout, preventing double-rendering
  // and cursor divergence from competing output paths.

  let hasPendingData = false;

  child.onData((data: string) => {
    const segments = syncParser.parse(data);

    for (const seg of segments) {
      // Strip OSC sequences (shell integration marks, progress indicators)
      // before VT emulation. These cause Windows Terminal to create phantom
      // collapsible sections ("pinned to top with 3 dots") and aren't needed
      // for cell-level rendering.
      const cleaned = oscStripper.strip(seg.data);
      if (cleaned.length === 0) continue;

      // ALL output goes through VT emulator only.
      // The render loop is the sole writer to stdout — this prevents
      // double-rendering and cursor divergence from competing writers.
      diffEngine.write(cleaned);
      hasPendingData = true;
    }
  });

  // === Fixed FPS render loop ===
  //
  // Every 50ms (20 FPS), check if the VT emulator has new state.
  // If so, compute the diff and emit only changed lines to stdout.
  // This is the ONLY path that writes to stdout — all child output
  // (sync and non-sync) is rendered exclusively through this loop.

  const renderInterval = setInterval(() => {
    if (!hasPendingData) return;
    if (!diffEngine.isReady) return; // VT emulator still processing

    hasPendingData = false;
    const diff = diffEngine.render();
    if (diff) {
      process.stdout.write(diff);
    }
  }, frameMs);

  // === Resize handling ===
  process.stdout.on('resize', () => {
    const newCols = process.stdout.columns || 80;
    const newRows = process.stdout.rows || 24;
    child.resize(newCols, newRows);
    diffEngine.resize(newCols, newRows);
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

  function cleanup() {
    clearInterval(renderInterval);
    diffEngine.dispose();
    restoreTerminal();
  }

  process.on('uncaughtException', (err) => {
    cleanup();
    console.error('claude-chill-win: uncaught exception:', err.message);
    process.exit(1);
  });

  process.on('unhandledRejection', (reason) => {
    cleanup();
    console.error('claude-chill-win: unhandled rejection:', reason);
    process.exit(1);
  });

  // === Exit handling ===
  child.onExit(({ exitCode }) => {
    clearInterval(renderInterval);

    // Final render — flush any remaining VT emulator state
    if (hasPendingData && diffEngine.isReady) {
      const finalDiff = diffEngine.render();
      if (finalDiff) {
        process.stdout.write(finalDiff);
      }
    }

    setTimeout(() => {
      diffEngine.dispose();
      restoreTerminal();
      process.stdin.pause();
      process.exit(exitCode);
    }, 50);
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
