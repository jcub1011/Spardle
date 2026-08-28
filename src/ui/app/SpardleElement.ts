/*
 * Shared base for every UI component. Two decisions live here:
 *
 *  1. LIGHT DOM (`createRenderRoot` returns `this`). Not just a convenience: every
 *     animation in this game is a document-level `@keyframes`, and keyframes do NOT
 *     cross a shadow boundary. A component with its own shadow root would reference
 *     `spd-flip` / `spd-shake` / `spd-slam` and silently animate nothing — a bug
 *     that renders perfectly and only looks slightly dead.
 *
 *  2. Auto-cleaned event subscriptions — `listen()` registers an unsubscribe that is
 *     run on disconnect, so components never leak controller listeners.
 */

import { LitElement } from "lit";
import type { Emitter } from "../../game/emitter";

export class SpardleElement extends LitElement {
  private subs: Array<() => void> = [];

  /** Light DOM — see the note at the top of this file. */
  protected override createRenderRoot(): HTMLElement {
    return this;
  }

  /** Subscribe to an emitter event; auto-unsubscribed on disconnect / clearSubs. */
  protected listen<Events, K extends keyof Events>(
    emitter: Emitter<Events>,
    event: K,
    fn: (payload: Events[K]) => void,
  ): void {
    this.subs.push(emitter.on(event, fn));
  }

  /** Drop all current subscriptions (call before re-binding a new controller). */
  protected clearSubs(): void {
    for (const u of this.subs) u();
    this.subs = [];
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.clearSubs();
  }
}
