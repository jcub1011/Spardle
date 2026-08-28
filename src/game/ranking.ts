/*
 * Live in-round ranking — ported from `Components/SpardleOpponentsRanking.cs`.
 *
 * Drives the LEADERS panel and the owner's observer gallery. Unlike `scoring.ts`
 * this is PRESENTATION ordering, not points: it answers "who is closest to
 * finishing right now?" and it runs on the client, over the letterless
 * `OpponentView`s the projection ships. It lives in `src/game/` rather than the UI
 * because it is pure and worth unit-testing against the C# tests.
 */

import { mergeBest, statusAt } from "./encode";
import type { SpardleSettings, StatusRow } from "./types";

/**
 * The fields ranking needs, stated structurally rather than as `OpponentView`.
 *
 * The client renders from `KBAuthority.currentView`, which is typed `DeepReadonly`
 * (and frozen at runtime under the local plugin), so its `rows` is a
 * `ReadonlyArray`. Accepting that here is what lets the UI pass the replicated view
 * straight in instead of copying it just to satisfy a mutable signature.
 */
export interface RankableOpponent {
  id: string;
  displayName: string;
  totalScore: number;
  guessCount: number;
  rows: readonly StatusRow[];
  hasFinishedRound: boolean;
  dnf: boolean;
  finishedAt: number | null;
}

export interface RankedOpponent<T extends RankableOpponent = RankableOpponent> {
  opponent: T;
  /** 1-based position in this ordering. */
  rank: number;
  /** Positions whose best-known status is green. */
  correctPositions: number;
  /** Positions whose best-known status is yellow. */
  presentPositions: number;
}

/**
 * Solved (0) before still-guessing (1) before DNF (2).
 *
 * The explicit DNF bucket is load-bearing: a player who gave up or exhausted their
 * guesses still carries a `finishedAt`, so without it the Sprinter tiebreak below
 * would sort forfeits ABOVE players who are still competing.
 */
function roundStateKey(opponent: RankableOpponent): number {
  if (opponent.hasFinishedRound && !opponent.dnf) return 0;
  if (opponent.dnf) return 2;
  return 1;
}

/**
 * Per-position best status across every guess so far, counted.
 *
 * Note this is a union across guesses, unlike `bestCorrectCount` in `evaluate.ts`
 * which is a per-guess maximum. Different questions: this one is "how much of the
 * word does this player know?", that one is "how well did their best single
 * attempt do?" (which is what partial credit pays on).
 */
export function computeLetterProgress(
  rows: readonly StatusRow[],
  wordLength: number,
): { correctPositions: number; presentPositions: number } {
  if (rows.length === 0 || wordLength <= 0) {
    return { correctPositions: 0, presentPositions: 0 };
  }
  const best = mergeBest(rows, wordLength);
  let correctPositions = 0;
  let presentPositions = 0;
  for (let i = 0; i < wordLength; i++) {
    const status = statusAt(best, i);
    if (status === "correct") correctPositions++;
    else if (status === "present") presentPositions++;
  }
  return { correctPositions, presentPositions };
}

function compareNames(a: string, b: string): number {
  return a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0;
}

/**
 * Order players for the in-round panels.
 *
 * Sprinter: bucket, then solvers by finish time, then non-solvers by letter
 * progress. Tactician: bucket, then most correct positions, then fewest guesses,
 * then absolute match standing. Display name breaks any remaining tie so the order
 * is stable frame to frame.
 *
 * Each tiebreak is written to be a NO-OP outside its target bucket (constant key),
 * which is how the C# collapsed three `ThenBy`s onto one list without the solver
 * keys leaking into the non-solver ordering.
 */
export function computeRanked<T extends RankableOpponent>(
  opponents: readonly T[],
  settings: Pick<SpardleSettings, "winCondition">,
  wordLength: number,
): RankedOpponent<T>[] {
  const entries = opponents.map((opponent) => {
    const progress = computeLetterProgress(opponent.rows, wordLength);
    return { opponent, ...progress };
  });

  const solved = (o: RankableOpponent): boolean => o.hasFinishedRound && !o.dnf;

  if (settings.winCondition === "sprinter") {
    entries.sort((a, b) => {
      const bucket = roundStateKey(a.opponent) - roundStateKey(b.opponent);
      if (bucket !== 0) return bucket;

      const finishA = solved(a.opponent) ? (a.opponent.finishedAt ?? Number.MAX_SAFE_INTEGER) : 0;
      const finishB = solved(b.opponent) ? (b.opponent.finishedAt ?? Number.MAX_SAFE_INTEGER) : 0;
      if (finishA !== finishB) return finishA - finishB;

      const correctA = solved(a.opponent) ? 0 : a.correctPositions;
      const correctB = solved(b.opponent) ? 0 : b.correctPositions;
      if (correctA !== correctB) return correctB - correctA;

      const presentA = solved(a.opponent) ? 0 : a.presentPositions;
      const presentB = solved(b.opponent) ? 0 : b.presentPositions;
      if (presentA !== presentB) return presentB - presentA;

      return compareNames(a.opponent.displayName, b.opponent.displayName);
    });
  } else {
    entries.sort((a, b) => {
      const bucket = roundStateKey(a.opponent) - roundStateKey(b.opponent);
      if (bucket !== 0) return bucket;
      if (a.correctPositions !== b.correctPositions) return b.correctPositions - a.correctPositions;
      if (a.opponent.guessCount !== b.opponent.guessCount) {
        return a.opponent.guessCount - b.opponent.guessCount;
      }
      if (a.opponent.totalScore !== b.opponent.totalScore) {
        return b.opponent.totalScore - a.opponent.totalScore;
      }
      return compareNames(a.opponent.displayName, b.opponent.displayName);
    });
  }

  return entries.map((entry, index) => ({ ...entry, rank: index + 1 }));
}

/** `m:ss`, floor-seconds, never negative. */
export function formatElapsed(ms: number): string {
  const clamped = ms > 0 ? ms : 0;
  const totalSeconds = Math.floor(clamped / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds < 10 ? "0" : ""}${seconds}`;
}

/**
 * The short badge on a player's row: `DNF`, a live guess count, an elapsed time,
 * or a tick. Legacy `FormatBadge`.
 *
 * Sprinter shows the finish time because that IS the win condition; Tactician
 * shows a tick, because there the guess count already visible on the row is what
 * matters and a time would be noise.
 */
export function formatBadge(
  opponent: RankableOpponent,
  settings: Pick<SpardleSettings, "winCondition">,
  roundStartedAt: number | null,
): string {
  if (opponent.dnf) return "DNF";
  if (!opponent.hasFinishedRound) return String(opponent.guessCount);

  if (
    settings.winCondition === "sprinter" &&
    roundStartedAt !== null &&
    opponent.finishedAt !== null
  ) {
    return formatElapsed(opponent.finishedAt - roundStartedAt);
  }

  return "✓";
}
