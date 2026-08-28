/*
 * Scoring assertions ported from `SpardleEngineTests.cs`, including the two places
 * the shipped engine contradicts the GDD (the formula itself, and tie placement).
 */

import { describe, expect, it } from "vitest";
import { buildRoundOutcomes, pointsForNonSolver, pointsForSolver, roundsWon } from "./scoring";
import { createState } from "./rules";
import { createPlayerRuntime, type SpardleState } from "./state";
import type { PlayerInfo } from "./types";

const players: PlayerInfo[] = [
  { id: "a", displayName: "Ada" },
  { id: "b", displayName: "Bo" },
  { id: "c", displayName: "Cy" },
  { id: "d", displayName: "Di" },
];

/** A state parked mid-round with a five-letter answer and everyone seated. */
function playingState(overrides: Partial<SpardleState> = {}): SpardleState {
  const state = createState(players);
  state.phase = "Playing";
  state.isRoundActive = true;
  state.targetWord = "crane";
  state.currentRound = 1;
  state.matchParticipants = [...players];
  return Object.assign(state, overrides);
}

/** Seat a player as a solver or a non-solver with a given board. */
function seat(
  state: SpardleState,
  id: string,
  opts: { rows?: string[]; finishedAt?: number | null; solved?: boolean; dnf?: boolean },
): void {
  const info = players.find((p) => p.id === id)!;
  const runtime = state.players[id] ?? createPlayerRuntime(info);
  runtime.guesses = (opts.rows ?? []).map((row) => ({
    word: "x".repeat(row.length),
    row,
    isCorrect: row === "ccccc",
  }));
  runtime.hasFinishedRound = opts.solved === true || opts.dnf === true;
  runtime.dnf = opts.dnf === true;
  runtime.finishedAt = opts.finishedAt ?? null;
  state.players[id] = runtime;
}

describe("pointsForSolver", () => {
  // floor((10*log10(L) + L) / placement). The GDD's flat 10/5/2/1 is stale.
  it("matches the reference table from the C# tests", () => {
    expect(pointsForSolver(5, 1)).toBe(11);
    expect(pointsForSolver(5, 2)).toBe(5);
    expect(pointsForSolver(5, 3)).toBe(3);
    expect(pointsForSolver(10, 1)).toBe(20);
    expect(pointsForSolver(10, 2)).toBe(10);
    expect(pointsForSolver(10, 4)).toBe(5);
    expect(pointsForSolver(15, 1)).toBe(26);
    expect(pointsForSolver(15, 2)).toBe(13);
  });

  it("floors to 0 once the field is deep enough", () => {
    expect(pointsForSolver(5, 20)).toBe(0);
  });

  it("pays a longer word more at the same placement", () => {
    expect(pointsForSolver(15, 1)).toBeGreaterThan(pointsForSolver(5, 1));
  });

  it("returns 0 for nonsense inputs rather than NaN or Infinity", () => {
    expect(pointsForSolver(0, 1)).toBe(0);
    expect(pointsForSolver(5, 0)).toBe(0);
    expect(pointsForSolver(-5, -1)).toBe(0);
  });
});

describe("pointsForNonSolver", () => {
  it("pays a fraction of the anchor proportional to letters found", () => {
    expect(pointsForNonSolver(5, 4, 5)).toBe(4); // floor(0.8 * 5)
    expect(pointsForNonSolver(5, 4, 11)).toBe(8); // floor(0.8 * 11)
  });

  it("pays nothing for no progress", () => {
    expect(pointsForNonSolver(5, 0, 11)).toBe(0);
  });

  it("always lands strictly below the anchor, so a solver cannot be beaten", () => {
    for (let length = 2; length <= 30; length++) {
      for (const anchor of [1, 5, 11, 26]) {
        // A non-solver can never have all L greens.
        expect(pointsForNonSolver(length, length - 1, anchor)).toBeLessThan(anchor);
      }
    }
  });
});

describe("buildRoundOutcomes", () => {
  it("scores the worked four-player example from the C# tests", () => {
    // Two solvers, two non-solvers each 4/5 of the way there. Anchor is the LOWEST
    // solver's points (2nd place = 5), not 1st place's.
    const state = playingState();
    seat(state, "a", { rows: ["ccccc"], solved: true, finishedAt: 1000 });
    seat(state, "b", { rows: ["aaaaa", "ccccc"], solved: true, finishedAt: 2000 });
    seat(state, "c", { rows: ["cccca"], dnf: true, finishedAt: 3000 });
    seat(state, "d", { rows: ["cccca"], dnf: true, finishedAt: 3000 });

    const byId = new Map(buildRoundOutcomes(state).map((o) => [o.playerId, o]));
    expect(byId.get("a")).toMatchObject({ placement: 1, pointsAwarded: 11, dnf: false });
    expect(byId.get("b")).toMatchObject({ placement: 2, pointsAwarded: 5, dnf: false });
    expect(byId.get("c")).toMatchObject({ placement: 0, pointsAwarded: 4, dnf: true });
    expect(byId.get("d")).toMatchObject({ placement: 0, pointsAwarded: 4, dnf: true });
  });

  it("anchors an all-DNF round on what 1st place WOULD have paid", () => {
    // Nobody solved, so the round still has stakes: anchor = pointsForSolver(5,1)
    // = 11, and 4/5 letters pays floor(0.8 * 11) = 8.
    const state = playingState();
    for (const id of ["a", "b", "c", "d"]) {
      seat(state, id, { rows: ["cccca"], dnf: true, finishedAt: 500 });
    }
    const outcomes = buildRoundOutcomes(state);
    expect(outcomes).toHaveLength(4);
    for (const outcome of outcomes) {
      expect(outcome.pointsAwarded).toBe(8);
      expect(outcome.placement).toBe(0);
    }
  });

  it("gives a tied pair the same placement and pushes the next player to 4th", () => {
    // THE GDD SAYS 3rd. The engine does `placement += groupSize`, so it is 4th.
    const state = playingState();
    seat(state, "a", { rows: ["ccccc"], solved: true, finishedAt: 1000 });
    seat(state, "b", { rows: ["ccccc"], solved: true, finishedAt: 2000 });
    seat(state, "c", { rows: ["ccccc"], solved: true, finishedAt: 2000 });
    seat(state, "d", { rows: ["ccccc"], solved: true, finishedAt: 3000 });

    const byId = new Map(buildRoundOutcomes(state).map((o) => [o.playerId, o]));
    expect(byId.get("a")!.placement).toBe(1);
    expect(byId.get("b")!.placement).toBe(2);
    expect(byId.get("c")!.placement).toBe(2);
    expect(byId.get("b")!.pointsAwarded).toBe(byId.get("c")!.pointsAwarded);
    expect(byId.get("d")!.placement).toBe(4);
  });

  it("ranks Sprinter on finish time and ignores guess count", () => {
    const state = playingState();
    state.settings = { ...state.settings, winCondition: "sprinter" };
    seat(state, "a", {
      rows: Array(5).fill("aaaaa").concat("ccccc"),
      solved: true,
      finishedAt: 1000,
    });
    seat(state, "b", { rows: ["ccccc"], solved: true, finishedAt: 2000 });

    const byId = new Map(buildRoundOutcomes(state).map((o) => [o.playerId, o]));
    expect(byId.get("a")!.placement).toBe(1); // slower board, faster clock
    expect(byId.get("b")!.placement).toBe(2);
  });

  it("ranks Tactician on guess count, tiebroken by time", () => {
    const state = playingState();
    state.settings = { ...state.settings, winCondition: "tactician" };
    seat(state, "a", {
      rows: Array(5).fill("aaaaa").concat("ccccc"),
      solved: true,
      finishedAt: 1000,
    });
    seat(state, "b", { rows: ["ccccc"], solved: true, finishedAt: 2000 });

    const byId = new Map(buildRoundOutcomes(state).map((o) => [o.playerId, o]));
    expect(byId.get("b")!.placement).toBe(1); // one guess beats six
    expect(byId.get("a")!.placement).toBe(2);
  });

  it("scores a give-up with no guesses as zero", () => {
    const state = playingState();
    seat(state, "a", { rows: ["ccccc"], solved: true, finishedAt: 1000 });
    seat(state, "b", { rows: [], dnf: true, finishedAt: 1500 });
    const byId = new Map(buildRoundOutcomes(state).map((o) => [o.playerId, o]));
    expect(byId.get("b")).toMatchObject({ pointsAwarded: 0, dnf: true, guessCount: 0 });
  });

  it("excludes the observer from the outcomes entirely", () => {
    const state = playingState();
    state.observerId = "a";
    for (const id of ["a", "b", "c", "d"]) {
      seat(state, id, { rows: ["ccccc"], solved: true, finishedAt: 1000 });
    }
    const ids = buildRoundOutcomes(state).map((o) => o.playerId);
    expect(ids).not.toContain("a");
    expect(ids).toHaveLength(3);
  });

  it("excludes a player who left, so the round can still be scored", () => {
    const state = playingState();
    seat(state, "a", { rows: ["ccccc"], solved: true, finishedAt: 1000 });
    seat(state, "b", { rows: [], solved: false });
    state.roster = state.roster.filter((p) => p.id !== "b");
    const ids = buildRoundOutcomes(state).map((o) => o.playerId);
    expect(ids).not.toContain("b");
  });
});

describe("roundsWon", () => {
  it("counts only first places, once per round", () => {
    const state = createState(players);
    state.roundHistory = [
      {
        roundNumber: 1,
        answer: "crane",
        outcomes: [
          {
            playerId: "a",
            displayName: "Ada",
            guessCount: 1,
            finishedAt: 1,
            dnf: false,
            pointsAwarded: 11,
            placement: 1,
          },
          {
            playerId: "b",
            displayName: "Bo",
            guessCount: 2,
            finishedAt: 2,
            dnf: false,
            pointsAwarded: 5,
            placement: 2,
          },
        ],
      },
      {
        roundNumber: 2,
        answer: "slate",
        outcomes: [
          {
            playerId: "a",
            displayName: "Ada",
            guessCount: 3,
            finishedAt: 3,
            dnf: false,
            pointsAwarded: 5,
            placement: 2,
          },
          {
            playerId: "b",
            displayName: "Bo",
            guessCount: 1,
            finishedAt: 1,
            dnf: false,
            pointsAwarded: 11,
            placement: 1,
          },
        ],
      },
    ];
    expect(roundsWon(state, "a")).toBe(1);
    expect(roundsWon(state, "b")).toBe(1);
    expect(roundsWon(state, "c")).toBe(0);
  });
});
