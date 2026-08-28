/*
 * Match settings: the defaults, and the one function that turns an untrusted
 * settings patch into a legal `SpardleSettings`.
 *
 * WHY NORMALISATION LIVES HERE RATHER THAN IN THE LOBBY UI.
 * The legacy clamps were in the Razor lobby (`Math.Clamp(seconds, 30, 600)`,
 * `min="1" max="50"`, a three-option select for k), which was safe because the
 * lobby ran on the server. Here the lobby is a browser and `updateSettings` is an
 * untrusted intent, so the same bounds have to be enforced by the authority or a
 * hand-crafted intent could set `roundTimer: -1` (breaking the deadline check) or
 * `targetWordLength: 26` (a length the dictionary has no words at, which would
 * produce an empty round queue and a match that ends the instant it starts).
 *
 * The lobby drawer imports these same bounds so its inputs and the authority
 * agree; the UI's job is convenience, not enforcement.
 */

import type { SpardleSettings, WordOrderMode, WordSource, WinCondition } from "./types";
import { MAX_SELECTABLE_LENGTH } from "./types";

/** Legacy `new SpardleSettings()`. */
export const DEFAULT_SETTINGS: Readonly<SpardleSettings> = {
  wordSource: "nyt",
  wordOrder: "random-no-repeats",
  winCondition: "sprinter",
  constantWordLength: true,
  targetWordLength: 5,
  minWordLength: 3,
  maxWordLength: 8,
  hardMode: false,
  roundTimer: 180, // 3 minutes
  allowDictionaryFallback: true,
  allowCompoundWords: false,
  difficultyMultiplier: 2,
  waitForAll: true,
  revealAnswer: true,
  totalRounds: 5,
  transitionDuration: 5,
};

/** Bounds the lobby inputs and `normalizeSettings` share. */
export const BOUNDS = {
  totalRounds: { min: 1, max: 50 },
  /** Seconds. 0 is also legal and means unlimited — see `clampRoundTimer`. */
  roundTimer: { min: 30, max: 600, step: 5 },
  transitionDuration: { min: 2, max: 15 },
} as const;

/** The three k values the legacy select offered: Gentle / Standard / Brutal. */
export const DIFFICULTY_CHOICES: readonly number[] = [1, 2, 3];

const WORD_SOURCES: readonly WordSource[] = ["nyt", "full", "host", "csv"];
const WORD_ORDERS: readonly WordOrderMode[] = [
  "random-no-repeats",
  "random-with-repeats",
  "list",
  "reverse-list",
];
const WIN_CONDITIONS: readonly WinCondition[] = ["sprinter", "tactician"];

/** True when this source draws from an owner-supplied pool rather than a dictionary. */
export function usesCustomPool(source: WordSource): boolean {
  return source === "host" || source === "csv";
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const n = Math.round(value);
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

function pickFrom<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/**
 * 0 means unlimited; anything else is clamped into [30, 600].
 *
 * The zero case has to be special because it is not "the smallest timer" but a
 * different mode — `enterPlaying` schedules no deadline at all for it, and the
 * timer widget renders as `∞ UNLIMITED`. Clamping 0 up to 30 would silently
 * delete the owner's Unlimited toggle.
 */
export function clampRoundTimer(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const n = Math.round(value);
  if (n <= 0) return 0;
  return clampInt(n, BOUNDS.roundTimer.min, BOUNDS.roundTimer.max, fallback);
}

/** Snap a requested length onto a length the dictionary actually has words at.
 *  Ties go to the smaller length, which keeps the choice deterministic. */
function snapToAvailable(length: number, availableLengths: readonly number[]): number {
  if (availableLengths.length === 0) return length;
  if (availableLengths.includes(length)) return length;
  let best = availableLengths[0];
  let bestDistance = Math.abs(best - length);
  for (const candidate of availableLengths) {
    const distance = Math.abs(candidate - length);
    if (distance < bestDistance || (distance === bestDistance && candidate < best)) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * Apply an untrusted partial patch to `current` and return legal settings.
 *
 * @param availableLengths lengths the `full` dictionary has words at (the
 *   authority probes these once in `init`). Empty during unit tests that do not
 *   care about lengths, in which case lengths are only range-clamped.
 */
export function normalizeSettings(
  current: SpardleSettings,
  patch: unknown,
  availableLengths: readonly number[] = [],
): SpardleSettings {
  const p = (typeof patch === "object" && patch !== null ? patch : {}) as Record<string, unknown>;
  const has = (key: string): boolean => Object.prototype.hasOwnProperty.call(p, key);
  const take = <T>(key: string, resolve: (raw: unknown) => T, keep: T): T =>
    has(key) ? resolve(p[key]) : keep;

  const difficulty = take(
    "difficultyMultiplier",
    (raw) =>
      typeof raw === "number" && DIFFICULTY_CHOICES.includes(raw)
        ? raw
        : current.difficultyMultiplier,
    current.difficultyMultiplier,
  );

  // Both ends are resolved before clamping so a patch that moves min past max (or
  // vice versa) lands somewhere sane instead of depending on property order.
  let minWordLength = clampInt(
    take("minWordLength", (raw) => raw, current.minWordLength),
    1,
    MAX_SELECTABLE_LENGTH,
    current.minWordLength,
  );
  let maxWordLength = clampInt(
    take("maxWordLength", (raw) => raw, current.maxWordLength),
    1,
    MAX_SELECTABLE_LENGTH,
    current.maxWordLength,
  );
  minWordLength = snapToAvailable(minWordLength, availableLengths);
  maxWordLength = snapToAvailable(maxWordLength, availableLengths);
  if (minWordLength > maxWordLength) {
    // Whichever end the patch touched wins; the other follows it. Mirrors the
    // legacy `SetMinWordLength` / `SetMaxWordLength` pair, which pushed the other
    // bound along inside a single atomic `with`.
    if (has("minWordLength")) maxWordLength = minWordLength;
    else minWordLength = maxWordLength;
  }

  const targetWordLength = snapToAvailable(
    clampInt(
      take("targetWordLength", (raw) => raw, current.targetWordLength),
      1,
      MAX_SELECTABLE_LENGTH,
      current.targetWordLength,
    ),
    availableLengths,
  );

  return {
    wordSource: take(
      "wordSource",
      (raw) => pickFrom(raw, WORD_SOURCES, current.wordSource),
      current.wordSource,
    ),
    wordOrder: take(
      "wordOrder",
      (raw) => pickFrom(raw, WORD_ORDERS, current.wordOrder),
      current.wordOrder,
    ),
    winCondition: take(
      "winCondition",
      (raw) => pickFrom(raw, WIN_CONDITIONS, current.winCondition),
      current.winCondition,
    ),
    constantWordLength: take(
      "constantWordLength",
      (raw) => bool(raw, current.constantWordLength),
      current.constantWordLength,
    ),
    targetWordLength,
    minWordLength,
    maxWordLength,
    hardMode: take("hardMode", (raw) => bool(raw, current.hardMode), current.hardMode),
    roundTimer: take(
      "roundTimer",
      (raw) => clampRoundTimer(raw, current.roundTimer),
      current.roundTimer,
    ),
    allowDictionaryFallback: take(
      "allowDictionaryFallback",
      (raw) => bool(raw, current.allowDictionaryFallback),
      current.allowDictionaryFallback,
    ),
    allowCompoundWords: take(
      "allowCompoundWords",
      (raw) => bool(raw, current.allowCompoundWords),
      current.allowCompoundWords,
    ),
    difficultyMultiplier: difficulty,
    waitForAll: take("waitForAll", (raw) => bool(raw, current.waitForAll), current.waitForAll),
    revealAnswer: take(
      "revealAnswer",
      (raw) => bool(raw, current.revealAnswer),
      current.revealAnswer,
    ),
    totalRounds: take(
      "totalRounds",
      (raw) => clampInt(raw, BOUNDS.totalRounds.min, BOUNDS.totalRounds.max, current.totalRounds),
      current.totalRounds,
    ),
    transitionDuration: take(
      "transitionDuration",
      (raw) =>
        clampInt(
          raw,
          BOUNDS.transitionDuration.min,
          BOUNDS.transitionDuration.max,
          current.transitionDuration,
        ),
      current.transitionDuration,
    ),
  };
}
