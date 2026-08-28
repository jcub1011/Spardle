/*
 * Live ranking assertions ported from `SpardleOpponentsRankingTests.cs`.
 */

import { describe, expect, it } from "vitest";
import { computeLetterProgress, computeRanked, formatBadge, formatElapsed } from "./ranking";
import type { OpponentView } from "./types";

function opponent(id: string, overrides: Partial<OpponentView> = {}): OpponentView {
  return {
    id,
    displayName: id,
    totalScore: 0,
    lastRoundPoints: 0,
    guessCount: overrides.rows?.length ?? 0,
    rows: [],
    hasFinishedRound: false,
    dnf: false,
    finishedAt: null,
    ...overrides,
  };
}

const SPRINTER = { winCondition: "sprinter" } as const;
const TACTICIAN = { winCondition: "tactician" } as const;

describe("computeLetterProgress", () => {
  it("is zero with no guesses", () => {
    expect(computeLetterProgress([], 5)).toEqual({ correctPositions: 0, presentPositions: 0 });
  });

  it("unions per-position bests ACROSS guesses, unlike bestCorrectCount", () => {
    // Two greens in one row and two different greens in another gives 4 here, even
    // though `bestCorrectCount` (which partial credit uses) would say 2.
    expect(computeLetterProgress(["ccaaa", "aaacc"], 5)).toEqual({
      correctPositions: 4,
      presentPositions: 0,
    });
  });

  it("counts a position as present only when it was never green", () => {
    expect(computeLetterProgress(["papaa", "caaaa"], 5)).toEqual({
      correctPositions: 1,
      presentPositions: 1,
    });
  });

  it("ignores a zero or negative width", () => {
    expect(computeLetterProgress(["ccccc"], 0)).toEqual({
      correctPositions: 0,
      presentPositions: 0,
    });
  });
});

describe("computeRanked — buckets", () => {
  it("puts solvers first, then players still guessing, then DNFs", () => {
    // The explicit DNF bucket is load-bearing: a give-up carries a `finishedAt`, so
    // without it the Sprinter time tiebreak would rank forfeits above competitors.
    const ranked = computeRanked(
      [
        opponent("dnf", { hasFinishedRound: true, dnf: true, finishedAt: 100 }),
        opponent("guessing", { rows: ["caaaa"] }),
        opponent("solved", { hasFinishedRound: true, finishedAt: 900 }),
      ],
      SPRINTER,
      5,
    );
    expect(ranked.map((r) => r.opponent.id)).toEqual(["solved", "guessing", "dnf"]);
    expect(ranked.map((r) => r.rank)).toEqual([1, 2, 3]);
  });
});

describe("computeRanked — Sprinter", () => {
  it("orders solvers by finish time", () => {
    const ranked = computeRanked(
      [
        opponent("slow", { hasFinishedRound: true, finishedAt: 5000 }),
        opponent("fast", { hasFinishedRound: true, finishedAt: 1000 }),
      ],
      SPRINTER,
      5,
    );
    expect(ranked.map((r) => r.opponent.id)).toEqual(["fast", "slow"]);
  });

  it("orders players still guessing by letter progress, greens before yellows", () => {
    const ranked = computeRanked(
      [
        opponent("yellows", { rows: ["ppppp"] }),
        opponent("greens", { rows: ["ccaaa"] }),
        opponent("nothing", { rows: ["aaaaa"] }),
      ],
      SPRINTER,
      5,
    );
    expect(ranked.map((r) => r.opponent.id)).toEqual(["greens", "yellows", "nothing"]);
  });

  it("ignores guess count entirely", () => {
    const ranked = computeRanked(
      [
        opponent("manyGuesses", {
          rows: Array(6).fill("aaaaa"),
          hasFinishedRound: true,
          finishedAt: 100,
        }),
        opponent("oneGuess", { rows: ["ccccc"], hasFinishedRound: true, finishedAt: 200 }),
      ],
      SPRINTER,
      5,
    );
    expect(ranked[0].opponent.id).toBe("manyGuesses");
  });
});

describe("computeRanked — Tactician", () => {
  it("orders by greens, then fewest guesses, then total score", () => {
    const ranked = computeRanked(
      [
        opponent("few", { rows: ["ccaaa"], guessCount: 1 }),
        opponent("many", { rows: ["ccaaa"], guessCount: 4 }),
        opponent("ahead", { rows: ["cccaa"], guessCount: 5 }),
      ],
      TACTICIAN,
      5,
    );
    expect(ranked.map((r) => r.opponent.id)).toEqual(["ahead", "few", "many"]);
  });

  it("breaks a full tie on total score", () => {
    const ranked = computeRanked(
      [
        opponent("poor", { rows: ["caaaa"], guessCount: 1, totalScore: 3 }),
        opponent("rich", { rows: ["caaaa"], guessCount: 1, totalScore: 30 }),
      ],
      TACTICIAN,
      5,
    );
    expect(ranked[0].opponent.id).toBe("rich");
  });
});

describe("computeRanked — stability", () => {
  it("falls back to display name so the order does not flicker between frames", () => {
    const ranked = computeRanked(
      [opponent("z", { displayName: "Zoe" }), opponent("a", { displayName: "amy" })],
      SPRINTER,
      5,
    );
    // Case-insensitive, so "amy" precedes "Zoe".
    expect(ranked.map((r) => r.opponent.displayName)).toEqual(["amy", "Zoe"]);
  });

  it("does not mutate the input array", () => {
    const list = [opponent("b"), opponent("a")];
    const snapshot = list.map((o) => o.id);
    computeRanked(list, SPRINTER, 5);
    expect(list.map((o) => o.id)).toEqual(snapshot);
  });

  it("handles an empty field", () => {
    expect(computeRanked([], SPRINTER, 5)).toEqual([]);
  });
});

describe("formatBadge", () => {
  it("shows DNF for a forfeit", () => {
    const o = opponent("x", { hasFinishedRound: true, dnf: true, finishedAt: 100 });
    expect(formatBadge(o, SPRINTER, 0)).toBe("DNF");
  });

  it("shows the live guess count while still playing", () => {
    expect(formatBadge(opponent("x", { guessCount: 3 }), SPRINTER, 0)).toBe("3");
  });

  it("shows elapsed time in Sprinter, because time IS the win condition", () => {
    const o = opponent("x", { hasFinishedRound: true, finishedAt: 95_000 });
    expect(formatBadge(o, SPRINTER, 30_000)).toBe("1:05");
  });

  it("shows a tick in Tactician, where a time would be noise", () => {
    const o = opponent("x", { hasFinishedRound: true, finishedAt: 95_000 });
    expect(formatBadge(o, TACTICIAN, 30_000)).toBe("✓");
  });

  it("falls back to a tick when the round start is unknown", () => {
    const o = opponent("x", { hasFinishedRound: true, finishedAt: 95_000 });
    expect(formatBadge(o, SPRINTER, null)).toBe("✓");
  });
});

describe("formatElapsed", () => {
  it("zero-pads the seconds", () => {
    expect(formatElapsed(0)).toBe("0:00");
    expect(formatElapsed(9_000)).toBe("0:09");
    expect(formatElapsed(70_000)).toBe("1:10");
    expect(formatElapsed(600_000)).toBe("10:00");
  });

  it("clamps a negative interval to zero rather than showing -1:-1", () => {
    // Possible from clock skew between the server's `finishedAt` and `roundStartedAt`.
    expect(formatElapsed(-5_000)).toBe("0:00");
  });
});
