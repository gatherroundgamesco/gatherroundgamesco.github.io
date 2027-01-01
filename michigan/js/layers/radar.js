/* UP Live Map — Radar Layer (RainViewer lazy loading, play/pause, retry on 429) */
window.UP_LAYERS = window.UP_LAYERS || {};

window.UP_LAYERS.radar = (function () {
  const API_URL = 'https://api.rainviewer.com/public/weather-maps.json';
  let map = null;
  const host = 'https://tilecache.rainviewer.com';
  let frames = [];
  let tileLayers = []; // lazily populated array aligned with frames
  let currentIdx = 0;
  let timer = null;
  let playing = false;
  let state = {
    status: 'idle',
    updatedAt: null,
    visible: false,
    frameCount: 0,
    currentLabel: ''
  };

  function isReducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function clearLayers() {
    tileLayers.forEach((tl) => {
      if (tl && map && map.hasLayer(tl)) map.removeLayer(tl);
    });
    tileLayers = [];
  }

  function validFrame(frame) {
    return frame && Number.isFinite(frame.time) && /^\/v2\/radar\/[a-zA-Z0-9_-]+$/.test(frame.path);
  }

  function ensureFrameLayer(idx) {
    if (!map || !frames[idx]) return null;
    if (tileLayers[idx]) {
      if (state.visible && !map.hasLayer(tileLayers[idx])) tileLayers[idx].addTo(map);
      return tileLayers[idx];
    }

    const f = frames[idx];
    const url = `${host}${f.path}/256/{z}/{x}/{y}/6/1_1.png`;
    const tl = L.tileLayer(url, {
      opacity: 0,
      zIndex: 320,
      maxNativeZoom: 7,
      maxZoom: 17,
      attribution: 'Radar &copy; RainViewer'
    });

    // Retry failed tiles once after a short backoff (handles 429 rate-limit gently)
    const retried = new Set();
    tl.on('tileerror', (e) => {
      if (!e || !e.tile || !e.tile.src) return;
      const src = e.tile.src;
      if (retried.has(src)) return;
      retried.add(src);
      setTimeout(() => {
        if (state.visible && e.tile) {
          e.tile.src = src + (src.includes('?') ? '&' : '?') + 'retry=1';
        }
      }, 2500);
    });

    tileLayers[idx] = tl;
    if (state.visible) tl.addTo(map);
    return tl;
  }

  function updateUI() {
    const bar = document.getElementById('radar-bar');
    const scrubber = document.getElementById('radar-scrubber');
    const timeLabel = document.getElementById('radar-time-label');
    const freshEl = document.getElementById('radar-freshness');
    const playBtn = document.getElementById('radar-play-btn');
    const playIcon = document.getElementById('radar-play-icon');

    if (!bar) return;
    const wasHidden = bar.classList.contains('hidden');
    bar.classList.toggle('hidden', !state.visible);
    const isNowHidden = bar.classList.contains('hidden');
    if (wasHidden !== isNowHidden && typeof window.UP_UPDATE_HUD_METRICS === 'function') {
      window.UP_UPDATE_HUD_METRICS();
    }

    if (scrubber) {
      scrubber.max = Math.max(0, frames.length - 1);
      scrubber.value = String(currentIdx);
    }
    if (timeLabel) {
      timeLabel.textContent = state.currentLabel || (state.status === 'unavailable' ? 'Unavailable' : 'Loading radar…');
    }
    if (freshEl) {
      freshEl.textContent =
        state.status === 'offline'
          ? 'Offline · saved'
          : state.status === 'unavailable'
          ? 'Unavailable'
          : state.updatedAt
          ? window.UP_STORE.formatAgo(state.updatedAt)
          : '';
    }
    if (playBtn && playIcon) {
      playBtn.disabled = isReducedMotion() || frames.length < 2;
      playBtn.setAttribute('aria-pressed', String(playing));
      playBtn.setAttribute('aria-label', playing ? 'Pause radar animation' : 'Play radar animation');
      playIcon.innerHTML = playing
        ? '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>'
        : '<polygon points="6 4 20 12 6 20 6 4"/>';
    }
  }

  function showFrame(idx) {
    if (!frames.length) return;
    currentIdx = Math.max(0, Math.min(frames.length - 1, idx));
    // Lazily create only the active frame
    ensureFrameLayer(currentIdx);
    tileLayers.forEach((tl, i) => {
      if (tl) tl.setOpacity(state.visible && i === currentIdx ? 0.72 : 0);
    });
    const f = frames[currentIdx];
    const d = new Date(f.time * 1000);
    const tStr = d.toLocaleTimeString('en-US', {
      timeZone: 'America/Detroit',
      hour: 'numeric',
      minute: '2-digit'
    });
    state.currentLabel = `${tStr} ET`;
    updateUI();
  }

  function stopPlayback() {
    playing = false;
    document.body.classList.remove('radar-playing');
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    updateUI();
  }

  function togglePlayback() {
    if (playing) {
      stopPlayback();
      return;
    }
    if (isReducedMotion() || frames.length < 2) {
      updateUI();
      return;
    }
    playing = true;
    document.body.classList.add('radar-playing');
    // Only preload adjacent frame when user actively plays
    timer = setInterval(() => {
      if (isReducedMotion() || document.visibilityState !== 'visible') {
        stopPlayback();
        return;
      }
      if (document.body.classList.contains('map-moving')) return;
      const next = (currentIdx + 1) % frames.length;
      ensureFrameLayer((next + 1) % frames.length);
      showFrame(next);
    }, 850);
    updateUI();
  }

  function initLatestFrame() {
    clearLayers();
    tileLayers = new Array(frames.length).fill(null);
    if (!map || !frames.length) return;
    // Load ONLY the latest frame on initial enable (saves ~6x tile requests)
    showFrame(frames.length - 1);
  }

  function init(leafletMap) {
    map = leafletMap;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stopPlayback();
    });
    window.matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => {
      if (isReducedMotion()) stopPlayback();
      else updateUI();
    });
    const playBtn = document.getElementById('radar-play-btn');
    const scrubber = document.getElementById('radar-scrubber');
    if (playBtn) playBtn.addEventListener('click', togglePlayback);
    if (scrubber) {
      scrubber.addEventListener('input', (e) => {
        const chosenIdx = Number(e.target.value);
        stopPlayback();
        showFrame(chosenIdx);
      });
    }
    updateUI();
  }

  function setVisible(visible) {
    state.visible = visible;
    if (!visible) {
      stopPlayback();
      tileLayers.forEach((tl) => {
        if (tl && map && map.hasLayer(tl)) map.removeLayer(tl);
      });
    } else if (frames.length) {
      // Always open on the latest frame when radar is turned back on
      showFrame(frames.length - 1);
    } else {
      refresh();
    }
    updateUI();
  }

  async function refresh() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const res = await fetch(API_URL, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) throw new Error('RainViewer HTTP ' + res.status);
      const data = await res.json();
      const past = (data.radar && Array.isArray(data.radar.past)) ? data.radar.past : [];
      frames = past.filter(validFrame).slice(-7);
      state.frameCount = frames.length;
      state.updatedAt = Date.now();
      state.status = frames.length ? 'ok' : 'unavailable';
      window.UP_STORE.saveCache('radar', { host, frames });
      initLatestFrame();
    } catch {
      const cached = window.UP_STORE.loadCache('radar');
      if (cached && cached.payload && Array.isArray(cached.payload.frames)) {
        frames = cached.payload.frames.filter(validFrame);
        state.frameCount = frames.length;
        state.updatedAt = cached.updatedAt;
        state.status = 'offline';
        initLatestFrame();
      } else {
        state.status = 'unavailable';
      }
    }
    updateUI();
    return state;
  }

  return {
    init,
    setVisible,
    refresh,
    stopPlayback,
    getState: () => state
  };
})();
