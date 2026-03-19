/**
 * Cell-by-cell screen state comparison.
 *
 * Compares two xterm-headless terminal buffers at the cell level:
 * character, foreground color, background color, and text attributes.
 * Reports exactly which cells differ with coordinates and values.
 */

import type { IBufferLine, IBufferCell } from '@xterm/headless';

export interface CellState {
  char: string;
  fg: number;
  bg: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  dim: boolean;
}

export interface CellDiff {
  row: number;
  col: number;
  expected: CellState;
  actual: CellState;
  reason: string;
}

export interface CompareResult {
  pass: boolean;
  totalCells: number;
  diffCount: number;
  diffs: CellDiff[];
  summary: string;
}

function extractCell(line: IBufferLine, col: number): CellState {
  const cell = line.getCell(col);
  if (!cell) {
    return { char: ' ', fg: 0, bg: 0, bold: false, italic: false, underline: false, dim: false };
  }
  return {
    char: cell.getChars() || ' ',
    fg: cell.getFgColor(),
    bg: cell.getBgColor(),
    bold: !!(cell.isBold?.() ?? (cell as any).isBold),
    italic: !!(cell.isItalic?.() ?? (cell as any).isItalic),
    underline: !!(cell.isUnderline?.() ?? (cell as any).isUnderline),
    dim: !!(cell.isDim?.() ?? (cell as any).isDim),
  };
}

/**
 * Compare two terminal buffers cell-by-cell.
 *
 * @param expected - The "direct" (reference) terminal buffer
 * @param actual - The "proxied" terminal buffer
 * @param rows - Number of rows to compare
 * @param cols - Number of columns to compare
 * @param maxDiffs - Maximum diffs to collect before stopping (default: 50)
 */
export function compareBuffers(
  expected: { getLine(y: number): IBufferLine | undefined },
  actual: { getLine(y: number): IBufferLine | undefined },
  rows: number,
  cols: number,
  maxDiffs = 50
): CompareResult {
  const diffs: CellDiff[] = [];
  const totalCells = rows * cols;

  for (let row = 0; row < rows && diffs.length < maxDiffs; row++) {
    const expectedLine = expected.getLine(row);
    const actualLine = actual.getLine(row);

    if (!expectedLine && !actualLine) continue;

    for (let col = 0; col < cols && diffs.length < maxDiffs; col++) {
      const expCell = expectedLine ? extractCell(expectedLine, col) : { char: ' ', fg: 0, bg: 0, bold: false, italic: false, underline: false, dim: false };
      const actCell = actualLine ? extractCell(actualLine, col) : { char: ' ', fg: 0, bg: 0, bold: false, italic: false, underline: false, dim: false };

      const reasons: string[] = [];

      if (expCell.char !== actCell.char) {
        reasons.push(`char: '${expCell.char}' vs '${actCell.char}'`);
      }
      if (expCell.fg !== actCell.fg) {
        reasons.push(`fg: ${expCell.fg} vs ${actCell.fg}`);
      }
      if (expCell.bg !== actCell.bg) {
        reasons.push(`bg: ${expCell.bg} vs ${actCell.bg}`);
      }
      if (expCell.bold !== actCell.bold) {
        reasons.push(`bold: ${expCell.bold} vs ${actCell.bold}`);
      }
      if (expCell.italic !== actCell.italic) {
        reasons.push(`italic: ${expCell.italic} vs ${actCell.italic}`);
      }
      if (expCell.underline !== actCell.underline) {
        reasons.push(`underline: ${expCell.underline} vs ${actCell.underline}`);
      }

      if (reasons.length > 0) {
        diffs.push({
          row,
          col,
          expected: expCell,
          actual: actCell,
          reason: reasons.join(', '),
        });
      }
    }
  }

  const pass = diffs.length === 0;
  const summary = pass
    ? `PASS: ${totalCells} cells compared, all identical`
    : `FAIL: ${diffs.length}${diffs.length >= maxDiffs ? '+' : ''} differences found in ${totalCells} cells`;

  return { pass, totalCells, diffCount: diffs.length, diffs, summary };
}

/**
 * Format a CompareResult into a human-readable report.
 */
export function formatReport(result: CompareResult): string {
  const lines: string[] = [result.summary, ''];

  if (!result.pass) {
    lines.push('Differences:');
    lines.push('  Row  Col  Detail');
    lines.push('  ---  ---  ------');
    for (const diff of result.diffs) {
      lines.push(`  ${String(diff.row).padStart(3)}  ${String(diff.col).padStart(3)}  ${diff.reason}`);
    }
    if (result.diffCount >= 50) {
      lines.push('  ... (truncated at 50 diffs)');
    }
  }

  return lines.join('\n');
}
