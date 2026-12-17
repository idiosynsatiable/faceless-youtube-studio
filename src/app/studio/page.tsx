import AppShell from '@/components/AppShell';
import VideoMaker from '@/components/VideoMaker';

export default function StudioPage() {
  return (
    <AppShell>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Faceless Video Maker</h1>
          <p className="mt-2 max-w-3xl text-sm text-ink-300">
            Turn your script or footage into a narrated master, vertical Shorts and downloadable assets.
          </p>
        </div>
        <a className="btn-secondary gap-2" href="/local-studio/index.html">
          Open Quick Cut <span className="text-xs font-normal text-signal-400">On device</span>
        </a>
      </div>
      <VideoMaker />
    </AppShell>
  );
}
