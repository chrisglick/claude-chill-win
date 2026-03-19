/**
 * Synchronized Output escape sequences.
 *
 * When a terminal supports this protocol, updates wrapped in BEGIN/END
 * are buffered and rendered atomically — preventing partial renders
 * and viewport jumping.
 *
 * Supported by: Windows Terminal 1.18+, iTerm2 3.5+, Kitty, Ghostty, foot, contour
 * Ref: https://gist.github.com/christianparpart/d8a62cc1ab659194571ec44513e5de92
 */

// DEC private mode 2026
export const SYNC_BEGIN = '\x1b[?2026h';
export const SYNC_END = '\x1b[?2026l';

export function wrapSync(data: string): string {
  return SYNC_BEGIN + data + SYNC_END;
}
