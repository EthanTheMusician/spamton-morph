// =====================================================================
//  PICTURE MORPH
//  Takes the pixels of YOUR picture and moves them (without changing
//  their colors) so that together they form the target sprite.
//
//  How the morph works, in plain words:
//   1. Shrink both pictures to the same small grid (e.g. 96 x 126 = ~12k pixels).
//   2. "Assignment": decide which of your pixels goes to which spot in the
//      sprite, so every spot gets a pixel whose color is as close as possible.
//        - First guess: sort both pictures darkest -> brightest, pair in order.
//        - Then improve: pick two spots at random; if swapping their pixels
//          makes the colors match better, swap. Repeat millions of times.
//          (A simple version of "optimal transport".)
//   3. Animate every pixel flying from where it started to where it ends up.
//
//  There is ONE visible canvas (#stage). Your drawing lives on a hidden
//  canvas ("paper") and is copied onto the stage whenever it changes.
//  Shapes are previewed on the stage while you drag, then stamped onto paper.
// =====================================================================

const stage = document.getElementById('stage');
const sctx = stage.getContext('2d');
const frameEl = document.getElementById('frame');
const progressEl = document.getElementById('progress');
const goBtn = document.getElementById('go');
const backBtn = document.getElementById('back');
const clearBtn = document.getElementById('clear');
const uploadBtn = document.getElementById('uploadBtn');
const uploadInput = document.getElementById('upload');
const textBox = document.getElementById('textBox');

const PW = stage.width, PH = stage.height;   // picture size in pixels
const paper = document.createElement('canvas');
paper.width = PW; paper.height = PH;
const pctx = paper.getContext('2d', { willReadFrequently: true });

// ---------- Settings you can play with ----------
const SWAPS_PER_PIXEL = 120;   // more = better match, slower
const SPATIAL_WEIGHT = 0.4;    // >0 makes same-colored pixels prefer short trips
const MAX_DELAY = 0.35;        // how spread out the pixels' start times are
const FILL_TOLERANCE = 60;     // how different a color can be and still get bucket-filled
const MAX_UNDO = 30;

// ---------- App state ----------
// 'draw' -> you can draw on the canvas (even on top of a finished morph)
// 'busy' -> calculating or animating
let mode = 'draw';
let sourceDirty = true;      // picture changed since last calculation?
let hasRevealed = false;     // has the secret title been shown yet?
let touched = false;         // has the user changed the starter picture?
// Saving (see SAVING near the bottom)
// MORPH-again-with-no-change secret (see noChange near the bottom)
const NO_CHANGE_UNLOCK = 7;
let cleanMorph = false;      // picture untouched since the last morph?
let noChangeStreak = 0;
let shiverUntil = 0;

// The floating selection from the select tools (see SELECTION below), or null.
let sel = null;

// Every morph is remembered, so BACK can undo them one at a time.
const morphHistory = [];

function setMode(m) {
  mode = m;
  const busy = m === 'busy';
  goBtn.disabled = busy;
  backBtn.disabled = busy || morphHistory.length === 0;
  clearBtn.disabled = busy;
  uploadBtn.classList.toggle('disabled', busy);
  uploadInput.disabled = busy;
  frameEl.classList.toggle('morphed', busy);
  updateUndoButtons();
}

function showPaper() {
  if (!sel) { sctx.drawImage(paper, 0, 0); updateSelButtons(); return; }
  // While something is selected: the picture with a hole where the selection
  // came from, then the selected pixels where they are now, then the box.
  sctx.drawImage(sel.base, 0, 0);
  drawSelPixels(sctx);
  drawSelBox(sctx);
  updateSelButtons();
}

// =====================================================================
//  PAINT TOOLS
// =====================================================================

// Little line-drawing icons (24x24 SVG paths).
const ICONS = {
  lasso:    '<path d="M7 17c-4-2-4-8 1-10s11-1 12 3-4 7-9 6" stroke-dasharray="3 2.6"/><path d="M7 17l-1 4"/>',
  selrect:  '<rect x="4" y="5" width="16" height="14" stroke-dasharray="3 2.6"/>',
  selcircle:'<circle cx="12" cy="12" r="8" stroke-dasharray="3 2.6"/>',
  trash:    '<path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/><path d="M10 11v6M14 11v6"/>',
  pencil:   '<path d="M4 20l1-5L16 4l4 4L9 19z"/><path d="M14 6l4 4"/>',
  brush:    '<path d="M20 4c-4 2-8 6-10 10l2 2c4-2 8-6 10-10z"/><path d="M9 15c-3 0-4 2-4 5 2 0 5-1 5-4z"/>',
  spray:    '<rect x="5" y="10" width="8" height="11" rx="1"/><path d="M7 10V7h4v3"/><path d="M16 6h.01M19 4h.01M19 8h.01M17 10h.01M21 6h.01" stroke-width="2.6"/>',
  eraser:   '<path d="M3 16l9-9 6 6-6 6H7z"/><path d="M12 19h9"/><path d="M8 11l6 6"/>',
  fill:     '<path d="M4 11l7-7 8 8-7 7z"/><path d="M4 11h15"/><path d="M21 15c0 2 1 3 1 4a1 1 0 01-2 0c0-1 1-2 1-4z"/>',
  picker:   '<path d="M15 3l6 6-3 3-6-6z"/><path d="M13 7l-8 8-1 5 5-1 8-8"/>',
  text:     '<path d="M5 6V4h14v2"/><path d="M12 4v16"/><path d="M9 20h6"/>',
  line:     '<path d="M5 19L19 5"/>',
  rect:     '<rect x="4" y="6" width="16" height="12"/>',
  roundrect:'<rect x="4" y="6" width="16" height="12" rx="4"/>',
  ellipse:  '<ellipse cx="12" cy="12" rx="8" ry="6"/>',
  triangle: '<path d="M12 4l9 16H3z"/>',
  righttri: '<path d="M4 4v16h16z"/>',
  diamond:  '<path d="M12 3l9 9-9 9-9-9z"/>',
  pentagon: '<path d="M12 3l9 6.5-3.4 10.5H6.4L3 9.5z"/>',
  hexagon:  '<path d="M7 4h10l5 8-5 8H7l-5-8z"/>',
  arrow:    '<path d="M3 9h10V5l8 7-8 7v-4H3z"/>',
  star:     '<path d="M12 3l2.7 5.8 6.3.7-4.7 4.3 1.3 6.2L12 17l-5.6 3 1.3-6.2L3 9.5l6.3-.7z"/>',
  heart:    '<path d="M12 20s-8-5-8-11a4 4 0 018-1 4 4 0 018 1c0 6-8 11-8 11z"/>',
  outline:  '<rect x="4" y="5" width="16" height="14"/>',
  filled:   '<rect x="4" y="5" width="16" height="14" fill="currentColor"/>',
  both:     '<rect x="4" y="5" width="16" height="14" fill="currentColor" fill-opacity=".35"/>',
  undo:     '<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 010 10h-3"/>',
  redo:     '<path d="M15 14l5-5-5-5"/><path d="M20 9H9a5 5 0 000 10h3"/>',
  flipH:    '<path d="M12 3v18"/><path d="M9 7l-5 5 5 5z"/><path d="M15 7l5 5-5 5z"/>',
  flipV:    '<path d="M3 12h18"/><path d="M7 9l5-5 5 5z"/><path d="M7 15l5 5 5-5z"/>',
  rotate:   '<path d="M20 12a8 8 0 11-2.3-5.7"/><path d="M20 3v6h-6"/>',
  invert:   '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 010 16z" fill="currentColor"/>',
};
const svg = p => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor"
  stroke-width="2" stroke-linejoin="round" stroke-linecap="round">${p}</svg>`;

const SELECTS = [['lasso', 'Select (free-form)'], ['selrect', 'Select (rectangle)'], ['selcircle', 'Select (circle)']];
const isSelect = id => id === 'lasso' || id === 'selrect' || id === 'selcircle';
const TOOLS = [...SELECTS, ['pencil', 'Pencil'], ['brush', 'Brush'], ['spray', 'Airbrush'], ['eraser', 'Eraser'],
               ['fill', 'Fill bucket'], ['picker', 'Color picker'], ['text', 'Text']];
const SHAPES = [['line', 'Line'], ['rect', 'Rectangle'], ['roundrect', 'Rounded rectangle'],
                ['ellipse', 'Oval'], ['triangle', 'Triangle'], ['righttri', 'Right triangle'],
                ['diamond', 'Diamond'], ['pentagon', 'Pentagon'], ['hexagon', 'Hexagon'],
                ['arrow', 'Arrow'], ['star', 'Star'], ['heart', 'Heart']];
const SHAPE_IDS = SHAPES.map(s => s[0]);
const isShape = id => SHAPE_IDS.includes(id);

let tool = 'brush', prevTool = 'brush';
let fillMode = 'outline';            // outline | filled | both
let color1 = '#000000', color2 = '#ffffff';

function iconButton(id, label, container, onClick) {
  const b = document.createElement('button');
  b.className = 'tool'; b.dataset.id = id;
  b.title = label; b.setAttribute('aria-label', label);
  b.innerHTML = svg(ICONS[id]);
  b.onclick = onClick;
  container.appendChild(b);
  return b;
}

const toolButtons = [];
TOOLS.forEach(([id, label]) => toolButtons.push(iconButton(id, label, document.getElementById('tools'), () => setTool(id))));
SHAPES.forEach(([id, label]) => toolButtons.push(iconButton(id, label, document.getElementById('shapes'), () => setTool(id))));

function setTool(id) {
  commitText();
  if (id === 'picker' && tool !== 'picker') prevTool = tool;
  tool = id;
  toolButtons.forEach(b => b.classList.toggle('on', b.dataset.id === id));
  stage.style.cursor = id === 'text' ? 'text' : id === 'fill' || id === 'picker' ? 'pointer' : 'crosshair';
}

const fillButtons = [['outline', 'Outline shapes'], ['filled', 'Filled shapes'], ['both', 'Outline + fill (color 2)']]
  .map(([id, label]) => iconButton(id, label, document.getElementById('fillmodes'), () => {
    fillMode = id;
    fillButtons.forEach(b => b.classList.toggle('on', b.dataset.id === id));
  }));
fillButtons[0].classList.add('on');

const actions = document.getElementById('actions');
const undoBtn = iconButton('undo', 'Undo (Ctrl+Z)', actions, () => undo());
const redoBtn = iconButton('redo', 'Redo (Ctrl+Y)', actions, () => redo());
iconButton('flipH', 'Flip left-right', actions, () => transformPaper('flipH'));
iconButton('flipV', 'Flip upside down', actions, () => transformPaper('flipV'));
iconButton('rotate', 'Rotate 180°', actions, () => transformPaper('rotate'));
iconButton('invert', 'Invert colors', actions, () => transformPaper('invert'));
const eraseSelBtn = iconButton('trash', 'Erase selection (Delete)', actions, () => eraseSel());

// ---------- Size ----------
// One slider controls every tool; each tool scales it its own way.
const brushInput = document.getElementById('brush');
const dotPreview = document.getElementById('dotPreview');
const size = () => +brushInput.value;
const sizes = {
  pencil: () => Math.max(1, Math.round(size() / 6)),
  brush:  () => size(),
  eraser: () => size() * 1.5,
  spray:  () => size() * 1.3,
  shape:  () => Math.max(1, Math.round(size() / 3)),
  text:   () => Math.round(12 + size() * 1.6),
};
function updateDot() {
  const s = Math.max(3, Math.round(size() / 60 * 16));
  dotPreview.style.width = dotPreview.style.height = s + 'px';
}
brushInput.oninput = updateDot; updateDot();

// ---------- Colors ----------
// Left-click a color = color 1. Right-click = color 2 (used by the eraser,
// right-click drawing, and the inside of "outline + fill" shapes).
const COLORS = ['#000000', '#ffffff', '#9c9c9c', '#555555', '#ed1c24', '#ff7f27', '#fff201',
                '#22b14c', '#00a2e8', '#3f48cc', '#a349a4', '#ffaec9', '#8b4513'];
const palette = document.getElementById('palette');
const c1El = document.getElementById('c1'), c2El = document.getElementById('c2');

function updateColorUI() {
  c1El.style.background = color1;
  c2El.style.background = color2;
  pickerInput.value = color1;
}
COLORS.forEach(c => {
  const b = document.createElement('button');
  b.className = 'swatch';
  b.style.background = c;
  b.title = 'Left-click: color 1 · Right-click: color 2';
  b.setAttribute('aria-label', 'Color ' + c);
  b.onclick = () => { color1 = c; updateColorUI(); };
  b.oncontextmenu = e => { e.preventDefault(); color2 = c; updateColorUI(); };
  palette.appendChild(b);
});
// The rainbow square opens the browser's full color picker (wheel + sliders).
const picker = document.createElement('label');
picker.className = 'picker'; picker.title = 'Pick any color';
picker.innerHTML = '<input type="color" aria-label="Pick any color">';
const pickerInput = picker.querySelector('input');
pickerInput.oninput = () => { color1 = pickerInput.value; updateColorUI(); };
palette.appendChild(picker);

document.getElementById('colorPair').onclick = () => {
  [color1, color2] = [color2, color1]; updateColorUI();
};

// ---------- Undo / redo ----------
const undoStack = [], redoStack = [];
// Facts about the current picture, used by the secrets. Each undo step
// remembers its own copy, so undoing something takes it back off the list.
//   shape ids ('rect', 'star', ...)  shape tools used on it   (Giant)
//   'morphed'                        it came out of a morph   (Portrait)
//   'frame'                          a rectangle was drawn around the whole edge (Portrait)
//   'blank'                          it started from a Clear-ed, empty canvas (Face)
//   'enlarged'                       most of it was selected and made bigger (Big Head)
// strokeCount: how many drawing actions since then (a stroke, a shape, a
// fill-bucket click, a piece of text...) (Face)
let drawnShapes = new Set();
let strokeCount = 0;
// morphChain: the targets this picture has been morphed through, in a row,
// each one fed straight into the next (Laugh). Kept with undo too.
let morphChain = [];
const FRAME_MARGIN = 40;   // how close to the canvas edges a "frame" rectangle must be
const TOP_HALF = 0.55;     // Angel: everything drawn must be above this share of the height

// Angel secret check: is everything on this (white) picture in the top half?
// Something must be drawn, and below the line it must be blank white.
function onlyTopHalf() {
  const d = pctx.getImageData(0, 0, PW, PH).data;
  const line = Math.floor(PH * TOP_HALF);
  let ink = false;
  for (let y = 0; y < PH; y++) {
    for (let x = 0; x < PW; x++) {
      const i = (y * PW + x) * 4;
      if (d[i] < 245 || d[i + 1] < 245 || d[i + 2] < 245) {   // not white = drawn on
        if (y >= line) return false;
        ink = true;
      }
    }
  }
  return ink;
}
function grab() {              // the picture + its shape list, for undo/redo
  const img = pctx.getImageData(0, 0, PW, PH);
  img.shapes = new Set(drawnShapes);
  img.strokes = strokeCount;
  img.chain = morphChain.slice();
  return img;
}
function restore(img) {
  pctx.putImageData(img, 0, 0);
  drawnShapes = new Set(img.shapes || []);
  strokeCount = img.strokes || 0;
  morphChain = (img.chain || []).slice();
}
function snapshot() {          // call BEFORE changing the picture
  undoStack.push(grab());
  strokeCount++;               // every change to the picture starts with a snapshot
  if (undoStack.length > MAX_UNDO) undoStack.shift();
  redoStack.length = 0;
  touched = true;
  updateUndoButtons();
}
function changed() { sourceDirty = true; cleanMorph = false; noChangeStreak = 0; showPaper(); updateUndoButtons(); }
function undo() {
  commitText();
  if (mode !== 'draw' || !undoStack.length) return;
  redoStack.push(grab());
  restore(undoStack.pop());
  changed();
}
function redo() {
  commitSel();
  if (mode !== 'draw' || !redoStack.length) return;
  undoStack.push(grab());
  restore(redoStack.pop());
  changed();
}
function updateUndoButtons() {
  if (!undoBtn) return;
  undoBtn.disabled = mode !== 'draw' || !undoStack.length;
  redoBtn.disabled = mode !== 'draw' || !redoStack.length;
}
document.addEventListener('keydown', e => {
  if (e.target === textBox) return;
  const k = e.key.toLowerCase();
  if (sel && !(e.target.closest && e.target.closest('input, textarea, select'))) {
    if (k === 'delete' || k === 'backspace') { e.preventDefault(); eraseSel(); return; }
    if (k === 'escape' || k === 'enter') { commitSel(); return; }
  }
  if ((e.ctrlKey || e.metaKey) && k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
  else if ((e.ctrlKey || e.metaKey) && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
});

// ---------- Whole-picture changes ----------
function copyOf(canvas) {
  const c = document.createElement('canvas');
  c.width = canvas.width; c.height = canvas.height;
  c.getContext('2d').drawImage(canvas, 0, 0);
  return c;
}
function transformPaper(kind) {
  if (sel) { transformSel(kind); return; }
  commitText();
  if (mode !== 'draw') return;
  snapshot();
  if (kind === 'invert') {
    const img = pctx.getImageData(0, 0, PW, PH), d = img.data;
    for (let i = 0; i < d.length; i += 4) { d[i] = 255 - d[i]; d[i + 1] = 255 - d[i + 1]; d[i + 2] = 255 - d[i + 2]; }
    pctx.putImageData(img, 0, 0);
  } else {
    const c = copyOf(paper);
    pctx.save();
    if (kind === 'flipH') { pctx.translate(PW, 0); pctx.scale(-1, 1); }
    if (kind === 'flipV') { pctx.translate(0, PH); pctx.scale(1, -1); }
    if (kind === 'rotate') { pctx.translate(PW, PH); pctx.rotate(Math.PI); }
    pctx.drawImage(c, 0, 0);
    pctx.restore();
  }
  changed();
}

// ---------- Freehand tools ----------
function freehand(a, b, color) {
  if (tool === 'pencil') {
    // Hard-edged square pixels along the line (no smoothing), like MS Paint.
    const s = sizes.pencil(), off = Math.floor(s / 2);
    pctx.fillStyle = color;
    let x0 = Math.round(a.x), y0 = Math.round(a.y);
    const x1 = Math.round(b.x), y1 = Math.round(b.y);
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      pctx.fillRect(x0 - off, y0 - off, s, s);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
    return;
  }
  const eraser = tool === 'eraser';
  pctx.strokeStyle = eraser ? color2 : color;   // the eraser paints with color 2
  pctx.lineWidth = eraser ? sizes.eraser() : sizes.brush();
  pctx.lineCap = pctx.lineJoin = eraser ? 'square' : 'round';
  if (eraser) pctx.lineJoin = 'miter';
  pctx.beginPath(); pctx.moveTo(a.x, a.y); pctx.lineTo(b.x, b.y); pctx.stroke();
}

function spray(p, color) {
  const r = sizes.spray(), n = Math.ceil(size() * 0.9);
  pctx.fillStyle = color;
  for (let i = 0; i < n; i++) {
    const ang = Math.random() * Math.PI * 2, d = Math.random() * r;
    pctx.fillRect(p.x + Math.cos(ang) * d, p.y + Math.sin(ang) * d, 1.5, 1.5);
  }
}

// ---------- Shapes ----------
// Points are in a 0..1 box, then stretched to whatever box you drag out.
function regular(n, startDeg) {
  const pts = [];
  for (let k = 0; k < n; k++) {
    const a = (startDeg + k * 360 / n) * Math.PI / 180;
    pts.push([Math.cos(a), Math.sin(a)]);
  }
  return normalize(pts);
}
function starPoints() {
  const pts = [];
  for (let k = 0; k < 10; k++) {
    const a = (-90 + k * 36) * Math.PI / 180, r = k % 2 ? 0.4 : 1;
    pts.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  return normalize(pts);
}
function normalize(pts) {
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  return pts.map(([x, y]) => [(x - x0) / (x1 - x0), (y - y0) / (y1 - y0)]);
}
const POLYS = {
  triangle: [[.5, 0], [1, 1], [0, 1]],
  righttri: [[0, 0], [1, 1], [0, 1]],
  diamond:  [[.5, 0], [1, .5], [.5, 1], [0, .5]],
  pentagon: regular(5, -90),
  hexagon:  regular(6, 0),
  arrow:    [[0, .3], [.6, .3], [.6, 0], [1, .5], [.6, 1], [.6, .7], [0, .7]],
  star:     starPoints(),
};
function shapePath(ctx, id, x, y, w, h) {
  ctx.beginPath();
  if (id === 'rect') ctx.rect(x, y, w, h);
  else if (id === 'roundrect') {
    // Drawn by hand: the browser's own roundRect() leaves a stray point at the
    // starting corner, which the round line ends turn into a visible dot.
    const r = Math.min(w, h) * 0.2;
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  else if (id === 'ellipse') ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
  else if (id === 'heart') {
    ctx.moveTo(x + w / 2, y + h * 0.3);
    ctx.bezierCurveTo(x + w / 2, y, x, y, x, y + h * 0.3);
    ctx.bezierCurveTo(x, y + h * 0.6, x + w / 2, y + h * 0.8, x + w / 2, y + h);
    ctx.bezierCurveTo(x + w / 2, y + h * 0.8, x + w, y + h * 0.6, x + w, y + h * 0.3);
    ctx.bezierCurveTo(x + w, y, x + w / 2, y, x + w / 2, y + h * 0.3);
  }
  else POLYS[id].forEach(([px, py], i) => ctx[i ? 'lineTo' : 'moveTo'](x + px * w, y + py * h));
  ctx.closePath();
}

// Hold Shift for a perfect square/circle, or a straight 45° line.
function drawShape(ctx, a, b, shift, main, other) {
  ctx.save();
  ctx.lineWidth = sizes.shape();
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  ctx.strokeStyle = main;
  if (tool === 'line') {
    let ex = b.x, ey = b.y;
    if (shift) {
      const ang = Math.round(Math.atan2(b.y - a.y, b.x - a.x) / (Math.PI / 4)) * (Math.PI / 4);
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      ex = a.x + Math.cos(ang) * len; ey = a.y + Math.sin(ang) * len;
    }
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(ex, ey); ctx.stroke();
  } else {
    let w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
    if (shift) w = h = Math.max(w, h);
    const x = b.x < a.x ? a.x - w : a.x, y = b.y < a.y ? a.y - h : a.y;
    shapePath(ctx, tool, x, y, w, h);
    if (fillMode === 'filled') { ctx.fillStyle = main; ctx.fill(); }
    else if (fillMode === 'both') { ctx.fillStyle = other; ctx.fill(); ctx.stroke(); }
    else ctx.stroke();
  }
  ctx.restore();
}

// ---------- Fill bucket ----------
function floodFill(p, hex) {
  const x0 = Math.floor(p.x), y0 = Math.floor(p.y);
  if (x0 < 0 || y0 < 0 || x0 >= PW || y0 >= PH) return;
  const img = pctx.getImageData(0, 0, PW, PH), d = img.data;
  const fr = parseInt(hex.slice(1, 3), 16), fg = parseInt(hex.slice(3, 5), 16), fb = parseInt(hex.slice(5, 7), 16);
  const s = (y0 * PW + x0) * 4, tr = d[s], tg = d[s + 1], tb = d[s + 2];
  const seen = new Uint8Array(PW * PH);
  const stack = [y0 * PW + x0];
  while (stack.length) {
    const k = stack.pop();
    if (seen[k]) continue;
    seen[k] = 1;
    const i = k * 4;
    if (Math.abs(d[i] - tr) + Math.abs(d[i + 1] - tg) + Math.abs(d[i + 2] - tb) > FILL_TOLERANCE) continue;
    d[i] = fr; d[i + 1] = fg; d[i + 2] = fb; d[i + 3] = 255;
    const x = k % PW;
    if (x > 0) stack.push(k - 1);
    if (x < PW - 1) stack.push(k + 1);
    if (k >= PW) stack.push(k - PW);
    if (k < PW * (PH - 1)) stack.push(k + PW);
  }
  pctx.putImageData(img, 0, 0);
}

function pickColor(p) {
  const d = pctx.getImageData(Math.floor(p.x), Math.floor(p.y), 1, 1).data;
  return '#' + [d[0], d[1], d[2]].map(v => v.toString(16).padStart(2, '0')).join('');
}

// ---------- Text ----------
// Click with the text tool, type, then press Enter (or click elsewhere).
let textState = null;
function openText(p, color) {
  const r = stage.getBoundingClientRect(), k = r.width / PW;
  textState = { p, color, px: sizes.text() };
  textBox.value = '';
  textBox.style.display = 'block';
  textBox.style.left = (p.x * k) + 'px';
  textBox.style.top = (p.y * k) + 'px';
  textBox.style.fontSize = (textState.px * k) + 'px';
  textBox.style.color = color;
  setTimeout(() => textBox.focus(), 0);
}
function commitText() {
  commitSel();
  if (!textState) return;
  const { p, color, px } = textState;
  textState = null;
  const v = textBox.value;
  textBox.style.display = 'none';
  if (!v.trim()) return;
  snapshot();
  pctx.save();
  pctx.font = `bold ${px}px Arial, sans-serif`;
  pctx.fillStyle = color; pctx.textBaseline = 'top';
  pctx.fillText(v, p.x + 2, p.y + 2);
  pctx.restore();
  changed();
}
textBox.addEventListener('keydown', e => {
  if (e.key === 'Enter') commitText();
  if (e.key === 'Escape') { textBox.value = ''; commitText(); }
});
textBox.addEventListener('blur', () => setTimeout(commitText, 0));

// ---------- Mouse / touch on the canvas ----------
let drag = null;
function canvasPoint(e) {
  const r = stage.getBoundingClientRect();
  return { x: (e.clientX - r.left) * PW / r.width, y: (e.clientY - r.top) * PH / r.height };
}
stage.addEventListener('contextmenu', e => e.preventDefault());
stage.addEventListener('pointerdown', e => {
  if (mode !== 'draw' || (e.button !== 0 && e.button !== 2)) return;
  e.preventDefault();
  if (textState) { commitText(); return; }   // first click just finishes the text
  const p = canvasPoint(e);
  const right = e.button === 2;
  const main = right ? color2 : color1, other = right ? color1 : color2;

  if (tool === 'text') { openText(p, main); return; }
  if (tool === 'picker') {
    if (right) color2 = pickColor(p); else color1 = pickColor(p);
    updateColorUI(); setTool(prevTool); return;
  }
  if (tool === 'fill') { snapshot(); floodFill(p, main); changed(); return; }
  if (isSelect(tool)) { selDown(p, e); return; }

  snapshot();
  stage.setPointerCapture(e.pointerId);
  drag = { start: p, last: p, main, other };
  if (tool === 'spray') {
    spray(p, main); showPaper();
    drag.timer = setInterval(() => { spray(drag.last, main); showPaper(); }, 16);
  } else if (!isShape(tool)) { freehand(p, p, main); showPaper(); }
});
stage.addEventListener('pointermove', e => {
  if (!drag) { if (sel) stage.style.cursor = selCursor(canvasPoint(e)); return; }
  const p = canvasPoint(e);
  if (drag.sel) { selMove(p, e.shiftKey); drag.last = p; return; }
  if (isShape(tool)) { showPaper(); drawShape(sctx, drag.start, p, e.shiftKey, drag.main, drag.other); }
  else if (tool !== 'spray') { freehand(drag.last, p, drag.main); showPaper(); }
  drag.last = p;
});
// Portrait secret: an outline Rectangle / Rounded rectangle whose four
// sides all sit close to the canvas edges (and are still on the canvas).
function isFrame(a, b, shift) {
  if ((tool !== 'rect' && tool !== 'roundrect') || fillMode !== 'outline') return false;
  let w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
  if (shift) w = h = Math.max(w, h);
  const x = b.x < a.x ? a.x - w : a.x, y = b.y < a.y ? a.y - h : a.y;
  const half = sizes.shape() / 2;     // a side drawn just off the canvas is still half visible
  const near = (v, edge) => Math.abs(v - edge) <= FRAME_MARGIN && (edge === 0 ? v > -half : v < edge + half);
  return near(x, 0) && near(y, 0) && near(x + w, PW) && near(y + h, PH);
}

function endDrag(e) {
  if (!drag) return;
  if (drag.sel) { selUp(canvasPoint(e), e.shiftKey); return; }
  if (isShape(tool)) {
    const end = canvasPoint(e);
    drawShape(pctx, drag.start, end, e.shiftKey, drag.main, drag.other);
    drawnShapes.add(tool);
    if (isFrame(drag.start, end, e.shiftKey)) drawnShapes.add('frame');
  }
  clearInterval(drag.timer);
  drag = null;
  changed();
}
stage.addEventListener('pointerup', endDrag);
stage.addEventListener('pointercancel', endDrag);

// =====================================================================
//  SELECTION (free-form, rectangle, circle)
//  Drag to select. The selected pixels lift off the picture and float:
//    drag inside the box  = move it
//    drag a square handle = change its size (hold Shift to keep its shape)
//    drag the round handle on top = rotate it (hold Shift for 15° steps)
//    Delete / trash button = erase it (the hole is filled with color 2)
//    flip / rotate 180 / invert buttons = only change the selection
//  Click outside it (or pick another tool, press Enter/Esc, morph...) to
//  drop it back onto the picture. Nothing counts as a change (for undo or
//  the secrets) unless you actually moved, resized, rotated or erased it.
// =====================================================================
const ZOOM_MIN_PART = 0.5;     // Big Head: the selection must cover at least half the picture...
const ZOOM_MIN_GROWTH = 1.1;   // ...and be made at least 10% bigger
const HANDLE = 5;          // half the size of a square handle (picture pixels)
const ROT_GAP = 26;        // how far above the box the rotate handle sits

function updateSelButtons() {
  eraseSelBtn.disabled = !sel || mode !== 'draw';
}
function drawSelPixels(ctx) {
  ctx.save();
  ctx.imageSmoothingEnabled = false;          // keep pixels crisp, like Paint
  ctx.translate(sel.cx, sel.cy);
  ctx.rotate(sel.angle);
  ctx.scale(sel.fx, sel.fy);
  ctx.drawImage(sel.pix, -sel.w / 2, -sel.h / 2, sel.w, sel.h);
  ctx.restore();
}
// How big one screen pixel is in picture pixels (so handles stay grabbable).
const screenScale = () => PW / stage.getBoundingClientRect().width;
function drawSelBox(ctx) {
  const k = screenScale(), hw = sel.w / 2, hh = sel.h / 2;
  ctx.save();
  ctx.translate(sel.cx, sel.cy);
  ctx.rotate(sel.angle);
  ctx.lineWidth = 1.5 * k;
  // dashed box: black dashes over white, visible on any picture
  ctx.strokeStyle = '#ffffff'; ctx.setLineDash([]);
  ctx.strokeRect(-hw, -hh, sel.w, sel.h);
  ctx.strokeStyle = '#000000'; ctx.setLineDash([5 * k, 4 * k]);
  ctx.strokeRect(-hw, -hh, sel.w, sel.h);
  ctx.setLineDash([]);
  // stick + round rotate handle
  ctx.beginPath(); ctx.moveTo(0, -hh); ctx.lineTo(0, -hh - ROT_GAP * k); ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.arc(0, -hh - ROT_GAP * k, HANDLE * 1.3 * k, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  // square size handles (corners + middles of sides)
  const s = HANDLE * k;
  for (const [hx, hy] of HANDLES) {
    ctx.fillRect(hx * hw - s, hy * hh - s, s * 2, s * 2);
    ctx.strokeRect(hx * hw - s, hy * hh - s, s * 2, s * 2);
  }
  ctx.restore();
}
const HANDLES = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];

// A point in the selection's own (unrotated) frame, relative to its center.
function toLocal(p, s = sel) {
  const dx = p.x - s.cx, dy = p.y - s.cy, c = Math.cos(-s.angle), n = Math.sin(-s.angle);
  return { x: dx * c - dy * n, y: dx * n + dy * c };
}
// What is under the pointer: 'rotate', a handle [hx, hy], 'move', or null.
function selHit(p) {
  const k = screenScale(), r = (HANDLE + 4) * k, L = toLocal(p), hw = sel.w / 2, hh = sel.h / 2;
  if (Math.hypot(L.x, L.y + hh + ROT_GAP * k) <= r * 1.2) return 'rotate';
  for (const h of HANDLES) if (Math.abs(L.x - h[0] * hw) <= r && Math.abs(L.y - h[1] * hh) <= r) return h;
  if (Math.abs(L.x) <= hw && Math.abs(L.y) <= hh) return 'move';
  return null;
}
function selCursor(p) {
  if (!isSelect(tool)) return 'crosshair';
  const h = selHit(p);
  if (!h) return 'crosshair';
  if (h === 'move') return 'move';
  if (h === 'rotate') return 'grab';
  // pick a resize arrow that matches the handle's direction on screen
  const a = (Math.atan2(h[1], h[0]) + sel.angle) * 180 / Math.PI;
  const d = ((Math.round(a / 45) % 4) + 4) % 4;
  return ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][d];
}

function selDown(p, e) {
  if (sel) {
    const hit = selHit(p);
    if (hit) {
      stage.setPointerCapture(e.pointerId);
      drag = { sel: hit, start: p, last: p, orig: { ...sel } };
      return;
    }
    commitSel();                       // clicked outside: drop it, start a new one
  }
  stage.setPointerCapture(e.pointerId);
  drag = { sel: 'new', start: p, last: p, pts: [p] };
}

// The outline being dragged out for a new selection.
function selPath(ctx, d, end, shift) {
  ctx.beginPath();
  if (tool === 'lasso') {
    d.pts.forEach((q, i) => ctx[i ? 'lineTo' : 'moveTo'](q.x, q.y));
    ctx.closePath();
    return;
  }
  let w = Math.abs(end.x - d.start.x), h = Math.abs(end.y - d.start.y);
  if (shift) w = h = Math.max(w, h);
  const x = end.x < d.start.x ? d.start.x - w : d.start.x, y = end.y < d.start.y ? d.start.y - h : d.start.y;
  if (tool === 'selrect') ctx.rect(x, y, w, h);
  else ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
}

function selMove(p, shift) {
  const d = drag;
  if (d.sel === 'new') {
    if (tool === 'lasso') d.pts.push(p);
    showPaper();
    const k = screenScale();
    sctx.save();
    sctx.lineWidth = 1.5 * k;
    selPath(sctx, d, p, shift);
    sctx.strokeStyle = '#ffffff'; sctx.stroke();
    sctx.setLineDash([5 * k, 4 * k]); sctx.strokeStyle = '#000000'; sctx.stroke();
    sctx.restore();
    return;
  }
  const o = d.orig;
  if (d.sel === 'move') {
    sel.cx = o.cx + p.x - d.start.x;
    sel.cy = o.cy + p.y - d.start.y;
  } else if (d.sel === 'rotate') {
    let a = o.angle + Math.atan2(p.y - o.cy, p.x - o.cx) - Math.atan2(d.start.y - o.cy, d.start.x - o.cx);
    if (shift) a = Math.round(a / (Math.PI / 12)) * (Math.PI / 12);
    sel.angle = a;
  } else {
    // Resize: the handle follows the pointer, the opposite side stays put.
    const [hx, hy] = d.sel, L = toLocal(p, o);
    const ox = -hx * o.w / 2, oy = -hy * o.h / 2;        // the side that stays put
    let w = hx ? Math.max(2, (L.x - ox) * hx) : o.w;
    let h = hy ? Math.max(2, (L.y - oy) * hy) : o.h;
    if (shift && hx && hy) {                           // corner + Shift: keep the shape
      const k = Math.max(w / o.w, h / o.h);
      w = o.w * k; h = o.h * k;
    }
    const lx = hx ? ox + hx * w / 2 : 0, ly = hy ? oy + hy * h / 2 : 0;   // new center, local
    const c = Math.cos(o.angle), n = Math.sin(o.angle);
    sel.cx = o.cx + lx * c - ly * n;
    sel.cy = o.cy + lx * n + ly * c;
    sel.w = w; sel.h = h;
  }
  sel.dirty = true;
  showPaper();
}

function selUp(p, shift) {
  const d = drag;
  drag = null;
  if (d.sel === 'new') liftSel(d, p, shift);
  showPaper();
}

// Cut the selected pixels out of the picture into a floating piece.
function liftSel(d, end, shift) {
  const mask = document.createElement('canvas');
  mask.width = PW; mask.height = PH;
  const mctx = mask.getContext('2d', { willReadFrequently: true });
  selPath(mctx, d, end, shift);
  mctx.fill();
  const m = mctx.getImageData(0, 0, PW, PH).data;
  // the smallest box around what was selected
  let x0 = PW, y0 = PH, x1 = -1, y1 = -1;
  for (let y = 0; y < PH; y++) for (let x = 0; x < PW; x++) {
    if (m[(y * PW + x) * 4 + 3] >= 128) {
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  }
  if (x1 - x0 < 1 || y1 - y0 < 1) return;            // just a click: nothing selected
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  const src = pctx.getImageData(x0, y0, w, h);
  const base = copyOf(paper), bctx = base.getContext('2d');
  const hole = bctx.getImageData(x0, y0, w, h);
  const r2 = parseInt(color2.slice(1, 3), 16), g2 = parseInt(color2.slice(3, 5), 16), b2 = parseInt(color2.slice(5, 7), 16);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    if (m[((y + y0) * PW + x + x0) * 4 + 3] >= 128) {
      hole.data[i] = r2; hole.data[i + 1] = g2; hole.data[i + 2] = b2; hole.data[i + 3] = 255;
    } else src.data[i + 3] = 0;                       // outside the shape: see-through
  }
  bctx.putImageData(hole, x0, y0);
  const pix = document.createElement('canvas');
  pix.width = w; pix.height = h;
  pix.getContext('2d').putImageData(src, 0, 0);
  sel = { pix, base, cx: x0 + w / 2, cy: y0 + h / 2, w, h, ow: w, oh: h, angle: 0, fx: 1, fy: 1, dirty: false };
}

// Drop the selection back onto the picture.
function commitSel() {
  if (!sel) return;
  const s = sel;
  if (s.dirty) {
    snapshot();
    pctx.drawImage(s.base, 0, 0);
    drawSelPixels(pctx);
    // Big Head secret: most of the picture was selected and made bigger.
    if (s.ow * s.oh >= PW * PH * ZOOM_MIN_PART && s.w * s.h >= s.ow * s.oh * ZOOM_MIN_GROWTH) drawnShapes.add('enlarged');
  }
  sel = null;
  if (s.dirty) changed(); else showPaper();
  if (!drag) stage.style.cursor = 'crosshair';
}
function eraseSel() {
  if (!sel || mode !== 'draw') return;
  snapshot();
  pctx.drawImage(sel.base, 0, 0);
  sel = null;
  changed();
}
function transformSel(kind) {
  if (mode !== 'draw') return;
  if (kind === 'flipH') sel.fx *= -1;
  if (kind === 'flipV') sel.fy *= -1;
  if (kind === 'rotate') sel.angle += Math.PI;
  if (kind === 'invert') {
    const c = sel.pix.getContext('2d'), img = c.getImageData(0, 0, sel.pix.width, sel.pix.height), d = img.data;
    for (let i = 0; i < d.length; i += 4) { d[i] = 255 - d[i]; d[i + 1] = 255 - d[i + 1]; d[i + 2] = 255 - d[i + 2]; }
    const copy = document.createElement('canvas');   // fresh canvas so BACK-ups of the old one are untouched
    copy.width = sel.pix.width; copy.height = sel.pix.height;
    copy.getContext('2d').putImageData(img, 0, 0);
    sel.pix = copy;
  }
  sel.dirty = true;
  showPaper();
}

// ---------- Starter picture, clear, upload ----------
function starterPicture(ctx = pctx) {
  ctx.save();
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, PW, PH);
  ctx.fillStyle = '#000000';
  ctx.font = '40px "Press Start 2P", monospace';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ['draw', 'something,', 'then click', 'morph.'].forEach((line, i) => {
    ctx.fillText(line, PW / 2, PH / 2 + (i - 1.5) * 64);
  });
  ctx.restore();
  if (ctx === pctx) sourceDirty = true;
}

// Pipis (next to the tools): each click has a small chance to bring the
// starting text back. It doesn't react otherwise, so it stays a secret.
const PIPIS_CHANCE = 0.1;
document.getElementById('pipis').onclick = () => {
  commitText();
  if (mode !== 'draw' || Math.random() >= PIPIS_CHANCE) return;
  snapshot();
  starterPicture();
  drawnShapes = new Set(); strokeCount = 0;   // a fresh start, like Clear
  changed();
};

// Dance secret check: is the picture the starting text turned upside down?
// (Rotate 180, or select it all and spin it around. It may sit a little
// off-center, but nothing else may be drawn on it.)
const DANCE_MISMATCH = 0.2;   // how much may differ (0.2 = 20% of the letters' pixels)
function darkBox(d) {          // the dark pixels and the box around them
  const dark = new Uint8Array(PW * PH);
  let x0 = PW, y0 = PH, x1 = -1, y1 = -1;
  for (let y = 0; y < PH; y++) for (let x = 0; x < PW; x++) {
    const i = (y * PW + x) * 4;
    if (d[i] + d[i + 1] + d[i + 2] < 384) {
      dark[y * PW + x] = 1;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  }
  return { dark, x0, y0, w: x1 - x0 + 1, h: y1 - y0 + 1, any: x1 >= 0 };
}
function isUpsideDownStarter() {
  const ref = document.createElement('canvas');
  ref.width = PW; ref.height = PH;
  const rctx = ref.getContext('2d', { willReadFrequently: true });
  rctx.translate(PW, PH); rctx.rotate(Math.PI);
  starterPicture(rctx);
  const a = darkBox(rctx.getImageData(0, 0, PW, PH).data);
  const b = darkBox(pctx.getImageData(0, 0, PW, PH).data);
  if (!a.any || !b.any) return false;
  if (Math.abs(a.w - b.w) > 3 || Math.abs(a.h - b.h) > 3) return false;
  // line the two boxes up and count the pixels that don't match
  let wrong = 0, ink = 0;
  const w = Math.max(a.w, b.w), h = Math.max(a.h, b.h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const pa = a.x0 + x < PW && a.y0 + y < PH ? a.dark[(a.y0 + y) * PW + a.x0 + x] : 0;
    const pb = b.x0 + x < PW && b.y0 + y < PH ? b.dark[(b.y0 + y) * PW + b.x0 + x] : 0;
    ink += pa;
    if (pa !== pb) wrong++;
  }
  return wrong <= ink * DANCE_MISMATCH;
}

clearBtn.onclick = () => {
  commitText(); snapshot();
  pctx.fillStyle = '#ffffff'; pctx.fillRect(0, 0, PW, PH);
  drawnShapes = new Set(['blank']); strokeCount = 0;
  changed();
};

function loadImageFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}
uploadInput.onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  const img = await loadImageFile(f);
  commitText(); snapshot();
  pctx.fillStyle = '#ffffff'; pctx.fillRect(0, 0, PW, PH);
  fitImage(pctx, img, PW, PH, 'cover');
  drawnShapes.clear();
  e.target.value = '';
  changed();
};

// Detail (grid size) buttons
let resValue = 96;
document.querySelectorAll('#res button').forEach(b => {
  b.onclick = () => {
    resValue = +b.dataset.v; sourceDirty = true;
    document.querySelectorAll('#res button').forEach(x => x.classList.toggle('on', x === b));
  };
});

// =====================================================================
//  THE MORPH
// =====================================================================

// ---------- Choosing the target (side tab) ----------
// TARGETS comes from targets.js. Each has an id, a name and the image itself.
let targetImg = null;
const drawer = document.getElementById('drawer');
const scrim = document.getElementById('scrim');
const drawerTab = document.getElementById('drawerTab');
const targetGrid = document.getElementById('targetGrid');

function openDrawer(open) {
  drawer.classList.toggle('open', open);
  scrim.classList.toggle('on', open);
}
drawerTab.onclick = () => openDrawer(true);
document.getElementById('drawerClose').onclick = () => openDrawer(false);
scrim.onclick = () => openDrawer(false);
document.addEventListener('keydown', e => { if (e.key === 'Escape') openDrawer(false); });

let currentTargetId = null;
function selectTarget(t, card) {
  currentTargetId = t.id;
  cleanMorph = false; noChangeStreak = 0;
  const img = new Image();
  img.onload = () => {
    targetImg = img;
    sourceDirty = true; particles = null;   // next MORPH uses the new target
  };
  img.src = t.src;
  targetGrid.querySelectorAll('.target').forEach(c => c.classList.toggle('on', c === card));
}

// =====================================================================
//  UNLOCKS
//  Only Default is open at the start. Every other card (and the Upload
//  card, id 'upload') shows as a reddish "TO BE UNLOCKED" box with its name
//  (Upload's name shows as ???) but no picture, until a secret opens it. Unlocks are saved in this browser.
//    KEYGEN secret (secret.js)     -> NEO ('puppet'), Shell
//    MORPH 7x with no change       -> Sinister ('glitch')
//    Morph a picture with all 12 shapes on it -> Giant ('neo')
//    Frame a morphed picture with a rectangle, then morph -> Portrait
//    Clear, draw exactly ONE thing, then morph -> Face
//    3 morphs in a row through 3 different targets -> Laugh
//    morph a drawing with everything in the top half -> Angel
//    morph the starting text turned upside down -> Dance (Pipis brings the text back)
//    select most of a morphed picture, make it bigger, morph again -> Big Head
//    with every other target unlocked, click the Upload box -> Upload
// =====================================================================
const UNLOCK_KEY = 'morphUnlocked';
// TESTING SWITCH: true = every refresh wipes all unlocks (handy for testing
// secrets and progress codes). Set it to false to keep progress between visits.
const WIPE_ON_REFRESH = true;
if (WIPE_ON_REFRESH) { try { localStorage.removeItem(UNLOCK_KEY); } catch (err) {} }
let unlocked = new Set();
try {
  const raw = localStorage.getItem(UNLOCK_KEY);
  if (raw === '1') unlocked = new Set(['neo', 'puppet', 'shell']);   // older save format
  else if (raw) unlocked = new Set(JSON.parse(raw));
} catch (err) {}
const isUnlocked = id => id === 'bigshot' || unlocked.has(id);

function lockCard(card, id) {
  const locked = !isUnlocked(id);
  card.classList.toggle('locked', locked);
  const input = card.querySelector('input');
  if (input) input.disabled = locked;
}
function refreshLocks() {
  targetGrid.querySelectorAll('.target[data-id]').forEach(c => lockCard(c, c.dataset.id));
  lockCard(addCard, 'upload');
  // Your own uploaded targets only show once Upload is unlocked.
  targetGrid.querySelectorAll('.target.custom').forEach(c => { c.hidden = !isUnlocked('upload'); });
  refreshFinale();   // the code box at the bottom
}
function unlockTargets(ids) {
  ids = ids.filter(id => !isUnlocked(id));   // already have it (even from a loaded code): nothing happens
  if (!ids.length) return;
  ids.forEach(id => unlocked.add(id));
  try { localStorage.setItem(UNLOCK_KEY, JSON.stringify([...unlocked])); } catch (err) {}
  showUnlocked(ids, ids.length === 1 ? 'NEW TARGET UNLOCKED' : 'NEW TARGETS UNLOCKED');
  setTimeout(refreshLocks, 1200);
  // That was the very last one: after the unlock screen, show the secret code.
  if (allUnlocked()) {
    clearTimeout(showUnlocked.timer);
    showUnlocked.timer = setTimeout(showFinalCode, 3200 + ids.length * 500);
  }
}

// ---------- THE FINALE ----------
// Once every target (Upload too) is unlocked, the player gets a 4-digit code.
// Typing it into the box at the bottom of the page opens the birthday video.
const FINAL_CODE = '1228';
const FINAL_URL = 'https://youtu.be/S2K3_O8vgDo';
const allUnlocked = () => TARGETS.every(t => isUnlocked(t.id)) && isUnlocked('upload');
function showFinalCode() {
  const black = document.getElementById('blackout');
  black.innerHTML = '<div class="unlock-msg final-msg"><b>ALL TARGETS UNLOCKED</b>' +
    '<span>YOUR CODE:</span><strong class="final-code">' + FINAL_CODE + '</strong>' +
    '<span>Type it into the box at the bottom of the page.</span>' +
    '<i>(click anywhere to continue)</i></div>';
  black.classList.add('on');
  // stays up until clicked, so the code can't be missed
  black.onclick = () => { black.onclick = null; black.classList.remove('on'); };
}
function refreshFinale() {
  document.getElementById('finale').hidden = !(hasRevealed && allUnlocked());
}
document.getElementById('finaleBtn').onclick = () => {
  const box = document.getElementById('finaleCode'), msg = document.getElementById('finaleMsg');
  if (box.value.trim() === FINAL_CODE) {
    msg.textContent = 'Correct!';
    window.open(FINAL_URL, '_blank', 'noopener');
  } else {
    msg.textContent = 'That is not the code.';
  }
};
document.getElementById('finaleCode').addEventListener('keydown', e => {
  if (e.key === 'Enter') document.getElementById('finaleBtn').click();
});
// Fade to black and show each unlocked picture in a box with its name under it.
function showUnlocked(ids, heading) {
  const black = document.getElementById('blackout');
  black.innerHTML = '<div class="unlock-msg"><b></b><div class="unlock-cards"></div></div>';
  black.querySelector('b').textContent = heading;
  const row = black.querySelector('.unlock-cards');
  ids.forEach(id => {
    const t = TARGETS.find(x => x.id === id);
    const box = document.createElement('div');
    box.className = 'unlock-card';
    if (t) {
      const img = document.createElement('img');
      img.alt = ''; img.src = t.src;
      box.appendChild(img);
    } else {                       // the Upload card has no picture
      const plus = document.createElement('div');
      plus.className = 'plus'; plus.textContent = '+';
      box.appendChild(plus);
    }
    const name = document.createElement('span');
    name.textContent = t ? t.name : 'Upload';
    box.appendChild(name);
    row.appendChild(box);
  });
  black.classList.add('on');
  clearTimeout(showUnlocked.timer);
  showUnlocked.timer = setTimeout(() => black.classList.remove('on'), 3200 + ids.length * 500);
}

// The last card in the grid is always "Upload your own".
const addCard = document.createElement('label');
addCard.className = 'target add';
addCard.innerHTML = '<b>+</b><span>Upload your own</span><input type="file" accept="image/*">' +
  '<span class="qname">???</span><i class="lockmsg">To be unlocked</i>';   // locked: its name shows as ???
targetGrid.appendChild(addCard);
// Upload secret: once every other target is unlocked, just click its box.
addCard.addEventListener('click', e => {
  if (!addCard.classList.contains('locked')) return;
  e.preventDefault();
  if (TARGETS.every(t => isUnlocked(t.id))) unlockTargets(['upload']);
});

function addTargetCard(t, custom) {
  const card = document.createElement('button');
  card.className = custom ? 'target custom' : 'target builtin';  // built-in names shown in CAPS
  const name = document.createElement('span');
  if (!custom) name.className = 'name';  // locked built-in cards still show their name
  name.textContent = t.name;           // textContent: safe for any file name
  card.title = t.name;
  const img = document.createElement('img');
  img.alt = ''; img.src = t.src;
  card.append(img, name);
  if (!custom) {
    card.dataset.id = t.id;
    const lockmsg = document.createElement('i');
    lockmsg.className = 'lockmsg'; lockmsg.textContent = 'To be unlocked';
    card.appendChild(lockmsg);
    lockCard(card, t.id);
  }
  card.onclick = () => {
    if (card.classList.contains('locked')) return;
    selectTarget(t, card); setTimeout(() => openDrawer(false), 250);
  };
  if (custom) {
    const del = document.createElement('span');
    del.className = 'del'; del.textContent = 'X'; del.title = 'Remove';
    del.onclick = e => {
      e.stopPropagation();
      const wasOn = card.classList.contains('on');
      card.remove();
      saveCustomTargets(customTargets.filter(c => c !== t));
      if (wasOn) targetGrid.firstElementChild.click();   // fall back to Default
    };
    card.appendChild(del);
  }
  targetGrid.insertBefore(card, addCard);
  return card;
}

// Uploaded targets are remembered in this browser (localStorage), so they
// are still there next time. If the browser blocks storage, they just last
// until the page is closed.
const STORE_KEY = 'morphCustomTargets';
let customTargets = [];
function saveCustomTargets(list) {
  customTargets = list;
  try { localStorage.setItem(STORE_KEY, JSON.stringify(list)); }
  catch (err) { /* storage full or blocked: keep it for this visit only */ }
}
try { customTargets = JSON.parse(localStorage.getItem(STORE_KEY)) || []; } catch (err) { customTargets = []; }

TARGETS.forEach((t, i) => {
  const card = addTargetCard(t, false);
  if (i === 0) selectTarget(t, card);
});
customTargets.forEach(t => addTargetCard(t, true));
refreshLocks();

addCard.querySelector('input').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  e.target.value = '';
  const img = await loadImageFile(f);
  // Shrink big photos to at most 400px (the morph grid is only ~100 wide
  // anyway), flattened onto white so see-through parts act like background.
  const s = Math.min(1, 400 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.width * s));
  c.height = Math.max(1, Math.round(img.height * s));
  const x = c.getContext('2d');
  x.fillStyle = '#ffffff'; x.fillRect(0, 0, c.width, c.height);
  x.imageSmoothingEnabled = s < 1;
  x.drawImage(img, 0, 0, c.width, c.height);
  const t = {
    id: 'custom-' + Date.now(),
    name: f.name.replace(/\.[^.]+$/, '') || f.name,   // the file's own name (minus ".png" etc.)
    src: c.toDataURL('image/png'),
  };
  saveCustomTargets([...customTargets, t]);
  const card = addTargetCard(t, true);
  selectTarget(t, card);
  card.scrollIntoView({ block: 'nearest' });
  setTimeout(() => openDrawer(false), 400);
};

// Draw an image into a box. 'cover' fills the box (cropping), 'contain' fits inside.
function fitImage(ctx, img, w, h, fit) {
  const s = fit === 'cover' ? Math.max(w / img.width, h / img.height)
                            : Math.min(w / img.width, h / img.height);
  const iw = img.width * s, ih = img.height * s;
  ctx.drawImage(img, (w - iw) / 2, (h - ih) / 2, iw, ih);
}

// Shrink a picture to a W x H grid and return its colors as [r,g,b, r,g,b, ...]
function sampleGrid(img, W, H, fit) {
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d', { willReadFrequently: true });
  // Tiny pixel-art targets get blown up with crisp pixels; big pictures are
  // shrunk smoothly (averaging colors).
  x.imageSmoothingEnabled = Math.min(W / img.width, H / img.height) < 1;
  x.imageSmoothingQuality = 'high';
  x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);  // transparent -> white
  fitImage(x, img, W, H, fit);
  const d = x.getImageData(0, 0, W, H).data;
  const out = new Uint8Array(W * H * 3);
  for (let i = 0, j = 0; i < d.length; i += 4, j += 3) {
    out[j] = d[i]; out[j + 1] = d[i + 1]; out[j + 2] = d[i + 2];
  }
  return out;
}

const luma = (a, i) => 0.299 * a[i * 3] + 0.587 * a[i * 3 + 1] + 0.114 * a[i * 3 + 2];

// The morph is drawn on a small hidden canvas (W*SCALE x H*SCALE),
// then stretched onto the visible stage with crisp pixels.
let W = 0, H = 0, SCALE = 1, N = 0;
const frameCanvas = document.createElement('canvas');
const fctx = frameCanvas.getContext('2d');
function setupGrid() {
  W = resValue;
  H = Math.round(W * PH / PW);
  N = W * H;
  SCALE = Math.max(1, Math.floor(PW / W));
  frameCanvas.width = W * SCALE; frameCanvas.height = H * SCALE;
}

let S, T, assign;  // source colors, target colors, assign[targetSpot] = sourcePixel

function setProgress(f) { progressEl.firstElementChild.style.width = Math.round(f * 100) + '%'; }

async function solve() {
  setupGrid();
  S = sampleGrid(paper, W, H, 'cover');
  T = sampleGrid(targetImg, W, H, 'contain');

  // Step 1: sort both by brightness and pair them up in order.
  const order = n => Array.from({ length: n }, (_, i) => i);
  const sOrder = order(N).sort((a, b) => luma(S, a) - luma(S, b));
  const tOrder = order(N).sort((a, b) => luma(T, a) - luma(T, b));
  assign = new Int32Array(N);
  const rank = new Int32Array(N);          // where each target spot sits in tOrder
  for (let k = 0; k < N; k++) { assign[tOrder[k]] = sOrder[k]; rank[tOrder[k]] = k; }

  // Cost of putting source pixel s on target spot t (lower = better match)
  const cost = (s, t) => {
    const s3 = s * 3, t3 = t * 3;
    const dr = S[s3] - T[t3], dg = S[s3 + 1] - T[t3 + 1], db = S[s3 + 2] - T[t3 + 2];
    const dx = (s % W) - (t % W), dy = ((s / W) | 0) - ((t / W) | 0);
    return 2 * dr * dr + 4 * dg * dg + 3 * db * db + SPATIAL_WEIGHT * (dx * dx + dy * dy);
  };

  // Step 2: random swaps that improve the match, in chunks so the page
  // doesn't freeze. A pink/yellow bar under the canvas shows progress.
  progressEl.classList.add('on');
  const total = N * SWAPS_PER_PIXEL, CHUNK = 250000;
  for (let done = 0; done < total; done += CHUNK) {
    for (let k = 0; k < CHUNK; k++) {
      const a = (Math.random() * N) | 0;
      let b;
      if (k & 1) b = (Math.random() * N) | 0;                    // anywhere
      else {                                                      // similar brightness
        const r = rank[a] + (((Math.random() * 129) | 0) - 64);
        b = tOrder[r < 0 ? 0 : r >= N ? N - 1 : r];
      }
      if (a === b) continue;
      const sa = assign[a], sb = assign[b];
      if (cost(sb, a) + cost(sa, b) < cost(sa, a) + cost(sb, b)) {
        assign[a] = sb; assign[b] = sa;
      }
    }
    setProgress(Math.min(1, (done + CHUNK) / total));
    await new Promise(requestAnimationFrame);
  }
  progressEl.classList.remove('on');
  setProgress(0);
  sourceDirty = false;
}

let anim = null;
const ease = t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

function buildParticles() {
  const p = {
    x0: new Float32Array(N), y0: new Float32Array(N),
    x1: new Float32Array(N), y1: new Float32Array(N),
    delay: new Float32Array(N), swirl: new Float32Array(N), col: new Uint32Array(N),
  };
  for (let t = 0; t < N; t++) {
    const s = assign[t];
    p.x0[t] = s % W; p.y0[t] = (s / W) | 0;
    p.x1[t] = t % W; p.y1[t] = (t / W) | 0;
    p.delay[t] = Math.random() * MAX_DELAY;
    p.swirl[t] = (Math.random() - 0.5) * 0.6;
    // pack color as 0xAABBGGRR (how canvas pixel memory is laid out)
    p.col[t] = 0xff000000 | (S[s * 3 + 2] << 16) | (S[s * 3 + 1] << 8) | S[s * 3];
  }
  return p;
}

function renderFrame(p, prog) {
  const FW = frameCanvas.width, FH = frameCanvas.height;
  const img = fctx.createImageData(FW, FH);
  const buf = new Uint32Array(img.data.buffer);
  buf.fill(0xff000000);   // black background
  for (let i = 0; i < N; i++) {
    let t = (prog - p.delay[i]) / (1 - MAX_DELAY);
    t = ease(t < 0 ? 0 : t > 1 ? 1 : t);
    const dx = p.x1[i] - p.x0[i], dy = p.y1[i] - p.y0[i];
    // bend the path sideways a little so it swirls instead of going straight
    const bend = Math.sin(Math.PI * t) * p.swirl[i];
    const x = p.x0[i] + dx * t - dy * bend;
    const y = p.y0[i] + dy * t + dx * bend;
    const px = Math.round(x * SCALE), py = Math.round(y * SCALE);
    if (px < 0 || py < 0 || px + SCALE > FW || py + SCALE > FH) continue;
    const c = p.col[i];
    for (let yy = 0; yy < SCALE; yy++) {
      const row = (py + yy) * FW + px;
      for (let xx = 0; xx < SCALE; xx++) buf[row + xx] = c;
    }
  }
  fctx.putImageData(img, 0, 0);
  sctx.imageSmoothingEnabled = false;
  sctx.fillStyle = '#000000'; sctx.fillRect(0, 0, PW, PH);
  sctx.drawImage(frameCanvas, 0, 0, PW, PH);
}

let particles = null;

// Put the grid size back to what a saved morph used (for replaying it backwards).
function useGrid(entry) {
  W = entry.W; H = entry.H; N = entry.N; SCALE = entry.SCALE;
  frameCanvas.width = W * SCALE; frameCanvas.height = H * SCALE;
}

function animate(entry, forward) {
  useGrid(entry);
  return new Promise(resolve => {
    const speed = +document.getElementById('speed').value;
    const duration = 7000 - speed * 550;   // ms
    const start = performance.now();
    const tick = now => {
      const k = Math.min(1, (now - start) / duration);
      renderFrame(entry.particles, forward ? k : 1 - k);
      if (k < 1) anim = requestAnimationFrame(tick);
      else { anim = null; resolve(); }
    };
    anim = requestAnimationFrame(tick);
  });
}

// Undo/redo is for drawing; each morph starts a fresh undo history
// (BACK is the way to undo a morph).
function resetUndo() { undoStack.length = 0; redoStack.length = 0; }

// MORPH again without changing anything = "No change!" (the pixels just
// shiver). Do it NO_CHANGE_UNLOCK times in a row to unlock Sinister.
function noChange() {
  noChangeStreak++;
  // the pixels shiver: each band of rows jumps a pixel or two for a moment
  const wasShivering = performance.now() < shiverUntil;
  shiverUntil = performance.now() + 450;
  if (!wasShivering) {
    const frame = () => {
      if (performance.now() >= shiverUntil || mode !== 'draw') { showPaper(); return; }
      sctx.fillStyle = '#ffffff'; sctx.fillRect(0, 0, PW, PH);
      for (let y = 0; y < PH; y += 8) {
        const dx = Math.round((Math.random() - .5) * 4), dy = Math.round((Math.random() - .5) * 2);
        sctx.drawImage(paper, 0, y, PW, 8, dx, y + dy, PW, 8);
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }
  // little "No change!" tag that pops up right on the MORPH button
  let tag = document.getElementById('noChange');
  if (!tag) {
    tag = document.createElement('div');
    tag.id = 'noChange'; tag.className = 'nochange'; tag.textContent = 'No change!';
    goBtn.parentElement.style.position = 'relative';
    goBtn.parentElement.appendChild(tag);
  }
  tag.style.left = (goBtn.offsetLeft + goBtn.offsetWidth / 2) + 'px';   // centered on MORPH
  tag.style.top = (goBtn.offsetTop + goBtn.offsetHeight / 2) + 'px';
  tag.classList.remove('show'); void tag.offsetWidth; tag.classList.add('show');
  if (noChangeStreak === NO_CHANGE_UNLOCK && !isUnlocked('glitch')) {
    unlockTargets(['glitch']);
  }
}

goBtn.onclick = async () => {
  commitText();
  if (mode !== 'draw' || !targetImg) return;
  if (cleanMorph) { noChange(); return; }
  setMode('busy');
  const before = copyOf(paper);
  const facts = new Set(drawnShapes);   // what the picture had on it before this morph
  const strokes = strokeCount;
  const chain = morphChain.slice();
  // Angel secret: a drawing (not a morph result) with everything in the top half.
  const topOnly = !facts.has('morphed') && onlyTopHalf();
  // Dance secret: the starting text, turned upside down.
  const upsideDown = isUpsideDownStarter();
  // Big Head secret: a morphed picture, made bigger, morphed again.
  const closeUp = facts.has('morphed') && facts.has('enlarged');
  if (sourceDirty || !particles) { await solve(); particles = buildParticles(); }
  const entry = { before, facts, strokes, chain, particles, W, H, N, SCALE };
  await animate(entry, true);
  // The finished morph becomes your new picture, so you can draw on it
  // and morph again, as many times as you like.
  pctx.drawImage(stage, 0, 0);
  morphHistory.push(entry);
  particles = null; sourceDirty = true; touched = true;
  resetUndo();
  setMode('draw');
  if (!hasRevealed) { hasRevealed = true; reveal(); }
  cleanMorph = true; noChangeStreak = 0;
  // Giant secret: the picture you morphed had every one of the 12 shapes on it.
  const allShapes = SHAPE_IDS.every(id => facts.has(id));
  // Portrait secret: a morphed picture with a frame drawn around its edge.
  const framed = facts.has('morphed') && facts.has('frame');
  // Face secret: a cleared canvas with exactly one thing drawn on it.
  const single = facts.has('blank') && strokes === 1;
  // Laugh secret: 3 morphs in a row, each into a different target, each one
  // starting from the last one's result. (Clear or an upload breaks the chain;
  // reusing a target in the chain starts counting again from after it.)
  const prev = facts.has('morphed') ? chain : [];
  const cut = prev.lastIndexOf(currentTargetId);
  morphChain = [...prev.slice(cut + 1), currentTargetId];
  drawnShapes = new Set(['morphed']);   // the new picture: fresh, and it came from a morph
  strokeCount = 0;
  const fresh = [];
  if (allShapes && !isUnlocked('neo')) fresh.push('neo');
  if (framed && !isUnlocked('portrait')) fresh.push('portrait');
  if (single && !isUnlocked('face')) fresh.push('face');
  if (morphChain.length >= 3 && !isUnlocked('laugh')) fresh.push('laugh');
  if (topOnly && !isUnlocked('hat')) fresh.push('hat');
  if (upsideDown && !isUnlocked('dance')) fresh.push('dance');
  if (closeUp && !isUnlocked('closeup')) fresh.push('closeup');
  if (fresh.length) unlockTargets(fresh);
};

backBtn.onclick = async () => {
  commitText();
  if (mode !== 'draw' || morphHistory.length === 0) return;
  setMode('busy');
  const entry = morphHistory.pop();
  await animate(entry, false);
  // Restore the exact picture from before that morph (any lines drawn
  // on top of the morph since then are undone too).
  pctx.drawImage(entry.before, 0, 0);
  drawnShapes = new Set(entry.facts);
  strokeCount = entry.strokes;
  morphChain = entry.chain.slice();
  particles = entry.particles; sourceDirty = false;  // MORPH again reuses this match
  cleanMorph = false; noChangeStreak = 0;
  resetUndo();
  setMode('draw');
  showPaper();
};

// =====================================================================
//  PROGRESS CODES
//  SAVE PROGRESS gives a code like K7QM-2XRA-9DPB. It looks random (and is
//  different every time), but it secretly holds which targets you've
//  unlocked. LOAD PROGRESS turns a code back into those unlocks, so you can
//  move your progress to another computer or browser.
//
//  Inside a code (60 bits): 20 random bits ("salt") + 28 bits of unlocks
//  scrambled using the salt + 12 check bits that catch typos.
//  CODE_ORDER: only ever ADD to the end, or older codes will load wrong.
// =====================================================================
const CODE_ORDER = ['dance', 'hat', 'neo', 'portrait', 'closeup', 'glitch', 'laugh',
                    'puppet', 'face', 'shell', 'upload'];
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';   // no I, L, O, U (easy to misread)
function scramble(salt) {           // 28 bits of "noise" that only depend on the salt
  let h = Math.imul(salt ^ 0x5bd1e995, 0x27d4eb2d);
  h ^= h >>> 15; h = Math.imul(h, 0x165667b1); h ^= h >>> 13;
  return (h >>> 0) & 0xFFFFFFF;
}
function check12(salt, mask) {      // 12 check bits: a typo almost always breaks these
  let h = Math.imul(salt + 0x9e3779b9, 0x85ebca6b) ^ Math.imul(mask + 0x7f4a7c15, 0xc2b2ae35);
  h ^= h >>> 16; h = Math.imul(h, 0x45d9f3b); h ^= h >>> 16;
  return (h >>> 0) & 0xFFF;
}
function makeCode() {
  const mask = CODE_ORDER.reduce((m, id, i) => isUnlocked(id) ? m | (1 << i) : m, 0);
  const salt = Math.floor(Math.random() * 0x100000);
  let n = (BigInt(salt) << 40n) | (BigInt((mask ^ scramble(salt)) >>> 0) << 12n) | BigInt(check12(salt, mask));
  let out = '';
  for (let i = 0; i < 12; i++) { out = B32[Number(n & 31n)] + out; n >>= 5n; }
  return out.match(/.{4}/g).join('-');
}
function readCode(code) {           // the list of unlocked ids, or null if the code isn't valid
  const clean = code.toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-Z]/g, '');
  if (clean.length !== 12) return null;
  let n = 0n;
  for (const ch of clean) {
    const v = B32.indexOf(ch);
    if (v < 0) return null;
    n = (n << 5n) | BigInt(v);
  }
  const salt = Number(n >> 40n);
  const mask = (Number((n >> 12n) & 0xFFFFFFFn) ^ scramble(salt)) >>> 0;
  if (check12(salt, mask) !== Number(n & 0xFFFn)) return null;
  return CODE_ORDER.filter((id, i) => mask & (1 << i));
}

const saveModal = document.getElementById('saveModal');
const loadModal = document.getElementById('loadModal');
const openModal = (m, open) => m.classList.toggle('open', open);
[saveModal, loadModal].forEach(m => m.addEventListener('click', e => {
  if (e.target === m || e.target.closest('.mclose')) openModal(m, false);
}));
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { openModal(saveModal, false); openModal(loadModal, false); }
});

// SAVE PROGRESS
document.getElementById('saveBtn').onclick = () => {
  document.getElementById('saveCode').value = makeCode();
  document.getElementById('saveMsg').textContent = '';
  openModal(saveModal, true);
};
document.getElementById('copyCode').onclick = async () => {
  const box = document.getElementById('saveCode'), msg = document.getElementById('saveMsg');
  box.select();
  try { await navigator.clipboard.writeText(box.value); msg.textContent = 'Copied!'; }
  catch (err) { msg.textContent = 'Select the code and press Ctrl+C to copy it.'; }
};

// LOAD PROGRESS
document.getElementById('loadOpenBtn').onclick = () => {
  document.getElementById('loadMsg').textContent = '';
  openModal(loadModal, true);
  setTimeout(() => document.getElementById('loadCode').focus(), 50);
};
document.getElementById('loadBtn').onclick = () => {
  const box = document.getElementById('loadCode'), msg = document.getElementById('loadMsg');
  const ids = readCode(box.value);
  if (!ids) { msg.textContent = 'That code does not work. Check it for typos.'; return; }
  const fresh = ids.filter(id => !isUnlocked(id));
  // Loading a code replaces your progress with the progress in the code.
  unlocked = new Set(ids);
  try { localStorage.setItem(UNLOCK_KEY, JSON.stringify(ids)); } catch (err) {}
  refreshLocks();
  const on = targetGrid.querySelector('.target.on');
  if (on && on.classList.contains('locked')) targetGrid.firstElementChild.click();   // back to Default
  box.value = '';
  msg.textContent = 'Progress loaded!';
  if (fresh.length) { openModal(loadModal, false); showUnlocked(fresh, 'PROGRESS LOADED'); }
};
document.getElementById('loadCode').addEventListener('keydown', e => {
  if (e.key === 'Enter') document.getElementById('loadBtn').click();
});

// ---------- The surprise reveal ----------
function reveal() {
  document.getElementById('title').innerHTML =
    '<span class="w">SPAMTON</span> <span class="p">PICTURE</span> <span class="y">MORPH</span>';
  document.getElementById('reveal').classList.add('show');
  drawerTab.hidden = false;   // the target picker appears now too
  document.getElementById('pipis').classList.add('on');   // and Pipis
  refreshFinale();   // and the code box, if everything is already unlocked
  window.scrollTo({ top: 0, behavior: 'smooth' });

  // Type the message out one letter at a time, like an in-game text box.
  const msg = 'Draw something or upload an image, and it will change into a Spamton reference image.';
  const typed = document.getElementById('typed');
  const startAt = performance.now() + 700;   // short pause before typing
  (function type() {
    // letters shown = time passed / 28ms, so it never falls behind
    const i = Math.max(0, Math.min(msg.length, Math.floor((performance.now() - startAt) / 28)));
    typed.textContent = msg.slice(0, i);
    if (i < msg.length) setTimeout(type, 28);
  })();
}

// ---------- Start ----------
starterPicture();
showPaper();
setTool('brush');
updateColorUI();
setMode('draw');
// (Older versions autosaved your picture; that's gone now, so tidy it away.)
try { localStorage.removeItem('morphSave'); } catch (err) {}
// The pixel font may arrive a moment late; redraw the starter text once it has.
document.fonts.load('40px "Press Start 2P"').then(() => {
  if (!touched) { starterPicture(); showPaper(); }
});
