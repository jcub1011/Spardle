/*
 * The secrecy boundary and the frame budget — the two properties that only break in
 * production if they are not tested here.
 *
 * SECRECY has no legacy counterpart to port: Blazor kept the state server-side, so
 * `TargetWord` and `RoundQueue` living in shared state cost nothing. On a real wire
 * they are the whole game, and a leak is invisible in normal play — you would only
 * find it by reading a client's WebSocket frames.
 *
 * SIZE is enforced by the platform in the worst possible way: `ServerAuthority`
 * error-logs an oversized frame server-side and SILENTLY DROPS it. The client just
 * stops updating. That fails only in a full lobby with long words, which is exactly
 * the configuration nobody tests by hand.
 */

import { describe, expect, it } from "vitest";
import { createFakeKb } from "../authority/fakeKb";
import { projectSnapshot } from "./project";
import { applyIntent, createState, setAvailableLengths, tick } from "./rules";
import { createPlayerRuntime, type SpardleState } from "./state";
import type { Intent, PlayerInfo } from "./types";
import { probeAvailableLengths } from "./wordQueue";

/** The platform's outbound frame cap (`WebSocketHandler.MaxMessageBytes`). */
const MAX_FRAME_BYTES = 512 * 1024;

const FULL = ["crane", "slate", "prune", "shine", "blade"];
const words = createFakeKb({ nyt: FULL, full: FULL }).words;
const rng = (): number => 0;

const ALICE: PlayerInfo = { id: "alice", displayName: "Alice" };
const BOB: PlayerInfo = { id: "bob", displayName: "Bob" };

function started(overrides: Partial<SpardleState["settings"]> = {}, ownerPlaysAlong = true) {
  let now = 1_000_000;
  const state = createState([ALICE, BOB]);
  setAvailableLengths(state, probeAvailableLengths(words, 10));
  const send = (from: string, intent: Intent): boolean =>
    applyIntent(state, from, intent, words, now, rng);

  send("alice", {
    kind: "updateSettings",
    settings: { wordSource: "nyt", wordOrder: "list", totalRounds: 2, ...overrides },
  });
  send("alice", { kind: "start", ownerPlaysAlong });
  now = state.phaseExpiresAt! + 1;
  tick(state, now);
  return { state, send, now: () => now, advanceTo: (t: number) => (now = t) };
}

describe("projectSnapshot — secrecy", () => {
  it("never ships the answer while a round is live", () => {
    const { state, now } = started();
    const view = projectSnapshot(state, "alice", now());
    expect(view.answer).toBeNull();
    expect(JSON.stringify(view)).not.toContain(state.targetWord);
  });

  it("never ships the queue of future answers, in any phase", () => {
    const { state, send, now, advanceTo } = started({ waitForAll: true });
    const futureAnswer = state.roundQueue[1];
    expect(futureAnswer).toBeTruthy();

    for (const phase of ["Playing", "RoundResults", "GameOver"] as const) {
      const serialized = JSON.stringify(projectSnapshot(state, "alice", now()));
      expect(serialized, `leaked in ${phase}`).not.toContain(futureAnswer);
      // Advance to the next phase.
      if (phase === "Playing") {
        send("alice", { kind: "guess", word: state.targetWord });
        send("bob", { kind: "guess", word: state.targetWord });
      } else if (phase === "RoundResults") {
        advanceTo(state.phaseExpiresAt! + 1);
        tick(state, now());
      }
    }
  });

  it("reveals the answer in RoundResults when the owner allowed it", () => {
    const { state, send } = started({ waitForAll: true, revealAnswer: true });
    const answer = state.targetWord;
    send("alice", { kind: "guess", word: answer });
    send("bob", { kind: "guess", word: answer });
    expect(state.phase).toBe("RoundResults");
    expect(projectSnapshot(state, "alice", 0).answer).toBe(answer);
  });

  it("keeps the answer hidden in RoundResults when Reveal Answer is off", () => {
    // Checked from the view of a player who did NOT solve — the only one for whom
    // the answer is still a secret. A solver's own `you.guesses` naturally contains
    // the word they typed, which is not a leak.
    const { state, send } = started({ waitForAll: true, revealAnswer: false });
    const answer = state.targetWord;
    send("alice", { kind: "guess", word: answer });
    send("bob", { kind: "giveUp" });
    expect(state.phase).toBe("RoundResults");

    const bobsView = projectSnapshot(state, "bob", 0);
    expect(bobsView.answer).toBeNull();
    expect(JSON.stringify(bobsView)).not.toContain(answer);
    // Alice's winning row is visible to Bob as colours, which is the point.
    expect(bobsView.opponents.find((o) => o.id === "alice")!.rows).toEqual(["ccccc"]);
  });

  it("does not re-reveal the answer at GameOver", () => {
    const { state, send, now, advanceTo } = started({ waitForAll: true, totalRounds: 1 });
    const answer = state.targetWord;
    send("alice", { kind: "guess", word: answer });
    send("bob", { kind: "guess", word: answer });
    advanceTo(state.phaseExpiresAt! + 1);
    tick(state, now());
    expect(state.phase).toBe("GameOver");
    expect(projectSnapshot(state, "alice", now()).answer).toBeNull();
  });

  it("gives a player their own letters but only colours for a rival", () => {
    const { state, send, now } = started();
    const answer = state.targetWord;
    send("alice", { kind: "guess", word: answer });

    const bobsView = projectSnapshot(state, "bob", now());
    // Bob sees that Alice solved, and with what colours — but not the word.
    const alice = bobsView.opponents.find((o) => o.id === "alice")!;
    expect(alice.hasFinishedRound).toBe(true);
    expect(alice.rows).toEqual(["ccccc"]);
    expect(JSON.stringify(bobsView)).not.toContain(answer);
    // Bob's own board is empty and carries no letters from anyone.
    expect(bobsView.you?.guesses).toEqual([]);

    const alicesView = projectSnapshot(state, "alice", now());
    expect(alicesView.you?.guesses[0].word).toBe(answer);
  });

  it("does not leak a rival's letters even after the reveal", () => {
    // The reveal shows THE ANSWER, not everybody's boards — the legacy results
    // screen never showed another player's guessed words either.
    const { state, send, now } = started({ waitForAll: true });
    const answer = state.targetWord;
    send("alice", { kind: "guess", word: "slate" === answer ? "crane" : "slate" });
    send("alice", { kind: "guess", word: answer });
    send("bob", { kind: "guess", word: answer });

    const bobsView = projectSnapshot(state, "bob", now());
    for (const opponent of bobsView.opponents) {
      // `rows` is the only board data, and it is colours.
      expect(Object.keys(opponent)).not.toContain("guesses");
      for (const row of opponent.rows) expect(row).toMatch(/^[apc]*$/);
    }
  });

  it("ships only the SIZE of the custom pool, never its words", () => {
    const now = 0;
    const state = createState([ALICE, BOB]);
    applyIntent(
      state,
      "alice",
      { kind: "setCustomPool", words: ["zebra", "xylem"] },
      words,
      now,
      rng,
    );
    const view = projectSnapshot(state, "bob", now);
    expect(view.customWordPoolCount).toBe(2);
    expect(JSON.stringify(view)).not.toContain("zebra");
  });

  it("gives the observer no board of their own", () => {
    const { state, now } = started({}, false);
    const view = projectSnapshot(state, "alice", now());
    expect(view.isObserver).toBe(true);
    expect(view.you).toBeNull();
    // And they are not in the competitors list.
    expect(view.opponents.map((o) => o.id)).toEqual(["bob"]);
  });

  it("shows a rejection only to its author", () => {
    const { state, send, now } = started();
    send("alice", { kind: "guess", word: "zzzzz" });
    expect(projectSnapshot(state, "alice", now()).you?.rejection?.message).toBe(
      "Not a valid word.",
    );
    expect(projectSnapshot(state, "bob", now()).you?.rejection).toBeNull();
    expect(JSON.stringify(projectSnapshot(state, "bob", now()))).not.toContain("Not a valid word.");
  });

  it("gives a null recipient no `you` rather than guessing", () => {
    const { state, now } = started();
    expect(projectSnapshot(state, null, now()).you).toBeNull();
  });
});

describe("projectSnapshot — shape", () => {
  it("carries serverNow so a client can measure its own clock skew", () => {
    const { state } = started();
    expect(projectSnapshot(state, "alice", 123_456).serverNow).toBe(123_456);
  });

  it("exposes the grid dimensions rather than making the client derive them", () => {
    const { state, now } = started();
    const view = projectSnapshot(state, "alice", now());
    expect(view.wordLength).toBe(5);
    expect(view.maxGuesses).toBe(6);
  });

  it("reveals the NEXT word's length during RoundIntro, but not the word", () => {
    const now = 1_000_000;
    const state = createState([ALICE, BOB]);
    setAvailableLengths(state, probeAvailableLengths(words, 10));
    applyIntent(
      state,
      "alice",
      { kind: "updateSettings", settings: { wordSource: "nyt", wordOrder: "list" } },
      words,
      now,
      rng,
    );
    applyIntent(state, "alice", { kind: "start", ownerPlaysAlong: true }, words, now, rng);
    expect(state.phase).toBe("RoundIntro");
    const view = projectSnapshot(state, "alice", now);
    expect(view.wordLength).toBe(5); // the intro screen's "LENGTH" plate
    expect(JSON.stringify(view)).not.toContain(state.roundQueue[0]);
  });

  it("reports totalRounds from the queue once a match is running", () => {
    const { state, now } = started({ totalRounds: 2 });
    expect(projectSnapshot(state, "alice", now()).totalRounds).toBe(2);
  });

  it("projects the last round's outcomes only in RoundResults", () => {
    const { state, send, now } = started({ waitForAll: true });
    expect(projectSnapshot(state, "alice", now()).lastRoundOutcomes).toBeNull();
    send("alice", { kind: "guess", word: state.targetWord });
    send("bob", { kind: "guess", word: state.targetWord });
    const outcomes = projectSnapshot(state, "alice", now()).lastRoundOutcomes;
    expect(outcomes).toHaveLength(2);
  });

  it("orders standings by score then rounds won", () => {
    const { state, send, now, advanceTo } = started({ waitForAll: true, totalRounds: 1 });
    send("alice", { kind: "guess", word: state.targetWord });
    advanceTo(now() + 500);
    send("bob", { kind: "guess", word: state.targetWord });
    advanceTo(state.phaseExpiresAt! + 1);
    tick(state, now());
    const standings = projectSnapshot(state, "alice", now()).standings;
    expect(standings.map((s) => s.id)).toEqual(["alice", "bob"]);
    expect(standings[0].roundsWon).toBe(1);
    expect(standings[1].roundsWon).toBe(0);
  });

  it("is strict JSON — no undefined, Date, Map or Set anywhere", () => {
    // The local emulator strict-clones everything crossing the module boundary, so a
    // violation throws during `npm run dev`. Catching it here is cheaper.
    const { state, now } = started();
    const view = projectSnapshot(state, "alice", now());
    const walk = (value: unknown, path: string): void => {
      expect(value, `${path} is undefined — use null`).not.toBe(undefined);
      if (value instanceof Date || value instanceof Map || value instanceof Set) {
        throw new Error(`${path} is a ${value.constructor.name}`);
      }
      if (Array.isArray(value)) value.forEach((v, i) => walk(v, `${path}[${i}]`));
      else if (value !== null && typeof value === "object") {
        for (const [k, v] of Object.entries(value)) walk(v, `${path}.${k}`);
      }
      expect(typeof value).not.toBe("function");
    };
    walk(view, "view");
    // A round-trip must be lossless.
    expect(JSON.parse(JSON.stringify(view))).toEqual(view);
  });

  it("hands out copies, so a caller cannot mutate authority state through the view", () => {
    const { state, send, now } = started();
    send("alice", { kind: "guess", word: state.targetWord });
    const view = projectSnapshot(state, "alice", now());
    view.settings.hardMode = true;
    view.you!.guesses[0].word = "hacked";
    expect(state.settings.hardMode).toBe(false);
    expect(state.players.alice.guesses[0].word).not.toBe("hacked");
  });
});

describe("projectSnapshot — the 512 KiB frame budget", () => {
  /**
   * The legacy's own worst case: `maxPlayers: 20`, a 64-letter answer, and k=3 so
   * every board is 17 rows deep. Every one of those boards is projected to every
   * member, which is what makes this the binding constraint on the wire format.
   */
  function worstCase(): { state: SpardleState; participants: PlayerInfo[] } {
    const participants: PlayerInfo[] = Array.from({ length: 20 }, (_, i) => ({
      id: `player-${i}`,
      // Long display names too — they are projected three times over (opponents,
      // standings, and the last round's outcomes).
      displayName: `Competitor Number ${i} With A Long Name`,
    }));

    const state = createState(participants);
    const answer = "z".repeat(64);
    state.phase = "RoundResults";
    state.settings = {
      ...state.settings,
      difficultyMultiplier: 3,
      revealAnswer: true,
      totalRounds: 50,
    };
    state.targetWord = answer;
    state.currentRound = 50;
    state.roundQueue = Array.from({ length: 50 }, () => answer);
    state.matchParticipants = [...participants];
    state.roundStartedAt = 1000;
    state.availableLengths = Array.from({ length: 64 }, (_, i) => i + 1);

    // 17 full rows each — nobody solved, so no board is short.
    for (const info of participants) {
      const runtime = createPlayerRuntime(info);
      runtime.guesses = Array.from({ length: 17 }, () => ({
        word: "y".repeat(64),
        row: "apc".repeat(22).slice(0, 64),
        isCorrect: false,
      }));
      runtime.hasFinishedRound = true;
      runtime.dnf = true;
      runtime.finishedAt = 99_999;
      runtime.totalScore = 1234;
      runtime.lastRoundPoints = 56;
      runtime.rejection = { seq: 42, message: "Hard Mode: Guess must contain at least 2 'Q'." };
      state.players[info.id] = runtime;
    }

    // 50 rounds of history, which must NOT be projected.
    state.roundHistory = Array.from({ length: 50 }, (_, round) => ({
      roundNumber: round + 1,
      answer,
      outcomes: participants.map((info, i) => ({
        playerId: info.id,
        displayName: info.displayName,
        guessCount: 17,
        finishedAt: 99_999,
        dnf: true,
        pointsAwarded: 12,
        placement: i + 1,
      })),
    }));

    return { state, participants };
  }

  it("keeps a worst-case projection well inside the cap", () => {
    const { state, participants } = worstCase();
    const bytes = Buffer.byteLength(
      JSON.stringify(projectSnapshot(state, participants[0].id, 1_700_000_000_000)),
      "utf8",
    );
    // Comfortably under, not marginally: the compact status encoding buys ~10x, so
    // anything close to the cap means a regression rather than natural growth.
    expect(bytes).toBeLessThan(MAX_FRAME_BYTES / 4);
  });

  it("would blow the cap with the naive LetterStatus[] encoding", () => {
    // Justifies `StatusRow`. If this ever stops being true the compaction has
    // become unnecessary and the wire format could be simplified.
    const { state, participants } = worstCase();
    const view = projectSnapshot(state, participants[0].id, 0);
    const inflated = JSON.stringify({
      ...view,
      opponents: view.opponents.map((o) => ({
        ...o,
        rows: o.rows.map((row) =>
          [...row].map((c) => (c === "c" ? "correct" : c === "p" ? "present" : "absent")),
        ),
      })),
    });
    expect(Buffer.byteLength(inflated, "utf8")).toBeGreaterThan(MAX_FRAME_BYTES / 4);
  });

  it("does not grow with the length of the round history", () => {
    // The history is the other thing that would silently push a long match over the
    // cap, so it stays in the authority and only the latest round is projected.
    const { state, participants } = worstCase();
    const short = { ...state, roundHistory: state.roundHistory.slice(0, 1) };
    const withOneRound = JSON.stringify(projectSnapshot(short, participants[0].id, 0)).length;
    const withFifty = JSON.stringify(projectSnapshot(state, participants[0].id, 0)).length;
    // Not byte-identical: `standings[].roundsWon` legitimately counts across the
    // whole history, so 50 rounds costs one more digit per player. The property
    // being pinned is that the history does not MULTIPLY the payload — 50x the
    // rounds must not mean 50x the bytes.
    expect(Math.abs(withFifty - withOneRound)).toBeLessThan(participants.length * 4);
  });
});
