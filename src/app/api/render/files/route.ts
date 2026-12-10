import path from 'node:path';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { NextResponse } from 'next/server';
import { safeJoinUnderRoot, validateInputPath } from '@/worker/path-allowlist';

export const runtime = 'nodejs';

function contentType(filename: string): string {
  if (filename.endsWith('.mp4')) return 'video/mp4';
  if (filename.endsWith('.jpg') || filename.endsWith('.jpeg')) return 'image/jpeg';
  if (filename.endsWith('.srt')) return 'application/x-subrip';
  if (filename.endsWith('.vtt')) return 'text/vtt';
  if (filename.endsWith('.txt')) return 'text/plain; charset=utf-8';
  if (filename.endsWith('.png')) return 'image/png';
  if (filename.endsWith('.json')) return 'application/json; charset=utf-8';
  return 'application/octet-stream';
}

function parseRange(header: string, size: number): { start: number; end: number } | null {
  const match = header.match(/^bytes=(\d*)-(\d*)$/);
  if (!match || (!match[1] && !match[2]) || size === 0) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start <= end ? { start, end } : null;
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const relativePath = url.searchParams.get('path') ?? '';
  if (!relativePath || relativePath.length > 500) {
    return NextResponse.json({ error: 'invalid_path' }, { status: 400 });
  }

  const root = path.resolve(/* turbopackIgnore: true */ process.env.WORKER_OUTPUT_ROOT ?? '/var/lib/faceless-studio/exports');
  const joined = safeJoinUnderRoot(root, relativePath);
  if (!joined.ok || !joined.resolved || joined.resolved.includes(`${path.sep}_work${path.sep}`)) {
    return NextResponse.json({ error: 'unsafe_path' }, { status: 400 });
  }

  try {
    const actualPath = await fs.realpath(joined.resolved);
    if (!validateInputPath(actualPath, [await fs.realpath(/* turbopackIgnore: true */ root)]).ok) {
      return NextResponse.json({ error: 'not_found' }, { status: 404 });
    }
    const stat = await fs.stat(actualPath);
    if (!stat.isFile()) return NextResponse.json({ error: 'not_found' }, { status: 404 });

    const filename = path.basename(joined.resolved).replace(/[^A-Za-z0-9._-]/g, '_');
    const mime = contentType(filename);
    const display = url.searchParams.get('preview') === '1' && mime === 'video/mp4' ? 'inline' : 'attachment';
    const rangeHeader = request.headers.get('Range');
    const range = rangeHeader ? parseRange(rangeHeader, stat.size) : null;
    if (rangeHeader && !range) {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } });
    }
    const headers: Record<string, string> = {
      'Content-Type': mime,
      'Content-Length': String(range ? range.end - range.start + 1 : stat.size),
      'Content-Disposition': `${display}; filename="${filename}"`,
      'Cache-Control': 'private, no-store',
      'Accept-Ranges': 'bytes',
      'X-Content-Type-Options': 'nosniff'
    };
    if (range) headers['Content-Range'] = `bytes ${range.start}-${range.end}/${stat.size}`;
    return new Response(Readable.toWeb(createReadStream(actualPath, range ?? undefined)) as ReadableStream<Uint8Array>, {
      status: range ? 206 : 200,
      headers
    });
  } catch {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
}
