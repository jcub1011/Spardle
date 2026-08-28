/*
 * Root application shell. A pure VIEW over the replicated projection: it renders
 * what the authority published and turns input into intents. It never computes game
 * state — that lives in src/authority/, which the server runs.
 *
 * Three jobs live here rather than in a view, because all three span phases:
 *
 *  1. THE PHASE ROUTER. One element per phase, chosen from `state.phase`.
 *  2. KEYBOARD INPUT. The physical keyboard and the on-screen one write to ONE
 *     draft buffer, so a player can mix them mid-word.
 *  3. THE PRESENTATION LOOP. `state-changed` fires on snapshots, never per frame,
 *     so every countdown has to be advanced here from `phaseExpiresAt` — an
 *     absolute deadline on the SERVER clock — corrected by the controller's
 *     measured offset.
 */

import { html, nothing, type TemplateResult } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import type { KBPlayer } from "../../../addons/knockbox/knockbox-phaser";
import { MAX_WORD_LENGTH } from "../../game/types";
import type { Intent } from "../../game/types";
import { preValidateGuess } from "../../game/validate";
import { DEFAULT_MATCH_STATE } from "../../game/view";
import { createLogger } from "../../log";
import type { GameController, ReplicatedState } from "../../net/controller";
import type { LaunchMode } from "../../net/launch";
import { COLORS } from "../../theme";
import { fx } from "../fx/fx";
import { SpardleElement } from "./SpardleElement";
import type { SpToast } from "../components/sp-toast";
import "../components/sp-toast";
import "../views/sp-game-over";
import "../views/sp-lobby";
import "../views/sp-observer";
import "../views/sp-playing";
import "../views/sp-round-intro";
import "../views/sp-round-results";
import type { SpPlaying } from "../views/sp-playing";

const log = createLogger("app");

/** Largest dt we feed the presentation loop (guards tab-backgrounding spikes). */
const MAX_DT = 1 / 20;

/** localStorage key for the per-client high-contrast preference. The legacy key. */
const HC_KEY = "spardle:hc";

@customElement("spardle-app")
export class SpardleApp extends SpardleElement {
  /** Set by main.ts before the element does anything meaningful. */
  launchMode: LaunchMode = "solo";

  private controller?: GameController;
  private rafId = 0;
  private lastTs = 0;

  @state() private match: ReplicatedState = DEFAULT_MATCH_STATE as ReplicatedState;
  @state() private players: readonly KBPlayer[] = [];
  @state() private ownerId: string | null = null;
  @state() private isOwner = false;
  @state() private highContrast = false;
  /** The word being typed. Local per-keystroke input — never sent until Enter. */
  @state() private draft = "";
  /**
   * `Date.now()` mapped onto the server's clock, refreshed every frame.
   *
   * Held in reactive state so the countdown components re-render on the rAF loop.
   * Every deadline in the projection is a server timestamp, so comparing it against
   * a raw local clock would be wrong by the skew between the two.
   */
  @state() private serverNow = 0;

  /** Rejection sequence already toasted, so the same message can fire twice. */
  private lastRejectionSeq = 0;
  private lastSolvedRound = 0;
  private lastPhase: ReplicatedState["phase"] = "Lobby";
  private playLogged = false;

  @query("sp-toast") private toast?: SpToast;
  @query("sp-playing") private playing?: SpPlaying;

  /** Attach the controller main.ts built. Safe to call once. */
  attach(controller: GameController): void {
    this.controller = controller;
    this.match = controller.state;
    this.isOwner = controller.isOwner;
    this.players = controller.players;
    this.highContrast = readHighContrast();
    applyHighContrast(this.highContrast);

    this.listen(controller.events, "changed", ({ state }) => {
      this.onStateChanged(state);
    });
    this.listen(controller.events, "roster", ({ players, ownerId, isOwner }) => {
      this.players = players;
      this.ownerId = ownerId;
      this.isOwner = isOwner;
    });

    window.addEventListener("keydown", this.onKeyDown);
    this.lastTs = performance.now();
    this.rafId = requestAnimationFrame(this.frame);
    log.info(`controller attached (launch=${this.launchMode})`);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("keydown", this.onKeyDown);
    cancelAnimationFrame(this.rafId);
    this.controller?.destroy();
  }

  // ── State reactions ────────────────────────────────────────────────────

  private onStateChanged(state: ReplicatedState): void {
    const previous = this.match;
    this.match = state;

    // A new round (or a new phase) clears the draft, matching the legacy, which
    // reset `_currentGuess` on every phase change.
    if (state.currentRound !== previous.currentRound || state.phase !== previous.phase) {
      this.draft = "";
    }

    this.reactToRejection(state);
    this.reactToProgress(state, previous);
    this.recordPlayLog(state);
    this.lastPhase = state.phase;
  }

  /**
   * Toast a refused guess.
   *
   * Keyed on the monotonic `seq` rather than on the message, so guessing the same
   * non-word twice toasts twice. This is the whole reason the authority accepts a
   * refused guess as a state change — the platform gives `applyIntent` no error
   * round-trip, so the message has to ride the projection.
   */
  private reactToRejection(state: ReplicatedState): void {
    const rejection = state.you?.rejection ?? null;
    if (rejection === null || rejection.seq <= this.lastRejectionSeq) return;
    this.lastRejectionSeq = rejection.seq;
    this.toast?.show(rejection.message, "danger");
    this.playing?.shakeRow();
    fx.shake(0.5);
  }

  /** Celebrate things we OBSERVED happening, not our own click: under server
   *  authority a click may be rejected and never happen at all. */
  private reactToProgress(state: ReplicatedState, previous: ReplicatedState): void {
    const you = state.you;
    const solvedNow = you?.hasFinishedRound === true && you.dnf === false;
    const wasSolved = previous.you?.hasFinishedRound === true && previous.you.dnf === false;

    if (solvedNow && !wasSolved && state.currentRound !== this.lastSolvedRound) {
      this.lastSolvedRound = state.currentRound;
      const rect = this.getBoundingClientRect();
      fx.burstAt([rect.left + rect.width / 2, rect.top + rect.height * 0.4], 0.85, COLORS.mint);
    }

    if (state.phase === "GameOver" && this.lastPhase !== "GameOver") {
      const won = state.winnerId !== null && state.winnerId === this.controller?.playerId;
      if (won) fx.confetti();
      else fx.shake(0.5);
    }
  }

  /**
   * One Play Log entry per finished match, on the player's KnockBox home page.
   * Ported from `SpardlePlayLogMetadata.Build`.
   */
  private recordPlayLog(state: ReplicatedState): void {
    if (state.phase !== "GameOver" || this.playLogged) return;
    this.playLogged = true;

    const me = this.controller?.playerId ?? "";
    const index = state.standings.findIndex((entry) => entry.id === me);
    const metadata: Record<string, unknown> = {
      "Rounds Played": state.currentRound,
      Players: state.standings.length,
    };
    if (index >= 0) {
      const mine = state.standings[index];
      metadata["My Score"] = mine.totalScore;
      metadata["Rounds Won"] = mine.roundsWon;
      metadata.Placement = `${index + 1} / ${state.standings.length}`;
    }
    this.controller?.logPlay(metadata);
  }

  // ── Input ──────────────────────────────────────────────────────────────

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    // Never steal a shortcut, and never swallow typing in the settings drawer.
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (
      target !== null &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable)
    ) {
      return;
    }

    let key: string;
    if (event.key === "Enter") key = "ENTER";
    else if (event.key === "Backspace") key = "BACKSPACE";
    else if (/^[a-zA-Z]$/.test(event.key)) key = event.key.toLowerCase();
    else return;

    event.preventDefault();
    this.handleKey(key);
  };

  /** Shared by the physical keyboard and `sp-keyboard`. */
  private handleKey(key: string): void {
    const state = this.match;
    if (state.phase !== "Playing") return;
    if (state.you === null || state.you.hasFinishedRound) return;

    if (key === "BACKSPACE") {
      if (this.draft.length > 0) this.draft = this.draft.slice(0, -1);
      return;
    }

    if (key === "ENTER") {
      this.submit();
      return;
    }

    // The word length is the grid width, but never let a hostile projection push
    // the buffer past the longest word the game allows.
    const limit = Math.min(state.wordLength, MAX_WORD_LENGTH);
    if (this.draft.length < limit) this.draft += key;
  }

  private submit(): void {
    const state = this.match;
    if (state.you === null) return;

    // PRE-VALIDATE the two checks a client can make for itself: length, and hard
    // mode against its own last guess. Both are re-run by the authority, so this
    // only buys an instant toast and saves an intent — it is not a trust boundary.
    const guesses = state.you.guesses;
    const last = guesses.length > 0 ? guesses[guesses.length - 1] : null;
    const check = preValidateGuess(
      state.wordLength,
      last === null ? null : { word: last.word, row: last.row, isCorrect: last.isCorrect },
      this.draft,
      state.settings,
    );

    if (!check.ok) {
      // The legacy phrased the length failure as "NEEDS n LETTERS" client-side,
      // which reads better than the authority's wording for the common case.
      const message =
        this.draft.length !== state.wordLength
          ? `Needs ${state.wordLength} letters`
          : check.message;
      this.toast?.show(message, "warn");
      this.playing?.shakeRow();
      return;
    }

    this.send({ kind: "guess", word: this.draft });
    // Cleared optimistically. If the authority refuses the word, the rejection
    // toast explains why — retyping is cheaper than leaving a stale word in place
    // that looks submitted.
    this.draft = "";
  }

  private send(intent: Intent): void {
    this.controller?.sendIntent(intent);
  }

  private toggleHighContrast(): void {
    this.highContrast = !this.highContrast;
    applyHighContrast(this.highContrast);
    try {
      window.localStorage.setItem(HC_KEY, this.highContrast ? "1" : "0");
    } catch {
      // Private mode. The toggle still works for this session.
    }
  }

  // ── The presentation loop ──────────────────────────────────────────────

  /*
   * Does NOT advance the simulation — the server owns the sim clock (the authority
   * exports `tick`). This exists so every countdown in the UI moves smoothly
   * between the sparse snapshots that carry the deadline.
   */
  private readonly frame = (ts: number): void => {
    const dt = Math.min((ts - this.lastTs) / 1000, MAX_DT);
    this.lastTs = ts;
    this.advancePresentation(dt);
    this.rafId = requestAnimationFrame(this.frame);
  };

  private advancePresentation(_dt: number): void {
    // Only phases with a live deadline need per-frame updates; re-rendering the
    // lobby 60 times a second for nothing would be wasteful.
    if (this.match.phaseExpiresAt === null) return;
    this.serverNow = Date.now() + (this.controller?.clockOffset ?? 0);
  }

  // ── Render ─────────────────────────────────────────────────────────────

  override render(): TemplateResult {
    return html`
      <div class="spd-page">
        ${this.renderHeader()}
        <div class="spd-stage">${this.renderPhase()}</div>
        <sp-toast></sp-toast>
      </div>
    `;
  }

  private renderHeader(): TemplateResult {
    // No round counter here: the play bar and the observer bar each carry their own,
    // right next to the timer, which is where the legacy put it. Repeating it in the
    // header just showed the same numbers twice.
    return html`
      <header class="spd-header">
        <div class="spd-wordmark">
          <span class="spar">SPAR</span><span class="dash">–</span><span class="dle">DLE</span>
        </div>
        <div class="spd-header-center">
          ${
            this.match.isObserver
              ? html`<span class="spd-chip spd-chip-warn">Shared display</span>`
              : nothing
          }
        </div>
        <div class="spd-header-right">
          <button
            class=${`spd-hc-toggle ${this.highContrast ? "is-on" : ""}`}
            title="High-contrast tile colours"
            aria-pressed=${this.highContrast ? "true" : "false"}
            @click=${() => this.toggleHighContrast()}
          >
            <i class="dot" aria-hidden="true"></i> HC
          </button>
        </div>
      </header>
    `;
  }

  private renderPhase(): TemplateResult {
    const state = this.match;
    const me = this.controller?.playerId ?? "";

    switch (state.phase) {
      case "Lobby":
        return html`<sp-lobby
          .state=${state}
          .players=${this.players}
          .me=${me}
          .ownerId=${this.ownerId}
          .isOwner=${this.isOwner}
          @sp-intent=${this.onIntent}
        ></sp-lobby>`;

      case "RoundIntro":
        return html`<sp-round-intro .state=${state} .serverNow=${this.serverNow}></sp-round-intro>`;

      case "Playing":
        return state.isObserver
          ? html`<sp-observer .state=${state} .serverNow=${this.serverNow}></sp-observer>`
          : html`<sp-playing
              .state=${state}
              .serverNow=${this.serverNow}
              .me=${me}
              .draft=${this.draft}
              @sp-intent=${this.onIntent}
              @sp-key=${this.onVirtualKey}
            ></sp-playing>`;

      case "RoundResults":
        return html`<sp-round-results
          .state=${state}
          .serverNow=${this.serverNow}
          .me=${me}
        ></sp-round-results>`;

      case "GameOver":
        return html`<sp-game-over
          .state=${state}
          .me=${me}
          .isOwner=${this.isOwner}
          @sp-intent=${this.onIntent}
        ></sp-game-over>`;
    }
  }

  private readonly onIntent = (event: Event): void => {
    this.send((event as CustomEvent<Intent>).detail);
  };

  private readonly onVirtualKey = (event: Event): void => {
    this.handleKey((event as CustomEvent<string>).detail);
  };
}

/** Read the per-client high-contrast preference. Never shared state: one player
 *  switching palettes must not repaint anyone else's board. */
function readHighContrast(): boolean {
  try {
    return window.localStorage.getItem(HC_KEY) === "1";
  } catch {
    return false;
  }
}

/** The token swap lives on <html> so it reaches the whole light-DOM tree. */
function applyHighContrast(on: boolean): void {
  document.documentElement.classList.toggle("spd-hc", on);
}

declare global {
  interface HTMLElementTagNameMap {
    "spardle-app": SpardleApp;
  }
}
