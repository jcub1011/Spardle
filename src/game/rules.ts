/*
 * THE RULES — the single source of truth for what a player may do and what the
 * state becomes. Ported from the phase-transition and guess-handling halves of
 * `SpardleEngine.cs`.
 *
 * These run inside the KnockBox server's sandbox (via `src/authority/authority.ts`),
 * so: no DOM, no console, no timers, and NO `Date` — the sandbox deletes it, and
 * every function that needs the clock takes `now` as a parameter instead. Nothing
 * here throws, either: a throw crossing out of the module is a *contained* failure
 * and five consecutive ones close the lobby, so an illegal intent returns `false`.
 *
 * Clients never call these. A client renders whatever `project.ts` published.
 *
 * WHAT `applyIntent` RETURNS, AND WHY IT IS A BOOLEAN.
 * The platform's `applyIntent` hook wants `Patch | null`, but in `perRecipient`
 * mode the patch VALUE is discarded — a non-null return only signals "accepted",
 * after which the server calls `snapshot(playerId)` once per member. So these
 * functions return "did anything change?" and `authority.ts` does the single
 * projection. Returning a projection from here would build one that is thrown away.
 */

import { calculateMaxGuesses, evaluateGuess } from "./evaluate";
import { DEFAULT_SETTINGS, normalizeSettings } from "./settings";
import { buildRoundOutcomes } from "./scoring";
import {
  activeParticipants,
  activeRoster,
  createPlayerRuntime,
  resetPlayerRound,
  type SpardleState,
} from "./state";
import { MAX_WORD_LENGTH, type Intent, type PlayerInfo } from "./types";
import { validateGuess } from "./validate";
import { generateRoundQueue, type Rng } from "./wordQueue";
import type { WordLookup } from "./words";

/**
 * Most words an owner-supplied pool may hold.
 *
 * The legacy had no count limit — its only bound was the 1 MB cap on a CSV upload,
 * which is fine when the lobby runs server-side. Here `setCustomPool` is an intent
 * that crosses a WebSocket with a 512 KiB frame limit, so an unbounded pool would
 * simply be dropped in transit with no error anywhere. 5,000 is far above what the
 * game can consume (`totalRounds` caps at 50) while keeping the frame small; the
 * lobby UI trims to this and says so.
 */
export const MAX_CUSTOM_POOL_WORDS = 5000;

export function createState(players: readonly PlayerInfo[]): SpardleState {
  const runtimes: Record<string, ReturnType<typeof createPlayerRuntime>> = {};
  for (const player of players) runtimes[player.id] = createPlayerRuntime(player);

  return {
    phase: "Lobby",
    currentRound: 0,
    targetWord: "",
    roundQueue: [],
    customWordPool: [],
    customWordPoolLookup: new Set<string>(),
    phaseExpiresAt: null,
    roundStartedAt: null,
    isRoundActive: false,
    settings: { ...DEFAULT_SETTINGS },
    availableLengths: [],
    players: runtimes,
    roster: [...players],
    matchParticipants: [],
    roundHistory: [],
    ownerId: players.length > 0 ? players[0].id : "",
    observerId: null,
    winnerId: null,
  };
}

// ── Phase transitions ────────────────────────────────────────────────────────
// Ported from `EnterRoundIntro` / `EnterPlaying` / `StartNextRound` /
// `CompleteRound` / `AdvanceAfterResults` / `EnterGameOver`. The legacy scheduled
// each transition with `ScheduleCallback(delay, …)`; here each one writes an
// absolute `phaseExpiresAt` and `tick` notices when it passes.

/**
 * The round-1 countdown. Entered ONLY from `start`.
 *
 * Rounds 2+ deliberately skip it and go `RoundResults -> Playing` directly, which
 * is what `AdvanceAfterResults` does — they get the in-page `SPAR!` curtain
 * instead. The GDD implies an intro every round; the engine only ever calls
 * `EnterRoundIntro` from `StartAsyncCore`.
 */
function enterRoundIntro(state: SpardleState, now: number): void {
  if (state.currentRound >= state.roundQueue.length) {
    enterGameOver(state);
    return;
  }
  state.phase = "RoundIntro";
  state.phaseExpiresAt = now + state.settings.transitionDuration * 1000;
  state.isRoundActive = false;
}

function enterPlaying(state: SpardleState, now: number): void {
  if (!startNextRound(state, now)) return;
  state.phase = "Playing";
  // 0 is not "the shortest timer" but a different mode: no deadline is written at
  // all, `tick` finds nothing to expire, and the widget renders `∞ UNLIMITED`.
  state.phaseExpiresAt =
    state.settings.roundTimer > 0 ? now + state.settings.roundTimer * 1000 : null;
}

/** Load the next answer and reset everyone's board. Returns false when the queue
 *  is spent (and the match has therefore ended). */
function startNextRound(state: SpardleState, now: number): boolean {
  if (state.currentRound >= state.roundQueue.length) {
    enterGameOver(state);
    return false;
  }

  state.targetWord = state.roundQueue[state.currentRound];
  state.roundStartedAt = now;
  state.isRoundActive = true;
  // Incremented AFTER indexing, so `currentRound` reads as the 1-based round
  // number for the whole of `Playing` — which is what the HUD shows.
  state.currentRound++;

  for (const info of activeRoster(state)) {
    const existing = state.players[info.id];
    if (existing) resetPlayerRound(existing);
    else state.players[info.id] = createPlayerRuntime(info);
  }
  return true;
}

function completeRound(state: SpardleState, now: number): void {
  state.isRoundActive = false;

  const outcomes = buildRoundOutcomes(state);
  state.roundHistory.push({
    roundNumber: state.currentRound,
    answer: state.targetWord,
    outcomes,
  });

  for (const outcome of outcomes) {
    const runtime = state.players[outcome.playerId];
    if (runtime) {
      runtime.lastRoundPoints = outcome.pointsAwarded;
      runtime.totalScore += outcome.pointsAwarded;
    }
  }

  state.phase = "RoundResults";
  state.phaseExpiresAt = now + state.settings.transitionDuration * 1000;
}

function advanceAfterResults(state: SpardleState, now: number): void {
  if (state.currentRound >= state.roundQueue.length) enterGameOver(state);
  else enterPlaying(state, now);
}

function enterGameOver(state: SpardleState): void {
  state.phase = "GameOver";
  state.isRoundActive = false;
  state.phaseExpiresAt = null;
  state.winnerId = topOfStandings(state);
}

/** Highest total score, tiebroken by rounds won — the same ordering the final
 *  standings screen and the play log use, so the crown matches the table. */
function topOfStandings(state: SpardleState): string | null {
  let bestId: string | null = null;
  let bestScore = -1;
  let bestWins = -1;

  for (const info of state.matchParticipants) {
    const runtime = state.players[info.id];
    const score = runtime ? runtime.totalScore : 0;
    let wins = 0;
    for (const round of state.roundHistory) {
      for (const outcome of round.outcomes) {
        if (outcome.playerId === info.id && outcome.placement === 1) {
          wins++;
          break;
        }
      }
    }
    if (score > bestScore || (score === bestScore && wins > bestWins)) {
      bestId = info.id;
      bestScore = score;
      bestWins = wins;
    }
  }
  return bestId;
}

/**
 * Should the round stop now? Ported from `CheckRoundEnd`.
 *
 * Evaluated over ACTIVE participants only, and that is the fix for a real hang: a
 * player who leaves mid-round is gone from the roster but leaves no guess behind to
 * re-trigger this check, so a departed unfinished player would otherwise hold the
 * round open until the timer — or forever, when the timer is unlimited.
 *
 * An empty participant set ends the round immediately, which falls out of `every`
 * being vacuously true. That is the legacy behaviour too (`All()` on an empty
 * sequence), and it is what stops an emptied lobby from stalling.
 */
function checkRoundEnd(state: SpardleState, now: number): void {
  const participants = activeParticipants(state).map((p) => p.runtime);

  let shouldEnd: boolean;
  if (state.settings.waitForAll) {
    shouldEnd = participants.every((p) => p.hasFinishedRound);
  } else if (state.settings.winCondition === "sprinter") {
    // First correct answer ends it — but an all-DNF field must end it too, or a
    // round where everyone exhausts their guesses would never resolve.
    shouldEnd =
      participants.some((p) => p.hasFinishedRound && !p.dnf) ||
      participants.every((p) => p.hasFinishedRound);
  } else {
    // Tactician needs every board finished before "fewest guesses" means anything.
    shouldEnd = participants.every((p) => p.hasFinishedRound);
  }

  if (shouldEnd) completeRound(state, now);
}

// ── Intents ──────────────────────────────────────────────────────────────────

/** Record why a guess was refused, for a toast on the author's screen only.
 *  `seq` is monotonic and never reset, so the same message twice in a row still
 *  reads as two distinct rejections. */
function reject(state: SpardleState, playerId: string, message: string): boolean {
  const runtime = state.players[playerId];
  if (!runtime) return false;
  runtime.rejection = { seq: (runtime.rejection?.seq ?? 0) + 1, message };
  return true;
}

/** Normalise an owner-supplied word list the way the legacy lobby and its CSV
 *  parser both did: split already done by the caller, then trim, lowercase, and
 *  keep 1..64 characters. */
function normalizeCustomPool(words: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const raw of words) {
    if (typeof raw !== "string") continue;
    const word = raw.trim().toLowerCase();
    if (word.length > 0 && word.length <= MAX_WORD_LENGTH) out.push(word);
    if (out.length >= MAX_CUSTOM_POOL_WORDS) break;
  }
  return out;
}

/**
 * Validate an intent against the authoritative state and apply it.
 *
 * `action` is deliberately typed `unknown`: it is whatever bytes a client sent, and
 * the type system cannot narrow it across the wire.
 *
 * @returns true when the state changed and the projections should be re-sent.
 *   false REJECTS: nothing is broadcast at all and the client re-converges on the
 *   next state it receives. Note that a refused GUESS returns *true* — it changed
 *   the player's `rejection`, which is how the legacy's toast survives a protocol
 *   with no error round-trip.
 */
export function applyIntent(
  state: SpardleState,
  fromId: string,
  action: unknown,
  words: WordLookup,
  now: number,
  rng: Rng,
): boolean {
  if (typeof action !== "object" || action === null) return false;
  const intent = action as Partial<Intent> & { kind?: unknown };

  switch (intent.kind) {
    case "start":
      return applyStart(state, fromId, intent, words, now, rng);
    case "updateSettings":
      return applyUpdateSettings(state, fromId, intent);
    case "setCustomPool":
      return applySetCustomPool(state, fromId, intent);
    case "guess":
      return applyGuess(state, fromId, intent, words, now);
    case "giveUp":
      return applyGiveUp(state, fromId, now);
    case "returnToLobby":
      return applyReturnToLobby(state, fromId);
    default:
      return false;
  }
}

function applyStart(
  state: SpardleState,
  fromId: string,
  intent: { ownerPlaysAlong?: unknown },
  words: WordLookup,
  now: number,
  rng: Rng,
): boolean {
  if (fromId !== state.ownerId) return false;
  if (state.phase !== "Lobby") return false;

  // A solo owner always plays — there would be nobody left to watch. Otherwise the
  // two start buttons decide. Legacy: `Players.Length == 0 || HostPlaysAlong`,
  // where `Players` excluded the host, hence `roster.length <= 1` here.
  const ownerPlaysAlong = intent.ownerPlaysAlong === true;
  const observing = state.roster.length > 1 && !ownerPlaysAlong;
  const observerId = observing ? state.ownerId : null;

  // Build the queue against the roster we are ABOUT to freeze, so `observerId` is
  // already in place for `activeRoster`.
  state.observerId = observerId;
  const queue = generateRoundQueue(
    state.settings,
    state.customWordPool,
    state.availableLengths,
    words,
    rng,
  );
  if (queue.length === 0) {
    // Nothing to play — an empty custom pool, or a length the dictionary has no
    // words at. Refuse rather than starting a match that ends on its first tick.
    state.observerId = null;
    return false;
  }

  state.roundQueue = queue;
  state.matchParticipants = activeRoster(state).map((p) => ({ ...p }));
  state.currentRound = 0;
  state.roundHistory = [];
  state.winnerId = null;
  state.targetWord = "";
  state.roundStartedAt = null;

  for (const info of state.matchParticipants) {
    const existing = state.players[info.id];
    if (existing) {
      existing.totalScore = 0;
      existing.lastRoundPoints = 0;
      resetPlayerRound(existing);
    } else {
      state.players[info.id] = createPlayerRuntime(info);
    }
  }

  enterRoundIntro(state, now);
  return true;
}

function applyUpdateSettings(
  state: SpardleState,
  fromId: string,
  intent: { settings?: unknown },
): boolean {
  if (fromId !== state.ownerId || state.phase !== "Lobby") return false;

  state.settings = normalizeSettings(state.settings, intent.settings, state.availableLengths);

  // Switching to a dictionary source clears any leftover custom pool. The legacy
  // did this in the lobby's `SetWordPoolMode`, and it has to happen SOMEWHERE
  // because a non-empty pool silently overrides the selected source in
  // `generateRoundQueue` — an owner picking "NYT Standard" after a CSV upload would
  // otherwise keep playing their CSV with no indication why.
  if (state.settings.wordSource === "nyt" || state.settings.wordSource === "full") {
    state.customWordPool = [];
    state.customWordPoolLookup = new Set<string>();
  }
  return true;
}

function applySetCustomPool(
  state: SpardleState,
  fromId: string,
  intent: { words?: unknown },
): boolean {
  if (fromId !== state.ownerId || state.phase !== "Lobby") return false;
  if (!Array.isArray(intent.words)) return false;

  state.customWordPool = normalizeCustomPool(intent.words);
  state.customWordPoolLookup = new Set(state.customWordPool);
  return true;
}

function applyGuess(
  state: SpardleState,
  fromId: string,
  intent: { word?: unknown },
  words: WordLookup,
  now: number,
): boolean {
  if (state.phase !== "Playing" || !state.isRoundActive) return false;
  if (fromId === state.observerId) return false;

  const runtime = state.players[fromId];
  if (!runtime) return false; // a spectator who joined mid-round, or a stale id
  if (runtime.hasFinishedRound) return false;

  const word = typeof intent.word === "string" ? intent.word.trim().toLowerCase() : "";
  const lastGuess = runtime.guesses.length > 0 ? runtime.guesses[runtime.guesses.length - 1] : null;

  const validation = validateGuess(
    state.targetWord,
    lastGuess,
    word,
    state.settings,
    words,
    state.customWordPoolLookup,
  );
  if (!validation.ok) return reject(state, fromId, validation.message);

  const result = evaluateGuess(state.targetWord, word);
  runtime.guesses.push(result);

  const maxGuesses = calculateMaxGuesses(
    state.targetWord.length,
    state.settings.difficultyMultiplier,
  );
  if (result.isCorrect) {
    runtime.hasFinishedRound = true;
    runtime.finishedAt = now;
    runtime.dnf = false;
  } else if (runtime.guesses.length >= maxGuesses) {
    runtime.hasFinishedRound = true;
    runtime.finishedAt = now;
    runtime.dnf = true;
  }

  checkRoundEnd(state, now);
  return true;
}

function applyGiveUp(state: SpardleState, fromId: string, now: number): boolean {
  if (state.phase !== "Playing" || !state.isRoundActive) return false;
  if (fromId === state.observerId) return false;

  const runtime = state.players[fromId];
  if (!runtime) return false;
  if (runtime.hasFinishedRound) return false; // idempotent: nothing to broadcast

  runtime.hasFinishedRound = true;
  runtime.dnf = true;
  runtime.finishedAt = now;

  checkRoundEnd(state, now);
  return true;
}

/** Back to a joinable lobby. `settings` and `customWordPool` survive on purpose —
 *  they are lobby configuration, not match state. Legacy `ResetForLobby`. */
function applyReturnToLobby(state: SpardleState, fromId: string): boolean {
  if (fromId !== state.ownerId || state.phase !== "GameOver") return false;

  state.phase = "Lobby";
  state.currentRound = 0;
  state.targetWord = "";
  state.roundQueue = [];
  state.roundStartedAt = null;
  state.phaseExpiresAt = null;
  state.isRoundActive = false;
  state.roundHistory = [];
  state.matchParticipants = [];
  state.observerId = null;
  state.winnerId = null;

  // Zeroed rather than deleted (the legacy cleared its whole dictionary). Keeping
  // the entries means the projection never has to cope with a roster member who
  // has no runtime, and `rejection.seq` stays monotonic across matches.
  for (const runtime of Object.values(state.players)) {
    runtime.totalScore = 0;
    runtime.lastRoundPoints = 0;
    resetPlayerRound(runtime);
  }
  return true;
}

// ── The clock ────────────────────────────────────────────────────────────────

/**
 * Advance any phase whose deadline has passed. Returns true when something moved.
 *
 * The authority exports `tick` so the platform runs this on a timer; `dtMs` is
 * ignored in favour of comparing `kb.now()` against the absolute deadline, because
 * ticks are COALESCED and dropped under load — accumulating `dtMs` would drift,
 * and an absolute deadline cannot.
 *
 * Returning `false` here is the common case and matters: in `perRecipient` mode a
 * non-null return costs one `snapshot()` invocation and one frame PER MEMBER, so a
 * tick that broadcast unconditionally would be 20 projections a tick in a full
 * lobby, for nothing.
 */
export function tick(state: SpardleState, now: number): boolean {
  if (state.phaseExpiresAt === null || now < state.phaseExpiresAt) return false;

  if (state.phase === "RoundIntro") {
    enterPlaying(state, now);
    return true;
  }

  if (state.phase === "Playing" && state.isRoundActive) {
    // Time's up: everyone still guessing is a DNF. Ported from
    // `EndRoundIfStillActive`, which the legacy guarded with a captured round
    // number; an absolute deadline makes that guard unnecessary, since the
    // deadline is rewritten on every transition.
    for (const { runtime } of activeParticipants(state)) {
      if (!runtime.hasFinishedRound) {
        runtime.hasFinishedRound = true;
        runtime.dnf = true;
        runtime.finishedAt = now;
      }
    }
    completeRound(state, now);
    return true;
  }

  if (state.phase === "RoundResults") {
    advanceAfterResults(state, now);
    return true;
  }

  return false;
}

// ── Roster ───────────────────────────────────────────────────────────────────

export function handlePlayerJoined(state: SpardleState, player: PlayerInfo): void {
  if (!state.roster.some((p) => p.id === player.id)) state.roster.push({ ...player });
  if (!state.players[player.id]) state.players[player.id] = createPlayerRuntime(player);
  if (state.ownerId === "") state.ownerId = player.id;
}

/**
 * Remove a departing player and re-check the round.
 *
 * @returns the id of the newly promoted owner, or null when the owner did not
 *   change. `authority.ts` turns a non-null result into `kb.setOwner`, keeping the
 *   platform's notion of the owner and ours in step.
 */
export function handlePlayerLeft(
  state: SpardleState,
  playerId: string,
  now: number,
): { newOwnerId: string | null } {
  state.roster = state.roster.filter((p) => p.id !== playerId);

  // Promote the longest-standing remaining member. The platform ships the
  // primitive; the succession policy is ours. Note this deliberately does NOT
  // touch `observerId` — see the comment on that field.
  let newOwnerId: string | null = null;
  if (playerId === state.ownerId && state.roster.length > 0) {
    newOwnerId = state.roster[0].id;
    state.ownerId = newOwnerId;
  }

  if (state.phase === "Playing" && state.isRoundActive) checkRoundEnd(state, now);

  return { newOwnerId };
}

/** Cache the probed dictionary lengths. Called once, from `init`. */
export function setAvailableLengths(state: SpardleState, lengths: readonly number[]): void {
  state.availableLengths = [...lengths];
  // Re-run normalisation so the default length settings are snapped onto lengths
  // the dictionary actually has before the owner ever opens the drawer.
  state.settings = normalizeSettings(state.settings, {}, state.availableLengths);
}
