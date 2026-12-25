import type { Juice } from './assets';

const rand = (min: number, max: number) => min + Math.random() * (max - min);
const TAU = Math.PI * 2;
const GRAVITY = 1500; // px/s²
const MAX_PARTICLES = 420;

function makeCanvas(width: number, height = width) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return { canvas, ctx: canvas.getContext('2d')! };
}

/** A see-through bead of juice: thin in the middle, denser at the lower rim, one glint. */
function dropSprite({ base, light, dark }: Juice) {
  const { canvas, ctx } = makeCanvas(32);
  const body = ctx.createRadialGradient(14, 12, 1, 16, 16, 15);
  body.addColorStop(0, `${light}E6`);
  body.addColorStop(0.35, `${base}D9`);
  body.addColorStop(0.85, `${base}F2`);
  body.addColorStop(1, `${dark}99`);
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.arc(16, 16, 14.5, 0, TAU);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,.8)';
  ctx.beginPath();
  ctx.ellipse(11.5, 10, 2.6, 1.6, -0.6, 0, TAU);
  ctx.fill();
  return canvas;
}

/** A flying drop: round head on the right, tail thinning out behind it. */
function streakSprite({ base, light }: Juice) {
  const { canvas, ctx } = makeCanvas(72, 20);
  const body = ctx.createLinearGradient(0, 0, 72, 0);
  body.addColorStop(0, `${base}00`);
  body.addColorStop(0.45, `${base}B3`);
  body.addColorStop(1, `${base}F2`);
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.moveTo(1, 10);
  ctx.bezierCurveTo(30, 8, 46, 2, 61, 2);
  ctx.arc(61, 10, 8, -Math.PI / 2, Math.PI / 2);
  ctx.bezierCurveTo(46, 18, 30, 12, 1, 10);
  ctx.fill();
  ctx.fillStyle = `${light}CC`;
  ctx.beginPath();
  ctx.ellipse(57, 6.8, 8, 2, 0, 0, TAU);
  ctx.fill();
  return canvas;
}

function softSprite(inner: string, outer: string) {
  const { canvas, ctx } = makeCanvas(64);
  const glow = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  glow.addColorStop(0, inner);
  glow.addColorStop(1, outer);
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 64, 64);
  return canvas;
}

/**
 * One wet splash, thrown towards +x. The outline is a union of overlapping circles
 * (a lumpy pool, tapering fingers with beads on the end), which is how liquid pulls apart.
 */
function splashSprite({ base, light, dark }: Juice) {
  const size = 360;
  const c = size / 2;
  const mask = makeCanvas(size);
  const dot = (x: number, y: number, r: number) => {
    mask.ctx.beginPath();
    mask.ctx.arc(x, y, r, 0, TAU);
    mask.ctx.fill();
  };

  for (let i = 0; i < 16; i++) {
    const a = rand(0, TAU);
    const r = rand(8, 40);
    dot(c + Math.cos(a) * r * 1.2, c + Math.sin(a) * r, rand(20, 36));
  }
  const fingers = Math.round(rand(13, 18));
  for (let i = 0; i < fingers; i++) {
    const a = ((i + rand(-0.4, 0.4)) / fingers) * TAU;
    const forward = 1 + 0.35 * Math.cos(a);
    const reach = Math.min(168, (Math.random() < 0.45 ? rand(105, 140) : rand(68, 100)) * forward);
    const root = rand(9, 17);
    const bend = rand(-0.16, 0.16);
    const neck = rand(1.4, 3.2);
    for (let r = 40; r < reach; r += 1.5) {
      const p = (r - 40) / (reach - 40);
      dot(c + Math.cos(a + bend * p) * r, c + Math.sin(a + bend * p) * r, neck + (root - neck) * (1 - p) ** 2.2);
    }
    const tip = a + bend;
    dot(c + Math.cos(tip) * reach, c + Math.sin(tip) * reach, neck + rand(1.5, 5));
    if (Math.random() < 0.6) {
      const beyond = Math.min(174, reach + rand(10, 26));
      dot(c + Math.cos(tip) * beyond, c + Math.sin(tip) * beyond, rand(1.5, 4.5));
    }
  }

  const tint = (color: string | CanvasGradient, cutX = 0, cutY = 0) => {
    const layer = makeCanvas(size);
    layer.ctx.drawImage(mask.canvas, 0, 0);
    if (cutX || cutY) {
      layer.ctx.globalCompositeOperation = 'destination-out';
      layer.ctx.drawImage(mask.canvas, cutX, cutY);
    }
    layer.ctx.globalCompositeOperation = 'source-in';
    layer.ctx.fillStyle = color;
    layer.ctx.fillRect(0, 0, size, size);
    return layer.canvas;
  };

  const { canvas, ctx } = makeCanvas(size);
  // Thin film in the middle lets the wood show through; thicker towards the rim
  const film = ctx.createRadialGradient(c, c, 5, c, c, 150);
  film.addColorStop(0, `${base}BF`);
  film.addColorStop(0.35, `${base}D9`);
  film.addColorStop(1, `${base}F2`);
  ctx.drawImage(tint(film), 0, 0);
  ctx.globalAlpha = 0.4;
  ctx.drawImage(tint(dark, -2, -3), 0, 0);
  ctx.globalAlpha = 0.75;
  ctx.drawImage(tint(light, 1.5, 2.5), 0, 0);

  ctx.globalCompositeOperation = 'source-atop';
  const sheen = ctx.createRadialGradient(c - 24, c - 26, 2, c - 24, c - 26, 46);
  sheen.addColorStop(0, light);
  sheen.addColorStop(1, `${light}00`);
  ctx.globalAlpha = 0.45;
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#fff';
  for (let i = 0; i < 6; i++) {
    ctx.globalAlpha = rand(0.35, 0.7);
    ctx.beginPath();
    ctx.ellipse(c + rand(-50, 25), c + rand(-45, 20), rand(3, 9), rand(1.2, 2.6), -0.6, 0, TAU);
    ctx.fill();
  }
  return canvas;
}

interface JuiceArt {
  juice: Juice;
  drop: HTMLCanvasElement;
  streak: HTMLCanvasElement;
  mist: HTMLCanvasElement;
  splashes: HTMLCanvasElement[];
}

interface Particle {
  sprite: HTMLCanvasElement;
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  stretch: number; // how much speed draws it out into a streak
  gravity: number;
  drag: number;
  grow: number;
  age: number;
  life: number;
  alpha: number;
}

interface Splash {
  art: JuiceArt;
  sprite: HTMLCanvasElement;
  x: number;
  y: number;
  size: number;
  angle: number;
  bornAt: number;
  drips: { x: number; y: number; width: number; length: number; delay: number }[];
}

export const SPLASH_MS = 3000;

/** Everything wet or burning. Sprites are drawn once up front; frames only blit them. */
export class JuiceLayer {
  private art = new Map<Juice, JuiceArt>();
  private particles: Particle[] = [];
  private splashes: Splash[] = [];
  private fire = softSprite('rgba(255,214,102,1)', 'rgba(255,70,0,0)');
  private smoke = softSprite('rgba(34,28,25,.75)', 'rgba(34,28,25,0)');
  private spark = softSprite('rgba(255,250,220,1)', 'rgba(255,150,20,0)');
  /** 1 = full detail; lowered by the engine on phones that can't keep up */
  detail = 1;

  prepare(juice: Juice) {
    this.art.set(juice, {
      juice,
      drop: dropSprite(juice),
      streak: streakSprite(juice),
      mist: softSprite(`${juice.light}88`, `${juice.base}00`),
      splashes: [splashSprite(juice), splashSprite(juice), splashSprite(juice)],
    });
  }

  get busy() {
    return this.particles.length > 0;
  }

  clear() {
    this.particles = [];
    this.splashes = [];
  }

  private add(sprite: HTMLCanvasElement, x: number, y: number, angle: number, speed: number, rest: Partial<Particle>) {
    if (this.particles.length >= MAX_PARTICLES) return;
    this.particles.push({
      sprite, x, y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      size: 6, stretch: 0, gravity: GRAVITY, drag: 1.2, grow: 0, age: 0, life: 0.6, alpha: 1,
      ...rest,
    });
  }

  /** Juice thrown mostly along the swipe, the rest in every direction. */
  burst(juice: Juice, x: number, y: number, swipeAngle: number, power: number) {
    const art = this.art.get(juice)!;
    const count = (n: number) => Math.round(n * power * this.detail);
    for (let i = count(18); i > 0; i--) {
      this.add(art.streak, x, y, swipeAngle + rand(-0.32, 0.32), rand(420, 1050), {
        size: rand(2.5, 6), stretch: 0.02, life: rand(0.3, 0.55),
      });
    }
    for (let i = count(26); i > 0; i--) {
      const along = Math.random() < 0.55;
      const angle = along ? swipeAngle + rand(-0.8, 0.8) : rand(0, TAU);
      this.add(art.streak, x + rand(-14, 14), y + rand(-14, 14), angle, rand(140, 600), {
        size: rand(3, 9), stretch: 0.01, life: rand(0.45, 0.9),
      });
    }
    for (let i = count(9); i > 0; i--) {
      this.add(art.drop, x + rand(-16, 16), y + rand(-16, 16), rand(0, TAU), rand(60, 320), {
        size: rand(5, 12), life: rand(0.5, 0.95),
      });
    }
    for (let i = count(5); i > 0; i--) {
      this.add(art.mist, x, y, rand(0, TAU), rand(30, 150), {
        size: rand(40, 80), gravity: 120, grow: 110, life: rand(0.25, 0.45), alpha: 0.5,
      });
    }
  }

  /** A few drops leaving a cut opening; called every frame while liquid gushes out. */
  spray(juice: Juice, x: number, y: number, angle: number, strength: number) {
    const art = this.art.get(juice)!;
    for (let i = Math.round(4 * this.detail); i > 0; i--) {
      this.add(art.streak, x + rand(-8, 8), y + rand(-8, 8), angle + rand(-0.42, 0.42), rand(200, 760) * strength, {
        size: rand(2.5, 8), stretch: 0.016, life: rand(0.35, 0.7),
      });
    }
  }

  splash(juice: Juice, x: number, y: number, size: number, swipeAngle: number, now: number) {
    const art = this.art.get(juice)!;
    this.splashes.push({
      art, x, y, size,
      sprite: art.splashes[Math.floor(Math.random() * art.splashes.length)],
      angle: swipeAngle + rand(-0.35, 0.35),
      bornAt: now,
      drips: Array.from({ length: Math.round(rand(3, 5)) }, () => ({
        x: rand(-0.2, 0.2) * size,
        y: rand(0.02, 0.18) * size,
        width: rand(4, 9),
        length: rand(0.25, 0.7) * size,
        delay: rand(120, 600),
      })),
    });
    if (this.splashes.length > 14) this.splashes.shift();
  }

  explode(x: number, y: number) {
    for (let i = Math.round(16 * this.detail); i > 0; i--) {
      this.add(this.smoke, x, y, rand(0, TAU), rand(60, 300), {
        size: rand(60, 110), gravity: -160, drag: 3, grow: 130, life: rand(0.6, 1.1), alpha: 0.8,
      });
    }
    for (let i = Math.round(18 * this.detail); i > 0; i--) {
      this.add(this.fire, x, y, rand(0, TAU), rand(80, 420), {
        size: rand(50, 110), gravity: -60, drag: 4, grow: 60, life: rand(0.22, 0.45),
      });
    }
    for (let i = Math.round(34 * this.detail); i > 0; i--) {
      this.add(this.spark, x, y, rand(0, TAU), rand(350, 1150), {
        size: rand(4, 9), stretch: 0.02, gravity: 900, life: rand(0.35, 0.8),
      });
    }
  }

  fuse(x: number, y: number) {
    this.add(this.spark, x, y, rand(0, TAU), rand(40, 190), {
      size: rand(3, 7), stretch: 0.02, gravity: 300, life: rand(0.12, 0.3),
    });
  }

  drawFuseGlow(ctx: CanvasRenderingContext2D, x: number, y: number) {
    const size = rand(26, 40);
    ctx.drawImage(this.fire, x - size / 2, y - size / 2, size, size);
    ctx.drawImage(this.spark, x - size / 4, y - size / 4, size / 2, size / 2);
  }

  drawSplashes(ctx: CanvasRenderingContext2D, now: number) {
    this.splashes = this.splashes.filter((s) => now - s.bornAt < SPLASH_MS);
    for (const s of this.splashes) {
      const age = now - s.bornAt;
      const pop = 1 - (1 - Math.min(1, age / 110)) ** 3;
      const p = age / SPLASH_MS;
      ctx.save();
      ctx.globalAlpha = 0.95 * (1 - p ** 2.5);
      ctx.translate(s.x, s.y);
      ctx.lineCap = 'round';
      for (const drip of s.drips) {
        const run = Math.min(1, Math.max(0, (age - drip.delay) / 2200));
        if (!run) continue;
        const end = drip.y + drip.length * (1 - (1 - run) ** 2);
        ctx.strokeStyle = s.art.juice.base;
        ctx.lineWidth = drip.width * 0.5;
        ctx.beginPath();
        ctx.moveTo(drip.x, drip.y);
        ctx.lineTo(drip.x, end);
        ctx.stroke();
        const bead = drip.width;
        ctx.drawImage(s.art.drop, drip.x - bead / 2, end - bead * 0.7, bead, bead * 1.35);
      }
      ctx.rotate(s.angle);
      const size = s.size * (0.35 + 0.65 * pop);
      ctx.drawImage(s.sprite, -size / 2, -size / 2, size, size);
      ctx.restore();
    }
  }

  /** Moves and draws in one pass. `transform` is the canvas's base (device pixel) scale. */
  drawParticles(ctx: CanvasRenderingContext2D, dt: number, transform: number) {
    let kept = 0;
    for (const p of this.particles) {
      p.age += dt;
      if (p.age >= p.life) continue;
      this.particles[kept++] = p;
      const slow = Math.exp(-p.drag * dt);
      p.vx *= slow;
      p.vy = p.vy * slow + p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.size += p.grow * dt;

      const fade = 1 - p.age / p.life;
      ctx.globalAlpha = p.alpha * Math.min(1, fade * 1.8);
      if (p.stretch) {
        const speed = Math.hypot(p.vx, p.vy) || 1;
        const cos = p.vx / speed;
        const sin = p.vy / speed;
        const length = p.size * (1 + speed * p.stretch * 0.35);
        const width = p.size * Math.max(0.45, 1 - speed * p.stretch * 0.025);
        ctx.setTransform(cos * transform, sin * transform, -sin * transform, cos * transform, p.x * transform, p.y * transform);
        ctx.drawImage(p.sprite, -length / 2, -width / 2, length, width);
      } else {
        ctx.setTransform(transform, 0, 0, transform, 0, 0);
        ctx.drawImage(p.sprite, p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
      }
    }
    this.particles.length = kept;
    ctx.globalAlpha = 1;
    ctx.setTransform(transform, 0, 0, transform, 0, 0);
  }
}
