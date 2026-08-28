/*
 * The round-1 countdown. Ported from `Pages/SpardleRoundIntro.razor`.
 *
 * Shown ONCE per match, before the first round. Rounds 2+ go straight from results
 * into play and get the SPAR! curtain instead — that is what the legacy engine did
 * (`EnterRoundIntro` is only ever reached from `start`), even though the GDD reads
 * as though every round has an intro.
 *
 * The three stat plates leak the upcoming word's LENGTH, which is intended: the
 * player needs to know the board shape, and a length reveals nothing about which
 * word it is.
 */

import { html, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { ReplicatedState } from "../../net/controller";
import { SpardleElement } from "../app/SpardleElement";
import "../components/sp-ring";

@customElement("sp-round-intro")
export class SpRoundIntro extends SpardleElement {
  @property({ attribute: false }) state!: ReplicatedState;
  /** `Date.now()` corrected onto the server's clock. Refreshed per frame. */
  @property({ type: Number }) serverNow = 0;

  override render(): TemplateResult {
    const s = this.state;
    // `currentRound` is still 0 here — it becomes 1 when Playing starts — so the
    // round being introduced is the next one.
    const round = s.currentRound + 1;
    const total = s.settings.transitionDuration * 1000;
    const remaining = s.phaseExpiresAt !== null ? s.phaseExpiresAt - this.serverNow : 0;

    return html`
      <div class="spd-intro">
        <div class="spd-intro-scan" aria-hidden="true"></div>

        <div class="spd-intro-kicker">Round</div>
        <div class="spd-intro-number">${String(round).padStart(2, "0")}</div>
        <div class="spd-intro-of">of ${String(s.totalRounds).padStart(2, "0")}</div>

        <div class="spd-intro-stats">
          ${this.renderStat("Length", String(s.wordLength))}
          ${this.renderStat("Guesses", String(s.maxGuesses))}
          ${this.renderStat("Win", s.settings.winCondition === "sprinter" ? "Sprint" : "Tactic")}
        </div>

        <div class="spd-intro-ring">
          <sp-ring .remainingMs=${remaining} .totalMs=${total}></sp-ring>
        </div>

        <div class="spd-intro-ready">Get ready</div>
      </div>
    `;
  }

  private renderStat(label: string, value: string): TemplateResult {
    return html`
      <div class="spd-stat">
        <span class="spd-stat-label">${label}</span>
        <span class="spd-stat-value">${value}</span>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sp-round-intro": SpRoundIntro;
  }
}
