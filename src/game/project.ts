/*
 * THE SECRECY BOUNDARY. The only file allowed to turn a `SpardleState` into
 * something a client may see.
 *
 * The legacy had no equivalent, and did not need one: Blazor kept the whole state
 * server-side and each browser rendered only its own board, so `TargetWord` and
 * `RoundQueue` sitting in shared state were harmless. A real wire protocol makes
 * them a spoiler, so this projection is DEFAULT-DENY — it names every field that
 * goes out rather than copying the state and deleting a few keys, because the
 * copy-and-delete shape leaks anything added later by default.
 *
 * Four things never leave, in any phase:
 *   - `roundQueue`      every future answer
 *   - `customWordPool`  the owner's list (only its size is public)
 *   - another player's guessed LETTERS (rivals get colours only — which is what
 *     the legacy LEADERS panel and observer gallery already rendered)
 *   - `targetWord`, except in `RoundResults` and only if the owner enabled
 *     "Reveal Answer"
 *
 * Called once per member per broadcast (`perRecipient: true`), so it also has to be
 * cheap and SMALL. See `types.ts` on `StatusRow` and `project.size.test.ts` for the
 * 512 KiB frame budget this is written against.
 */

import { calculateMaxGuesses } from "./evaluate";
import { roundsWon } from "./scoring";
import { activeParticipants, type SpardleState } from "./state";
import type { MatchState, OpponentView, PlayerRoundOutcome, SelfView, StandingView } from "./types";

/**
 * The grid's width: the answer currently in play, or the one about to be.
 *
 * Revealing the NEXT answer's length during `RoundIntro` is intended — the legacy
 * intro screen shows a "LENGTH n" stat plate, read straight from
 * `RoundQueue[CurrentRound]`. It reveals nothing about which word it is.
 */
function resolveWordLength(state: SpardleState): number {
  if (state.targetWord.length > 0) return state.targetWord.length;
  if (state.currentRound < state.roundQueue.length) {
    return state.roundQueue[state.currentRound].length;
  }
  // Lobby, with no queue yet: the best guess from the configured rules, so the
  // board has a sane shape before the first round exists.
  return state.settings.constantWordLength ? state.settings.targetWordLength : 5;
}

/** Cumulative standings over the roster frozen at match start, so a player who
 *  disconnected still appears with the score they earned. Score desc, then rounds
 *  won desc — the ordering the podium, the table and the play log all share. */
function buildStandings(state: SpardleState): StandingView[] {
  const standings: StandingView[] = state.matchParticipants.map((info) => {
    const runtime = state.players[info.id];
    return {
      id: info.id,
      displayName: info.displayName,
      totalScore: runtime ? runtime.totalScore : 0,
      roundsWon: roundsWon(state, info.id),
    };
  });
  standings.sort((a, b) => b.totalScore - a.totalScore || b.roundsWon - a.roundsWon);
  return standings;
}

function buildSelf(state: SpardleState, forPlayerId: string): SelfView | null {
  const runtime = state.players[forPlayerId];
  if (!runtime) return null;
  return {
    id: runtime.id,
    // The ONLY place guessed letters are projected, and only to their author.
    guesses: runtime.guesses.map((g) => ({ ...g })),
    hasFinishedRound: runtime.hasFinishedRound,
    dnf: runtime.dnf,
    finishedAt: runtime.finishedAt,
    totalScore: runtime.totalScore,
    lastRoundPoints: runtime.lastRoundPoints,
    rejection: runtime.rejection === null ? null : { ...runtime.rejection },
  };
}

function buildOpponents(state: SpardleState): OpponentView[] {
  return activeParticipants(state).map(({ info, runtime }) => ({
    id: info.id,
    displayName: info.displayName,
    totalScore: runtime.totalScore,
    lastRoundPoints: runtime.lastRoundPoints,
    guessCount: runtime.guesses.length,
    // Colours without words. Note this is derived even for the local player: the
    // LEADERS panel ranks everyone by the same rules, self included.
    rows: runtime.guesses.map((g) => g.row),
    hasFinishedRound: runtime.hasFinishedRound,
    dnf: runtime.dnf,
    finishedAt: runtime.finishedAt,
  }));
}

/**
 * Build the view for one member.
 *
 * @param forPlayerId the requesting player, or null for a snapshot with no
 *   audience (the platform passes `undefined` in broadcast mode and a real id in
 *   per-recipient mode; `tick` in this game has no requester). A null recipient
 *   gets no `you`, which is correct: there is nobody to be.
 * @param now `kb.now()`, shipped as `serverNow` so each client can measure its own
 *   clock skew and render the countdown from the absolute deadline correctly.
 */
export function projectSnapshot(
  state: SpardleState,
  forPlayerId: string | null,
  now: number,
): MatchState {
  const isObserver = forPlayerId !== null && forPlayerId === state.observerId;
  const wordLength = resolveWordLength(state);

  // Revealed only on the results screen, and only when the owner allowed it. Note
  // GameOver does NOT reveal: the last round's results screen already had its
  // chance, and the legacy game-over screen shows no answer.
  const revealed =
    state.phase === "RoundResults" && state.settings.revealAnswer ? state.targetWord : null;

  const lastRound: PlayerRoundOutcome[] | null =
    state.phase === "RoundResults" && state.roundHistory.length > 0
      ? state.roundHistory[state.roundHistory.length - 1].outcomes.map((o) => ({ ...o }))
      : null;

  return {
    phase: state.phase,
    currentRound: state.currentRound,
    totalRounds: state.roundQueue.length > 0 ? state.roundQueue.length : state.settings.totalRounds,

    serverNow: now,
    phaseExpiresAt: state.phaseExpiresAt,
    roundStartedAt: state.roundStartedAt,

    settings: { ...state.settings },
    availableLengths: [...state.availableLengths],
    customWordPoolCount: state.customWordPool.length,

    wordLength,
    maxGuesses: calculateMaxGuesses(wordLength, state.settings.difficultyMultiplier),
    answer: revealed,

    you: isObserver || forPlayerId === null ? null : buildSelf(state, forPlayerId),
    isObserver,
    opponents: buildOpponents(state),

    lastRoundOutcomes: lastRound,
    standings: buildStandings(state),
    winnerId: state.winnerId,
  };
}
