/*
 * The playing screen. Ported from `Pages/SpardlePlayingPhase.razor`.
 *
 * Board in the middle, LEADERS to the right, keyboard at the bottom, a top bar with
 * the round counter, timer and GIVE UP. On a narrow screen the panel drops below the
 * board rather than squeezing the grid.
 *
 * The draft word lives HERE and not in the projection: it is per-keystroke local
 * input, and round-tripping it through the authority would be both pointless and
 * far over the intent rate limit.
 */

import { html, nothing, type TemplateResult } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import type { Intent } from "../../game/types";
import { preValidateGuess } from "../../game/validate";
import type { ReplicatedState } from "../../net/controller";
import { SpardleElement } from "../app/SpardleElement";
import { LEGACY_BAR_MIN_LENGTH } from "../components/sp-legacy-bar";
import type { SpGrid } from "../components/sp-grid";
import "../components/sp-grid";
import "../components/sp-keyboard";
import "../components/sp-leaders";
import "../components/sp-legacy-bar";
import "../components/sp-timer";

/** How long GIVE UP stays armed before disarming itself. The legacy window. */
const GIVE_UP_ARM_MS = 5000;

/** How long the SPAR! curtain covers the board at the start of rounds 2+. Matches
 *  the `spd-spar-flash` / `spd-spar-scrim` duration. */
const CURTAIN_MS = 820;

@customElement("sp-playing")
export class SpPlaying extends SpardleElement {
  @property({ attribute: false }) state!: ReplicatedState;
  @property({ type: Number }) serverNow = 0;
  @property({ type: String }) me = "";
  /** The word being typed. Owned by the app shell, which also owns key handling,
   *  so the physical keyboard and the on-screen one share one buffer. */
  @property({ type: String }) draft = "";

  @state() private giveUpArmed = false;
  /** Non-null while the between-rounds curtain is up. */
  @state() private curtainRound: number | null = null;

  private armTimer = 0;
  private curtainTimer = 0;
  private lastRound = 0;

  @query("sp-grid") private grid?: SpGrid;

  /** Shake the current row. Called by the app shell when a guess is refused. */
  shakeRow(): void {
    this.grid?.shake();
  }

  override willUpdate(changed: Map<string, unknown>): void {
    if (!changed.has("state")) return;
    const round = this.state.currentRound;
    // Rounds 2+ arrive without a RoundIntro, so flash the curtain to mark the
    // transition. Round 1 already had a full intro screen — a curtain on top of it
    // would just hide the board twice.
    if (round > this.lastRound) {
      if (this.lastRound > 0) this.showCurtain(round);
      this.lastRound = round;
      this.giveUpArmed = false;
      window.clearTimeout(this.armTimer);
    }
  }

  private showCurtain(round: number): void {
    window.clearTimeout(this.curtainTimer);
    this.curtainRound = round;
    this.curtainTimer = window.setTimeout(() => {
      this.curtainRound = null;
    }, CURTAIN_MS);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.clearTimeout(this.armTimer);
    window.clearTimeout(this.curtainTimer);
  }

  private emit(intent: Intent): void {
    this.dispatchEvent(
      new CustomEvent<Intent>("sp-intent", { detail: intent, bubbles: true, composed: true }),
    );
  }

  /** Two-tap confirm, so a mis-tap cannot forfeit the round. */
  private onGiveUp(): void {
    if (!this.giveUpArmed) {
      this.giveUpArmed = true;
      window.clearTimeout(this.armTimer);
      this.armTimer = window.setTimeout(() => {
        this.giveUpArmed = false;
      }, GIVE_UP_ARM_MS);
      return;
    }
    window.clearTimeout(this.armTimer);
    this.giveUpArmed = false;
    this.emit({ kind: "giveUp" });
  }

  override render(): TemplateResult {
    const s = this.state;
    const you = s.you;
    const guesses = you?.guesses ?? [];
    const finished = you?.hasFinishedRound ?? true;
    const unlimited = s.settings.roundTimer <= 0;
    const remaining = s.phaseExpiresAt !== null ? s.phaseExpiresAt - this.serverNow : 0;

    return html`
      <div class="spd-play-bar">
        <span class="spd-round-pill"> Round <b>${s.currentRound}</b> / ${s.totalRounds} </span>
        <sp-timer
          .remainingMs=${remaining}
          .totalMs=${s.settings.roundTimer * 1000}
          .unlimited=${unlimited}
        ></sp-timer>
        ${
          !finished
            ? html`<button
                class=${`spd-btn spd-btn-sm ${this.giveUpArmed ? "spd-btn-danger" : "spd-btn-ghost"}`}
                @click=${() => this.onGiveUp()}
              >
                ${this.giveUpArmed ? "You sure?" : "Give up"}
              </button>`
            : nothing
        }
      </div>

      <div class="spd-play">
        <div class="spd-play-main">
          <div class="spd-board">
            <sp-grid
              .guesses=${guesses}
              .draft=${this.draft}
              .wordLength=${s.wordLength}
              .maxGuesses=${s.maxGuesses}
              .finished=${finished}
            ></sp-grid>
          </div>

          ${
            s.wordLength >= LEGACY_BAR_MIN_LENGTH
              ? html`<sp-legacy-bar
                  .guesses=${guesses}
                  .wordLength=${s.wordLength}
                ></sp-legacy-bar>`
              : nothing
          }

          <div class="spd-play-foot">${this.renderFooter(finished, you?.dnf ?? false)}</div>

          <sp-keyboard .guesses=${guesses} .disabled=${finished}></sp-keyboard>
        </div>

        ${
          s.opponents.length > 1
            ? html`<sp-leaders
                .opponents=${s.opponents}
                .settings=${s.settings}
                .wordLength=${s.wordLength}
                .roundStartedAt=${s.roundStartedAt}
                .me=${this.me}
              ></sp-leaders>`
            : nothing
        }
      </div>

      ${
        this.curtainRound !== null
          ? html`<div class="spd-curtain" aria-hidden="true">
              <div class="spd-curtain-word">SPAR!</div>
            </div>`
          : nothing
      }
    `;
  }

  private renderFooter(finished: boolean, dnf: boolean): TemplateResult | typeof nothing {
    if (!finished) {
      // A hint that the client already knows the answer is the wrong length —
      // `preValidateGuess` is the same check the authority runs, so surfacing it
      // here costs no round trip.
      const check = preValidateGuess(this.state.wordLength, null, this.draft);
      if (this.draft.length === this.state.wordLength && check.ok) {
        return html`<span class="spd-solved-banner">Press Enter</span>`;
      }
      return nothing;
    }
    if (dnf) {
      return html`<span class="spd-dnf-banner">
        ${this.state.settings.waitForAll ? "Out — waiting for the others" : "Out"}
      </span>`;
    }
    return html`<span class="spd-solved-banner">
      Solved${this.state.settings.waitForAll ? " — waiting for the others" : ""}
    </span>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sp-playing": SpPlaying;
  }
}
