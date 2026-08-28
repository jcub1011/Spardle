/*
 * Small presentation helpers shared across views. Pure, DOM-free, and outside
 * `src/game/` because none of it is a rule — it is how a rule is drawn.
 */

/** How many distinct player accent colours `tokens.css` defines. */
const ACCENT_COUNT = 4;

/**
 * A stable accent index for a player.
 *
 * Keyed on the player's ID rather than their position in a list, because the
 * observer gallery REORDERS as the ranking changes — a positional colour would
 * make a player change colour every time they overtook someone. The legacy used
 * `idx % 4` over a stable roster order, which had the same effect there.
 */
export function accentIndex(playerId: string): number {
  let hash = 0;
  for (let i = 0; i < playerId.length; i++) {
    hash = (hash * 31 + playerId.charCodeAt(i)) | 0;
  }
  return Math.abs(hash) % ACCENT_COUNT;
}

/** One or two initials from a display name. Legacy `SpardleLobbyPhase.Initials`. */
export function initials(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0) return "?";
  const parts = trimmed.split(/\s+/, 2);
  if (parts.length === 1) return parts[0][0].toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

/** `m:ss` from milliseconds, floor-seconds, never negative. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${seconds < 10 ? "0" : ""}${seconds}`;
}

/** Whole seconds remaining, rounded UP so a countdown shows "1" until it is
 *  really over rather than sitting on "0" for a full second. */
export function secondsRemaining(ms: number): number {
  return Math.max(0, Math.ceil(ms / 1000));
}

/** The ordinal suffix for a placement: 1st, 2nd, 3rd, 4th… */
export function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

/** `gold` / `silver` / `bronze` for the top three, else "". Used for rank chips. */
export function medalClass(placement: number): string {
  if (placement === 1) return "gold";
  if (placement === 2) return "silver";
  if (placement === 3) return "bronze";
  return "";
}
