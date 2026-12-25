'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CoinIcon } from '@/components/CoinIcon';
import { setCachedBalance } from '@/lib/balanceCache';
import type { ItemSpawn, SliceResult } from '@/lib/bottleTypes';
import { playGameCompleteSound, playTimerWarningTick } from '@/lib/sound';
import { SPRITES, SpriteId, loadSprites } from './assets';
import { GAME_SECONDS, GameOutcome, SliceEngine } from './engine';
import { prepareSounds, unlockSounds } from './sounds';
import styles from './sip-slice.module.css';

const COIN_TARGET = 500;
const DAY_MS = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

type Phase =
  | 'start'
  | 'loading'
  | 'countdown'
  | 'playing'
  | 'times_up'
  | 'save_failed'
  | 'result'
  | 'already_played';

const GUIDE: { sprites: SpriteId[]; points: string }[] = [
  { sprites: ['bottle1', 'bottle2'], points: '+2' },
  { sprites: ['pineapple'], points: '+1' },
  { sprites: ['mango'], points: '+1' },
  { sprites: ['grape'], points: '+1' },
  { sprites: ['bomb'], points: '−10' },
];

// Decorative knife marks: [left %, top %, width px, angle]
const SLASHES = [
  [6, 14, 130, -38], [58, 9, 90, 28], [70, 31, 120, -52], [12, 43, 100, 22],
  [44, 56, 150, -24], [4, 72, 110, -58], [62, 78, 130, 34], [28, 90, 90, -14],
];

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function MidnightCountdown({ onReset }: { onReset?: () => void }) {
  const [label, setLabel] = useState('--:--:--');
  const onResetRef = useRef(onReset);
  useEffect(() => {
    onResetRef.current = onReset;
  });

  useEffect(() => {
    const msLeft = () => DAY_MS - ((Date.now() + IST_OFFSET_MS) % DAY_MS);
    let previous = msLeft();
    const update = () => {
      const left = msLeft();
      if (left > previous) onResetRef.current?.(); // wrapped past midnight
      previous = left;
      const seconds = Math.floor(left / 1000);
      setLabel(
        [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
          .map((n) => String(n).padStart(2, '0'))
          .join(':')
      );
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, []);

  return <span className="tabular-nums">{label}</span>;
}

function BombsHit({ count }: { count: number }) {
  if (!count) return null;
  return <p className="text-[14px] font-bold text-[#B92429]">Bombs hit: {count} (−10 each)</p>;
}

export default function SipSliceGame({ todayResult }: { todayResult: SliceResult | null }) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>(todayResult ? 'already_played' : 'start');
  const [playedResult, setPlayedResult] = useState(todayResult);
  const [result, setResult] = useState<(SliceResult & { new_balance: number }) | null>(null);
  const [startError, setStartError] = useState('');
  const [count, setCount] = useState(3);
  const [score, setScore] = useState(0);
  const [secondsLeft, setSecondsLeft] = useState(GAME_SECONDS);
  const [saving, setSaving] = useState(false);

  const rootRef = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const flashRef = useRef<HTMLDivElement>(null);
  const comboRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<SliceEngine | null>(null);
  const mountedRef = useRef(false);
  const gameIdRef = useRef('');
  const outcomeRef = useRef<GameOutcome | null>(null);

  const saveResult = useCallback(async () => {
    const outcome = outcomeRef.current;
    if (!outcome) return;
    setSaving(true);
    try {
      const res = await fetch('/api/games/sip-slice/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          game_id: gameIdRef.current,
          sliced_indices: outcome.slicedIndices,
          bombs_hit_indices: outcome.bombsHitIndices,
          ended_at_ms: outcome.endedAtMs,
        }),
      });
      if (!res.ok) throw new Error(`Save failed (${res.status})`);
      const data: SliceResult & { new_balance: number } = await res.json();
      if (!mountedRef.current) return;
      setCachedBalance(data.new_balance, Math.min(100, Math.round((data.new_balance / COIN_TARGET) * 100)));
      setResult(data);
      setPhase('result');
      playGameCompleteSound();
    } catch (err) {
      console.error('Sip Slice save error:', err);
      if (mountedRef.current) setPhase('save_failed');
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const engine = new SliceEngine({
      layers: {
        root: rootRef.current!,
        stage: stageRef.current!,
        flash: flashRef.current!,
        combo: comboRef.current!,
        canvas: canvasRef.current!,
      },
      onScore: setScore,
      onSecond: setSecondsLeft,
      onTimeUp: () => setPhase('times_up'),
      onEnd: (outcome) => {
        outcomeRef.current = outcome;
        saveResult();
      },
    });
    engineRef.current = engine;

    // Start on pictures and sounds while the player reads the start screen
    loadSprites().then((sprites) => mountedRef.current && engine.prepare(sprites)).catch(() => {});
    const soundTimer = setTimeout(prepareSounds, 300);
    return () => {
      mountedRef.current = false;
      clearTimeout(soundTimer);
      engine.destroy();
    };
  }, [saveResult]);

  const handlePlay = async () => {
    unlockSounds(); // Safari only allows this inside the tap itself, so before any await
    setStartError('');
    setPhase('loading');

    let items: ItemSpawn[];
    try {
      // Everything is loaded before a game is created, so nothing pops in mid-round
      const sprites = await loadSprites();
      if (!mountedRef.current) return;
      engineRef.current?.prepare(sprites);

      const res = await fetch('/api/games/sip-slice/start', { method: 'POST' });
      if (!mountedRef.current) return;
      if (res.status === 401) {
        router.push('/');
        return;
      }
      const data = await res.json();
      if (res.status === 409) {
        setPlayedResult(data.today_result);
        setPhase('already_played');
        return;
      }
      if (!res.ok) throw new Error(data.error);
      gameIdRef.current = data.game_id;
      items = data.items;
    } catch (err) {
      console.error('Sip Slice start error:', err);
      if (!mountedRef.current) return;
      setStartError('Could not start the game. Check your connection and try again.');
      setPhase('start');
      return;
    }

    setPhase('countdown');
    for (const n of [3, 2, 1]) {
      setCount(n);
      playTimerWarningTick();
      await wait(700);
      if (!mountedRef.current) return;
    }
    setPhase('playing');
    engineRef.current?.start(items);
  };

  const showHud = phase === 'countdown' || phase === 'playing' || phase === 'times_up';

  return (
    <main ref={rootRef} className={`${styles.screen} font-['Montserrat',sans-serif]`}>
      {/* Game stage: the engine draws every item, splash and drop on this canvas */}
      <div ref={stageRef} className={styles.layer}>
        <div className={styles.wood}>
          {SLASHES.map(([left, top, width, angle]) => (
            <span
              key={`${left}-${top}`}
              className="absolute h-[2px] rounded-full bg-gradient-to-r from-transparent via-black/45 to-transparent"
              style={{ left: `${left}%`, top: `${top}%`, width, transform: `rotate(${angle}deg)` }}
            />
          ))}
        </div>
        <canvas ref={canvasRef} className={styles.canvas} />
      </div>
      <div ref={flashRef} className={`${styles.layer} ${styles.flash}`} />
      <div ref={comboRef} className={`${styles.layer} ${styles.combo} font-anton`} />

      {showHud && (
        <div
          className="absolute inset-x-0 top-0 flex justify-between px-5 font-anton text-[32px] leading-none text-[#FFC93C] pointer-events-none [text-shadow:0_2px_6px_rgba(0,0,0,.6)]"
          style={{ paddingTop: 'max(20px, env(safe-area-inset-top))' }}
        >
          <span>🍍 {score}</span>
          <span className={`tabular-nums ${secondsLeft <= 5 ? 'text-[#FF3B3B]' : ''}`}>
            0:{String(secondsLeft).padStart(2, '0')}
          </span>
        </div>
      )}

      {(phase === 'start' || phase === 'loading') && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-5 p-6 text-center">
          <Link
            href="/play"
            className="absolute left-4 p-2 text-[14px] font-bold text-white/85"
            style={{ top: 'max(12px, env(safe-area-inset-top))' }}
          >
            ← Back
          </Link>
          <h1 className="font-anton text-[52px] leading-none [text-shadow:0_4px_12px_rgba(0,0,0,.6)]">SIP SLICE</h1>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/zeesip-logo.png" alt="Zee Sip" className="w-[130px] h-[130px] object-contain" />
          <p className="text-[18px] font-bold">Slice the fruits &amp; bottles!</p>
          <ul className="flex gap-3">
            {GUIDE.map(({ sprites, points }) => (
              <li key={sprites[0]} className="flex flex-col items-center gap-1">
                <span className="flex h-[64px] min-w-[46px] items-center justify-center gap-1">
                  {sprites.map((id) => (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      key={id}
                      src={SPRITES[id].src}
                      alt=""
                      className={`object-contain drop-shadow-lg ${sprites.length > 1 ? 'h-[64px]' : 'h-[46px] w-[46px]'}`}
                    />
                  ))}
                </span>
                <span className={`text-[14px] font-extrabold ${sprites[0] === 'bomb' ? 'text-[#FF8A80]' : 'text-[#FFC93C]'}`}>
                  {points}
                </span>
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={handlePlay}
            disabled={phase === 'loading'}
            className={`${phase === 'start' ? styles.play : 'opacity-70'} mt-2 h-[64px] w-[220px] rounded-full bg-[#B92429] font-anton text-[28px] shadow-xl cursor-pointer`}
          >
            {phase === 'loading' ? 'LOADING…' : 'PLAY'}
          </button>
          {startError && (
            <p role="alert" className="max-w-[280px] text-[14px] font-bold text-[#FFC93C]">{startError}</p>
          )}
        </div>
      )}

      {phase === 'countdown' && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <span
            key={count}
            className={`${styles.count} font-anton text-[140px] leading-none [text-shadow:0_6px_18px_rgba(0,0,0,.6)]`}
          >
            {count}
          </span>
        </div>
      )}

      {phase === 'times_up' && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <span className="font-anton text-[48px] animate-scaleUp [text-shadow:0_4px_14px_rgba(0,0,0,.7)]">
            TIME&apos;S UP!
          </span>
        </div>
      )}

      {phase === 'save_failed' && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/60 p-5">
          <div role="alert" className="w-full max-w-[340px] rounded-[24px] bg-white p-8 text-center text-[#3D0B0E]">
            <h2 className="font-anton text-[26px] text-[#B92429]">COULDN&apos;T SAVE YOUR SCORE</h2>
            <p className="my-4 text-[14px] font-bold text-[#7A4547]">
              Your coins aren&apos;t added yet. Check your connection and try again.
            </p>
            <button
              type="button"
              onClick={saveResult}
              disabled={saving}
              className="h-[52px] w-full rounded-[16px] bg-[#B92429] font-anton text-[20px] text-white cursor-pointer disabled:opacity-60"
            >
              {saving ? 'SAVING…' : 'TRY AGAIN'}
            </button>
          </div>
        </div>
      )}

      {phase === 'result' && result && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/60 p-5">
          <div className="relative flex w-full max-w-[340px] flex-col items-center rounded-[24px] bg-white p-8 text-center text-[#3D0B0E] shadow-2xl animate-scaleUp">
            <Link
              href="/home"
              aria-label="Close"
              className="absolute right-2 top-2 flex h-11 w-11 items-center justify-center text-[20px] font-bold text-gray-500"
            >
              ✕
            </Link>
            <h2 className="font-anton text-[32px] leading-none text-[#B92429]">TIME&apos;S UP!</h2>
            <hr className="my-4 w-full border-[#F4D2CF]" />
            <p className="text-[14px] font-bold text-gray-500">
              Items sliced: {result.items_sliced} / {result.total_items}
            </p>
            <BombsHit count={result.bombs_hit} />
            <div className={`${styles.coin} mt-4`}>
              <CoinIcon size={64} />
            </div>
            <p className="mt-2 font-anton text-[44px] leading-tight text-[#FFC93C]">+{result.coins_won} SIP COINS</p>
            <p className="mt-2 text-[13px] font-extrabold text-[#7A4547]">
              Total: {result.new_balance} / {COIN_TARGET} coins
            </p>
            <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full border border-[#F4D2CF] bg-[#FFF5F3]">
              <div
                className="h-full rounded-full bg-[#B92429]"
                style={{ width: `${Math.max(0, Math.min(100, (result.new_balance / COIN_TARGET) * 100))}%` }}
              />
            </div>
            <Link
              href="/play"
              className="mt-5 flex h-[52px] w-full items-center justify-center rounded-[16px] bg-[#B92429] font-anton text-[20px] text-white shadow-md"
            >
              CONTINUE
            </Link>
            <p className="mt-3 text-[12px] font-bold text-[#7A4547]">
              Next play in: <MidnightCountdown />
            </p>
          </div>
        </div>
      )}

      {phase === 'already_played' && playedResult && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-5 p-5 text-center">
          <h1 className="font-anton text-[34px] leading-tight [text-shadow:0_4px_12px_rgba(0,0,0,.6)]">
            TODAY&apos;S SLICE RESULT
          </h1>
          <div className="flex w-full max-w-[320px] flex-col items-center rounded-[24px] bg-white p-7 text-[#3D0B0E] shadow-2xl">
            <CoinIcon size={56} />
            <p className="my-2 font-anton text-[38px] leading-tight text-[#FFC93C]">
              +{playedResult.coins_won} SIP COINS
            </p>
            <p className="text-[14px] font-bold text-gray-500">
              Items sliced: {playedResult.items_sliced} / {playedResult.total_items}
            </p>
            <BombsHit count={playedResult.bombs_hit} />
          </div>
          <p className="text-[16px] font-bold">
            Next slice in: <MidnightCountdown onReset={() => setPhase('start')} />
          </p>
          <button
            type="button"
            disabled
            className="h-[52px] w-full max-w-[320px] rounded-[16px] bg-gray-400 font-anton text-[18px] text-gray-100 cursor-not-allowed"
          >
            COME BACK TOMORROW
          </button>
          <Link href="/play" className="p-2 text-[14px] font-bold text-white/85">← Back</Link>
        </div>
      )}
    </main>
  );
}
