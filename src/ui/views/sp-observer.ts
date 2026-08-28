/*
 * The shared-display view. Ported from
 * `Pages/SpardleHostObserverPlayingView.razor`.
 *
 * What the owner sees when they picked ENTER THE ARENA: every competitor's board at
 * once, ordered by live progress, on a screen everyone can look at.
 *
 * Boards are LETTERLESS, and that is a rule not a style: this screen is visible to
 * the room, and a solved row rendered with letters would spell the answer out to
 * everyone still guessing. The projection never sends another player's letters, so
 * there is nothing here to accidentally draw.
 *
 * The legacy reordered cards with a JS FLIP measure pass; here the reorder is CSS
 * `order` plus a transform transition on the card, which gets the same "overtake
 * slides past" read without measuring anything.
 */

import { html, nothing, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import { computeRanked, formatBadge } from "../../game/ranking";
import type { ReplicatedState } from "../../net/controller";
import { accentIndex, initials } from "../format";
import { SpardleElement } from "../app/SpardleElement";
import "../components/sp-mini-grid";
import "../components/sp-timer";

@customElement("sp-observer")
export class SpObserver extends SpardleElement {
  @property({ attribute: false }) state!: ReplicatedState;
  @property({ type: Number }) serverNow = 0;

  override render(): TemplateResult {
    const s = this.state;
    const unlimited = s.settings.roundTimer <= 0;
    const remaining = s.phaseExpiresAt !== null ? s.phaseExpiresAt - this.serverNow : 0;
    const ranked = computeRanked(s.opponents, s.settings, s.wordLength);

    return html`
      <div class="spd-play-bar">
        <span class="spd-round-pill"> Round <b>${s.currentRound}</b> / ${s.totalRounds} </span>
        <span class="spd-chip">${s.wordLength} letters</span>
        <sp-timer
          .remainingMs=${remaining}
          .totalMs=${s.settings.roundTimer * 1000}
          .unlimited=${unlimited}
        ></sp-timer>
      </div>

      <div class="spd-observer">
        ${ranked.map((entry, index) => this.renderCard(entry.opponent, index))}
        ${
          ranked.length === 0
            ? html`<p class="spd-lobby-waiting">No competitors in this round.</p>`
            : nothing
        }
      </div>
    `;
  }

  private renderCard(
    opponent: ReplicatedState["opponents"][number],
    order: number,
  ): TemplateResult {
    const s = this.state;
    const solved = opponent.hasFinishedRound && !opponent.dnf;
    const classes = [
      "spd-obs-card",
      `accent-${accentIndex(opponent.id)}`,
      solved ? "is-solved" : "",
      opponent.dnf ? "is-dnf" : "",
    ]
      .filter(Boolean)
      .join(" ");

    return html`
      <article class=${classes} style=${`order:${order}`}>
        <header class="spd-obs-head">
          <span class="spd-obs-avatar">${initials(opponent.displayName)}</span>
          <span class="spd-obs-name">${opponent.displayName}</span>
          <span class="spd-obs-count">${opponent.guessCount}/${s.maxGuesses}</span>
        </header>

        <sp-mini-grid
          .rows=${opponent.rows}
          .wordLength=${s.wordLength}
          .maxGuesses=${s.maxGuesses}
        ></sp-mini-grid>

        <span
          class=${`spd-chip spd-obs-status ${
            solved ? "spd-chip-correct" : opponent.dnf ? "spd-chip-danger" : "spd-chip-warn"
          }`}
        >
          ${
            opponent.dnf
              ? "DNF"
              : solved
                ? `Solved ${formatBadge(opponent, s.settings, s.roundStartedAt)}`
                : "Guessing…"
          }
        </span>
      </article>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sp-observer": SpObserver;
  }
}
