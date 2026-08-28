/*
 * Tier 2 of the KnockBox local loop: several `KnockBoxLocalPeer`s in ONE process,
 * running this game's REAL authority module as a virtual `from:"server"` actor.
 *
 * This is the tier that catches what tier 1 cannot, because it exercises the actual
 * module boundary with the emulator's fidelity checks on:
 *   - strict-JSON cloning of every value crossing in or out (a `Set`, an
 *     `undefined`, a class instance or a cycle THROWS)
 *   - `Date` poisoned for the duration of each module call
 *   - the per-recipient projection actually being addressed per peer
 *
 * It also pins the client/module agreement that no type checks: `perRecipient` must
 * be true on BOTH sides, or the client waits forever for deltas that never come.
 */

import { beforeEach, describe, expect, it } from "vitest";
import KnockBoxLocal from "../../addons/knockbox/knockbox-local.js";
import { config as authorityConfig, createAuthority } from "../authority/authority";
import type { Intent } from "../game/types";
import { AuthorityController } from "./authorityController";
import type { KnockBoxTransport } from "./transport";

const { KnockBoxLocalPeer, _resetLocalHubs } = KnockBoxLocal;

const NYT = ["crane", "slate", "prune", "shine", "blade"];
const FULL = [...NYT, "cat", "dogs", "badger", "busy", "waiting"];

let channel = 0;

/** Let the emulator's deferred start-up and message routing settle. */
async function settle(times = 4): Promise<void> {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

interface Peer {
  transport: KnockBoxTransport;
  controller: AuthorityController;
  destroy(): void;
}

function newChannel(): string {
  return `spardle-test-${channel++}`;
}

function makePeers(ids: string[], name: string): Peer[] {
  return ids.map((id) => {
    const peer = new KnockBoxLocalPeer({
      mode: "process",
      channel: name,
      playerId: id,
      displayName: id.toUpperCase(),
      // Only the elected peer actually runs the module; passing it to all of them
      // is what the real plugin config does too.
      authority: createAuthority,
      authorityConfig,
      // Inline lists rather than `url:` — there is no fetch in Node. The emulator
      // indexes them the way the server does, so `pick` ordering matches.
      words: {
        nyt: { words: NYT, caseInsensitive: true },
        full: { words: FULL, caseInsensitive: true },
      },
    });
    const transport = peer as unknown as KnockBoxTransport;
    const controller = new AuthorityController(transport);
    return {
      transport,
      controller,
      destroy: () => {
        controller.destroy();
        peer.destroy();
      },
    };
  });
}

async function connect(ids: string[], name = newChannel()): Promise<Peer[]> {
  const peers = makePeers(ids, name);
  for (const peer of peers) (peer.transport as unknown as { start(): void }).start();
  await settle();
  return peers;
}

/** Send an intent and let the projection come back. */
async function send(peer: Peer, intent: Intent): Promise<void> {
  peer.controller.sendIntent(intent);
  await settle();
}

beforeEach(() => {
  _resetLocalHubs();
});

describe("the emulated server-authoritative path", () => {
  it("gives every peer a server authority and no host", async () => {
    const peers = await connect(["alice", "bob"]);
    try {
      for (const { transport } of peers) {
        // The three facts the template's README warns about: nobody is the host,
        // the authority is the server, and the OWNER is who holds lobby powers.
        expect(transport.authority).toBe("server");
        expect(transport.isHost).toBe(false);
        expect(transport.ownerId).toBe("alice");
      }
      expect(peers[0].controller.isOwner).toBe(true);
      expect(peers[1].controller.isOwner).toBe(false);
    } finally {
      for (const peer of peers) peer.destroy();
    }
  });

  it("delivers a first projection to each peer without an explicit request", async () => {
    const peers = await connect(["alice", "bob"]);
    try {
      for (const { controller } of peers) {
        expect(controller.state.phase).toBe("Lobby");
        // Proof it is a REAL projection and not the pre-snapshot default: the
        // default has no probed dictionary lengths.
        expect(controller.state.availableLengths.length).toBeGreaterThan(0);
      }
    } finally {
      for (const peer of peers) peer.destroy();
    }
  });

  it("runs a full round and projects a DIFFERENT view to each peer", async () => {
    const peers = await connect(["alice", "bob"]);
    const [alice, bob] = peers;
    try {
      await send(alice, {
        kind: "updateSettings",
        settings: {
          wordSource: "nyt",
          wordOrder: "list",
          totalRounds: 1,
          waitForAll: true,
          transitionDuration: 2,
        },
      });
      await send(alice, { kind: "start", ownerPlaysAlong: true });
      expect(alice.controller.state.phase).toBe("RoundIntro");

      // Walk the intro countdown out. There is no server timer in `process` mode, so
      // the tick is driven by the emulator's own loop — nudge it by waiting.
      const deadline = alice.controller.state.phaseExpiresAt!;
      expect(deadline).toBeGreaterThan(0);

      // Find the answer the only legitimate way: guess until one lands.
      await sendUntilPlaying(alice);
      const answer = await findAnswer(alice);
      expect(answer).not.toBeNull();

      // Alice's own board carries the letters.
      expect(alice.controller.state.you!.guesses.some((g) => g.word === answer)).toBe(true);
      // Bob sees Alice's colours but never her words.
      const alicesRow = bob.controller.state.opponents.find((o) => o.id === "alice");
      expect(alicesRow?.hasFinishedRound).toBe(true);
      expect(JSON.stringify(bob.controller.state)).not.toContain(answer!);
    } finally {
      for (const peer of peers) peer.destroy();
    }
  }, 20_000);

  it("carries a rejection to its author and to nobody else", async () => {
    const peers = await connect(["alice", "bob"]);
    const [alice, bob] = peers;
    try {
      await send(alice, {
        kind: "updateSettings",
        settings: {
          wordSource: "nyt",
          wordOrder: "list",
          roundTimer: 0,
          waitForAll: true,
          transitionDuration: 2,
        },
      });
      await send(alice, { kind: "start", ownerPlaysAlong: true });
      await sendUntilPlaying(alice);

      await send(alice, { kind: "guess", word: "zzzzz" });
      expect(alice.controller.state.you!.rejection).toEqual({
        seq: 1,
        message: "Not a valid word.",
      });
      expect(bob.controller.state.you!.rejection).toBeNull();
    } finally {
      for (const peer of peers) peer.destroy();
    }
  }, 20_000);

  it("brings a late joiner up to date with the settings already chosen", async () => {
    const name = newChannel();
    const early = await connect(["alice"], name);
    let late: Peer[] = [];
    try {
      await send(early[0], {
        kind: "updateSettings",
        settings: { wordSource: "nyt", totalRounds: 3, hardMode: true },
      });

      // A second peer joins the lobby that is already configured. The platform
      // re-broadcasts after every roster change, and `KBAuthority` also sends its
      // own `{_kb:"sync"}` on ready — either path must leave the joiner current.
      late = await connect(["cara"], name);

      expect(late[0].controller.state.settings.hardMode).toBe(true);
      expect(late[0].controller.state.settings.totalRounds).toBe(3);
      // And the existing peer now sees them in the roster.
      expect(early[0].controller.players.map((p) => p.id).sort()).toEqual(["alice", "cara"]);
    } finally {
      for (const peer of [...early, ...late]) peer.destroy();
    }
  });

  it("tracks a clock offset from the projection's serverNow", async () => {
    const peers = await connect(["alice"]);
    try {
      // Locally the module and the client share one clock, so the offset is ~0 —
      // what matters is that it is a finite number and not NaN, because it is added
      // to every displayed countdown.
      expect(Number.isFinite(peers[0].controller.clockOffset)).toBe(true);
      expect(Math.abs(peers[0].controller.clockOffset)).toBeLessThan(5_000);
    } finally {
      for (const peer of peers) peer.destroy();
    }
  });

  it("survives the strict-JSON boundary check on every projection", async () => {
    // The emulator strict-clones both directions and THROWS on undefined, a cycle,
    // a Set/Map or a class instance. Getting this far without an exception is the
    // assertion; the explicit check is that state actually flowed.
    const peers = await connect(["alice", "bob"]);
    try {
      await send(peers[0], { kind: "updateSettings", settings: { revealAnswer: false } });
      expect(peers[1].controller.state.settings.revealAnswer).toBe(false);
    } finally {
      for (const peer of peers) peer.destroy();
    }
  });
});

/** Wait for the round-intro countdown to hand over to Playing. */
async function sendUntilPlaying(peer: Peer): Promise<void> {
  for (let i = 0; i < 200 && peer.controller.state.phase !== "Playing"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  expect(peer.controller.state.phase).toBe("Playing");
}

/** Brute-force the answer out of the test dictionary, which is the only way a
 *  client can learn it — proof in itself that the projection withholds it. */
async function findAnswer(peer: Peer): Promise<string | null> {
  for (const candidate of NYT) {
    await send(peer, { kind: "guess", word: candidate });
    const guesses = peer.controller.state.you?.guesses ?? [];
    const last = guesses[guesses.length - 1];
    if (last?.isCorrect) return last.word;
    if (peer.controller.state.phase !== "Playing") break;
  }
  return null;
}
