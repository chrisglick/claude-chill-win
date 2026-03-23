# claude-chill-win

PTY proxy that fixes Claude Code's terminal scroll-jumping on Windows.

## The Problem

Claude Code uses [Ink](https://github.com/vadimdemedes/ink) for its terminal UI, which renders by repositioning the cursor and rewriting content. On Windows Terminal, this causes visible viewport jumping — the terminal scrolls erratically as each partial update renders independently.

## The Fix

claude-chill-win sits between your terminal and Claude Code as a transparent PTY proxy. Instead of just batching output, it runs a full VT emulator ([xterm-headless](https://www.npmjs.com/package/@xterm/headless)) behind the scenes and only sends the **diff** to your terminal:

1. **VT emulation** — All child output feeds into an in-memory xterm terminal that tracks exact screen state (cells, colors, cursor position)
2. **Sync block interception** — Detects [DEC mode 2026](https://gist.github.com/christianparpart/d8a62cc1ab659194571ec44513e5de92) synchronized output blocks that Ink uses for atomic renders
3. **Diff rendering** — At a fixed frame rate (default 20 FPS), compares current screen state against the last rendered snapshot and emits only changed lines with full SGR color reconstruction
4. **OSC stripping** — Removes shell integration marks (OSC 133) that cause Windows Terminal to create phantom collapsible sections

The result: smooth, flicker-free output with full color preservation.

## Installation

### From npm (recommended)

```bash
npm install -g claude-chill-win
```

### From source

```bash
git clone https://github.com/anthropics/claude-chill-win.git
cd claude-chill-win
npm install
npm run build
npm link
```

> **Note:** `node-pty` is a native module that requires build tools. On Windows, you need either:
> - **Visual Studio Build Tools** with the "Desktop development with C++" workload, or
> - `npm install -g windows-build-tools` (from an elevated prompt)

### Verify installation

```bash
chill --help
```

## Usage

```bash
# Run Claude Code through the proxy (this is all you need)
chill claude

# Or use the full name
claude-chill-win claude

# Pass arguments to Claude
chill -- claude -p "hello"

# Custom frame rate (higher = smoother, more CPU)
chill --fps 30 claude

# Lower frame rate (less CPU, slightly choppier)
chill --fps 10 claude

# Proxy any command, not just Claude
chill -- vim
chill -- htop
```

### Options

| Flag | Default | Description |
|------|---------|-------------|
| `--fps <N>` | `20` | Render frame rate, 1-120 (20 = 50ms per frame) |
| `-h, --help` | | Show help |

### Making it your default

Add a shell alias so `claude` always runs through chill:

**PowerShell** (`$PROFILE`):
```powershell
function claude { chill claude @args }
```

**Bash/Zsh** (`.bashrc` / `.zshrc`):
```bash
alias claude='chill claude'
```

## How It Works

```
┌─────────────┐     ┌──────────────────────────────┐     ┌─────────────┐
│  Your        │     │  claude-chill-win             │     │  Claude     │
│  Terminal    │◄────│  (PTY proxy)                 │◄───►│  Code       │
│              │     │                              │     │  (child PTY)│
└─────────────┘     └──────────────────────────────┘     └─────────────┘
       ▲                        │
       │                 ┌──────┴──────┐
       │                 │ SyncParser  │ Splits output into sync/passthrough
       │                 │ OscStripper │ Removes OSC 133 shell marks
  Only changed           │ DiffEngine  │ xterm-headless VT emulator
  lines + SGR            │  └ render() │ Compares snapshots, emits diff
       │                 │ 20 FPS loop │ Fixed-rate render tick
       │                 └─────────────┘
       │
  ┌────┴────┐
  │ \e[2K   │  Per-line: cursor-move → clear → cell content + SGR colors
  │ \e[?25l │  Cursor hidden during update, restored after
  └─────────┘
```

- **Input** flows directly from your terminal to the child PTY (zero latency)
- **Output** goes through the VT emulator; only changed lines are rendered to your terminal
- **Colors** are fully reconstructed — palette, 256-color, and RGB/truecolor
- **Resize** events propagate to both the child PTY and the VT emulator
- **Exit codes** pass through from child to parent
- **Ctrl+C** is forwarded to the child process via the PTY

## Development

```bash
# Run in development mode (no build needed)
npx tsx src/index.ts claude

# Run the diff engine unit tests
npx tsx tests/diff.test.ts

# Type check
npx tsc --noEmit

# Build for distribution
npm run build
```

## Credits

Architecture follows [davidbeesley/claude-chill](https://github.com/davidbeesley/claude-chill) (Rust, Linux/macOS), reimplemented in TypeScript for Windows ConPTY compatibility.

## License

MIT
