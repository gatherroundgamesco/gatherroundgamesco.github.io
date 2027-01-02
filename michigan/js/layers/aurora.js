/* UP Live Map — Aurora Layer (NOAA SWPC Kp + OVATION, dark-only fetch) */
window.UP_LAYERS = window.UP_LAYERS || {};

window.UP_LAYERS.aurora = (function () {
  const KP_URL = 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json';
  const OVATION_URL = 'https://services.swpc.noaa.gov/json/ovation_aurora_latest.json';

  let map = null;
  let canvasLayer = null;
  let state = {
    status: 'idle', // idle | ok | offline | unavailable | daytime
    updatedAt: null,
    kp: null,
    kpTime: null,
    upMaxProb: 0,
    ovationPoints: [],
    isDark: false,
    visible: true
  };

  function isFresh(reading = state, now = Date.now()) {
    // SWPC Kp represents a three-hour UTC interval. OVATION changes more frequently.
    const tag = String(reading.kpTime || '').replace(' ', 'T');
    const kpAt = Date.parse(/Z$|[+-]\d\d:\d\d$/.test(tag) ? tag : tag + 'Z');
    const recent = (t, limit) => Number.isFinite(t) && now >= t && now - t < limit;
    return reading.status === 'ok' && reading.isDark &&
      recent(reading.updatedAt, 3600000) && recent(reading.observationTime, 7200000) &&
      (reading.kp == null || recent(kpAt, 14400000));
  }

  function parseKp(json) {
    if (!Array.isArray(json) || json.length === 0) return null;
    // 2026+ format: array of objects { time_tag, Kp, ... }
    const last = json[json.length - 1];
    if (last && typeof last === 'object' && !Array.isArray(last)) {
      const val = Number(last.Kp ?? last.kp_index ?? last.kp);
      if (Number.isFinite(val)) return { kp: val, time: last.time_tag || null };
    }
    // Legacy format: [ [headers], [time_tag, Kp, ...] ]
    if (Array.isArray(last) && last.length >= 2) {
      const val = Number(last[1]);
      if (Number.isFinite(val)) return { kp: val, time: last[0] || null };
    }
    return null;
  }

  function extractRegionPoints(ovationJson) {
    const coords = ovationJson && Array.isArray(ovationJson.coordinates) ? ovationJson.coordinates : [];
    const points = [];
    let upMax = 0;

    for (let i = 0; i < coords.length; i++) {
      let lon = Number(coords[i][0]);
      const lat = Number(coords[i][1]);
      const prob = Number(coords[i][2]);
      if (!Number.isFinite(lon) || !Number.isFinite(lat) || !Number.isFinite(prob) || prob < 3) continue;
      if (lon > 180) lon -= 360;
      // Keep points across northern North America visible on the U.P. zoom
      if (lat >= 41 && lat <= 64 && lon >= -106 && lon <= -70) {
        points.push([lat, lon, prob]);
      }
      if (lat >= 45 && lat <= 49 && lon >= -91 && lon <= -83) {
        if (prob > upMax) upMax = prob;
      }
    }
    return { points, upMax };
  }

  function buildCanvasLayer() {
    const AuroraOverlay = L.Layer.extend({
      onAdd(m) {
        this._map = m;
        const canvas = L.DomUtil.create('canvas', 'aurora-canvas');
        canvas.style.position = 'absolute';
        canvas.style.top = '0';
        canvas.style.left = '0';
        canvas.style.pointerEvents = 'none';
        canvas.style.zIndex = '250';
        this._canvas = canvas;
        m.getPanes().overlayPane.appendChild(canvas);
        m.on('moveend', this._draw, this);
        this._draw();
      },
      onRemove(m) {
        if (this._canvas && this._canvas.parentNode) {
          this._canvas.parentNode.removeChild(this._canvas);
        }
        m.off('moveend', this._draw, this);
      },
      _draw() {
        const m = this._map;
        const canvas = this._canvas;
        if (!m || !canvas || document.hidden || document.body.classList.contains('map-moving')) return;
        const size = m.getSize();
        const topLeft = m.containerPointToLayerPoint([0, 0]);
        L.DomUtil.setPosition(canvas, topLeft);
        canvas.width = size.x;
        canvas.height = size.y;

        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, size.x, size.y);

        const activeShimmer = !!(
          isFresh() &&
          state.visible &&
          state.isDark &&
          state.ovationPoints.length &&
          ((state.kp != null && state.kp >= 3) || state.upMaxProb >= 5)
        );
        canvas.classList.toggle('aurora-active', activeShimmer);

        if (!state.visible || !isFresh() || !state.ovationPoints.length) return;

        // Draw blurred green-violet aurora band scaling brightness with real OVATION probabilities
        const kpBoost = state.kp != null ? Math.min(1.35, 0.55 + state.kp / 6) : 0.7;
        for (let i = 0; i < state.ovationPoints.length; i++) {
          const [lat, lon, prob] = state.ovationPoints[i];
          const pt = m.latLngToContainerPoint([lat, lon]);
          if (pt.x < -120 || pt.x > size.x + 120 || pt.y < -120 || pt.y > size.y + 120) continue;

          const norm = Math.min(1, prob / 65);
          const alpha = Math.min(0.62, (0.08 + norm * 0.48) * kpBoost);
          const radius = 34 + norm * 42;
          const grad = ctx.createRadialGradient(pt.x, pt.y, 0, pt.x, pt.y, radius);
          grad.addColorStop(0, `rgba(52, 211, 153, ${alpha.toFixed(3)})`);
          grad.addColorStop(0.55, `rgba(45, 212, 191, ${(alpha * 0.55).toFixed(3)})`);
          grad.addColorStop(0.88, `rgba(167, 139, 250, ${(alpha * 0.35).toFixed(3)})`);
          grad.addColorStop(1, 'rgba(167, 139, 250, 0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    });
    return new AuroraOverlay();
  }

  function init(leafletMap) {
    map = leafletMap;
    canvasLayer = buildCanvasLayer();
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && state.visible) canvasLayer._draw();
    });
    if (state.visible) canvasLayer.addTo(map);
  }

  function setVisible(visible) {
    state.visible = visible;
    if (!map || !canvasLayer) return;
    if (visible && !map.hasLayer(canvasLayer)) canvasLayer.addTo(map);
    if (!visible && map.hasLayer(canvasLayer)) map.removeLayer(canvasLayer);
    if (visible && canvasLayer._draw) canvasLayer._draw();
  }

  async function refresh() {
    const ref = window.UP_CONFIG.refPoint;
    const sun = window.UP_DAYLIGHT.getSunTimes(ref.lat, ref.lon, new Date());
    state.isDark = sun.isDark;

    // Requirement: Kp + OVATION fetched only after dark
    if (!sun.isDark) {
      const cached = window.UP_STORE.loadCache('aurora');
      if (cached && cached.payload) {
        state.kp = cached.payload.kp;
        state.kpTime = cached.payload.kpTime;
        state.updatedAt = cached.updatedAt;
      }
      state.status = 'daytime';
      if (canvasLayer && canvasLayer._draw) canvasLayer._draw();
      return state;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const [kpRes, ovRes] = await Promise.all([
        fetch(KP_URL, { signal: controller.signal }),
        fetch(OVATION_URL, { signal: controller.signal })
      ]);
      clearTimeout(timer);
      if (!kpRes.ok || !ovRes.ok) throw new Error('SWPC HTTP error');

      const [kpJson, ovJson] = await Promise.all([kpRes.json(), ovRes.json()]);
      const kpParsed = parseKp(kpJson);
      const { points, upMax } = extractRegionPoints(ovJson);

      if (!kpParsed || !Array.isArray(ovJson?.coordinates) || !Number.isFinite(Date.parse(ovJson['Observation Time']))) {
        throw new Error('Invalid SWPC observation');
      }
      state.kp = kpParsed.kp;
      state.kpTime = kpParsed.time;
      state.observationTime = Date.parse(ovJson['Observation Time']);
      state.ovationPoints = points;
      state.upMaxProb = upMax;
      state.updatedAt = Date.now();
      state.status = 'ok';

      window.UP_STORE.saveCache('aurora', {
        kp: state.kp,
        kpTime: state.kpTime,
        upMaxProb: state.upMaxProb,
        ovationPoints: state.ovationPoints
      });
    } catch {
      const cached = window.UP_STORE.loadCache('aurora');
      if (cached && cached.payload) {
        state.kp = cached.payload.kp;
        state.kpTime = cached.payload.kpTime;
        state.upMaxProb = cached.payload.upMaxProb || 0;
        state.ovationPoints = cached.payload.ovationPoints || [];
        state.updatedAt = cached.updatedAt;
        state.status = 'offline';
      } else {
        state.status = 'unavailable';
      }
    }

    if (canvasLayer && canvasLayer._draw) canvasLayer._draw();
    return state;
  }

  return {
    init,
    setVisible,
    refresh,
    isFresh,
    redraw: () => {
      const ref = window.UP_CONFIG.refPoint;
      state.isDark = window.UP_DAYLIGHT.getSunTimes(ref.lat, ref.lon).isDark;
      canvasLayer?._draw();
    },
    getState: () => state
  };
})();
