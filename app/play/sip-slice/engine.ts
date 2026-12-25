import type { ItemSpawn } from '@/lib/bottleTypes';
import { playBladeSwoosh, playComboChime, playTimerWarningTick } from '@/lib/sound';
import { Juice, LoadedSprite, SpriteId, SpriteSet, spriteFor } from './assets';
import { JuiceLayer } from './juice';
import { playBoom, playSlice, resumeSounds } from './sounds';

export const GAME_SECONDS = 30;

const GAME_MS = GAME_SECONDS * 1000;
const LAUNCH_MARGIN = 0.13; // launch depth below the screen, deep enough to hide a bottle
const FREEZE_MS = 350; // items hang in the air at time's up before dropping
const END_PAUSE_MS = 1350;
const HIT_STOP_MS = 40;
const HALF_MS = 950;
const TRAIL_POINTS = 20;
const TRAIL_LIFE_MS = 150;
const COMBO_WINDOW_MS = 450;
const MAX_DPR = 2; // sharper than this costs a lot of fill rate for no visible gain
const DEG = Math.PI / 180;
/** Burning end of the fuse in bomb.png, as a fraction of the picture */
const FUSE_TIP = { x: 0.78, y: 0.045 };

export interface GameOutcome {
  slicedIndices: number[];
  bombsHitIndices: number[];
  endedAtMs: number;
}

export interface EngineLayers {
  root: HTMLElement; // receives input
  stage: HTMLElement; // shaken by hits
  flash: HTMLElement;
  combo: HTMLElement;
  canvas: HTMLCanvasElement;
}

interface EngineOptions {
  layers: EngineLayers;
  onScore: (score: number) => void;
  onSecond: (secondsLeft: number) => void;
  onTimeUp: () => void;
  onEnd: (outcome: GameOutcome) => void;
}

/** A sprite resized once for this screen, plus its soft shadow on the wood. */
interface Picture {
  sprite: LoadedSprite;
  whole: HTMLCanvasElement;
  shadow: HTMLCanvasElement;
  width: number;
  height: number;
}

interface LiveItem {
  spawn: ItemSpawn;
  picture: Picture;
  startRotation: number;
  x: number;
  y: number;
  rotation: number;
}

interface Half {
  canvas: HTMLCanvasElement;
  x: number;
  y: number;
  vx: number;
  vy: number;
  rotation: number;
  spin: number;
  age: number;
  // Bottles keep gushing from the cut for a moment
  spray?: { juice: Juice; localX: number; localY: number; localAngle: number };
}

interface Popup {
  text: string;
  color: string;
  size: number;
  x: number;
  y: number;
  bornAt: number;
  duration: number;
}

const rand = (min: number, max: number) => min + Math.random() * (max - min);

function makeCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width);
  canvas.height = Math.ceil(height);
  return canvas;
}

/** Shortest distance between segments a→b and c→d. */
export function segmentDistance(
  ax: number, ay: number, bx: number, by: number,
  cx: number, cy: number, dx: number, dy: number
) {
  const cross = (ox: number, oy: number, px: number, py: number, qx: number, qy: number) =>
    (px - ox) * (qy - oy) - (py - oy) * (qx - ox);
  if (
    cross(ax, ay, bx, by, cx, cy) * cross(ax, ay, bx, by, dx, dy) < 0 &&
    cross(cx, cy, dx, dy, ax, ay) * cross(cx, cy, dx, dy, bx, by) < 0
  ) return 0;

  const toSegment = (px: number, py: number, x1: number, y1: number, x2: number, y2: number) => {
    const lx = x2 - x1;
    const ly = y2 - y1;
    const t = Math.max(0, Math.min(1, ((px - x1) * lx + (py - y1) * ly) / (lx * lx + ly * ly || 1)));
    return Math.hypot(px - x1 - t * lx, py - y1 - t * ly);
  };
  return Math.min(
    toSegment(ax, ay, cx, cy, dx, dy),
    toSegment(bx, by, cx, cy, dx, dy),
    toSegment(cx, cy, ax, ay, bx, by),
    toSegment(dx, dy, ax, ay, bx, by)
  );
}

export class SliceEngine {
  private layers: EngineLayers;
  private ctx: CanvasRenderingContext2D;
  private font: string;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private itemSize = 90;

  private sprites: SpriteSet | null = null;
  private pictures = new Map<SpriteId, Picture>();
  private juice = new JuiceLayer();

  private queue: ItemSpawn[] = [];
  private live: LiveItem[] = [];
  private halves: Half[] = [];
  private spareCanvases: HTMLCanvasElement[] = [];
  private popups: Popup[] = [];
  private sliced: number[] = [];
  private bombs: number[] = [];
  private score = 0;

  // Game clock: performance.now() minus time spent hidden or in a hit-stop
  private startedAt = 0;
  private hiddenAt: number | null = null;
  private frozenUntil = 0;
  private lastFrameAt = 0;
  private slowFrames = 0;
  private frame = 0;
  private secondsLeft = GAME_SECONDS;
  private phase: 'idle' | 'playing' | 'ending' | 'done' = 'idle';

  private touchId: number | null = null;
  private pointerDown = false;
  private trail: { x: number; y: number; at: number }[] = []; // real time, not game time
  private lastSwooshAt = 0;
  private comboCount = 0;
  private lastSliceAt = 0;
  private comboAt: number | null = null;
  private flashAt: number | null = null;
  private shake = { from: 0, duration: 1, size: 0 };
  private reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(private options: EngineOptions) {
    const { layers } = options;
    this.layers = layers;
    this.ctx = layers.canvas.getContext('2d', { willReadFrequently: false })!;
    this.font = getComputedStyle(layers.root).fontFamily;

    this.resize();
    window.addEventListener('resize', this.resize);
    document.addEventListener('visibilitychange', this.onVisibility);
    const active = { passive: false } as const;
    layers.root.addEventListener('touchstart', this.onTouchStart, active);
    layers.root.addEventListener('touchmove', this.onTouchMove, active);
    layers.root.addEventListener('touchend', this.onTouchEnd);
    layers.root.addEventListener('touchcancel', this.onTouchEnd);
    layers.root.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mousemove', this.onMouseMove);
    window.addEventListener('mouseup', this.onMouseUp);
  }

  /** Draws everything reusable ahead of the countdown, so no slice pays for it. */
  prepare(sprites: SpriteSet) {
    if (this.sprites) return;
    this.sprites = sprites;
    this.buildPictures();
    for (const { juice } of Object.values(sprites)) if (juice) this.juice.prepare(juice);
  }

  start(items: ItemSpawn[]) {
    this.queue = [...items].sort((a, b) => a.appear_at_ms - b.appear_at_ms);
    this.startedAt = performance.now();
    this.lastFrameAt = this.startedAt;
    this.phase = 'playing';
    if (document.hidden) this.hiddenAt = this.startedAt;
    else this.frame = requestAnimationFrame(this.tick);
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    this.phase = 'done';
    const { root, stage, flash, combo } = this.layers;
    window.removeEventListener('resize', this.resize);
    document.removeEventListener('visibilitychange', this.onVisibility);
    root.removeEventListener('touchstart', this.onTouchStart);
    root.removeEventListener('touchmove', this.onTouchMove);
    root.removeEventListener('touchend', this.onTouchEnd);
    root.removeEventListener('touchcancel', this.onTouchEnd);
    root.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mousemove', this.onMouseMove);
    window.removeEventListener('mouseup', this.onMouseUp);
    this.juice.clear();
    stage.style.transform = '';
    flash.style.opacity = '0';
    combo.style.opacity = '0';
  }

  // ---------------------------------------------------------------- setup

  private resize = () => {
    const { canvas } = this.layers;
    this.dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
    this.width = canvas.clientWidth;
    this.height = canvas.clientHeight;
    canvas.width = Math.round(this.width * this.dpr);
    canvas.height = Math.round(this.height * this.dpr);
    const itemSize = Math.max(76, Math.min(116, this.width * 0.25));
    if (itemSize !== this.itemSize) {
      this.itemSize = itemSize;
      this.buildPictures();
    }
  };

  private buildPictures() {
    if (!this.sprites) return;
    for (const sprite of Object.values(this.sprites)) {
      const { naturalWidth: w, naturalHeight: h } = sprite.image;
      const fit = (this.itemSize * sprite.scale) / Math.max(w, h);
      const width = w * fit;
      const height = h * fit;

      const whole = makeCanvas(width * this.dpr, height * this.dpr);
      const wholeCtx = whole.getContext('2d')!;
      wholeCtx.imageSmoothingQuality = 'high';
      wholeCtx.drawImage(sprite.image, 0, 0, whole.width, whole.height);

      // Shadow only: the picture itself is drawn off-canvas
      const pad = 24;
      const shadow = makeCanvas(width + pad * 2, height + pad * 2);
      const shadowCtx = shadow.getContext('2d')!;
      shadowCtx.shadowColor = 'rgba(0,0,0,.55)';
      shadowCtx.shadowBlur = 16;
      shadowCtx.shadowOffsetX = 4000;
      shadowCtx.drawImage(sprite.image, pad - 4000, pad, width, height);

      this.pictures.set(sprite.id, { sprite, whole, shadow, width, height });
    }
  }

  // ---------------------------------------------------------------- loop

  private tick = () => {
    const real = performance.now();
    const frameMs = real - this.lastFrameAt;
    this.lastFrameAt = real;
    const frozen = real < this.frozenUntil;
    if (frozen) this.startedAt += frameMs; // the world, timer included, holds still
    const now = real - this.startedAt;
    const dt = frozen ? 0 : Math.min(0.034, frameMs / 1000);

    // Phones that keep missing 45fps get fewer drops
    this.slowFrames = Math.max(0, this.slowFrames + (frameMs > 22 && frameMs < 200 ? 1 : -0.5));
    if (this.slowFrames > 20 && this.juice.detail > 0.4) {
      this.juice.detail -= 0.3;
      this.slowFrames = 0;
    }

    if (this.phase === 'playing') {
      const secondsLeft = Math.max(0, Math.ceil((GAME_MS - now) / 1000));
      if (secondsLeft !== this.secondsLeft) {
        this.secondsLeft = secondsLeft;
        this.options.onSecond(secondsLeft);
        if (secondsLeft > 0 && secondsLeft <= 5) playTimerWarningTick();
      }
      while (this.queue.length && this.queue[0].appear_at_ms <= now) this.launch(this.queue.shift()!);
      if (now >= GAME_MS) this.timeUp();
    }

    this.moveItems(now);
    this.moveHalves(dt);
    this.draw(now, dt, real);
    this.runOverlays(now, real);

    if (this.phase === 'ending' && now >= GAME_MS + END_PAUSE_MS) {
      this.phase = 'done';
      this.options.onEnd({
        slicedIndices: this.sliced,
        bombsHitIndices: this.bombs,
        endedAtMs: GAME_MS,
      });
    }
    const idle =
      this.phase === 'done' && !this.live.length && !this.halves.length && !this.popups.length && !this.juice.busy;
    if (!idle) this.frame = requestAnimationFrame(this.tick);
  };

  private timeUp() {
    this.phase = 'ending';
    this.queue = [];
    this.pointerDown = false;
    this.touchId = null;
    this.options.onTimeUp();
  }

  private launch(spawn: ItemSpawn) {
    const picture = this.pictures.get(spriteFor(spawn.type))!;
    this.live.push({ spawn, picture, startRotation: rand(-25, 25), x: 0, y: 0, rotation: 0 });
  }

  private moveItems(now: number) {
    const { width, height } = this;
    const frozenAt = Math.min(now, GAME_MS);
    const fall = Math.max(0, now - GAME_MS - FREEZE_MS) / 1000;

    this.live = this.live.filter((item) => {
      const { spawn } = item;
      const t = (frozenAt - spawn.appear_at_ms) / 1000;
      const rise = spawn.peak_height_percent / 100 + LAUNCH_MARGIN;
      const g = spawn.velocity_y ** 2 / (2 * rise);
      item.x = (spawn.start_x_percent / 100 + spawn.velocity_x * t) * width;
      item.y = (1 + LAUNCH_MARGIN + spawn.velocity_y * t + 0.5 * g * t * t + 1.6 * fall * fall) * height;
      item.rotation = item.startRotation + spawn.rotation_speed * t;
      return !(item.y > height * (1 + LAUNCH_MARGIN) + 1 && (t > 0.5 || fall > 0));
    });
  }

  private moveHalves(dt: number) {
    this.halves = this.halves.filter((half) => {
      half.age += dt * 1000;
      if (half.age >= HALF_MS) {
        this.spareCanvases.push(half.canvas);
        return false;
      }
      half.vy += 1250 * dt;
      half.x += half.vx * dt;
      half.y += half.vy * dt;
      half.rotation += half.spin * dt;

      if (half.spray && dt > 0 && half.age < 320) {
        const { juice, localX, localY, localAngle } = half.spray;
        const cos = Math.cos(half.rotation * DEG);
        const sin = Math.sin(half.rotation * DEG);
        this.juice.spray(
          juice,
          half.x + localX * cos - localY * sin,
          half.y + localX * sin + localY * cos,
          localAngle + half.rotation * DEG,
          1 - half.age / 420
        );
      }
      return true;
    });
  }

  // ---------------------------------------------------------------- drawing

  private draw(now: number, dt: number, real: number) {
    const { ctx, dpr } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);

    // Splashes stop ageing at time's up so they stay visible behind the result card
    this.juice.drawSplashes(ctx, Math.min(now, GAME_MS));

    for (const { picture, x, y, rotation } of this.live) {
      ctx.save();
      ctx.translate(x + 9, y + 15);
      ctx.rotate(rotation * DEG);
      ctx.drawImage(picture.shadow, -picture.shadow.width / 2, -picture.shadow.height / 2);
      ctx.restore();
    }
    for (const { picture, x, y, rotation } of this.live) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rotation * DEG);
      ctx.drawImage(picture.whole, -picture.width / 2, -picture.height / 2, picture.width, picture.height);
      ctx.restore();
      if (picture.sprite.id === 'bomb') this.drawFuse(picture, x, y, rotation, dt);
    }

    for (const half of this.halves) {
      const p = half.age / HALF_MS;
      const w = half.canvas.width / dpr;
      const h = half.canvas.height / dpr;
      ctx.save();
      ctx.globalAlpha = Math.min(1, (1 - p) * 3);
      ctx.translate(half.x, half.y);
      ctx.rotate(half.rotation * DEG);
      ctx.drawImage(half.canvas, -w / 2, -h / 2, w, h);
      ctx.restore();
    }

    this.juice.drawParticles(ctx, dt, dpr);
    this.drawPopups(now);
    this.drawTrail(real);
  }

  private drawFuse(picture: Picture, x: number, y: number, rotation: number, dt: number) {
    const localX = (FUSE_TIP.x - 0.5) * picture.width;
    const localY = (FUSE_TIP.y - 0.5) * picture.height;
    const cos = Math.cos(rotation * DEG);
    const sin = Math.sin(rotation * DEG);
    const tipX = x + localX * cos - localY * sin;
    const tipY = y + localX * sin + localY * cos;
    this.juice.drawFuseGlow(this.ctx, tipX, tipY);
    if (dt > 0) this.juice.fuse(tipX, tipY);
  }

  private drawPopups(now: number) {
    const { ctx } = this;
    this.popups = this.popups.filter((p) => now - p.bornAt < p.duration);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    for (const popup of this.popups) {
      const p = (now - popup.bornAt) / popup.duration;
      ctx.globalAlpha = 1 - p * p;
      ctx.font = `800 ${popup.size}px ${this.font}`;
      ctx.strokeStyle = 'rgba(0,0,0,.55)';
      ctx.lineWidth = popup.size * 0.16;
      ctx.strokeText(popup.text, popup.x, popup.y - 50 * p);
      ctx.fillStyle = popup.color;
      ctx.fillText(popup.text, popup.x, popup.y - 50 * p);
    }
    ctx.globalAlpha = 1;
  }

  /** Combo banner, bomb flash and screen shake: the few things that live outside the canvas. */
  private runOverlays(now: number, real: number) {
    const { combo, flash, stage } = this.layers;
    if (this.comboAt !== null) {
      const p = (now - this.comboAt) / 800;
      if (p >= 1) {
        this.comboAt = null;
        combo.style.opacity = '0';
      } else {
        const scale = p < 0.2 ? 0.5 + 3.5 * p : p < 0.35 ? 1.2 - ((p - 0.2) / 0.15) * 0.2 : 1;
        combo.style.transform = `scale(${scale})`;
        combo.style.opacity = String(p < 0.5 ? 1 : 2 * (1 - p));
      }
    }
    if (this.flashAt !== null) {
      const p = (now - this.flashAt) / 300;
      flash.style.opacity = String(Math.max(0, 1 - p));
      if (p >= 1) this.flashAt = null;
    }
    if (this.shake.size) {
      const p = (real - this.shake.from) / this.shake.duration;
      if (p >= 1) {
        this.shake.size = 0;
        stage.style.transform = '';
      } else {
        const side = Math.floor((real - this.shake.from) / 50) % 2 ? 1 : -1;
        const reach = this.shake.size * (1 - p * 0.6);
        stage.style.transform = `translate3d(${side * reach}px, ${side * reach * -0.35}px, 0)`;
      }
    }
  }

  private shakeScreen(size: number, duration: number) {
    if (this.reducedMotion || size < this.shake.size) return;
    this.shake = { from: performance.now(), duration, size };
  }

  // ---------------------------------------------------------------- input

  private ignoresInput = () => this.phase !== 'playing' || this.hiddenAt !== null;

  private localPoint(clientX: number, clientY: number) {
    const rect = this.layers.root.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  }

  private onTouchStart = (e: TouchEvent) => {
    if (this.ignoresInput()) return;
    e.preventDefault();
    if (this.touchId !== null) return;
    const touch = e.changedTouches[0];
    this.touchId = touch.identifier;
    this.beginSwipe(touch.clientX, touch.clientY);
  };

  private onTouchMove = (e: TouchEvent) => {
    e.preventDefault(); // stops Safari pull-to-refresh and rubber-banding
    for (const touch of Array.from(e.changedTouches)) {
      if (touch.identifier === this.touchId) this.moveSwipe(touch.clientX, touch.clientY);
    }
  };

  private onTouchEnd = (e: TouchEvent) => {
    if (Array.from(e.changedTouches).some((t) => t.identifier === this.touchId)) {
      this.touchId = null;
      this.pointerDown = false;
    }
  };

  private onMouseDown = (e: MouseEvent) => {
    if (!this.ignoresInput()) this.beginSwipe(e.clientX, e.clientY);
  };
  private onMouseMove = (e: MouseEvent) => this.moveSwipe(e.clientX, e.clientY);
  private onMouseUp = () => {
    this.pointerDown = false;
  };

  private beginSwipe(clientX: number, clientY: number) {
    this.pointerDown = true;
    this.comboCount = 0;
    this.trail = [{ ...this.localPoint(clientX, clientY), at: performance.now() }];
  }

  private moveSwipe(clientX: number, clientY: number) {
    if (!this.pointerDown || this.ignoresInput()) return;
    const real = performance.now();
    const point = { ...this.localPoint(clientX, clientY), at: real };
    const previous = this.trail[this.trail.length - 1] ?? point;
    this.trail.push(point);
    if (this.trail.length > TRAIL_POINTS) this.trail.shift();

    const distance = Math.hypot(point.x - previous.x, point.y - previous.y);
    if (!distance) return;
    if (distance / Math.max(1, real - previous.at) > 0.9 && real - this.lastSwooshAt > 180) {
      this.lastSwooshAt = real;
      playBladeSwoosh();
    }

    const hits = this.live.filter((item) => this.touches(item, previous, point));
    if (hits.length) {
      this.live = this.live.filter((item) => !hits.includes(item));
      const angle = Math.atan2(point.y - previous.y, point.x - previous.x);
      hits.forEach((item) => this.slice(item, angle, previous));
    }
  }

  /** Treats an item as a capsule along its long side, so slim bottles are hit where they look. */
  private touches(item: LiveItem, from: { x: number; y: number }, to: { x: number; y: number }) {
    const { width, height, sprite } = item.picture;
    const radius = Math.min(width, height) * (sprite.id === 'bomb' ? 0.33 : 0.42) + (sprite.id === 'bomb' ? 0 : 9);
    const reach = Math.max(0, Math.max(width, height) / 2 - Math.min(width, height) * 0.42);
    const axis = item.rotation * DEG + (height > width ? Math.PI / 2 : 0);
    const ax = Math.cos(axis) * reach;
    const ay = Math.sin(axis) * reach;
    return (
      segmentDistance(from.x, from.y, to.x, to.y, item.x - ax, item.y - ay, item.x + ax, item.y + ay) <= radius
    );
  }

  private onVisibility = () => {
    if (!document.hidden) resumeSounds();
    if (this.phase === 'idle' || this.phase === 'done') return;
    if (document.hidden) {
      if (this.hiddenAt !== null) return;
      this.hiddenAt = performance.now();
      this.pointerDown = false;
      this.touchId = null;
      cancelAnimationFrame(this.frame);
    } else if (this.hiddenAt !== null) {
      this.startedAt += performance.now() - this.hiddenAt;
      this.lastFrameAt = performance.now();
      this.hiddenAt = null;
      this.frame = requestAnimationFrame(this.tick);
    }
  };

  // ---------------------------------------------------------------- slicing

  private slice(item: LiveItem, angle: number, through: { x: number; y: number }) {
    const { type, index } = item.spawn;
    const now = performance.now() - this.startedAt;
    this.frozenUntil = performance.now() + HIT_STOP_MS;

    if (type === 'bomb') {
      this.bombs.push(index);
      this.addScore(-10);
      this.explode(item.x, item.y, now);
      return;
    }

    const points = type === 'bottle' ? 2 : 1;
    this.sliced.push(index);
    this.addScore(points);
    playSlice(type === 'bottle');
    this.shakeScreen(4, 110);

    const juice = item.picture.sprite.juice!;
    const isBottle = type === 'bottle';
    this.cut(item, angle, through, isBottle);
    this.juice.burst(juice, item.x, item.y, angle, isBottle ? 1.7 : 1);
    this.juice.splash(juice, item.x, item.y, this.itemSize * (isBottle ? rand(2.7, 3.2) : rand(2.1, 2.6)), angle, now);
    this.popup(item.x, item.y, `+${points}`, '#fff', 28, 600, now);

    this.comboCount = now - this.lastSliceAt <= COMBO_WINDOW_MS ? this.comboCount + 1 : 1;
    this.lastSliceAt = now;
    if (this.comboCount >= 2) {
      playComboChime();
      this.layers.combo.textContent = `COMBO x${this.comboCount}!`;
      this.comboAt = now;
    }
  }

  private addScore(points: number) {
    this.score += points;
    this.options.onScore(this.score);
  }

  /** Splits the item along the swipe itself: same angle, same place it crossed. */
  private cut(item: LiveItem, angle: number, through: { x: number; y: number }, isBottle: boolean) {
    const { picture, rotation } = item;
    const { sprite, width, height } = picture;
    const { dpr } = this;

    // The cut in the item's own (rotated) frame: direction d, normal n, offset from centre
    const local = angle - rotation * DEG;
    const dx = Math.cos(local);
    const dy = Math.sin(local);
    const nx = -dy;
    const ny = dx;
    const extent = (Math.abs(nx) * width + Math.abs(ny) * height) / 2;
    const swipeOffset = (through.x - item.x) * -Math.sin(angle) + (through.y - item.y) * Math.cos(angle);
    // Kept near the middle, so both pieces are big enough to show their insides
    const offset = Math.max(-0.2 * extent, Math.min(0.2 * extent, swipeOffset));
    const [from, to] = this.chord(picture, dx, dy, nx * offset, ny * offset);
    const midX = nx * offset + dx * ((from + to) / 2);
    const midY = ny * offset + dy * ((from + to) / 2);
    const chord = to - from;

    const pad = 16;
    const boxW = width + pad * 2;
    const boxH = height + pad * 2;
    const far = width + height;

    // Screen-space normal, used to push the halves apart
    const pushX = -Math.sin(angle);
    const pushY = Math.cos(angle);

    for (const side of [1, -1]) {
      const canvas = this.spareCanvases.pop() ?? makeCanvas(1, 1);
      canvas.width = Math.ceil(boxW * dpr); // also clears it
      canvas.height = Math.ceil(boxH * dpr);
      const ctx = canvas.getContext('2d')!;
      ctx.imageSmoothingQuality = 'high';
      ctx.setTransform(dpr, 0, 0, dpr, canvas.width / 2, canvas.height / 2);

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(nx * offset + dx * far, ny * offset + dy * far);
      ctx.lineTo(nx * offset - dx * far, ny * offset - dy * far);
      ctx.lineTo(nx * (offset + side * far) - dx * far, ny * (offset + side * far) - dy * far);
      ctx.lineTo(nx * (offset + side * far) + dx * far, ny * (offset + side * far) + dy * far);
      ctx.closePath();
      ctx.clip();
      ctx.drawImage(sprite.cut, -width / 2, -height / 2, width, height);
      ctx.restore();

      ctx.translate(midX, midY);
      ctx.rotate(local);
      if (isBottle) this.drawLiquidOpening(ctx, chord, sprite.juice!);
      else this.drawWetEdge(ctx, chord, side, sprite.juice!);

      this.halves.push({
        canvas,
        x: item.x,
        y: item.y,
        vx: side * pushX * rand(170, 230) + Math.cos(angle) * 90,
        vy: side * pushY * rand(170, 230) + Math.sin(angle) * 60 - 190,
        rotation,
        spin: (side * pushX >= 0 ? 1 : -1) * rand(110, 210),
        age: 0,
        spray: isBottle
          ? { juice: sprite.juice!, localX: midX, localY: midY, localAngle: Math.atan2(-side * ny, -side * nx) }
          : undefined,
      });
    }
  }

  /** Where the cut line enters and leaves the visible picture, measured along the cut. */
  private chord({ sprite, width, height }: Picture, dx: number, dy: number, ox: number, oy: number) {
    const { mask } = sprite;
    const reach = Math.hypot(width, height) / 2;
    let from = Infinity;
    let to = -Infinity;
    for (let t = -reach; t <= reach; t += 1.5) {
      const mx = Math.floor(((ox + dx * t) / width + 0.5) * mask.width);
      const my = Math.floor(((oy + dy * t) / height + 0.5) * mask.height);
      if (mx < 0 || my < 0 || mx >= mask.width || my >= mask.height) continue;
      if (mask.alpha[my * mask.width + mx] < 128) continue;
      from = Math.min(from, t);
      to = Math.max(to, t);
    }
    return from < to ? [from, to] : [-width / 4, width / 4];
  }

  /** The open, liquid-filled mouth of a cut bottle. */
  private drawLiquidOpening(ctx: CanvasRenderingContext2D, chord: number, juice: Juice) {
    const rx = chord / 2;
    const ry = Math.min(7, rx * 0.26);
    const liquid = ctx.createLinearGradient(-rx, 0, rx, 0);
    liquid.addColorStop(0, juice.dark);
    liquid.addColorStop(0.2, juice.base);
    liquid.addColorStop(0.8, juice.base);
    liquid.addColorStop(1, juice.dark);
    ctx.fillStyle = liquid;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.55)'; // plastic wall
    ctx.lineWidth = 0.9;
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,.7)';
    ctx.beginPath();
    ctx.ellipse(-rx * 0.35, -ry * 0.35, rx * 0.28, ry * 0.2, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  /** Light catching the wet lip of cut fruit. Only ever drawn on the fruit's own pixels. */
  private drawWetEdge(ctx: CanvasRenderingContext2D, chord: number, side: number, juice: Juice) {
    ctx.globalCompositeOperation = 'source-atop';
    const shine = ctx.createLinearGradient(0, 0, 0, side * 7);
    shine.addColorStop(0, `${juice.light}B3`);
    shine.addColorStop(0.3, `${juice.light}4D`);
    shine.addColorStop(1, `${juice.light}00`);
    ctx.fillStyle = shine;
    ctx.fillRect(-chord, Math.min(0, side * 7), chord * 2, 7);
  }

  private popup(x: number, y: number, text: string, color: string, size: number, duration: number, now: number) {
    const safeX = Math.max(40, Math.min(this.width - 40, x));
    this.popups.push({ text, color, size, x: safeX, y, bornAt: now, duration });
  }

  private explode(x: number, y: number, now: number) {
    playBoom();
    this.juice.explode(x, y);
    this.flashAt = now;
    this.shakeScreen(12, 300);
    this.popup(x, y, '-10', '#FF2D2D', 48, 900, now);
  }

  // ---------------------------------------------------------------- blade

  private drawTrail(real: number) {
    const { ctx } = this;
    // Each point lives 150ms, so a lifted or resting finger's trail shrinks to nothing
    while (this.trail.length && real - this.trail[0].at > TRAIL_LIFE_MS) this.trail.shift();
    const points = this.trail;
    if (points.length < 2) return;

    // One tapered outline (0.5px tail to 8px head), filled once so the glow is cheap
    const last = points.length - 1;
    const left: [number, number][] = [];
    const right: [number, number][] = [];
    points.forEach((point, i) => {
      const from = points[Math.max(0, i - 1)];
      const to = points[Math.min(last, i + 1)];
      const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
      const half = (0.5 + 7.5 * (i / last)) / 2;
      const nx = (-(to.y - from.y) / length) * half;
      const ny = ((to.x - from.x) / length) * half;
      left.push([point.x + nx, point.y + ny]);
      right.push([point.x - nx, point.y - ny]);
    });
    right.reverse();

    const curve = (side: [number, number][]) => {
      for (let i = 1; i < side.length - 1; i++) {
        ctx.quadraticCurveTo(side[i][0], side[i][1], (side[i][0] + side[i + 1][0]) / 2, (side[i][1] + side[i + 1][1]) / 2);
      }
      ctx.lineTo(...side[side.length - 1]);
    };

    ctx.save();
    ctx.globalAlpha = this.pointerDown ? 1 : Math.max(0, 1 - (real - points[last].at) / TRAIL_LIFE_MS);
    ctx.fillStyle = '#fff';
    ctx.shadowColor = 'rgba(200, 220, 255, 0.9)';
    ctx.shadowBlur = 8 * this.dpr;
    ctx.beginPath();
    ctx.moveTo(...left[0]);
    curve(left);
    ctx.lineTo(...right[0]);
    curve(right);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.arc(points[last].x, points[last].y, 4, 0, 2 * Math.PI);
    ctx.fill();
    ctx.restore();
  }
}
