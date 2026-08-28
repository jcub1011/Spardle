/*
 * The client's replica of the projected state.
 *
 * In `perRecipient` mode `KBAuthority` owns the rendered object itself
 * (`currentView`) and calls NONE of the model's methods — so unlike the template's
 * broadcast-mode `MatchView`, this class exists only to supply
 * `DEFAULT_MATCH_STATE` for the window before the first snapshot arrives, and to
 * satisfy the model parameter `KBAuthority`'s constructor still requires.
 *
 * There is deliberately no mutator. Changing shared state means sending an intent
 * and waiting for the authority to publish the result; `currentView` is also
 * deep-frozen under the local testing plugin, so a stray write throws rather than
 * silently diverging from the server.
 */

import { DEFAULT_SETTINGS } from "./settings";
import type { MatchState } from "./types";

/**
 * What the UI renders before the authority's first snapshot lands.
 *
 * `phase: "Lobby"` and an empty roster, so the first paint is the lobby's "waiting
 * for players" state rather than a flash of an empty game board.
 */
export const DEFAULT_MATCH_STATE: MatchState = {
  phase: "Lobby",
  currentRound: 0,
  totalRounds: DEFAULT_SETTINGS.totalRounds,
  serverNow: 0,
  phaseExpiresAt: null,
  roundStartedAt: null,
  settings: { ...DEFAULT_SETTINGS },
  availableLengths: [],
  customWordPoolCount: 0,
  wordLength: DEFAULT_SETTINGS.targetWordLength,
  maxGuesses: 6,
  answer: null,
  you: null,
  isObserver: false,
  opponents: [],
  lastRoundOutcomes: null,
  standings: [],
  winnerId: null,
};

export class MatchView {
  private _state: MatchState = DEFAULT_MATCH_STATE;

  /** The latest state the authority published. Treat it as read-only. */
  get state(): Readonly<MatchState> {
    return this._state;
  }

  /**
   * Full state, on join / reconnect. Unused in per-recipient mode — `KBAuthority`
   * keeps the adopted snapshot in `currentView` instead — but implemented so the
   * class is a valid `KBModel` and so a broadcast-mode variant of this game would
   * work without changes here.
   */
  applySnapshot(state: MatchState): void {
    this._state = state;
  }
}
