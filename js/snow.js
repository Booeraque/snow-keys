// snow.js — падающий снег на canvas для экрана-подарка.
// Среди снежинок попадаются розовые сердечки и блёстки.

import { drawHeart, drawSparkle } from './fx.js';

export class Snow {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.flakes = [];
    this.running = false;
    this.lastTime = 0;
    this.calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.frame = (time) => this.draw(time);
    this.resize = () => this.fit();
  }

  /** Подгоняет canvas под размер окна и пересоздаёт снежинки. */
  fit() {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    this.width = this.canvas.clientWidth;
    this.height = this.canvas.clientHeight;
    this.canvas.width = this.width * ratio;
    this.canvas.height = this.height * ratio;
    this.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

    const count = Math.round((this.width * this.height) / (this.calm ? 30000 : 9000));
    this.flakes = Array.from({ length: Math.min(count, 220) }, () => this.makeFlake(true));
  }

  makeFlake(anywhere) {
    const depth = Math.random(); // 0 — далеко (мелкая и медленная), 1 — близко
    return {
      x: Math.random() * this.width,
      y: anywhere ? Math.random() * this.height : -10,
      radius: 0.8 + depth * 2.6,
      speed: 14 + depth * 46,
      sway: 8 + Math.random() * 18,
      phase: Math.random() * Math.PI * 2,
      alpha: 0.35 + depth * 0.55,
      // Каждая седьмая — сердечко, каждая шестая — блёстка, остальное — снег.
      kind: Math.random() < 0.14 ? 'heart' : Math.random() < 0.17 ? 'sparkle' : 'snow',
      color: ['#ff8fc7', '#ffc8e6', '#c3a5ff', '#ffd0a8'][Math.floor(Math.random() * 4)],
    };
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.fit();
    window.addEventListener('resize', this.resize);
    this.lastTime = performance.now();
    requestAnimationFrame(this.frame);
  }

  stop() {
    this.running = false;
    window.removeEventListener('resize', this.resize);
  }

  draw(time) {
    if (!this.running) return;
    const dt = Math.min((time - this.lastTime) / 1000, 0.1);
    this.lastTime = time;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);

    for (let i = 0; i < this.flakes.length; i += 1) {
      const flake = this.flakes[i];
      flake.y += flake.speed * dt * (this.calm ? 0.4 : 1);
      flake.phase += dt * 0.8;
      const x = flake.x + Math.sin(flake.phase) * flake.sway;
      if (flake.y > this.height + 10) this.flakes[i] = this.makeFlake(false);
      ctx.globalAlpha = flake.alpha;
      if (flake.kind === 'heart') {
        ctx.fillStyle = flake.color;
        drawHeart(ctx, x, flake.y, flake.radius * 4.2);
      } else if (flake.kind === 'sparkle') {
        // Блёстка мерцает: размер «дышит» вместе с покачиванием.
        ctx.fillStyle = flake.color;
        drawSparkle(ctx, x, flake.y, flake.radius * (2.2 + Math.sin(flake.phase * 3) * 0.9));
      } else {
        ctx.fillStyle = '#fff6fb';
        ctx.beginPath();
        ctx.arc(x, flake.y, flake.radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
    requestAnimationFrame(this.frame);
  }
}
