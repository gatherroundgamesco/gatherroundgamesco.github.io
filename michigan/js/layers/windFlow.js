/* UP Live Map — Marine Flow Layer (Animated Great Lakes Wind/Surface Particles)
 * - Separate opt-in toggle ("Marine Flow"), OFF by default on phones & desktop
 * - Auto-disables & never animates under prefers-reduced-motion
 * - Pauses immediately on movestart / zoomstart, document.hidden, and radar playback
 * - Zero long tasks during zoom/pan: suspends rAF immediately on gesture start,
 *   rebuilds lightweight 1/4-res cached lake mask only after pan/zoom settles
 * - Capped particle count (140 mobile / 240 desktop) and capped frame rate (20fps mobile / 24fps desktop)
 * - Uses existing local Great Lakes basemap polygons + live Open-Meteo/buoy/NWS wind vectors (no new APIs/CSP hosts)
 */
window.UP_LAYERS = window.UP_LAYERS || {};

window.UP_LAYERS.windflow = (function () {
  const GRID_COLS = 24;
  const GRID_ROWS = 16;
  const LAT_MIN = 44.8;
  const LAT_MAX = 48.6;
  const LON_MIN = -91.6;
  const LON_MAX = -82.4;
  const MASK_SCALE = 4; // 1/4 resolution mask -> ~100x218 on 402x874 iPhone (< 0.8 ms build)

  let map = null;
  let canvasLayer = null;
  let canvas = null;
  let ctx = null;
  let onChangeCb = null;

  let rafId = null;
  let resumeTimer = null;
  let lastFrameMs = 0;
  let isMoving = false;

  // Cached 1/4-res Great Lakes water mask in current viewport pixel coords
  let maskW = 0;
  let maskH = 0;
  let maskAlpha = null;
  let hasMaskWater = false;

  // Cached coarse wind vector field [u (east px/s), v (south px/s), speedMph]
  const fieldU = new Float32Array(GRID_COLS * GRID_ROWS);
  const fieldV = new Float32Array(GRID_COLS * GRID_ROWS);
  const fieldSpd = new Float32Array(GRID_COLS * GRID_ROWS);
  let fieldReady = false;

  // Fixed-size particle pool (zero per-frame GC allocations)
  let particles = [];

  let state = {
    status: 'off', // off | ok | reduced-motion | waiting-basemap
    visible: false,
    particleCount: 0,
    sourceCount: 0,
    updatedAt: null
  };

  function isReducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function isPhoneViewport() {
    return window.innerWidth <= 600;
  }

  function targetParticleCount() {
    return isPhoneViewport() ? 140 : 240;
  }

  function frameIntervalMs() {
    return isPhoneViewport() ? 50 : 42; // 20fps mobile, ~24fps desktop
  }

  function canAnimate() {
    return !!(
      state.visible &&
      map &&
      canvas &&
      ctx &&
      fieldReady && hasMaskWater &&
      !isMoving &&
      !document.hidden &&
      !isReducedMotion() &&
      !document.body.classList.contains('radar-playing') &&
      !document.body.classList.contains('map-moving')
    );
  }

  /* =========================================================
     Wind Vector Field (Interpolated from Live U.P. Feeds)
     ========================================================= */
  function gatherWindSamples() {
    const samples = [];
    const LYR = window.UP_LAYERS || {};

    const weather = LYR.weather?.getState();
    const weatherSpots = weather?.status === 'ok' ? weather.spots : [];
    for (let i = 0; i < weatherSpots.length; i++) {
      const s = weatherSpots[i];
      if (Number.isFinite(s.lat) && Number.isFinite(s.lon) && Number.isFinite(s.wind) && Number.isFinite(s.windDir)) {
        samples.push({ lat: s.lat, lon: s.lon, mph: Math.max(0, s.wind), degFrom: s.windDir, weight: 1.0 });
      }
    }

    // 2. Fresh NWS coastal shore stations (higher marine weight)
    const buoysState = LYR.buoys && LYR.buoys.getState ? LYR.buoys.getState() : null;
    if (buoysState && Array.isArray(buoysState.shoreStations)) {
      buoysState.shoreStations.forEach((s) => {
        if (s.fresh && Number.isFinite(s.windMph) && Number.isFinite(s.windDir)) {
          samples.push({ lat: s.lat, lon: s.lon, mph: Math.max(0, s.windMph), degFrom: s.windDir, weight: 1.8 });
        }
      });
    }

    state.sourceCount = samples.length;
    return samples;
  }

  function rebuildWindField() {
    const samples = gatherWindSamples();
    const note = document.getElementById('flow-note');
    if (note) note.textContent = samples.length
      ? 'Lake flow estimates wind over water from nearby stations.'
      : 'Lake flow is waiting for wind observations.';
    if (!samples.length) {
      state.status = 'waiting-wind';
      fieldReady = false;
      clearCanvas();
      return;
    }
    // Convert meteorological "wind FROM degrees" to flow vector (u east, v south on screen)
    const vecs = samples.map((s) => {
      const toRad = ((s.degFrom + 180) * Math.PI) / 180;
      const u = Math.sin(toRad) * s.mph; // +east
      const v = -Math.cos(toRad) * s.mph; // +south (screen y increases downward)
      return { lat: s.lat, lon: s.lon, u, v, w: s.weight };
    });

    for (let row = 0; row < GRID_ROWS; row++) {
      const lat = LAT_MIN + (row / (GRID_ROWS - 1)) * (LAT_MAX - LAT_MIN);
      for (let col = 0; col < GRID_COLS; col++) {
        const lon = LON_MIN + (col / (GRID_COLS - 1)) * (LON_MAX - LON_MIN);
        let sumW = 0;
        let sumU = 0;
        let sumV = 0;
        for (let k = 0; k < vecs.length; k++) {
          const s = vecs[k];
          const dLat = lat - s.lat;
          const dLon = (lon - s.lon) * 0.69;
          const d2 = dLat * dLat + dLon * dLon + 0.14;
          const w = s.w / d2;
          sumW += w;
          sumU += s.u * w;
          sumV += s.v * w;
        }
        const idx = row * GRID_COLS + col;
        const u = sumW > 0 ? sumU / sumW : 8;
        const v = sumW > 0 ? sumV / sumW : 3;
        fieldU[idx] = u;
        fieldV[idx] = v;
        fieldSpd[idx] = Math.hypot(u, v);
      }
    }
    fieldReady = true;
    state.updatedAt = Date.now();
  }

  function sampleField(lat, lon) {
    const fx = Math.max(0, Math.min(GRID_COLS - 1.001, ((lon - LON_MIN) / (LON_MAX - LON_MIN)) * (GRID_COLS - 1)));
    const fy = Math.max(0, Math.min(GRID_ROWS - 1.001, ((lat - LAT_MIN) / (LAT_MAX - LAT_MIN)) * (GRID_ROWS - 1)));
    const x0 = fx | 0;
    const y0 = fy | 0;
    const tx = fx - x0;
    const ty = fy - y0;

    const i00 = y0 * GRID_COLS + x0;
    const i10 = i00 + 1;
    const i01 = i00 + GRID_COLS;
    const i11 = i01 + 1;

    const u = (fieldU[i00] * (1 - tx) + fieldU[i10] * tx) * (1 - ty) + (fieldU[i01] * (1 - tx) + fieldU[i11] * tx) * ty;
    const v = (fieldV[i00] * (1 - tx) + fieldV[i10] * tx) * (1 - ty) + (fieldV[i01] * (1 - tx) + fieldV[i11] * tx) * ty;
    const spd = Math.hypot(u, v);
    return { u, v, spd };
  }

  /* =========================================================
     Cached 1/4-Res Great Lakes Polygon Mask
     ========================================================= */
  function rebuildLakeMask() {
    hasMaskWater = false;
    maskAlpha = null;
    if (!map) return;
    const features = window.UP_GREAT_LAKES_FEATURES;
    if (!Array.isArray(features) || !features.length) {
      state.status = 'waiting-basemap';
      return;
    }

    const size = map.getSize();
    if (size.x <= 0 || size.y <= 0) return;
    maskW = Math.max(1, Math.ceil(size.x / MASK_SCALE));
    maskH = Math.max(1, Math.ceil(size.y / MASK_SCALE));

    const off = document.createElement('canvas');
    off.width = maskW;
    off.height = maskH;
    const octx = off.getContext('2d', { willReadFrequently: true });
    if (!octx) return;

    octx.clearRect(0, 0, maskW, maskH);
    octx.fillStyle = '#ffffff';
    const inv = 1 / MASK_SCALE;

    const traceRing = (ring) => {
      if (!Array.isArray(ring) || ring.length < 3) return;
      for (let i = 0; i < ring.length; i++) {
        const pt = map.latLngToContainerPoint([ring[i][1], ring[i][0]]);
        const x = pt.x * inv;
        const y = pt.y * inv;
        if (i === 0) octx.moveTo(x, y);
        else octx.lineTo(x, y);
      }
      octx.closePath();
    };

    octx.beginPath();
    for (let f = 0; f < features.length; f++) {
      const geom = features[f] && features[f].geometry;
      if (!geom || !geom.coordinates) continue;
      if (geom.type === 'Polygon') {
        for (let r = 0; r < geom.coordinates.length; r++) traceRing(geom.coordinates[r]);
      } else if (geom.type === 'MultiPolygon') {
        for (let p = 0; p < geom.coordinates.length; p++) {
          const poly = geom.coordinates[p];
          for (let r = 0; r < poly.length; r++) traceRing(poly[r]);
        }
      }
    }
    octx.fill('evenodd');

    const img = octx.getImageData(0, 0, maskW, maskH).data;
    const alpha = new Uint8Array(maskW * maskH);
    let waterPx = 0;
    for (let i = 0, j = 3; i < alpha.length; i++, j += 4) {
      if (img[j] > 120) {
        alpha[i] = 1;
        waterPx++;
      }
    }
    maskAlpha = alpha;
    hasMaskWater = waterPx > 12;
    state.status = hasMaskWater ? 'ok' : 'waiting-basemap';
  }

  function isWaterPx(x, y) {
    if (!maskAlpha) return false;
    const mx = (x / MASK_SCALE) | 0;
    const my = (y / MASK_SCALE) | 0;
    if (mx < 0 || my < 0 || mx >= maskW || my >= maskH) return false;
    return maskAlpha[my * maskW + mx] === 1;
  }

  /* =========================================================
     Particle Pool & Capped rAF Render Loop
     ========================================================= */
  function spawnParticle(p, width, height) {
    for (let tries = 0; tries < 24; tries++) {
      const x = Math.random() * width;
      const y = Math.random() * height;
      if (isWaterPx(x, y)) {
        p.x = x;
        p.y = y;
        p.px = x;
        p.py = y;
        p.age = (Math.random() * 26) | 0;
        p.maxAge = 34 + ((Math.random() * 34) | 0);
        p.active = true;
        return;
      }
    }
    p.active = false;
  }

  function resetParticles() {
    if (!map) return;
    const size = map.getSize();
    const count = targetParticleCount();
    particles = new Array(count);
    for (let i = 0; i < count; i++) {
      const p = { x: 0, y: 0, px: 0, py: 0, age: 0, maxAge: 45, active: false };
      spawnParticle(p, size.x, size.y);
      particles[i] = p;
    }
    state.particleCount = count;
  }

  function positionCanvas() {
    if (!map || !canvas) return;
    const size = map.getSize();
    const topLeft = map.containerPointToLayerPoint([0, 0]);
    L.DomUtil.setPosition(canvas, topLeft);
    if (canvas.width !== size.x || canvas.height !== size.y) {
      canvas.width = size.x;
      canvas.height = size.y;
    }
  }

  function clearCanvas() {
    if (ctx && canvas) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }

  function stopLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (resumeTimer !== null) {
      clearTimeout(resumeTimer);
      resumeTimer = null;
    }
  }

  function stepFrame(now) {
    rafId = null;
    if (!canAnimate()) return;

    const minDt = frameIntervalMs();
    if (now - lastFrameMs < minDt) {
      rafId = requestAnimationFrame(stepFrame);
      return;
    }
    lastFrameMs = now;

    const w = canvas.width;
    const h = canvas.height;
    if (w <= 0 || h <= 0) return;

    // Smoothly fade existing trails without leaving opaque black boxes
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = 'rgba(0, 0, 0, 0.16)';
    ctx.fillRect(0, 0, w, h);
    ctx.restore();

    const bounds = map.getBounds();
    const north = bounds.getNorth();
    const south = bounds.getSouth();
    const west = bounds.getWest();
    const east = bounds.getEast();
    const latSpan = north - south;
    const lonSpan = east - west;
    const zoomFactor = Math.max(0.7, Math.min(1.65, (map.getZoom() - 5) * 0.22 + 0.75));
    const speedScale = 0.16 * zoomFactor;

    ctx.lineCap = 'round';
    ctx.lineWidth = isPhoneViewport() ? 1.25 : 1.4;

    // Two batched paths (moderate flow + brisk flow) -> minimal draw calls
    ctx.beginPath();
    const fastSegs = [];

    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      if (!p.active || p.age >= p.maxAge) {
        spawnParticle(p, w, h);
        continue;
      }
      const lat = north - (p.y / h) * latSpan;
      const lon = west + (p.x / w) * lonSpan;
      const vel = sampleField(lat, lon);
      const nx = p.x + vel.u * speedScale;
      const ny = p.y + vel.v * speedScale;
      p.age++;

      if (nx < 0 || ny < 0 || nx >= w || ny >= h || !isWaterPx(nx, ny)) {
        spawnParticle(p, w, h);
        continue;
      }

      if (vel.spd >= 13) {
        fastSegs.push(p.x, p.y, nx, ny);
      } else {
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(nx, ny);
      }
      p.px = p.x;
      p.py = p.y;
      p.x = nx;
      p.y = ny;
    }

    ctx.strokeStyle = 'rgba(56, 189, 248, 0.56)';
    ctx.stroke();

    if (fastSegs.length) {
      ctx.beginPath();
      for (let i = 0; i < fastSegs.length; i += 4) {
        ctx.moveTo(fastSegs[i], fastSegs[i + 1]);
        ctx.lineTo(fastSegs[i + 2], fastSegs[i + 3]);
      }
      ctx.strokeStyle = 'rgba(103, 232, 249, 0.80)';
      ctx.stroke();
    }

    rafId = requestAnimationFrame(stepFrame);
  }

  function startLoop() {
    stopLoop();
    if (!state.visible || isReducedMotion() || document.hidden || isMoving) return;
    if (document.body.classList.contains('radar-playing')) return;
    if (!fieldReady) rebuildWindField();
    if (!fieldReady) return;
    positionCanvas();
    rebuildLakeMask();
    if (!hasMaskWater) return;
    resetParticles();
    clearCanvas();
    if (canvas) {
      canvas.style.visibility = 'visible';
      canvas.style.opacity = '1';
    }
    lastFrameMs = 0;
    if (canAnimate()) {
      rafId = requestAnimationFrame(stepFrame);
    }
  }

  function handleMoveStart() {
    isMoving = true;
    stopLoop();
    // Hide canvas cleanly during gesture so zero redraws or compositor work happen during pan/zoom
    if (canvas) {
      canvas.style.opacity = '0';
      canvas.style.visibility = 'hidden';
    }
  }

  function handleMoveEnd() {
    isMoving = false;
    if (!state.visible || isReducedMotion() || document.hidden) return;
    if (resumeTimer !== null) clearTimeout(resumeTimer);
    // Wait briefly for pan/zoom inertia & other layers to settle (keeps zoom/pan long tasks at 0)
    resumeTimer = setTimeout(() => {
      resumeTimer = null;
      if (!isMoving && state.visible && !document.hidden && !isReducedMotion()) {
        startLoop();
      }
    }, 180);
  }

  function buildCanvasLayer() {
    const FlowOverlay = L.Layer.extend({
      onAdd(m) {
        this._map = m;
        canvas = L.DomUtil.create('canvas', 'windflow-canvas');
        canvas.style.position = 'absolute';
        canvas.style.top = '0';
        canvas.style.left = '0';
        canvas.style.pointerEvents = 'none';
        canvas.style.opacity = '0';
        ctx = canvas.getContext('2d');
        const pane = m.getPane('lakeFlowPane') || m.getPanes().overlayPane;
        pane.appendChild(canvas);
        m.on('movestart zoomstart', handleMoveStart);
        m.on('moveend resize', handleMoveEnd);
        if (state.visible && !isReducedMotion()) {
          handleMoveEnd();
        }
      },
      onRemove(m) {
        stopLoop();
        m.off('movestart zoomstart', handleMoveStart);
        m.off('moveend resize', handleMoveEnd);
        if (canvas && canvas.parentNode) {
          canvas.parentNode.removeChild(canvas);
        }
        canvas = null;
        ctx = null;
      }
    });
    return new FlowOverlay();
  }

  window.addEventListener('resize', () => {
    if (state.visible && window.innerWidth <= 600) setVisible(false);
  });

  function setVisible(visible) {
    if (window.innerWidth <= 600) visible = false;
    // Auto-off with prefers-reduced-motion
    if (visible && isReducedMotion()) {
      state.visible = false;
      state.status = 'reduced-motion';
      state.particleCount = 0;
      stopLoop();
      if (map && canvasLayer && map.hasLayer(canvasLayer)) map.removeLayer(canvasLayer);
      if (typeof onChangeCb === 'function') onChangeCb(state);
      return;
    }

    state.visible = !!visible;
    if (!state.visible) {
      const note = document.getElementById('flow-note');
      if (note) note.textContent = 'Lake flow estimates wind over water from nearby stations.';
      state.particleCount = 0;
      fieldReady = false;
      state.status = 'off';
      stopLoop();
      clearCanvas();
      if (map && canvasLayer && map.hasLayer(canvasLayer)) map.removeLayer(canvasLayer);
    } else if (map && canvasLayer) {
      if (!map.hasLayer(canvasLayer)) canvasLayer.addTo(map);
      else handleMoveEnd();
    }
    if (typeof onChangeCb === 'function') onChangeCb(state);
  }

  function notifyWindUpdated() {
    fieldReady = false;
    if (state.visible && !document.hidden && !isReducedMotion() && !isMoving) {
      rebuildWindField();
      if (fieldReady && rafId === null) handleMoveEnd();
    }
  }

  function init(leafletMap, opts) {
    map = leafletMap;
    if (opts && typeof opts.onChange === 'function') onChangeCb = opts.onChange;

    const flowPane = map.createPane('lakeFlowPane');
    flowPane.style.zIndex = '205'; // Above lakeTint (195) & GIBS (200), below ice (210) & nature (215)
    flowPane.style.pointerEvents = 'none';
    flowPane.classList.add('leaflet-lake-flow-pane');

    canvasLayer = buildCanvasLayer();

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        stopLoop();
      } else if (state.visible && !isReducedMotion() && !isMoving) {
        handleMoveEnd();
      }
    });

    if (window.matchMedia) {
      window.matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', (ev) => {
        if (ev.matches && state.visible) {
          setVisible(false);
        }
      });
    }

    window.addEventListener('up-basemap-ready', () => {
      if (state.visible && !isReducedMotion() && !isMoving) {
        handleMoveEnd();
      }
    });

    // Observe radar playback toggle so only one intensive continuous visual runs at a time
    if (typeof MutationObserver === 'function') {
      let playing = false;
      const mo = new MutationObserver(() => {
        const next = document.body.classList.contains('radar-playing');
        if (next === playing) return;
        playing = next;
        if (!state.visible) return;
        if (document.body.classList.contains('radar-playing')) {
          stopLoop();
          if (canvas) canvas.style.opacity = '0';
        } else if (!isMoving && !document.hidden && !isReducedMotion()) {
          handleMoveEnd();
        }
      });
      mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    }
  }

  async function refresh() {
    notifyWindUpdated();
    return state;
  }

  return {
    init,
    setVisible,
    refresh,
    notifyWindUpdated,
    getState: () => state
  };
})();
