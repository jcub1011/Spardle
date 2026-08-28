/*
 * Visual constants + small helpers shared by the FX layer. Kept tiny on purpose —
 * grow it as the game's palette and motion needs take shape.
 */

/**
 * Hex colors for Phaser FX (numbers, not CSS strings).
 *
 * Mirrors the `--spd-*` tokens in `src/ui/styles/tokens.css`. Duplicated rather
 * than read from CSS because the FX canvas is painted by Phaser, which cannot
 * resolve a custom property — keep the two in step by hand.
 */
export const COLORS = {
  /** --spd-player-a */
  cyan: 0x00d1ff,
  /** --spd-player-b / --spd-danger */
  crimson: 0xff2e63,
  /** --spd-correct */
  mint: 0x14f195,
  /** --spd-present / --spd-warn */
  amber: 0xffae00,
  /** --spd-player-c */
  violet: 0xb97bff,
  /** --spd-player-d */
  yellow: 0xffde3a,
  /** --spd-gold */
  gold: 0xffd447,
} as const;

/** The colours a celebration blast draws from — the four player accents plus gold. */
export const CONFETTI_COLORS: readonly number[] = [
  COLORS.cyan,
  COLORS.crimson,
  COLORS.violet,
  COLORS.yellow,
  COLORS.gold,
  COLORS.mint,
];

/** Respect the user's reduced-motion preference — FX no-op when set. */
export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}
