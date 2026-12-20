'use strict';

const MAX_HD_SIDE = 2400;

const CAPTURE_RATIOS = [
  { label: '9:16', ratio: [9, 16] },
  { label: '3:4', ratio: [3, 4] },
  { label: 'Full', ratio: null }
];

const ADJ_CONFIG = {
  brightness: { label: 'Brightness', min: -100, max: 100, step: 1, btnStep: 5, valId: 'valBrightness' },
  contrast: { label: 'Contrast', min: -100, max: 100, step: 1, btnStep: 5, valId: 'valContrast' },
  darkness: { label: 'Darkness', min: 0, max: 100, step: 1, btnStep: 5, valId: 'valDarkness' },
  sharpness: { label: 'Sharpness', min: 0, max: 10, step: 1, btnStep: 1, valId: 'valSharpness' }
};

const state = {
  pages: [],
  stream: null,
  currentImage: null,   // current full-res master (dataURL)
  hdImage: null,        // alias kept for full-res master
  rotation: 0,
  cropActive: false,
  preset: 'original',
  activeAdj: 'brightness',
  captureRatioIdx: 0,   // default 0 => 9:16
  // Normalized [0..1] corner coordinates relative to displayed (rotated) canvas
  corners: {
    tl: { x: 0.06, y: 0.06 },
    tr: { x: 0.94, y: 0.06 },
    br: { x: 0.94, y: 0.94 },
    bl: { x: 0.06, y: 0.94 }
  },
  adj: { brightness: 0, contrast: 0, darkness: 0, sharpness: 0 },
  detectInterval: null,
  flashOn: false,
  activeDrag: null,
  _basePixels: null,
  _baseW: 0,
  _baseH: 0,
  _cachedBg: null,
  _cachedBgW: 0,
  _cachedBgH: 0,
  _rafPending: false,
  _sharpTimer: null,
  _renderToken: 0
};

const $ = id => document.getElementById(id);
const splash = $('splash'), app = $('app');
const screens = {
  home: $('screenHome'),
  camera: $('screenCamera'),
  edit: $('screenEdit'),
  pages: $('screenPages')
};
const cameraVideo = $('cameraVideo'), editCanvas = $('editCanvas'), canvasWrapper = $('canvasWrapper');
const cropOverlay = $('cropOverlay'), textLayer = $('textLayer'), cropLoupe = $('cropLoupe');
const detectRing = $('detectRing'), detectLabel = $('detectLabel');
const modalPerm = $('modalPermission'), modalProgress = $('modalProgress');
const progressCircle = $('progressCircle'), progressPct = $('progressPct'), progressLabel = $('progressLabel');
const pagesGrid = $('pagesGrid'), pageBadge = $('pageBadge'), pageCount = $('pageCount'), pdfReadyBanner = $('pdfReadyBanner');
const editTitle = $('editTitle'), chkCrystalClear = $('chkCrystalClear');

// SVG elements for crop
const cropSVG = $('cropSVG'), maskPoly = $('maskPoly'), cropBorder = $('cropBorder');
const maskBg = $('maskBg'), darkRect = $('darkRect');
const chEls = { tl: $('chTL'), tr: $('chTR'), br: $('chBR'), bl: $('chBL') };

// Splash
setTimeout(() => {
  splash.classList.add('fade-out');
  setTimeout(() => {
    splash.classList.add('hidden');
    app.classList.remove('hidden');
  }, 500);
  if ('serviceWorker' in navigator && (location.protocol === 'http:' || location.protocol === 'https:')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}, 2200);

function showScreen(n) {
  Object.values(screens).forEach(s => s.classList.remove('active'));
  screens[n].classList.add('active');
}

function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  $('toastContainer').appendChild(el);
  setTimeout(() => el.remove(), 2800);
}

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

// THEME
$('btnThemeToggle').addEventListener('click', () => {
  const root = document.documentElement;
  if (root.getAttribute('data-theme') === 'dark') {
    root.removeAttribute('data-theme');
    $('btnThemeToggle').textContent = '🌙';
  } else {
    root.setAttribute('data-theme', 'dark');
    $('btnThemeToggle').textContent = '☀️';
  }
});

// HOME
$('btnCamera').addEventListener('click', () => modalPerm.classList.remove('hidden'));
$('btnGallery').addEventListener('click', () => $('galleryInput').click());
pdfReadyBanner.addEventListener('click', () => { renderPagesGrid(); showScreen('pages'); });

async function normalizeImageSize(dataURL, maxSide = MAX_HD_SIDE) {
  const img = await loadImg(dataURL);
  const w = img.naturalWidth, h = img.naturalHeight;
  if (Math.max(w, h) <= maxSide) return dataURL;
  const sc = maxSide / Math.max(w, h);
  const c = document.createElement('canvas');
  c.width = Math.round(w * sc);
  c.height = Math.round(h * sc);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.95);
}

function readFileAsDataURL(file) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = ev => res(ev.target.result);
    r.onerror = rej;
    r.readAsDataURL(file);
  });
}

$('galleryInput').addEventListener('change', async e => {
  const files = [...e.target.files];
  if (!files.length) return;
  e.target.value = '';
  const rawResults = await Promise.all(files.map(readFileAsDataURL));
  const results = await Promise.all(rawResults.map(d => normalizeImageSize(d)));
  toast(`${results.length} image(s) loaded`, 'success');
  if (results.length === 1) {
    showScreen('edit');
    await loadIntoEditor(results[0], { autoStartCrop: true });
  } else {
    results.forEach(d => state.pages.push({ dataURL: d }));
    updatePageBadge();
    renderPagesGrid();
    showScreen('pages');
  }
});

$('cameraFallbackInput').addEventListener('change', async e => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  const raw = await readFileAsDataURL(file);
  const normalized = await normalizeImageSize(raw);
  showScreen('edit');
  await loadIntoEditor(normalized, { autoStartCrop: true });
});

// PERMISSION
$('btnPermAllow').addEventListener('click', async () => {
  modalPerm.classList.add('hidden');
  await startCamera();
});
$('btnPermDeny').addEventListener('click', () => {
  modalPerm.classList.add('hidden');
  toast('Camera access denied', 'error');
});

// CAMERA
function updateViewfinderFrame() {
  const wrap = $('viewfinderWrap');
  const frame = $('vfFrame');
  if (!wrap || !frame) return;
  const ww = Math.max(120, wrap.clientWidth - 16);
  const wh = Math.max(160, wrap.clientHeight - 16);
  const spec = CAPTURE_RATIOS[state.captureRatioIdx] || CAPTURE_RATIOS[0];
  $('btnCamRatio').textContent = spec.label;
  if (!spec.ratio) {
    frame.style.width = ww + 'px';
    frame.style.height = wh + 'px';
    return;
  }
  const target = spec.ratio[0] / spec.ratio[1];
  let w = ww;
  let h = w / target;
  if (h > wh) {
    h = wh;
    w = h * target;
  }
  frame.style.width = Math.round(w) + 'px';
  frame.style.height = Math.round(h) + 'px';
}

$('btnCamRatio').addEventListener('click', () => {
  state.captureRatioIdx = (state.captureRatioIdx + 1) % CAPTURE_RATIOS.length;
  updateViewfinderFrame();
  toast(`Capture ratio: ${CAPTURE_RATIOS[state.captureRatioIdx].label}`);
});

async function startCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    toast('Opening native camera…');
    $('cameraFallbackInput').click();
    return;
  }
  try {
    state.stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        aspectRatio: { ideal: 9 / 16 },
        width: { ideal: 2160 },
        height: { ideal: 3840 }
      },
      audio: false
    });
    const track = state.stream.getVideoTracks()[0];
    if (track?.getCapabilities?.()?.focusMode?.includes?.('continuous')) {
      track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
    }
    cameraVideo.srcObject = state.stream;
    await cameraVideo.play();
    showScreen('camera');
    updateViewfinderFrame();
    startDetection();
  } catch (err) {
    if (err.name === 'NotFoundError' || err.name === 'NotSupportedError' || err.name === 'SecurityError') {
      toast('Using native camera fallback…');
      $('cameraFallbackInput').click();
    } else {
      toast('Camera: ' + err.message, 'error');
    }
  }
}

function stopCamera() {
  if (state.stream) {
    state.stream.getTracks().forEach(t => t.stop());
    state.stream = null;
  }
  state.flashOn = false;
  clearInterval(state.detectInterval);
  detectRing.classList.remove('found');
}

function startDetection() {
  let t = 0;
  detectRing.classList.remove('found');
  detectLabel.textContent = 'Searching for document…';
  clearInterval(state.detectInterval);
  state.detectInterval = setInterval(() => {
    t++;
    if (t > 6) {
      detectRing.classList.add('found');
      detectLabel.textContent = '✓ Document ready – tap to capture';
    } else {
      detectLabel.textContent = 'Point camera at document…';
    }
  }, 350);
}

$('btnCapture').addEventListener('click', async () => {
  const v = cameraVideo;
  if (!v.videoWidth || !v.videoHeight) {
    toast('Camera not ready', 'error');
    return;
  }
  const vw = v.videoWidth, vh = v.videoHeight;
  const spec = CAPTURE_RATIOS[state.captureRatioIdx] || CAPTURE_RATIOS[0];
  let sx = 0, sy = 0, sw = vw, sh = vh;

  if (spec.ratio) {
    const targetRatio = spec.ratio[0] / spec.ratio[1];
    const srcRatio = vw / vh;
    if (srcRatio > targetRatio) {
      sh = vh;
      sw = Math.round(vh * targetRatio);
      sx = Math.round((vw - sw) / 2);
    } else {
      sw = vw;
      sh = Math.round(vw / targetRatio);
      sy = Math.round((vh - sh) / 2);
    }
  }

  const c = document.createElement('canvas');
  c.width = sw;
  c.height = sh;
  c.getContext('2d').drawImage(v, sx, sy, sw, sh, 0, 0, sw, sh);
  stopCamera();
  const captured = await normalizeImageSize(c.toDataURL('image/jpeg', 0.96));
  showScreen('edit');
  await loadIntoEditor(captured, { autoStartCrop: true });
});

$('btnCamClose').addEventListener('click', () => {
  stopCamera();
  showScreen('home');
});

$('btnFlash').addEventListener('click', () => {
  state.flashOn = !state.flashOn;
  const tr = state.stream?.getVideoTracks()[0];
  if (tr?.getCapabilities?.()?.torch) {
    tr.applyConstraints({ advanced: [{ torch: state.flashOn }] }).catch(() => {});
    toast(state.flashOn ? 'Flash ON' : 'Flash OFF');
  } else {
    state.flashOn = false;
    toast('Torch not supported on this camera');
  }
});

// TABS & CROP BUTTON SYNC
const MANUAL_CROP_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 2 6 8 2 8"/><polyline points="18 22 18 16 22 16"/><path d="M2 8h14a2 2 0 0 1 2 2v10"/><path d="M22 16H8a2 2 0 0 1-2-2V2"/></svg> Manual Crop';
const CANCEL_CROP_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg> Cancel Crop';

function setCropToggleLabel(active) {
  $('btnCropToggle').innerHTML = active ? CANCEL_CROP_ICON : MANUAL_CROP_ICON;
}

function setActiveTab(tabName, skipRender = false) {
  document.querySelectorAll('.tab-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });
  document.querySelectorAll('.tool-panel').forEach(p => p.classList.remove('active'));
  const panel = $('panel' + tabName[0].toUpperCase() + tabName.slice(1));
  if (panel) panel.classList.add('active');

  if (tabName === 'crop') {
    editTitle.textContent = 'Crop Corners';
    if (!state.cropActive) {
      state.cropActive = true;
      setCropToggleLabel(true);
    }
    if (!skipRender && state.currentImage) {
      renderEdit().then(() => enableCrop(true));
    }
  } else if (tabName === 'text') {
    editTitle.textContent = 'Add Text';
    if (state.cropActive) hideCrop();
    if (!skipRender && state.currentImage) renderEdit();
  } else {
    editTitle.textContent = 'Adjust';
    if (state.cropActive) hideCrop();
    if (!skipRender && state.currentImage) renderEdit();
  }
}

document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => setActiveTab(btn.dataset.tab));
});

function updatePresetChips() {
  document.querySelectorAll('.preset-chips .chip').forEach(c => {
    c.classList.toggle('active', c.dataset.preset === state.preset);
  });
}

// EDITOR
async function loadIntoEditor(dataURL, { autoStartCrop = false } = {}) {
  state.currentImage = dataURL;
  state.hdImage = dataURL;
  state.rotation = 0;
  state.preset = 'original';
  state.activeAdj = 'brightness';
  state.adj = { brightness: 0, contrast: 0, darkness: 0, sharpness: 0 };
  state.cropActive = false;
  textLayer.innerHTML = '';
  syncAdjControls();
  updatePresetChips();
  hideCrop();

  if (autoStartCrop) {
    setActiveTab('crop', true);
    await renderEdit();
    state.corners = detectDocumentCornersFromCanvas(editCanvas);
    enableCrop(true);
    toast('Drag corners (1–4) to adjust, then tap Apply Crop', 'success');
  } else {
    setActiveTab('adjust', true);
    await renderEdit();
  }
}

function renderEdit() {
  const token = ++state._renderToken;
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      if (token !== state._renderToken) { resolve(); return; }
      let iw = img.naturalWidth, ih = img.naturalHeight;
      if (state.rotation % 180 !== 0) [iw, ih] = [ih, iw];
      const cs = getComputedStyle(canvasWrapper);
      const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
      const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
      const ww = Math.max(120, (canvasWrapper.clientWidth || 360) - padX);
      const wh = Math.max(120, (canvasWrapper.clientHeight || 400) - padY);
      const sc = Math.min(ww / iw, wh / ih, 1);

      editCanvas.width = Math.max(1, Math.round(iw * sc));
      editCanvas.height = Math.max(1, Math.round(ih * sc));
      editCanvas.style.filter = 'none';

      const ctx = editCanvas.getContext('2d', { willReadFrequently: true });
      ctx.save();
      ctx.translate(editCanvas.width / 2, editCanvas.height / 2);
      ctx.rotate(state.rotation * Math.PI / 180);
      ctx.scale(sc, sc);
      ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
      ctx.restore();

      state._basePixels = ctx.getImageData(0, 0, editCanvas.width, editCanvas.height);
      state._baseW = editCanvas.width;
      state._baseH = editCanvas.height;
      state._cachedBg = null;
      state._cachedBgW = 0;
      state._cachedBgH = 0;

      applyFilters(ctx, editCanvas.width, editCanvas.height, false);
      if (state.cropActive) positionOverlay();
      resolve();
    };
    img.onerror = () => resolve();
    img.src = state.currentImage;
  });
}

/* ── Unified Crystal-Clear + Adjustment Pixel Pipeline ─────────────
   Runs identically on editCanvas (preview) and HD canvas (export).
────────────────────────────────────────────────────────────────── */
function estimateBackgroundMap(srcCanvas) {
  const sw = srcCanvas.width, sh = srcCanvas.height;
  const maxDim = 150;
  const sc = Math.min(1, maxDim / Math.max(sw, sh));
  const bw = Math.max(8, Math.round(sw * sc));
  const bh = Math.max(8, Math.round(sh * sc));

  const small = document.createElement('canvas');
  small.width = bw;
  small.height = bh;
  const sctx = small.getContext('2d', { willReadFrequently: true });
  sctx.drawImage(srcCanvas, 0, 0, bw, bh);

  const imgData = sctx.getImageData(0, 0, bw, bh);
  const d = imgData.data;

  // 5x5 local max filter (estimates paper background ignoring dark text)
  const rad = 3;
  const maxBuf = new Uint8ClampedArray(d.length);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      let mr = 0, mg = 0, mb = 0;
      const y0 = Math.max(0, y - rad), y1 = Math.min(bh - 1, y + rad);
      const x0 = Math.max(0, x - rad), x1 = Math.min(bw - 1, x + rad);
      for (let yy = y0; yy <= y1; yy++) {
        for (let xx = x0; xx <= x1; xx++) {
          const idx = (yy * bw + xx) << 2;
          if (d[idx] > mr) mr = d[idx];
          if (d[idx + 1] > mg) mg = d[idx + 1];
          if (d[idx + 2] > mb) mb = d[idx + 2];
        }
      }
      const oi = (y * bw + x) << 2;
      maxBuf[oi] = mr;
      maxBuf[oi + 1] = mg;
      maxBuf[oi + 2] = mb;
      maxBuf[oi + 3] = 255;
    }
  }

  // Smooth 5x5 box blur over max map to prevent harsh edges
  const blurBuf = new Uint8ClampedArray(d.length);
  const bRad = 2;
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      let sr = 0, sg = 0, sb = 0, cnt = 0;
      const y0 = Math.max(0, y - bRad), y1 = Math.min(bh - 1, y + bRad);
      const x0 = Math.max(0, x - bRad), x1 = Math.min(bw - 1, x + bRad);
      for (let yy = y0; yy <= y1; yy++) {
        for (let xx = x0; xx <= x1; xx++) {
          const idx = (yy * bw + xx) << 2;
          sr += maxBuf[idx];
          sg += maxBuf[idx + 1];
          sb += maxBuf[idx + 2];
          cnt++;
        }
      }
      const oi = (y * bw + x) << 2;
      blurBuf[oi] = sr / cnt;
      blurBuf[oi + 1] = sg / cnt;
      blurBuf[oi + 2] = sb / cnt;
      blurBuf[oi + 3] = 255;
    }
  }

  imgData.data.set(blurBuf);
  sctx.putImageData(imgData, 0, 0);

  // Upscale background map smoothly using browser bilinear scaling
  const fullBg = document.createElement('canvas');
  fullBg.width = sw;
  fullBg.height = sh;
  fullBg.getContext('2d').drawImage(small, 0, 0, sw, sh);
  return fullBg.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sw, sh).data;
}

function processCanvasPixels(srcCanvas, baseImageData, adj, preset, skipSharpen, cachedBg = null) {
  const w = srcCanvas.width, h = srcCanvas.height;
  const out = new ImageData(new Uint8ClampedArray(baseImageData.data), w, h);
  const d = out.data;
  const len = d.length;

  let bg = cachedBg;
  if (!bg && (preset === 'crystal' || preset === 'magic' || preset === 'bw')) {
    // Draw baseImageData onto a temp canvas for accurate background estimation
    const tmp = document.createElement('canvas');
    tmp.width = w; tmp.height = h;
    tmp.getContext('2d').putImageData(baseImageData, 0, 0);
    bg = estimateBackgroundMap(tmp);
  }

  const brightOffset = (adj.brightness / 100) * 110;
  const contFactor = Math.pow((100 + adj.contrast) / 100, 1.35);
  const darkMul = 1 - adj.darkness / 100;

  let autoSharpen = 0;
  if (preset === 'crystal') autoSharpen = 0.42;
  else if (preset === 'magic') autoSharpen = 0.25;
  else if (preset === 'enhance') autoSharpen = 0.35;
  else if (preset === 'bw') autoSharpen = 0.3;

  for (let i = 0; i < len; i += 4) {
    let r = d[i], g = d[i + 1], b = d[i + 2];

    if (preset === 'crystal' && bg) {
      // Normalize uneven lighting & shadows against local paper white
      const br = Math.max(48, bg[i]);
      const bgc = Math.max(48, bg[i + 1]);
      const bb = Math.max(48, bg[i + 2]);
      const lumBg = 0.299 * br + 0.587 * bgc + 0.114 * bb;
      const lumScale = Math.min(2.6, 252 / lumBg);
      const rScale = Math.min(2.6, 252 / br);
      const gScale = Math.min(2.6, 252 / bgc);
      const bScale = Math.min(2.6, 252 / bb);

      // Blend channel white-balance (65%) + luminance preservation (35%) so ink stays vivid
      r = r * (0.65 * rScale + 0.35 * lumScale);
      g = g * (0.65 * gScale + 0.35 * lumScale);
      b = b * (0.65 * bScale + 0.35 * lumScale);

      // Crisp document S-curve & white-point snap
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum > 218) {
        const t = Math.min(1, (lum - 218) / 37);
        const boost = t * t;
        r = r + (255 - r) * boost;
        g = g + (255 - g) * boost;
        b = b + (255 - b) * boost;
      } else {
        // Gentle local contrast around mid-tones
        r = (r - 128) * 1.18 + 122;
        g = (g - 128) * 1.18 + 122;
        b = (b - 128) * 1.18 + 122;
      }
    } else if (preset === 'magic' && bg) {
      const lumBg = Math.max(50, 0.299 * bg[i] + 0.587 * bg[i + 1] + 0.114 * bg[i + 2]);
      const sc = Math.min(2.2, 248 / lumBg);
      r = r * (0.6 * sc + 0.4);
      g = g * (0.6 * sc + 0.4);
      b = b * (0.6 * sc + 0.4);
      // Saturation + contrast boost
      const avg = (r + g + b) / 3;
      r = avg + (r - avg) * 1.25;
      g = avg + (g - avg) * 1.25;
      b = avg + (b - avg) * 1.25;
      r = (r - 128) * 1.2 + 128;
      g = (g - 128) * 1.2 + 128;
      b = (b - 128) * 1.2 + 128;
    } else if (preset === 'grayscale') {
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      r = g = b = (l - 128) * 1.15 + 128;
    } else if (preset === 'bw' && bg) {
      const lumBg = Math.max(45, 0.299 * bg[i] + 0.587 * bg[i + 1] + 0.114 * bg[i + 2]);
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) * (250 / lumBg);
      // Smooth high-contrast document binarization curve
      let v;
      if (lum > 188) v = 255;
      else if (lum < 115) v = lum * 0.25;
      else v = ((lum - 115) / 73) * 225 + 30;
      r = g = b = v;
    } else if (preset === 'enhance') {
      r = (r - 128) * 1.18 + 132;
      g = (g - 128) * 1.18 + 132;
      b = (b - 128) * 1.18 + 132;
    }

    // Apply user sliders uniformly
    if (brightOffset !== 0) {
      r += brightOffset; g += brightOffset; b += brightOffset;
    }
    if (contFactor !== 1) {
      r = (r - 128) * contFactor + 128;
      g = (g - 128) * contFactor + 128;
      b = (b - 128) * contFactor + 128;
    }
    if (darkMul !== 1) {
      r *= darkMul; g *= darkMul; b *= darkMul;
    }

    d[i] = r;
    d[i + 1] = g;
    d[i + 2] = b;
  }

  const totalSharpen = Math.min(1.2, autoSharpen + adj.sharpness / 10);
  if (totalSharpen > 0 && !skipSharpen) {
    applySharpen(d, w, h, totalSharpen);
  }
  return out;
}

function applyFilters(ctx, w, h, skipSharpen) {
  if (!state._basePixels || state._baseW !== w || state._baseH !== h) return;
  const needsBg = state.preset === 'crystal' || state.preset === 'magic' || state.preset === 'bw';
  if (needsBg && (!state._cachedBg || state._cachedBgW !== w || state._cachedBgH !== h)) {
    const tmp = document.createElement('canvas');
    tmp.width = w; tmp.height = h;
    tmp.getContext('2d').putImageData(state._basePixels, 0, 0);
    state._cachedBg = estimateBackgroundMap(tmp);
    state._cachedBgW = w;
    state._cachedBgH = h;
  }
  const processed = processCanvasPixels(
    editCanvas,
    state._basePixels,
    state.adj,
    state.preset,
    skipSharpen,
    needsBg ? state._cachedBg : null
  );
  ctx.putImageData(processed, 0, 0);
}

function applySharpen(d, w, h, amt) {
  const k = [0, -1, 0, -1, 5, -1, 0, -1, 0];
  const cp = new Uint8ClampedArray(d);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      for (let c = 0; c < 3; c++) {
        let v = 0;
        for (let ky = -1; ky <= 1; ky++) {
          for (let kx = -1; kx <= 1; kx++) {
            v += cp[((y + ky) * w + (x + kx)) * 4 + c] * k[(ky + 1) * 3 + (kx + 1)];
          }
        }
        const i = (y * w + x) * 4 + c;
        d[i] = cp[i] + (v - cp[i]) * amt;
      }
    }
  }
}

function applyFiltersFast() {
  if (!state._basePixels) return;
  const ctx = editCanvas.getContext('2d', { willReadFrequently: true });
  applyFilters(ctx, state._baseW, state._baseH, true);
  clearTimeout(state._sharpTimer);
  if (state.adj.sharpness > 0 || state.preset === 'crystal' || state.preset === 'magic' || state.preset === 'enhance' || state.preset === 'bw') {
    state._sharpTimer = setTimeout(() => {
      if (!state._basePixels) return;
      const ctx2 = editCanvas.getContext('2d', { willReadFrequently: true });
      applyFilters(ctx2, state._baseW, state._baseH, false);
    }, 180);
  }
}

function syncAdjControls() {
  const key = state.activeAdj in ADJ_CONFIG ? state.activeAdj : 'brightness';
  const cfg = ADJ_CONFIG[key];
  const val = state.adj[key];

  Object.keys(ADJ_CONFIG).forEach(k => {
    $(ADJ_CONFIG[k].valId).textContent = state.adj[k];
  });
  document.querySelectorAll('.adj-mode-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.adj === key);
  });

  $('activeAdjLabel').textContent = cfg.label;
  $('activeAdjValue').textContent = val;

  const slider = $('slMasterAdj');
  slider.min = cfg.min;
  slider.max = cfg.max;
  slider.step = cfg.step;
  slider.value = val;
  const pct = ((val - cfg.min) / (cfg.max - cfg.min)) * 100;
  slider.style.setProperty('--vol-pct', pct.toFixed(1) + '%');
}

function scheduleFilterPaint() {
  if (!state._rafPending) {
    state._rafPending = true;
    requestAnimationFrame(() => {
      applyFiltersFast();
      state._rafPending = false;
    });
  }
}

document.querySelectorAll('.adj-mode-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    state.activeAdj = btn.dataset.adj;
    syncAdjControls();
  });
});

$('slMasterAdj').addEventListener('input', e => {
  const key = state.activeAdj;
  state.adj[key] = +e.target.value;
  syncAdjControls();
  scheduleFilterPaint();
});

function stepActiveAdj(dir) {
  const key = state.activeAdj;
  const cfg = ADJ_CONFIG[key];
  const next = clamp(state.adj[key] + dir * cfg.btnStep, cfg.min, cfg.max);
  if (next === state.adj[key]) return;
  state.adj[key] = next;
  syncAdjControls();
  applyFiltersFast();
}

$('btnAdjDec').addEventListener('click', () => stepActiveAdj(-1));
$('btnAdjInc').addEventListener('click', () => stepActiveAdj(1));

$('btnAdjReset').addEventListener('click', () => {
  const key = state.activeAdj;
  if (state.adj[key] !== 0) {
    state.adj[key] = 0;
  } else {
    state.adj = { brightness: 0, contrast: 0, darkness: 0, sharpness: 0 };
  }
  syncAdjControls();
  if (state._basePixels) {
    const ctx = editCanvas.getContext('2d', { willReadFrequently: true });
    applyFilters(ctx, state._baseW, state._baseH, false);
  }
});

window.applyPreset = function (name) {
  state.preset = name;
  state.adj = { brightness: 0, contrast: 0, darkness: 0, sharpness: 0 };
  syncAdjControls();
  updatePresetChips();
  if (state._basePixels) {
    const ctx = editCanvas.getContext('2d', { willReadFrequently: true });
    applyFilters(ctx, state._baseW, state._baseH, false);
  } else {
    renderEdit();
  }
};

// ROTATION (rotates image AND transforms normalized crop corners accurately)
$('btnRotate').addEventListener('click', () => {
  state.rotation = (state.rotation + 90) % 360;
  if (state.cropActive) {
    const rot90 = p => ({ x: 1 - p.y, y: p.x });
    const old = state.corners;
    state.corners = {
      tl: rot90(old.bl),
      tr: rot90(old.tl),
      br: rot90(old.tr),
      bl: rot90(old.br)
    };
  }
  renderEdit();
});

// ═══ SMART DOCUMENT CORNER AUTO-DETECTION ═══
function fitLineMedian(points, swapXY) {
  if (points.length < 3) return null;
  // Convert to (u, v) where line is v = m*u + c
  const pts = points.map(p => (swapXY ? { u: p.y, v: p.x } : { u: p.x, v: p.y }));
  pts.sort((a, b) => a.u - b.u);
  const slopes = [];
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      const du = pts[j].u - pts[i].u;
      if (Math.abs(du) > 0.05) slopes.push((pts[j].v - pts[i].v) / du);
    }
  }
  if (!slopes.length) return null;
  slopes.sort((a, b) => a - b);
  const m = slopes[Math.floor(slopes.length / 2)];
  const cs = pts.map(p => p.v - m * p.u).sort((a, b) => a - b);
  const c = cs[Math.floor(cs.length / 2)];
  // Return ax + by + d = 0
  return swapXY ? { a: 1, b: -m, d: -c } : { a: -m, b: 1, d: -c };
}

function intersectLines(L1, L2) {
  if (!L1 || !L2) return null;
  const det = L1.a * L2.b - L2.a * L1.b;
  if (Math.abs(det) < 1e-6) return null;
  return {
    x: (L1.b * L2.d - L2.b * L1.d) / det,
    y: (L2.a * L1.d - L1.a * L2.d) / det
  };
}

function isQuadValid(c) {
  const pts = [c.tl, c.tr, c.br, c.bl];
  for (const p of pts) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
    if (p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1) return false;
  }
  const cross = (a, b, d) => (b.x - a.x) * (d.y - a.y) - (b.y - a.y) * (d.x - a.x);
  const a1 = cross(c.tl, c.tr, c.br);
  const a2 = cross(c.tl, c.br, c.bl);
  const a3 = cross(c.tr, c.br, c.bl);
  const a4 = cross(c.tr, c.bl, c.tl);
  if (a1 <= 0 || a2 <= 0 || a3 <= 0 || a4 <= 0) return false;
  const area = 0.5 * (a1 + a2);
  return area > 0.04;
}

function detectDocumentCornersFromCanvas(canvas) {
  const fallback = {
    tl: { x: 0.06, y: 0.06 },
    tr: { x: 0.94, y: 0.06 },
    br: { x: 0.94, y: 0.94 },
    bl: { x: 0.06, y: 0.94 }
  };
  if (!canvas.width || !canvas.height) return fallback;

  const maxSide = 180;
  const sc = Math.min(1, maxSide / Math.max(canvas.width, canvas.height));
  const w = Math.max(32, Math.round(canvas.width * sc));
  const h = Math.max(32, Math.round(canvas.height * sc));
  const tmp = document.createElement('canvas');
  tmp.width = w; tmp.height = h;
  const tctx = tmp.getContext('2d', { willReadFrequently: true });
  tctx.drawImage(canvas, 0, 0, w, h);
  const d = tctx.getImageData(0, 0, w, h).data;

  // Grayscale + quick 3x3 box blur
  const gray = new Float32Array(w * h);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) {
    gray[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  }
  const smooth = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      let s = 0;
      for (let ky = -1; ky <= 1; ky++) {
        for (let kx = -1; kx <= 1; kx++) s += gray[(y + ky) * w + (x + kx)];
      }
      smooth[y * w + x] = s / 9;
    }
  }

  // Sobel edge magnitudes
  const grad = new Float32Array(w * h);
  let sumG = 0, cntG = 0;
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const gx = -smooth[(y - 1) * w + (x - 1)] + smooth[(y - 1) * w + (x + 1)]
        - 2 * smooth[y * w + (x - 1)] + 2 * smooth[y * w + (x + 1)]
        - smooth[(y + 1) * w + (x - 1)] + smooth[(y + 1) * w + (x + 1)];
      const gy = -smooth[(y - 1) * w + (x - 1)] - 2 * smooth[(y - 1) * w + x] - smooth[(y - 1) * w + (x + 1)]
        + smooth[(y + 1) * w + (x - 1)] + 2 * smooth[(y + 1) * w + x] + smooth[(y + 1) * w + (x + 1)];
      const g = Math.hypot(gx, gy);
      grad[y * w + x] = g;
      sumG += g;
      cntG++;
    }
  }
  const meanG = sumG / Math.max(1, cntG);
  const thresh = Math.max(28, meanG * 1.45);

  const topPts = [], botPts = [], leftPts = [], rightPts = [];
  const samples = 9;
  for (let s = 0; s < samples; s++) {
    const frac = 0.25 + (0.5 * s) / (samples - 1);
    const sx = Math.round(frac * w);
    const sy = Math.round(frac * h);

    // Top scan inward
    for (let y = 3; y < Math.floor(h * 0.44); y++) {
      if (grad[y * w + sx] > thresh) { topPts.push({ x: sx / w, y: y / h }); break; }
    }
    // Bottom scan inward
    for (let y = h - 4; y > Math.ceil(h * 0.56); y--) {
      if (grad[y * w + sx] > thresh) { botPts.push({ x: sx / w, y: y / h }); break; }
    }
    // Left scan inward
    for (let x = 3; x < Math.floor(w * 0.44); x++) {
      if (grad[sy * w + x] > thresh) { leftPts.push({ x: x / w, y: sy / h }); break; }
    }
    // Right scan inward
    for (let x = w - 4; x > Math.ceil(w * 0.56); x--) {
      if (grad[sy * w + x] > thresh) { rightPts.push({ x: x / w, y: sy / h }); break; }
    }
  }

  const lTop = fitLineMedian(topPts, false);
  const lBot = fitLineMedian(botPts, false);
  const lLeft = fitLineMedian(leftPts, true);
  const lRight = fitLineMedian(rightPts, true);

  if (!lTop || !lBot || !lLeft || !lRight) return fallback;

  const candidate = {
    tl: intersectLines(lTop, lLeft),
    tr: intersectLines(lTop, lRight),
    br: intersectLines(lBot, lRight),
    bl: intersectLines(lBot, lLeft)
  };
  if (!isQuadValid(candidate)) return fallback;

  // Check area >= 15% of image so tiny inner text boxes aren't mistaken for page border
  const area = 0.5 * (
    ((candidate.tr.x - candidate.tl.x) * (candidate.br.y - candidate.tl.y) - (candidate.tr.y - candidate.tl.y) * (candidate.br.x - candidate.tl.x)) +
    ((candidate.br.x - candidate.tl.x) * (candidate.bl.y - candidate.tl.y) - (candidate.br.y - candidate.tl.y) * (candidate.bl.x - candidate.tl.x))
  );
  return area >= 0.15 ? candidate : fallback;
}

// ═══ 4-CORNER PERSPECTIVE CROP ═══
function canvasRectInWrapper() {
  const wr = canvasWrapper.getBoundingClientRect();
  const cr = editCanvas.getBoundingClientRect();
  return {
    left: cr.left - wr.left,
    top: cr.top - wr.top,
    width: cr.width,
    height: cr.height
  };
}

function positionOverlay() {
  const r = canvasRectInWrapper();
  if (!r.width || !r.height) return;
  cropOverlay.style.left = r.left + 'px';
  cropOverlay.style.top = r.top + 'px';
  cropOverlay.style.width = r.width + 'px';
  cropOverlay.style.height = r.height + 'px';
  cropOverlay.classList.remove('hidden');

  const W = r.width, H = r.height;
  cropSVG.setAttribute('viewBox', `0 0 ${W} ${H}`);
  cropSVG.setAttribute('width', W);
  cropSVG.setAttribute('height', H);
  maskBg.setAttribute('width', W);
  maskBg.setAttribute('height', H);
  darkRect.setAttribute('width', W);
  darkRect.setAttribute('height', H);
  refreshCropSVG();
}

function getPixelCorners() {
  const W = cropOverlay.clientWidth || editCanvas.clientWidth;
  const H = cropOverlay.clientHeight || editCanvas.clientHeight;
  return {
    tl: { x: state.corners.tl.x * W, y: state.corners.tl.y * H },
    tr: { x: state.corners.tr.x * W, y: state.corners.tr.y * H },
    br: { x: state.corners.br.x * W, y: state.corners.br.y * H },
    bl: { x: state.corners.bl.x * W, y: state.corners.bl.y * H }
  };
}

function refreshCropSVG() {
  const { tl, tr, br, bl } = getPixelCorners();
  const pts = `${tl.x},${tl.y} ${tr.x},${tr.y} ${br.x},${br.y} ${bl.x},${bl.y}`;
  maskPoly.setAttribute('points', pts);
  cropBorder.setAttribute('points', pts);

  // Rule-of-thirds guide lines
  const mixT = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const tl1 = mixT(tl, tr, 1 / 3), tl2 = mixT(tl, tr, 2 / 3);
  const bl1 = mixT(bl, br, 1 / 3), bl2 = mixT(bl, br, 2 / 3);
  const lt1 = mixT(tl, bl, 1 / 3), lt2 = mixT(tl, bl, 2 / 3);
  const rt1 = mixT(tr, br, 1 / 3), rt2 = mixT(tr, br, 2 / 3);
  const setLine = (id, x1, y1, x2, y2) => {
    const l = $(id);
    l.setAttribute('x1', x1); l.setAttribute('y1', y1);
    l.setAttribute('x2', x2); l.setAttribute('y2', y2);
  };
  setLine('g1', tl1.x, tl1.y, bl1.x, bl1.y);
  setLine('g2', tl2.x, tl2.y, bl2.x, bl2.y);
  setLine('g3', lt1.x, lt1.y, rt1.x, rt1.y);
  setLine('g4', lt2.x, lt2.y, rt2.x, rt2.y);

  const setHandle = (el, p) => el.setAttribute('transform', `translate(${p.x},${p.y})`);
  setHandle(chEls.tl, tl);
  setHandle(chEls.tr, tr);
  setHandle(chEls.br, br);
  setHandle(chEls.bl, bl);
}

function enableCrop(keepExistingCorners = false) {
  state.cropActive = true;
  if (!keepExistingCorners) {
    if (!isQuadValid(state.corners)) {
      state.corners = detectDocumentCornersFromCanvas(editCanvas);
    }
  }
  positionOverlay();
  setCropToggleLabel(true);
}

function hideCrop() {
  cropOverlay.classList.add('hidden');
  cropLoupe.classList.add('hidden');
  state.cropActive = false;
  setCropToggleLabel(false);
}

window.addEventListener('resize', () => {
  if (screens.camera.classList.contains('active')) {
    updateViewfinderFrame();
  }
  if (screens.edit.classList.contains('active') && state.currentImage) {
    renderEdit();
  }
});

$('btnCropToggle').addEventListener('click', () => {
  if (state.cropActive) {
    hideCrop();
    toast('Crop cancelled');
  } else {
    state.corners = detectDocumentCornersFromCanvas(editCanvas);
    enableCrop(true);
    toast('Drag corners (1–4) to adjust');
  }
});

$('btnAutoCrop').addEventListener('click', () => {
  state.corners = detectDocumentCornersFromCanvas(editCanvas);
  enableCrop(true);
  toast('Document edges detected – drag corners to refine', 'success');
});

$('btnFullPage').addEventListener('click', () => {
  state.corners = {
    tl: { x: 0, y: 0 },
    tr: { x: 1, y: 0 },
    br: { x: 1, y: 1 },
    bl: { x: 0, y: 1 }
  };
  enableCrop(true);
  toast('Full page selected – drag any corner freely', 'success');
});

function updateLoupe(nx, ny) {
  if (!editCanvas.width || !editCanvas.height) return;
  cropLoupe.classList.remove('hidden');
  // Flip loupe left/right so finger never covers it
  cropLoupe.classList.toggle('right', nx < 0.45 && ny < 0.45);

  const lctx = cropLoupe.getContext('2d');
  const lw = cropLoupe.width, lh = cropLoupe.height;
  const ew = editCanvas.width, eh = editCanvas.height;
  const cx = nx * ew, cy = ny * eh;
  const zoom = 2.6;
  const sampleW = lw / zoom, sampleH = lh / zoom;

  const sx0 = cx - sampleW / 2, sy0 = cy - sampleH / 2;
  const sx1 = sx0 + sampleW, sy1 = sy0 + sampleH;

  // Clamp source rect inside editCanvas bounds (prevents iOS/Safari out-of-bounds drawImage issues)
  const csx = Math.max(0, sx0), csy = Math.max(0, sy0);
  const cex = Math.min(ew, sx1), cey = Math.min(eh, sy1);
  const csw = cex - csx, csh = cey - csy;

  lctx.clearRect(0, 0, lw, lh);
  lctx.fillStyle = '#0b0b1a';
  lctx.fillRect(0, 0, lw, lh);

  if (csw > 0 && csh > 0) {
    const dx = (csx - sx0) * zoom;
    const dy = (csy - sy0) * zoom;
    lctx.drawImage(editCanvas, csx, csy, csw, csh, dx, dy, csw * zoom, csh * zoom);
  }

  // Crosshair
  lctx.strokeStyle = '#00D4FF';
  lctx.lineWidth = 1.5;
  lctx.beginPath();
  lctx.moveTo(lw / 2 - 14, lh / 2); lctx.lineTo(lw / 2 + 14, lh / 2);
  lctx.moveTo(lw / 2, lh / 2 - 14); lctx.lineTo(lw / 2, lh / 2 + 14);
  lctx.stroke();
}

// Corner dragging (free 4-corner adjustment)
Object.values(chEls).forEach(el => {
  const cKey = el.dataset.c;
  el.addEventListener('pointerdown', e => {
    e.preventDefault();
    e.stopPropagation();
    el.setPointerCapture(e.pointerId);
    el.classList.add('active');
    state.activeDrag = cKey;
    const p = state.corners[cKey];
    updateLoupe(p.x, p.y);
  });
  el.addEventListener('pointermove', e => {
    if (state.activeDrag !== cKey) return;
    e.preventDefault();
    const wr = cropOverlay.getBoundingClientRect();
    const W = wr.width || 1, H = wr.height || 1;
    const nx = clamp((e.clientX - wr.left) / W, 0, 1);
    const ny = clamp((e.clientY - wr.top) / H, 0, 1);
    state.corners[cKey] = { x: nx, y: ny };
    refreshCropSVG();
    updateLoupe(nx, ny);
  });
  const endDrag = () => {
    el.classList.remove('active');
    state.activeDrag = null;
    cropLoupe.classList.add('hidden');
  };
  el.addEventListener('pointerup', endDrag);
  el.addEventListener('pointercancel', endDrag);
});

// Perspective warp helpers
function gaussSolve(M, b) {
  const n = b.length;
  const A = M.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let mx = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[mx][c])) mx = r;
    [A[c], A[mx]] = [A[mx], A[c]];
    if (Math.abs(A[c][c]) < 1e-12) return null;
    for (let r = c + 1; r < n; r++) {
      const f = A[r][c] / A[c][c];
      for (let j = c; j <= n; j++) A[r][j] -= f * A[c][j];
    }
  }
  const x = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    x[i] = A[i][n] / A[i][i];
    for (let j = i + 1; j < n; j++) x[i] -= A[i][j] * x[j] / A[i][i];
  }
  return x;
}

function computeH(dst, src) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [xs, ys] = [src[i].x, src[i].y];
    const [xd, yd] = [dst[i].x, dst[i].y];
    A.push([xd, yd, 1, 0, 0, 0, -xd * xs, -yd * xs]);
    b.push(xs);
    A.push([0, 0, 0, xd, yd, 1, -xd * ys, -yd * ys]);
    b.push(ys);
  }
  const h = gaussSolve(A, b);
  return h ? [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], 1]] : null;
}

function dist(a, b) {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function warpPerspective(srcCanvas, normCorners) {
  const sw = srcCanvas.width, sh = srcCanvas.height;
  const sc = {
    tl: { x: normCorners.tl.x * sw, y: normCorners.tl.y * sh },
    tr: { x: normCorners.tr.x * sw, y: normCorners.tr.y * sh },
    br: { x: normCorners.br.x * sw, y: normCorners.br.y * sh },
    bl: { x: normCorners.bl.x * sw, y: normCorners.bl.y * sh }
  };
  let outW = Math.round(Math.max(dist(sc.tl, sc.tr), dist(sc.bl, sc.br)));
  let outH = Math.round(Math.max(dist(sc.tl, sc.bl), dist(sc.tr, sc.br)));
  if (outW < 10 || outH < 10) return null;

  // Keep output within MAX_HD_SIDE while preserving exact aspect ratio
  if (Math.max(outW, outH) > MAX_HD_SIDE) {
    const cap = MAX_HD_SIDE / Math.max(outW, outH);
    outW = Math.round(outW * cap);
    outH = Math.round(outH * cap);
  }

  const dst = [{ x: 0, y: 0 }, { x: outW, y: 0 }, { x: outW, y: outH }, { x: 0, y: outH }];
  const H = computeH(dst, [sc.tl, sc.tr, sc.br, sc.bl]);
  if (!H) return null;

  const sData = srcCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sw, sh).data;
  const out = document.createElement('canvas');
  out.width = outW;
  out.height = outH;
  const oCtx = out.getContext('2d', { willReadFrequently: true });
  const oImg = oCtx.createImageData(outW, outH);
  const od = oImg.data;

  const h00 = H[0][0], h01 = H[0][1], h02 = H[0][2];
  const h10 = H[1][0], h11 = H[1][1], h12 = H[1][2];
  const h20 = H[2][0], h21 = H[2][1], h22 = H[2][2];

  for (let dy = 0; dy < outH; dy++) {
    for (let dx = 0; dx < outW; dx++) {
      const ww = h20 * dx + h21 * dy + h22;
      const fx = (h00 * dx + h01 * dy + h02) / ww;
      const fy = (h10 * dx + h11 * dy + h12) / ww;
      if (fx >= 0 && fx < sw && fy >= 0 && fy < sh) {
        const x0 = fx | 0, y0 = fy | 0;
        const x1 = x0 + 1 >= sw ? x0 : x0 + 1;
        const y1 = y0 + 1 >= sh ? y0 : y0 + 1;
        const dxf = fx - x0, dyf = fy - y0;
        const i00 = (y0 * sw + x0) << 2;
        const i10 = (y0 * sw + x1) << 2;
        const i01 = (y1 * sw + x0) << 2;
        const i11 = (y1 * sw + x1) << 2;
        const w00 = (1 - dxf) * (1 - dyf), w10 = dxf * (1 - dyf);
        const w01 = (1 - dxf) * dyf, w11 = dxf * dyf;
        const di = (dy * outW + dx) << 2;
        od[di] = sData[i00] * w00 + sData[i10] * w10 + sData[i01] * w01 + sData[i11] * w11;
        od[di + 1] = sData[i00 + 1] * w00 + sData[i10 + 1] * w10 + sData[i01 + 1] * w01 + sData[i11 + 1] * w11;
        od[di + 2] = sData[i00 + 2] * w00 + sData[i10 + 2] * w10 + sData[i01 + 2] * w01 + sData[i11 + 2] * w11;
        od[di + 3] = 255;
      }
    }
  }
  oCtx.putImageData(oImg, 0, 0);
  return out;
}

// Build a full-res rotated canvas matching the display orientation
async function buildFullResRotatedCanvas(dataURL, rotation) {
  const fullImg = await loadImg(dataURL);
  let fw = fullImg.naturalWidth, fh = fullImg.naturalHeight;
  if (rotation % 180 !== 0) [fw, fh] = [fh, fw];
  const fc = document.createElement('canvas');
  fc.width = fw;
  fc.height = fh;
  const fctx = fc.getContext('2d', { willReadFrequently: true });
  fctx.save();
  fctx.translate(fw / 2, fh / 2);
  fctx.rotate(rotation * Math.PI / 180);
  fctx.drawImage(fullImg, -fullImg.naturalWidth / 2, -fullImg.naturalHeight / 2);
  fctx.restore();
  return fc;
}

async function applyCurrentCrop() {
  if (!state.cropActive) {
    setActiveTab('crop');
    toast('Adjust corners (1–4), then tap Apply Crop');
    return;
  }
  if (!isQuadValid(state.corners)) {
    toast('Invalid corners – keep 1-2-3-4 clockwise without crossing', 'error');
    return;
  }
  toast('Creating crystal clear document…');
  await tick();

  const fc = await buildFullResRotatedCanvas(state.hdImage, state.rotation);
  const warped = warpPerspective(fc, state.corners);
  if (!warped) {
    toast('Crop failed – check corners', 'error');
    return;
  }

  // Store clean HD perspective-corrected master (non-destructive)
  const hdURL = warped.toDataURL('image/jpeg', 0.96);
  state.hdImage = hdURL;
  state.currentImage = hdURL;
  state.rotation = 0;

  if (chkCrystalClear && chkCrystalClear.checked) {
    state.preset = 'crystal';
    state.adj = { brightness: 0, contrast: 0, darkness: 0, sharpness: 0 };
    syncAdjControls();
    updatePresetChips();
  }

  hideCrop();
  await renderEdit();
  setActiveTab('adjust');
  toast(state.preset === 'crystal' ? 'Crystal Clear document ready!' : 'Perspective crop applied!', 'success');
}

$('btnApplyCrop').addEventListener('click', applyCurrentCrop);

// TEXT
$('btnAddText').addEventListener('click', () => {
  const txt = $('textInput').value.trim();
  if (!txt) { toast('Enter text first'); return; }
  addTextItem(
    txt,
    $('colorText').value,
    $('chkTransparent').checked ? 'transparent' : $('colorTextBg').value,
    $('fontSize').value,
    $('fontFamily').value,
    $('colorTextShadow').value
  );
  $('textInput').value = '';
  toast('Text placed – drag to move, double-tap removes');
});

function addTextItem(txt, color, bg, size, font, shadowColor) {
  const el = document.createElement('div');
  el.className = 'draggable-text';
  el.textContent = txt;
  Object.assign(el.style, {
    position: 'absolute',
    color,
    background: bg,
    fontSize: size + 'px',
    fontFamily: font,
    padding: bg === 'transparent' ? '0' : '4px 10px',
    borderRadius: '6px',
    cursor: 'move',
    userSelect: 'none',
    pointerEvents: 'all',
    maxWidth: '80%',
    wordBreak: 'break-word',
    border: '1px dashed rgba(255,255,255,.5)',
    zIndex: 10,
    textShadow: `1px 1px 3px ${shadowColor}`
  });
  el.dataset.shadowColor = shadowColor;
  textLayer.style.pointerEvents = 'all';
  textLayer.appendChild(el);
  const cwr = canvasWrapper.getBoundingClientRect();
  const cR = editCanvas.getBoundingClientRect();
  const elW = el.offsetWidth, elH = el.offsetHeight;
  el.style.left = ((cR.left - cwr.left) + cR.width / 2 - elW / 2) + 'px';
  el.style.top = ((cR.top - cwr.top) + cR.height * 0.9 - elH) + 'px';
  makeDraggable(el);
  el.addEventListener('dblclick', () => el.remove());
}

function makeDraggable(el) {
  let sx = 0, sy = 0, ox = 0, oy = 0;
  el.addEventListener('pointerdown', e => {
    e.stopPropagation();
    el.setPointerCapture(e.pointerId);
    sx = e.clientX; sy = e.clientY;
    const r = el.getBoundingClientRect(), wr = canvasWrapper.getBoundingClientRect();
    ox = r.left - wr.left; oy = r.top - wr.top;
  });
  el.addEventListener('pointermove', e => {
    if (el.hasPointerCapture(e.pointerId)) {
      el.style.left = (ox + (e.clientX - sx)) + 'px';
      el.style.top = (oy + (e.clientY - sy)) + 'px';
    }
  });
}

// Bake full-resolution rotation, filters, preset, and text overlays for PDF/Page export
async function renderFinalHDPageDataURL(mimeType = 'image/jpeg', quality = 0.95) {
  const fc = await buildFullResRotatedCanvas(state.hdImage, state.rotation);
  const fctx = fc.getContext('2d', { willReadFrequently: true });

  const hasFilter =
    state.preset !== 'original' ||
    state.adj.brightness !== 0 ||
    state.adj.contrast !== 0 ||
    state.adj.darkness !== 0 ||
    state.adj.sharpness !== 0;

  if (hasFilter) {
    const baseHD = fctx.getImageData(0, 0, fc.width, fc.height);
    const processed = processCanvasPixels(fc, baseHD, state.adj, state.preset, false);
    fctx.putImageData(processed, 0, 0);
  }

  if (textLayer.children.length > 0) {
    const scX = fc.width / (editCanvas.clientWidth || editCanvas.width);
    const scY = fc.height / (editCanvas.clientHeight || editCanvas.height);
    const wr = editCanvas.getBoundingClientRect();
    [...textLayer.children].forEach(el => {
      const er = el.getBoundingClientRect();
      const x = (er.left - wr.left) * scX;
      const y = (er.top - wr.top) * scY;
      const fs = parseFloat(el.style.fontSize) * scX;
      fctx.font = `bold ${fs}px ${el.style.fontFamily}`;
      fctx.textBaseline = 'top';
      if (el.style.background && el.style.background !== 'transparent') {
        fctx.fillStyle = el.style.background;
        fctx.fillRect(x, y, el.offsetWidth * scX, el.offsetHeight * scY);
      }
      if (el.dataset.shadowColor) {
        fctx.shadowColor = el.dataset.shadowColor;
        fctx.shadowBlur = 3 * scX;
        fctx.shadowOffsetX = 1 * scX;
        fctx.shadowOffsetY = 1 * scX;
      }
      fctx.fillStyle = el.style.color;
      fctx.fillText(el.textContent, x + 4 * scX, y + 4 * scY);
      fctx.shadowColor = 'transparent';
    });
  }

  return fc.toDataURL(mimeType, quality);
}

async function addCurrentPageToDoc(navigateHome = true) {
  const pageURL = await renderFinalHDPageDataURL();
  state.pages.push({ dataURL: pageURL });
  updatePageBadge();
  renderPagesGrid();
  pdfReadyBanner.classList.remove('hidden');
  toast('Page added in HD!', 'success');
  if (navigateHome) {
    hideCrop();
    showScreen('home');
  }
}

$('btnAddToDoc').addEventListener('click', () => addCurrentPageToDoc(true));

$('btnEditBack').addEventListener('click', () => {
  hideCrop();
  showScreen('home');
});

$('btnMakeFile').addEventListener('click', async () => {
  await addCurrentPageToDoc(false);
  await generatePDF();
});

// ═══ UNIVERSAL SAVE (WEB + ANDROID APK / WEBVIEW / CAPACITOR / CORDOVA) ═══
const modalSaveOptions = $('modalSaveOptions');
const modalSaveReady = $('modalSaveReady');
let pendingSavePayload = null;

function makeTimestampName(prefix, ext) {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${prefix}_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${ext}`;
}

function isAndroidWebView() {
  return /; wv\)|Android.*Version\/\d+\.\d+/i.test(navigator.userAgent || '') ||
    Boolean(window.Android || window.AndroidInterface || window.Capacitor || window.cordova || window.ReactNativeWebView || window.flutter_inappwebview);
}

function blobToDataURL(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = rej;
    r.readAsDataURL(blob);
  });
}

function dataURLToBlob(dataURL) {
  const [head, body] = dataURL.split(',');
  const mime = (head.match(/data:([^;]+)/) || [])[1] || 'application/octet-stream';
  const bin = atob(body);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

function triggerAnchorDownload(href, filename) {
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => a.remove(), 400);
}

async function tryNativeAPKSave(base64Data, dataURL, blob, filename, mimeType) {
  // 1. Capacitor Android/iOS APK
  const cap = window.Capacitor;
  if (cap?.isNativePlatform?.() && cap.Plugins?.Filesystem) {
    try {
      const { Filesystem, Share } = cap.Plugins;
      const saved = await Filesystem.writeFile({
        path: `DocScanPro/${filename}`,
        data: base64Data,
        directory: 'DOCUMENTS',
        recursive: true
      });
      toast(`Saved to Documents/DocScanPro/${filename}`, 'success');
      if (Share?.share && saved?.uri) {
        await Share.share({ title: filename, url: saved.uri }).catch(() => {});
      }
      return true;
    } catch (e) {
      // Fallback to cache + Share sheet on scoped storage devices
      if (cap.Plugins?.Share) {
        try {
          const savedCache = await cap.Plugins.Filesystem.writeFile({
            path: filename,
            data: base64Data,
            directory: 'CACHE'
          });
          await cap.Plugins.Share.share({ title: filename, url: savedCache.uri });
          return true;
        } catch (_) {}
      }
    }
  }

  // 2. Cordova APK
  if (window.cordova?.file && window.resolveLocalFileSystemURL) {
    const dir = window.cordova.file.externalRootDirectory
      ? window.cordova.file.externalRootDirectory + 'Download/'
      : (window.cordova.file.externalDataDirectory || window.cordova.file.dataDirectory);
    if (dir) {
      const ok = await new Promise(resolve => {
        window.resolveLocalFileSystemURL(dir, dirEntry => {
          dirEntry.getFile(filename, { create: true, exclusive: false }, fileEntry => {
            fileEntry.createWriter(writer => {
              writer.onwriteend = () => resolve(true);
              writer.onerror = () => resolve(false);
              writer.write(blob);
            }, () => resolve(false));
          }, () => resolve(false));
        }, () => resolve(false));
      });
      if (ok) {
        toast(`Saved ${filename} to Downloads`, 'success');
        return true;
      }
    }
  }

  // 3. Custom Android WebView JavascriptInterface bridges
  const androidBridge = window.Android || window.AndroidInterface;
  if (androidBridge) {
    if (typeof androidBridge.saveFile === 'function') {
      androidBridge.saveFile(base64Data, filename, mimeType);
      toast(`Saved ${filename}`, 'success');
      return true;
    }
    if (typeof androidBridge.downloadBase64 === 'function') {
      androidBridge.downloadBase64(dataURL, filename, mimeType);
      toast(`Saved ${filename}`, 'success');
      return true;
    }
  }

  // 4. React Native WebView / Flutter InAppWebView APK wrappers
  if (window.ReactNativeWebView?.postMessage) {
    window.ReactNativeWebView.postMessage(JSON.stringify({
      type: 'SAVE_FILE',
      filename,
      mimeType,
      base64: base64Data,
      dataURL
    }));
    toast(`Sent ${filename} to app`, 'success');
    return true;
  }
  if (window.flutter_inappwebview?.callHandler) {
    try {
      await window.flutter_inappwebview.callHandler('saveFile', { filename, mimeType, base64: base64Data, dataURL });
      toast(`Saved ${filename}`, 'success');
      return true;
    } catch (_) {}
  }

  return false;
}

async function shareFileNative(blob, filename, mimeType) {
  if (!navigator.share) return false;
  try {
    const file = new File([blob], filename, { type: mimeType });
    if (navigator.canShare && !navigator.canShare({ files: [file] })) return false;
    await navigator.share({ title: filename, files: [file] });
    return true;
  } catch (err) {
    if (err?.name === 'AbortError') return true; // user cancelled share sheet cleanly
    return false;
  }
}

async function saveFileUniversal({ blob = null, dataURL = null, filename, mimeType, preferShare = false }) {
  if (!blob && dataURL) blob = dataURLToBlob(dataURL);
  if (!dataURL && blob) dataURL = await blobToDataURL(blob);
  const base64Data = dataURL.split(',')[1] || '';

  // Try APK native bridges first
  if (await tryNativeAPKSave(base64Data, dataURL, blob, filename, mimeType)) {
    return;
  }

  if (preferShare && await shareFileNative(blob, filename, mimeType)) {
    toast('Shared successfully!', 'success');
    return;
  }

  pendingSavePayload = { blob, dataURL, filename, mimeType };
  const kb = Math.max(1, Math.round(blob.size / 1024));
  $('saveReadyInfo').textContent = `${filename} (${kb} KB)`;

  if (isAndroidWebView()) {
    // Android WebView blocks blob: downloads; use data: URI + present native Share/Download modal
    triggerAnchorDownload(dataURL, filename);
    modalSaveReady.classList.remove('hidden');
    return;
  }

  // Standard Desktop & Mobile Web download
  const blobUrl = URL.createObjectURL(blob);
  triggerAnchorDownload(blobUrl, filename);
  setTimeout(() => URL.revokeObjectURL(blobUrl), 12000);
  toast(`Saved ${filename}!`, 'success');
}

$('btnSaveDoc').addEventListener('click', () => {
  if (!state.currentImage) {
    toast('Scan or load an image first', 'error');
    return;
  }
  modalSaveOptions.classList.remove('hidden');
});

$('btnSaveOptClose').addEventListener('click', () => modalSaveOptions.classList.add('hidden'));

$('btnSaveImgJPG').addEventListener('click', async () => {
  modalSaveOptions.classList.add('hidden');
  toast('Preparing HD JPG…');
  const dataURL = await renderFinalHDPageDataURL('image/jpeg', 0.95);
  await saveFileUniversal({
    dataURL,
    filename: makeTimestampName('DocScan_HD', 'jpg'),
    mimeType: 'image/jpeg'
  });
});

$('btnSaveImgPNG').addEventListener('click', async () => {
  modalSaveOptions.classList.add('hidden');
  toast('Preparing Lossless PNG…');
  const dataURL = await renderFinalHDPageDataURL('image/png');
  await saveFileUniversal({
    dataURL,
    filename: makeTimestampName('DocScan_HD', 'png'),
    mimeType: 'image/png'
  });
});

$('btnSaveAsPDF').addEventListener('click', async () => {
  modalSaveOptions.classList.add('hidden');
  await addCurrentPageToDoc(false);
  await generatePDF();
});

$('btnShareCurrent').addEventListener('click', async () => {
  modalSaveOptions.classList.add('hidden');
  const dataURL = await renderFinalHDPageDataURL('image/jpeg', 0.95);
  await saveFileUniversal({
    dataURL,
    filename: makeTimestampName('DocScan_HD', 'jpg'),
    mimeType: 'image/jpeg',
    preferShare: true
  });
});

$('btnModalDownload').addEventListener('click', () => {
  if (!pendingSavePayload) return;
  if (isAndroidWebView()) {
    triggerAnchorDownload(pendingSavePayload.dataURL, pendingSavePayload.filename);
  } else {
    const url = URL.createObjectURL(pendingSavePayload.blob);
    triggerAnchorDownload(url, pendingSavePayload.filename);
    setTimeout(() => URL.revokeObjectURL(url), 12000);
  }
  toast(`Downloading ${pendingSavePayload.filename}…`, 'success');
});

$('btnModalShare').addEventListener('click', async () => {
  if (!pendingSavePayload) return;
  const ok = await shareFileNative(
    pendingSavePayload.blob,
    pendingSavePayload.filename,
    pendingSavePayload.mimeType
  );
  if (!ok) {
    toast('Share not supported in this WebView — use Download', 'error');
  }
});

$('btnModalSaveClose').addEventListener('click', () => modalSaveReady.classList.add('hidden'));

// PAGES
function updatePageBadge() {
  pageBadge.textContent = state.pages.length;
  pageCount.textContent = state.pages.length;
}

function renderPagesGrid() {
  pagesGrid.innerHTML = '';
  state.pages.forEach((pg, i) => {
    const card = document.createElement('div');
    card.className = 'page-card';
    card.innerHTML = `<img src="${pg.dataURL}" alt="Page ${i + 1}"/><span class="page-num">Page ${i + 1}</span><button class="del-page" title="Delete">✕</button>`;
    card.querySelector('.del-page').addEventListener('click', () => {
      state.pages.splice(i, 1);
      updatePageBadge();
      renderPagesGrid();
      if (!state.pages.length) pdfReadyBanner.classList.add('hidden');
    });
    pagesGrid.appendChild(card);
  });
}

$('btnPages').addEventListener('click', () => { renderPagesGrid(); showScreen('pages'); });
$('btnPagesBack').addEventListener('click', () => showScreen('home'));
$('btnAddMorePages').addEventListener('click', () => showScreen('home'));
$('btnClearPages').addEventListener('click', () => {
  state.pages = [];
  updatePageBadge();
  renderPagesGrid();
  pdfReadyBanner.classList.add('hidden');
  toast('Pages cleared');
  showScreen('home');
});

// HD PDF
$('btnDownloadPDF').addEventListener('click', generatePDF);

async function generatePDF() {
  if (!state.pages.length) {
    toast('No pages to export', 'error');
    return;
  }
  modalProgress.classList.remove('hidden');
  await tick();
  try {
    const { jsPDF } = window.jspdf;
    const total = state.pages.length;
    let pdf;
    for (let i = 0; i < total; i++) {
      updateProgress(Math.round(((i + 0.5) / total) * 100), `Page ${i + 1} of ${total}…`);
      await tick();
      const img = await loadImg(state.pages[i].dataURL);
      const land = img.width > img.height;
      const a4w = land ? 297 : 210;
      const a4h = land ? 210 : 297;
      if (i === 0) pdf = new jsPDF({ orientation: land ? 'l' : 'p', unit: 'mm', format: 'a4' });
      else pdf.addPage('a4', land ? 'l' : 'p');

      const imgRatio = img.width / img.height;
      const a4Ratio = a4w / a4h;
      let finalW = a4w, finalH = a4h;
      if (imgRatio > a4Ratio) finalH = a4w / imgRatio;
      else finalW = a4h * imgRatio;
      const dx = (a4w - finalW) / 2, dy = (a4h - finalH) / 2;

      const fmt = state.pages[i].dataURL.startsWith('data:image/png') ? 'PNG' : 'JPEG';
      pdf.addImage(state.pages[i].dataURL, fmt, dx, dy, finalW, finalH, undefined, 'MEDIUM');
    }
    updateProgress(100, 'Saving HD PDF…');
    await tick();
    const pdfBlob = pdf.output('blob');
    const filename = makeTimestampName('DocScan_HD', 'pdf');
    modalProgress.classList.add('hidden');
    await saveFileUniversal({
      blob: pdfBlob,
      filename,
      mimeType: 'application/pdf'
    });
  } catch (err) {
    modalProgress.classList.add('hidden');
    toast('PDF error: ' + err.message, 'error');
  }
}

function updateProgress(pct, label) {
  const c = 2 * Math.PI * 26;
  progressCircle.style.strokeDashoffset = c - (c * pct / 100);
  progressPct.textContent = pct + '%';
  progressLabel.textContent = label;
}

function loadImg(src) {
  return new Promise((r, j) => {
    const i = new Image();
    i.onload = () => r(i);
    i.onerror = j;
    i.src = src;
  });
}

function tick() {
  return new Promise(r => setTimeout(r, 30));
}
