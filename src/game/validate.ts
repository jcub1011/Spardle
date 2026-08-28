/*
 * Guess validation — ported from `SpardleEngine.ValidateGuess` and
 * `IsValidCompoundWord`, preserving the check ORDER and the exact message strings,
 * because those messages are what the player sees in a toast.
 */

import { CORRECT, PRESENT, statusAt } from "./encode";
import { DEFAULT_SETTINGS } from "./settings";
import type { GuessResult, SpardleSettings } from "./types";
import { DICT_FULL, DICT_NYT, isRealWord, type WordLookup } from "./words";

/** `{ ok: true }`, or a rejection carrying the message the player is shown. */
export type ValidationResult = { ok: true } | { ok: false; message: string };

const OK: ValidationResult = { ok: true };

/**
 * Shortest fragment that may take part in a compound decomposition.
 *
 * Without a floor, any string of one-letter English words composes — "a" and "i"
 * are both in the dictionary, so "aia" would pass as a compound. 3 is the legacy
 * `MinCompoundFragmentLength`.
 */
export const MIN_COMPOUND_FRAGMENT = 3;

/**
 * Can `word` be cut into a sequence of valid words, each at least
 * `MIN_COMPOUND_FRAGMENT` long? ("busywaiting" = "busy" + "waiting".)
 *
 * ITERATIVE BOTTOM-UP DP, NOT RECURSION — and that is not a style preference. The
 * authority sandbox sets Jint's recursion limit to 64 and a 64-character guess is
 * exactly the legacy's maximum word length, so a recursive word-break would sit
 * right on the limit. Exceeding it is a CONSTRAINT VIOLATION, which the platform
 * treats as fatal: the whole lobby is closed, not just the intent rejected.
 *
 * Cost at the worst case (L=64): ~2,000 `has` lookups and roughly 15-30k
 * statements, against a per-invocation budget of 1,000,000 — comfortable.
 */
export function isValidCompoundWord(word: string, words: WordLookup): boolean {
  const n = word.length;
  if (n === 0) return true;
  if (n < MIN_COMPOUND_FRAGMENT) return false;

  // reachable[i] — the first i characters decompose cleanly.
  const reachable: boolean[] = new Array<boolean>(n + 1).fill(false);
  reachable[0] = true;

  for (let end = MIN_COMPOUND_FRAGMENT; end <= n; end++) {
    const lastStart = end - MIN_COMPOUND_FRAGMENT;
    for (let start = 0; start <= lastStart; start++) {
      if (reachable[start] && isRealWord(words, word.slice(start, end))) {
        reachable[end] = true;
        break;
      }
    }
  }
  return reachable[n];
}

/**
 * Hard mode: every hint the PREVIOUS guess revealed must be reused.
 *
 * Deliberately weaker than real Wordle's hard mode, and weaker than the GDD's
 * description ("any revealed hints must be used in all subsequent guesses"):
 * `SpardleEngine.ValidateGuess` compares only against `pState.Guesses.Last()`, so
 * a hint from two guesses ago may be dropped. Ported as-is.
 */
function checkHardMode(guess: string, last: GuessResult): ValidationResult {
  // 1. Greens stay pinned to their positions.
  for (let i = 0; i < last.word.length; i++) {
    if (statusAt(last.row, i) === "correct" && guess[i] !== last.word[i]) {
      return {
        ok: false,
        message: `Hard Mode: ${last.word[i].toUpperCase()} must be at position ${i + 1}.`,
      };
    }
  }

  // 2. Every green/yellow letter must reappear at least as many times. A Map
  //    rather than an object so iteration order is guaranteed insertion order and
  //    the first violated letter reported matches the C# enumeration.
  const required = new Map<string, number>();
  for (let i = 0; i < last.word.length; i++) {
    const s = last.row[i];
    if (s === CORRECT || s === PRESENT) {
      const letter = last.word[i];
      required.set(letter, (required.get(letter) ?? 0) + 1);
    }
  }

  for (const [letter, count] of required) {
    let seen = 0;
    for (let i = 0; i < guess.length; i++) {
      if (guess[i] === letter) seen++;
    }
    if (seen < count) {
      return {
        ok: false,
        message: `Hard Mode: Guess must contain at least ${count} '${letter.toUpperCase()}'.`,
      };
    }
  }

  return OK;
}

/**
 * Validate a guess against the live rules, in the legacy's exact order:
 * length -> hard mode -> custom-pool shortcut -> pool/dictionary -> compound.
 *
 * @param guess must already be lowercased and trimmed by the caller.
 * @param customWordPool a Set for O(1) membership — the legacy kept the ordered
 *   list for round selection and a derived `ImmutableHashSet` for exactly this.
 *
 * Never throws: a throw inside the sandbox is a contained failure, and five in a
 * row escalate to closing the lobby.
 */
export function validateGuess(
  targetWord: string,
  lastGuess: GuessResult | null,
  guess: string,
  settings: SpardleSettings,
  words: WordLookup,
  customWordPool: ReadonlySet<string>,
): ValidationResult {
  if (guess.length !== targetWord.length) {
    return { ok: false, message: `Guess must be ${targetWord.length} characters.` };
  }

  if (settings.hardMode && lastGuess !== null) {
    const hard = checkHardMode(guess, lastGuess);
    if (!hard.ok) return hard;
  }

  // A word the owner supplied is always legal, even if it is not a real word —
  // that is the point of a custom pool.
  if (customWordPool.has(guess)) return OK;

  if (!settings.allowDictionaryFallback) {
    // Restricted to the selected source. `host` and `csv` have no dictionary
    // behind them, so with fallback off the custom pool above is the ONLY legal
    // input — matching the legacy `ToLibraryPool` returning null for those.
    const dictionary =
      settings.wordSource === "nyt" ? DICT_NYT : settings.wordSource === "full" ? DICT_FULL : null;
    if (dictionary === null || !words.has(dictionary, guess)) {
      return { ok: false, message: "Word not in list." };
    }
    return OK;
  }

  if (!isRealWord(words, guess)) {
    if (settings.allowCompoundWords) {
      if (!isValidCompoundWord(guess, words)) {
        return { ok: false, message: "Not a valid word or compound word." };
      }
      return OK;
    }
    return { ok: false, message: "Not a valid word." };
  }

  return OK;
}

/**
 * The subset of validation a CLIENT can run without the dictionary: length and
 * hard mode. Everything it passes still gets re-validated by the authority — this
 * only saves a round trip on the two failures the player triggers most often, so
 * the toast is instant and no intent is spent.
 *
 * Deliberately does NOT consult the custom pool: the client only knows its size,
 * never its contents, so a pool word that is not a real word must reach the
 * authority to be accepted.
 */
export function preValidateGuess(
  wordLength: number,
  lastGuess: GuessResult | null,
  guess: string,
  settings: Pick<SpardleSettings, "hardMode"> = DEFAULT_SETTINGS,
): ValidationResult {
  if (guess.length !== wordLength) {
    return { ok: false, message: `Guess must be ${wordLength} characters.` };
  }
  if (settings.hardMode && lastGuess !== null) return checkHardMode(guess, lastGuess);
  return OK;
}
