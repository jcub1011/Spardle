/*
 * AuthorityController — the ONE controller. It works identically in all three
 * launch modes because all three run the same server-authoritative path: solo and
 * multi-tab emulate the server actor locally by running this game's real
 * `createAuthority`, and the platform launch talks to the real thing.
 *
 * The loop it participates in:
 *
 *   UI ──sendIntent──► KBAuthority ──{_kb:'intent'}──► authority (server)
 *   UI ◄──changed──── currentView ◄──{_kb:'state'}────┘ (from: "server")
 *
 * PER-RECIPIENT MODE CHANGES WHERE THE STATE LIVES. There are no deltas: the
 * authority projects a different snapshot for each member, and `KBAuthority` keeps
 * the one addressed to us in `currentView`. So the model object we hand it is never
 * called — `applyPatch` / `applySnapshot` / `snapshot` all go unused — and we read
 * `currentView` instead of a local replica. `MatchView` is passed only because the
 * constructor requires a model, and it supplies the pre-first-snapshot default.
 */

import KBAuthority from "../../addons/knockbox/kb-authority.js";
import type { KBModel, KnockBoxPlugin } from "../../addons/knockbox/knockbox-phaser";
import { Emitter } from "../game/emitter";
import type { Intent, MatchState, Patch } from "../game/types";
import { DEFAULT_MATCH_STATE, MatchView } from "../game/view";
import { createLogger } from "../log";
import type { ControllerEvents, GameController, ReplicatedState } from "./controller";
import type { KnockBoxTransport } from "./transport";

const log = createLogger("net");

/**
 * Ignore a clock-offset estimate that changes by less than this (ms).
 *
 * `serverNow` arrives stamped before the frame crossed the wire, so every snapshot
 * yields a slightly different offset — mostly the one-way latency. Re-adopting each
 * one would make every countdown jitter by tens of milliseconds a tick. A deadband
 * keeps the displayed timer smooth while still tracking a real drift.
 */
const CLOCK_OFFSET_DEADBAND_MS = 250;

export class AuthorityController implements GameController {
  readonly events = new Emitter<ControllerEvents>();

  private readonly net: KnockBoxTransport;
  private readonly authority: KBAuthority<MatchState, Patch>;
  private readonly fallback = new MatchView();
  private readonly unsubscribe: Array<() => void> = [];
  private offset = 0;

  constructor(net: KnockBoxTransport) {
    this.net = net;

    // Never called in per-recipient mode; see the file header.
    const model: KBModel<MatchState, Patch> = this.fallback;

    // The addon types this parameter as the concrete KnockBoxPlugin. The local
    // testing plugin is a documented drop-in at runtime (same events, properties
    // and methods) but is not nominally assignable — it has no logPlay and its
    // state properties are readonly. One cast, here, is the entire cost of the
    // no-server path. Do NOT "fix" this by shadowing the addon's .d.ts: that file
    // is CLI-managed and would be overwritten by `knockbox addon update`.
    this.authority = new KBAuthority<MatchState, Patch>(
      net as unknown as KnockBoxPlugin,
      model,
      // Matches `config.perRecipient` in the authority module. If these two ever
      // disagree the client waits for deltas the server will never send, and the
      // game sits in an empty lobby forever.
      { perRecipient: true },
    );

    this.authority.events.on("state-changed", this.onStateChanged);
    this.unsubscribe.push(() => this.authority.events.off("state-changed", this.onStateChanged));

    this.on("ready", this.onReady);
    this.on("owner-changed", this.onRosterChanged);
    this.on("player-joined", this.onRosterChanged);
    this.on("player-left", this.onRosterChanged);
    this.on("player-disconnected", this.onRosterChanged);
    this.on("player-connected", this.onRosterChanged);

    // ORDERING GUARD. KBAuthority asks for a snapshot from the transport's `ready`
    // event — but Phaser starts the global plugin inside fx.init(), before this
    // controller exists, so a fast transport (solo, or an already-connected
    // reconnect) can have fired `ready` already. Nobody would then have sent the
    // sync, and the client would sit in an empty Lobby forever.
    //
    // Re-request it with the exact envelope KBAuthority itself sends. A duplicate
    // sync costs one extra snapshot; a missing one costs the whole session.
    if (net.playerId !== null) {
      log.debug("transport was already ready; requesting a snapshot");
      net.sendToHost({ _kb: "sync" });
      this.emitRoster();
    }
  }

  get state(): ReplicatedState {
    // `currentView` is null until the first projection lands; the default keeps the
    // UI on a coherent lobby screen rather than a half-rendered board.
    return this.authority.currentView ?? (DEFAULT_MATCH_STATE as ReplicatedState);
  }

  get playerId(): string {
    return this.net.playerId ?? "";
  }

  get isOwner(): boolean {
    return this.net.isOwner;
  }

  get players(): readonly KnockBoxTransport["players"][number][] {
    return this.net.players;
  }

  get clockOffset(): number {
    return this.offset;
  }

  sendIntent(intent: Intent): void {
    // Fire-and-forget. The authority validates against ITS state, not ours, and a
    // rejected intent broadcasts nothing at all — we simply never see a change.
    this.authority.sendIntent(intent);
  }

  setLobbyOpen(open: boolean): void {
    // Server-enforced: a non-owner's call is ignored rather than failing.
    this.authority.setOpen(open);
  }

  logPlay(metadata: Record<string, unknown>): void {
    // Only the real plugin has this; the local testing peer does not.
    this.net.logPlay?.(metadata);
  }

  destroy(): void {
    for (const off of this.unsubscribe) off();
    this.unsubscribe.length = 0;
    this.authority.destroy();
  }

  /** Subscribe to a transport event and remember how to undo it. */
  private on(event: string, fn: (...args: never[]) => void): void {
    this.net.events.on(event, fn);
    this.unsubscribe.push(() => this.net.events.off(event, fn));
  }

  private readonly onStateChanged = (): void => {
    const state = this.state;
    this.trackClock(state.serverNow);
    this.events.emit("changed", { state });
  };

  /**
   * Re-estimate the server clock offset from a fresh `serverNow`.
   *
   * Deliberately does NOT try to correct for latency (no round-trip timing, no
   * smoothing filter): the only consumer is a countdown displayed to a tenth of a
   * second, and a half-second bias is invisible there. What matters is not drifting
   * and not jittering, which the deadband handles.
   */
  private trackClock(serverNow: number): void {
    if (serverNow === 0) return; // pre-first-snapshot default
    const measured = serverNow - Date.now();
    if (this.offset === 0 || Math.abs(measured - this.offset) > CLOCK_OFFSET_DEADBAND_MS) {
      this.offset = measured;
    }
  }

  private readonly onReady = (): void => {
    log.info(
      `ready — player=${this.playerId} authority=${this.net.authority} ` +
        `owner=${String(this.net.ownerId)} isHost=${this.net.isHost}`,
    );
    if (this.net.authority !== "server") {
      // The game declares "serverAuthority" in GAME.json, so this means the game
      // was installed without its authority module, or on a server too old for it.
      log.warn(`expected server authority but got '${this.net.authority}' — state will not update`);
    }
    this.emitRoster();
  };

  private readonly onRosterChanged = (): void => {
    this.emitRoster();
  };

  private emitRoster(): void {
    this.events.emit("roster", {
      players: this.net.players,
      ownerId: this.net.ownerId,
      isOwner: this.net.isOwner,
    });
  }
}
