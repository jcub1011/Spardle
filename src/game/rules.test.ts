/*
 * The state machine: phases, intents, the clock, and the roster.
 *
 * Ported from `SpardleEngineTests.cs`. Two behaviours here are NOT in the legacy and
 * are called out where they are tested: the rejection feedback channel (the platform
 * gives `applyIntent` no error round-trip) and owner succession (the legacy's Host
 * was fixed for the life of the room).
 */

import { beforeEach, describe, expect, it } from "vitest";
import { createFakeKb } from "../authority/fakeKb";
import {
  applyIntent,
  createState,
  handlePlayerJoined,
  handlePlayerLeft,
  MAX_CUSTOM_POOL_WORDS,
  setAvailableLengths,
  tick,
} from "./rules";
import type { SpardleState } from "./state";
import { DEFAULT_SETTINGS } from "./settings";
import type { Intent, PlayerInfo } from "./types";
import { probeAvailableLengths } from "./wordQueue";

const FULL = ["crane", "slate", "prune", "shine", "blade", "quilt", "cat", "dogs"];
const NYT = ["crane", "slate", "prune", "shine", "blade"];

const kb = createFakeKb({ nyt: NYT, full: FULL });
const words = kb.words;
/** Deterministic: always the first index, so the queue is `list` order. */
const rng = (): number => 0;

const ALICE: PlayerInfo = { id: "alice", displayName: "Alice" };
const BOB: PlayerInfo = { id: "bob", displayName: "Bob" };
const CARA: PlayerInfo = { id: "cara", displayName: "Cara" };

let now = 0;

function fresh(players: PlayerInfo[] = [ALICE, BOB]): SpardleState {
  now = 1_000_000;
  const state = createState(players);
  setAvailableLengths(state, probeAvailableLengths(words, 10));
  return state;
}

function send(state: SpardleState, from: string, intent: Intent): boolean {
  return applyIntent(state, from, intent, words, now, rng);
}

/** Settings that make a match deterministic and short. */
function configure(state: SpardleState, overrides: Partial<typeof DEFAULT_SETTINGS> = {}): void {
  send(state, state.ownerId, {
    kind: "updateSettings",
    settings: { wordSource: "nyt", wordOrder: "list", totalRounds: 2, ...overrides },
  });
}

/** Start, then run the round-intro countdown out so we are in `Playing`. */
function startAndPlay(state: SpardleState, ownerPlaysAlong = true): void {
  expect(send(state, state.ownerId, { kind: "start", ownerPlaysAlong })).toBe(true);
  expect(state.phase).toBe("RoundIntro");
  now = state.phaseExpiresAt! + 1;
  expect(tick(state, now)).toBe(true);
  expect(state.phase).toBe("Playing");
}

describe("createState", () => {
  it("starts in the lobby with the first player as owner and nobody observing", () => {
    const state = fresh();
    expect(state.phase).toBe("Lobby");
    expect(state.ownerId).toBe("alice");
    expect(state.observerId).toBeNull();
    expect(state.roundQueue).toEqual([]);
    expect(Object.keys(state.players).sort()).toEqual(["alice", "bob"]);
  });

  it("tolerates an empty lobby", () => {
    const state = createState([]);
    expect(state.ownerId).toBe("");
    expect(state.roster).toEqual([]);
  });
});

describe("start", () => {
  let state: SpardleState;
  beforeEach(() => {
    state = fresh();
    configure(state);
  });

  it("is refused for a non-owner", () => {
    expect(send(state, "bob", { kind: "start", ownerPlaysAlong: true })).toBe(false);
    expect(state.phase).toBe("Lobby");
  });

  it("is refused outside the lobby", () => {
    startAndPlay(state);
    expect(send(state, "alice", { kind: "start", ownerPlaysAlong: true })).toBe(false);
  });

  it("builds a queue, freezes the participants and enters RoundIntro", () => {
    expect(send(state, "alice", { kind: "start", ownerPlaysAlong: true })).toBe(true);
    expect(state.phase).toBe("RoundIntro");
    expect(state.roundQueue).toHaveLength(2);
    expect(state.matchParticipants.map((p) => p.id).sort()).toEqual(["alice", "bob"]);
    expect(state.phaseExpiresAt).toBe(now + DEFAULT_SETTINGS.transitionDuration * 1000);
  });

  it("refuses to start with an empty queue rather than ending instantly", () => {
    // `host` source with no pool — the legacy gated this in the lobby UI only.
    configure(state, { wordSource: "host" });
    expect(send(state, "alice", { kind: "start", ownerPlaysAlong: true })).toBe(false);
    expect(state.phase).toBe("Lobby");
    // And the refusal must not leave a half-applied observer behind.
    expect(state.observerId).toBeNull();
  });

  it("zeroes carried-over scores", () => {
    state.players.alice.totalScore = 99;
    send(state, "alice", { kind: "start", ownerPlaysAlong: true });
    expect(state.players.alice.totalScore).toBe(0);
  });
});

describe("the observer", () => {
  it("never applies to a solo owner — there would be nobody to watch", () => {
    const state = fresh([ALICE]);
    configure(state);
    send(state, "alice", { kind: "start", ownerPlaysAlong: false });
    expect(state.observerId).toBeNull();
  });

  it("is the owner when they picked ENTER THE ARENA and others are present", () => {
    const state = fresh([ALICE, BOB]);
    configure(state);
    send(state, "alice", { kind: "start", ownerPlaysAlong: false });
    expect(state.observerId).toBe("alice");
    expect(state.matchParticipants.map((p) => p.id)).toEqual(["bob"]);
  });

  it("cannot guess or give up", () => {
    const state = fresh([ALICE, BOB]);
    configure(state);
    startAndPlay(state, false);
    expect(send(state, "alice", { kind: "guess", word: state.targetWord })).toBe(false);
    expect(send(state, "alice", { kind: "giveUp" })).toBe(false);
  });
});

describe("guessing", () => {
  let state: SpardleState;
  beforeEach(() => {
    state = fresh();
    configure(state, { waitForAll: true });
    startAndPlay(state);
  });

  it("records a wrong guess and leaves the round open", () => {
    const wrong = FULL.find((w) => w.length === 5 && w !== state.targetWord)!;
    expect(send(state, "alice", { kind: "guess", word: wrong })).toBe(true);
    expect(state.players.alice.guesses).toHaveLength(1);
    expect(state.players.alice.hasFinishedRound).toBe(false);
    expect(state.phase).toBe("Playing");
  });

  it("finishes the player on a correct guess and stamps the finish time", () => {
    expect(send(state, "alice", { kind: "guess", word: state.targetWord })).toBe(true);
    expect(state.players.alice.hasFinishedRound).toBe(true);
    expect(state.players.alice.dnf).toBe(false);
    expect(state.players.alice.finishedAt).toBe(now);
  });

  it("DNFs the player once the guess allowance runs out", () => {
    const wrong = FULL.find((w) => w.length === 5 && w !== state.targetWord)!;
    for (let i = 0; i < 6; i++) send(state, "alice", { kind: "guess", word: wrong });
    expect(state.players.alice.guesses).toHaveLength(6);
    expect(state.players.alice.hasFinishedRound).toBe(true);
    expect(state.players.alice.dnf).toBe(true);
  });

  it("refuses a further guess once finished", () => {
    send(state, "alice", { kind: "guess", word: state.targetWord });
    expect(send(state, "alice", { kind: "guess", word: "slate" })).toBe(false);
  });

  it("refuses a guess from someone with no runtime", () => {
    expect(send(state, "ghost", { kind: "guess", word: "crane" })).toBe(false);
  });

  it("refuses a guess outside Playing", () => {
    state.phase = "RoundResults";
    expect(send(state, "alice", { kind: "guess", word: "crane" })).toBe(false);
  });

  it("normalises whitespace and case before evaluating", () => {
    send(state, "alice", { kind: "guess", word: `  ${state.targetWord.toUpperCase()} ` });
    expect(state.players.alice.guesses[0].isCorrect).toBe(true);
  });

  it("ignores a non-string word instead of throwing", () => {
    // Untrusted input: an empty guess fails the length check and is REJECTED as a
    // rejection (returns true), not as an exception.
    expect(send(state, "alice", { kind: "guess", word: 42 } as unknown as Intent)).toBe(true);
    expect(state.players.alice.guesses).toHaveLength(0);
    expect(state.players.alice.rejection?.message).toContain("5 characters");
  });
});

describe("rejection feedback", () => {
  // NOT a legacy behaviour — the legacy returned a Result the caller toasted. The
  // platform has no error round-trip, so a refused guess mutates state instead.
  let state: SpardleState;
  beforeEach(() => {
    state = fresh();
    configure(state);
    startAndPlay(state);
  });

  it("records the message and broadcasts, so the author sees a toast", () => {
    expect(send(state, "alice", { kind: "guess", word: "zzzzz" })).toBe(true);
    expect(state.players.alice.rejection).toEqual({ seq: 1, message: "Not a valid word." });
    expect(state.players.alice.guesses).toHaveLength(0);
  });

  it("bumps a monotonic counter so the SAME message twice still re-toasts", () => {
    send(state, "alice", { kind: "guess", word: "zzzzz" });
    send(state, "alice", { kind: "guess", word: "zzzzz" });
    expect(state.players.alice.rejection).toEqual({ seq: 2, message: "Not a valid word." });
  });

  it("does not leak to another player", () => {
    send(state, "alice", { kind: "guess", word: "zzzzz" });
    expect(state.players.bob.rejection).toBeNull();
  });

  it("keeps the counter monotonic across rounds and matches", () => {
    send(state, "alice", { kind: "guess", word: "zzzzz" });
    // Finish the round and the match.
    send(state, "alice", { kind: "guess", word: state.targetWord });
    send(state, "bob", { kind: "guess", word: state.targetWord });
    expect(state.players.alice.rejection?.seq).toBe(1);
    send(state, "alice", { kind: "guess", word: "zzzzz" });
    // Still 1 — the round ended, so that guess was refused for being out of phase
    // and never reached validation.
    expect(state.players.alice.rejection?.seq).toBe(1);
  });
});

describe("round end", () => {
  it("waits for everyone when waitForAll is on", () => {
    const state = fresh();
    configure(state, { waitForAll: true });
    startAndPlay(state);
    send(state, "alice", { kind: "guess", word: state.targetWord });
    expect(state.phase).toBe("Playing");
    send(state, "bob", { kind: "guess", word: state.targetWord });
    expect(state.phase).toBe("RoundResults");
  });

  it("ends on the first solve in Sprinter when waitForAll is off", () => {
    const state = fresh();
    configure(state, { waitForAll: false, winCondition: "sprinter" });
    startAndPlay(state);
    send(state, "alice", { kind: "guess", word: state.targetWord });
    expect(state.phase).toBe("RoundResults");
  });

  it("still waits for every board in Tactician even with waitForAll off", () => {
    // "Fewest guesses" is meaningless until everyone has stopped guessing.
    const state = fresh();
    configure(state, { waitForAll: false, winCondition: "tactician" });
    startAndPlay(state);
    send(state, "alice", { kind: "guess", word: state.targetWord });
    expect(state.phase).toBe("Playing");
    send(state, "bob", { kind: "giveUp" });
    expect(state.phase).toBe("RoundResults");
  });

  it("ends an all-DNF Sprinter round rather than hanging", () => {
    const state = fresh();
    configure(state, { waitForAll: false, winCondition: "sprinter" });
    startAndPlay(state);
    send(state, "alice", { kind: "giveUp" });
    expect(state.phase).toBe("Playing");
    send(state, "bob", { kind: "giveUp" });
    expect(state.phase).toBe("RoundResults");
  });

  it("credits points and appends to the history", () => {
    const state = fresh();
    configure(state, { waitForAll: true });
    startAndPlay(state);
    send(state, "alice", { kind: "guess", word: state.targetWord });
    now += 500;
    send(state, "bob", { kind: "guess", word: state.targetWord });
    expect(state.roundHistory).toHaveLength(1);
    expect(state.roundHistory[0].answer).toBe(state.targetWord);
    expect(state.players.alice.totalScore).toBe(11); // 1st on a 5-letter word
    expect(state.players.bob.totalScore).toBe(5); // 2nd
    expect(state.players.alice.lastRoundPoints).toBe(11);
  });
});

describe("giveUp", () => {
  it("marks a DNF and is idempotent", () => {
    const state = fresh();
    configure(state, { waitForAll: true });
    startAndPlay(state);
    expect(send(state, "alice", { kind: "giveUp" })).toBe(true);
    expect(state.players.alice.dnf).toBe(true);
    // Second call changes nothing, so it must not broadcast.
    expect(send(state, "alice", { kind: "giveUp" })).toBe(false);
  });
});

describe("the clock", () => {
  it("moves RoundIntro to Playing when the countdown elapses", () => {
    const state = fresh();
    configure(state);
    send(state, "alice", { kind: "start", ownerPlaysAlong: true });
    expect(tick(state, state.phaseExpiresAt! - 1)).toBe(false);
    expect(tick(state, state.phaseExpiresAt!)).toBe(true);
    expect(state.phase).toBe("Playing");
    expect(state.currentRound).toBe(1);
    expect(state.roundStartedAt).not.toBeNull();
  });

  it("DNFs everyone still guessing when the round timer expires", () => {
    const state = fresh();
    configure(state, { roundTimer: 30 });
    startAndPlay(state);
    send(state, "alice", { kind: "guess", word: state.targetWord });
    now = state.phaseExpiresAt! + 1;
    expect(tick(state, now)).toBe(true);
    expect(state.phase).toBe("RoundResults");
    expect(state.players.alice.dnf).toBe(false); // solved before the bell
    expect(state.players.bob.dnf).toBe(true);
  });

  it("schedules no deadline at all when the timer is unlimited", () => {
    const state = fresh();
    configure(state, { roundTimer: 0 });
    startAndPlay(state);
    expect(state.phaseExpiresAt).toBeNull();
    expect(tick(state, now + 10_000_000)).toBe(false);
    expect(state.phase).toBe("Playing");
  });

  it("goes straight from RoundResults to the next Playing, skipping RoundIntro", () => {
    // The legacy only ever entered RoundIntro from start; rounds 2+ get the in-page
    // SPAR! curtain instead. The GDD implies an intro every round.
    const state = fresh();
    configure(state, { waitForAll: true, totalRounds: 2 });
    startAndPlay(state);
    const firstAnswer = state.targetWord;
    send(state, "alice", { kind: "guess", word: state.targetWord });
    send(state, "bob", { kind: "guess", word: state.targetWord });
    expect(state.phase).toBe("RoundResults");

    now = state.phaseExpiresAt! + 1;
    expect(tick(state, now)).toBe(true);
    expect(state.phase).toBe("Playing");
    expect(state.currentRound).toBe(2);
    expect(state.targetWord).not.toBe(firstAnswer);
    // And the boards are cleared for the new round.
    expect(state.players.alice.guesses).toEqual([]);
    expect(state.players.alice.hasFinishedRound).toBe(false);
    // But the score carries over.
    expect(state.players.alice.totalScore).toBe(11);
  });

  it("ends the match after the last round and crowns the top of the standings", () => {
    const state = fresh();
    configure(state, { waitForAll: true, totalRounds: 1 });
    startAndPlay(state);
    send(state, "alice", { kind: "guess", word: state.targetWord });
    now += 500;
    send(state, "bob", { kind: "guess", word: state.targetWord });
    now = state.phaseExpiresAt! + 1;
    expect(tick(state, now)).toBe(true);
    expect(state.phase).toBe("GameOver");
    expect(state.winnerId).toBe("alice");
    expect(state.phaseExpiresAt).toBeNull();
  });

  it("does nothing once the match is over", () => {
    const state = fresh();
    configure(state, { waitForAll: true, totalRounds: 1 });
    startAndPlay(state);
    send(state, "alice", { kind: "guess", word: state.targetWord });
    send(state, "bob", { kind: "guess", word: state.targetWord });
    now = state.phaseExpiresAt! + 1;
    tick(state, now);
    expect(tick(state, now + 1_000_000)).toBe(false);
  });
});

describe("updateSettings", () => {
  it("is owner-only and lobby-only", () => {
    const state = fresh();
    expect(send(state, "bob", { kind: "updateSettings", settings: { hardMode: true } })).toBe(
      false,
    );
    configure(state);
    startAndPlay(state);
    expect(send(state, "alice", { kind: "updateSettings", settings: { hardMode: true } })).toBe(
      false,
    );
    expect(state.settings.hardMode).toBe(false);
  });

  it("clears a leftover custom pool when the owner picks a dictionary source", () => {
    // Otherwise `generateRoundQueue` silently keeps playing the old pool: a
    // non-empty pool overrides the selected source, with nothing in the UI to say so.
    const state = fresh();
    send(state, "alice", { kind: "setCustomPool", words: ["alpha", "bravo"] });
    expect(state.customWordPool).toHaveLength(2);
    send(state, "alice", { kind: "updateSettings", settings: { wordSource: "nyt" } });
    expect(state.customWordPool).toEqual([]);
    expect(state.customWordPoolLookup.size).toBe(0);
  });

  it("keeps the pool when switching between the two custom sources", () => {
    const state = fresh();
    send(state, "alice", { kind: "setCustomPool", words: ["alpha"] });
    send(state, "alice", { kind: "updateSettings", settings: { wordSource: "csv" } });
    expect(state.customWordPool).toEqual(["alpha"]);
  });
});

describe("setCustomPool", () => {
  it("is owner-only and lobby-only", () => {
    const state = fresh();
    expect(send(state, "bob", { kind: "setCustomPool", words: ["alpha"] })).toBe(false);
  });

  it("trims, lowercases and drops over-long entries", () => {
    const state = fresh();
    send(state, "alice", {
      kind: "setCustomPool",
      words: ["  ALPHA ", "", "   ", "b".repeat(65), "c".repeat(64), "Bravo"],
    });
    expect(state.customWordPool).toEqual(["alpha", "c".repeat(64), "bravo"]);
    expect(state.customWordPoolLookup.has("alpha")).toBe(true);
  });

  it("ignores non-strings in the array", () => {
    const state = fresh();
    send(state, "alice", {
      kind: "setCustomPool",
      words: ["alpha", 7, null] as unknown as string[],
    });
    expect(state.customWordPool).toEqual(["alpha"]);
  });

  it("refuses a non-array payload", () => {
    const state = fresh();
    expect(
      send(state, "alice", { kind: "setCustomPool", words: "alpha" } as unknown as Intent),
    ).toBe(false);
  });

  it("caps the pool so the intent cannot exceed the frame limit", () => {
    const state = fresh();
    const huge = Array.from({ length: MAX_CUSTOM_POOL_WORDS + 500 }, (_, i) => `w${i}`);
    send(state, "alice", { kind: "setCustomPool", words: huge });
    expect(state.customWordPool).toHaveLength(MAX_CUSTOM_POOL_WORDS);
  });
});

describe("returnToLobby", () => {
  function finishedMatch(): SpardleState {
    const state = fresh();
    configure(state, { waitForAll: true, totalRounds: 1 });
    send(state, "alice", { kind: "updateSettings", settings: { hardMode: true } });
    startAndPlay(state);
    send(state, "alice", { kind: "guess", word: state.targetWord });
    send(state, "bob", { kind: "guess", word: state.targetWord });
    now = state.phaseExpiresAt! + 1;
    tick(state, now);
    expect(state.phase).toBe("GameOver");
    return state;
  }

  it("is owner-only and GameOver-only", () => {
    const state = fresh();
    expect(send(state, "alice", { kind: "returnToLobby" })).toBe(false); // still Lobby
    const finished = finishedMatch();
    expect(send(finished, "bob", { kind: "returnToLobby" })).toBe(false);
  });

  it("clears the match but keeps the lobby configuration", () => {
    const state = finishedMatch();
    send(state, "alice", { kind: "setCustomPool", words: [] });
    expect(send(state, "alice", { kind: "returnToLobby" })).toBe(true);

    expect(state.phase).toBe("Lobby");
    expect(state.currentRound).toBe(0);
    expect(state.targetWord).toBe("");
    expect(state.roundQueue).toEqual([]);
    expect(state.roundHistory).toEqual([]);
    expect(state.matchParticipants).toEqual([]);
    expect(state.observerId).toBeNull();
    expect(state.winnerId).toBeNull();
    expect(state.players.alice.totalScore).toBe(0);

    // Lobby config survives — it is not match state.
    expect(state.settings.hardMode).toBe(true);
    expect(state.settings.totalRounds).toBe(1);
  });
});

describe("the roster", () => {
  it("adds a joiner with a runtime", () => {
    const state = fresh();
    handlePlayerJoined(state, CARA);
    expect(state.roster.map((p) => p.id)).toEqual(["alice", "bob", "cara"]);
    expect(state.players.cara).toBeDefined();
  });

  it("is idempotent for a duplicate join", () => {
    const state = fresh();
    handlePlayerJoined(state, BOB);
    expect(state.roster).toHaveLength(2);
  });

  it("adopts the first joiner as owner when the lobby started empty", () => {
    const state = createState([]);
    handlePlayerJoined(state, ALICE);
    expect(state.ownerId).toBe("alice");
  });

  it("promotes the longest-standing member when the owner leaves", () => {
    const state = fresh([ALICE, BOB, CARA]);
    const { newOwnerId } = handlePlayerLeft(state, "alice", now);
    expect(newOwnerId).toBe("bob");
    expect(state.ownerId).toBe("bob");
  });

  it("reports no change when a non-owner leaves", () => {
    const state = fresh([ALICE, BOB]);
    expect(handlePlayerLeft(state, "bob", now).newOwnerId).toBeNull();
    expect(state.ownerId).toBe("alice");
  });

  it("does not promote into an empty lobby", () => {
    const state = fresh([ALICE]);
    expect(handlePlayerLeft(state, "alice", now).newOwnerId).toBeNull();
  });

  it("keeps the observer pinned when the observing owner leaves", () => {
    // The reason `observerId` is an id and not a boolean: promoting Bob to owner
    // must NOT make Bob the observer and silently drop him from his own round.
    const state = fresh([ALICE, BOB, CARA]);
    configure(state);
    startAndPlay(state, false);
    expect(state.observerId).toBe("alice");

    handlePlayerLeft(state, "alice", now);
    expect(state.ownerId).toBe("bob");
    expect(state.observerId).toBe("alice"); // unchanged
    // Bob is still a competitor.
    expect(send(state, "bob", { kind: "guess", word: state.targetWord })).toBe(true);
  });

  it("re-checks the round when a player leaves mid-round, so it cannot hang", () => {
    // A departure leaves no guess behind to trigger the check, so with an unlimited
    // timer the round would otherwise wait on someone who has gone for good.
    const state = fresh([ALICE, BOB]);
    configure(state, { waitForAll: true, roundTimer: 0 });
    startAndPlay(state);
    send(state, "alice", { kind: "guess", word: state.targetWord });
    expect(state.phase).toBe("Playing");
    handlePlayerLeft(state, "bob", now);
    expect(state.phase).toBe("RoundResults");
  });

  it("keeps a leaver's score in the frozen standings", () => {
    const state = fresh([ALICE, BOB]);
    configure(state, { waitForAll: true, totalRounds: 1 });
    startAndPlay(state);
    send(state, "alice", { kind: "guess", word: state.targetWord });
    send(state, "bob", { kind: "guess", word: state.targetWord });
    handlePlayerLeft(state, "bob", now);
    expect(state.matchParticipants.map((p) => p.id)).toContain("bob");
    expect(state.players.bob.totalScore).toBeGreaterThan(0);
  });
});

describe("unknown intents", () => {
  it("are refused without throwing", () => {
    const state = fresh();
    for (const junk of [null, undefined, 42, "start", [], { kind: "nope" }, {}]) {
      expect(applyIntent(state, "alice", junk, words, now, rng)).toBe(false);
    }
  });
});
