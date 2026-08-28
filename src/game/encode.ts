/*
 * StatusRow — one guess's tile statuses as a string, one character per tile.
 *
 * `types.ts` explains WHY (the 512 KiB frame cap); this file is the whole
 * implementation. There is no decode-to-array step in the hot path on purpose:
 * every reader below works directly on the string, so a projection never pays to
 * materialize `LetterStatus[]` it does not need. `toStatuses` exists only for the
 * UI, which wants to `.map()` over tiles once per render.
 */

import type { LetterStatus, StatusRow } from "./types";

export const ABSENT = "a";
export const PRESENT = "p";
export const CORRECT = "c";

/** Rank used when merging statuses for the keyboard and the legacy view bar:
 *  a letter's or position's BEST known status wins. Matches the legacy
 *  `LetterStatus` enum order (Absent < Present < Correct). */
const RANK: Record<LetterStatus, number> = { absent: 0, present: 1, correct: 2 };

const CHAR_TO_STATUS: Record<string, LetterStatus> = {
  [ABSENT]: "absent",
  [PRESENT]: "present",
  [CORRECT]: "correct",
};

const STATUS_TO_CHAR: Record<LetterStatus, string> = {
  absent: ABSENT,
  present: PRESENT,
  correct: CORRECT,
};

/** Pack a status array into a row. Used by tests and by any caller holding the
 *  array form; `evaluate.ts` builds the string directly instead. */
export function encodeStatuses(statuses: readonly LetterStatus[]): StatusRow {
  let row = "";
  for (const s of statuses) row += STATUS_TO_CHAR[s];
  return row;
}

/** Unpack a row for rendering. */
export function toStatuses(row: StatusRow): LetterStatus[] {
  const out: LetterStatus[] = [];
  for (let i = 0; i < row.length; i++) out.push(statusAt(row, i));
  return out;
}

/**
 * The status at one tile. Unknown or out-of-range characters read as `absent`
 * rather than throwing: a row arrives over the wire from a peer's projection, and
 * a throw inside the authority sandbox counts as a contained failure (five in a
 * row close the lobby).
 */
export function statusAt(row: StatusRow, index: number): LetterStatus {
  return CHAR_TO_STATUS[row[index]] ?? "absent";
}

/** How many tiles in this row are green. The legacy `bestCorrectCount` input. */
export function countCorrect(row: StatusRow): number {
  let n = 0;
  for (let i = 0; i < row.length; i++) {
    if (row[i] === CORRECT) n++;
  }
  return n;
}

/** True when every tile is green — i.e. the guess was the answer. */
export function isAllCorrect(row: StatusRow): boolean {
  if (row.length === 0) return false;
  for (let i = 0; i < row.length; i++) {
    if (row[i] !== CORRECT) return false;
  }
  return true;
}

/**
 * Per-position best status across several rows, as a row.
 *
 * Drives the legacy "legacy view bar" (`A _ _ L _`) and the opponents panel's
 * correct/present progress counts. `width` is passed in rather than inferred so a
 * short or malformed row cannot shrink the result.
 */
export function mergeBest(rows: readonly StatusRow[], width: number): StatusRow {
  const best: LetterStatus[] = new Array<LetterStatus>(width).fill("absent");
  for (const row of rows) {
    for (let i = 0; i < width; i++) {
      const s = statusAt(row, i);
      if (RANK[s] > RANK[best[i]]) best[i] = s;
    }
  }
  return encodeStatuses(best);
}

/** Compare two statuses by the Absent < Present < Correct ranking. */
export function betterStatus(a: LetterStatus, b: LetterStatus): LetterStatus {
  return RANK[a] >= RANK[b] ? a : b;
}
