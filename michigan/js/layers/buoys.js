/* UP Live Map — Lake Superior Buoys Layer (GLOS Seagull v2/obs-latest, off by default) */
window.UP_LAYERS = window.UP_LAYERS || {};

window.UP_LAYERS.buoys = (function () {
  const LATEST_URL = 'https://seagull-api.glos.org/api/v2/obs-latest';
  const FRESH_MS = 6 * 3600000; // Per-observation freshness threshold: 6 hours

  let map = null;
  let layerGroup = null;
  let onUpdateCb = null;
  let state = {
    status: 'idle', // idle | loading | ok | offline | unavailable
    updatedAt: null,
    buoys: [],
    visible: false
  };

  function toFahrenheit(raw) {
    if (raw == null || !Number.isFinite(Number(raw))) return null;
    const v = Number(raw);
    const c = v > 150 ? v - 273.15 : v;
    return (c * 9) / 5 + 32;
  }

  function toFeet(meters) {
    if (meters == null || !Number.isFinite(Number(meters))) return null;
    return Number(meters) * 3.28084;
  }

  function toMph(mps) {
    if (mps == null || !Number.isFinite(Number(mps))) return null;
    return Number(mps) * 2.23694;
  }

  function formatObsTime(ms) {
    if (!ms) return 'No recent data';
    const d = new Date(ms);
    const ageHrs = (Date.now() - ms) / 3600000;
    if (ageHrs < 24) {
      const t = d.toLocaleTimeString('en-US', {
        timeZone: 'America/Detroit',
        hour: 'numeric',
        minute: '2-digit'
      });
      return `${t} ET`;
    }
    return d.toLocaleDateString('en-US', {
      timeZone: 'America/Detroit',
      month: 'short',
      day: 'numeric'
    });
  }

  function readFreshParam(paramList, paramId, now) {
    if (!paramId || !Array.isArray(paramList)) return null;
    const entry = paramList.find((p) => Number(p.parameter_id) === Number(paramId));
    if (!entry || !Array.isArray(entry.observations) || !entry.observations.length) return null;
    const obs = entry.observations[0];
    if (!obs || obs.value == null || !Number.isFinite(Number(obs.value))) return null;
    const tsMs = obs.timestamp ? Number(obs.timestamp) * 1000 : null;
    const isFresh = !!(tsMs && now - tsMs <= FRESH_MS);
    return { value: Number(obs.value), tsMs, isFresh };
  }

  /**
   * Computes a small screen-space offset if a buoy sits too close to a cluster or place marker
   * so EVERY visible cluster and place marker remains tappable at its exact center.
   */
  function avoidObstacles(lat, lon, placed) {
    const zoom = map.getZoom();
    if (zoom > 10) return [0, 0];

    const mapRect = map.getContainer().getBoundingClientRect();
    const pt = map.latLngToContainerPoint([lat, lon]);
    const bx = mapRect.left + pt.x;
    const by = mapRect.top + pt.y;
    const minDist = 34;

    const hits = (cx, cy) => placed.some((o) => Math.hypot(cx - o.x, cy - o.y) < (o.r || minDist));
    if (!hits(bx, by)) {
      placed.push({ x: bx, y: by, r: 22 });
      return [0, 0];
    }

    // Try rings around the buoy preferring open lakeward (north/northwest/northeast) spots
    const dirs = [
      [0, -1], [-0.7, -0.7], [0.7, -0.7], [-1, 0],
      [1, 0], [-0.7, 0.7], [0.7, 0.7], [0, 1]
    ];
    for (const dist of [36, 48, 60]) {
      for (const [ux, uy] of dirs) {
        const dx = Math.round(ux * dist);
        const dy = Math.round(uy * dist);
        if (!hits(bx + dx, by + dy)) {
          placed.push({ x: bx + dx, y: by + dy, r: 22 });
          return [dx, dy];
        }
      }
    }
    placed.push({ x: bx, y: by, r: 22 });
    return [0, -34];
  }

  function renderMarkers() {
    if (!layerGroup || !map) return;
    layerGroup.clearLayers();
    if (!state.visible || !state.buoys.length) return;

    const zoom = map.getZoom();
    const esc = window.UP_STORE.escapeHtml;

    const obstacles = [];
    document.querySelectorAll('.place-cluster, .place-marker').forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        obstacles.push({
          x: r.left + r.width / 2,
          y: r.top + r.height / 2,
          r: Math.max(30, r.width / 2 + 16)
        });
      }
    });

    state.buoys.forEach((b) => {
      if (!b.fresh && zoom <= 7) return;

      const wave = b.waveFt != null ? b.waveFt : 0.4;
      const size = b.fresh ? Math.round(Math.max(13, Math.min(26, 12 + wave * 3))) : 11;
      const pulseDur = wave >= 4 ? '1.1s' : wave >= 2 ? '1.8s' : '2.8s';
      const [dx, dy] = avoidObstacles(b.lat, b.lon, obstacles);

      const icon = L.divIcon({
        className: 'buoy-icon-wrap',
        html: `<div class="buoy-dot ${b.fresh ? '' : 'buoy-stale'}" style="width:${size}px;height:${size}px;transform:translate(${dx}px,${dy}px);${b.fresh ? `animation-duration:${pulseDur};` : 'animation:none;opacity:0.4;border-style:dashed;'}"></div>`,
        iconSize: [0, 0],
        iconAnchor: [0, 0]
      });
      const marker = L.marker([b.lat, b.lon], { icon, zIndexOffset: b.fresh ? 240 : 120 });

      const waveTxt = b.fresh && b.waveFt != null
        ? `${b.waveFt.toFixed(1)} ft waves`
        : b.observedAt
        ? `Stale (${formatObsTime(b.observedAt)})`
        : 'No recent data';
      const windTxt = b.fresh && b.windMph != null ? `Wind ${Math.round(b.windMph)} mph` : '';
      const tempTxt = b.fresh && b.waterTempF != null ? `Water ${Math.round(b.waterTempF)}°F` : '';
      const obsTxt = b.fresh && b.observedAt ? `Obs ${formatObsTime(b.observedAt)}` : '';

      marker.bindPopup(`
        <div class="popup-title">${esc(b.name)} Buoy</div>
        <div class="popup-sub">${esc(waveTxt)}</div>
        ${windTxt || tempTxt ? `<div class="popup-sub">${esc([windTxt, tempTxt].filter(Boolean).join(' · '))}</div>` : ''}
        <div class="popup-sub">${esc([obsTxt, `GLOS ${b.orgId}`].filter(Boolean).join(' · '))}</div>
      `);
      marker.addTo(layerGroup);
    });
  }

  function notify() {
    if (typeof onUpdateCb === 'function') onUpdateCb(state);
  }

  function setOnUpdate(fn) {
    onUpdateCb = fn;
  }

  function init(leafletMap) {
    map = leafletMap;
    layerGroup = L.layerGroup();
    if (state.visible) layerGroup.addTo(map);
    map.on('zoomend', () => requestAnimationFrame(renderMarkers));
  }

  function setVisible(visible) {
    state.visible = visible;
    if (!map || !layerGroup) return;
    if (visible && !map.hasLayer(layerGroup)) layerGroup.addTo(map);
    if (!visible && map.hasLayer(layerGroup)) map.removeLayer(layerGroup);
    if (visible && !state.buoys.length) {
      state.status = 'loading';
      notify();
      refresh();
    } else {
      renderMarkers();
      notify();
    }
  }

  async function refresh() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const res = await fetch(LATEST_URL, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) throw new Error('GLOS HTTP ' + res.status);
      const all = await res.json();
      if (!Array.isArray(all)) throw new Error('Unexpected GLOS payload');

      const byId = new Map(all.map((d) => [Number(d.obs_dataset_id), d.parameters || []]));
      const now = Date.now();

      const buoys = window.UP_CONFIG.glosBuoys.map((cfg) => {
        const paramList = byId.get(cfg.id) || [];
        const pMap = cfg.params || {};
        const waveObj = readFreshParam(paramList, pMap.wave, now);
        const waterObj = readFreshParam(paramList, pMap.water, now);
        const windObj = readFreshParam(paramList, pMap.wind, now);

        const freshTs = [waveObj?.isFresh ? waveObj.tsMs : null, waterObj?.isFresh ? waterObj.tsMs : null, windObj?.isFresh ? windObj.tsMs : null].filter(Boolean);
        const anyTs = [waveObj?.tsMs, waterObj?.tsMs, windObj?.tsMs].filter(Boolean);
        const fresh = freshTs.length > 0;
        const observedAt = fresh ? Math.max(...freshTs) : anyTs.length ? Math.max(...anyTs) : null;

        return {
          id: cfg.id,
          name: cfg.name,
          lat: cfg.lat,
          lon: cfg.lon,
          orgId: cfg.orgId,
          waveFt: waveObj && waveObj.isFresh ? toFeet(waveObj.value) : null,
          waterTempF: waterObj && waterObj.isFresh ? toFahrenheit(waterObj.value) : null,
          windMph: windObj && windObj.isFresh ? toMph(windObj.value) : null,
          observedAt,
          fresh,
          recent: fresh,
          active: fresh
        };
      });

      buoys.sort((a, b) => {
        if (a.fresh !== b.fresh) return a.fresh ? -1 : 1;
        return (b.observedAt || 0) - (a.observedAt || 0);
      });

      state.buoys = buoys;
      state.updatedAt = Date.now();
      state.status = 'ok';
      window.UP_STORE.saveCache('buoys', state.buoys);
    } catch {
      clearTimeout(timer);
      const cached = window.UP_STORE.loadCache('buoys');
      if (cached && Array.isArray(cached.payload) && cached.payload.length) {
        state.buoys = cached.payload;
        state.updatedAt = cached.updatedAt;
        state.status = 'offline';
      } else {
        state.status = 'unavailable';
      }
    }
    renderMarkers();
    notify();
    return state;
  }

  return {
    init,
    setVisible,
    setOnUpdate,
    refresh,
    relayout: () => requestAnimationFrame(renderMarkers),
    formatObsTime,
    getState: () => state
  };
})();
