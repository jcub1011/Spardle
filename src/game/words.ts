/*
 * The dictionary surface `src/game/` is written against.
 *
 * Structurally identical to the platform's `kb.words` (see `src/authority/kb.ts`),
 * declared separately so the rules layer does not import from `src/authority/` —
 * the dependency runs the other way, and the client imports these rules too.
 *
 * TWO DICTIONARIES, AND WHY.
 * `tools/build-wordlists.mjs` ships `full` as the UNION of the legacy
 * `full-dictionary.csv` and `ny-dictionary.csv`, exactly as the C#
 * `WordListService` composed `WordPoolMode.FullDictionary`. That makes a single
 * `has(DICT_FULL, w)` equivalent to the legacy `IsValidWord(w)` — the check the
 * dictionary-fallback path and the compound word-break both used — and also to
 * `IsInPool(FullDictionary, w)`. `nyt` is separate because it is both a word
 * source and the pool the `Word not in list.` check consults when the owner turns
 * dictionary fallback off.
 *
 * Everything here is defensively total on the platform side: an unknown key or an
 * out-of-range index yields `false` / `0` / `null` rather than throwing, because a
 * throw crossing out of the sandbox counts as a contained module failure and five
 * of those in a row close the lobby.
 */

/** The NYT Wordle answer list: 2,315 five-letter words. */
export const DICT_NYT = "nyt";

/** ny-dictionary UNION full-dictionary: 386,633 words, lengths 1..190. */
export const DICT_FULL = "full";

/** Read-only queries over the dictionaries declared in `GAME.json`'s `authorityWords`. */
export interface WordLookup {
  has(dictionary: string, word: string): boolean;
  /** Total distinct words; also the valid index range `[0, count)` for `pick`. */
  count(dictionary: string): number;
  pick(dictionary: string, index: number): string | null;
  countOfLength(dictionary: string, length: number): number;
  pickOfLength(dictionary: string, length: number, index: number): string | null;
}

/**
 * Is this a real word?
 *
 * The legacy `IsValidWord` answered from the FULL pool regardless of which source
 * the host had selected — so a host running the NYT list still accepted any
 * dictionary word as a burner guess. Preserved deliberately; it is the behaviour
 * the "Dictionary Fallback" toggle exists to switch off.
 */
export function isRealWord(words: WordLookup, word: string): boolean {
  return words.has(DICT_FULL, word);
}
