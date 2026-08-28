/*
 * Round scoring — ported from `SpardleEngine.PointsForSolver`,
 * `PointsForNonSolver` and `BuildOutcomes`.
 *
 * THE GDD IS WRONG HERE and the code is authoritative. The design doc specifies a
 * flat 10 / 5 / 2 / 1 by placement with 0 for a DNF; the shipped engine scales
 * points with word length and pays partial credit for progress. Ported as the code
 * behaves, not as the doc reads — a 15-letter word is worth 26 points to whoever
 * takes it, and a player who found four of five letters still banks something.
 */

import { bestCorrectCount } from "./evaluate";
import { activeParticipants, type PlayerRuntime, type SpardleState } from "./state";
import type { PlayerRoundOutcome } from "./types";

/**
 * Points for solving at `placement`.
 *
 *   floor((10 * log10(L) + L) / placement)
 *
 * Reference values pinned by the C# tests: (5,1)=11, (5,2)=5, (5,3)=3, (10,1)=20,
 * (10,2)=10, (10,4)=5, (15,1)=26, (15,2)=13, (5,20)=0.
 *
 * Note that a 1-letter word pays `floor((0 + 1) / 1) = 1` — `log10(1)` is 0, so
 * the length term carries it. Nothing special-cases L=1.
 */
export function pointsForSolver(wordLength: number, placement: number): number {
  if (wordLength <= 0 || placement <= 0) return 0;
  return Math.floor((10 * Math.log10(wordLength) + wordLength) / placement);
}

/**
 * Partial credit for a non-solver.
 *
 *   floor((bestCorrectCount / L) * anchorPoints)
 *
 * `anchorPoints` is the LOWEST solver's score this round, or what 1st place would
 * have paid when nobody solved. Because `bestCorrectCount <= L - 1` for anyone who
 * did not solve, the result is structurally below the anchor — so a solver always
 * beats a non-solver without needing a separate rule.
 */
export function pointsForNonSolver(
  wordLength: number,
  bestCorrect: number,
  anchorPoints: number,
): number {
  if (wordLength <= 0 || bestCorrect <= 0 || anchorPoints <= 0) return 0;
  return Math.floor((bestCorrect / wordLength) * anchorPoints);
}

/** Sort key for a solver: `[primary, finishedAt]`. Tactician ranks on guess count
 *  first; Sprinter ignores it entirely, so its primary is a constant. */
function solverKey(runtime: PlayerRuntime, tactician: boolean): [number, number] {
  return [tactician ? runtime.guesses.length : 0, runtime.finishedAt ?? Number.MAX_SAFE_INTEGER];
}

/**
 * Score the round that just ended.
 *
 * Solvers are grouped by identical sort key and each group SHARES a placement, then
 * `placement += groupSize`. So a two-way tie for 2nd makes the next player 4th —
 * the GDD says 3rd, the code says 4th, and the C# tests pin 4th.
 *
 * Non-solvers all get `placement: 0` and `dnf: true`, including voluntary give-ups
 * (a give-up with no guesses scores 0, since `bestCorrect` is 0).
 */
export function buildRoundOutcomes(state: SpardleState): PlayerRoundOutcome[] {
  const participants = activeParticipants(state);
  const tactician = state.settings.winCondition === "tactician";

  const solvers = participants.filter((p) => p.runtime.hasFinishedRound && !p.runtime.dnf);
  const nonSolvers = participants.filter((p) => p.runtime.dnf || !p.runtime.hasFinishedRound);

  solvers.sort((a, b) => {
    const ka = solverKey(a.runtime, tactician);
    const kb = solverKey(b.runtime, tactician);
    return ka[0] - kb[0] || ka[1] - kb[1];
  });

  const wordLength = state.targetWord.length;
  const outcomes: PlayerRoundOutcome[] = [];

  let placement = 1;
  let lowestSolverPoints: number | null = null;

  for (let i = 0; i < solvers.length;) {
    const key = solverKey(solvers[i].runtime, tactician);
    let end = i + 1;
    while (end < solvers.length) {
      const next = solverKey(solvers[end].runtime, tactician);
      if (next[0] !== key[0] || next[1] !== key[1]) break;
      end++;
    }

    const points = pointsForSolver(wordLength, placement);
    lowestSolverPoints = points;
    for (let k = i; k < end; k++) {
      const { info, runtime } = solvers[k];
      outcomes.push({
        playerId: info.id,
        displayName: info.displayName,
        guessCount: runtime.guesses.length,
        finishedAt: runtime.finishedAt,
        dnf: false,
        pointsAwarded: points,
        placement,
      });
    }

    placement += end - i;
    i = end;
  }

  const anchor = lowestSolverPoints ?? pointsForSolver(wordLength, 1);

  for (const { info, runtime } of nonSolvers) {
    outcomes.push({
      playerId: info.id,
      displayName: info.displayName,
      guessCount: runtime.guesses.length,
      finishedAt: runtime.finishedAt,
      dnf: true,
      pointsAwarded: pointsForNonSolver(wordLength, bestCorrectCount(runtime.guesses), anchor),
      placement: 0,
    });
  }

  return outcomes;
}

/** Rounds where `playerId` took first place — the standings tiebreak, and the
 *  "Rounds Won" column. Legacy `SpardlePlayLogMetadata.RoundsWon`. */
export function roundsWon(state: SpardleState, playerId: string): number {
  let won = 0;
  for (const round of state.roundHistory) {
    for (const outcome of round.outcomes) {
      if (outcome.playerId === playerId && outcome.placement === 1) {
        won++;
        break;
      }
    }
  }
  return won;
}
