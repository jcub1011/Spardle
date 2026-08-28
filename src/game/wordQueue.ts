/*
 * Choosing the match's answers — ported from `SpardleEngine.GenerateRoundQueue`,
 * `FillFromSingleLength`, `FillFromLengthRange`, `PickIndices`,
 * `SampleUniqueIndices`, `OrderInPlace`, `FisherYates` and `LowerBound`.
 *
 * The queue is built ONCE at match start and then never re-derived, so a player
 * joining mid-match cannot influence which words come up. It is also the single
 * most secret thing in the state: it holds every future answer.
 */

import { MAX_SELECTABLE_LENGTH, type SpardleSettings, type WordOrderMode } from "./types";
import { DICT_FULL, DICT_NYT, type WordLookup } from "./words";

/** Returns an integer in `[0, maxExclusive)`. Injected so tests can seed it — the
 *  sandbox has no `Date` but `Math.random` is available, which is what the
 *  authority passes in. */
export type Rng = (maxExclusive: number) => number;

/**
 * Above this universe size, and when we want only a small slice of it, unique
 * sampling switches from a full shuffle to rejection sampling.
 *
 * The legacy constant, and it matters for the sandbox as well as for allocation:
 * picking 5 rounds out of the `full` dictionary's 53,483 eight-letter words would
 * otherwise build and shuffle a 53,483-element array on every match start, burning
 * a large slice of the 1,000,000-statement per-invocation budget for nothing.
 */
const SHUFFLE_THRESHOLD_TOTAL = 2048;

/** Shuffle when the universe is small, or when we are taking most of it (where
 *  rejection sampling would thrash). Legacy `ShouldShuffle`. */
function shouldShuffle(total: number, take: number): boolean {
  return total <= SHUFFLE_THRESHOLD_TOTAL || take * 2 >= total;
}

/** In-place Fisher-Yates, walking downward exactly as the C# does so a seeded rng
 *  produces the same permutation in both implementations. */
export function fisherYates<T>(items: T[], rng: Rng): void {
  for (let n = items.length - 1; n > 0; n--) {
    const k = rng(n + 1);
    const tmp = items[n];
    items[n] = items[k];
    items[k] = tmp;
  }
}

/** `take` distinct indices from `[0, total)`. Legacy `SampleUniqueIndices`. */
function sampleUniqueIndices(total: number, take: number, rng: Rng): number[] {
  if (take <= 0 || total <= 0) return [];

  if (shouldShuffle(total, take)) {
    const pool: number[] = new Array<number>(total);
    for (let i = 0; i < total; i++) pool[i] = i;
    fisherYates(pool, rng);
    return pool.slice(0, take);
  }

  const picked = new Set<number>();
  const order: number[] = [];
  // Guaranteed to terminate: `take <= total` at every call site, and the
  // threshold above means we are drawing at most half the universe, so the
  // expected number of rejections is bounded by `take`.
  while (order.length < take) {
    const candidate = rng(total);
    if (!picked.has(candidate)) {
      picked.add(candidate);
      order.push(candidate);
    }
  }
  return order;
}

/** Which indices of a `total`-sized pool to use, in order. Legacy `PickIndices`. */
function pickIndices(mode: WordOrderMode, total: number, take: number, rng: Rng): number[] {
  if (take <= 0 || total <= 0) return [];

  if (mode === "random-with-repeats") {
    const out: number[] = new Array<number>(take);
    for (let i = 0; i < take; i++) out[i] = rng(total);
    return out;
  }

  if (mode === "reverse-list") {
    const out: number[] = [];
    for (let i = 0; i < take; i++) out.push(total - 1 - i);
    return out;
  }

  if (mode === "list") {
    const out: number[] = [];
    for (let i = 0; i < take; i++) out.push(i);
    return out;
  }

  return sampleUniqueIndices(total, take, rng);
}

/** Reorder an owner-supplied pool in place. Legacy `OrderInPlace` — note that BOTH
 *  random modes just shuffle here, because a finite typed list cannot repeat. */
function orderCustomPool(pool: string[], mode: WordOrderMode, rng: Rng): void {
  if (mode === "random-no-repeats" || mode === "random-with-repeats") fisherYates(pool, rng);
  else if (mode === "reverse-list") pool.reverse();
}

/** First index whose prefix sum exceeds `target` — i.e. which length bucket a flat
 *  index lands in. Legacy `LowerBound`. */
function lowerBound(cumulative: readonly number[], target: number): number {
  let lo = 0;
  let hi = cumulative.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cumulative[mid] <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Which word lengths the `full` dictionary actually has words at, up to
 * `MAX_SELECTABLE_LENGTH`.
 *
 * `kb.words` exposes no way to enumerate lengths (the platform's `AvailableLengths`
 * is not bridged into the sandbox), so probe. The authority calls this ONCE in
 * `init` and ships the result in every projection, because the client has no
 * dictionary of its own and the lobby's length dropdowns need it.
 *
 * The 64 cap is deliberate: it matches the legacy 64-character limit on
 * owner-supplied words, and it hides the source list's single 190-character entry,
 * which would otherwise appear in the dropdown as a selectable "length". Note the
 * dictionary has no words of length 26 either, so this list has real gaps — which
 * is why `normalizeSettings` snaps a requested length onto it.
 */
export function probeAvailableLengths(
  words: WordLookup,
  maxLength: number = MAX_SELECTABLE_LENGTH,
): number[] {
  const lengths: number[] = [];
  for (let length = 1; length <= maxLength; length++) {
    if (words.countOfLength(DICT_FULL, length) > 0) lengths.push(length);
  }
  return lengths;
}

/**
 * Build the ordered list of answers for a match.
 *
 * Precedence, straight from the legacy: a NON-EMPTY CUSTOM POOL WINS over
 * everything — the selected source, `constantWordLength`, and every length
 * setting are ignored. (The lobby clears the pool when the owner switches to a
 * dictionary source, and `rules.ts` enforces the same thing server-side, so this
 * only bites a hand-crafted intent.)
 *
 * An empty result is a legitimate outcome — `host`/`csv` with no words, or a length
 * with no entries — and `applyIntent` refuses to start the match on it rather than
 * dropping everyone into an instant GameOver.
 */
export function generateRoundQueue(
  settings: SpardleSettings,
  customWordPool: readonly string[],
  availableLengths: readonly number[],
  words: WordLookup,
  rng: Rng,
): string[] {
  // `normalizeSettings` clamps this to [1, 50]; the guard is for a direct caller.
  const requested = settings.totalRounds > 0 ? settings.totalRounds : 1;

  if (customWordPool.length > 0) {
    const pool = [...customWordPool];
    orderCustomPool(pool, settings.wordOrder, rng);
    return pool.slice(0, Math.min(requested, pool.length));
  }

  if (settings.wordSource === "nyt") {
    // Every word in this dictionary is five letters, so the whole-pool `count` /
    // `pick` pair is equivalent to the legacy's `GetWordCount(NytStandard, 5)` —
    // and it does not hard-code the 5 the way `FillFromSingleLength` did.
    const total = words.count(DICT_NYT);
    if (total === 0) return [];
    const take = Math.min(requested, total);
    return collect(pickIndices(settings.wordOrder, total, take, rng), (index) =>
      words.pick(DICT_NYT, index),
    );
  }

  if (settings.wordSource === "full") {
    if (settings.constantWordLength) {
      const length = settings.targetWordLength;
      const total = words.countOfLength(DICT_FULL, length);
      if (total === 0) return [];
      const take = Math.min(requested, total);
      return collect(pickIndices(settings.wordOrder, total, take, rng), (index) =>
        words.pickOfLength(DICT_FULL, length, index),
      );
    }

    return fillFromLengthRange(settings, availableLengths, words, rng, requested);
  }

  // `host` / `csv` with an empty pool: nothing to play.
  return [];
}

/**
 * Sample across every length in `[min, max]`, weighted by how many words each
 * length actually has. Legacy `FillFromLengthRange`.
 *
 * The prefix-sum + binary-search indirection is what makes the draw uniform over
 * WORDS rather than over LENGTHS. Picking a length first and then a word within it
 * would heavily over-represent the sparse long lengths — length 20 has 362 words
 * against length 9's 55,482, but a per-length draw would visit them equally often.
 * It also preserves `list` / `reverse-list` as a meaningful walk over the whole
 * range instead of collapsing to one bucket.
 */
function fillFromLengthRange(
  settings: SpardleSettings,
  availableLengths: readonly number[],
  words: WordLookup,
  rng: Rng,
  requested: number,
): string[] {
  const min = Math.min(settings.minWordLength, settings.maxWordLength);
  const max = Math.max(settings.minWordLength, settings.maxWordLength);

  const lengths = availableLengths.filter((length) => length >= min && length <= max);
  if (lengths.length === 0) return [];

  const cumulative: number[] = new Array<number>(lengths.length);
  let total = 0;
  for (let i = 0; i < lengths.length; i++) {
    total += words.countOfLength(DICT_FULL, lengths[i]);
    cumulative[i] = total;
  }
  if (total === 0) return [];

  const take = Math.min(requested, total);
  return collect(pickIndices(settings.wordOrder, total, take, rng), (flat) => {
    const bucket = lowerBound(cumulative, flat);
    const previous = bucket === 0 ? 0 : cumulative[bucket - 1];
    return words.pickOfLength(DICT_FULL, lengths[bucket], flat - previous);
  });
}

/** Map indices to words, dropping any the dictionary declines to answer. `pick`
 *  returns null rather than throwing for a bad index, so a null here means the
 *  dictionary shifted under us — skip it rather than queueing `"null"`. */
function collect(indices: readonly number[], resolve: (index: number) => string | null): string[] {
  const out: string[] = [];
  for (const index of indices) {
    const word = resolve(index);
    if (word !== null && word.length > 0) out.push(word);
  }
  return out;
}
