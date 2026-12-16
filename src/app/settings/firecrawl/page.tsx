import AppShell from '@/components/AppShell';
import FirecrawlPanel from '@/components/FirecrawlPanel';
import { firecrawlStatus } from '@/lib/firecrawl-connection';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const metadata = { title: 'Firecrawl · Faceless Studio', referrer: 'same-origin' as const };

export default async function FirecrawlPage({ searchParams }: {
  searchParams: Promise<{ result?: string | string[] }>;
}) {
  const { result } = await searchParams;
  const { kind, remainingCredits, planCredits, checkedAt } = await firecrawlStatus();
  return (
    <AppShell>
      <div className="mx-auto w-full max-w-xl">
        <a href="/settings" className="inline-flex items-center pb-4 text-sm text-ink-300 hover:text-signal-400">← Settings</a>
        <FirecrawlPanel initial={{ kind, remainingCredits, planCredits, checkedAt }}
          result={result === 'connected' || result === 'cancelled' || result === 'failed' ? result : undefined} />
        <p className="mt-5 text-center text-sm text-ink-300">
          Connecting leaves your production and publishing settings unchanged.
        </p>
      </div>
    </AppShell>
  );
}
