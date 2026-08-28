/*
 * `normalizeSettings` is the anti-cheat for the settings drawer: the legacy clamps
 * lived in Razor markup that ran server-side, and here the same drawer is a browser
 * sending an untrusted intent. These tests are about what a hand-crafted
 * `updateSettings` cannot do.
 */

import { describe, expect, it } from "vitest";
import { BOUNDS, DEFAULT_SETTINGS, normalizeSettings, usesCustomPool } from "./settings";
import type { SpardleSettings } from "./types";

/** The lengths `words-full.txt` actually has, trimmed — note the gap at 26. */
const LENGTHS = [1, 2, 3, 4, 5, 8, 10, 15, 20, 25, 27];

function apply(patch: unknown, base: SpardleSettings = DEFAULT_SETTINGS): SpardleSettings {
  return normalizeSettings(base, patch, LENGTHS);
}

describe("normalizeSettings — untouched fields", () => {
  it("leaves everything alone for an empty patch", () => {
    // Except the length snap, which is why targetWordLength 5 has to be available.
    expect(apply({})).toEqual({ ...DEFAULT_SETTINGS });
  });

  it("ignores a non-object patch instead of throwing", () => {
    for (const junk of [null, undefined, 42, "nope", [1, 2]]) {
      expect(apply(junk).totalRounds).toBe(DEFAULT_SETTINGS.totalRounds);
    }
  });

  it("ignores unknown keys", () => {
    const result = apply({ nonsense: true, totalRounds: 7 });
    expect(result.totalRounds).toBe(7);
    expect("nonsense" in result).toBe(false);
  });

  it("distinguishes an absent key from an explicitly bad value", () => {
    // Absent -> keep. Present but wrong type -> keep. Neither may reset to default.
    const base = { ...DEFAULT_SETTINGS, totalRounds: 12 };
    expect(apply({}, base).totalRounds).toBe(12);
    expect(apply({ totalRounds: "eight" }, base).totalRounds).toBe(12);
  });
});

describe("normalizeSettings — numeric bounds", () => {
  it("clamps totalRounds into 1..50", () => {
    expect(apply({ totalRounds: 0 }).totalRounds).toBe(BOUNDS.totalRounds.min);
    expect(apply({ totalRounds: -5 }).totalRounds).toBe(BOUNDS.totalRounds.min);
    expect(apply({ totalRounds: 999 }).totalRounds).toBe(BOUNDS.totalRounds.max);
    expect(apply({ totalRounds: 7 }).totalRounds).toBe(7);
  });

  it("rounds a fractional value rather than keeping it", () => {
    expect(apply({ totalRounds: 7.6 }).totalRounds).toBe(8);
  });

  it("rejects NaN and Infinity, which would break every deadline downstream", () => {
    expect(apply({ totalRounds: NaN }).totalRounds).toBe(DEFAULT_SETTINGS.totalRounds);
    expect(apply({ roundTimer: Infinity }).roundTimer).toBe(DEFAULT_SETTINGS.roundTimer);
    expect(apply({ transitionDuration: -Infinity }).transitionDuration).toBe(
      DEFAULT_SETTINGS.transitionDuration,
    );
  });

  it("clamps transitionDuration into 2..15", () => {
    expect(apply({ transitionDuration: 1 }).transitionDuration).toBe(2);
    expect(apply({ transitionDuration: 60 }).transitionDuration).toBe(15);
  });
});

describe("normalizeSettings — the round timer's two modes", () => {
  it("treats 0 as Unlimited rather than clamping it up to 30", () => {
    // This is the bug the special case exists to prevent: clamping would silently
    // delete the owner's Unlimited toggle.
    expect(apply({ roundTimer: 0 }).roundTimer).toBe(0);
  });

  it("treats any negative value as Unlimited too", () => {
    expect(apply({ roundTimer: -1 }).roundTimer).toBe(0);
  });

  it("clamps a real timer into 30..600", () => {
    expect(apply({ roundTimer: 5 }).roundTimer).toBe(30);
    expect(apply({ roundTimer: 5000 }).roundTimer).toBe(600);
    expect(apply({ roundTimer: 90 }).roundTimer).toBe(90);
  });
});

describe("normalizeSettings — enums", () => {
  it("accepts every legal value", () => {
    expect(apply({ wordSource: "csv" }).wordSource).toBe("csv");
    expect(apply({ wordOrder: "reverse-list" }).wordOrder).toBe("reverse-list");
    expect(apply({ winCondition: "tactician" }).winCondition).toBe("tactician");
  });

  it("falls back to the current value for anything else", () => {
    expect(apply({ wordSource: "wordle" }).wordSource).toBe(DEFAULT_SETTINGS.wordSource);
    expect(apply({ winCondition: 3 }).winCondition).toBe(DEFAULT_SETTINGS.winCondition);
  });

  it("only allows the three difficulty choices the legacy select offered", () => {
    expect(apply({ difficultyMultiplier: 1 }).difficultyMultiplier).toBe(1);
    expect(apply({ difficultyMultiplier: 3 }).difficultyMultiplier).toBe(3);
    // 2.5 and 99 are not options; k feeds the guess allowance and an arbitrary
    // value would let a client hand itself extra guesses.
    expect(apply({ difficultyMultiplier: 2.5 }).difficultyMultiplier).toBe(2);
    expect(apply({ difficultyMultiplier: 99 }).difficultyMultiplier).toBe(2);
  });

  it("coerces nothing for booleans — only real booleans are taken", () => {
    expect(apply({ hardMode: true }).hardMode).toBe(true);
    expect(apply({ hardMode: "yes" }).hardMode).toBe(DEFAULT_SETTINGS.hardMode);
    expect(apply({ hardMode: 1 }).hardMode).toBe(DEFAULT_SETTINGS.hardMode);
  });
});

describe("normalizeSettings — word lengths", () => {
  it("snaps a requested length onto one the dictionary actually has", () => {
    // 26 has no words in the real dictionary; 25 and 27 do. Ties go to the smaller.
    expect(apply({ targetWordLength: 26 }).targetWordLength).toBe(25);
    expect(apply({ targetWordLength: 7 }).targetWordLength).toBe(8);
    expect(apply({ targetWordLength: 6 }).targetWordLength).toBe(5);
  });

  it("clamps beyond the selectable maximum before snapping", () => {
    expect(apply({ targetWordLength: 190 }).targetWordLength).toBe(27);
    expect(apply({ targetWordLength: 0 }).targetWordLength).toBe(1);
  });

  it("keeps min <= max, pushing the end the patch did NOT touch", () => {
    const base = { ...DEFAULT_SETTINGS, minWordLength: 3, maxWordLength: 8 };
    const raisedMin = apply({ minWordLength: 15 }, base);
    expect(raisedMin.minWordLength).toBe(15);
    expect(raisedMin.maxWordLength).toBe(15);

    const loweredMax = apply({ maxWordLength: 2 }, base);
    expect(loweredMax.maxWordLength).toBe(2);
    expect(loweredMax.minWordLength).toBe(2);
  });

  it("resolves a patch that inverts both ends in one go", () => {
    const base = { ...DEFAULT_SETTINGS, minWordLength: 3, maxWordLength: 8 };
    const result = apply({ minWordLength: 20, maxWordLength: 4 }, base);
    expect(result.minWordLength).toBeLessThanOrEqual(result.maxWordLength);
  });

  it("only range-clamps when no available lengths are known", () => {
    // The unit-test path: `availableLengths` is empty until the authority probes.
    const result = normalizeSettings(DEFAULT_SETTINGS, { targetWordLength: 26 }, []);
    expect(result.targetWordLength).toBe(26);
  });
});

describe("usesCustomPool", () => {
  it("is true only for the owner-supplied sources", () => {
    expect(usesCustomPool("host")).toBe(true);
    expect(usesCustomPool("csv")).toBe(true);
    expect(usesCustomPool("nyt")).toBe(false);
    expect(usesCustomPool("full")).toBe(false);
  });
});
