'use strict';

const MAX_SECONDS = 240;
const MAX_SCENES = 30;
const DRAFT_KEY = 'faceless-quick-cut-v1';
const RATIO = { vertical: [720, 1280], wide: [1280, 720], square: [1080, 1080] };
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
let pending = false;
let playback = null;
let expectedAudio = '';
let output = [];
let scriptNeedsBuild = false;
const undoList = [], redoList = [];
let current, lastInput, lastTime = 0;
const bitmaps = new Set();

const words = (text) => text.trim().split(/\s+/u).filter(Boolean);
const total = () => scenes.reduce((sum, scene) => sum + scene.seconds, 0);

function notify(status, error = '') {
  $('status').textContent = status;
  $('error').textContent = error;
  $('error').hidden = !error;
}

function snapshot() {
  return {
    title: $('title').value, script: $('script').value, format: $('format').value,
    theme: $('theme').value, captions: $('captions').checked, scriptNeedsBuild,
    scenes: scenes.map(scene => ({...scene})), audioFile, audioDuration, expectedAudio,
    position: Number($('seek').value)
  };
}

function textDraft(state) {
  const { title, script, format, theme, captions, scriptNeedsBuild, scenes, expectedAudio } = state;
  return { title, script, format, theme, captions, scriptNeedsBuild, expectedAudio,
    scenes: scenes.map(({text, seconds, imageName}) => ({text, seconds, imageName})) };
}

function persist() {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(textDraft(current)));
  } catch { projectMessage('Browser storage unavailable. Save a .qcut file to keep this project.', true); }
}

// Snapshot scene properties and share immutable media until its last reference disappears.
function releaseUnused() {
  const used = new Set();
  let unusedPixels = 0;
  for (const scene of current.scenes) if (scene.image) used.add(scene.image);
  // Keep at least the most recent undo. Older edits may share bitmaps, so count
  // each only once and stop retaining older batches after ~48 MiB of extra RGBA.
  for (let i=undoList.length-1; i>=0; i--) {
    if (unusedPixels >= 12 * 1024 * 1024) {
      undoList.splice(0,i+1);
      break;
    }
    for (const {image} of undoList[i].scenes) if (image && !used.has(image)) {
      used.add(image);
      unusedPixels += image.width * image.height;
    }
  }
  for (const bitmap of bitmaps) if (!used.has(bitmap)) {
    bitmap.close();
    bitmaps.delete(bitmap);
  }
}

function saveDraft(input = null) {
  const now = Date.now();
  if (!input || input !== lastInput || now - lastTime > 850) {
    undoList.push(current);
    if (undoList.length > 30) undoList.shift();
  }
  lastTime = now;
  lastInput = input;
  redoList.length = 0;
  current = snapshot();
  releaseUnused();
  $('outdated').hidden = false;
  refresh();
  persist();
}

function applyState(state) {
  for (const id of ['title', 'script', 'format', 'theme']) $(id).value = state[id];
  $('captions').checked = state.captions;
  scriptNeedsBuild = state.scriptNeedsBuild;
  scenes = state.scenes.map(scene => ({...scene}));
  audioFile = state.audioFile;
  audioDuration = state.audioDuration;
  expectedAudio = state.expectedAudio;
  $('audio').value = '';
  $('seek').max = Math.max(1,total());
  $('seek').value = state.position;
  showScenes();
}

function stepHistory(from, to, message) {
  if (pending || recording || !from.length) return;
  lastInput = null;
  to.push(current);
  current = from.pop();
  applyState(current);
  $('outdated').hidden = false;
  refresh();
  persist();
  $('edit-status').textContent = message;
  notify(scriptNeedsBuild ? 'Build scenes to apply your script changes.' : message);
}

function loadDraft() {
  try {
    const draft = JSON.parse(localStorage.getItem(DRAFT_KEY));
    if (!draft) return;
    if (typeof draft.title === 'string') $('title').value = draft.title.slice(0,100);
    if (typeof draft.script === 'string') $('script').value = draft.script.slice(0,14458);
    if (typeof draft.expectedAudio === 'string') expectedAudio = draft.expectedAudio.slice(0,255);
    if (Object.hasOwn(RATIO, draft.format)) $('format').value = draft.format;
    if (Object.hasOwn(THEMES, draft.theme)) $('theme').value = draft.theme;
    $('captions').checked = draft.captions !== false;
    scriptNeedsBuild = Boolean(draft.scriptNeedsBuild);
    scenes = (Array.isArray(draft.scenes) ? draft.scenes : []).slice(0, MAX_SCENES).flatMap((scene) =>
      typeof scene?.text === 'string' && Number.isFinite(scene.seconds)
        ? [{ text: scene.text.slice(0, 480), seconds: Math.max(1, Math.min(60, scene.seconds)), image: null,
             imageName: typeof scene.imageName === 'string' ? scene.imageName.slice(0,255) : '' }]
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
    const key = words(scene.text).join(' ');
    if (!available.has(key)) available.set(key, []);
    available.get(key).push(scene);
  }
  scenes = parts.map((text) => available.get(text)?.shift() ?? {
    text, seconds: Math.max(3, Math.ceil(words(text).length / 2.45)), image: null,
  });
  scriptNeedsBuild = false;
  $('seek').value = 0;
  showScenes();
  saveDraft();
  notify('Set the timing and add images, or render these scenes as title cards.');
}

function syncScript() {
  $('script').value = scenes.map(scene => scene.text).join('\n\n');
}

function splitScene(scene, cursor) {
  const cuts = [...scene.text.matchAll(/\S(?=\s+\S)/gu)].map(m => m.index + m[0].length);
  const ticks = Math.round(scene.seconds * 10);
  if (!cuts.length || ticks < 20) return null;
  const target = cursor > 0 && cursor < scene.text.length ? cursor : scene.text.length / 2;
  const cut = cuts.reduce((best,v) => Math.abs(v-target) < Math.abs(best-target) ? v : best);
  const first = scene.text.slice(0, cut).trim(), second = scene.text.slice(cut).trim();
  const left = Math.max(10, Math.min(ticks-10, Math.round(ticks*words(first).length / words(scene.text).length)));
  return [{...scene, text:first, seconds:left/10}, {...scene,text:second,seconds:(ticks-left)/10}];
}

function editScene(action, index, cursor) {
  if (recording || pending || scriptNeedsBuild || !scenes[index]) return;
  const scene = scenes[index];
  let selected = index;
  const info = $('edit-status');
  if (['Split', 'Duplicate'].includes(action) && scenes.length >= MAX_SCENES) {
    info.textContent = 'The timeline holds up to 30 scenes.';
    return;
  }
  if (action === 'Split') {
    const pair = splitScene(scene, cursor);
    if (!pair) {
      info.textContent = 'Use two or more words and at least two seconds to split a scene.';
      return;
    }
    scenes.splice(index, 1, ...pair);
    selected++;
  } else if (action === 'Duplicate') {
    scenes.splice(++selected, 0, {...scene});
  } else if (action === 'Delete') {
    scenes.splice(index, 1);
    selected = Math.min(index, scenes.length-1);
  } else {
    selected += action === 'Earlier' ? -1 : 1;
    if (!scenes[selected]) return;
    scenes.splice(index, 1);
    scenes.splice(selected, 0, scene);
  }
  syncScript();
  $('seek').max = Math.max(1, total());
  $('seek').value = scenes.slice(0,Math.max(0,selected)).reduce((sum,s) => sum+s.seconds,0);
  showScenes();
  saveDraft();
  info.textContent = action === 'Delete' ? 'Scene removed. Use Undo to restore it.' : 'Scene ' + (selected+1) + ' selected.';
  const row = $('scenes').children[selected];
  if (row) {
    row.focus({preventScroll:true});
    row.scrollIntoView({block:'nearest'});
  } else $('undo').focus();
}

function showScenes() {
  $('edit-status').textContent = '';
  const fragment = document.createDocumentFragment();
  scenes.forEach((scene, index) => {
    const row = document.createElement('fieldset');
    row.className = 'scene';
    row.tabIndex = -1;
    const label = document.createElement('legend');
    label.textContent = 'Scene ' + (index + 1);
    row.append(label);

    const text = field('Scene text', 'textarea');
    text.input.value = scene.text;
    text.input.maxLength = 480;
    text.input.addEventListener('input', () => {
      scene.text = text.input.value;
      syncScript();
      saveDraft(text.input);
    });
    row.append(text.label);

    const choices = document.createElement('div');
    choices.className = 'options';
    const seconds = field('Seconds', 'input');
    Object.assign(seconds.input, { type: 'number', min: 1, max: 60, step: '.1', value: scene.seconds });
    seconds.input.addEventListener('change', () => {
      scene.seconds = Math.min(60, Math.max(1, Math.round(Number(seconds.input.value) * 10) / 10 || 1));
      seconds.input.value = scene.seconds;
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
      imageName.textContent = (scene.imageName && !scene.image ? 'Relink image · ' : '') + (scene.imageName || '');
      remove.hidden = !scene.image && !scene.imageName;
    };
    still.input.addEventListener('change', async () => {
      const file = still.input.files[0];
      still.input.value = '';
      if (!file || pending || recording) return;
      setPending(true);
      try {
        scene.image = await decodeStill(file);
        bitmaps.add(scene.image);
        scene.imageFile = file;
        scene.imageName = file.name.slice(0,255);
        updateImageLabel();
        saveDraft();
        $('edit-status').textContent = 'Image ready. Save the project to keep the original file.';
      } catch {
        $('edit-status').textContent = 'Choose a readable JPG, PNG, WebP or AVIF under 15 MB.';
      } finally { setPending(false); }
    });
    remove.addEventListener('click', () => {
      scene.image = null;
      scene.imageFile = null;
      scene.imageName = '';
      updateImageLabel();
      saveDraft();
    });
    row.addEventListener('focusin', () => {
      if (!recording && !pending) jumpTo(index);
    });
    updateImageLabel();
    choices.append(seconds.label, still.label);
    const edits = document.createElement('div');
    edits.className = 'edits';
    for (const action of ['Earlier','Later','Duplicate','Split','Delete']) {
      const button = document.createElement('button');
      button.textContent = action;
      button.type = 'button';
      button.setAttribute('aria-label', action + ' · scene ' + (index+1));
      if (action === 'Delete') button.className = 'danger';
      button.disabled = (action === 'Earlier' && index === 0) || (action === 'Later' && index === scenes.length-1);
      button.addEventListener('click', () => editScene(action,index,text.input.selectionStart));
      edits.append(button);
    }
    row.append(choices, imageName, remove, edits);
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

function stopPreview() {
  if (!playback) return;
  const job = playback;
  playback = null;
  cancelAnimationFrame(job.frame);
  job.audio?.pause();
  if (job.url) URL.revokeObjectURL(job.url);
  $('play').textContent = 'Play';
}

function showPosition(seconds, entries = timeline()) {
  $('clock').textContent = seconds.toFixed(1) + ' s';
  const active = entries.findIndex(s => seconds < s.end - 1e-6);
  const index = active < 0 ? entries.length - 1 : active;
  const buttons = $('strip').children;
  const selected = buttons[index];
  if (selected && selected.getAttribute('aria-current') !== 'true') {
    for (const button of buttons) button.removeAttribute('aria-current');
    selected.setAttribute('aria-current','true');
    const strip = $('strip');
    const pos = selected.getBoundingClientRect(), bounds = strip.getBoundingClientRect();
    if (pos.left < bounds.left) strip.scrollLeft += pos.left - bounds.left;
    if (pos.right > bounds.right) strip.scrollLeft += pos.right - bounds.right;
  }
  paintAt(seconds,entries);
}

function jumpTo(index) {
  stopPreview();
  const entries = timeline();
  $('seek').value = entries[index].start;
  showPosition(entries[index].start,entries);
}

async function playPreview() {
  if (playback) return stopPreview();
  if (!scenes.length || recording || pending || scriptNeedsBuild) return;
  const entries = timeline();
  const end = entries.at(-1).end;
  const start = Number($('seek').value) >= end - .001 ? 0 : Number($('seek').value);
  $('playback').pause();
  const job = playback = {};
  $('play').textContent = 'Pause';
  if (audioFile && start < audioDuration) {
    job.url = URL.createObjectURL(audioFile);
    job.audio = new Audio(job.url);
    job.audio.currentTime = start;
    try {
      await job.audio.play();
    } catch {
      if (playback === job) {
        stopPreview();
        notify('Could not preview this track.', 'Choose a supported audio file or remove it to preview silently.');
      }
      return;
    }
  }
  if (playback !== job) return;
  let origin = performance.now() - start * 1000;
  function tick() {
    if (playback !== job) return;
    const now = performance.now();
    if (job.audio && !job.audio.ended) origin = now - job.audio.currentTime * 1000;
    const seconds = Math.min(end, (now - origin) / 1000);
    $('seek').value = seconds;
    showPosition(seconds,entries);
    if (seconds >= end) stopPreview();
    else job.frame = requestAnimationFrame(tick);
  }
  tick();
}

function setPending(value) {
  pending = value;
  refresh();
}

function missingMedia() {
  return Boolean((expectedAudio && !audioFile) || scenes.some(s => s.imageName && !s.image));
}

function refresh() {
  stopPreview();
  const seconds = total();
  const [width, height] = RATIO[$('format').value];
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const locked = Boolean(recording) || pending;
  const blocked = !scenes.length || scriptNeedsBuild || locked;
  $('project').disabled = locked;
  $('dirty').hidden = !scriptNeedsBuild;
  $('scenes').querySelectorAll('fieldset').forEach(row => { row.disabled = locked || scriptNeedsBuild; });
  $('undo').disabled = locked || !undoList.length;
  $('redo').disabled = locked || !redoList.length;
  $('edit-help').hidden = !scenes.length;
  $('duration').textContent = scenes.length + (scenes.length === 1 ? ' scene · ' : ' scenes · ') + Number(seconds.toFixed(1)) + ' s';
  $('seek').max = Math.max(1, seconds);
  $('seek').disabled = blocked;
  $('fit').disabled = !audioFile || blocked;
  $('play').disabled = blocked;
  $('export-srt').disabled = blocked;
  $('audio-info').textContent = audioFile ? expectedAudio + ' · ' + audioDuration.toFixed(1) + ' s' : expectedAudio ? 'Relink audio · ' + expectedAudio : '';
  $('remove-audio').hidden = !audioFile && !expectedAudio;
  const issue = missingMedia() ? 'Draft media is missing. Open your .qcut file, reattach the missing files or remove those links.'
    : seconds > MAX_SECONDS + .0001 ? 'Trim ' + (seconds - MAX_SECONDS).toFixed(1) + ' s to render within four minutes.'
    : audioDuration > seconds + .1 && scenes.length ? 'The audio runs past the last scene. Fit scenes to audio or lengthen the cut.' : '';
  $('limits').textContent = issue;
  $('limits').hidden = !issue;
  $('render').disabled = Boolean(issue) || blocked;
  const buttons = $('strip');
  if (buttons.children.length !== scenes.length) {
    buttons.replaceChildren(...scenes.map((_,i) => {
      const button = document.createElement('button');
      button.append(String(i+1).padStart(2,'0'),document.createElement('small'));
      button.setAttribute('aria-label','Preview scene ' + (i+1));
      button.addEventListener('click', () => jumpTo(i));
      return button;
    }));
  }
  scenes.forEach((s,i) => {
    const button = buttons.children[i];
    button.disabled = blocked;
    button.title = s.text.slice(0,110);
    button.lastChild.textContent = s.seconds.toFixed(1) + 's';
  });
  showPosition(Number($('seek').value));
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

const MB = 1024 * 1024;
async function decodeStill(file) {
  if (!file.size || file.size > 15 * MB || !/^image\/(png|jpeg|webp|avif)$/i.test(file.type)) {
    throw new Error('Unsupported image format or size.');
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, 1280 / Math.max(image.naturalWidth, image.naturalHeight));
    return await createImageBitmap(image, {
      resizeWidth: Math.max(1, Math.round(image.naturalWidth * scale)),
      resizeHeight: Math.max(1, Math.round(image.naturalHeight * scale)),
      resizeQuality: 'high',
    });
  } finally { URL.revokeObjectURL(url); }
}

async function audioLength(file) {
  if (!file.size || file.size > 30 * MB) throw new Error('Choose audio under 30 MB.');
  const audio = audioContext();
  try {
    const buffer = await audio.decodeAudioData(await file.arrayBuffer());
    if (!buffer.duration || buffer.duration > MAX_SECONDS) throw new Error('Choose audio up to four minutes long.');
    return buffer.duration;
  } finally { await audio.close().catch(() => {}); }
}

async function inspectAudio() {
  const file = $('audio').files[0];
  $('audio').value = '';
  if (!file || pending || recording) return;
  setPending(true);
  $('audio-info').textContent = 'Loading audio…';
  try {
    const duration = await audioLength(file);
    audioDuration = duration;
    audioFile = file;
    expectedAudio = file.name.slice(0,255);
    saveDraft();
    notify('Audio is ready. Fit the scene timing to it if needed.');
  } catch (error) {
    notify('Audio could not be added.', error instanceof Error ? error.message : 'Choose a readable MP3, M4A or WAV.');
  } finally { setPending(false); }
}

// Project files contain a fixed signature, a length-prefixed UTF-8 manifest, then
// each original attachment once. Blob slices avoid base64 overhead on phones.
function projectArchive(state) {
  const files = [];
  function add(file,kind) {
    if (!file) return null;
    let id = files.findIndex(entry => entry.file === file);
    if (id < 0) id = files.push({file,kind})-1;
    return id;
  }
  const manifest = textDraft(state);
  manifest.scenes.forEach((s,i) => s.image = add(state.scenes[i].imageFile,'image'));
  manifest.audio = add(state.audioFile,'audio');
  manifest.files = files.map(({file,kind}) => ({kind, size:file.size, type:file.type}));
  const json = new TextEncoder().encode(JSON.stringify(manifest));
  if (json.byteLength > 512 * 1024) throw new Error('Project settings are too large.');
  const length = new DataView(new ArrayBuffer(4));
  length.setUint32(0,json.byteLength);
  return new Blob(['QCUT0001',length,json,...files.map(f => f.file)],{type:'application/octet-stream'});
}

async function unpackProject(file) {
  const check = ok => { if (!ok) throw new Error('Choose a complete, valid Quick Cut .qcut file.'); };
  check(file.size >= 12 && file.size <= 481 * MB && await file.slice(0,8).text() === 'QCUT0001');
  const size = new DataView(await file.slice(8,12).arrayBuffer()).getUint32(0);
  let offset = 12 + size;
  check(size <= 512 * 1024 && offset <= file.size);
  const m = JSON.parse(await file.slice(12,offset).text());
  const short = (s,max) => typeof s === 'string' && s.length <= max;
  check(m && short(m.title,100) && short(m.script,14458) && short(m.expectedAudio,255));
  check(typeof m.captions === 'boolean' && typeof m.scriptNeedsBuild === 'boolean');
  check(typeof m.format === 'string' && Object.hasOwn(RATIO,m.format) && typeof m.theme === 'string' && Object.hasOwn(THEMES,m.theme));
  check(Array.isArray(m.scenes) && m.scenes.length <= MAX_SCENES && Array.isArray(m.files) && m.files.length <= MAX_SCENES+1);
  const files = m.files.map(f => {
    check(f && ['image','audio'].includes(f.kind) && short(f.type,120) && Number.isSafeInteger(f.size) && f.size > 0);
    check(f.size <= (f.kind === 'image' ? 15 : 30) * MB && offset+f.size <= file.size);
    const source = file.slice(offset,offset + f.size,f.type);
    offset += f.size;
    return source;
  });
  check(offset === file.size);
  const referenced = new Set();
  function take(index,kind) {
    if (index === null) return null;
    check(Number.isInteger(index) && m.files[index]?.kind === kind);
    referenced.add(index);
    return files[index];
  }
  const track = take(m.audio,'audio');
  const items = m.scenes.map(s => {
    check(s && short(s.text,480) && Number.isFinite(s.seconds) && s.seconds >= 1 && s.seconds <= 60);
    check(s.imageName === undefined || short(s.imageName,255));
    return { text:s.text, seconds:s.seconds, imageName:s.imageName || '', imageFile:take(s.image,'image'), image:null };
  });
  check(referenced.size === files.length);
  const duration = track ? await audioLength(track) : 0;
  const images = new Map();
  try {
    for (const item of items) if (item.imageFile) {
      if (!images.has(item.imageFile)) images.set(item.imageFile, await decodeStill(item.imageFile));
      item.image = images.get(item.imageFile);
    }
    return {
      title:m.title, script:m.script, format:m.format, theme:m.theme, captions:m.captions, scriptNeedsBuild:m.scriptNeedsBuild,
      scenes:items, audioFile:track, audioDuration:duration, expectedAudio:m.expectedAudio, position:0
    };
  } catch (error) {
    for (const image of images.values()) image.close();
    throw error;
  }
}

function projectMessage(text, problem = false) {
  $('file-status').textContent = text;
  $('file-status').classList.toggle('problem', problem);
}

async function openProject(file) {
  if (!file || recording || pending) return;
  setPending(true);
  projectMessage('Reading project and checking media…');
  try {
    const state = await unpackProject(file);
    for (const s of state.scenes) if (s.image) bitmaps.add(s.image);
    applyState(state);
    projectMessage('Opened ' + file.name + '. Undo restores the previous edit.');
    saveDraft();
    notify(scriptNeedsBuild ? 'Build scenes to apply your script edits.' : 'Project opened. Review your cut before exporting.');
  } catch {
    projectMessage('Could not open this file or decode its media. Your current project is unchanged.',true);
  } finally { setPending(false); }
}

function baseName() {
  return ($('title').value.trim().replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'faceless-video').slice(0, 100);
}

function download(blob,name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url),60000);
}

function fitAudio() {
  const target = Math.ceil(audioDuration * 10 - 1e-8);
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
  const base = baseName();
  output = [URL.createObjectURL(blob), URL.createObjectURL(new Blob([srt(entries)], { type: 'text/plain;charset=utf-8' }))];
  video.src = output[0];
  $('video-output').href = output[0];
  $('video-output').download = base + '.' + ext;
  $('video-output').textContent = 'Download ' + ext.toUpperCase();
  $('caption-output').href = output[1];
  $('caption-output').download = base + '.srt';
  $('result').hidden = false;
  $('outdated').hidden = true;
  notify('Video ready. Play it here or download it with the caption file.');
}

async function render() {
  if (recording || scriptNeedsBuild || pending || missingMedia() || !scenes.length) return;
  const entries = timeline();
  const duration = entries.at(-1).end;
  if (duration > MAX_SECONDS + .0001) return notify('Shorten the timeline.', 'Quick Cut supports up to four minutes per render.');
  if (audioDuration > duration + .1) return notify('The audio is longer than the timeline.', 'Use Fit scenes to audio or increase scene durations.');
  if (!window.MediaRecorder || !canvas.captureStream) return notify('Video export is unavailable in this browser.', 'Open Quick Cut in a current version of Chrome or Edge.');

  const job = { cancelled: false };
  recording = job;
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
        showPosition(Math.min(time, duration), entries);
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
$('undo').addEventListener('click', () => stepHistory(undoList, redoList, 'Edit undone.'));
$('redo').addEventListener('click', () => stepHistory(redoList, undoList, 'Edit restored.'));
$('save-project').addEventListener('click', () => {
  try {
    const blob = projectArchive(snapshot());
    download(blob, baseName() + '.qcut');
    projectMessage(missingMedia() ? 'Missing files could not be included.' : 'Download requested · ' + (blob.size / MB).toFixed(2) + ' MB. Keep this file private.', missingMedia());
  } catch { projectMessage('Download failed. Keep the tab open and try again.', true); }
});
$('open-project').addEventListener('click', () => $('project-file').click());
$('project-file').addEventListener('change', () => {
  const file = $('project-file').files[0];
  $('project-file').value = '';
  void openProject(file);
});
$('play').addEventListener('click', () => void playPreview());
$('playback').addEventListener('play', stopPreview);
$('export-srt').addEventListener('click', () => {
  const captions = srt(timeline());
  if (!captions) return notify('Add scene text before saving captions.');
  download(new Blob([captions], {type:'text/plain;charset=utf-8'}),baseName()+'.srt');
});
$('worker').addEventListener('click', () => {
  const title = $('title').value.trim();
  if (scriptNeedsBuild || scenes.length < 3 || scenes.length > 10 || title.length < 2 || scenes.some(s => s.text.trim().length < 20)) {
    return notify('Enter a title and build 3 to 10 scenes with 20 or more characters each for the offline Studio worker.');
  }
  const plan = {
    title, thumbnailText:title.slice(0,34), shorts:[1],
    notes:'Creator draft from Quick Cut. Check sources, rights and captions before release. Synthetic narration.',
    scenes:scenes.map((s,i) => ({
      heading:words(s.text).slice(0,5).join(' ').slice(0,64).padEnd(2,'.'),
      narration:s.text.trim(), motion:i%2 ? 'pull-back' : 'push-in'
    }))
  };
  download(new Blob([JSON.stringify(plan,null,2)],{type:'application/json'}),'episode.json');
  notify('Narration plan saved for the Studio render:offline command. It includes the text only. Scene timing follows the synthesized voice.');
});
$('example').addEventListener('click', () => {
  if (($('script').value.trim() || scenes.length || audioFile) && !confirm('Replace this draft with the sample?')) return;
  scenes = [];
  audioFile = null;
  expectedAudio = '';
  audioDuration = 0;
  $('title').value = 'Why the Moon looks different';
  $('script').value = 'The Moon changes shape in the sky, but the Moon itself stays round.\n\nSunlight always illuminates half the Moon. As it orbits Earth, we see that lit half from different angles.\n\nLook for the Moon at the same time tomorrow and compare how its bright edge has moved.';
  build();
});
$('audio').addEventListener('change', () => void inspectAudio());
$('fit').addEventListener('click', fitAudio);
$('remove-audio').addEventListener('click', () => {
  $('audio').value = '';
  audioFile = null;
  expectedAudio = '';
  audioDuration = 0;
  saveDraft();
  notify('Audio removed.');
});
$('seek').addEventListener('input', () => {
  stopPreview();
  showPosition(Number($('seek').value));
});
$('render').addEventListener('click', () => void render());
$('cancel').addEventListener('click', () => cancel('Render cancelled. Your scenes are ready to render again.'));
$('script').addEventListener('input', () => {
  scriptNeedsBuild = true;
  notify('Build scenes to apply the script changes.');
  saveDraft($('script'));
});
for (const id of ['title', 'format', 'theme', 'captions']) {
  $(id).addEventListener('input', () => saveDraft(id === 'title' ? $(id) : null));
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopPreview();
  if (document.hidden) cancel('Render stopped when this tab went into the background. Keep it visible and render again.');
});
window.addEventListener('beforeunload', (event) => {
  if (recording || pending) event.preventDefault();
});
loadDraft();
current = snapshot();
showScenes();
refresh();
if (scenes.length) notify(scriptNeedsBuild ? 'Build scenes to apply your script edits.' : 'Draft restored. Preview the timeline or open a project with media.');
