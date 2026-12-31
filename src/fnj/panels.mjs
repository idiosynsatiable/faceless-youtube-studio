// An optional alignment aid for whole-cell proofs. A similar image is not an approval.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { id, requireThat as check } from './proof.mjs';

const width = 96, height = 54, stride = width * height * 3;
function decode(file, filters, bytes) {
  const result = spawnSync('/usr/bin/ffmpeg', ['-v', 'error', '-nostdin', '-xerror',
    '-protocol_whitelist', 'file', '-threads', '2', '-i', file, '-map', '0:v:0', '-an',
    ...filters, '-threads', '2', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'],
    { timeout: 900000, maxBuffer: bytes + 65536 });
  check(!result.error && !result.stderr.length && result.status === 0 &&
    result.stdout.length === bytes, 'Could not decode requested picture count');
  return result.stdout;
}

function loadGrid(file, option) {
  const { grid, inset } = option || {};
  const head = Buffer.alloc(24), fd = fs.openSync(file, 'r');
  try { check(fs.readSync(fd, head, 0, 24, 0) === 24, 'Incomplete sheet'); }
  finally { fs.closeSync(fd); }
  const sw = head.readUInt32BE(16), sh = head.readUInt32BE(20);
  check(Number.isInteger(grid) && grid >= 1 && grid <= 8 && sw * sh <= 24e6 &&
    Math.abs(sw * 9 / (sh * 16) - 1) < 0.01 && Number.isFinite(inset) &&
    inset >= 0 && inset <= sw / grid * 0.1 && sw / grid - 2 * inset >= width,
    'Specify a square grid on a 16:9 PNG and a valid horizontal inset in source pixels');
  const raw = decode(file, ['-frames:v', '1'], sw * sh * 3);
  const span = sw / grid - 2 * inset;
  return Array.from({ length: grid * grid }, (_, k) => {
    const tile = Buffer.alloc(stride);
    const left = (k % grid) * sw / grid + inset;
    const top = (Math.floor(k / grid) + 0.5) * sh / grid - span * height / width / 2;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const x0 = Math.round(left + x * span / width);
      const x1 = Math.round(left + (x + 1) * span / width);
      const y0 = Math.max(0, Math.round(top + y * span / width));
      const y1 = Math.min(sh, Math.round(top + (y + 1) * span / width));
      for (let ch = 0; ch < 3; ch++) {
        let sum = 0;
        for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++)
          sum += raw[(j * sw + i) * 3 + ch];
        tile[(y * width + x) * 3 + ch] = Math.round(sum / ((x1 - x0) * (y1 - y0)));
      }
    }
    return tile;
  });
}

export function compareCell(pixels, cells, key) {
  check(Number.isInteger(key) && key >= 1 && key <= cells.length, 'Invalid one-based panel number');
  check(pixels.length === stride && cells.every(c => c.length === stride), 'Invalid comparison proxy');
  const errors = cells.map(cell => {
    let total = 0;
    for (let i = 0; i < stride; i++) total += Math.abs(pixels[i] - cell[i]);
    return total / stride;
  });
  let mirror = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++)
    for (let c = 0; c < 3; c++) mirror += Math.abs(pixels[(y * width + x) * 3 + c] -
      cells[key - 1][(y * width + width - 1 - x) * 3 + c]);
  const best = Math.min(...errors), error = errors[key - 1];
  const flags = [];
  if (error - best > 1) flags.push('check-panel');
  if (mirror / stride < error) flags.push('check-mirror');
  if (error > 18) flags.push('check-color-or-effect');
  return { nearest: errors.indexOf(best) + 1, error, mirror: mirror / stride, flags };
}

export function auditPanels(proof, media, layouts, getSheet) {
  check(proof.frames.length > 0 && proof.frames.length <= 3600, 'Use a proof of at most 3600 frames');
  const pictures = decode(media, ['-vf', 'scale=96:54:flags=area'], proof.frames.length * stride);
  const cache = new Map(), flags = [];
  let highestError = 0, sameAsNearest = 0;
  for (const [i, frame] of proof.frames.entries()) {
    const name = frame.asset;
    check(id(name) && Object.hasOwn(layouts, name), 'Missing source layout for ' + name);
    if (!cache.has(name)) cache.set(name, loadGrid(getSheet(name), layouts[name]));
    const tile = pictures.subarray(i * stride, (i + 1) * stride);
    const info = compareCell(tile, cache.get(name), frame.key);
    if (info.nearest === frame.key) sameAsNearest++;
    highestError = Math.max(highestError, info.error);
    if (info.flags.length) flags.push({ frame:i, asset:name, expected:frame.key, ...info });
  }
  return { mediaHash: proof.mediaHash, frames:proof.frames.length, sameAsNearest,
    highestError, flags, releaseAllowed:false };
}
