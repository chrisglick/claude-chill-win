/**
 * Screen diff engine with cell-level SGR reconstruction.
 *
 * Maintains a headless xterm virtual terminal that processes all child
 * output. On each render frame, compares the current screen state to the
 * previous snapshot at the CELL level (not just text) — preserving colors,
 * bold, italic, underline, and all other SGR attributes.
 *
 * Emits only the minimal ANSI sequences needed to update changed lines.
 * This eliminates Ink's cursor-up + erase + rewrite cycle entirely —
 * the real terminal only sees targeted, SGR-complete line updates.
 *
 * Architecture follows davidbeesley/claude-chill:
 *   Child PTY → VT emulator → cell-level diff → minimal ANSI → real terminal
 */

import { Terminal, type IBufferCell } from '@xterm/headless';

// ─── Cell snapshot types ──────────────────────────────────────────────

interface CellData {
  char: string;
  width: number;
  // SGR attributes
  fgMode: 'default' | 'palette' | 'rgb';
  fgColor: number;   // palette index or RGB packed
  bgMode: 'default' | 'palette' | 'rgb';
  bgColor: number;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  blink: boolean;
  inverse: boolean;
  invisible: boolean;
  strikethrough: boolean;
}

interface LineSnapshot {
  cells: CellData[];
  /** Quick-compare key: hash of all cell data for fast equality check */
  fingerprint: string;
}

interface ScreenSnapshot {
  lines: LineSnapshot[];
  cursorRow: number;
  cursorCol: number;
  width: number;
  height: number;
}

// ─── SGR reconstruction ──────────────────────────────────────────────

function cellFromBuffer(cell: IBufferCell): CellData {
  let fgMode: CellData['fgMode'] = 'default';
  let fgColor = 0;
  if (cell.isFgRGB()) {
    fgMode = 'rgb';
    fgColor = cell.getFgColor();
  } else if (cell.isFgPalette()) {
    fgMode = 'palette';
    fgColor = cell.getFgColor();
  }

  let bgMode: CellData['bgMode'] = 'default';
  let bgColor = 0;
  if (cell.isBgRGB()) {
    bgMode = 'rgb';
    bgColor = cell.getBgColor();
  } else if (cell.isBgPalette()) {
    bgMode = 'palette';
    bgColor = cell.getBgColor();
  }

  return {
    char: cell.getChars() || ' ',
    width: cell.getWidth(),
    fgMode,
    fgColor,
    bgMode,
    bgColor,
    bold: !!cell.isBold(),
    dim: !!cell.isDim(),
    italic: !!cell.isItalic(),
    underline: !!cell.isUnderline(),
    blink: !!cell.isBlink(),
    inverse: !!cell.isInverse(),
    invisible: !!cell.isInvisible(),
    strikethrough: !!cell.isStrikethrough(),
  };
}

/** Build a fingerprint string for fast line comparison */
function cellFingerprint(c: CellData): string {
  // Pack attributes into a compact string for comparison
  return `${c.char}|${c.fgMode}${c.fgColor}|${c.bgMode}${c.bgColor}|${
    (c.bold ? 1 : 0) | (c.dim ? 2 : 0) | (c.italic ? 4 : 0) |
    (c.underline ? 8 : 0) | (c.blink ? 16 : 0) | (c.inverse ? 32 : 0) |
    (c.invisible ? 64 : 0) | (c.strikethrough ? 128 : 0)
  }`;
}

function lineFingerprint(cells: CellData[]): string {
  // Join all cell fingerprints — any change in any cell attribute changes the line fingerprint
  return cells.map(cellFingerprint).join('');
}

/** Check if two cells have the same SGR attributes (ignoring char) */
function sameStyle(a: CellData, b: CellData): boolean {
  return a.fgMode === b.fgMode && a.fgColor === b.fgColor &&
         a.bgMode === b.bgMode && a.bgColor === b.bgColor &&
         a.bold === b.bold && a.dim === b.dim &&
         a.italic === b.italic && a.underline === b.underline &&
         a.blink === b.blink && a.inverse === b.inverse &&
         a.invisible === b.invisible && a.strikethrough === b.strikethrough;
}

/** Build SGR escape sequence from cell attributes */
function buildSGR(cell: CellData): string {
  const params: number[] = [0]; // Reset first

  if (cell.bold) params.push(1);
  if (cell.dim) params.push(2);
  if (cell.italic) params.push(3);
  if (cell.underline) params.push(4);
  if (cell.blink) params.push(5);
  if (cell.inverse) params.push(7);
  if (cell.invisible) params.push(8);
  if (cell.strikethrough) params.push(9);

  // Foreground
  if (cell.fgMode === 'palette') {
    if (cell.fgColor < 8) {
      params.push(30 + cell.fgColor);
    } else if (cell.fgColor < 16) {
      params.push(90 + (cell.fgColor - 8));
    } else {
      params.push(38, 5, cell.fgColor);
    }
  } else if (cell.fgMode === 'rgb') {
    const r = (cell.fgColor >> 16) & 0xff;
    const g = (cell.fgColor >> 8) & 0xff;
    const b = cell.fgColor & 0xff;
    params.push(38, 2, r, g, b);
  }

  // Background
  if (cell.bgMode === 'palette') {
    if (cell.bgColor < 8) {
      params.push(40 + cell.bgColor);
    } else if (cell.bgColor < 16) {
      params.push(100 + (cell.bgColor - 8));
    } else {
      params.push(48, 5, cell.bgColor);
    }
  } else if (cell.bgMode === 'rgb') {
    const r = (cell.bgColor >> 16) & 0xff;
    const g = (cell.bgColor >> 8) & 0xff;
    const b = cell.bgColor & 0xff;
    params.push(48, 2, r, g, b);
  }

  return `\x1b[${params.join(';')}m`;
}

/**
 * Serialize a line of cells to ANSI text with SGR sequences.
 * Groups consecutive cells with the same style into runs to minimize
 * the number of SGR sequences emitted.
 */
function serializeLine(cells: CellData[]): string {
  if (cells.length === 0) return '';

  const parts: string[] = [];
  let currentStyle: CellData | null = null;

  for (const cell of cells) {
    // Skip zero-width continuation cells (part of wide chars)
    if (cell.width === 0) continue;

    if (!currentStyle || !sameStyle(cell, currentStyle)) {
      // Style changed — emit new SGR
      if (cell.fgMode === 'default' && cell.bgMode === 'default' &&
          !cell.bold && !cell.dim && !cell.italic && !cell.underline &&
          !cell.blink && !cell.inverse && !cell.invisible && !cell.strikethrough) {
        // Default style — just reset
        if (currentStyle) parts.push('\x1b[0m');
      } else {
        parts.push(buildSGR(cell));
      }
      currentStyle = cell;
    }

    parts.push(cell.char);
  }

  // Reset at end of line to prevent style bleeding
  parts.push('\x1b[0m');

  return parts.join('');
}

// ─── DiffEngine ──────────────────────────────────────────────────────

/**
 * DiffEngine wraps an xterm-headless terminal and produces minimal
 * ANSI diffs between render frames.
 *
 * Cell-level comparison ensures colors and all SGR attributes are
 * preserved through the diff pipeline. Only lines with actual cell
 * changes (text OR style) are rewritten.
 */
export class DiffEngine {
  private term: Terminal;
  private prevSnapshot: ScreenSnapshot | null = null;
  private prevBaseY = 0;
  private pendingWriteCount = 0;
  private cellBuf: IBufferCell | null = null;

  constructor(cols: number, rows: number) {
    this.term = new Terminal({
      cols,
      rows,
      allowProposedApi: true,
      scrollback: 10000, // Track scroll state for real terminal scrollback preservation
    });
  }

  /**
   * Feed raw child PTY output into the virtual terminal.
   * Call render() after processing to get the diff.
   */
  write(data: string, callback?: () => void): void {
    this.pendingWriteCount++;
    this.term.write(data, () => {
      this.pendingWriteCount--;
      if (callback) callback();
    });
  }

  /** Check if all writes have been processed by the VT emulator */
  get isReady(): boolean {
    return this.pendingWriteCount === 0;
  }

  /** Resize the virtual terminal (call when real terminal resizes) */
  resize(cols: number, rows: number): void {
    this.term.resize(cols, rows);
    // Invalidate snapshot — next render will be a full redraw
    this.prevSnapshot = null;
    this.prevBaseY = this.term.buffer.active.baseY;
  }

  /** Take a cell-level snapshot of the current virtual terminal screen */
  private snapshot(): ScreenSnapshot {
    const buffer = this.term.buffer.active;
    const cols = this.term.cols;
    const rows = this.term.rows;
    const baseY = buffer.baseY;
    const lines: LineSnapshot[] = [];

    // Reuse cell buffer for performance
    if (!this.cellBuf) {
      this.cellBuf = buffer.getLine(baseY)!.getCell(0)!;
    }

    for (let y = 0; y < rows; y++) {
      const bufferLine = buffer.getLine(baseY + y);
      const cells: CellData[] = [];

      if (bufferLine) {
        for (let x = 0; x < cols; x++) {
          const cell = bufferLine.getCell(x, this.cellBuf);
          if (cell) {
            cells.push(cellFromBuffer(cell));
          } else {
            cells.push({
              char: ' ', width: 1,
              fgMode: 'default', fgColor: 0,
              bgMode: 'default', bgColor: 0,
              bold: false, dim: false, italic: false, underline: false,
              blink: false, inverse: false, invisible: false, strikethrough: false,
            });
          }
        }
      } else {
        // Empty line
        for (let x = 0; x < cols; x++) {
          cells.push({
            char: ' ', width: 1,
            fgMode: 'default', fgColor: 0,
            bgMode: 'default', bgColor: 0,
            bold: false, dim: false, italic: false, underline: false,
            blink: false, inverse: false, invisible: false, strikethrough: false,
          });
        }
      }

      const fp = lineFingerprint(cells);
      lines.push({ cells, fingerprint: fp });
    }

    return {
      lines,
      cursorRow: buffer.cursorY,
      cursorCol: buffer.cursorX,
      width: cols,
      height: rows,
    };
  }

  /**
   * Compute the minimal ANSI escape sequences to update the real
   * terminal from the previous state to the current state.
   *
   * Returns empty string if nothing changed (no-op frame).
   */
  render(): string {
    const next = this.snapshot();
    const prev = this.prevSnapshot;
    const currentBaseY = this.term.buffer.active.baseY;
    const scrollDelta = currentBaseY - this.prevBaseY;
    this.prevBaseY = currentBaseY;
    this.prevSnapshot = next;

    const ops: string[] = [];
    let hasChanges = false;

    if (scrollDelta > 0 && prev !== null) {
      // Content scrolled in the VT emulator. Push the scrolled-off lines
      // into the real terminal's scrollback by emitting newlines at the
      // bottom of the screen, then full redraw the viewport.
      hasChanges = true;
      const effectiveScroll = Math.min(scrollDelta, next.height);

      // Move cursor to bottom row and emit newlines to cause real scroll
      ops.push(`\x1b[${next.height};1H`);
      for (let i = 0; i < effectiveScroll; i++) {
        ops.push('\n');
      }

      // Full redraw — everything shifted
      for (let y = 0; y < next.height; y++) {
        ops.push(`\x1b[${y + 1};1H`);
        ops.push('\x1b[2K');
        ops.push(serializeLine(next.lines[y].cells));
      }
    } else if (!prev || prev.width !== next.width || prev.height !== next.height) {
      // Full redraw — no previous state or dimensions changed
      hasChanges = true;
      for (let y = 0; y < next.height; y++) {
        ops.push(`\x1b[${y + 1};1H`);  // Move to row
        ops.push('\x1b[2K');             // Clear line
        ops.push(serializeLine(next.lines[y].cells));
      }
    } else {
      // Diff — only update lines whose fingerprint changed
      for (let y = 0; y < next.height; y++) {
        if (prev.lines[y].fingerprint !== next.lines[y].fingerprint) {
          if (!hasChanges) {
            hasChanges = true;
          }
          ops.push(`\x1b[${y + 1};1H`);  // Move to row
          ops.push('\x1b[2K');             // Clear line
          ops.push(serializeLine(next.lines[y].cells));
        }
      }
    }

    if (!hasChanges) return ''; // No-op frame

    // Restore cursor position from VT emulator state.
    // Hide cursor during render to prevent the "white box" flash as
    // the cursor jumps across lines during rewrites. Show it again
    // only at the final resting position.
    ops.unshift('\x1b[?25l'); // Hide cursor before any line updates
    ops.push(`\x1b[${next.cursorRow + 1};${next.cursorCol + 1}H`);
    ops.push('\x1b[?25h'); // Show cursor at final position

    return ops.join('');
  }

  /** Dispose the virtual terminal */
  dispose(): void {
    this.term.dispose();
  }
}
