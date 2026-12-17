'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const PRIMARY = [
  ['/dashboard', 'Dashboard'], ['/studio', 'Studio'], ['/autopilot', 'Autopilot'],
  ['/videos', 'Videos'], ['/uploads', 'Uploads']
];
const SECTIONS = [
  { title: 'Research', links: [['/trend-radar', 'Trend Radar'], ['/niches', 'Niches'], ['/demographics', 'Demographics'], ['/ideas', 'Ideas']] },
  { title: 'Production', links: [['/scripts', 'Scripts'], ['/shorts', 'Shorts'], ['/shorts/from-longform', 'Long-form to Shorts'], ['/shorts/calendar', 'Shorts calendar']] },
  { title: 'Performance', links: [['/analytics', 'Analytics'], ['/shorts/analytics', 'Shorts analytics'], ['/monetization', 'Monetization']] },
  { title: 'Workspace', links: [['/compliance', 'Compliance'], ['/settings', 'Settings'], ['/pricing', 'Pricing']] }
];

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  function navigationLink([href, label]: string[]) {
    return (
      <Link key={href} href={href} aria-current={pathname === href ? 'page' : undefined}
        className={pathname === href ? 'font-semibold text-signal-400' : 'text-ink-200 hover:text-signal-400'}>
        {label}
      </Link>
    );
  }

  return (
    <div className="mx-auto flex min-h-screen max-w-7xl flex-col gap-6 px-4 py-5 sm:gap-8 sm:px-6 sm:py-8">
      <header className="relative flex flex-wrap items-center justify-between gap-4 border-b border-ink-800 pb-5">
        <Link href="/" className="flex items-center gap-2 text-base font-semibold tracking-tight text-ink-50 sm:text-lg">
          <svg aria-hidden="true" viewBox="0 0 32 32" className="h-7 w-7 text-signal-400" fill="currentColor">
            <path fillRule="evenodd" d="M0 6a6 6 0 0 1 6-6h20a6 6 0 0 1 6 6v20a6 6 0 0 1-6 6H6a6 6 0 0 1-6-6V6Zm11 2v16l13-8Z" />
          </svg>
          <span>Faceless <span className="text-signal-400">YouTube</span> Studio</span>
        </Link>
        <nav aria-label="Production" className="order-last flex w-full flex-wrap justify-between gap-2 text-xs sm:text-sm lg:order-none lg:w-auto lg:gap-8">
          {PRIMARY.map(navigationLink)}
        </nav>
        <details key={pathname} className="group" onKeyDown={e => {
          if (e.key === 'Escape') {
            e.currentTarget.open = false;
            e.currentTarget.querySelector('summary')?.focus();
          }
        }}>
          <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg border border-ink-700 px-3 py-2 text-sm hover:border-signal-500">
            Tools <span className="text-signal-400 group-open:rotate-180" aria-hidden="true">⌄</span>
          </summary>
          <nav aria-label="All tools" className="absolute inset-x-0 top-full z-20 grid grid-cols-2 gap-5 rounded-xl border border-ink-700 bg-ink-900 p-5 shadow-xl md:grid-cols-4">
            {SECTIONS.map(section => (
              <div key={section.title} className="flex flex-col gap-3 text-sm">
                <h2 className="text-xs uppercase tracking-wider text-ink-300">{section.title}</h2>
                {section.links.map(navigationLink)}
              </div>
            ))}
          </nav>
        </details>
      </header>
      <main className="flex flex-col gap-6 pb-12">{children}</main>
      <footer className="mt-auto flex flex-wrap justify-between gap-3 border-t border-ink-800 pt-6 text-xs text-ink-300">
        <span>Faceless YouTube Studio</span>
        <Link href="/compliance" className="hover:text-signal-400">Review sources, rights and disclosures before publishing →</Link>
      </footer>
    </div>
  );
}
