import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { updateLastGamePlayed } from '@/lib/gameUtils';
import { SlicePlay, getPlaysOnDay, isCompleted, toSliceResult } from '../plays';

const BOTTLE_COINS = 2;
const FRUIT_COINS = 1;
const BOMB_COINS = -10;
const MIN_COINS = 1;
const FIRST_PLAY_MIN_COINS = 5;
const CLOCK_TOLERANCE_MS = 1000;

async function getBalance(userId: string): Promise<number> {
  const { data } = await createAdminClient()
    .from('coin_ledger')
    .select('amount')
    .eq('user_id', userId);
  return (data ?? []).reduce((sum, entry) => sum + entry.amount, 0);
}

export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const { game_id, sliced_indices, bombs_hit_indices, ended_at_ms } = body ?? {};

  if (typeof game_id !== 'string' || !Array.isArray(sliced_indices) || !Array.isArray(bombs_hit_indices)) {
    return NextResponse.json({ error: 'Invalid parameters' }, { status: 400 });
  }

  const adminSupabase = createAdminClient();

  const { data, error: fetchError } = await adminSupabase
    .from('game_plays')
    .select('id, played_at, coins_won, result')
    .eq('id', game_id)
    .eq('user_id', user.id)
    .eq('game_type', 'sip_slice')
    .maybeSingle();

  if (fetchError || !data) {
    return NextResponse.json({ error: 'Game session not found' }, { status: 404 });
  }
  const play = data as SlicePlay;

  // Retry after a lost response: return the saved result, award nothing more
  if (isCompleted(play)) {
    return NextResponse.json({ ...toSliceResult(play), new_balance: await getBalance(user.id) });
  }
  if (play.result?.status !== 'active') {
    return NextResponse.json({ error: 'Game is not active' }, { status: 400 });
  }

  // Only the day's first session can pay out, so parallel sessions can't earn twice
  try {
    const plays = await getPlaysOnDay(user.id, new Date(play.played_at));
    if (plays[0]?.id !== play.id || plays.some(isCompleted)) {
      return NextResponse.json({ error: 'Already played today' }, { status: 409 });
    }
  } catch (err) {
    console.error('Sip Slice complete error:', err);
    return NextResponse.json({ error: 'Failed to save result' }, { status: 500 });
  }

  // Score from the stored sequence; item types are never taken from the client
  const { items, is_first_play, start_time } = play.result;
  const hitIndices = new Set<unknown>([...sliced_indices, ...bombs_hit_indices]);
  const hitItems = items.filter((item) => hitIndices.has(item.index));

  const elapsedMs = Date.now() - new Date(start_time).getTime();
  if (hitItems.some((item) => item.appear_at_ms > elapsedMs + CLOCK_TOLERANCE_MS)) {
    return NextResponse.json({ error: 'Invalid result' }, { status: 400 });
  }

  let score = 0;
  let bombsHit = 0;
  for (const item of hitItems) {
    if (item.type === 'bomb') {
      score += BOMB_COINS;
      bombsHit += 1;
    } else {
      score += item.type === 'bottle' ? BOTTLE_COINS : FRUIT_COINS;
    }
  }
  const coinsWon = Math.max(is_first_play ? FIRST_PLAY_MIN_COINS : MIN_COINS, score);
  const itemsSliced = hitItems.length - bombsHit;
  const totalItems = items.filter((item) => item.type !== 'bomb').length;

  // Claim the play first. The coins_won = 0 guard lets only one concurrent request through.
  const { data: claimed, error: claimError } = await adminSupabase
    .from('game_plays')
    .update({
      coins_won: coinsWon,
      result: {
        ...play.result,
        status: 'completed',
        sliced_indices: hitItems.filter((i) => i.type !== 'bomb').map((i) => i.index),
        bombs_hit_indices: hitItems.filter((i) => i.type === 'bomb').map((i) => i.index),
        items_sliced: itemsSliced,
        sliced_count: itemsSliced, // read by the admin user page
        total_items: totalItems,
        bombs_hit: bombsHit,
        completed_at: new Date().toISOString(),
      },
    })
    .eq('id', play.id)
    .eq('coins_won', 0)
    .select('id');

  if (claimError) {
    console.error('Sip Slice complete error:', claimError);
    return NextResponse.json({ error: 'Failed to save result' }, { status: 500 });
  }
  if (!claimed?.length) {
    return NextResponse.json({ error: 'Game already completed' }, { status: 409 });
  }

  const { error: ledgerError } = await adminSupabase.from('coin_ledger').insert({
    user_id: user.id,
    amount: coinsWon,
    source: 'SIP_SLICE',
    description: `Sip Slice reward (+${coinsWon} coins)`,
  });

  if (ledgerError) {
    // Reopen the game so the player can retry instead of losing the coins
    console.error('Sip Slice ledger error:', ledgerError);
    await adminSupabase
      .from('game_plays')
      .update({ coins_won: 0, result: play.result })
      .eq('id', play.id);
    return NextResponse.json({ error: 'Failed to save result' }, { status: 500 });
  }

  await updateLastGamePlayed(user.id);
  await adminSupabase.from('events').insert({
    user_id: user.id,
    event_type: 'SIP_SLICE_COMPLETED',
    metadata: {
      coins_won: coinsWon,
      items_sliced: itemsSliced,
      total_items: totalItems,
      bombs_hit: bombsHit,
      is_first_play,
      ended_at_ms: typeof ended_at_ms === 'number' ? ended_at_ms : null,
    },
  });

  return NextResponse.json({
    coins_won: coinsWon,
    items_sliced: itemsSliced,
    total_items: totalItems,
    bombs_hit: bombsHit,
    new_balance: await getBalance(user.id),
  });
}
