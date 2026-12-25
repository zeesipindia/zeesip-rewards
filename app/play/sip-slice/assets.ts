import type { ItemType } from '@/lib/bottleTypes';

export type SpriteId = 'bottle1' | 'bottle2' | 'pineapple' | 'mango' | 'grape' | 'bomb';

export interface Juice {
  base: string;
  light: string;
  dark: string;
}

interface SpriteSpec {
  src: string;
  /** Same framing as `src`, showing the inside. Bottles have none: their photo itself is cut. */
  cutSrc?: string;
  /** Longest side on screen, relative to the base item size */
  scale: number;
  juice?: Juice;
}

const YELLOW: Juice = { base: '#E7CE03', light: '#FFF58F', dark: '#978000' };

export const SPRITES: Record<SpriteId, SpriteSpec> = {
  bottle1: { src: '/sip-slice/bottle-1.png', scale: 1.8, juice: YELLOW },
  bottle2: {
    src: '/sip-slice/bottle-2.png',
    scale: 1.8,
    juice: { base: '#9BB904', light: '#E4F684', dark: '#546800' },
  },
  pineapple: {
    src: '/sip-slice/pineapple.png',
    cutSrc: '/sip-slice/pineapple-cut.png',
    scale: 1.6,
    juice: { base: '#F6C21C', light: '#FFF0A6', dark: '#A86F00' },
  },
  mango: {
    src: '/sip-slice/mango.png',
    cutSrc: '/sip-slice/mango-cut.png',
    scale: 1.4,
    juice: { base: '#CDDC4A', light: '#F8FCC4', dark: '#76861A' },
  },
  grape: {
    src: '/sip-slice/grape.png',
    cutSrc: '/sip-slice/grape-cut.png',
    scale: 1.5,
    juice: { base: '#74205C', light: '#D893BF', dark: '#36082A' },
  },
  bomb: { src: '/sip-slice/bomb.png', scale: 1.2 },
};

/** Which picture an item uses. Bottles pick one of the two real products at random. */
export function spriteFor(type: ItemType): SpriteId {
  if (type === 'bottle') return Math.random() < 0.5 ? 'bottle1' : 'bottle2';
  return type;
}

export interface LoadedSprite {
  id: SpriteId;
  image: HTMLImageElement;
  cut: HTMLImageElement;
  juice?: Juice;
  scale: number;
  mask: { width: number; height: number; alpha: Uint8Array };
}

export type SpriteSet = Record<SpriteId, LoadedSprite>;

const MASK_SIZE = 64;

function readMask(image: HTMLImageElement): LoadedSprite['mask'] {
  const ratio = image.naturalWidth / image.naturalHeight;
  const width = Math.max(1, Math.round(ratio >= 1 ? MASK_SIZE : MASK_SIZE * ratio));
  const height = Math.max(1, Math.round(ratio >= 1 ? MASK_SIZE / ratio : MASK_SIZE));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(image, 0, 0, width, height);
  const { data } = ctx.getImageData(0, 0, width, height);
  const alpha = new Uint8Array(width * height);
  for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3];
  return { width, height, alpha };
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Could not load ${src}`));
    image.src = src;
  });
}

let pending: Promise<SpriteSet> | null = null;

/** Loads and decodes every picture once; a failed load can be retried. */
export function loadSprites(): Promise<SpriteSet> {
  pending ??= Promise.all(
    (Object.keys(SPRITES) as SpriteId[]).map(async (id) => {
      const { src, cutSrc, juice, scale } = SPRITES[id];
      const [image, cut] = await Promise.all([loadImage(src), cutSrc ? loadImage(cutSrc) : null]);
      return [id, { id, image, cut: cut ?? image, juice, scale, mask: readMask(image) }] as const;
    })
  )
    .then((entries) => Object.fromEntries(entries) as SpriteSet)
    .catch((err) => {
      pending = null;
      throw err;
    });
  return pending;
}
