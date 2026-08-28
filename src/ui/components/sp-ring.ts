/*
 * The SVG ring countdown used by the round-intro and round-results screens.
 * Ported from the inline dial in `SpardleRoundIntro.razor`.
 *
 * Like `sp-timer`, purely a display — the authority owns expiry.
 */

import { html, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { secondsRemaining } from "../format";
import { SpardleElement } from "../app/SpardleElement";

/** Circumference of an r=45 circle, to two decimals. The dash-array. */
const CIRCUMFERENCE = 282.74;

@customElement("sp-ring")
export class SpRing extends SpardleElement {
  /** Milliseconds left, already skew-corrected. */
  @property({ type: Number }) remainingMs = 0;
  /** The countdown's full duration in ms. */
  @property({ type: Number }) totalMs = 1;

  override render(): TemplateResult {
    const remaining = Math.max(0, this.remainingMs);
    const fraction = this.totalMs > 0 ? Math.min(1, remaining / this.totalMs) : 0;
    // The arc SHRINKS as time runs out, so offset grows from 0 to the full
    // circumference.
    const offset = CIRCUMFERENCE * (1 - fraction);
    const digit = secondsRemaining(remaining);

    return html`
      <div class="spd-ring" role="timer" aria-label=${`${digit} seconds`}>
        <svg viewBox="0 0 100 100" aria-hidden="true">
          <circle class="track" cx="50" cy="50" r="45"></circle>
          <circle
            class="arc"
            cx="50"
            cy="50"
            r="45"
            stroke-dasharray=${CIRCUMFERENCE}
            stroke-dashoffset=${offset.toFixed(2)}
          ></circle>
        </svg>
        <!-- KEYED on the digit so Lit tears the node down and rebuilds it each
             second. Without that it would patch the text in place and the pop
             animation, already finished, would never replay. -->
        ${keyed(
          digit,
          html`<span class="spd-ring-digit" style="animation: spd-count-pop 0.3s ease both">
            ${digit}
          </span>`,
        )}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sp-ring": SpRing;
  }
}
