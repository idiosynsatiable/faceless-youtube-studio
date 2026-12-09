'use strict';

const MAX_SECONDS = 240;
const MAX_SCENES = 30;
const DRAFT_KEY = 'faceless-quick-cut-v1';
const RATIO = { vertical: [720, 1280], wide: [1280, 720] };
const THEMES = {
  midnight: ['#101829', '#294335', '#dcf3ad'],
  amber: ['#24152a', '#6b3822', '#ffcf8a'],
  glacier: ['#0b2331', '#275470', '#adf2f0'],
};
const $ = (id) => document.getElementById(id);
const canvas = $('preview');
const ctx = canvas.getContext('2d', { alpha: false });
let scenes = [];
let recording = null;
let audioFile = null;
let audioDuration = 0;
let audioRequest = 0;
let audioPending = false;
let output = [];
let scriptNeedsBuild = false;

const words = (text) => text.trim().split(/\s+/u).filter(Boolean);
const total = () => scenes.reduce((sum, scene) => sum + scene.seconds, 0);

function notify(status, error = '') {
  $('status').textContent = status;
  $('error').textContent = error;
  $('error').hidden = !error;
}

function saveDraft() {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({
      title: $('title').value, script: $('script').value, format: $('format').value,
      theme: $('theme').value, captions: $('captions').checked, scriptNeedsBuild,
      scenes: scenes.map(({ text, seconds }) => ({ text, seconds })),
    }));
  } catch { /* File URLs and private browsing may disallow storage. */ }
}

function loadDraft() {
  try {
    const draft = JSON.parse(localStorage.getItem(DRAFT_KEY));
    if (!draft) return;
    if (typeof draft.title === 'string') $('title').value = draft.title;
    if (typeof draft.script === 'string') $('script').value = draft.script;
    if (Object.hasOwn(RATIO, draft.format)) $('format').value = draft.format;
    if (Object.hasOwn(THEMES, draft.theme)) $('theme').value = draft.theme;
    $('captions').checked = draft.captions !== false;
    scriptNeedsBuild = Boolean(draft.scriptNeedsBuild);
    scenes = (Array.isArray(draft.scenes) ? draft.scenes : []).slice(0, MAX_SCENES).flatMap((scene) =>
      typeof scene?.text === 'string' && Number.isFinite(scene.seconds)
        ? [{ text: scene.text.slice(0, 480), seconds: Math.max(1, Math.min(60, scene.seconds)), image: null }]
        : []);
  } catch { /* A damaged draft can be rebuilt from the script. */ }
}

function build() {
  const raw = $('script').value.trim();
  if (!raw) return notify('Add a script to build scenes.', 'The script is empty.');
  const parts = raw.split(/\n[ \t]*\n/).flatMap((paragraph) => {
    const list = words(paragraph);
    const chunks = [];
    let chunk = [];
    let length = 0;
    for (const word of list) {
      if (chunk.length >= 35 || length + word.length > 460) {
        if (chunk.length) chunks.push(chunk.join(' '));
        chunk = [];
        length = 0;
      }
      chunk.push(word);
      length += word.length + 1;
    }
    if (chunk.length) chunks.push(chunk.join(' '));
    return chunks;
  });
  if (parts.length > MAX_SCENES || parts.some((part) => part.length > 480)) {
    return notify('Shorten the script and try again.', 'Quick Cut supports up to 30 scenes with at most 480 characters each.');
  }
  // Preserve manual adjustments for unchanged scenes in script order.
  const available = new Map();
  for (const scene of scenes) {
    if (!available.has(scene.text)) available.set(scene.text, []);
    available.get(scene.text).push(scene);
  }
  const previous = scenes;
  scenes = parts.map((text) => available.get(text)?.shift() ?? {
    text, seconds: Math.max(3, Math.ceil(words(text).length / 2.45)), image: null,
  });
  for (const scene of previous) if (!scenes.includes(scene)) scene.image?.close();
  scriptNeedsBuild = false;
  $('seek').value = 0;
  showScenes();
  refresh();
  saveDraft();
  notify('Set the timing and add images, or render these scenes as title cards.');
}

function showScenes() {
  const fragment = document.createDocumentFragment();
  scenes.forEach((scene, index) => {
    const row = document.createElement('fieldset');
    row.className = 'scene';
    const label = document.createElement('legend');
    label.textContent = 'Scene ' + (index + 1);
    row.append(label);

    const text = field('Scene text', 'textarea');
    text.input.value = scene.text;
    text.input.maxLength = 480;
    text.input.addEventListener('input', () => {
      scene.text = text.input.value;
      refresh();
      saveDraft();
    });
    row.append(text.label);

    const choices = document.createElement('div');
    choices.className = 'options';
    const seconds = field('Seconds', 'input');
    Object.assign(seconds.input, { type: 'number', min: 1, max: 60, step: '.1', value: scene.seconds });
    seconds.input.addEventListener('change', () => {
      scene.seconds = Math.min(60, Math.max(1, Number(seconds.input.value) || 1));
      seconds.input.value = scene.seconds;
      refresh();
      saveDraft();
    });
    const still = field('Scene image', 'input');
    Object.assign(still.input, { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/avif' });
    const imageName = document.createElement('span');
    imageName.className = 'hint';
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'quiet';
    remove.textContent = 'Remove image';
    const updateImageLabel = () => {
      imageName.textContent = scene.imageName || '';
      remove.hidden = !scene.image;
    };
    let revision = 0;
    still.input.addEventListener('change', async () => {
      const request = ++revision;
      const file = still.input.files[0];
      if (!file) return;
      try {
        if (file.size > 15 * 1024 * 1024) throw new Error('Choose an image under 15 MB.');
        // Decode through a DOM image so resizing retains the source proportions.
        const url = URL.createObjectURL(file);
        let bitmap;
        try {
          const image = new Image();
          image.src = url;
          await image.decode();
          const scale = Math.min(1, 1280 / Math.max(image.naturalWidth, image.naturalHeight));
          bitmap = await createImageBitmap(image, {
            resizeWidth: Math.max(1, Math.round(image.naturalWidth * scale)),
            resizeHeight: Math.max(1, Math.round(image.naturalHeight * scale)),
            resizeQuality: 'high',
          });
        } finally { URL.revokeObjectURL(url); }
        if (request !== revision || !scenes.includes(scene) || recording) {
          bitmap.close();
          return;
        }
        scene.image?.close();
        scene.image = bitmap;
        scene.imageName = file.name;
        updateImageLabel();
        refresh();
      } catch {
        if (request === revision) notify('Image could not be added.', 'Choose a readable JPG, PNG, WebP or AVIF under 15 MB.');
      }
    });
    remove.addEventListener('click', () => {
      revision++;
      scene.image?.close();
      scene.image = null;
      scene.imageName = '';
      still.input.value = '';
      updateImageLabel();
      refresh();
    });
    row.addEventListener('focusin', () => {
      $('seek').value = scenes.slice(0, index).reduce((sum, previous) => sum + previous.seconds, 0);
      paintAt(Number($('seek').value));
    });
    updateImageLabel();
    choices.append(seconds.label, still.label);
    row.append(choices, imageName, remove);
    fragment.append(row);
  });
  $('scenes').replaceChildren(fragment);
  $('empty-scenes').hidden = Boolean(scenes.length);
}

function field(name, tag) {
  const label = document.createElement('label');
  label.append(name);
  const input = document.createElement(tag);
  label.append(input);
  return { label, input };
}

function captionsFor(text) {
  const cues = [];
  let current = [];
  let length = 0;
  for (const word of words(text)) {
    if (current.length && (current.length === 8 || length + word.length > 52)) {
      cues.push(current.join(' '));
      current = [];
      length = 0;
    }
    current.push(word);
    length += word.length + 1;
  }
  if (current.length) cues.push(current.join(' '));
  return cues;
}

function timeline() {
  let start = 0;
  return scenes.map((scene) => {
    const end = start + scene.seconds;
    const captions = captionsFor(scene.text);
    const secondsPerWord = scene.seconds / Math.max(1, words(scene.text).length);
    let position = start;
    const cues = captions.map((text, index) => {
      const cueEnd = index + 1 === captions.length ? end : position + secondsPerWord * words(text).length;
      const cue = { text, start: position, end: cueEnd };
      position = cueEnd;
      return cue;
    });
    const entry = { ...scene, start, end, cues };
    start = end;
    return entry;
  });
}

function wrapped(text, width, maxLines) {
  const lines = [];
  let line = '';
  for (let word of words(text)) {
    if (ctx.measureText(word).width > width) {
      while (word.length > 1 && ctx.measureText(word + '…').width > width) word = word.slice(0, -1);
      word += '…';
    }
    const candidate = line ? line + ' ' + word : word;
    if (ctx.measureText(candidate).width > width && line) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const last = maxLines - 1;
    while (lines[last].length > 1 && ctx.measureText(lines[last] + '…').width > width) lines[last] = lines[last].slice(0, -1);
    lines[last] += '…';
  }
  return lines.slice(0, maxLines);
}

function paintAt(time, entries = timeline()) {
  const [w, h] = RATIO[$('format').value];
  const [dark, light, accent] = THEMES[$('theme').value];
  const scene = entries.find((entry) => time < entry.end - 1e-6) ?? entries.at(-1);
  const elapsed = scene ? Math.max(0, Math.min(scene.seconds, time - scene.start)) : 0;
  const gradient = ctx.createLinearGradient(0, 0, w, h);
  gradient.addColorStop(0, dark);
  gradient.addColorStop(1, light);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, w, h);
  if (scene?.image) {
    const zoom = Math.max(w / scene.image.width, h / scene.image.height) * (1 + .06 * elapsed / scene.seconds);
    const iw = scene.image.width * zoom, ih = scene.image.height * zoom;
    ctx.drawImage(scene.image, (w - iw) / 2, (h - ih) / 2, iw, ih);
    const tint = ctx.createLinearGradient(0, 0, 0, h);
    tint.addColorStop(0, '#0008');
    tint.addColorStop(.32, '#0000');
    tint.addColorStop(.62, '#0000');
    tint.addColorStop(1, '#000b');
    ctx.fillStyle = tint;
    ctx.fillRect(0, 0, w, h);
  }
  const margin = Math.round(w * .08);
  ctx.fillStyle = accent;
  ctx.fillRect(margin, Math.round(h * .09), w * .07, 5);
  ctx.font = '700 ' + Math.round(w * .025) + 'px system-ui';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#ffffff';
  const title = $('title').value.trim() || 'Untitled video';
  ctx.fillText(wrapped(title, w - 2 * margin, 1)[0], margin, h * .115);

  if (!scene?.image) {
    const font = Math.round(w * (w < h ? .08 : .055));
    ctx.font = '750 ' + font + 'px system-ui';
    const cardText = scene ? (scene.text.match(/^[^.!?]+[.!?]?/u)?.[0] || scene.text) : title;
    const lines = wrapped(cardText, w - 2 * margin, w < h ? 5 : 3);
    const y = h * .46 - (lines.length * font * 1.1) / 2;
    lines.forEach((line, index) => ctx.fillText(line, margin, y + index * font * 1.1));
  }
  if ($('captions').checked && scene?.cues.length) {
    const cue = scene.cues.find((item) => time < item.end) ?? scene.cues.at(-1);
    const size = Math.round(w * (w < h ? .047 : .031));
    ctx.font = '650 ' + size + 'px system-ui';
    const lines = wrapped(cue.text, w - 2 * margin - 24, 3);
    const y = h * .88 - lines.length * size * 1.24;
    ctx.fillStyle = '#0b0d10eb';
    ctx.fillRect(margin - 12, y - 10, w - 2 * margin + 24, lines.length * size * 1.24 + 20);
    ctx.fillStyle = '#ffffff';
    lines.forEach((line, index) => ctx.fillText(line, margin, y + size * 1.24 * index));
  }
}

function refresh() {
  const seconds = total();
  const [width, height] = RATIO[$('format').value];
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  $('duration').textContent = scenes.length + ' scenes · ' + Number(seconds.toFixed(1)) + ' s';
  $('seek').max = Math.max(1, seconds);
  $('seek').disabled = !scenes.length || Boolean(recording);
  $('fit').disabled = !audioFile || !scenes.length || Boolean(recording);
  $('render').disabled = !scenes.length || scriptNeedsBuild || audioPending || Boolean(recording);
  $('remove-audio').hidden = !audioFile && !audioPending;
  paintAt(Number($('seek').value));
}

function timestamp(seconds) {
  const ms = Math.round(seconds * 1000);
  return [
    Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60,
  ].map((part) => String(part).padStart(2, '0')).join(':') + ',' + String(ms % 1000).padStart(3, '0');
}

function srt(entries) {
  let number = 0;
  return entries.flatMap((entry) => entry.cues.map((cue) =>
    ++number + '\n' + timestamp(cue.start) + ' --> ' + timestamp(cue.end)
      + '\n' + cue.text.replace(/-->/g, '→') + '\n'
  )).join('\n');
}

function audioContext() {
  return new (window.AudioContext || window.webkitAudioContext)();
}

async function inspectAudio() {
  const request = ++audioRequest;
  audioFile = null;
  audioDuration = 0;
  const file = $('audio').files[0];
  audioPending = Boolean(file);
  $('audio-info').textContent = file ? 'Loading audio…' : '';
  refresh();
  if (!file) return;
  let audio;
  try {
    if (file.size > 30 * 1024 * 1024) throw new Error('Choose audio under 30 MB.');
    audio = audioContext();
    const buffer = await audio.decodeAudioData(await file.arrayBuffer());
    if (request !== audioRequest) return;
    if (buffer.duration > MAX_SECONDS) throw new Error('Choose audio up to four minutes long.');
    audioFile = file;
    audioDuration = buffer.duration;
    $('audio-info').textContent = audioDuration.toFixed(1) + ' s';
    notify('Audio is ready. Fit the scene timing to it if needed.');
  } catch (error) {
    if (request === audioRequest) {
      $('audio-info').textContent = '';
      $('audio').value = '';
      notify('Audio could not be added.', error instanceof Error ? error.message : 'Choose a readable MP3, M4A or WAV.');
    }
  } finally {
    if (audio) await audio.close().catch(() => {});
    if (request === audioRequest) {
      audioPending = false;
      refresh();
    }
  }
}

function fitAudio() {
  const target = Math.ceil(audioDuration * 10);
  if (target < scenes.length * 10 || target > scenes.length * 600) {
    return notify('Adjust the scene count first.', 'Each scene needs between 1 and 60 seconds.');
  }
  let remaining = target;
  let weight = scenes.reduce((sum, scene) => sum + Math.max(1, words(scene.text).length), 0);
  scenes.forEach((scene, index) => {
    const sceneWeight = Math.max(1, words(scene.text).length);
    const left = scenes.length - index - 1;
    const ticks = Math.max(10, remaining - left * 600, Math.min(600, remaining - left * 10, Math.round(remaining * sceneWeight / weight)));
    scene.seconds = ticks / 10;
    remaining -= ticks;
    weight -= sceneWeight;
  });
  showScenes();
  refresh();
  saveDraft();
  notify('Scene timing now matches the audio.');
}

function chooseRecorder(stream) {
  const audio = stream.getAudioTracks().length > 0;
  const candidates = [
    audio ? 'video/mp4;codecs=avc1.42001f,mp4a.40.2' : 'video/mp4;codecs=avc1.42001f',
    audio ? 'video/mp4;codecs=avc1.4d0028,mp4a.40.2' : 'video/mp4;codecs=avc1.4d0028',
    audio ? 'video/webm;codecs=vp8,opus' : 'video/webm;codecs=vp8',
    'video/webm',
  ];
  for (const mimeType of candidates) {
    if (!MediaRecorder.isTypeSupported(mimeType)) continue;
    try { return new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 3500000 }); }
    catch { /* The next codec may be available on this device. */ }
  }
  throw new Error('This browser cannot encode video. Try a current version of Chrome or Edge.');
}

function showResult(blob, entries) {
  const video = $('playback');
  video.removeAttribute('src');
  for (const url of output) URL.revokeObjectURL(url);
  const ext = blob.type.startsWith('video/mp4') ? 'mp4' : 'webm';
  const base = ($('title').value.trim().replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'faceless-video').slice(0, 100);
  output = [URL.createObjectURL(blob), URL.createObjectURL(new Blob([srt(entries)], { type: 'text/plain;charset=utf-8' }))];
  video.src = output[0];
  $('video-output').href = output[0];
  $('video-output').download = base + '.' + ext;
  $('video-output').textContent = 'Download ' + ext.toUpperCase();
  $('caption-output').href = output[1];
  $('caption-output').download = base + '.srt';
  $('result').hidden = false;
  notify('Video ready. Play it here or download it with the caption file.');
}

async function render() {
  if (recording || scriptNeedsBuild || audioPending || !scenes.length) return;
  const entries = timeline();
  const duration = entries.at(-1).end;
  if (duration > MAX_SECONDS + .0001) return notify('Shorten the timeline.', 'Quick Cut supports up to four minutes per render.');
  if (audioDuration > duration + .1) return notify('The audio is longer than the timeline.', 'Use Fit scenes to audio or increase scene durations.');
  if (!window.MediaRecorder || !canvas.captureStream) return notify('Video export is unavailable in this browser.', 'Open Quick Cut in a current version of Chrome or Edge.');

  const job = { cancelled: false };
  recording = job;
  $('project').disabled = true;
  $('scenes').querySelectorAll('fieldset').forEach((row) => { row.disabled = true; });
  $('cancel').hidden = false;
  $('progress').hidden = false;
  $('progress').value = 0;
  $('playback').pause();
  refresh();
  notify('Preparing the video. Keep this tab visible.');

  let stream;
  let audio;
  let voice;
  let frame;
  let abortFrame;
  try {
    let destination;
    if (audioFile) {
      audio = audioContext();
      await audio.resume();
      const buffer = await audio.decodeAudioData(await audioFile.arrayBuffer());
      destination = audio.createMediaStreamDestination();
      voice = audio.createBufferSource();
      voice.buffer = buffer;
      voice.connect(destination);
    }
    if (job.cancelled) return;
    paintAt(0, entries);
    stream = canvas.captureStream(30);
    if (destination) for (const track of destination.stream.getAudioTracks()) stream.addTrack(track);
    const recorder = chooseRecorder(stream);
    const chunks = [];
    recorder.addEventListener('dataavailable', (event) => { if (event.data.size) chunks.push(event.data); });
    const finished = new Promise((resolve, reject) => {
      recorder.addEventListener('stop', () => resolve(new Blob(chunks, { type: recorder.mimeType || chunks[0]?.type })), { once: true });
      recorder.addEventListener('error', () => {
        abortFrame?.();
        reject(new Error('The browser encoder stopped unexpectedly. Try a shorter video.'));
      }, { once: true });
    });
    void finished.catch(() => {});
    recorder.start(1000);
    voice?.start();
    const start = performance.now();
    notify('Rendering in real time. Keep this tab visible until export completes.');
    await new Promise((resolve) => {
      abortFrame = resolve;
      function draw() {
        const time = (performance.now() - start) / 1000;
        paintAt(Math.min(time, duration), entries);
        $('progress').value = Math.min(1, time / duration);
        if (time >= duration || job.cancelled) resolve();
        else frame = requestAnimationFrame(draw);
      }
      frame = requestAnimationFrame(draw);
      job.cancelFrames = resolve;
    });
    if (recorder.state !== 'inactive') recorder.stop();
    const blob = await finished;
    if (!job.cancelled) {
      if (!blob.size) throw new Error('The browser produced an empty video. Try switching browsers.');
      showResult(blob, entries);
    }
  } catch (error) {
    if (!job.cancelled) notify('Rendering failed.', error instanceof Error ? error.message : 'Try a shorter project.');
  } finally {
    cancelAnimationFrame(frame);
    if (voice) {
      try { voice.stop(); } catch { /* The source may not have started. */ }
    }
    stream?.getTracks().forEach((track) => track.stop());
    if (audio) await audio.close().catch(() => {});
    if (job.cancelled) notify(job.reason);
    recording = null;
    $('project').disabled = false;
    $('scenes').querySelectorAll('fieldset').forEach((row) => { row.disabled = false; });
    $('cancel').hidden = true;
    $('progress').hidden = true;
    refresh();
  }
}

function cancel(reason) {
  if (!recording) return;
  recording.cancelled = true;
  recording.reason = reason;
  recording.cancelFrames?.();
}

$('build').addEventListener('click', build);
$('example').addEventListener('click', () => {
  if (($('script').value.trim() || scenes.length) && !confirm('Replace this draft with the sample?')) return;
  $('title').value = 'Why the Moon looks different';
  $('script').value = 'The Moon changes shape in the sky, but the Moon itself stays round.\n\nSunlight always illuminates half the Moon. As it orbits Earth, we see that lit half from different angles.\n\nLook for the Moon at the same time tomorrow and compare how its bright edge has moved.';
  build();
});
$('audio').addEventListener('change', () => void inspectAudio());
$('fit').addEventListener('click', fitAudio);
$('remove-audio').addEventListener('click', () => {
  $('audio').value = '';
  void inspectAudio();
  notify('Audio removed.');
});
$('seek').addEventListener('input', () => paintAt(Number($('seek').value)));
$('render').addEventListener('click', () => void render());
$('cancel').addEventListener('click', () => cancel('Render cancelled. Your scenes are ready to render again.'));
$('script').addEventListener('input', () => {
  scriptNeedsBuild = true;
  notify('Build scenes to apply the script changes.');
  refresh();
  saveDraft();
});
for (const id of ['title', 'format', 'theme', 'captions']) {
  $(id).addEventListener('input', () => { refresh(); saveDraft(); });
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) cancel('Render stopped when this tab went into the background. Keep it visible and render again.');
});
window.addEventListener('beforeunload', (event) => {
  if (recording) event.preventDefault();
});
loadDraft();
showScenes();
refresh();
