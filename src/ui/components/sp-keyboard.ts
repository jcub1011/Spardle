/*
 * The on-screen keyboard. Ported from `Components/SpardleKeyboard.razor`.
 *
 * Each letter shows the BEST status it has ever earned, so a key can go grey to
 * yellow to green but never backwards — a letter that turned out to be correct
 * somewhere must not be repainted grey by a later guess where it was absent.
 */

import { html, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import { betterStatus, statusAt } from "../../game/encode";
import type { GuessResult, LetterStatus } from "../../game/types";
import { SpardleElement } from "../app/SpardleElement";

const ROWS: readonly string[] = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];

const STATUS_CLASS: Record<LetterStatus, string> = {
  absent: "is-absent",
  present: "is-present",
  correct: "is-correct",
};

/** The key a press maps to, in the same vocabulary as the physical handler. */
export type KeyPress = string; // a single letter, "ENTER", or "BACKSPACE"

@customElement("sp-keyboard")
export class SpKeyboard extends SpardleElement {
  @property({ attribute: false }) guesses: readonly GuessResult[] = [];
  @property({ type: Boolean }) disabled = false;

  /** Best-known status per letter, recomputed per render. Cheap: at most 26 keys
   *  over at most 17 guesses of at most 64 tiles. */
  private letterStatus(): Map<string, LetterStatus> {
    const best = new Map<string, LetterStatus>();
    for (const guess of this.guesses) {
      for (let i = 0; i < guess.word.length; i++) {
        const letter = guess.word[i];
        const status = statusAt(guess.row, i);
        const current = best.get(letter);
        best.set(letter, current ? betterStatus(current, status) : status);
      }
    }
    return best;
  }

  private press(key: KeyPress): void {
    if (this.disabled) return;
    this.dispatchEvent(
      new CustomEvent<KeyPress>("sp-key", { detail: key, bubbles: true, composed: true }),
    );
  }

  override render(): TemplateResult {
    const statuses = this.letterStatus();

    return html`
      <div class="spd-keyboard" role="group" aria-label="Letter keyboard">
        ${ROWS.map((row, index) => this.renderRow(row, index, statuses))}
      </div>
    `;
  }

  private renderRow(
    letters: string,
    index: number,
    statuses: Map<string, LetterStatus>,
  ): TemplateResult {
    // ENTER and BACKSPACE bracket the last row, as on a real Wordle keyboard.
    const isLast = index === ROWS.length - 1;
    return html`
      <div class="spd-keyboard-row">
        ${
          isLast
            ? html`<button
                class="spd-key spd-key-wide spd-key-enter"
                ?disabled=${this.disabled}
                @click=${() => this.press("ENTER")}
                aria-label="Submit guess"
              >
                Enter
              </button>`
            : null
        }
        ${[...letters].map((letter) => {
          const status = statuses.get(letter);
          return html`<button
            class=${`spd-key ${status ? STATUS_CLASS[status] : ""}`}
            ?disabled=${this.disabled}
            @click=${() => this.press(letter)}
            aria-label=${status ? `${letter}, ${status}` : letter}
          >
            ${letter}
          </button>`;
        })}
        ${
          isLast
            ? html`<button
                class="spd-key spd-key-wide spd-key-back"
                ?disabled=${this.disabled}
                @click=${() => this.press("BACKSPACE")}
                aria-label="Delete last letter"
              >
                ⌫
              </button>`
            : null
        }
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sp-keyboard": SpKeyboard;
  }
}
