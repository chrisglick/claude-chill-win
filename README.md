# claude-chill-win

PTY proxy that fixes Claude Code's terminal scroll-jumping on Windows.

## The Problem

Claude Code uses [Ink](https://github.com/vadimdemedes/ink) for its terminal UI, which renders by repositioning the cursor and rewriting content. On Windows Terminal, this causes visible viewport jumping — the terminal scrolls erratically as each partial update renders independently.

## The Fix

claude-chill-win sits between your terminal and Claude Code as a transparent PTY proxy. It:

1. **Batches output** — Collects rapid terminal updates using a debounce + max-age timer strategy
2. **Wraps in synchronized output** — Each batch is wrapped in [DEC private mode 2026](https://gist.github.com/christianparpart/d8a62cc1ab659194571ec44513e5de92) escape sequences (`\x1b[?2026h` / `\x1b[?2026l`)
3. **Atomic rendering** — The terminal buffers everything between BEGIN and END markers, then renders it all at once — no intermediate cursor jumping visible

The two-timer strategy prevents both flicker (debounce coalesces rapid bursts) and viewport smooshing (max-age forces periodic flushes during sustained output).

**Supported terminals:** Windows Terminal 1.18+, iTerm2 3.5+, Kitty, Ghostty, foot, contour.

## Installation

```bash
npm install -g claude-chill-win
```

Or run directly:

```bash
npx claude-chill-win claude
```

## Usage

```bash
# Run Claude Code through the proxy (default)
claude-chill-win claude

# Pass arguments to Claude
claude-chill-win -- claude -p "hello"

# Custom throttle (higher = smoother but more latency)
claude-chill-win --throttle 100 claude

# Disable synchronized output wrapping
claude-chill-win --no-sync claude

# Proxy any command (not just Claude)
claude-chill-win -- any-command --with-args
```

### Options

| Flag | Default | Description |
|------|---------|-------------|
| `--throttle <ms>` | `50` | Render throttle in milliseconds |
| `--no-sync` | `false` | Disable synchronized output wrapping |
| `-h, --help` | | Show help |

## How It Works

```
┌─────────────┐     ┌──────────────────┐     ┌─────────────┐
│  Your        │     │  claude-chill-win │     │  Claude     │
│  Terminal    │◄───►│  (PTY proxy)     │◄───►│  Code       │
│              │     │                  │     │  (child PTY)│
└─────────────┘     └──────────────────┘     └─────────────┘
                          │
                    ┌─────┴─────┐
                    │ Debounce  │ Coalesces rapid Ink render bursts
                    │ Max-age   │ Forces flush every ~150ms
                    │ Sync wrap │ DEC 2026 atomic rendering
                    │ Buffer cap│ 64KB max prevents OOM
                    └───────────┘
```

- **Input** flows directly from your terminal to the child PTY (zero overhead)
- **Output** is batched, sync-wrapped, and flushed to your terminal atomically
- **Resize** events propagate from your terminal to the child PTY
- **Exit codes** pass through from child to parent
- **Ctrl+C** is forwarded to the child process via the PTY

## Development

```bash
# Run in development mode
npx tsx src/index.ts claude

# Run the A/B test suite (compares direct vs proxied screen states)
npm test

# Include Claude Code scenarios in tests
npm run test:claude

# Build for distribution
npm run build
```

## License

MIT
