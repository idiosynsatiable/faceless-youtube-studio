import AppShell from '@/components/AppShell';
import VideoMaker from '@/components/VideoMaker';

export default function StudioPage() {
  return (
    <AppShell>
      <div>
        <p className="text-xs uppercase tracking-[0.24em] text-signal-500">Production</p>
        <h1 className="mt-2 text-3xl font-semibold">Faceless Video Maker</h1>
        <p className="mt-2 max-w-3xl text-sm text-ink-300">
          Turn a script or your own footage into a narrated video, vertical Shorts, and downloadable publishing assets.
        </p>
      </div>
      <div className="card flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold">Quick Cut</h2>
          <p className="mt-1 text-sm text-ink-300">Edit a short script, add stills and audio, and render it in your browser.</p>
        </div>
        <a className="tag hover:border-signal-500" href="/local-studio/index.html">Open Quick Cut</a>
      </div>
      <VideoMaker />
    </AppShell>
  );
}
