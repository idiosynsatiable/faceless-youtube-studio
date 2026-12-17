import type { Metadata } from 'next';
import OpenAISetup from '@/components/OpenAISetup';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Connect OpenAI · Faceless Studio', referrer:'no-referrer',
  robots: { index:false, follow:false } };

export default function ConnectOpenAI() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-5 px-4 py-8 text-ink-50">
      <header className="text-sm font-semibold tracking-tight">Faceless YouTube Studio</header>
      <section className="space-y-4 rounded-3xl border border-ink-700 bg-ink-900 p-5 shadow-xl sm:p-6">
        <p className="text-xs font-semibold uppercase tracking-widest text-signal-400">Scripts and narration</p>
        <h1 className="text-2xl font-semibold">Connect OpenAI</h1>
        <OpenAISetup />
      </section>
      <p className="text-center text-xs text-ink-300">This setup cannot publish videos or change your YouTube channel.</p>
    </main>
  );
}
