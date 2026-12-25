import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { getPlaysOnDay, isCompleted, toSliceResult } from '@/app/api/games/sip-slice/plays';
import SipSliceGame from './SipSliceGame';

export default async function SipSlicePage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/');

  const completed = (await getPlaysOnDay(user.id)).find(isCompleted);
  return <SipSliceGame todayResult={completed ? toSliceResult(completed) : null} />;
}
