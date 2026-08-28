/*
 * The seam between gameplay and transport. The Lit UI talks only to a
 * GameController; it never touches the network or the replicated state directly.
 *
 * Under server authority this seam is deliberately ASYMMETRIC, and that asymmetry
 * is the whole model:
 *
 *   reading   is local and synchronous — `state` is the last projection the
 *             authority published for THIS player.
 *   writing   is a request, not a call — `sendIntent` posts to the server and
 *             returns nothing. The authority may reject it silently (it returns
 *             null and broadcasts nothing), so there is no result to hand back.
 *             The UI finds out what happened by re-rendering on `changed`.
 *
 * Spardle's one qualification to "rejected silently": a refused GUESS is not
 * silent. It is accepted as a state change that records `you.rejection`, because
 * the legacy showed the player a specific toast ("NOT A VALID WORD", "HARD MODE: E
 * MUST BE AT POSITION 3") and the platform offers no error round-trip to carry it.
 */

import type { DeepReadonly, KBPlayer } from "../../addons/knockbox/knockbox-phaser";
import type { Emitter } from "../game/emitter";
import type { Intent, MatchState } from "../game/types";

/**
 * The replicated projection, as the UI sees it.
 *
 * `DeepReadonly` rather than `Readonly` because `KBAuthority` owns this object in
 * per-recipient mode and DEEP-FREEZES it under the local testing plugin — so a
 * stray `state.opponents.push(...)` would throw at runtime in dev and silently
 * diverge from the server in production. Typing it this way turns both into a
 * compile error instead.
 */
export type ReplicatedState = DeepReadonly<MatchState>;

export interface ControllerEvents {
  /** The authority published a new projection — re-render. */
  changed: { state: ReplicatedState };
  /** The roster or the lobby owner changed. */
  roster: { players: readonly KBPlayer[]; ownerId: string | null; isOwner: boolean };
}

export interface GameController {
  /** The latest projection for this player. Read-only: mutating it would either
   *  throw (dev) or be overwritten by the next snapshot (production). */
  readonly state: ReplicatedState;
  readonly events: Emitter<ControllerEvents>;
  /** The local player's id ("" until the transport is ready). */
  readonly playerId: string;
  /** Whether the local player holds the lobby powers. Never `isHost` — that is
   *  false for everyone in server-authority mode, the lobby creator included. */
  readonly isOwner: boolean;
  /** The live lobby roster from the transport. Used by the lobby's challenger
   *  chips, which must list everyone before a match freezes its participants. */
  readonly players: readonly KBPlayer[];

  /**
   * Estimated `serverNow - Date.now()`, in ms.
   *
   * Every deadline in the projection is on the SERVER clock, so a countdown
   * rendered against a raw `Date.now()` is wrong by the skew between the two — and
   * a phone with a badly-set clock can be minutes out. Add this to the local clock
   * before comparing against `phaseExpiresAt`.
   */
  readonly clockOffset: number;

  /** Ask the authority to do something. Fire-and-forget; may be rejected. */
  sendIntent(intent: Intent): void;
  /** Owner-only: open or close the lobby to new joins. Ignored for non-owners. */
  setLobbyOpen(open: boolean): void;
  /** Record a Play Log entry on the player's KnockBox home page. */
  logPlay(metadata: Record<string, unknown>): void;
  destroy(): void;
}
