/*
 * The board. Ported from `Components/SpardleGrid.razor`.
 *
 * Renders three kinds of row: submitted guesses (letters + colours), the row being
 * typed, and empty rows for the remaining allowance. All sizing is CSS — see the
 * `.spd-grid` block in `components.css` — because the grid has to fit anything from
 * a 1x6 board to a 64x17 one, and doing that in JS would mean re-measuring on every
 * resize.
 */

import { html, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { statusAt } from "../../game/encode";
import type { GuessResult, LetterStatus, StatusRow } from "../../game/types";
import { SpardleElement } from "../app/SpardleElement";

/** Per-column stagger on a reveal, matching the legacy's `--col * 110ms`. */
const REVEAL_STAGGER_MS = 110;

/** How long the invalid-guess shake runs. Must match `spd-shake`'s duration. */
const SHAKE_MS = 500;

const STATUS_CLASS: Record<LetterStatus, string> = {
  absent: "is-absent",
  present: "is-present",
  correct: "is-correct",
};

@customElement("sp-grid")
export class SpGrid extends SpardleElement {
  /** Submitted guesses, oldest first. Only ever the local player's own. */
  @property({ attribute: false }) guesses: readonly GuessResult[] = [];
  /** The word being typed, lowercase, possibly shorter than `wordLength`. */
  @property({ attribute: false }) draft = "";
  @property({ type: Number }) wordLength = 5;
  @property({ type: Number }) maxGuesses = 6;
  /** Hide the typing row when the player has finished the round. */
  @property({ type: Boolean }) finished = false;

  /**
   * Rows already on screen when this component last rendered.
   *
   * Only the NEWEST row should flip: re-animating the whole board on every render
   * would replay every reveal each time an opponent's state arrived — and in
   * per-recipient mode that is every guess anyone makes.
   */
  @state() private revealedCount = 0;
  @state() private shaking = false;

  private shakeTimer = 0;

  /** Shake the typing row. Called by the parent view when a guess is refused. */
  shake(): void {
    window.clearTimeout(this.shakeTimer);
    this.shaking = true;
    this.shakeTimer = window.setTimeout(() => {
      this.shaking = false;
    }, SHAKE_MS);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.clearTimeout(this.shakeTimer);
  }

  override willUpdate(changed: Map<string, unknown>): void {
    // A new round clears the board; reset the animation watermark with it or the
    // first guess of round 2 would render without flipping.
    if (changed.has("guesses") && this.guesses.length < this.revealedCount) {
      this.revealedCount = this.guesses.length;
    }
  }

  override updated(): void {
    // Bump AFTER paint so the newest row renders once with `is-revealing` and then
    // settles. Assigning during render would be a re-render loop.
    if (this.guesses.length > this.revealedCount) {
      this.revealedCount = this.guesses.length;
    }
  }

  override render(): TemplateResult {
    const rows: TemplateResult[] = [];
    const showDraft = !this.finished && this.guesses.length < this.maxGuesses;

    for (let i = 0; i < this.guesses.length; i++) {
      const guess = this.guesses[i];
      rows.push(
        this.renderGuessRow(guess.word, guess.row, guess.isCorrect, i >= this.revealedCount),
      );
    }
    if (showDraft) rows.push(this.renderDraftRow());
    for (let i = rows.length; i < this.maxGuesses; i++) rows.push(this.renderEmptyRow(i));

    return html`
      <div
        class="spd-grid"
        style=${`--spd-cols:${this.wordLength};--spd-rows:${this.maxGuesses}`}
        role="grid"
        aria-label=${`Guess board, ${this.wordLength} letters, ${this.maxGuesses} attempts`}
      >
        ${rows}
      </div>
    `;
  }

  private renderGuessRow(
    word: string,
    row: StatusRow,
    solved: boolean,
    revealing: boolean,
  ): TemplateResult {
    const tiles: TemplateResult[] = [];
    for (let col = 0; col < this.wordLength; col++) {
      const status = statusAt(row, col);
      tiles.push(html`
        <div
          class=${`spd-tile ${STATUS_CLASS[status]} ${revealing ? "is-revealing" : ""}`}
          style=${revealing ? `--spd-reveal-delay:${col * REVEAL_STAGGER_MS}ms` : nothing}
          role="gridcell"
          aria-label=${`${word[col] ?? ""} ${status}`}
        >
          ${word[col] ?? ""}
        </div>
      `);
    }
    return html`<div class=${`spd-grid-row ${solved ? "is-solved" : ""}`} role="row">
      ${tiles}
    </div>`;
  }

  private renderDraftRow(): TemplateResult {
    const tiles: TemplateResult[] = [];
    for (let col = 0; col < this.wordLength; col++) {
      const letter = this.draft[col];
      tiles.push(html`
        <div class=${`spd-tile ${letter ? "is-filled" : ""}`} role="gridcell">
          ${letter ? html`<span>${letter}</span>` : nothing}
        </div>
      `);
    }
    return html`<div
      class=${`spd-grid-row is-current ${this.shaking ? "is-invalid" : ""}`}
      role="row"
    >
      ${tiles}
    </div>`;
  }

  private renderEmptyRow(key: number): TemplateResult {
    const tiles: TemplateResult[] = [];
    for (let col = 0; col < this.wordLength; col++) {
      tiles.push(html`<div class="spd-tile" role="gridcell"></div>`);
    }
    return html`<div class="spd-grid-row is-future" role="row" data-row=${key}>${tiles}</div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sp-grid": SpGrid;
  }
}
