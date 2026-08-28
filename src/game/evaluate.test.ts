/*
 * Assertions ported from `KnockBox.SpardleTests/Unit/SpardleEngineTests.cs`. Where
 * a case is named there, it is reproduced here rather than re-derived — that file
 * is the legacy game's executable spec.
 */

import { describe, expect, it } from "vitest";
import { bestCorrectCount, calculateMaxGuesses, evaluateGuess } from "./evaluate";
import { countCorrect, encodeStatuses, mergeBest, statusAt, toStatuses } from "./encode";
import type { GuessResult } from "./types";

describe("evaluateGuess", () => {
  it("marks an exact match all-correct", () => {
    const result = evaluateGuess("crane", "crane");
    expect(result.row).toBe("ccccc");
    expect(result.isCorrect).toBe(true);
  });

  // The duplicate-letter cases are the whole reason evaluation is two passes.
  it("consumes matched letters so duplicates are not over-reported (lilac / llama)", () => {
    expect(evaluateGuess("lilac", "llama").row).toBe("cppaa");
  });

  it("handles a shifted duplicate (apple / paper)", () => {
    expect(evaluateGuess("apple", "paper").row).toBe("ppcpa");
  });

  it("gives one green and no yellows when the guess is all one letter (apple / aaaaa)", () => {
    expect(evaluateGuess("apple", "aaaaa").row).toBe("caaaa");
  });

  it("normalises case on both sides", () => {
    const result = evaluateGuess("CRANE", "Crane");
    expect(result.word).toBe("crane");
    expect(result.isCorrect).toBe(true);
  });

  it("reports absent for a letter the answer does not contain at all", () => {
    expect(evaluateGuess("crane", "zzzzz").row).toBe("aaaaa");
  });

  it("works at length 1", () => {
    expect(evaluateGuess("a", "a").row).toBe("c");
    expect(evaluateGuess("a", "b").row).toBe("a");
  });

  it("marks a yellow only once when the answer holds one copy but the guess two", () => {
    // "eerie" has two e's before the final one; "sheep" offers two.
    const row = evaluateGuess("crane", "eebee").row;
    // Answer has a single 'e', at index 4. Pass 1 claims index 4; nothing is left
    // for the earlier e's.
    expect(row).toBe("aaaac");
  });
});

describe("bestCorrectCount", () => {
  const guess = (row: string): GuessResult => ({
    word: "x".repeat(row.length),
    row,
    isCorrect: false,
  });

  it("is 0 with no guesses", () => {
    expect(bestCorrectCount([])).toBe(0);
  });

  it("takes the maximum from a SINGLE guess, not the union across guesses", () => {
    // Two guesses each finding two different greens must score 2, not 4 — this is
    // what keeps partial credit strictly below a solver's score.
    expect(bestCorrectCount([guess("ccaaa"), guess("aaacc")])).toBe(2);
  });

  it("finds the best row regardless of order", () => {
    expect(bestCorrectCount([guess("caaaa"), guess("cccaa"), guess("ccaaa")])).toBe(3);
  });
});

describe("calculateMaxGuesses", () => {
  // The formula is max(6, round(6 + k*log2(L/5))) — LOG BASE 2 and a floor of 6.
  // The GDD says `ln` and no floor; the C# uses Log2 and Math.Max(6, ...).
  it("matches the k=2 (Standard) table from the C# tests", () => {
    expect(calculateMaxGuesses(3, 2)).toBe(6);
    expect(calculateMaxGuesses(4, 2)).toBe(6);
    expect(calculateMaxGuesses(5, 2)).toBe(6);
    expect(calculateMaxGuesses(10, 2)).toBe(8);
    expect(calculateMaxGuesses(15, 2)).toBe(9);
  });

  it("matches the k=3 (Brutal) cases from the C# tests", () => {
    expect(calculateMaxGuesses(3, 3)).toBe(6);
    expect(calculateMaxGuesses(4, 3)).toBe(6);
  });

  it("never drops below 6, however short the word", () => {
    for (const length of [1, 2, 3, 4, 5]) {
      expect(calculateMaxGuesses(length, 3)).toBe(6);
    }
  });

  it("gives Gentle fewer extra guesses than Brutal on a long word", () => {
    expect(calculateMaxGuesses(20, 1)).toBeLessThan(calculateMaxGuesses(20, 3));
  });

  it("returns 6 for a non-positive length rather than NaN", () => {
    expect(calculateMaxGuesses(0, 2)).toBe(6);
    expect(calculateMaxGuesses(-1, 2)).toBe(6);
  });

  it("stays inside the 512 KiB budget's assumption at the extreme", () => {
    // The frame-size test assumes 17 rows at L=64, k=3. Pin that here so the two
    // cannot drift apart silently.
    expect(calculateMaxGuesses(64, 3)).toBe(17);
  });
});

describe("status row encoding", () => {
  it("round-trips through encode and decode", () => {
    const statuses = toStatuses("capac");
    expect(statuses).toEqual(["correct", "absent", "present", "absent", "correct"]);
    expect(encodeStatuses(statuses)).toBe("capac");
  });

  it("reads an out-of-range or unknown character as absent instead of throwing", () => {
    expect(statusAt("cc", 9)).toBe("absent");
    expect(statusAt("z", 0)).toBe("absent");
  });

  it("counts greens", () => {
    expect(countCorrect("cacac")).toBe(3);
    expect(countCorrect("")).toBe(0);
  });

  it("merges rows to the best status per position, padded to the given width", () => {
    // Position 0: absent then correct -> correct. Position 4: never seen -> absent.
    expect(mergeBest(["apaaa", "caaaa"], 5)).toBe("cpaaa");
  });

  it("does not let a short row shrink the merged width", () => {
    expect(mergeBest(["cc"], 5)).toBe("ccaaa");
  });
});
