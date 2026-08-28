/*
 * The between-rounds scoreboard. Ported from `Pages/SpardleRoundResults.razor`.
 *
 * Reveals the answer (when the owner allowed it), then a table ordered by
 * POST-ROUND cumulative score — so the row order already reflects the points just
 * awarded, which is what makes the `+n` chips feel like they moved the standings.
 */

import { html, nothing, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { PlayerRoundOutcome } from "../../game/types";
import type { ReplicatedState } from "../../net/controller";
import { medalClass, secondsRemaining } from "../format";
import { SpardleElement } from "../app/SpardleElement";
import "../components/sp-ring";

/** Per-row entrance stagger. The legacy used `row-idx * 110ms + 150ms`. */
const ROW_STAGGER_MS = 110;
const ROW_DELAY_MS = 150;
/** The points chip lands after its row has settled. */
const CHIP_STAGGER_MS = 80;
const CHIP_DELAY_MS = 400;
/** Answer tiles cascade in. */
const TILE_STAGGER_MS = 55;

@customElement("sp-round-results")
export class SpRoundResults extends SpardleElement {
  @property({ attribute: false }) state!: ReplicatedState;
  @property({ type: Number }) serverNow = 0;
  @property({ type: String }) me = "";

  override render(): TemplateResult {
    const s = this.state;
    const outcomes = [...(s.lastRoundOutcomes ?? [])];
    const isFinalRound = s.currentRound >= s.totalRounds;
    const remaining = s.phaseExpiresAt !== null ? s.phaseExpiresAt - this.serverNow : 0;

    // Score DESC (post-round), then this round's placement, then name. A DNF sorts
    // last within an equal score via the 999 sentinel — the legacy ordering.
    const standingBy = new Map(s.standings.map((entry) => [entry.id, entry.totalScore]));
    outcomes.sort((a, b) => {
      const scoreDelta = (standingBy.get(b.playerId) ?? 0) - (standingBy.get(a.playerId) ?? 0);
      if (scoreDelta !== 0) return scoreDelta;
      const placeA = a.placement === 0 ? 999 : a.placement;
      const placeB = b.placement === 0 ? 999 : b.placement;
      if (placeA !== placeB) return placeA - placeB;
      return a.displayName.localeCompare(b.displayName);
    });

    return html`
      <div class="spd-results">
        <div class="spd-results-card">
          <div class="spd-results-kicker">
            Round ${s.currentRound}
            <small>Complete</small>
          </div>

          ${s.answer !== null ? this.renderAnswer(s.answer) : nothing}
          ${outcomes.length > 0 ? this.renderTable(outcomes, standingBy) : nothing}

          <div class="spd-next-panel">
            <span class="spd-next-label">
              ${isFinalRound ? "Final results in" : "Next round in"}
            </span>
            <span class="spd-next-digit">${secondsRemaining(remaining)}</span>
          </div>
        </div>
      </div>
    `;
  }

  private renderAnswer(answer: string): TemplateResult {
    return html`
      <div class="spd-answer-reveal">
        <span class="spd-answer-label">The word</span>
        <div class="spd-answer-tiles">
          ${[...answer].map(
            (letter, i) =>
              html`<span class="spd-answer-tile" style=${`--spd-cascade:${i * TILE_STAGGER_MS}ms`}>
                ${letter}
              </span>`,
          )}
        </div>
      </div>
    `;
  }

  private renderTable(
    outcomes: readonly PlayerRoundOutcome[],
    standingBy: ReadonlyMap<string, number>,
  ): TemplateResult {
    return html`
      <table class="spd-table">
        <thead>
          <tr>
            <th>Rank</th>
            <th>Player</th>
            <th class="num">Guesses</th>
            <th class="num">Round</th>
            <th class="num">Total</th>
          </tr>
        </thead>
        <tbody>
          ${outcomes.map(
            (outcome, index) => html`
              <tr
                class=${outcome.playerId === this.me ? "is-me" : ""}
                style=${`--spd-row-delay:${index * ROW_STAGGER_MS + ROW_DELAY_MS}ms`}
              >
                <td>
                  <span
                    class=${`spd-rank-chip ${outcome.dnf ? "dnf" : medalClass(outcome.placement)}`}
                  >
                    ${outcome.dnf ? "—" : outcome.placement}
                  </span>
                </td>
                <td>${outcome.displayName}</td>
                <td class="num">${outcome.dnf ? "DNF" : outcome.guessCount}</td>
                <td class="num">
                  <span
                    class=${`spd-points ${outcome.pointsAwarded === 0 ? "is-zero" : ""}`}
                    style=${`--spd-chip-delay:${index * CHIP_STAGGER_MS + CHIP_DELAY_MS}ms`}
                  >
                    +${outcome.pointsAwarded}
                  </span>
                </td>
                <td class="num">${standingBy.get(outcome.playerId) ?? 0}</td>
              </tr>
            `,
          )}
        </tbody>
      </table>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sp-round-results": SpRoundResults;
  }
}
