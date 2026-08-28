/*
 * The WIRE CONTRACT for Spardle.
 *
 * Every value here crosses the boundary between the authority module (which the
 * KnockBox server runs, sandboxed) and the clients that render it, so every value
 * must be STRICT JSON:
 *
 *   - no `undefined` — use `null` (an optional property that is sometimes absent
 *     serializes to nothing and reads back as `undefined`, which the local
 *     emulator's fidelity check rejects outright)
 *   - no Date / Map / Set / class instances / functions / cycles
 *
 * Nothing here imports Phaser, Lit, or the DOM: `src/game/` is shared by the
 * authority module and the client, and the authority runs in a bare sandbox.
 *
 * TWO THINGS THAT ARE NOT HERE, DELIBERATELY:
 *
 * 1. The authoritative state. `MatchState` below is the PROJECTION a client
 *    receives, not the truth. The truth lives in `SpardleState` (rules.ts) and
 *    holds the answer, the queue of every future answer, and every player's
 *    guessed letters — none of which may reach a client mid-round. See
 *    `project.ts` for the default-deny boundary.
 *
 * 2. `hostPlaysAlong` as a setting. The legacy `SpardleSettings` carried it but
 *    stripped any persisted value on load, because it is a start-button choice
 *    ("ENTER THE ARENA" vs "ENTER AS CHALLENGER"), not a saved rule. Here it
 *    rides on the `start` intent only, so it cannot be persisted by accident.
 */

/** High-level lifecycle of a match. Mirrors the legacy `Models/GamePhase.cs`. */
export type GamePhase = "Lobby" | "RoundIntro" | "Playing" | "RoundResults" | "GameOver";

/** The state of one letter tile, as the UI names it. */
export type LetterStatus = "absent" | "present" | "correct";

/**
 * One guess's tile statuses, encoded as a string with ONE CHARACTER PER TILE
 * (`a` absent / `p` present / `c` correct) — see `encode.ts`.
 *
 * This is the single most important size decision in the projection. The legacy
 * shape (`LetterStatus[]`) costs ~10 bytes of JSON per tile, and the observer
 * gallery projects every player's whole board: at the legacy's own limits
 * (20 players, a 64-letter word, k=3 so 17 guesses) that is 20 x 17 x 64 x 10 B
 * ~= 218 KB of opponent boards in a single frame. The platform caps an outbound
 * frame at 512 KiB and SILENTLY DROPS anything larger (it error-logs server-side;
 * the client just looks wedged). One char per tile takes the same worst case to
 * ~23 KB. `project.size.test.ts` pins it.
 */
export type StatusRow = string;

/** A lobby member, as the platform reports it (`init`, `onPlayerJoined`). */
export interface PlayerInfo {
  id: string;
  displayName: string;
}

/** Word source the room owner picks in the lobby. Legacy `SpardleWordSource`. */
export type WordSource = "nyt" | "full" | "host" | "csv";

/** Order in which the pool is walked across rounds. Legacy `WordOrderMode`. */
export type WordOrderMode = "random-no-repeats" | "random-with-repeats" | "list" | "reverse-list";

/** How a round's winner is decided. Legacy `WinConditionMode`. */
export type WinCondition = "sprinter" | "tactician";

/** The owner-configurable match rules. Legacy `SpardleSettings`. */
export interface SpardleSettings {
  wordSource: WordSource;
  wordOrder: WordOrderMode;
  winCondition: WinCondition;
  /** `full` source only: one fixed length, or sample across [min, max]. */
  constantWordLength: boolean;
  /** Used when `constantWordLength`. Forced to 5 by the `nyt` source. */
  targetWordLength: number;
  minWordLength: number;
  maxWordLength: number;
  hardMode: boolean;
  /** Round timer in SECONDS. 0 means unlimited (no expiry is scheduled at all). */
  roundTimer: number;
  allowDictionaryFallback: boolean;
  allowCompoundWords: boolean;
  /** Guess-allowance scaling constant k: 1 Gentle, 2 Standard, 3 Brutal. */
  difficultyMultiplier: number;
  waitForAll: boolean;
  revealAnswer: boolean;
  totalRounds: number;
  /** Round-intro and round-results countdown, in SECONDS. */
  transitionDuration: number;
}

/** A single evaluated guess. Legacy `Models/GuessResult.cs`. */
export interface GuessResult {
  /** The guessed word, lowercased. */
  word: string;
  /** Tile statuses, one char per tile. */
  row: StatusRow;
  isCorrect: boolean;
}

/**
 * Why the authority refused a guess, projected to its author ONLY.
 *
 * The platform gives `applyIntent` no error round-trip: returning `null` rejects
 * the intent and broadcasts nothing at all, which would silently swallow the
 * legacy's toasts ("NOT A VALID WORD", "HARD MODE: E MUST BE AT POSITION 3").
 * So a rejected guess instead stores the reason here, bumps `seq`, and returns a
 * non-null patch so the projections refresh. The client re-toasts whenever `seq`
 * changes — a counter rather than a flag, so the same message twice in a row
 * still fires.
 */
export interface Rejection {
  seq: number;
  message: string;
}

/** One player's result in a finished round. Legacy `PlayerRoundOutcome`. */
export interface PlayerRoundOutcome {
  playerId: string;
  displayName: string;
  guessCount: number;
  finishedAt: number | null;
  dnf: boolean;
  pointsAwarded: number;
  /** 1-based for solvers; ties share a placement. 0 for a non-solver. */
  placement: number;
}

/** A completed round, kept in authority state (never projected whole). */
export interface RoundResult {
  roundNumber: number;
  answer: string;
  outcomes: PlayerRoundOutcome[];
}

// ── The projection ────────────────────────────────────────────────────────────

/** The local player's own board — the only place guessed LETTERS are projected. */
export interface SelfView {
  id: string;
  guesses: GuessResult[];
  hasFinishedRound: boolean;
  dnf: boolean;
  finishedAt: number | null;
  totalScore: number;
  lastRoundPoints: number;
  rejection: Rejection | null;
}

/**
 * Another player, as everyone sees them: progress without letters.
 *
 * `rows` carries the tile colours but no words, which is what the legacy LEADERS
 * panel and host-observer gallery already rendered — so this is a faithful port
 * AND the reason the answer cannot leak through a rival's solved row.
 */
export interface OpponentView {
  id: string;
  displayName: string;
  totalScore: number;
  lastRoundPoints: number;
  guessCount: number;
  rows: StatusRow[];
  hasFinishedRound: boolean;
  dnf: boolean;
  finishedAt: number | null;
}

/**
 * Final-standings row. Built from the roster frozen at match start, so a player
 * who disconnects mid-match still appears with the score they earned — the
 * legacy `MatchParticipants` behaviour.
 */
export interface StandingView {
  id: string;
  displayName: string;
  totalScore: number;
  /** Rounds where this player took `placement === 1`. The standings tiebreak. */
  roundsWon: number;
}

/**
 * What a client receives — `snapshot(forPlayerId)`'s return value.
 *
 * `perRecipient: true` means this is built once per member per broadcast, so
 * everything here is either small or bounded. Notably absent: the answer while a
 * round is live, the round queue, the custom pool's contents, and any other
 * player's guessed letters.
 */
export interface MatchState {
  phase: GamePhase;
  /** 1-based while playing; 0 in the lobby. */
  currentRound: number;
  /** The queue's length once a match starts, else the configured `totalRounds`. */
  totalRounds: number;

  /**
   * `kb.now()` at projection time. The client subtracts its own clock to get an
   * offset, so a countdown derived from `phaseExpiresAt` is right even when the
   * two clocks disagree. Without it every timer is off by the skew.
   */
  serverNow: number;
  /** Absolute deadline on the SERVER clock, or null when nothing is pending. */
  phaseExpiresAt: number | null;
  roundStartedAt: number | null;

  settings: SpardleSettings;
  /**
   * Word lengths the `full` dictionary actually has, capped at 64. The client
   * cannot compute this (it has no `kb.words`), so the authority probes once in
   * `init` and ships it for the lobby's length dropdowns.
   */
  availableLengths: number[];
  /** Size of the owner's custom pool. The WORDS never leave the authority. */
  customWordPoolCount: number;

  /** Grid width: the current (or next) answer's length. Public information. */
  wordLength: number;
  /** Grid height: `calculateMaxGuesses(wordLength, difficultyMultiplier)`. */
  maxGuesses: number;
  /** The answer — only in `RoundResults`, and only if `settings.revealAnswer`. */
  answer: string | null;

  /** Null when this client is the observing owner. */
  you: SelfView | null;
  /** Whether this client is the display-only owner rather than a competitor. */
  isObserver: boolean;
  /** Every participant, self included, letterless. Roster order. */
  opponents: OpponentView[];

  /**
   * The just-finished round's outcomes, for the results table. Null outside
   * `RoundResults`.
   *
   * The full `roundHistory` is deliberately NOT projected: at 50 rounds x 20
   * players it is ~150 KB per frame, and the only things the legacy UI read from
   * it are this table and a rounds-won tally — which `standings` already carries.
   */
  lastRoundOutcomes: PlayerRoundOutcome[] | null;
  /** Cumulative standings over the frozen match roster. */
  standings: StandingView[];
  /** Top of `standings` once the match ends; null before that. */
  winnerId: string | null;
}

/**
 * Client → authority. UNTRUSTED: a modified client can send anything, which is
 * why `applyIntent` takes `unknown` and narrows every field itself.
 */
export type Intent =
  /** Owner only. `ownerPlaysAlong` distinguishes the two legacy start buttons. */
  | { kind: "start"; ownerPlaysAlong: boolean }
  /** Owner only, lobby only. A partial patch over the current settings. */
  | { kind: "updateSettings"; settings: Partial<SpardleSettings> }
  /** Owner only, lobby only. Replaces the custom pool (typed list or CSV). */
  | { kind: "setCustomPool"; words: string[] }
  | { kind: "guess"; word: string }
  | { kind: "giveUp" }
  /** Owner only, `GameOver` only. Settings and the custom pool survive. */
  | { kind: "returnToLobby" };

/**
 * Authority → clients.
 *
 * In `perRecipient` mode the platform sends NO deltas: a non-null return from
 * `applyIntent` / `tick` only signals "accepted", and the server then calls
 * `snapshot(playerId)` once per member. So the value is never rendered, and the
 * absolute-patch rule is satisfied for free. Typed as the projection anyway so
 * the signature stays honest about what a broadcast-mode port would need.
 */
export type Patch = MatchState;

/** Longest word the owner may put in a custom pool. Legacy lobby + CSV limit. */
export const MAX_WORD_LENGTH = 64;

/** Longest word the length dropdowns offer, so the dictionary's 190-char
 *  artifact never becomes a selectable "length". */
export const MAX_SELECTABLE_LENGTH = MAX_WORD_LENGTH;
