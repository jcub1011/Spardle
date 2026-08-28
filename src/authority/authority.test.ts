/*
 * Tier 1 of the KnockBox local loop: `createAuthority(fakeKb)`, feed intents, assert
 * what came back. No server, no network, no Phaser.
 *
 * This is where the module's contract with the PLATFORM is pinned — the join gate,
 * owner succession, the tick's return discipline, and the fact that a snapshot for a
 * guesser never carries the answer. The rules themselves are tested in `src/game/`.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { config, createAuthority } from "./authority";
import { createFakeKb, type FakeKb } from "./fakeKb";
import type { Authority } from "./kb";
import type { PlayerInfo } from "../game/types";

const FULL = ["crane", "slate", "prune", "shine", "blade", "cat", "dogs", "badger"];
const NYT = ["crane", "slate", "prune", "shine", "blade"];

const ALICE: PlayerInfo = { id: "alice", displayName: "Alice" };
const BOB: PlayerInfo = { id: "bob", displayName: "Bob" };
const CARA: PlayerInfo = { id: "cara", displayName: "Cara" };

let kb: FakeKb;
let authority: Authority;

function boot(players: PlayerInfo[] = [ALICE, BOB]): void {
  kb = createFakeKb({ nyt: NYT, full: FULL });
  kb.setNow(1_000_000);
  authority = createAuthority(kb);
  authority.init(players);
}

/** Configure deterministically, start, and run the intro countdown out. */
function play(overrides: Record<string, unknown> = {}, ownerPlaysAlong = true): void {
  authority.applyIntent("alice", {
    kind: "updateSettings",
    settings: { wordSource: "nyt", wordOrder: "list", totalRounds: 2, ...overrides },
  });
  authority.applyIntent("alice", { kind: "start", ownerPlaysAlong });
  const intro = authority.snapshot("alice");
  kb.setNow(intro.phaseExpiresAt! + 1);
  expect(authority.tick!(500)).not.toBeNull();
}

/** The answer, read from the only place that has it: a solver's own board after
 *  guessing it. Tests need it, so they brute-force it from the dictionary. */
function findAnswer(playerId: string): string {
  for (const candidate of NYT) {
    const before = authority.snapshot(playerId).you!.guesses.length;
    authority.applyIntent(playerId, { kind: "guess", word: candidate });
    const view = authority.snapshot(playerId);
    const last = view.you!.guesses[view.you!.guesses.length - 1];
    if (view.you!.guesses.length > before && last.isCorrect) return candidate;
  }
  throw new Error("no answer found in the test dictionary");
}

describe("config", () => {
  it("declares per-recipient projections and a low tick rate", () => {
    // Per-recipient because the answer and every board are hidden information.
    // 2 Hz because a non-null tick costs one projection and one frame PER MEMBER.
    expect(config.perRecipient).toBe(true);
    expect(config.tickHz).toBe(2);
    expect(config.tickHz!).toBeLessThanOrEqual(20); // the platform's clamp
  });
});

describe("init", () => {
  beforeEach(() => boot());

  it("opens the lobby and logs a line naming the probed dictionary", () => {
    expect(kb.lobbyOpen).toBe(true);
    expect(kb.logs.join("\n")).toMatch(/spardle authority started: 2 player\(s\)/);
  });

  it("probes the dictionary's word lengths, since the client cannot", () => {
    // The fake holds words of length 3, 4, 5 and 6.
    expect(authority.snapshot("alice").availableLengths).toEqual([3, 4, 5, 6]);
  });

  it("seats the first player as the owner", () => {
    // Nothing in the projection names the owner directly — the platform's own
    // `isOwner` does that — but only the owner's intents are accepted.
    expect(authority.applyIntent("bob", { kind: "start", ownerPlaysAlong: true })).toBeNull();
    expect(authority.applyIntent("alice", { kind: "start", ownerPlaysAlong: true })).not.toBeNull();
  });

  it("survives an empty initial roster", () => {
    boot([]);
    expect(authority.snapshot(null).phase).toBe("Lobby");
  });
});

describe("the join gate", () => {
  beforeEach(() => boot());

  it("closes for the whole match, not just while Playing", () => {
    // Spardle freezes its participants and picks every answer at `start`, so a
    // joiner during RoundIntro or RoundResults would be in the roster but not in
    // `matchParticipants` — present, unable to score, absent from the standings.
    play();
    expect(kb.lobbyOpen).toBe(false);

    const answer = findAnswer("alice");
    authority.applyIntent("bob", { kind: "guess", word: answer });
    expect(authority.snapshot("alice").phase).toBe("RoundResults");
    expect(kb.lobbyOpen).toBe(false);
  });

  it("reopens on the way back to the lobby", () => {
    play({ totalRounds: 1 });
    const answer = findAnswer("alice");
    authority.applyIntent("bob", { kind: "guess", word: answer });
    const results = authority.snapshot("alice");
    kb.setNow(results.phaseExpiresAt! + 1);
    authority.tick!(500);
    expect(authority.snapshot("alice").phase).toBe("GameOver");

    expect(authority.applyIntent("alice", { kind: "returnToLobby" })).not.toBeNull();
    expect(kb.lobbyOpen).toBe(true);
  });
});

describe("applyIntent's return discipline", () => {
  beforeEach(() => boot());

  it("returns null for a rejected intent, so nothing is broadcast", () => {
    expect(authority.applyIntent("bob", { kind: "returnToLobby" })).toBeNull();
    expect(authority.applyIntent("alice", { kind: "nonsense" })).toBeNull();
    expect(authority.applyIntent("alice", null)).toBeNull();
  });

  it("returns a projection for a REFUSED GUESS, because the toast rides the state", () => {
    // The platform has no error round-trip. A null here would swallow the legacy's
    // "NOT A VALID WORD" toast entirely.
    play();
    expect(authority.applyIntent("alice", { kind: "guess", word: "zzzzz" })).not.toBeNull();
    expect(authority.snapshot("alice").you!.rejection).toEqual({
      seq: 1,
      message: "Not a valid word.",
    });
  });
});

describe("tick", () => {
  beforeEach(() => boot());

  it("returns null when no deadline has passed", () => {
    play();
    expect(authority.tick!(500)).toBeNull();
  });

  it("returns null forever in the lobby, where there is no deadline at all", () => {
    kb.advance(10_000_000);
    expect(authority.tick!(500)).toBeNull();
  });

  it("advances RoundIntro to Playing when the countdown elapses", () => {
    authority.applyIntent("alice", {
      kind: "updateSettings",
      settings: { wordSource: "nyt", wordOrder: "list" },
    });
    authority.applyIntent("alice", { kind: "start", ownerPlaysAlong: true });
    expect(authority.snapshot("alice").phase).toBe("RoundIntro");
    kb.setNow(authority.snapshot("alice").phaseExpiresAt! + 1);
    expect(authority.tick!(500)).not.toBeNull();
    expect(authority.snapshot("alice").phase).toBe("Playing");
  });

  it("ends the round on the timer and logs the winner at the end of the match", () => {
    play({ roundTimer: 30, totalRounds: 1 });
    kb.setNow(authority.snapshot("alice").phaseExpiresAt! + 1);
    authority.tick!(500);
    expect(authority.snapshot("alice").phase).toBe("RoundResults");

    kb.setNow(authority.snapshot("alice").phaseExpiresAt! + 1);
    authority.tick!(500);
    expect(authority.snapshot("alice").phase).toBe("GameOver");
    expect(kb.logs.join("\n")).toMatch(/spardle match finished; winner/);
  });
});

describe("snapshot secrecy", () => {
  beforeEach(() => boot());

  it("never carries the answer or the queue to a player who is still guessing", () => {
    play();
    const view = authority.snapshot("bob");
    expect(view.answer).toBeNull();
    // Every word in the dictionary that is not on Bob's own board must be absent.
    const serialized = JSON.stringify(view);
    for (const word of NYT) expect(serialized).not.toContain(word);
  });

  it("projects a different view per recipient", () => {
    play();
    const answer = findAnswer("alice");
    const alices = authority.snapshot("alice");
    const bobs = authority.snapshot("bob");
    expect(alices.you!.guesses.some((g) => g.word === answer)).toBe(true);
    expect(JSON.stringify(bobs)).not.toContain(answer);
  });

  it("gives the observer no board and leaves them out of the competitors", () => {
    boot([ALICE, BOB]);
    play({}, false);
    const view = authority.snapshot("alice");
    expect(view.isObserver).toBe(true);
    expect(view.you).toBeNull();
    expect(view.opponents.map((o) => o.id)).toEqual(["bob"]);
  });
});

describe("the roster", () => {
  it("seats a joiner", () => {
    boot([ALICE]);
    authority.onPlayerJoined!(BOB);
    expect(authority.snapshot("bob").phase).toBe("Lobby");
  });

  it("promotes a new owner and tells the platform", () => {
    boot([ALICE, BOB, CARA]);
    authority.onPlayerLeft!("alice");
    expect(kb.owner).toBe("bob");
    expect(kb.logs.join("\n")).toMatch(/spardle owner left; promoted bob/);
    // And the promoted member can now drive the lobby.
    expect(
      authority.applyIntent("bob", { kind: "updateSettings", settings: { hardMode: true } }),
    ).not.toBeNull();
  });

  it("does not call setOwner when a non-owner leaves", () => {
    boot([ALICE, BOB]);
    authority.onPlayerLeft!("bob");
    expect(kb.owner).toBeNull();
  });

  it("keeps the observer pinned across succession, so the new owner still plays", () => {
    boot([ALICE, BOB, CARA]);
    play({}, false); // Alice observes
    authority.onPlayerLeft!("alice");
    expect(kb.owner).toBe("bob");
    // Bob is the owner AND still a competitor with his own board.
    const bobs = authority.snapshot("bob");
    expect(bobs.isObserver).toBe(false);
    expect(bobs.you).not.toBeNull();
  });

  it("re-checks the round when a player leaves, so an unlimited round cannot hang", () => {
    boot([ALICE, BOB]);
    play({ roundTimer: 0, waitForAll: true });
    findAnswer("alice");
    expect(authority.snapshot("alice").phase).toBe("Playing");
    authority.onPlayerLeft!("bob");
    expect(authority.snapshot("alice").phase).toBe("RoundResults");
  });
});

describe("sandbox discipline", () => {
  it("never touches Date, only kb.now()", () => {
    // The real sandbox deletes `Date`; poison it here so a slip is a test failure
    // rather than a production one. (The local emulator does the same thing, but
    // this catches it a tier earlier.)
    const realDate = globalThis.Date;
    // @ts-expect-error deliberately replacing a global for the duration of the test
    globalThis.Date = function PoisonedDate(): never {
      throw new Error("the authority module must not use Date — use kb.now()");
    };
    try {
      boot();
      play({ totalRounds: 1 });
      findAnswer("alice");
      kb.setNow(authority.snapshot("alice").phaseExpiresAt! + 1);
      authority.tick!(500);
      authority.snapshot("bob");
    } finally {
      globalThis.Date = realDate;
    }
  });

  it("reports every timestamp on kb's clock, not the wall clock", () => {
    boot();
    kb.setNow(42);
    expect(authority.snapshot("alice").serverNow).toBe(42);
  });
});
