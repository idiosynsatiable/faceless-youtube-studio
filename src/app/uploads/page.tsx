import AppShell from '@/components/AppShell';
import UploadPackagePanel from '@/components/UploadPackagePanel';
import YouTubeConnectionPanel from '@/components/YouTubeConnectionPanel';

export const dynamic = 'force-dynamic';

export default function UploadsPage() {
  return (
    <AppShell>
      <h1 className="text-3xl font-semibold">Uploads</h1>
      <YouTubeConnectionPanel destination="uploads" />
      <UploadPackagePanel />
    </AppShell>
  );
}
