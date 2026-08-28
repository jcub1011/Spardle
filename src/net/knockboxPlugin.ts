/*
 * Builds the Phaser global-plugin config for the launch mode, and — for the two
 * server-less modes — wires this game's REAL authority module in as a virtual
 * server actor.
 *
 * That last part is the point of this file. `solo` and `local-tab` both run
 * `createAuthority` locally through the addon's emulation, so every peer gets
 * `ready` with `isHost:false` / `authority:'server'` and every frame takes the
 * byte-identical path it will take against the real server. There is no
 * "single-player code path" that can rot — and the emulation's fidelity checks
 * (strict-JSON boundary, poisoned `Date`) catch sandbox violations during
 * `npm run dev` instead of after deployment.
 *
 * ── The addons are UMD ──
 * The build runs them through CommonJS interop, so each module's api is the
 * DEFAULT export and nothing is attached to globalThis. A raw <script> load hits
 * the global branch instead, so we fall back to the globals for that case.
 * `./phaserGlobal` must be imported FIRST so globalThis.Phaser is set before the
 * UMD factories evaluate (they read it, and only build the plugin classes if it's
 * there).
 */

import "./phaserGlobal";
// Importing kb-core also guarantees it is bundled and evaluated before the plugin
// module, whose factory requires it.
import KnockBoxCore from "../../addons/knockbox/kb-core.js";
import KnockBoxPluginImport from "../../addons/knockbox/knockbox-plugin.js";
import KnockBoxLocalImport from "../../addons/knockbox/knockbox-local.js";
/*
 * THIS PULLS THE AUTHORITY MODULE INTO THE CLIENT BUNDLE, AND THAT IS CORRECT HERE.
 *
 * The template warns against it for hidden-information games, and Spardle certainly
 * is one — but the warning is about a module that CONTAINS a secret (a hard-coded
 * answer list, a role table). Spardle's answer is drawn at run time from
 * `kb.words`, which only the server has, and in `platform` mode the client's copy
 * of `createAuthority` is never invoked: the real server runs its own. So shipping
 * the RULES to the client costs nothing — they are the same rules a player could
 * read off the screen.
 *
 * Solo and local-tab need the static import, because there is no server and the
 * emulated authority actor has to come from somewhere. In those modes the answer is
 * necessarily in the browser's memory; that is a property of testing without a
 * server, not of this import.
 *
 * The URL form (`authority: "./authority.js"`) would be the alternative, and it is
 * the right call for a game whose module embeds the secret. It costs a hand-built
 * dev copy under `public/` and a fetch at start-up, for no benefit here.
 */
import { config as authorityConfig, createAuthority } from "../authority/authority";
import type { KnockBoxLocalOptions } from "../../addons/knockbox/knockbox-phaser";
import type { LaunchMode } from "./launch";

interface KnockBoxGlobals {
  KnockBoxPlugin?: unknown;
  KnockBoxLocalPlugin?: unknown;
  KnockBoxCore?: unknown;
}

const g = globalThis as unknown as KnockBoxGlobals;
// Belt-and-suspenders: make kb-core reachable via the global the UMD factories read
// on the script-tag path (harmless when the import already wired it via require()).
g.KnockBoxCore ??= (KnockBoxCore as unknown) ?? g.KnockBoxCore;

/** The real WebSocket plugin — from the module export, or the global on a script load. */
const RealPlugin: unknown = (KnockBoxPluginImport as unknown) ?? g.KnockBoxPlugin;
/** The no-server plugin. Null unless Phaser was loaded first — it subclasses BasePlugin. */
const LocalPlugin: unknown = KnockBoxLocalImport?.KnockBoxLocalPlugin ?? g.KnockBoxLocalPlugin;

/** Phaser global-plugin config for the launch mode, or null if the class is missing. */
export function knockboxPluginConfig(mode: LaunchMode): Record<string, unknown> | null {
  if (mode === "platform") {
    // The KnockBox server loads and runs authority.js itself, one instance per
    // lobby. The client passes nothing extra — `sendToHost` already routes to it.
    return RealPlugin
      ? { key: "KnockBox", plugin: RealPlugin, start: true, mapping: "knockbox" }
      : null;
  }

  // solo and local-tab: emulate the server actor in-process with the real module,
  // backed by the same two dictionaries GAME.json declares as `authorityWords`.
  //
  // BOTH KEYS MUST APPEAR HERE. The module queries `nyt` and `full` independently —
  // `nyt` is a word source and the pool checked when dictionary fallback is off,
  // `full` is every validity check — so omitting one gives an empty pool locally and
  // a working one on the real server, which is the worst possible way to find out.
  //
  // The URLs are the CLIENT-SERVED copies under `public/assets/`, which is where
  // Vite puts them; the manifest points the server at the same paths inside the
  // build. On the real platform those paths are 404ed for clients by
  // `GameOriginAssetGate` — which is fine, because only these two server-less modes
  // ever fetch them.
  const data: KnockBoxLocalOptions = {
    mode: mode === "local-tab" ? "tab" : "solo",
    authority: createAuthority,
    authorityConfig,
    words: {
      nyt: { url: "assets/words-nyt.txt", caseInsensitive: true },
      full: { url: "assets/words-full.txt", caseInsensitive: true },
    },
  };
  return LocalPlugin
    ? { key: "KnockBox", plugin: LocalPlugin, start: true, mapping: "knockbox", data }
    : null;
}
