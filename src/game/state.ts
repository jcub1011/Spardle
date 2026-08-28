/*
 * The AUTHORITATIVE state — the truth the KnockBox server holds and no client ever
 * sees. `types.ts` is what goes on the wire; this is what stays behind.
 *
 * Four fields here would ruin the game if they were projected, which is why the
 * split exists at all rather than being one shape with optional properties:
 *
 *   targetWord      the current answer
 *   roundQueue      EVERY future answer
 *   customWordPool  the owner's word list (only its size is public)
 *   players[].guesses  each player's guessed LETTERS (rivals get colours only)
 *
 * `project.ts` is the only file allowed to read this and produce a `MatchState`.
 * Legacy counterpart: `SpardleState.cs` + the private fields of `SpardleEngine`.
 */

import type {
  GuessResult,
  PlayerInfo,
  Rejection,
  RoundResult,
  SpardleSettings,
  GamePhase,
} from "./types";

/** One player's authoritative state. Legacy `Models/PlayerState.cs`. */
export interface PlayerRuntime {
  id: string;
  displayName: string;
  /** Cumulative across the match. */
  totalScore: number;
  /** Awarded by the round just scored, for the results table's `+n` chip. */
  lastRoundPoints: number;
  guesses: GuessResult[];
  hasFinishedRound: boolean;
  /** Solved -> false. Exhausted the allowance, gave up, or timed out -> true. */
  dnf: boolean;
  /** `kb.now()` when they finished. The Sprinter tiebreak. */
  finishedAt: number | null;
  /** Last refused guess, projected to this player only. */
  rejection: Rejection | null;
}

export interface SpardleState {
  phase: GamePhase;
  /** 1-based once a round is under way; 0 in the lobby. */
  currentRound: number;

  /** SECRET. The current answer. Empty outside a round. */
  targetWord: string;
  /** SECRET. Every answer for the whole match, chosen up front at start. */
  roundQueue: string[];
  /** SECRET. The owner's typed or CSV-uploaded pool, in entry order. */
  customWordPool: string[];
  /**
   * O(1) membership view over `customWordPool`, kept in lockstep by
   * `setCustomPool`. The legacy state derived exactly this from its setter so the
   * two could not desync; here it is rebuilt in one place for the same reason.
   */
  customWordPoolLookup: Set<string>;

  /** Absolute deadline on the server clock, or null when nothing is pending. */
  phaseExpiresAt: number | null;
  roundStartedAt: number | null;
  isRoundActive: boolean;

  settings: SpardleSettings;
  /** Lengths the `full` dictionary has words at, capped at 64. Probed once. */
  availableLengths: number[];

  players: Record<string, PlayerRuntime>;
  /** The LIVE roster — shrinks when someone leaves. Drives round-end checks. */
  roster: PlayerInfo[];
  /**
   * The roster FROZEN at match start, so a player who disconnects still appears in
   * the final standings with the score they earned. Legacy `MatchParticipants`.
   */
  matchParticipants: PlayerInfo[];

  /** Kept whole here; only the latest round's outcomes are ever projected. */
  roundHistory: RoundResult[];

  /**
   * The member holding the legacy "host" role: starts the match, edits settings,
   * returns to the lobby. Tracks the platform's lobby OWNER — `onPlayerLeft`
   * promotes a successor and calls `kb.setOwner`, so the two never diverge.
   */
  ownerId: string;
  /**
   * The member acting as the display-only shared screen, or null when everyone
   * competes. Decided by which start button the owner pressed, then FROZEN.
   *
   * Stored as an identity rather than the legacy's `HostIsParticipant` boolean
   * because this port has owner SUCCESSION and the legacy did not. If it were a
   * boolean read against `ownerId`, an observing owner leaving would promote a
   * competing player to owner and that player would then be silently excluded from
   * their own round — losing their guesses and their score. Pinning the observer by
   * id keeps succession (a lobby-powers question) independent of who is playing.
   */
  observerId: string | null;

  /** Set when the match ends: the top of the standings. */
  winnerId: string | null;
}

/** A fresh player entry. */
export function createPlayerRuntime(player: PlayerInfo): PlayerRuntime {
  return {
    id: player.id,
    displayName: player.displayName,
    totalScore: 0,
    lastRoundPoints: 0,
    guesses: [],
    hasFinishedRound: false,
    dnf: false,
    finishedAt: null,
    rejection: null,
  };
}

/** Clear per-round fields, keeping `totalScore` and the rejection counter.
 *  Legacy `PlayerState.ResetRound`. */
export function resetPlayerRound(player: PlayerRuntime): void {
  player.guesses = [];
  player.hasFinishedRound = false;
  player.dnf = false;
  player.finishedAt = null;
  player.lastRoundPoints = 0;
}

/**
 * The roster that actually plays: everyone, minus the owner when they chose to
 * observe.
 *
 * Used for round-end checks and scoring, and it reads the LIVE roster on purpose —
 * `players` retains entries for people who left (so the standings keep their
 * score), but an unfinished leaver must not hold the round open forever.
 */
export function activeRoster(state: SpardleState): PlayerInfo[] {
  const observerId = state.observerId;
  if (observerId === null) return state.roster;
  return state.roster.filter((p) => p.id !== observerId);
}

/** `activeRoster` paired with each member's runtime, skipping anyone without one. */
export function activeParticipants(
  state: SpardleState,
): Array<{ info: PlayerInfo; runtime: PlayerRuntime }> {
  const out: Array<{ info: PlayerInfo; runtime: PlayerRuntime }> = [];
  for (const info of activeRoster(state)) {
    const runtime = state.players[info.id];
    if (runtime) out.push({ info, runtime });
  }
  return out;
}
