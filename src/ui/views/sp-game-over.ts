/*
 * Final standings. Ported from `Pages/SpardleGameOverPhase.razor`.
 *
 * Built from `standings`, which the authority derives from the roster FROZEN at
 * match start — so a player who disconnected halfway still appears with the points
 * they earned rather than vanishing from the result.
 */

import { html, nothing, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { Intent, StandingView } from "../../game/types";
import type { ReplicatedState } from "../../net/controller";
import { SpardleElement } from "../app/SpardleElement";

/** Per-row entrance stagger for the full table. */
const ROW_STAGGER_MS = 70;

const CROWN = ["👑", "🥈", "🥉"];

@customElement("sp-game-over")
export class SpGameOver extends SpardleElement {
  @property({ attribute: false }) state!: ReplicatedState;
  @property({ type: String }) me = "";
  @property({ type: Boolean }) isOwner = false;

  private emit(intent: Intent): void {
    this.dispatchEvent(
      new CustomEvent<Intent>("sp-intent", { detail: intent, bubbles: true, composed: true }),
    );
  }

  override render(): TemplateResult {
    const standings = this.state.standings;
    const podium = standings.slice(0, 3);

    return html`
      <div class="spd-gameover">
        <div class="spd-gameover-banner">Match over</div>
        <div class="spd-gameover-sub">Final standings</div>

        ${podium.length > 0 ? this.renderPodium(podium) : nothing}
        ${standings.length > 0 ? this.renderTable(standings) : nothing}

        <div class="spd-gameover-actions">
          ${
            this.isOwner
              ? html`<button
                  class="spd-btn spd-btn-primary"
                  @click=${() => this.emit({ kind: "returnToLobby" })}
                >
                  Return to lobby
                </button>`
              : html`<p class="spd-lobby-waiting">Waiting for the host…</p>`
          }
        </div>
      </div>
    `;
  }

  private renderPodium(podium: readonly StandingView[]): TemplateResult {
    // The 2-1-3 visual swap only makes sense with a full podium; `--spd-podium-cols`
    // keeps a shorter one centred instead of packed to the left.
    return html`
      <div
        class=${`spd-podium ${podium.length === 3 ? "is-full" : ""}`}
        style=${`--spd-podium-cols:${podium.length}`}
      >
        ${podium.map(
          (entry, index) => html`
            <div class=${`spd-podium-col place-${index + 1}`}>
              <span class="spd-podium-crown" aria-hidden="true">${CROWN[index]}</span>
              <span class="spd-podium-name">${entry.displayName}</span>
              <span class="spd-podium-score">${entry.totalScore}</span>
              <div class="spd-podium-bar"></div>
            </div>
          `,
        )}
      </div>
    `;
  }

  private renderTable(standings: readonly StandingView[]): TemplateResult {
    return html`
      <table class="spd-table spd-standings">
        <thead>
          <tr>
            <th class="num">#</th>
            <th>Player</th>
            <th class="num">Rounds won</th>
            <th class="num">Total</th>
          </tr>
        </thead>
        <tbody>
          ${standings.map(
            (entry, index) => html`
              <tr
                class=${entry.id === this.me ? "is-me" : ""}
                style=${`--spd-row-delay:${index * ROW_STAGGER_MS}ms`}
              >
                <td class="num">${index + 1}</td>
                <td>${entry.displayName}</td>
                <td class="num">${entry.roundsWon}</td>
                <td class="num">${entry.totalScore}</td>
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
    "sp-game-over": SpGameOver;
  }
}
