/**
 * A/B Test Harness.
 *
 * Runs a command in two modes:
 *   Path A (direct):  node-pty → xterm-headless (reference)
 *   Path B (proxied): node-pty → claude-chill-win proxy → xterm-headless
 *
 * Waits for both to reach idle state, then compares screen states
 * cell-by-cell using the compare module.
 */

import * as pty from 'node-pty';
import { Terminal } from '@xterm/headless';
import { compareBuffers, formatReport, type CompareResult } from './compare';
import * as path from 'path';

export interface TestScenario {
  name: string;
  /** Command to run */
  command: string;
  /** Arguments */
  args: string[];
  /** Input to send to the command after it starts (optional) */
  input?: string;
  /** Delay before sending input (ms) */
  inputDelay?: number;
  /** How long to wait for idle before capturing (ms). Default: 1500 */
  idleTimeout?: number;
  /** Max total time before aborting (ms). Default: 15000 */
  maxTimeout?: number;
  /** Terminal dimensions */
  cols?: number;
  rows?: number;
  /** If true, skip this scenario */
  skip?: boolean;
}

export interface TestResult {
  scenario: TestScenario;
  compare: CompareResult;
  directTime: number;
  proxiedTime: number;
  error?: string;
}

/**
 * Run a command in a PTY, feed output to xterm-headless, wait for idle.
 */
function runInPty(
  command: string,
  args: string[],
  cols: number,
  rows: number,
  input?: string,
  inputDelay?: number,
  idleTimeout = 1500,
  maxTimeout = 15000,
): Promise<{ terminal: Terminal; elapsed: number }> {
  return new Promise((resolve, reject) => {
    const terminal = new Terminal({ cols, rows, allowProposedApi: true });
    const startTime = Date.now();

    let spawnCmd = command;
    let spawnArgs = args;
    if (process.platform === 'win32') {
      spawnCmd = 'cmd.exe';
      // Quote command if it contains spaces (e.g., Git Bash full path)
      const quotedCmd = command.includes(' ') ? `"${command}"` : command;
      spawnArgs = ['/c', quotedCmd, ...args];
    }

    const child = pty.spawn(spawnCmd, spawnArgs, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd: process.cwd(),
      env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' } as Record<string, string>,
    });

    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let maxTimer: ReturnType<typeof setTimeout>;
    let resolved = false;
    let exited = false;

    function finish() {
      if (resolved) return;
      resolved = true;
      if (idleTimer) clearTimeout(idleTimer);
      clearTimeout(maxTimer);
      child.kill();
      resolve({ terminal, elapsed: Date.now() - startTime });
    }

    let dataEvents = 0;

    function resetIdle() {
      if (idleTimer) clearTimeout(idleTimer);
      // After exit, use a shorter idle window — data is just draining
      const timeout = exited ? 500 : idleTimeout;
      idleTimer = setTimeout(finish, timeout);
    }

    // Feed output to headless terminal
    child.onData((data: string) => {
      terminal.write(data);
      dataEvents++;
      // Don't start idle countdown until we've seen enough data events.
      // On Windows, ConPTY sends init sequences (clear screen, title set)
      // almost immediately, then tsx/proxy takes 1-2s to produce real output.
      // Starting the idle timer on the first data event would expire before
      // the proxy has a chance to output anything.
      if (dataEvents >= 2 || exited) {
        resetIdle();
      }
    });

    child.onExit(() => {
      exited = true;
      // The child has exited but buffered data may still be in flight
      // (e.g., proxy's 50ms throttle + exit flush).
      // Wait generously, and reset if more data arrives.
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(finish, 800);
    });

    // Max timeout safety net
    maxTimer = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        child.kill();
        resolve({ terminal, elapsed: Date.now() - startTime });
      }
    }, maxTimeout);

    // Send input if specified
    if (input) {
      setTimeout(() => {
        if (!resolved) {
          child.write(input);
        }
      }, inputDelay ?? 500);
    }

    // Don't start idle timer immediately — wait for data events.
    // The maxTimeout is the safety net.
  });
}

/**
 * Run the proxy with a command.
 */
function runProxied(
  command: string,
  args: string[],
  cols: number,
  rows: number,
  input?: string,
  inputDelay?: number,
  idleTimeout = 1500,
  maxTimeout = 15000,
): Promise<{ terminal: Terminal; elapsed: number }> {
  // Run claude-chill-win proxy wrapping the command.
  // Use --no-sync so synchronized output sequences don't affect comparison.
  // The proxy passes through raw PTY output, just batched with throttle.
  const proxyScript = path.resolve(__dirname, '..', 'src', 'index.ts');

  // On Windows, we need to invoke tsx via its full path to avoid cmd.exe nesting
  const tsxBin = path.resolve(__dirname, '..', 'node_modules', '.bin', 'tsx');
  const proxyCmd = tsxBin;
  const proxyArgs = [proxyScript, '--no-sync', '--', command, ...args];

  return runInPty(proxyCmd, proxyArgs, cols, rows, input, inputDelay, idleTimeout, maxTimeout);
}

/**
 * Run a single A/B test scenario.
 */
export async function runScenario(scenario: TestScenario): Promise<TestResult> {
  const cols = scenario.cols ?? 80;
  const rows = scenario.rows ?? 24;
  const idleTimeout = scenario.idleTimeout ?? 1500;
  const maxTimeout = scenario.maxTimeout ?? 15000;

  try {
    // Run paths sequentially — ConPTY on Windows has resource contention
    // issues when two PTYs run fast-exiting commands simultaneously.
    const direct = await runInPty(scenario.command, scenario.args, cols, rows, scenario.input, scenario.inputDelay, idleTimeout, maxTimeout);
    const proxied = await runProxied(scenario.command, scenario.args, cols, rows, scenario.input, scenario.inputDelay, idleTimeout, maxTimeout);

    // Compare screen states
    const result = compareBuffers(
      direct.terminal.buffer.active,
      proxied.terminal.buffer.active,
      rows,
      cols,
    );

    return {
      scenario,
      compare: result,
      directTime: direct.elapsed,
      proxiedTime: proxied.elapsed,
    };
  } catch (err) {
    return {
      scenario,
      compare: { pass: false, totalCells: 0, diffCount: 0, diffs: [], summary: `ERROR: ${err}` },
      directTime: 0,
      proxiedTime: 0,
      error: String(err),
    };
  }
}

/**
 * Run all scenarios and report results.
 */
export async function runAllScenarios(scenarios: TestScenario[]): Promise<void> {
  const active = scenarios.filter(s => !s.skip);
  console.log(`\nRunning ${active.length} test scenarios...\n`);

  let passed = 0;
  let failed = 0;
  let errors = 0;

  for (const scenario of active) {
    process.stdout.write(`  ${scenario.name}... `);

    const result = await runScenario(scenario);

    if (result.error) {
      console.log(`ERROR (${result.error})`);
      errors++;
    } else if (result.compare.pass) {
      console.log(`PASS (direct: ${result.directTime}ms, proxied: ${result.proxiedTime}ms)`);
      passed++;
    } else {
      console.log(`FAIL (${result.compare.diffCount} diffs)`);
      console.log(formatReport(result.compare));
      failed++;
    }
  }

  console.log(`\n${'='.repeat(60)}`);
  console.log(`Results: ${passed} passed, ${failed} failed, ${errors} errors`);
  console.log(`${'='.repeat(60)}\n`);

  if (failed > 0 || errors > 0) {
    process.exit(1);
  }
}
