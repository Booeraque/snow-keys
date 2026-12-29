// fx.js — блёстки и сердечки: общие фигурки для снега и «салюты»
// поверх страницы (при входе, верной ноте и хорошем результате).

/** Сердечко с центром в (x, y). */
export function drawHeart(ctx, x, y, size) {
  const s = size / 2;
  ctx.beginPath();
  ctx.moveTo(x, y + s * 0.9);
  ctx.bezierCurveTo(x - s * 2.1, y - s * 0.5, x - s * 0.9, y - s * 1.7, x, y - s * 0.6);
  ctx.bezierCurveTo(x + s * 0.9, y - s * 1.7, x + s * 2.1, y - s * 0.5, x, y + s * 0.9);
  ctx.closePath();
  ctx.fill();
}

/** Четырёхлучевая блёстка ✦ с центром в (x, y). */
export function drawSparkle(ctx, x, y, size) {
  const r = size;
  const k = size * 0.22;
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.quadraticCurveTo(x + k, y - k, x + r, y);
  ctx.quadraticCurveTo(x + k, y + k, x, y + r);
  ctx.quadraticCurveTo(x - k, y + k, x - r, y);
  ctx.quadraticCurveTo(x - k, y - k, x, y - r);
  ctx.closePath();
  ctx.fill();
}

const PALETTE = ['#ff4fa3', '#ff8fc7', '#ffc8e6', '#c3a5ff', '#ffd0a8', '#ffffff'];

/** Полноэкранный холст с частицами. Сам останавливается, когда частиц нет. */
export class Sparkles {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.particles = [];
    this.running = false;
    this.lastTime = 0;
    this.calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.frame = (time) => this.draw(time);
    window.addEventListener('resize', () => this.fit());
    this.fit();
    this.raise();
  }

  /**
   * Поднимает холст над всем остальным, включая открытые диалоги.
   * Диалог (showModal) рисуется в «верхнем слое» браузера поверх любого z-index,
   * поэтому холст — это popover: кто открыт последним, тот и сверху.
   */
  raise() {
    if (typeof this.canvas.showPopover !== 'function') return;
    try {
      if (this.canvas.matches(':popover-open')) this.canvas.hidePopover();
      this.canvas.showPopover();
    } catch (error) {
      // Не получилось — блёстки просто останутся под диалогом.
    }
  }

  fit() {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.canvas.width = this.width * ratio;
    this.canvas.height = this.height * ratio;
    this.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  /**
   * Вспышка частиц из точки (x, y) в координатах окна.
   *   count  — сколько частиц
   *   power  — скорость разлёта
   *   hearts — доля сердечек (остальное — блёстки)
   *   upward — лететь в основном вверх (для клавиш)
   */
  burst(x, y, { count = 14, power = 240, hearts = 0.4, upward = false, size = 9 } = {}) {
    if (this.calm) return;
    for (let i = 0; i < count; i += 1) {
      const angle = upward ? -Math.PI / 2 + (Math.random() - 0.5) * 1.5 : Math.random() * Math.PI * 2;
      const speed = power * (0.35 + Math.random() * 0.65);
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        size: size * (0.6 + Math.random() * 0.8),
        life: 0,
        ttl: 0.7 + Math.random() * 0.7,
        heart: Math.random() < hearts,
        color: PALETTE[Math.floor(Math.random() * PALETTE.length)],
        spin: (Math.random() - 0.5) * 6,
      });
    }
    if (this.particles.length > 600) this.particles.splice(0, this.particles.length - 600);
    this.start();
  }

  /** Дождь из сердечек и блёсток сверху — для экрана с результатом. */
  rain(count = 90) {
    if (this.calm) return;
    for (let i = 0; i < count; i += 1) {
      this.particles.push({
        x: Math.random() * this.width,
        y: -20 - Math.random() * this.height * 0.6,
        vx: (Math.random() - 0.5) * 60,
        vy: 120 + Math.random() * 220,
        size: 8 + Math.random() * 12,
        life: 0,
        ttl: 3 + Math.random() * 2,
        heart: Math.random() < 0.6,
        color: PALETTE[Math.floor(Math.random() * PALETTE.length)],
        spin: (Math.random() - 0.5) * 4,
        floaty: true,
      });
    }
    this.start();
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.lastTime = performance.now();
    requestAnimationFrame(this.frame);
  }

  draw(time) {
    const dt = Math.min((time - this.lastTime) / 1000, 0.05);
    this.lastTime = time;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);

    this.particles = this.particles.filter((p) => p.life < p.ttl && p.y < this.height + 40);
    for (const p of this.particles) {
      p.life += dt;
      if (!p.floaty) {
        p.vy += 520 * dt; // гравитация
        p.vx *= 1 - 1.5 * dt;
      }
      p.x += p.vx * dt + (p.floaty ? Math.sin(p.life * 3 + p.spin) * 0.6 : 0);
      p.y += p.vy * dt;
      const fade = 1 - p.life / p.ttl;
      ctx.globalAlpha = Math.min(1, fade * 1.6);
      ctx.fillStyle = p.color;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.spin * p.life);
      if (p.heart) drawHeart(ctx, 0, 0, p.size * 1.2);
      else drawSparkle(ctx, 0, 0, p.size * (0.6 + fade * 0.5));
      ctx.restore();
    }
    ctx.globalAlpha = 1;

    if (this.particles.length === 0) {
      this.running = false;
      return;
    }
    requestAnimationFrame(this.frame);
  }
}
