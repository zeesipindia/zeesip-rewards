import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getNextMidnightIST } from '@/lib/gameUtils';
import { generateSequence } from '../sequence';
import { SlicePlayState, getPlaysOnDay, isCompleted, toSliceResult } from '../plays';

export async function POST() {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const plays = await getPlaysOnDay(user.id);

    // 1 play per day, resets at midnight IST
    const completed = plays.find(isCompleted);
    if (completed) {
      return NextResponse.json(
        {
          error: 'Already played today',
          next_available: getNextMidnightIST().toISOString(),
          today_result: toSliceResult(completed),
        },
        { status: 409 }
      );
    }

    // Unfinished game from today (e.g. page reloaded): replay the same sequence
    const unfinished = plays[0];
    if (unfinished?.result?.status === 'active') {
      return NextResponse.json({
        game_id: unfinished.id,
        items: unfinished.result.items,
        is_first_play: unfinished.result.is_first_play,
      });
    }

    const adminSupabase = createAdminClient();
    const { count, error: countError } = await adminSupabase
      .from('game_plays')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', user.id)
      .eq('game_type', 'sip_slice')
      .gt('coins_won', 0);
    if (countError) throw new Error(countError.message);

    const isFirstPlay = (count ?? 0) === 0;
    const state: SlicePlayState = {
      status: 'active',
      items: generateSequence(isFirstPlay),
      is_first_play: isFirstPlay,
      start_time: new Date().toISOString(),
    };

    const { data: gamePlay, error: insertError } = await adminSupabase
      .from('game_plays')
      .insert({ user_id: user.id, game_type: 'sip_slice', result: state, coins_won: 0 })
      .select('id')
      .single();
    if (insertError || !gamePlay) throw new Error(insertError?.message ?? 'No row returned');

    return NextResponse.json({
      game_id: gamePlay.id,
      items: state.items,
      is_first_play: isFirstPlay,
    });
  } catch (err) {
    console.error('Sip Slice start error:', err);
    return NextResponse.json({ error: 'Failed to create game session' }, { status: 500 });
  }
}
