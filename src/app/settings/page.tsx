import AppShell from '@/components/AppShell';
import { config } from '@/lib/config';

import { readYouTubeConnection } from '@/lib/youtube-connection';

export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
  const channel = await readYouTubeConnection(config);
  const label = { saved: 'Connected', disconnected: 'Approve channel', setup: 'Set up', unavailable: 'Check storage' }[channel.status];
  return (
    <AppShell>
      <h1 className="text-3xl font-semibold">Settings</h1>
      <a className="card flex items-center justify-between gap-4 hover:border-signal-400" href="/settings/firecrawl">
        <div>
          <h2 className="text-lg font-semibold">Firecrawl</h2>
          <p className="text-sm text-ink-300">Connect your research account and check team credits.</p>
        </div>
        <span className="text-signal-400">Connect or manage →</span>
      </a>
      <div className="card space-y-3">
        <h2 className="text-lg font-semibold">Integrations</h2>
        <a href="/uploads" className="text-sm text-signal-400">YouTube · {label} →</a>
        <p className="text-sm">Stripe billing: <span className={config.stripe.enabled ? 'text-signal-500' : 'text-ink-300'}>{config.stripe.enabled ? 'configured' : 'disabled-safe mode'}</span></p>
        <p className="text-sm">AI provider: <span className={config.ai.enabled ? 'text-signal-500' : 'text-ink-300'}>{config.ai.enabled ? `provider ${config.ai.provider}` : 'rule-based engines only'}</span></p>
      </div>
      <div className="card space-y-2">
        <h2 className="text-lg font-semibold">Brand voice</h2>
        <p className="text-xs text-ink-300">Configured per channel. Defaults to documentary tone with calm, sourced narration.</p>
      </div>
      <div className="card space-y-2">
        <h2 className="text-lg font-semibold">Region & language</h2>
        <p className="text-xs text-ink-300">Defaults to US English. Override per channel for international audiences.</p>
      </div>
    </AppShell>
  );
}
