/*
 * The lobby. Ported from `Pages/SpardleLobbyPhase.razor`.
 *
 * Two start buttons, and the difference between them is the whole of the legacy's
 * host-participation model: ENTER THE ARENA makes the owner the shared display,
 * ENTER AS CHALLENGER seats them as a competitor. A solo owner always plays, so the
 * observer button is hidden when nobody else is here — there would be nothing to
 * observe.
 */

import { html, nothing, type TemplateResult } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import type { KBPlayer } from "../../../addons/knockbox/knockbox-phaser";
import { usesCustomPool } from "../../game/settings";
import type { Intent } from "../../game/types";
import type { ReplicatedState } from "../../net/controller";
import { accentIndex, initials } from "../format";
import { SpardleElement } from "../app/SpardleElement";
import "../components/sp-settings-drawer";
import type { SpSettingsDrawer } from "../components/sp-settings-drawer";

@customElement("sp-lobby")
export class SpLobby extends SpardleElement {
  @property({ attribute: false }) state!: ReplicatedState;
  @property({ attribute: false }) players: readonly KBPlayer[] = [];
  @property({ type: String }) me = "";
  /** The lobby owner, from the TRANSPORT rather than the projection: `isOwner` is a
   *  per-client boolean, and the chips need to badge whoever it is on everyone's
   *  screen. */
  @property({ type: String }) ownerId: string | null = null;
  @property({ type: Boolean }) isOwner = false;

  @state() private drawerOpen = false;
  /** True once the owner's saved rules have been pushed, so it happens once. */
  @state() private restored = false;

  @query("sp-settings-drawer") private drawer?: SpSettingsDrawer;

  override updated(): void {
    // Restore the owner's saved rules on their first render as owner. Guarded on
    // `restored` rather than `firstUpdated` because ownership can arrive LATE — a
    // player promoted by succession becomes the owner mid-session, and they should
    // get their own saved preferences at that point.
    if (this.isOwner && !this.restored && this.drawer) {
      this.restored = true;
      this.drawer.restoreSaved();
    }
  }

  private emit(intent: Intent): void {
    this.dispatchEvent(
      new CustomEvent<Intent>("sp-intent", { detail: intent, bubbles: true, composed: true }),
    );
  }

  /** Can a match start? Mirrors the legacy `CanStart`: a dictionary source is
   *  always ready; a custom source needs at least one word. The authority refuses
   *  an empty queue anyway, so this only saves the owner a dead click. */
  private get canStart(): boolean {
    if (!usesCustomPool(this.state.settings.wordSource)) return true;
    return this.state.customWordPoolCount > 0;
  }

  override render(): TemplateResult {
    const settings = this.state.settings;
    const others = this.players.filter((p) => p.id !== this.me).length;

    // The gear and the drawer are siblings of `.spd-lobby`, not children: as grid
    // items they added rows and knocked the card off centre.
    return html`
      <div class="spd-lobby">
        <div class="spd-lobby-card">
          <div class="spd-lobby-brand">
            <span class="spar">SPAR</span><span class="dash">–</span><span class="dle">DLE</span>
          </div>
          <div class="spd-lobby-tagline">Head-to-head word combat</div>

          <div class="spd-challengers">
            <div class="spd-challengers-label">Challengers (${this.players.length})</div>
            <div class="spd-challengers-list">
              ${this.players.map((player) => this.renderChip(player))}
              ${
                this.players.length === 0
                  ? html`<span class="spd-lobby-waiting">Waiting for players…</span>`
                  : nothing
              }
            </div>
          </div>

          ${this.renderRulesSummary()}
          ${this.isOwner ? this.renderOwnerActions(others) : this.renderWaiting()}
        </div>
      </div>

      ${
        this.isOwner
          ? html`
              <button class="spd-gear" title="Match rules" @click=${() => (this.drawerOpen = true)}>
                ⚙
              </button>
              <sp-settings-drawer
                .settings=${settings}
                .availableLengths=${this.state.availableLengths}
                .customWordPoolCount=${this.state.customWordPoolCount}
                .open=${this.drawerOpen}
                @sp-close=${() => (this.drawerOpen = false)}
              ></sp-settings-drawer>
            `
          : nothing
      }
    `;
  }

  private renderChip(player: KBPlayer): TemplateResult {
    const isOwner = this.ownerId !== null && player.id === this.ownerId;
    return html`
      <span
        class=${`spd-player-chip accent-${accentIndex(player.id)} ${
          player.id === this.me ? "is-me" : ""
        }`}
      >
        <span class="spd-avatar">${initials(player.displayName)}</span>
        <span class="spd-player-name">${player.displayName}</span>
        ${isOwner ? html`<span class="spd-player-badge">Host</span>` : nothing}
      </span>
    `;
  }

  /** A read-only digest of the rules, so non-owners know what they are in for. */
  private renderRulesSummary(): TemplateResult {
    const s = this.state.settings;
    const source =
      s.wordSource === "nyt"
        ? "NYT list"
        : s.wordSource === "full"
          ? s.constantWordLength
            ? `${s.targetWordLength}-letter words`
            : `${s.minWordLength}–${s.maxWordLength} letters`
          : `custom pool (${this.state.customWordPoolCount})`;

    return html`
      <div class="spd-rules-summary">
        <span class="spd-chip">${s.totalRounds} rounds</span>
        <span class="spd-chip">${source}</span>
        <span class="spd-chip">${s.winCondition === "sprinter" ? "Sprinter" : "Tactician"}</span>
        <span class="spd-chip">
          ${s.roundTimer > 0 ? `${Math.round(s.roundTimer / 60)} min` : "No timer"}
        </span>
        ${s.hardMode ? html`<span class="spd-chip spd-chip-warn">Hard mode</span>` : nothing}
        ${s.allowCompoundWords ? html`<span class="spd-chip">Compounds</span>` : nothing}
        ${!s.revealAnswer ? html`<span class="spd-chip">No reveal</span>` : nothing}
      </div>
    `;
  }

  private renderOwnerActions(others: number): TemplateResult {
    return html`
      <div class="spd-lobby-actions">
        ${
          others > 0
            ? html`<button
                class="spd-btn spd-btn-ghost spd-btn-lg"
                ?disabled=${!this.canStart}
                title="Start the match and run the shared display without playing"
                @click=${() => this.emit({ kind: "start", ownerPlaysAlong: false })}
              >
                ⚔ Enter the arena
              </button>`
            : nothing
        }
        <button
          class="spd-btn spd-btn-primary spd-btn-lg"
          ?disabled=${!this.canStart}
          title="Start the match and play"
          @click=${() => this.emit({ kind: "start", ownerPlaysAlong: true })}
        >
          🗡 ${others > 0 ? "Enter as challenger" : "Start match"}
        </button>
        ${
          !this.canStart
            ? html`<p class="spd-hint spd-hint-error">
                Add at least one word to the pool, or pick a dictionary source.
              </p>`
            : nothing
        }
      </div>
    `;
  }

  private renderWaiting(): TemplateResult {
    return html`<p class="spd-lobby-waiting">Waiting for the host to open the arena…</p>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sp-lobby": SpLobby;
  }
}
