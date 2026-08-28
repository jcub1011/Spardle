/*
 * Guess evaluation and the guess allowance — the two formulas at the heart of the
 * game. Ported from `SpardleEngine.EvaluateGuess`, `BestCorrectCount` and
 * `CalculateMaxGuesses`.
 */

import { ABSENT, CORRECT, countCorrect, isAllCorrect, PRESENT } from "./encode";
import type { GuessResult, StatusRow } from "./types";

/**
 * Standard two-pass Wordle scoring, duplicate-safe.
 *
 * Pass 1 claims exact positions and CONSUMES the matched target letter; pass 2
 * then hands out `present` only from what is left. That consumption is the whole
 * subtlety — without it, `target=apple, guess=aaaaa` would paint every `a` yellow
 * instead of `C A A A A`, and `target=lilac, guess=llama` would over-report.
 *
 * Test-locked cases from `SpardleEngineTests`:
 *   lilac / llama -> c p p a a
 *   apple / paper -> p p c p a
 *   apple / aaaaa -> c a a a a
 */
export function evaluateGuess(target: string, guess: string): GuessResult {
  const answer = target.toLowerCase();
  const word = guess.toLowerCase();
  const len = answer.length;

  // A mutable copy of the answer's letters; a claimed letter is blanked out.
  // `null` rather than "\0" so a guess containing a literal NUL cannot match a
  // consumed slot.
  const remaining: (string | null)[] = new Array<string | null>(len);
  for (let i = 0; i < len; i++) remaining[i] = answer[i];

  const status: string[] = new Array<string>(len).fill(ABSENT);

  for (let i = 0; i < len; i++) {
    if (word[i] === answer[i]) {
      status[i] = CORRECT;
      remaining[i] = null;
    }
  }

  for (let i = 0; i < len; i++) {
    if (status[i] === CORRECT) continue;
    const letter = word[i];
    const at = remaining.indexOf(letter);
    if (at !== -1) {
      status[i] = PRESENT;
      remaining[at] = null;
    }
  }

  const row: StatusRow = status.join("");
  return { word, row, isCorrect: isAllCorrect(row) };
}

/**
 * The most greens a player managed in any SINGLE guess.
 *
 * Feeds the partial-credit score for a non-solver. Note it is a per-guess maximum,
 * not a union across guesses — so a player who found `_ b _ _ e` and later
 * `a _ c _ _` scores 2, not 4. That is the legacy behaviour, and it is what makes
 * the value strictly less than the word length for anyone who did not solve.
 */
export function bestCorrectCount(guesses: readonly GuessResult[]): number {
  let best = 0;
  for (const guess of guesses) {
    const n = countCorrect(guess.row);
    if (n > best) best = n;
  }
  return best;
}

/**
 * C#'s `Math.Round(value, MidpointRounding.AwayFromZero)`.
 *
 * JS `Math.round` breaks ties toward +Infinity, so it disagrees on negatives
 * (-0.5 -> -0 vs -1). Every negative result here is clamped up to 6 anyway, but
 * matching the source exactly costs one line and removes a question.
 */
function roundAwayFromZero(value: number): number {
  return value >= 0 ? Math.floor(value + 0.5) : -Math.floor(-value + 0.5);
}

/**
 * How many guesses a word of this length earns.
 *
 *   G = max(6, round(6 + k * log2(L / 5)))
 *
 * NOTE the base-2 log and the floor of 6. The GDD specifies `ln` and no floor;
 * `SpardleEngine.CalculateMaxGuesses` uses `Math.Log2` and `Math.Max(6, ...)`, and
 * the code is authoritative. A 5-letter word gives exactly 6 either way, which is
 * presumably why the discrepancy survived.
 *
 * @param multiplier k — 1 Gentle, 2 Standard, 3 Brutal.
 */
export function calculateMaxGuesses(length: number, multiplier: number): number {
  if (length <= 0) return 6;
  const g = 6 + multiplier * Math.log2(length / 5);
  return Math.max(6, roundAwayFromZero(g));
}
