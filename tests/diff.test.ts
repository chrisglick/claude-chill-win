#!/usr/bin/env node
/**
 * Unit tests for DiffEngine.
 *
 * Runs without a test framework — just assertions + exit code.
 * Usage: npx tsx tests/diff.test.ts
 */

import { DiffEngine } from '../src/diff';

let passed = 0;
let failed = 0;

function assert(condition: boolean, msg: string): void {
  if (condition) {
    console.log(`  ✓ ${msg}`);
    passed++;
  } else {
    console.log(`  ✗ ${msg}`);
    failed++;
  }
}

/** Helper: write data to engine and wait for processing */
function writeAndWait(engine: DiffEngine, data: string): Promise<void> {
  return new Promise((resolve) => {
    engine.write(data, () => resolve());
  });
}

/** Count occurrences of a pattern in a string */
function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    count++;
    pos += needle.length;
  }
  return count;
}

/** Extract all row numbers from CUP sequences (\x1b[{row};{col}H) */
function extractCupRows(output: string): number[] {
  const rows: number[] = [];
  const re = /\x1b\[(\d+);\d+H/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(output)) !== null) {
    rows.push(parseInt(m[1], 10));
  }
  return rows;
}

async function runTests(): Promise<void> {
  console.log('\n╔══════════════════════════════════════╗');
  console.log('║   DiffEngine Unit Tests              ║');
  console.log('╚══════════════════════════════════════╝\n');

  // ─── Test 1: First render is a full redraw ───
  console.log('Test 1: First render produces full redraw');
  {
    const engine = new DiffEngine(40, 5);
    await writeAndWait(engine, 'Hello, world!\r\n');
    const diff = engine.render();

    // Should have cursor-move sequences for all 5 rows
    const cupRows = extractCupRows(diff);
    // Filter to the line-update rows (exclude final cursor restore)
    const lineRows = cupRows.slice(0, -1); // last CUP is cursor restore
    assert(lineRows.length === 5, 'Full redraw touches all 5 rows');

    // Should contain clear-line for each row
    const clearCount = countOccurrences(diff, '\x1b[2K');
    assert(clearCount === 5, 'Full redraw clears all 5 lines');

    // Should contain the written text
    assert(diff.includes('Hello, world!'), 'Output contains written text');
    engine.dispose();
  }

  // ─── Test 2: Unchanged screen produces empty diff ───
  console.log('\nTest 2: Unchanged screen produces empty string (no-op frame)');
  {
    const engine = new DiffEngine(40, 5);
    await writeAndWait(engine, 'Static content\r\n');
    engine.render(); // first render (full redraw, establishes baseline)

    // No new writes — screen hasn't changed
    const diff2 = engine.render();

    // Should be empty string — no changes
    assert(diff2 === '', `Empty diff for unchanged screen (got ${diff2.length} chars)`);
    engine.dispose();
  }

  // ─── Test 3: Only changed lines are updated ───
  console.log('\nTest 3: Only changed lines get rewritten');
  {
    const engine = new DiffEngine(40, 5);
    // Write 3 lines
    await writeAndWait(engine, 'Line 1\r\nLine 2\r\nLine 3\r\n');
    engine.render(); // baseline

    // Change only line 2 by moving cursor there and overwriting
    // Use CUP to row 2, col 1 and overwrite
    await writeAndWait(engine, '\x1b[2;1HChanged\x1b[2K');
    const diff = engine.render();

    // Count clear-line sequences — should be exactly 1 (only the changed line)
    const clearCount = countOccurrences(diff, '\x1b[2K');
    assert(clearCount === 1, `Only 1 line cleared (got ${clearCount})`);

    // The CUP for the line update should target row 2
    const cupRows = extractCupRows(diff);
    // First CUP should be for the changed row (row 2)
    assert(cupRows[0] === 2, `Changed line targets row 2 (got row ${cupRows[0]})`);
    engine.dispose();
  }

  // ─── Test 4: Resize invalidates snapshot ───
  console.log('\nTest 4: Resize forces full redraw');
  {
    const engine = new DiffEngine(40, 5);
    await writeAndWait(engine, 'Before resize\r\n');
    engine.render(); // baseline

    // Resize
    engine.resize(60, 8);
    await writeAndWait(engine, 'After resize\r\n');
    const diff = engine.render();

    // Should be a full redraw — 8 rows (new height)
    const clearCount = countOccurrences(diff, '\x1b[2K');
    assert(clearCount === 8, `Full redraw after resize: ${clearCount} clears (expected 8)`);
    engine.dispose();
  }

  // ─── Test 5: Cursor position restored correctly ───
  console.log('\nTest 5: Cursor position restored after render');
  {
    const engine = new DiffEngine(40, 5);
    // Write text that leaves cursor at a known position
    // "AB" on row 1 leaves cursor at row 0, col 2 (0-indexed)
    await writeAndWait(engine, 'AB');
    const diff = engine.render();

    // Final CUP should position cursor at row 1, col 3 (1-indexed)
    // Extract all CUP sequences and check the last one (cursor restore)
    const allCups: Array<[number, number]> = [];
    const cupRe = /\x1b\[(\d+);(\d+)H/g;
    let cupMatch: RegExpExecArray | null;
    while ((cupMatch = cupRe.exec(diff)) !== null) {
      allCups.push([parseInt(cupMatch[1], 10), parseInt(cupMatch[2], 10)]);
    }
    assert(allCups.length > 0, 'CUP sequences exist in output');
    const lastCup = allCups[allCups.length - 1];
    assert(lastCup[0] === 1, `Cursor row is 1 (got ${lastCup[0]})`);
    assert(lastCup[1] === 3, `Cursor col is 3 (got ${lastCup[1]})`);
    engine.dispose();
  }

  // ─── Test 6: isReady tracks pending writes ───
  console.log('\nTest 6: isReady tracks async write state');
  {
    const engine = new DiffEngine(40, 5);
    assert(engine.isReady === true, 'Initially ready');

    let callbackFired = false;
    engine.write('test data', () => { callbackFired = true; });

    // After write() call but before callback, should be not ready
    // (xterm processes asynchronously)
    assert(engine.isReady === false, 'Not ready during pending write');

    // Wait for processing
    await new Promise<void>((resolve) => {
      const check = setInterval(() => {
        if (callbackFired) {
          clearInterval(check);
          resolve();
        }
      }, 5);
    });

    assert(engine.isReady === true, 'Ready after write completes');
    engine.dispose();
  }

  // ─── Test 7: Cursor hide/show wrapping ───
  console.log('\nTest 7: Cursor hidden during update, shown after');
  {
    const engine = new DiffEngine(40, 5);
    await writeAndWait(engine, 'Test\r\n');
    const diff = engine.render();

    const hidePos = diff.indexOf('\x1b[?25l');
    const showPos = diff.indexOf('\x1b[?25h');

    assert(hidePos !== -1, 'Contains hide-cursor sequence');
    assert(showPos !== -1, 'Contains show-cursor sequence');
    assert(hidePos < showPos, 'Hide comes before show');
    assert(hidePos === 0, 'Hide-cursor is the first sequence');

    // Show-cursor should be at the very end
    assert(diff.endsWith('\x1b[?25h'), 'Show-cursor is the last sequence');
    engine.dispose();
  }

  // ─── Test 8: Color preservation through diff ───
  console.log('\nTest 8: SGR color attributes preserved in diff output');
  {
    const engine = new DiffEngine(40, 5);
    // Write red text (palette color 1 = red foreground)
    await writeAndWait(engine, '\x1b[31mRed text\x1b[0m Normal');
    const diff = engine.render();

    // Diff output should contain SGR sequence for red (31)
    assert(diff.includes('\x1b[0;31m') || diff.includes(';31m'), 'Contains red foreground SGR');
    // Should contain the text
    assert(diff.includes('Red text'), 'Contains the red text');
    assert(diff.includes('Normal'), 'Contains the normal text');
    // Should have a reset somewhere
    assert(diff.includes('\x1b[0m'), 'Contains SGR reset');
    engine.dispose();
  }

  // ─── Test 9: RGB color preservation ───
  console.log('\nTest 9: RGB (truecolor) attributes preserved in diff output');
  {
    const engine = new DiffEngine(40, 5);
    // Write RGB colored text: fg=rgb(255,100,50)
    await writeAndWait(engine, '\x1b[38;2;255;100;50mRGB text\x1b[0m');
    const diff = engine.render();

    // Diff output should contain reconstructed RGB sequence
    assert(diff.includes('255') && diff.includes('100') && diff.includes('50'),
      'Contains RGB values 255, 100, 50 in output');
    assert(diff.includes('38;2;') || diff.includes('38;2;255;100;50'),
      'Contains RGB SGR prefix 38;2;');
    assert(diff.includes('RGB text'), 'Contains the RGB-colored text');
    engine.dispose();
  }

  // ─── Test 10: Style change within line detected ───
  console.log('\nTest 10: Style-only changes detected as line change');
  {
    const engine = new DiffEngine(40, 5);
    // Write plain text
    await writeAndWait(engine, 'Same text');
    engine.render(); // baseline

    // Overwrite with bold version — same chars, different style
    await writeAndWait(engine, '\x1b[1;1H\x1b[1mSame text\x1b[0m');
    const diff = engine.render();

    // Should detect the change because bold attribute differs
    assert(diff.length > 0, 'Style-only change produces non-empty diff');
    // Should contain bold SGR (code 1)
    assert(diff.includes(';1m') || diff.includes(';1;'), 'Diff includes bold attribute');
    engine.dispose();
  }

  // ─── Summary ───
  console.log(`\n${'='.repeat(40)}`);
  console.log(`Results: ${passed} passed, ${failed} failed`);
  console.log(`${'='.repeat(40)}\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Test runner error:', err);
  process.exit(1);
});
