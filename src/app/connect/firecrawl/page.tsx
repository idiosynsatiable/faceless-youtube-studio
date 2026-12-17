import type { Metadata } from 'next';
import FirecrawlPairing from '@/components/FirecrawlPairing';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Connect Firecrawl · Faceless Studio',
  description: 'Pair this browser to connect Firecrawl for research in Faceless Studio.',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
};

export default function ConnectFirecrawl() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-5 px-4 py-8 text-ink-50">
      <header className="flex items-center gap-2 text-sm font-semibold tracking-tight">
        <svg aria-hidden="true" viewBox="0 0 32 32" className="h-7 w-7 text-signal-400" fill="currentColor">
          <path fillRule="evenodd" d="M7 6h18a5 5 0 0 1 5 5v10a5 5 0 0 1-5 5H7a5 5 0 0 1-5-5V11a5 5 0 0 1 5-5Zm6 5v10l9-5Z" />
        </svg>
        Faceless YouTube Studio
      </header>
      <section className="overflow-hidden rounded-3xl border border-ink-700 bg-ink-900/80 shadow-xl">
        <div className="border-b border-ink-700 p-5 sm:p-6">
          <p className="mb-1 text-xs font-semibold uppercase tracking-widest text-orange-400">Web research</p>
          <h1 className="text-2xl font-semibold tracking-tight">Connect Firecrawl</h1>
        </div>
        <FirecrawlPairing />
      </section>
      <p className="text-center text-xs leading-relaxed text-ink-300">This one-time setup leaves publishing settings unchanged.</p>
    </main>
  );
}
