import { createAdminClient } from '@/lib/supabase/admin';
import { getMidnightIST } from '@/lib/gameUtils';
import { ItemSpawn, SliceResult } from '@/lib/bottleTypes';

const DAY_MS = 24 * 60 * 60 * 1000;

// Shape of game_plays.result (jsonb) for game_type = 'sip_slice'
export interface SlicePlayState {
  status: 'active' | 'completed';
  items: ItemSpawn[];
  is_first_play: boolean;
  start_time: string;
  items_sliced?: number;
  total_items?: number;
  bombs_hit?: number;
}

export interface SlicePlay {
  id: string;
  played_at: string;
  coins_won: number;
  result: SlicePlayState;
}

// A completed play always has coins_won >= 1, so this holds for every row ever written.
export const isCompleted = (play: SlicePlay) => play.coins_won > 0;

/** All of a user's Sip Slice plays in the IST day containing `at`, oldest first. */
export async function getPlaysOnDay(userId: string, at: Date = new Date()): Promise<SlicePlay[]> {
  const todayStart = getMidnightIST().getTime();
  const dayStart = todayStart + Math.floor((at.getTime() - todayStart) / DAY_MS) * DAY_MS;

  const { data, error } = await createAdminClient()
    .from('game_plays')
    .select('id, played_at, coins_won, result')
    .eq('user_id', userId)
    .eq('game_type', 'sip_slice')
    .gte('played_at', new Date(dayStart).toISOString())
    .lt('played_at', new Date(dayStart + DAY_MS).toISOString())
    .order('played_at', { ascending: true })
    .order('id', { ascending: true });

  if (error) throw new Error(`Failed to load Sip Slice plays: ${error.message}`);
  return (data ?? []) as SlicePlay[];
}

export function toSliceResult(play: SlicePlay): SliceResult {
  return {
    coins_won: play.coins_won,
    items_sliced: play.result.items_sliced ?? 0,
    total_items: play.result.total_items ?? 0,
    bombs_hit: play.result.bombs_hit ?? 0,
  };
}
