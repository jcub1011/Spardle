/*
 * The one Phaser scene. It renders nothing structural — the board, the keyboard and
 * every panel are Lit and CSS — only canvas-worthy juice: a particle burst when you
 * solve, and a confetti cannon when you win the match.
 *
 * It runs on a full-window transparent canvas layered ABOVE the DOM with
 * `pointer-events: none`, at `Scale.RESIZE` and displayScale 1, so its coordinates
 * are viewport CSS pixels — a DOM rect's centre maps straight on with no conversion.
 */

import Phaser from "phaser";
import { COLORS, CONFETTI_COLORS } from "../../theme";

type Emitter = Phaser.GameObjects.Particles.ParticleEmitter;

export class FxScene extends Phaser.Scene {
  private burst!: Emitter;
  private confetti!: Emitter;

  constructor() {
    super("Fx");
  }

  create(): void {
    this.makeTextures();

    // Soft round glow particles — the workhorse for solve bursts.
    this.burst = this.add.particles(0, 0, "fx-dot", {
      speed: { min: 80, max: 260 },
      angle: { min: 0, max: 360 },
      scale: { start: 0.9, end: 0 },
      alpha: { start: 1, end: 0 },
      lifespan: { min: 380, max: 720 },
      blendMode: "ADD",
      emitting: false,
    });
    this.burst.setDepth(10);

    // Confetti: rectangles thrown UPWARD with gravity, so they arc and fall rather
    // than radiating like the burst. No ADD blend — confetti should read as paper,
    // not light.
    this.confetti = this.add.particles(0, 0, "fx-chip", {
      speed: { min: 260, max: 620 },
      angle: { min: -125, max: -55 },
      gravityY: 900,
      scale: { min: 0.6, max: 1.2 },
      rotate: { min: 0, max: 360 },
      alpha: { start: 1, end: 0.9 },
      lifespan: { min: 1400, max: 2400 },
      emitting: false,
    });
    this.confetti.setDepth(11);
  }

  /** Build the particle textures procedurally, so the FX layer loads no assets and
   *  cannot be delayed by a slow network. */
  private makeTextures(): void {
    const dot = this.make.graphics({ x: 0, y: 0 }, false);
    dot.fillStyle(0xffffff, 1);
    dot.fillCircle(16, 16, 7);
    dot.fillStyle(0xffffff, 0.35);
    dot.fillCircle(16, 16, 14);
    dot.generateTexture("fx-dot", 32, 32);
    dot.destroy();

    // A small rectangle, tinted per-particle at emit time.
    const chip = this.make.graphics({ x: 0, y: 0 }, false);
    chip.fillStyle(0xffffff, 1);
    chip.fillRect(0, 0, 10, 16);
    chip.generateTexture("fx-chip", 10, 16);
    chip.destroy();
  }

  // ── Public effects (driven via the fx facade) ─────────────────────────────

  burstAt(x: number, y: number, intensity: number, color: number = COLORS.mint): void {
    const i = Phaser.Math.Clamp(intensity, 0, 1);
    const dots = Math.round(8 + i * 26);
    this.burst.setParticleTint(color);
    this.burst.explode(dots, x, y);
  }

  /**
   * A celebration blast. Fired in several tinted volleys rather than one, because a
   * single emitter can only carry one tint at a time — this is what makes the
   * confetti multi-coloured.
   */
  confettiCannon(x: number, y: number, count: number): void {
    const perColor = Math.max(1, Math.round(count / CONFETTI_COLORS.length));
    for (const color of CONFETTI_COLORS) {
      this.confetti.setParticleTint(color);
      this.confetti.explode(perColor, x, y);
    }
  }
}
