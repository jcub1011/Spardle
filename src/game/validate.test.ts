/*
 * Validation assertions ported from `SpardleEngineTests.cs`. The exact message
 * strings are asserted on purpose: they are what the player reads in a toast, so a
 * reworded message is a user-visible change, not a refactor.
 */

import { describe, expect, it } from "vitest";
import { createFakeKb } from "../authority/fakeKb";
import { DEFAULT_SETTINGS } from "./settings";
import type { GuessResult, SpardleSettings } from "./types";
import { isValidCompoundWord, preValidateGuess, validateGuess } from "./validate";

const FULL = [
  "crane",
  "slate",
  "prune",
  "busy",
  "waiting",
  "apple",
  "cat",
  "dogs",
  "a",
  "i",
  "aia",
];
const NYT = ["crane", "slate"];

const words = createFakeKb({ nyt: NYT, full: FULL }).words;

function settings(overrides: Partial<SpardleSettings> = {}): SpardleSettings {
  return { ...DEFAULT_SETTINGS, ...overrides };
}

function guessed(word: string, row: string): GuessResult {
  return { word, row, isCorrect: row === "c".repeat(row.length) };
}

const NO_POOL: ReadonlySet<string> = new Set<string>();

function check(
  target: string,
  guess: string,
  opts: {
    last?: GuessResult | null;
    settings?: Partial<SpardleSettings>;
    pool?: ReadonlySet<string>;
  } = {},
) {
  return validateGuess(
    target,
    opts.last ?? null,
    guess,
    settings(opts.settings),
    words,
    opts.pool ?? NO_POOL,
  );
}

describe("validateGuess — length", () => {
  it("rejects a guess of the wrong length first, before anything else", () => {
    const result = check("crane", "cran");
    expect(result).toEqual({ ok: false, message: "Guess must be 5 characters." });
  });

  it("accepts a real word of the right length", () => {
    expect(check("crane", "slate")).toEqual({ ok: true });
  });
});

describe("validateGuess — dictionary", () => {
  it("rejects a non-word when fallback is on and compounds are off", () => {
    expect(check("crane", "zzzzz")).toEqual({ ok: false, message: "Not a valid word." });
  });

  it("accepts any real word even when the source is the NYT list", () => {
    // The legacy IsValidWord always consulted the FULL pool, whatever source was
    // selected — this is what lets a player burn a guess on a non-answer word.
    expect(check("crane", "apple", { settings: { wordSource: "nyt" } })).toEqual({ ok: true });
  });

  it("restricts to the selected pool when fallback is off", () => {
    // "apple" is in `full` but not in `nyt`.
    expect(
      check("crane", "apple", { settings: { wordSource: "nyt", allowDictionaryFallback: false } }),
    ).toEqual({ ok: false, message: "Word not in list." });
    expect(
      check("crane", "slate", { settings: { wordSource: "nyt", allowDictionaryFallback: false } }),
    ).toEqual({ ok: true });
  });

  it("rejects everything outside the custom pool when fallback is off and the source is host/csv", () => {
    // `host`/`csv` have no dictionary behind them, so with fallback off the pool is
    // the only legal input. Legacy: `ToLibraryPool` returns null for these.
    const opts = { settings: { wordSource: "host" as const, allowDictionaryFallback: false } };
    expect(check("crane", "slate", opts)).toEqual({ ok: false, message: "Word not in list." });
    expect(check("crane", "slate", { ...opts, pool: new Set(["slate"]) })).toEqual({ ok: true });
  });

  it("always accepts a custom-pool word, even one that is not a real word", () => {
    expect(check("zzzzz", "zzzzz", { pool: new Set(["zzzzz"]) })).toEqual({ ok: true });
  });
});

describe("validateGuess — compound words", () => {
  it("accepts a decomposable string when compounds are allowed", () => {
    expect(check("aaaaaaaaaaa", "busywaiting", { settings: { allowCompoundWords: true } })).toEqual(
      { ok: true },
    );
  });

  it("still rejects it when compounds are off, with the plain message", () => {
    expect(check("aaaaaaaaaaa", "busywaiting")).toEqual({
      ok: false,
      message: "Not a valid word.",
    });
  });

  it("uses the compound-specific message when decomposition fails", () => {
    expect(check("zzzzzzz", "zzzzzzz", { settings: { allowCompoundWords: true } })).toEqual({
      ok: false,
      message: "Not a valid word or compound word.",
    });
  });
});

describe("isValidCompoundWord", () => {
  it("splits a two-word compound", () => {
    expect(isValidCompoundWord("busywaiting", words)).toBe(true);
  });

  it("refuses to build a word out of one- and two-letter words", () => {
    // "aia" = a + i + a would compose without the 3-character floor. The dictionary
    // here deliberately contains "a", "i" AND "aia" itself, so this also proves the
    // floor is applied to the WHOLE string, not just the fragments.
    expect(isValidCompoundWord("aia", words)).toBe(true); // it is a word in its own right
    expect(isValidCompoundWord("aiaia", words)).toBe(false); // but cannot be built from a+i+a+i+a
  });

  it("rejects anything shorter than the fragment floor", () => {
    expect(isValidCompoundWord("ai", words)).toBe(false);
    expect(isValidCompoundWord("a", words)).toBe(false);
  });

  it("treats the empty string as trivially decomposable", () => {
    expect(isValidCompoundWord("", words)).toBe(true);
  });

  it("stays inside the statement budget at the maximum word length", () => {
    // 64 characters is the legacy maximum, and the DP is O(n^2) lookups. This is a
    // smoke test that it terminates iteratively rather than recursing to the
    // sandbox's depth limit of 64.
    expect(isValidCompoundWord("z".repeat(64), words)).toBe(false);
  });
});

describe("validateGuess — hard mode", () => {
  it("does nothing on the first guess of a round", () => {
    expect(check("crane", "slate", { settings: { hardMode: true }, last: null })).toEqual({
      ok: true,
    });
  });

  it("pins a green letter to its position, with the position 1-indexed", () => {
    // Previous guess "slate" scored green at index 2 ('a'), so 'a' must stay there.
    const last = guessed("slate", "aacaa");
    expect(check("crane", "apple", { settings: { hardMode: true }, last })).toEqual({
      ok: false,
      message: "Hard Mode: A must be at position 3.",
    });
  });

  it("accepts a guess that keeps the green in place", () => {
    const last = guessed("slate", "aacaa");
    expect(check("crane", "crane", { settings: { hardMode: true }, last })).toEqual({ ok: true });
  });

  it("requires a yellow letter to reappear somewhere", () => {
    // Row chars are a/p/c: "apaaa" means index 1 ('p') was PRESENT and nothing was
    // green. "crane" has no 'p', so the count check is what fires.
    const last = guessed("apple", "apaaa");
    expect(check("crane", "crane", { settings: { hardMode: true }, last })).toEqual({
      ok: false,
      message: "Hard Mode: Guess must contain at least 1 'P'.",
    });
  });

  it("accepts a guess that reuses the yellow letter in a different position", () => {
    const last = guessed("apple", "apaaa"); // 'p' present
    expect(check("prune", "prune", { settings: { hardMode: true }, last })).toEqual({ ok: true });
  });

  it("checks green positions BEFORE letter counts", () => {
    // "capaa" over "apple": index 0 was CORRECT ('a') and index 2 PRESENT ('p').
    // "crane" violates both — it has no 'a' at index 0 and no 'p' at all — so this
    // pins that the POSITION check reports first.
    const last = guessed("apple", "capaa");
    expect(check("crane", "crane", { settings: { hardMode: true }, last })).toEqual({
      ok: false,
      message: "Hard Mode: A must be at position 1.",
    });
  });

  it("reports the required COUNT when a letter appears twice in the hints", () => {
    // "aabbb": both a's present but not green, so two a's are required.
    const last = guessed("aabbb", "ppaaa");
    const result = check("aacaa", "bbbbb", { settings: { hardMode: true }, last });
    expect(result).toEqual({
      ok: false,
      message: "Hard Mode: Guess must contain at least 2 'A'.",
    });
  });

  it("only looks at the PREVIOUS guess, not accumulated knowledge", () => {
    // A green found two guesses ago may be dropped. Weaker than real Wordle, and
    // weaker than the GDD claims — but it is what the engine does.
    const last = guessed("slate", "aaaaa"); // no hints at all
    expect(check("crane", "apple", { settings: { hardMode: true }, last })).toEqual({ ok: true });
  });
});

describe("preValidateGuess", () => {
  it("catches the wrong length without a dictionary", () => {
    expect(preValidateGuess(5, null, "cran")).toEqual({
      ok: false,
      message: "Guess must be 5 characters.",
    });
  });

  it("catches a hard-mode violation without a dictionary", () => {
    const last = guessed("slate", "aacaa");
    expect(preValidateGuess(5, last, "apple", { hardMode: true }).ok).toBe(false);
  });

  it("passes a well-formed guess through, leaving the dictionary check to the server", () => {
    // Deliberately a non-word: the client cannot know, so it must not reject here.
    expect(preValidateGuess(5, null, "zzzzz")).toEqual({ ok: true });
  });
});
