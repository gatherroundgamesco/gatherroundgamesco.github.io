/* Lake Charlevoix Live — Daylight & Soft Twilight Terminator Layer (computed in-page) */
window.UP_LAYERS = window.UP_LAYERS || {};

window.UP_LAYERS.daylight = (function () {
  let map = null;
  let layerGroup = null;
  let nightPoly = null;
  let outerBand = null;
  let midBand = null;
  let warmBand = null;
  let goldEdge = null;
  let minuteTimer = null;
  let state = {
    status: 'ok',
    updatedAt: null,
    visible: true
  };

  function isReducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function ensurePaths() {
    if (!layerGroup || nightPoly) return;
    // Deep navy night-side shading (keeps satellite imagery crisp & legible)
    nightPoly = L.polygon([], {
      color: 'transparent',
      fillColor: '#050b1c',
      fillOpacity: 0.25,
      interactive: false
    }).addTo(layerGroup);

    // Wide soft deep-indigo/violet twilight transition band
    outerBand = L.polyline([], {
      color: '#4338ca',
      weight: 22,
      opacity: 0.13,
      lineCap: 'round',
      lineJoin: 'round',
      interactive: false
    }).addTo(layerGroup);

    // Mid violet twilight glow
    midBand = L.polyline([], {
      color: '#a78bfa',
      weight: 10,
      opacity: 0.19,
      lineCap: 'round',
      lineJoin: 'round',
      interactive: false
    }).addTo(layerGroup);

    // Soft warm-amber sunset/sunrise transition
    warmBand = L.polyline([], {
      color: '#f59e0b',
      weight: 4.2,
      opacity: 0.22,
      lineCap: 'round',
      lineJoin: 'round',
      interactive: false
    }).addTo(layerGroup);

    // Thin warm-gold twilight boundary (solid, calm — moves naturally every minute)
    goldEdge = L.polyline([], {
      color: '#fcd34d',
      weight: 1.5,
      opacity: 0.66,
      lineCap: 'round',
      lineJoin: 'round',
      interactive: false
    }).addTo(layerGroup);
  }

  function draw() {
    if (!layerGroup) return;
    if (!state.visible || document.hidden || document.body.classList.contains('map-moving')) return;
    ensurePaths();

    const { line, polygon } = window.UP_DAYLIGHT.getTerminatorGeometry(new Date());
    nightPoly.setLatLngs(polygon);
    outerBand.setLatLngs(line);
    midBand.setLatLngs(line);
    warmBand.setLatLngs(line);
    goldEdge.setLatLngs(line);
    state.updatedAt = Date.now();
  }

  function syncMinuteTimer() {
    if (minuteTimer) {
      clearInterval(minuteTimer);
      minuteTimer = null;
    }
    if (!state.visible || document.visibilityState !== 'visible' || isReducedMotion()) return;
    minuteTimer = setInterval(() => {
      if (state.visible && document.visibilityState === 'visible') {
        draw();
      } else {
        syncMinuteTimer();
      }
    }, 60000);
  }

  function init(leafletMap) {
    map = leafletMap;
    map.on('moveend', () => {
      if (!state.updatedAt || Date.now() - state.updatedAt >= 60000) draw();
    });
    window.matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', syncMinuteTimer);
    layerGroup = L.layerGroup();
    if (state.visible) layerGroup.addTo(map);
    draw();
    syncMinuteTimer();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.visible) draw();
      syncMinuteTimer();
    });
  }

  function setVisible(visible) {
    state.visible = visible;
    if (!map || !layerGroup) return;
    if (visible && !map.hasLayer(layerGroup)) layerGroup.addTo(map);
    if (!visible && map.hasLayer(layerGroup)) map.removeLayer(layerGroup);
    if (visible) draw();
    syncMinuteTimer();
  }

  async function refresh() {
    draw();
    return state;
  }

  return {
    init,
    setVisible,
    refresh,
    getState: () => state
  };
})();
