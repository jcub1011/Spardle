/*
 * A letterless board. Ported from the mini-board inside
 * `SpardleHostObserverPlayingView.razor`.
 *
 * Colours only, and that is a rule rather than a style choice: the observer gallery
 * shows every player's board on a shared screen, and a solved row rendered with
 * letters would spell out the answer to anyone still guessing. The projection never
 * sends another player's letters at all, so this component could not draw them even
 * if it wanted to.
 */

import { html, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import { statusAt } from "../../game/encode";
import type { LetterStatus, StatusRow } from "../../game/types";
import { SpardleElement } from "../app/SpardleElement";

const STATUS_CLASS: Record<LetterStatus, string> = {
  absent: "is-absent",
  present: "is-present",
  correct: "is-correct",
};

@customElement("sp-mini-grid")
export class SpMiniGrid extends SpardleElement {
  /** Submitted rows, oldest first. */
  @property({ attribute: false }) rows: readonly StatusRow[] = [];
  @property({ type: Number }) wordLength = 5;
  @property({ type: Number }) maxGuesses = 6;

  override render(): TemplateResult {
    const rendered: TemplateResult[] = [];

    for (const row of this.rows.slice(0, this.maxGuesses)) {
      const tiles: TemplateResult[] = [];
      for (let col = 0; col < this.wordLength; col++) {
        tiles.push(html`<i class=${`spd-mini-tile ${STATUS_CLASS[statusAt(row, col)]}`}></i>`);
      }
      rendered.push(html`<div class="spd-mini-row">${tiles}</div>`);
    }

    // Empty rows for the remaining allowance, so every card is the same height and
    // the gallery does not reflow as boards fill up.
    for (let i = rendered.length; i < this.maxGuesses; i++) {
      const tiles: TemplateResult[] = [];
      for (let col = 0; col < this.wordLength; col++) {
        tiles.push(html`<i class="spd-mini-tile"></i>`);
      }
      rendered.push(html`<div class="spd-mini-row">${tiles}</div>`);
    }

    return html`
      <div
        class="spd-mini"
        style=${`--spd-cols:${this.wordLength}`}
        aria-label=${`${this.rows.length} of ${this.maxGuesses} guesses used`}
      >
        ${rendered}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sp-mini-grid": SpMiniGrid;
  }
}
