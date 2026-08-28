/*
 * The "legacy view bar" — `A _ _ L _`. Ported from the plain-text strip in
 * `Components/SpardleGrid.razor`.
 *
 * Shown only for words longer than five letters, which is exactly when the grid
 * has scaled its tiles down far enough that reading the greens off the board
 * becomes work. It restates the same information the board already shows, as one
 * wide-tracked line.
 */

import { html, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import { mergeBest, statusAt } from "../../game/encode";
import type { GuessResult } from "../../game/types";
import { SpardleElement } from "../app/SpardleElement";

/** Word length above which the bar appears. The legacy threshold. */
export const LEGACY_BAR_MIN_LENGTH = 6;

@customElement("sp-legacy-bar")
export class SpLegacyBar extends SpardleElement {
  @property({ attribute: false }) guesses: readonly GuessResult[] = [];
  @property({ type: Number }) wordLength = 5;

  override render(): TemplateResult {
    // Per-position best across ALL guesses, so a green found three guesses ago is
    // still shown — unlike hard mode, which only looks at the previous guess.
    const best = mergeBest(
      this.guesses.map((g) => g.row),
      this.wordLength,
    );

    const cells: TemplateResult[] = [];
    for (let i = 0; i < this.wordLength; i++) {
      if (statusAt(best, i) !== "correct") {
        cells.push(html`<span>_</span>`);
        continue;
      }
      // The letter comes from whichever guess scored the green — any of them will
      // do, since a green means that position's letter is settled.
      const letter = this.guesses.find((g) => statusAt(g.row, i) === "correct")?.word[i] ?? "_";
      cells.push(html`<b>${letter}</b>`);
    }

    return html` <div class="spd-legacy-bar" aria-label="Confirmed letters so far">${cells}</div> `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sp-legacy-bar": SpLegacyBar;
  }
}
