// Wires everything into one frame loop (the TD timeline).

import { PARAMS, values, ui, clampSet, initKeyboard, updateKeyboard } from './params.js';
import { initImages, useLocalFiles, useArenaChannel, arenaChannelSlug } from './images.js';
import { initWheel, setItems, setLayout, featuredIndex, snapSpin, cardCount, render } from './wheel.js';
import { hand, GESTURE, initHands, startCamera, markers, toggleLock } from './hands.js';
import { isSheet, readSheet, findFilenameColumn, columnNames, chooseColumns, notice, buildCaptions, imageKey } from './captions.js';

const $ = (sel) => document.querySelector(sel);
const wheelCanvas = $('#wheel');
const featuredBox = $('#featured');
const featuredCanvas = $('#featured canvas');
const cameraBox = $('#camera');
const video = $('#camera video');
const startBtn = $('#start-camera');
const hud = $('#hud pre');
const status = $('#status');
const cameraNotes = $('#camera-notes');
const gestureHelp = $('#gesture-help');
const helpNote = $('#help-note');
const gNote = $('#g-note');
const bigHand = $('#big-hand');

// hide the mouse cursor after 5 s without moving; any movement brings it back
let cursorTimer = 0;
function wakeCursor() {
  document.body.classList.remove('cursor-idle');
  clearTimeout(cursorTimer);
  cursorTimer = setTimeout(() => document.body.classList.add('cursor-idle'), 5000);
}
['mousemove', 'mousedown', 'wheel'].forEach((type) => window.addEventListener(type, wakeCursor, { passive: true }));
wakeCursor();

let items = [];
let shownIndex = -2;     // featured image currently drawn
let shownKey = null;

// ---------- images ----------
initWheel(wheelCanvas);
initImages((list, removed) => {
  items = list;
  setItems(list, removed);
  shownIndex = -2;
  status.textContent = list.length ? '' : 'No images yet';
}, (message) => { status.textContent = message; });

// every load starts fresh: drop the ?arena=… an earlier version added to the address
if (new URLSearchParams(location.search).has('arena')) history.replaceState(null, '', location.pathname);

// ---------- captions from a spreadsheet in a local folder ----------
const captionBox = $('#caption');
const dialog = $('#caption-dialog');
let captions = null;     // imageKey -> { title, extras }, or null for images only

function setCaptions(map) { captions = map; shownIndex = -2; }

// A picked or dropped folder: show its images, then offer captions if it holds a spreadsheet
async function useFolder(files) {
  setCaptions(null);
  const all = [...files];
  const sheets = all.filter(isSheet).sort((a, b) => a.name.localeCompare(b.name));
  const images = all.filter((f) => !isSheet(f));
  // the link itself says it's loading, until the folder's images are in
  folderButton.textContent = 'Loading folder…';
  folderButton.disabled = true;
  const loading = Promise.resolve(useLocalFiles(images)).finally(() => {
    folderButton.textContent = 'Choose image folder…';
    folderButton.disabled = false;
  });
  if (!sheets.length) return;
  const sheet = sheets[0];
  let rows;
  try { rows = await readSheet(sheet); } catch (err) {
    console.error(err);
    return notice(dialog, 'Couldn’t read the spreadsheet', `${sheet.name} couldn’t be opened, so images are shown without titles.`);
  }
  const names = images.map((f) => f.name);
  const found = rows.length ? findFilenameColumn(rows, names) : null;
  if (!found) {
    return notice(dialog, 'No filename column found',
      `None of the columns in ${sheet.name} contain the names of the image files, so images are shown without titles. Add a column with each image’s filename (e.g. photo01.jpg) to use the spreadsheet.`);
  }
  const columns = columnNames(rows, found.hasHeader);
  const choice = await chooseColumns(dialog, { sheetName: sheet.name, names: columns, fileCol: found.col, matches: found.matches, total: names.length });
  await loading;
  if (choice) setCaptions(buildCaptions(rows, { fileCol: found.col, hasHeader: found.hasHeader, names: columns }, choice));
}

// instructions open under their link; the link toggles them, "hide" at the end closes them
const help = $('#help');
$('#show-help').addEventListener('click', () => { help.hidden = !help.hidden; });
$('#hide-help').addEventListener('click', () => { help.hidden = true; });

const folderInput = $('#folder-input');
const folderButton = $('#choose-folder');
folderButton.addEventListener('click', () => folderInput.click());
folderInput.addEventListener('change', () => { useFolder(folderInput.files); folderInput.value = ''; });

const arenaForm = $('#arena-form');
const arenaLink = $('#arena-link');
const arenaButton = $('#choose-arena');
arenaButton.addEventListener('click', () => { arenaForm.hidden = !arenaForm.hidden; if (!arenaForm.hidden) arenaLink.focus(); });
arenaForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const slug = arenaChannelSlug(arenaLink.value);
  if (!slug) { status.textContent = 'That doesn’t look like an Are.na channel link'; return; }
  arenaForm.hidden = true;
  setCaptions(null);
  // the link itself says it's loading, until the channel's images are in
  arenaButton.textContent = 'Loading Are.na channel…';
  arenaButton.disabled = true;
  try { await useArenaChannel(slug); } finally {
    arenaButton.textContent = 'Are.na channel…';
    arenaButton.disabled = false;
  }
});

// drag and drop: files, or a whole folder
window.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('dragging'); });
window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  document.body.classList.remove('dragging');
  const entries = [...e.dataTransfer.items].map((it) => it.webkitGetAsEntry?.()).filter(Boolean);
  const files = (await Promise.all(entries.map(readEntry))).flat();
  useFolder(files.length ? files : e.dataTransfer.files);
});
async function readEntry(entry) {
  if (entry.isFile) return new Promise((res) => entry.file((f) => res([f]), () => res([])));
  if (!entry.isDirectory) return [];
  const reader = entry.createReader();
  const all = [];
  for (;;) {   // readEntries returns results in batches
    const batch = await new Promise((res) => reader.readEntries(res, () => res([])));
    if (!batch.length) break;
    all.push(...batch);
  }
  return (await Promise.all(all.filter((e2) => e2.isFile).map(readEntry))).flat();
}

// ---------- hands ----------
const handsReady = initHands({
  videoEl: video,
  overlayEl: $('#camera .overlay'),
  spin: (delta) => clampSet('spin', values.spin + delta),
});
handsReady.catch((err) => { console.error(err); status.textContent = 'Hand tracking failed to load'; });

async function camera() {
  startBtn.disabled = true;
  startBtn.textContent = 'Loading hand model…';
  try {
    await handsReady;
    await startCamera();
    cameraBox.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
    startBtn.remove();
  } catch (err) {
    console.error(err);
    startBtn.disabled = false;
    startBtn.textContent = 'Start camera';
    status.textContent = window.isSecureContext ? `Camera unavailable: ${err.name || err.message}` : 'Camera needs https:// or localhost';
  }
}
startBtn.addEventListener('click', camera);
// start straight away if this site already has camera permission
navigator.permissions?.query({ name: 'camera' }).then((p) => { if (p.state === 'granted') camera(); }).catch(() => {});

// ---------- keyboard + HUD ----------
initKeyboard({
  onToggleHud: (visible) => { document.body.classList.toggle('hud-hidden', !visible); placeNotes(); },
  onSnap: (steps) => { values.spin = snapSpin(values, steps); },   // key 0: move image by image
});

function fmt(v) { return Number.isInteger(v) ? String(v) : v.toFixed(3).replace(/0+$/, '').replace(/\.$/, ''); }
function drawHud() {
  const rows = PARAMS.map((p, i) => {
    const value = p.snap ? `${featuredIndex(values) + 1}/${cardCount()}` : fmt(values[p.name]);   // 'image': featured / total
    return `${i === ui.selected ? '>' : ' '} ${p.key}  ${(p.label || p.name).padEnd(10)} ${value}`;
  });
  // hand status always fits on one line, so nothing below it moves
  const state = hand.locked ? 'LOCKED' : 'unlocked';
  const detail = !hand.active ? 'no hand'
    : hand.hold > 0 ? `palm ${hand.hold.toFixed(1)}s`
    : hand.engaged ? `dial  spread ${hand.spread.toFixed(2)}  gain ${hand.gain.toFixed(2)}`
    : 'clutch';
  const placeholders = items.length && items.every((it) => /^placeholder-\d+\.png$/i.test(it.name));   // the default set
  hud.textContent = `0-9 select · ←/→ adjust (shift ×10) · R reset\n\n${rows.join('\n')}\n\n${state} · ${detail}\n${placeholders ? 'no images loaded, placeholders shown' : `${items.length} images`}`;
}

// ---------- layout: wheel sits left of the featured image, above the camera view ----------
// hand notes: right of the video, lined up with its top; moved up only as far as needed
// to keep the opened gesture instructions on screen
function placeNotes() {
  const c = cameraBox.getBoundingClientRect();
  const left = c.right + 20;
  // "Press G" line: level with the bottom of the video
  Object.assign(gNote.style, { left: `${left}px`, top: `${c.bottom - gNote.offsetHeight}px` });
  const gShown = gNote.offsetHeight > 0;
  // closed: stop short of the featured image so the notes never run under it or its caption.
  // open: everything runs in single lines on top (it's temporary), so the column stays short.
  const room = window.innerWidth - left - 16;
  if (gestureHelp.hidden) {
    cameraNotes.style.width = `${Math.max(200, Math.min(560, featuredBox.getBoundingClientRect().left - 24 - left))}px`;
    cameraNotes.style.maxWidth = '';
  } else {
    cameraNotes.style.width = 'max-content';
    cameraNotes.style.maxWidth = `${room}px`;
  }
  gestureHelp.style.maxWidth = `${room}px`;
  // top-aligned with the video, moved up only as far as needed to stay above the G line / screen edge
  const floor = gShown ? c.bottom - gNote.offsetHeight - 6 : window.innerHeight - 16;
  const top = Math.min(c.top, floor - cameraNotes.offsetHeight);
  Object.assign(cameraNotes.style, { left: `${left}px`, top: `${Math.max(8, top)}px` });
}

// G hides or shows the hand notes and its own line (the 5-second palm instructions still appear)
window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || document.querySelector('dialog[open]')) return;
  if ((e.key === 'l' || e.key === 'L') && !e.repeat) toggleLock();   // L: lock / unlock the gesture controls
  if (e.key === 'g' || e.key === 'G') {
    cameraNotes.classList.toggle('notes-hidden');
    gNote.classList.toggle('g-hidden', cameraNotes.classList.contains('notes-hidden'));
    placeNotes();
  }
});

// Big hand: 1 px white dots, denser where the hand is darker in the density map (stippled, not a gradient).
// pattern 'random': scattered dots (same seed every time, so they don't shimmer on resize);
// pattern 'even': evenly spaced dots (Floyd-Steinberg error diffusion).
// density = map ** gamma * maxDensity: a higher gamma thins the mid-tones, for more contrast.
const HAND = { src: 'assets/hand-density.png', height: 0.9, pattern: 'random', maxDensity: 0.5, gamma: 1, seed: 1014,
  windowMargin: 2 };   // px of clear video around each hand-tracking marker
const handMap = new Image();
handMap.onload = () => drawBigHand(cameraBox.getBoundingClientRect());
handMap.src = HAND.src;
const handDots = document.createElement('canvas');        // the dots, drawn once per size
const handAt = { x: 0, y: 0, shown: -1 };                  // offset in the camera view; markers.version last shown
function drawBigHand(c) {
  if (!handMap.complete || !handMap.naturalWidth || !c.height) return;
  const h = Math.round(c.height * HAND.height), w = Math.round(h * handMap.naturalWidth / handMap.naturalHeight);
  Object.assign(bigHand.style, { width: w + 'px', height: h + 'px',
    left: Math.round((c.width - w) / 2) + 'px', top: Math.round((c.height - h) / 2) + 'px' });
  handAt.x = Math.round((c.width - w) / 2); handAt.y = Math.round((c.height - h) / 2); handAt.shown = -1;
  if (handDots.width === w && handDots.height === h) return;
  handDots.width = bigHand.width = w; handDots.height = bigHand.height = h;
  const g = handDots.getContext('2d', { willReadFrequently: true });
  g.clearRect(0, 0, w, h);
  g.drawImage(handMap, 0, 0, w, h);                       // density map, scaled to the dot grid
  const img = g.getImageData(0, 0, w, h), px = img.data;
  const d = new Float32Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = (px[i * 4] / 255) ** HAND.gamma * HAND.maxDensity;
  const on = new Uint8Array(w * h);
  if (HAND.pattern === 'even') {
    for (let y = 0; y < h; y++) {                          // serpentine Floyd-Steinberg
      const s = y % 2 ? -1 : 1;
      for (let k = 0; k < w; k++) {
        const x = s > 0 ? k : w - 1 - k, i = y * w + x;
        on[i] = d[i] >= 0.5 ? 1 : 0;
        const e = d[i] - on[i];
        if (x + s >= 0 && x + s < w) d[i + s] += e * 7 / 16;
        if (y + 1 < h) {
          if (x - s >= 0 && x - s < w) d[i + w - s] += e * 3 / 16;
          d[i + w] += e * 5 / 16;
          if (x + s >= 0 && x + s < w) d[i + w + s] += e / 16;
        }
      }
    }
  } else {
    let s = HAND.seed;                                     // mulberry32
    const rand = () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    for (let i = 0; i < d.length; i++) on[i] = rand() < d[i] ? 1 : 0;
  }
  for (let i = 0; i < on.length; i++) { px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = 255; px[i * 4 + 3] = on[i] ? 255 : 0; }
  g.putImageData(img, 0, 0);
}
// Show the dots with a clear window under each hand-tracking X and square (redrawn when the markers move)
function showBigHand() {
  if (handAt.shown === markers.version || !handDots.width) return;
  handAt.shown = markers.version;
  const g = bigHand.getContext('2d'), a = markers.half + HAND.windowMargin;
  g.clearRect(0, 0, bigHand.width, bigHand.height);
  g.drawImage(handDots, 0, 0);
  for (const [x, y] of markers.list) {
    const x0 = Math.floor(x - a - handAt.x), y0 = Math.floor(y - a - handAt.y);
    const w = Math.ceil(x + a - handAt.x) - x0, h = Math.ceil(y + a - handAt.y) - y0;
    g.clearRect(x0, y0 + 1, w, h - 2);                    // two overlapping rects: the window with a
    g.clearRect(x0 + 1, y0, w - 2, h);                    // 1 px notch left in each corner
  }
}

function layout() {
  const vw = window.innerWidth, vh = window.innerHeight;
  const f = featuredBox.getBoundingClientRect();
  const c = cameraBox.getBoundingClientRect();
  setLayout(Math.min(0.5, f.left / 2 / vw), Math.min(0.5, c.top / 2 / vh));
  drawBigHand(c);
  placeNotes();
  const dpr = window.devicePixelRatio;
  featuredCanvas.width = Math.round(f.width * dpr);
  featuredCanvas.height = Math.round(f.height * dpr);
  shownIndex = -2;
}
window.addEventListener('resize', layout);
new ResizeObserver(layout).observe(cameraBox);
layout();

// ---------- featured image: drawn to fit its box, only when it changes ----------
function drawFeatured(i) {
  const it = items[i];
  if (i === shownIndex && it?.key === shownKey) return;
  shownIndex = i; shownKey = it?.key;
  const g = featuredCanvas.getContext('2d');
  g.clearRect(0, 0, featuredCanvas.width, featuredCanvas.height);
  captionBox.hidden = true;
  if (!it) return;
  const W = featuredCanvas.width, H = featuredCanvas.height;
  const s = Math.min(W / it.full.width, H / it.full.height);
  const w = it.full.width * s, h = it.full.height * s;
  g.imageSmoothingQuality = 'high';
  g.drawImage(it.full, (W - w) / 2, (H - h) / 2, w, h);
  drawCaption(captions?.get(imageKey(it.name)), w, h);
}

// Title and extra lines under the featured image, aligned to the drawn image (canvas px -> CSS px)
function drawCaption(cap, w, h) {
  if (!cap) return;
  const k = featuredCanvas.clientWidth / featuredCanvas.width;
  const left = (featuredCanvas.width - w) / 2 * k, top = ((featuredCanvas.height + h) / 2) * k;
  Object.assign(captionBox.style, { left: `${left}px`, top: `${top + 12}px`, width: `${w * k}px` });
  const lines = [];
  if (cap.title) lines.push(Object.assign(document.createElement('div'), { className: 'title', textContent: cap.title }));
  for (const x of cap.extras) {
    const line = Object.assign(document.createElement('div'), { className: 'extra' });
    if (x.heading) line.append(Object.assign(document.createElement('span'), { className: 'heading', textContent: x.label }));
    line.append(x.value);
    lines.push(line);
  }
  captionBox.replaceChildren(...lines);
  captionBox.hidden = false;
}

// ---------- frame loop ----------
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  updateKeyboard(dt);
  render(values);
  drawFeatured(featuredIndex(values));
  // open palm: after 1 s something starts fading in, fully shown at 5 s.
  //   notes showing:      the 5-second note fades in, then the instructions appear at 5 s
  //   notes hidden by G:  the instructions themselves fade in
  const fade = Math.min(1, Math.max(0, (hand.hold - 1) / (GESTURE.helphold - 1)));
  const gMode = cameraNotes.classList.contains('notes-hidden');
  const showHelp = gMode ? hand.hold > 1 : hand.showHelp;
  if (gestureHelp.hidden === showHelp) {
    gestureHelp.hidden = !showHelp;
    placeNotes();
  }
  gestureHelp.style.opacity = gMode ? fade : 1;
  // large hand over the video once the camera runs: white while locked, black while unlocked (an SVG: set the attribute)
  // big hand: shown while locked. Holding the palm fades it out (or, while unlocked, back in) from fadedelay
  // to lockhold seconds; auto-lock fades it in over the same time; the L key snaps it on and off.
  const handFade = Math.max(1e-3, GESTURE.lockhold - GESTURE.fadedelay);
  const p = hand.hold < GESTURE.lockhold ? Math.min(1, Math.max(0, (hand.hold - GESTURE.fadedelay) / handFade)) : 0;
  let alpha;
  if (hand.locked) {
    const since = performance.now() / 1000 - hand.lockedAt;
    alpha = (hand.lockedBy === 'auto' ? Math.min(1, since / handFade) : 1) * (1 - p);
  } else alpha = p;
  bigHand.toggleAttribute('hidden', !video.srcObject || alpha <= 0);
  bigHand.style.opacity = alpha.toFixed(3);
  if (!bigHand.hidden) showBigHand();
  if (helpNote.hidden === hand.hold > 1) {
    helpNote.hidden = !(hand.hold > 1);
    placeNotes();
  }
  helpNote.style.opacity = fade;
  if (ui.hudVisible) drawHud();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
