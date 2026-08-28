/*
 * Word-queue tests. Ported from `SpardleEngineTests.cs`'s queue-generation cases,
 * with a seeded RNG so the random modes are deterministic.
 *
 * The interesting property here is the one the legacy went to some trouble for and
 * which is easy to lose in a port: in the length-RANGE mode the draw must be uniform
 * over WORDS, not over lengths.
 */

import { describe, expect, it } from "vitest";
import { createFakeKb } from "../authority/fakeKb";
import { DEFAULT_SETTINGS } from "./settings";
import type { SpardleSettings } from "./types";
import { fisherYates, generateRoundQueue, probeAvailableLengths, type Rng } from "./wordQueue";

/** A tiny linear-congruential generator, so "random" is reproducible. */
function seededRng(seed: number): Rng {
  let state = seed >>> 0;
  return (max: number): number => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return max > 0 ? state % max : 0;
  };
}

/** 3 words of length 3, 4 of length 4, 2 of length 6. Note the gap at length 5. */
const FULL = ["cat", "dog", "eel", "bird", "crab", "duck", "frog", "badger", "beaver"];
const NYT = ["crane", "slate", "prune"];

const words = createFakeKb({ nyt: NYT, full: FULL }).words;
const LENGTHS = probeAvailableLengths(words, 10);

function settings(overrides: Partial<SpardleSettings> = {}): SpardleSettings {
  return { ...DEFAULT_SETTINGS, ...overrides };
}

function queue(overrides: Partial<SpardleSettings>, pool: string[] = [], seed = 1): string[] {
  return generateRoundQueue(settings(overrides), pool, LENGTHS, words, seededRng(seed));
}

describe("probeAvailableLengths", () => {
  it("reports only lengths the dictionary has words at", () => {
    expect(LENGTHS).toEqual([3, 4, 6]);
  });

  it("stops at the cap, hiding the source list's freak long entries", () => {
    const long = createFakeKb({ full: ["a".repeat(190), "cat"] }).words;
    expect(probeAvailableLengths(long, 64)).toEqual([3]);
  });
});

describe("generateRoundQueue — the custom pool wins", () => {
  const pool = ["alpha", "bravo", "charlie", "delta"];

  it("overrides the selected dictionary source entirely", () => {
    // The legacy checked `CustomWordPool.Count > 0` BEFORE looking at WordPoolMode,
    // so a leftover pool silently hijacks a dictionary source. `rules.ts` clears the
    // pool when the owner switches source, but the precedence itself is ported.
    const result = queue({ wordSource: "nyt", wordOrder: "list" }, pool);
    expect(result).toEqual(["alpha", "bravo", "charlie", "delta"]);
  });

  it("ignores every length setting", () => {
    const result = queue(
      { wordSource: "full", constantWordLength: true, targetWordLength: 3, wordOrder: "list" },
      pool,
    );
    expect(result.map((w) => w.length)).toEqual([5, 5, 7, 5]);
  });

  it("walks the list in reverse for reverse-list", () => {
    expect(queue({ wordOrder: "reverse-list" }, pool)).toEqual([
      "delta",
      "charlie",
      "bravo",
      "alpha",
    ]);
  });

  it("caps at totalRounds", () => {
    expect(queue({ wordOrder: "list", totalRounds: 2 }, pool)).toEqual(["alpha", "bravo"]);
  });

  it("caps at the pool size when it is smaller than totalRounds", () => {
    expect(queue({ wordOrder: "list", totalRounds: 50 }, pool)).toHaveLength(4);
  });

  it("shuffles for BOTH random modes — a finite typed list cannot repeat", () => {
    const noRepeats = queue({ wordOrder: "random-no-repeats", totalRounds: 4 }, pool, 7);
    const withRepeats = queue({ wordOrder: "random-with-repeats", totalRounds: 4 }, pool, 7);
    expect([...noRepeats].sort()).toEqual([...pool].sort());
    expect([...withRepeats].sort()).toEqual([...pool].sort());
  });
});

describe("generateRoundQueue — nyt", () => {
  it("draws from the NYT list in file order for list mode", () => {
    // The fake indexes the way the platform does: length bucket then ordinal, so
    // these come out alphabetically, not in declaration order.
    expect(queue({ wordSource: "nyt", wordOrder: "list", totalRounds: 3 })).toEqual([
      "crane",
      "prune",
      "slate",
    ]);
  });

  it("reverses for reverse-list", () => {
    expect(queue({ wordSource: "nyt", wordOrder: "reverse-list", totalRounds: 3 })).toEqual([
      "slate",
      "prune",
      "crane",
    ]);
  });

  it("never repeats a word in random-no-repeats", () => {
    const result = queue(
      { wordSource: "nyt", wordOrder: "random-no-repeats", totalRounds: 3 },
      [],
      42,
    );
    expect(new Set(result).size).toBe(3);
  });

  it("caps at the pool size, not at totalRounds", () => {
    expect(queue({ wordSource: "nyt", wordOrder: "list", totalRounds: 50 })).toHaveLength(3);
  });

  it("returns nothing when the dictionary is empty", () => {
    const empty = createFakeKb({}).words;
    expect(
      generateRoundQueue(settings({ wordSource: "nyt" }), [], [], empty, seededRng(1)),
    ).toEqual([]);
  });
});

describe("generateRoundQueue — full, constant length", () => {
  it("draws only words of the requested length", () => {
    const result = queue({
      wordSource: "full",
      constantWordLength: true,
      targetWordLength: 4,
      wordOrder: "list",
      totalRounds: 4,
    });
    expect(result).toEqual(["bird", "crab", "duck", "frog"]);
  });

  it("returns nothing for a length the dictionary has no words at", () => {
    expect(
      queue({ wordSource: "full", constantWordLength: true, targetWordLength: 5, totalRounds: 3 }),
    ).toEqual([]);
  });

  it("repeats are possible in random-with-repeats but never in no-repeats", () => {
    const opts = {
      wordSource: "full" as const,
      constantWordLength: true,
      targetWordLength: 3,
      totalRounds: 3,
    };
    const unique = queue({ ...opts, wordOrder: "random-no-repeats" }, [], 5);
    expect(new Set(unique).size).toBe(3);
    // With only 3 words and 3 draws, no-repeats must be a permutation of all of them.
    expect([...unique].sort()).toEqual(["cat", "dog", "eel"]);
  });
});

describe("generateRoundQueue — full, length range", () => {
  const rangeOpts = {
    wordSource: "full" as const,
    constantWordLength: false,
    minWordLength: 3,
    maxWordLength: 6,
  };

  it("walks every length in the range for list mode, shortest bucket first", () => {
    const result = queue({ ...rangeOpts, wordOrder: "list", totalRounds: 9 });
    expect(result).toEqual([
      "cat",
      "dog",
      "eel", // length 3
      "bird",
      "crab",
      "duck",
      "frog", // length 4
      "badger",
      "beaver", // length 6
    ]);
  });

  it("walks it backwards for reverse-list", () => {
    const result = queue({ ...rangeOpts, wordOrder: "reverse-list", totalRounds: 3 });
    expect(result).toEqual(["beaver", "badger", "frog"]);
  });

  it("excludes lengths outside the range", () => {
    const result = queue({
      ...rangeOpts,
      minWordLength: 4,
      maxWordLength: 4,
      wordOrder: "list",
      totalRounds: 9,
    });
    expect(result.every((w) => w.length === 4)).toBe(true);
  });

  it("tolerates an inverted range by swapping the bounds", () => {
    const result = queue({
      ...rangeOpts,
      minWordLength: 6,
      maxWordLength: 3,
      wordOrder: "list",
      totalRounds: 9,
    });
    expect(result).toHaveLength(9);
  });

  it("returns nothing when the range contains no populated length", () => {
    expect(queue({ ...rangeOpts, minWordLength: 5, maxWordLength: 5, totalRounds: 3 })).toEqual([]);
  });

  it("samples uniformly over WORDS, not over lengths", () => {
    // The whole point of the prefix-sum indirection. Length 4 has 4 of the 9 words
    // and length 6 has 2, so over many draws length 4 must come up roughly twice as
    // often as length 6. A naive "pick a length, then a word" draw would make them
    // equally likely.
    const counts = new Map<number, number>();
    for (let seed = 0; seed < 600; seed++) {
      const [word] = queue(
        { ...rangeOpts, wordOrder: "random-with-repeats", totalRounds: 1 },
        [],
        seed,
      );
      if (word) counts.set(word.length, (counts.get(word.length) ?? 0) + 1);
    }
    const len4 = counts.get(4) ?? 0;
    const len6 = counts.get(6) ?? 0;
    expect(len4).toBeGreaterThan(len6);
    // 4/9 vs 2/9 is a 2:1 expectation; allow generous slack for 600 samples.
    expect(len4 / Math.max(len6, 1)).toBeGreaterThan(1.3);
    expect(len4 / Math.max(len6, 1)).toBeLessThan(3.2);
  });

  it("never repeats in random-no-repeats across the whole range", () => {
    const result = queue({ ...rangeOpts, wordOrder: "random-no-repeats", totalRounds: 9 }, [], 3);
    expect(result).toHaveLength(9);
    expect(new Set(result).size).toBe(9);
  });
});

describe("generateRoundQueue — host / csv", () => {
  it("returns nothing with an empty pool, so start can refuse", () => {
    expect(queue({ wordSource: "host", totalRounds: 5 })).toEqual([]);
    expect(queue({ wordSource: "csv", totalRounds: 5 })).toEqual([]);
  });
});

describe("fisherYates", () => {
  it("permutes without losing or duplicating elements", () => {
    const items = [1, 2, 3, 4, 5, 6, 7, 8];
    fisherYates(items, seededRng(11));
    expect([...items].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("is a no-op on 0 or 1 elements", () => {
    const one = ["only"];
    fisherYates(one, seededRng(1));
    expect(one).toEqual(["only"]);
    const none: string[] = [];
    fisherYates(none, seededRng(1));
    expect(none).toEqual([]);
  });
});
