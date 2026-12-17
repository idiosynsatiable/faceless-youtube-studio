export default function UploadPackagePanel() {
  return (
    <section className="card space-y-4" aria-labelledby="private-uploads">
      <h2 className="text-lg font-semibold" id="private-uploads">Send a reviewed video to YouTube</h2>
      <p className="text-sm text-ink-300">
        Open a finished master or Short in Autopilot and choose <strong>Review upload</strong>.
        Preview the exact video, confirm the destination channel, and check the description and sources.
      </p>
      <p className="text-sm text-ink-300">
        Choose the audience and synthetic content disclosure before selecting <strong>Upload as private</strong>.
        Keep each MP4 under 200 MB. You can check processing in YouTube Studio after the transfer.
      </p>
      <a href="/autopilot" className="btn-primary inline-flex">Open Autopilot</a>
    </section>
  );
}
