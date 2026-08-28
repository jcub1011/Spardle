/*
 * The in-round LEADERS panel. Ported from `Components/SpardleOpponentsPanel.razor`.
 *
 * Shows the top five by live round progress, plus your own row when you fall
 * outside it — so a trailing player always sees where they stand without the panel
 * growing without bound in a 20-player lobby.
 *
 * Renders from the letterless `OpponentView`s: guess counts, badges and colours,
 * never words.
 */

import { html, nothing, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import { computeRanked, formatBadge, type RankableOpponent } from "../../game/ranking";
import type { SpardleSettings } from "../../game/types";
import { SpardleElement } from "../app/SpardleElement";

/** How many rows before the "…" break. The legacy `TopCount`. */
const TOP_COUNT = 5;

@customElement("sp-leaders")
export class SpLeaders extends SpardleElement {
  @property({ attribute: false }) opponents: readonly RankableOpponent[] = [];
  @property({ attribute: false }) settings!: Pick<SpardleSettings, "winCondition">;
  @property({ type: Number }) wordLength = 5;
  @property({ type: Number }) roundStartedAt: number | null = null;
  @property({ type: String }) me = "";

  override render(): TemplateResult {
    const ranked = computeRanked(this.opponents, this.settings, this.wordLength);
    const top = ranked.slice(0, TOP_COUNT);
    const mine = ranked.find((entry) => entry.opponent.id === this.me);
    const mineIsBelow = mine !== undefined && mine.rank > TOP_COUNT;

    return html`
      <aside class="spd-leaders" aria-label="Leaders">
        <h2 class="spd-leaders-title">⚔ Leaders</h2>
        <ol class="spd-leaders-list">
          ${top.map((entry) => this.renderRow(entry.opponent, entry.rank))}
          ${
            mineIsBelow
              ? html`
                  <li class="spd-leaders-gap" aria-hidden="true">⋯</li>
                  ${this.renderRow(mine.opponent, mine.rank)}
                `
              : nothing
          }
        </ol>
      </aside>
    `;
  }

  private renderRow(opponent: RankableOpponent, rank: number): TemplateResult {
    const solved = opponent.hasFinishedRound && !opponent.dnf;
    const classes = [
      "spd-leader",
      solved ? "is-solved" : "",
      opponent.dnf ? "is-dnf" : "",
      opponent.id === this.me ? "is-me" : "",
    ]
      .filter(Boolean)
      .join(" ");

    return html`
      <li class=${classes}>
        <span class="spd-leader-rank">${rank}</span>
        <span class="spd-leader-name">${opponent.displayName}</span>
        <span class="spd-leader-badge">
          ${formatBadge(opponent, this.settings, this.roundStartedAt)}
        </span>
        <span class="spd-leader-score">${opponent.totalScore}</span>
      </li>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sp-leaders": SpLeaders;
  }
}
