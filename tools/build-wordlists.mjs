/*
 * Generates the two Spardle dictionaries that GAME.json declares as `authorityWords`:
 *
 *   public/assets/words-nyt.txt   the NYT Wordle answer list (2,315 five-letter words)
 *   public/assets/words-full.txt  ny-dictionary UNION full-dictionary (~386k words, ~4.4 MB)
 *
 * WHY THE UNION, AND WHY EXACTLY TWO FILES.
 * The legacy C# `WordListService` builds `WordPoolMode.FullDictionary` as
 * `full-dictionary.csv` UNION `ny-dictionary.csv` ("Full pool must include every NY word
 * too") and answers `IsValidWord(w)` from THAT pool. Porting the union into a single `full`
 * dictionary therefore makes `kb.words.has("full", w)` exactly equivalent to the C#
 * `IsValidWord(w)` AND to `IsInPool(FullDictionary, w)` — one lookup covers both, so
 * `validate.ts` never needs a second query. `nyt` stays separate because it is both a word
 * SOURCE (`wordPoolMode: "nyt"`) and the pool `IsInPool(NytStandard, ...)` checks when the
 * host turns dictionary fallback off.
 *
 * `reduced-dictionary.csv` (Google-10k, `WordPoolMode.ReducedDictionary`) is deliberately
 * NOT ported: `SpardleEngine` never references it.
 *
 * NOT WIRED INTO `npm run build`. It reads the legacy C# repo, which a clean checkout of
 * this game does not have, so the outputs are committed instead. Re-run it by hand only
 * when the source lists change.
 *
 *   node tools/build-wordlists.mjs [--source <KnockBox.WordService/Data dir>] [--check]
 *
 *   --check  Verify the committed assets match what this script would emit; exit 1 if they
 *            drifted. Writes nothing. Run it alongside `npm test`.
 *
 * NORMALISATION mirrors what the platform's own loader does at discovery time
 * (KnockBox.Server/Games/Words/WordPool.cs): trim each line, drop blanks, drop anything
 * non-ASCII, dedupe, sort. Doing it here rather than leaving it to the server means the
 * committed file is exactly what gets indexed, so `kb.words.pick(key, i)` is reproducible
 * and reviewable — and identical under the local `knockbox-local.js` emulation, which
 * orders the same way (length bucket ascending, then ordinal within a length).
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");

/** The legacy word-service data directory. Overridable with --source for a moved checkout. */
const DEFAULT_SOURCE = path.resolve(repo, "../../KnockBox/host/KnockBox.WordService/Data");

const OUT_DIR = path.resolve(repo, "public/assets");
const OUT_NYT = path.join(OUT_DIR, "words-nyt.txt");
const OUT_FULL = path.join(OUT_DIR, "words-full.txt");

/**
 * The server refuses a dictionary above this at discovery and SKIPS THE WHOLE GAME with only
 * a log warning, so fail loudly here instead.
 * Mirrors AuthorityOptions.DefaultMaxWordFileBytes / pack-game's AUTHORITY_MAX_WORD_FILE_BYTES.
 */
const MAX_WORD_FILE_BYTES = 33_554_432;

/**
 * Read a legacy `*.csv` word list. Despite the extension these are plain newline-delimited
 * word lists with no delimiters and no header — the C# loader does `File.ReadLines` + `Trim`
 * and nothing else, so splitting on commas here would corrupt any word containing one.
 */
function readWords(file) {
  return readFileSync(file, "utf8")
    .replace(/^\uFEFF/, "") // a leading BOM would ride along on the first word
    .split(/\r?\n/)
    .map((w) => w.trim())
    .filter((w) => w.length > 0);
}

/** Pure ASCII? The platform's WordPool silently drops anything else, so drop it here too and
 *  report the count rather than shipping lines that could never be matched. */
function isAscii(word) {
  for (let i = 0; i < word.length; i++) {
    if (word.charCodeAt(i) > 127) return false;
  }
  return true;
}

/**
 * Trim -> lowercase -> ASCII-only -> dedupe -> sort.
 *
 * Sorted by (length, ordinal) rather than plain ordinal so the FILE ORDER matches the
 * indexing order `kb.words.pick` / `pickOfLength` expose ("length bucket ascending, ordinal
 * within a length"). A diff of this file is then directly readable as the index space the
 * `list` / `reverse-list` word-order modes walk.
 */
function normalize(words) {
  const stats = { read: words.length, nonAscii: 0, duplicate: 0 };
  const kept = new Set();
  for (const raw of words) {
    const w = raw.toLowerCase();
    if (!isAscii(w)) {
      stats.nonAscii++;
      continue;
    }
    if (kept.has(w)) {
      stats.duplicate++;
      continue;
    }
    kept.add(w);
  }
  const sorted = [...kept].sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
  return { words: sorted, stats };
}

/** One word per line, trailing newline. */
function serialize(words) {
  return words.join("\n") + "\n";
}

/** Sorted `length:count` histogram — the numbers the lobby length dropdown will offer. */
function lengthHistogram(words) {
  const byLength = new Map();
  for (const w of words) byLength.set(w.length, (byLength.get(w.length) ?? 0) + 1);
  return [...byLength.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([l, c]) => `${l}:${c}`)
    .join(" ");
}

const args = process.argv.slice(2);
const checkOnly = args.includes("--check");
const sourceArg = args.indexOf("--source");
const sourceDir = sourceArg >= 0 ? path.resolve(args[sourceArg + 1]) : DEFAULT_SOURCE;

let nyRaw;
let fullRaw;
try {
  nyRaw = readWords(path.join(sourceDir, "ny-dictionary.csv"));
  fullRaw = readWords(path.join(sourceDir, "full-dictionary.csv"));
} catch (err) {
  console.error(`Cannot read the legacy word lists from ${sourceDir}`);
  console.error(String(err.message ?? err));
  console.error("Pass --source <path to KnockBox.WordService/Data> if the checkout moved.");
  process.exit(1);
}

const nyt = normalize(nyRaw);
// The union, in the order the C# service concatenates them (`fullWords.Concat(nyWords)`).
// `normalize` dedupes, so the concat order only decides which duplicate survives — and both
// sides are lowercased first, so the survivor is identical either way.
const full = normalize([...fullRaw, ...nyRaw]);

console.log(`source ${sourceDir}`);
console.log(`  ny-dictionary.csv    ${nyRaw.length} lines`);
console.log(`  full-dictionary.csv  ${fullRaw.length} lines`);
console.log("");
console.log(
  `words-nyt.txt   ${nyt.words.length} words ` +
    `(-${nyt.stats.nonAscii} non-ascii, -${nyt.stats.duplicate} dupes)`,
);
console.log(`                lengths ${lengthHistogram(nyt.words)}`);
console.log(
  `words-full.txt  ${full.words.length} words ` +
    `(-${full.stats.nonAscii} non-ascii, -${full.stats.duplicate} dupes incl. the ny overlap)`,
);
console.log(`                lengths ${lengthHistogram(full.words)}`);

const outputs = [
  [OUT_NYT, serialize(nyt.words)],
  [OUT_FULL, serialize(full.words)],
];

for (const [file, text] of outputs) {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > MAX_WORD_FILE_BYTES) {
    console.error(`\nFAIL ${path.basename(file)} is ${bytes} bytes (max ${MAX_WORD_FILE_BYTES}).`);
    process.exit(1);
  }
}

if (checkOnly) {
  let drifted = false;
  for (const [file, text] of outputs) {
    let current = null;
    try {
      current = readFileSync(file, "utf8");
    } catch {
      console.error(`\nFAIL ${path.relative(repo, file)} does not exist — run without --check.`);
      process.exit(1);
    }
    if (current !== text) {
      console.error(`\nFAIL ${path.relative(repo, file)} is stale — re-run without --check.`);
      drifted = true;
    }
  }
  if (drifted) process.exit(1);
  console.log("\nOK both dictionaries are up to date.");
} else {
  mkdirSync(OUT_DIR, { recursive: true });
  for (const [file, text] of outputs) {
    writeFileSync(file, text, "utf8");
    console.log(`\nwrote ${path.relative(repo, file)} (${Buffer.byteLength(text, "utf8")} bytes)`);
  }
}
