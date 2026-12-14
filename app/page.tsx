import { redirect } from 'next/navigation';

/**
 * AI-interviews only. meet.hirext.in no longer hosts the general video-meeting
 * product, so the root simply sends visitors to the interview surface (which,
 * without a hand-off from hirext.in, shows its own "URL Broken" state).
 */
export default function Home() {
  redirect('/ai-interview');
}
