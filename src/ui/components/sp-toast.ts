/*
 * The transient message pill. Ported from `Components/SpardleToast.razor`.
 *
 * Its main job is carrying the authority's guess rejection — "NOT A VALID WORD",
 * "HARD MODE: E MUST BE AT POSITION 3" — which the platform has no error
 * round-trip for, so it arrives as `you.rejection` inside the projection.
 *
 * `show()` is imperative rather than a reactive property because the same message
 * can legitimately fire twice in a row, and a property that has not changed would
 * not re-trigger the entrance animation.
 */

import { html, nothing, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { SpardleElement } from "../app/SpardleElement";

/** How long a toast stays up. The legacy `ShowToast` delay. */
const LIFETIME_MS = 1800;

export type ToastTone = "danger" | "warn" | "success";

const ICON: Record<ToastTone, string> = { danger: "✕", warn: "⚠", success: "✓" };

@customElement("sp-toast")
export class SpToast extends SpardleElement {
  @state() private message: string | null = null;
  @state() private tone: ToastTone = "danger";
  /** Incremented per toast so the entrance animation restarts on a repeat.
   *  Deliberately not called `nonce` — `HTMLElement` already has one, typed
   *  `string`, and shadowing it breaks the custom-element decorator. */
  @state() private revision = 0;

  private timer = 0;

  show(message: string, tone: ToastTone = "danger"): void {
    window.clearTimeout(this.timer);
    this.message = message.toUpperCase();
    this.tone = tone;
    this.revision++;
    this.timer = window.setTimeout(() => {
      this.message = null;
    }, LIFETIME_MS);
  }

  dismiss(): void {
    window.clearTimeout(this.timer);
    this.message = null;
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.clearTimeout(this.timer);
  }

  override render(): TemplateResult | typeof nothing {
    if (this.message === null) return nothing;
    return keyed(
      this.revision,
      html`
        <div class=${`spd-toast spd-toast-${this.tone}`} role="status" aria-live="polite">
          <span class="spd-toast-icon" aria-hidden="true">${ICON[this.tone]}</span>
          <span>${this.message}</span>
        </div>
      `,
    ) as TemplateResult;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sp-toast": SpToast;
  }
}
