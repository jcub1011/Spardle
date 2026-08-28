/*
 * The round timer. Ported from `Components/SpardleRoundTimer.razor`.
 *
 * PURELY A DISPLAY. It never fires anything when it reaches zero — the authority's
 * `tick` decides expiry, and a client acting on its own countdown is the named
 * failure mode in the platform's §5a ("works solo, fails live"): over a real socket
 * the server's clock has already moved on, so the late intent lands on the wrong
 * round and nothing errors.
 *
 * `remainingMs` is computed by the parent view from `phaseExpiresAt` and the
 * controller's clock offset, and refreshed on the rAF loop.
 */

import { html, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import { formatClock } from "../format";
import { SpardleElement } from "../app/SpardleElement";

/** Below this, the widget turns crimson and pulses. The legacy threshold. */
const URGENT_MS = 10_000;

@customElement("sp-timer")
export class SpTimer extends SpardleElement {
  /** Milliseconds left, already skew-corrected. Ignored when `unlimited`. */
  @property({ type: Number }) remainingMs = 0;
  /** The round's full duration in ms, for the fill bar's proportion. */
  @property({ type: Number }) totalMs = 0;
  /** No round timer configured — the legacy's `RoundTimer == TimeSpan.Zero`. */
  @property({ type: Boolean }) unlimited = false;

  override render(): TemplateResult {
    if (this.unlimited) {
      return html`
        <div class="spd-timer is-unlimited" role="timer">
          <span class="spd-timer-label">∞ Unlimited</span>
        </div>
      `;
    }

    const remaining = Math.max(0, this.remainingMs);
    const fraction = this.totalMs > 0 ? Math.min(1, remaining / this.totalMs) : 0;
    const urgent = remaining <= URGENT_MS;

    return html`
      <div
        class=${`spd-timer ${urgent ? "is-urgent" : ""}`}
        role="timer"
        aria-label=${`${formatClock(remaining)} remaining`}
      >
        <div class="spd-timer-fill" style=${`width:${(fraction * 100).toFixed(1)}%`}></div>
        <span class="spd-timer-label">⏱ ${formatClock(remaining)}</span>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sp-timer": SpTimer;
  }
}
