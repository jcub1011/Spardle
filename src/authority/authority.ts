/*
 * THE AUTHORITY MODULE — the KnockBox SERVER runs this, sandboxed, one instance
 * per lobby. Bundled to `dist/authority.js` and named by `export/GAME.json`'s
 * `"serverAuthority": "authority.js"`.
 *
 * What that means in practice:
 *   - This is the ONLY place the match state changes. Clients send intents and
 *     render what comes back, so a modified client cannot cheat — and, for this
 *     game specifically, cannot read the answer, because it never holds it.
 *   - The session survives the lobby creator leaving. No browser is the host.
 *   - No DOM, no console, no fetch, no timers, and NO `Date` — the sandbox deletes
 *     it. `kb.now()` is the clock, `kb.log.*` is the log, `kb.words.*` is the
 *     dictionary. (`Math.random` IS available, which is where `rng` comes from.)
 *   - It must bundle to a SINGLE file with no top-level imports; the server
 *     configures no module loader.
 *
 * This file is deliberately thin: it owns the state object and the platform
 * lifecycle, and everything else lives in `src/game/` so it stays testable without
 * a `kb`. Legacy counterpart: the outer shell of `SpardleEngine` +
 * `SpardleState.Execute`.
 */

import { projectSnapshot } from "../game/project";
import {
  applyIntent as applyGameIntent,
  createState,
  handlePlayerJoined,
  handlePlayerLeft,
  setAvailableLengths,
  tick as tickGame,
} from "../game/rules";
import type { SpardleState } from "../game/state";
import type { MatchState, PlayerInfo } from "../game/types";
import { probeAvailableLengths } from "../game/wordQueue";
import type { Authority, AuthorityConfig, Kb } from "./kb";

export function createAuthority(kb: Kb): Authority {
  let state: SpardleState = createState([]);

  /**
   * Joins are open in the lobby and closed the moment a match starts.
   *
   * Stricter than the template's "closed only while Playing": Spardle freezes its
   * participant roster and picks every answer at `start`, so someone joining during
   * `RoundIntro` or `RoundResults` would be in the roster but not in
   * `matchParticipants` — visible, unable to score, and absent from the standings.
   * Closing for the whole match is the honest gate.
   */
  function updateJoinGate(): void {
    kb.setLobbyOpen(state.phase === "Lobby");
  }

  /**
   * Integer in `[0, max)`.
   *
   * `Math.random` is one of the few ambient globals the sandbox leaves in place
   * (unlike `Date`), and the module is server-side, so there is nothing to gain
   * from a seeded generator here — the word queue must be unpredictable to clients,
   * which it is by virtue of never being sent to them.
   */
  const rng = (max: number): number => (max > 0 ? Math.floor(Math.random() * max) : 0);

  return {
    init(players: PlayerInfo[]): void {
      state = createState(players);

      // Probe ONCE. 64 `countOfLength` calls against the shared dictionary, whose
      // result the client cannot compute for itself (it has no `kb.words`) but its
      // lobby length dropdowns need. Doing it per projection would repeat 64 CLR
      // calls per member per broadcast for a value that never changes.
      setAvailableLengths(state, probeAvailableLengths(kb.words));

      updateJoinGate();
      kb.log.info(
        `spardle authority started: ${players.length} player(s), ` +
          `${state.availableLengths.length} dictionary lengths, at ${kb.now()}`,
      );
    },

    applyIntent(fromId: string, action: unknown): MatchState | null {
      const previousPhase = state.phase;
      const changed = applyGameIntent(state, fromId, action, kb.words, kb.now(), rng);

      // `false` means REJECTED: nothing is broadcast and the client re-converges on
      // the next state it receives. Note a refused GUESS returns `true`, because it
      // recorded a `rejection` the author needs to see — the platform gives us no
      // error round-trip, so the toast has to ride the projection.
      if (!changed) return null;

      if (state.phase !== previousPhase) {
        updateJoinGate();
        if (state.phase === "GameOver") {
          kb.log.info(`spardle match finished; winner ${String(state.winnerId)}`);
        }
      }

      // In per-recipient mode this VALUE is discarded — the server re-projects per
      // member — so it only has to be non-null. Projected for the sender anyway so
      // the return type stays honest and a broadcast-mode variant would work.
      return projectSnapshot(state, fromId, kb.now());
    },

    snapshot(forPlayerId: string | null): MatchState {
      return projectSnapshot(state, forPlayerId, kb.now());
    },

    /**
     * Deadline detection. `dtMs` is ignored on purpose: ticks are coalesced and
     * dropped under load, so accumulating deltas would drift, while comparing
     * `kb.now()` against an absolute `phaseExpiresAt` cannot.
     *
     * Returns `null` on the overwhelming majority of ticks, and that matters: in
     * per-recipient mode a non-null return costs one `snapshot()` invocation and
     * one frame PER MEMBER.
     */
    tick(_dtMs: number): MatchState | null {
      const previousPhase = state.phase;
      const now = kb.now();
      if (!tickGame(state, now)) return null;
      if (state.phase !== previousPhase) {
        updateJoinGate();
        if (state.phase === "GameOver") {
          kb.log.info(`spardle match finished; winner ${String(state.winnerId)}`);
        }
      }
      return projectSnapshot(state, null, now);
    },

    onPlayerJoined(player: PlayerInfo): null {
      handlePlayerJoined(state, player);
      updateJoinGate();
      return null; // the server re-broadcasts state after every roster change
    },

    onPlayerLeft(playerId: string): null {
      const { newOwnerId } = handlePlayerLeft(state, playerId, kb.now());

      // OWNER SUCCESSION. The owner holds the lobby powers (kick, open/close) and
      // in this game also the legacy "host" role — start, settings, return to
      // lobby. The platform ships the primitive and the policy is ours: promote the
      // longest-standing remaining member. `handlePlayerLeft` has already moved our
      // own `ownerId`; this tells the platform so `isOwner` matches on the clients.
      if (newOwnerId !== null) {
        kb.setOwner(newOwnerId);
        kb.log.info(`spardle owner left; promoted ${newOwnerId}`);
      }

      updateJoinGate();
      return null;
    },
  };
}

/**
 * Per-recipient projections, because this is a hidden-information game: every
 * client must see its own board with letters and everyone else's without, and none
 * of them may see the answer or the queue of future answers.
 *
 * `tickHz: 2` is all the game needs — the only thing `tick` does is notice that a
 * round-intro, round-timer or results deadline has passed, and half a second of
 * granularity is invisible against a 3-minute round. The platform clamps to 20, but
 * a high rate is actively expensive here: every tick that returns non-null fans out
 * to one projection and one frame per member.
 */
export const config: AuthorityConfig = { perRecipient: true, tickHz: 2 };
