/*
 * The Match Rules drawer. Ported from the owner-only `<aside>` in
 * `SpardleLobbyPhase.razor`.
 *
 * Every control writes straight through as an `updateSettings` intent — there is no
 * local draft and no Save button, matching the legacy, where each `@bind:set`
 * mutated the shared state immediately so other players saw the rules change live.
 *
 * The bounds on these inputs are CONVENIENCE ONLY. `normalizeSettings` re-applies
 * every one of them inside the authority, because this drawer is a browser and
 * `updateSettings` is untrusted input; see the note at the top of `settings.ts`.
 */

import { html, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { MAX_CUSTOM_POOL_WORDS } from "../../game/rules";
import { BOUNDS, DEFAULT_SETTINGS, usesCustomPool } from "../../game/settings";
import type { Intent, SpardleSettings } from "../../game/types";
import { MAX_WORD_LENGTH } from "../../game/types";
import { createLogger } from "../../log";
import { SpardleElement } from "../app/SpardleElement";

const log = createLogger("settings");

/** Where the owner's preferred rules are remembered between sessions. Per client,
 *  like the legacy's route-scoped localStorage container. */
const STORAGE_KEY = "spardle:settings";

/** The legacy CSV cap. Enforced before reading so a huge file is refused fast. */
const MAX_CSV_BYTES = 1024 * 1024;

/** How long the destructive Reset button stays armed. The legacy window. */
const RESET_ARM_MS = 3000;

@customElement("sp-settings-drawer")
export class SpSettingsDrawer extends SpardleElement {
  @property({ attribute: false }) settings!: Readonly<SpardleSettings>;
  @property({ attribute: false }) availableLengths: readonly number[] = [];
  @property({ type: Number }) customWordPoolCount = 0;
  @property({ type: Boolean }) open = false;

  /** The typed pool's text. Local, because the authority only reports its SIZE —
   *  the words are secret from every client, the owner's own browser included
   *  once they have been sent. */
  @state() private poolText = "";
  @state() private csvName: string | null = null;
  @state() private csvError: string | null = null;
  @state() private resetArmed = false;

  private resetTimer = 0;

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.clearTimeout(this.resetTimer);
  }

  // ── Intent plumbing ───────────────────────────────────────────────────

  private emit(intent: Intent): void {
    this.dispatchEvent(
      new CustomEvent<Intent>("sp-intent", { detail: intent, bubbles: true, composed: true }),
    );
  }

  private patch(settings: Partial<SpardleSettings>): void {
    this.emit({ kind: "updateSettings", settings });
    // Persist the owner's PREFERENCE, not the authoritative result. The two can
    // differ (the authority clamps), which is fine: the next load is re-normalised
    // on arrival anyway.
    this.persist({ ...this.settings, ...settings });
  }

  private setPool(words: string[]): void {
    this.emit({ kind: "setCustomPool", words });
  }

  // ── Persistence ───────────────────────────────────────────────────────

  /**
   * Load the owner's saved rules and push them as one intent.
   *
   * Called by the lobby view once, when this client is the owner and the phase is
   * Lobby. Deliberately does NOT restore the custom pool: the legacy excluded it
   * from persistence too, because a stale word list silently overriding a
   * freshly-chosen dictionary source is worse than retyping it.
   */
  restoreSaved(): void {
    let raw: string | null;
    try {
      raw = window.localStorage.getItem(STORAGE_KEY);
    } catch {
      return; // private mode, or storage disabled — defaults are fine
    }
    if (raw === null) return;
    try {
      const saved = JSON.parse(raw) as unknown;
      if (typeof saved !== "object" || saved === null) return;
      // Sent as a partial patch, so an old payload missing newer keys keeps the
      // defaults for them rather than writing `undefined` across the wire.
      this.emit({ kind: "updateSettings", settings: saved as Partial<SpardleSettings> });
      log.debug("restored saved match rules");
    } catch {
      log.warn("saved match rules were unreadable; using defaults");
    }
  }

  private persist(settings: SpardleSettings): void {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch {
      // Quota or private mode. Losing a preference is not worth surfacing.
    }
  }

  // ── Reset ─────────────────────────────────────────────────────────────

  /** Two-step confirm, so a stray click cannot wipe the whole configuration. */
  private onReset(): void {
    if (!this.resetArmed) {
      this.resetArmed = true;
      window.clearTimeout(this.resetTimer);
      this.resetTimer = window.setTimeout(() => {
        this.resetArmed = false;
      }, RESET_ARM_MS);
      return;
    }
    window.clearTimeout(this.resetTimer);
    this.resetArmed = false;
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* nothing to clean up */
    }
    // A FULL patch, not an empty one: a partial would leave whatever the owner had
    // already changed in place, which is the opposite of "reset". `DEFAULT_SETTINGS`
    // is typed as the complete record, so spreading it is exhaustive by
    // construction — adding a setting cannot leave a stale value behind here.
    this.poolText = "";
    this.csvName = null;
    this.csvError = null;
    this.setPool([]);
    this.emit({ kind: "updateSettings", settings: { ...DEFAULT_SETTINGS } });
  }

  // ── Custom pool input ─────────────────────────────────────────────────

  /** Split on newlines OR commas, exactly as the legacy textarea and CSV parser
   *  both did, so a pasted CSV line works in the typed box too. */
  private parsePool(text: string): string[] {
    return text
      .split(/[\n\r,]+/)
      .map((w) => w.trim().toLowerCase())
      .filter((w) => w.length > 0 && w.length <= MAX_WORD_LENGTH);
  }

  private onPoolInput(event: Event): void {
    const text = (event.target as HTMLTextAreaElement).value;
    this.poolText = text;
    this.setPool(this.parsePool(text));
  }

  private async onCsvChange(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    // Clear the input either way, so re-picking the same file fires again.
    input.value = "";
    if (!file) return;

    if (file.size > MAX_CSV_BYTES) {
      this.csvError = "File too large (max 1MB).";
      this.csvName = null;
      return;
    }

    let text: string;
    try {
      text = await file.text();
    } catch {
      this.csvError = "Failed to read file.";
      this.csvName = null;
      return;
    }

    const words = this.parsePool(text);
    this.csvName = file.name;
    this.csvError =
      words.length === 0
        ? "No usable words found."
        : words.length > MAX_CUSTOM_POOL_WORDS
          ? `Using the first ${MAX_CUSTOM_POOL_WORDS} of ${words.length} words.`
          : null;
    this.poolText = words.join("\n");
    this.setPool(words);
  }

  // ── Render ────────────────────────────────────────────────────────────

  override render(): TemplateResult {
    const s = this.settings;
    const lengths = this.availableLengths.length > 0 ? this.availableLengths : [5];

    return html`
      ${
        this.open
          ? html`<button
              class="spd-backdrop"
              aria-label="Close match rules"
              @click=${() => this.dispatchEvent(new CustomEvent("sp-close", { bubbles: true }))}
            ></button>`
          : nothing
      }
      <aside
        class=${`spd-drawer ${this.open ? "is-open" : ""}`}
        aria-label="Match rules"
        aria-hidden=${this.open ? "false" : "true"}
      >
        <div class="spd-drawer-head">
          <h2 class="spd-drawer-title">Match Rules</h2>
          <button
            class="spd-drawer-close"
            title="Close"
            @click=${() => this.dispatchEvent(new CustomEvent("sp-close", { bubbles: true }))}
          >
            ✕
          </button>
        </div>

        <div class="spd-drawer-body">
          ${this.renderWordPool(s, lengths)} ${this.renderRoundsAndTiming(s)}
          ${this.renderWinCondition(s)}

          <div class="spd-drawer-foot">
            <button
              class=${`spd-btn spd-btn-sm ${this.resetArmed ? "spd-btn-danger" : "spd-btn-ghost"}`}
              @click=${() => this.onReset()}
            >
              ${this.resetArmed ? "⚠ Click again to confirm" : "↺ Reset to defaults"}
            </button>
          </div>
        </div>
      </aside>
    `;
  }

  private renderWordPool(s: Readonly<SpardleSettings>, lengths: readonly number[]): TemplateResult {
    return html`
      <section>
        <h3 class="spd-section-title">Word Pool</h3>
        <div class="spd-field-grid">
          <label class="spd-field">
            <span>Source</span>
            <select
              .value=${s.wordSource}
              @change=${(e: Event) =>
                this.patch({
                  wordSource: (e.target as HTMLSelectElement)
                    .value as SpardleSettings["wordSource"],
                })}
            >
              <option value="nyt">NYT Standard</option>
              <option value="full">Full Dictionary</option>
              <option value="host">Host Defined</option>
              <option value="csv">CSV Upload</option>
            </select>
          </label>

          <label class="spd-field">
            <span>Order</span>
            <select
              .value=${s.wordOrder}
              @change=${(e: Event) =>
                this.patch({
                  wordOrder: (e.target as HTMLSelectElement).value as SpardleSettings["wordOrder"],
                })}
            >
              <option value="random-no-repeats">Random (no repeats)</option>
              <option value="random-with-repeats">Random (with repeats)</option>
              <option value="list">List order</option>
              <option value="reverse-list">Reverse list order</option>
            </select>
          </label>

          ${s.wordSource === "full" ? this.renderLengthControls(s, lengths) : nothing}
          ${s.wordSource === "host" ? this.renderTypedPool() : nothing}
          ${s.wordSource === "csv" ? this.renderCsvPicker() : nothing}
          ${
            usesCustomPool(s.wordSource)
              ? html`<p class="spd-hint spd-field-full">
                  ${
                  this.customWordPoolCount > 0
                    ? html`<span class="spd-hint-ok"
                        >${this.customWordPoolCount}
                        word${this.customWordPoolCount === 1 ? "" : "s"} in the pool</span
                      >`
                    : html`<span class="spd-hint-error">
                        Add at least one word — the match cannot start with an empty pool.
                      </span>`
                }
                </p>`
              : nothing
          }
        </div>
      </section>
    `;
  }

  private renderLengthControls(
    s: Readonly<SpardleSettings>,
    lengths: readonly number[],
  ): TemplateResult {
    return html`
      <label class="spd-field spd-field-row">
        <span>Constant word length</span>
        <input
          type="checkbox"
          .checked=${s.constantWordLength}
          @change=${(e: Event) =>
            this.patch({ constantWordLength: (e.target as HTMLInputElement).checked })}
        />
      </label>

      ${
        s.constantWordLength
          ? html`<label class="spd-field">
              <span>Word length</span>
              <select
                .value=${String(s.targetWordLength)}
                @change=${(e: Event) =>
                this.patch({ targetWordLength: Number((e.target as HTMLSelectElement).value) })}
              >
                ${lengths.map((n) => html`<option value=${n}>${n}</option>`)}
              </select>
            </label>`
          : html`
              <label class="spd-field">
                <span>Min length</span>
                <select
                  .value=${String(s.minWordLength)}
                  @change=${(e: Event) =>
                  this.patch({ minWordLength: Number((e.target as HTMLSelectElement).value) })}
                >
                  ${lengths.map((n) => html`<option value=${n}>${n}</option>`)}
                </select>
              </label>
              <label class="spd-field">
                <span>Max length</span>
                <select
                  .value=${String(s.maxWordLength)}
                  @change=${(e: Event) =>
                  this.patch({ maxWordLength: Number((e.target as HTMLSelectElement).value) })}
                >
                  ${lengths.map((n) => html`<option value=${n}>${n}</option>`)}
                </select>
              </label>
            `
      }
    `;
  }

  private renderTypedPool(): TemplateResult {
    return html`
      <label class="spd-field spd-field-full">
        <span>Custom words (one per line)</span>
        <textarea
          rows="6"
          spellcheck="false"
          .value=${this.poolText}
          @input=${(e: Event) => this.onPoolInput(e)}
        ></textarea>
        <p class="spd-hint">
          Up to ${MAX_WORD_LENGTH} characters each, ${MAX_CUSTOM_POOL_WORDS} words total. Pool words
          are always accepted as guesses, even if they are not real words.
        </p>
      </label>
    `;
  }

  private renderCsvPicker(): TemplateResult {
    return html`
      <label class="spd-field spd-field-full">
        <span>CSV file (max 1MB)</span>
        <div class="spd-file">
          <input
            type="file"
            accept=".csv,.txt,text/csv,text/plain"
            @change=${(e: Event) => void this.onCsvChange(e)}
          />
          <span class="spd-file-button">Choose file</span>
          <span class="spd-file-name">${this.csvName ?? "No file chosen"}</span>
        </div>
        ${
          this.csvError !== null
            ? html`<p class="spd-hint spd-hint-error">${this.csvError}</p>`
            : nothing
        }
      </label>
    `;
  }

  private renderRoundsAndTiming(s: Readonly<SpardleSettings>): TemplateResult {
    const unlimited = s.roundTimer <= 0;
    return html`
      <section>
        <h3 class="spd-section-title">Rounds &amp; Timing</h3>
        <div class="spd-field-grid">
          <label class="spd-field">
            <span>Total rounds</span>
            <input
              type="number"
              min=${BOUNDS.totalRounds.min}
              max=${BOUNDS.totalRounds.max}
              .value=${String(s.totalRounds)}
              @change=${(e: Event) =>
                this.patch({ totalRounds: Number((e.target as HTMLInputElement).value) })}
            />
          </label>

          <label class="spd-field">
            <span>Round timer (seconds)</span>
            <input
              type="number"
              min=${BOUNDS.roundTimer.min}
              max=${BOUNDS.roundTimer.max}
              step=${BOUNDS.roundTimer.step}
              ?disabled=${unlimited}
              .value=${String(unlimited ? 180 : s.roundTimer)}
              @change=${(e: Event) =>
                this.patch({ roundTimer: Number((e.target as HTMLInputElement).value) })}
            />
          </label>

          <label class="spd-field spd-field-row">
            <span>Unlimited timer</span>
            <input
              type="checkbox"
              .checked=${unlimited}
              @change=${(e: Event) =>
                // 0 is a MODE, not a duration — see `clampRoundTimer`. Turning it
                // off restores the 3-minute default rather than the clamp floor.
                this.patch({ roundTimer: (e.target as HTMLInputElement).checked ? 0 : 180 })}
            />
          </label>

          <label class="spd-field">
            <span>Between rounds (seconds)</span>
            <input
              type="number"
              min=${BOUNDS.transitionDuration.min}
              max=${BOUNDS.transitionDuration.max}
              .value=${String(s.transitionDuration)}
              @change=${(e: Event) =>
                this.patch({ transitionDuration: Number((e.target as HTMLInputElement).value) })}
            />
          </label>
        </div>
      </section>
    `;
  }

  private renderWinCondition(s: Readonly<SpardleSettings>): TemplateResult {
    return html`
      <section>
        <h3 class="spd-section-title">Win Condition</h3>
        <div class="spd-field-grid">
          <label class="spd-field">
            <span>Mode</span>
            <select
              .value=${s.winCondition}
              @change=${(e: Event) =>
                this.patch({
                  winCondition: (e.target as HTMLSelectElement)
                    .value as SpardleSettings["winCondition"],
                })}
            >
              <option value="sprinter">Sprinter (first to solve)</option>
              <option value="tactician">Tactician (fewest guesses)</option>
            </select>
          </label>

          <label class="spd-field">
            <span>Difficulty (k)</span>
            <select
              .value=${String(s.difficultyMultiplier)}
              @change=${(e: Event) =>
                this.patch({
                  difficultyMultiplier: Number((e.target as HTMLSelectElement).value),
                })}
            >
              <option value="1">Gentle (k = 1)</option>
              <option value="2">Standard (k = 2)</option>
              <option value="3">Brutal (k = 3)</option>
            </select>
          </label>

          ${this.toggle("Hard mode", s.hardMode, (v) => this.patch({ hardMode: v }))}
          ${this.toggle("Wait for all players", s.waitForAll, (v) => this.patch({ waitForAll: v }))}
          ${this.toggle("Reveal answer", s.revealAnswer, (v) => this.patch({ revealAnswer: v }))}
          ${this.toggle("Dictionary fallback", s.allowDictionaryFallback, (v) =>
            this.patch({ allowDictionaryFallback: v }),
          )}
          ${this.toggle("Allow compound words", s.allowCompoundWords, (v) =>
            this.patch({ allowCompoundWords: v }),
          )}
        </div>
      </section>
    `;
  }

  private toggle(
    label: string,
    value: boolean,
    onChange: (value: boolean) => void,
  ): TemplateResult {
    return html`
      <label class="spd-field spd-field-row">
        <span>${label}</span>
        <input
          type="checkbox"
          .checked=${value}
          @change=${(e: Event) => onChange((e.target as HTMLInputElement).checked)}
        />
      </label>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sp-settings-drawer": SpSettingsDrawer;
  }
}
