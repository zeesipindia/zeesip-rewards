import { getAudioContext } from '@/lib/sound';

// Every effect is synthesised once into sample arrays, before the countdown, so a slice
// only has to start a ready-made buffer. No files, no filters running during play.

const RATE = 44100;
const TAU = Math.PI * 2;
const rand = (min: number, max: number) => min + Math.random() * (max - min);

type Samples = Float32Array<ArrayBuffer>;

function render(seconds: number, sample: (t: number, i: number) => number, peak: number): Samples {
  const out = new Float32Array(Math.floor(seconds * RATE));
  let loudest = 0;
  for (let i = 0; i < out.length; i++) {
    out[i] = sample(i / RATE, i);
    loudest = Math.max(loudest, Math.abs(out[i]));
  }
  const fade = Math.min(400, out.length);
  for (let i = 0; i < out.length; i++) {
    out[i] *= (peak / (loudest || 1)) * Math.min(1, (out.length - i) / fade);
  }
  return out;
}

/** Resonant noise whose pitch follows `cutoff(t)`: the body of every whoosh and splash. */
function sweptNoise(cutoff: (t: number) => number, damping: number) {
  let low = 0;
  let band = 0;
  return (t: number) => {
    const f = 2 * Math.sin((Math.PI * Math.min(9000, cutoff(t))) / RATE / 2);
    for (let pass = 0; pass < 2; pass++) {
      low += f * band;
      band += f * (Math.random() * 2 - 1 - low - damping * band);
    }
    return band;
  };
}

/** Thin steel edge: airy hiss with a short high ring. */
function blade(): Samples {
  const top = rand(5200, 6800);
  const air = sweptNoise((t) => top - 16000 * t, 0.7);
  const ring = [3150, 4720, 6480, 8390].map((f) => [f * rand(0.96, 1.04), rand(0, TAU)]);
  return render(0.17, (t) => {
    const attack = Math.min(1, t / 0.004);
    const metal = ring.reduce((sum, [f, phase]) => sum + Math.sin(TAU * f * t + phase), 0);
    return attack * (air(t) * Math.exp(-t * 34) + metal * 0.05 * Math.exp(-t * 30));
  }, 0.5);
}

/** Wet flesh: a squelch, falling splash noise, then droplets blipping upwards like bubbles. */
function splash(seconds: number, drops: number, pop: boolean): Samples {
  const squelch = sweptNoise((t) => 380 + 1500 * Math.exp(-t * 26), 0.22);
  const wash = sweptNoise((t) => 1100 + 3400 * Math.exp(-t * 11), 0.55);
  const bubbles = Array.from({ length: drops }, () => ({
    at: rand(0.015, seconds * 0.75),
    from: rand(320, 1100),
    rise: rand(2500, 9000),
    decay: rand(45, 110),
    gain: rand(0.12, 0.4),
  }));
  return render(seconds, (t) => {
    let out = squelch(t) * 1.1 * Math.exp(-t * 20) + wash(t) * 0.75 * Math.min(1, t / 0.008) * Math.exp(-t * (5 / seconds));
    out += Math.sin(TAU * (170 * t - 260 * t * t)) * 0.7 * Math.exp(-t * 32);
    if (pop) out += Math.sin(TAU * 520 * Math.exp(-t * 18) * t) * 1.3 * Math.exp(-t * 40);
    for (const b of bubbles) {
      const s = t - b.at;
      if (s > 0 && s < 0.09) out += Math.sin(TAU * (b.from * s + 0.5 * b.rise * s * s)) * b.gain * Math.exp(-s * b.decay);
    }
    return Math.tanh(out * 1.3);
  }, 0.75);
}

/** Heavy explosion. Driven hard so the low end still reads on a phone speaker. */
function boom(): Samples {
  const roar = sweptNoise((t) => 130 + 2600 * Math.exp(-t * 7), 0.5);
  const crack = sweptNoise(() => 3200, 0.8);
  let phase = 0;
  return render(1.5, (t) => {
    phase += (TAU * (38 + 120 * Math.exp(-t * 9))) / RATE;
    const debris = Math.random() < 0.0012 ? rand(-1, 1) : 0;
    return Math.tanh(
      2.6 * (Math.sin(phase) * Math.exp(-t * 3.4) + roar(t) * 1.4 * Math.exp(-t * 4) + crack(t) * 1.2 * Math.exp(-t * 45) + debris * Math.exp(-t * 3))
    );
  }, 0.95);
}

interface Bank {
  blade: Samples[];
  fruit: Samples[];
  bottle: Samples[];
  boom: Samples[];
}

let bank: Bank | null = null;
let buffers: Record<keyof Bank, AudioBuffer[]> | null = null;
let output: AudioNode | null = null;

/** Builds the samples. Needs no user gesture, so it runs while the start screen is up. */
export function prepareSounds() {
  bank ??= {
    blade: [blade(), blade(), blade()],
    fruit: [splash(0.42, 9, false), splash(0.46, 11, false), splash(0.4, 8, false), splash(0.5, 12, false)],
    bottle: [splash(0.75, 20, true), splash(0.8, 24, true)],
    boom: [boom()],
  };
}

/** Must be called directly inside a tap: iPhone Safari only allows audio to start there. */
export function unlockSounds() {
  prepareSounds();
  const ctx = getAudioContext();
  if (!ctx || !bank) return;
  resumeSounds();
  if (!buffers) {
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.002;
    limiter.connect(ctx.destination);
    output = limiter;
    const load = (list: Samples[]) =>
      list.map((samples) => {
        const buffer = ctx.createBuffer(1, samples.length, RATE);
        buffer.getChannelData(0).set(samples);
        return buffer;
      });
    buffers = { blade: load(bank.blade), fruit: load(bank.fruit), bottle: load(bank.bottle), boom: load(bank.boom) };
  }
  // A silent start inside the tap finishes the unlock on older iOS versions
  const silent = ctx.createBufferSource();
  silent.buffer = ctx.createBuffer(1, 1, RATE);
  silent.connect(ctx.destination);
  silent.start();
}

/** iOS parks audio as "interrupted" after a call or app switch, which is not "suspended". */
export function resumeSounds() {
  const ctx = getAudioContext();
  if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
}

function play(kind: keyof Bank, volume: number, pitch: number) {
  const ctx = getAudioContext();
  if (!ctx || !buffers || !output) return;
  const source = ctx.createBufferSource();
  const gain = ctx.createGain();
  source.buffer = buffers[kind][Math.floor(Math.random() * buffers[kind].length)];
  source.playbackRate.value = pitch * rand(0.92, 1.08);
  gain.gain.value = volume;
  source.connect(gain);
  gain.connect(output);
  source.start();
}

export function playSlice(isBottle: boolean) {
  play('blade', 0.7, 1);
  play(isBottle ? 'bottle' : 'fruit', 1, 1);
}

export const playBoom = () => play('boom', 1, 1);
