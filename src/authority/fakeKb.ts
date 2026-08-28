/*
 * A test double for the `kb` capability object, so authority-module tests run as
 * plain unit tests — no server, no network, no Phaser. This is the fastest tier of
 * the KnockBox local development loop (GAME_DEVELOPER_GUIDE §5b).
 *
 * Deliberately NOT named `*.test.ts` so Vitest doesn't try to collect it.
 *
 * Dictionaries are keyed, not a single list, because Spardle's rules genuinely
 * distinguish them: with "Dictionary Fallback" off, a guess must be in the pool
 * behind the SELECTED source, so a test needs a word that is in `full` but not in
 * `nyt` to prove `Word not in list.` fires. A single shared list cannot express
 * that, and the two dictionaries are also what makes `pick` vs `pickOfLength`
 * meaningfully different.
 */

import { DICT_FULL, DICT_NYT } from "../game/words";
import type { Kb } from "./kb";

export interface FakeKb extends Kb {
  /** Last value passed to `setLobbyOpen`. */
  lobbyOpen: boolean;
  /** Last value passed to `setOwner`, or null if never called. */
  owner: string | null;
  /** Every line the module logged, as `"<level>: <message>"`. */
  logs: string[];
  /** Advance the fake clock that `kb.now()` reports. */
  advance(ms: number): void;
  /** Set the fake clock outright. */
  setNow(ms: number): void;
}

/** One dictionary, indexed the way the platform indexes: length bucket ascending,
 *  then ordinal within a length. `pick` walks that flattened order, which is what
 *  makes the `list` / `reverse-list` word orders reproducible in tests. */
function buildDictionary(words: readonly string[]): {
  sorted: string[];
  set: Set<string>;
  byLength: Map<number, string[]>;
} {
  const set = new Set(words.map((w) => w.toLowerCase()));
  const sorted = [...set].sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
  const byLength = new Map<number, string[]>();
  for (const word of sorted) {
    const bucket = byLength.get(word.length);
    if (bucket) bucket.push(word);
    else byLength.set(word.length, [word]);
  }
  return { sorted, set, byLength };
}

/**
 * @param dictionaries word lists per key. Pass `{ nyt: [...], full: [...] }` to
 *   mirror what `GAME.json` declares; an array is accepted as shorthand for "the
 *   same list under both keys", which is what most rules tests want.
 */
export function createFakeKb(
  dictionaries: Readonly<Record<string, readonly string[]>> | readonly string[] = {},
): FakeKb {
  const source: Record<string, readonly string[]> = Array.isArray(dictionaries)
    ? { [DICT_NYT]: dictionaries, [DICT_FULL]: dictionaries }
    : (dictionaries as Record<string, readonly string[]>);

  const built = new Map<string, ReturnType<typeof buildDictionary>>();
  for (const [key, words] of Object.entries(source)) built.set(key, buildDictionary(words));

  let clock = 0;

  const fake: FakeKb = {
    lobbyOpen: true,
    owner: null,
    logs: [],
    advance(ms) {
      clock += ms;
    },
    setNow(ms) {
      clock = ms;
    },
    now: () => clock,
    setLobbyOpen(open) {
      fake.lobbyOpen = open;
    },
    setOwner(playerId) {
      fake.owner = playerId;
    },
    log: {
      debug: (m) => void fake.logs.push(`debug: ${m}`),
      info: (m) => void fake.logs.push(`info: ${m}`),
      warn: (m) => void fake.logs.push(`warn: ${m}`),
      error: (m) => void fake.logs.push(`error: ${m}`),
    },
    // Total on every path, like the real thing: an unknown key or a bad index
    // yields false/0/null instead of throwing, because a throw out of a
    // `ClrFunction` would be misread as a fatal module failure.
    words: {
      has: (dictionary, word) =>
        built.get(dictionary)?.set.has(String(word).toLowerCase()) ?? false,
      count: (dictionary) => built.get(dictionary)?.sorted.length ?? 0,
      pick: (dictionary, index) => built.get(dictionary)?.sorted[index] ?? null,
      countOfLength: (dictionary, length) =>
        built.get(dictionary)?.byLength.get(length)?.length ?? 0,
      pickOfLength: (dictionary, length, index) =>
        built.get(dictionary)?.byLength.get(length)?.[index] ?? null,
    },
  };
  return fake;
}
