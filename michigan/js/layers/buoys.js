/* UP Live Map — Lake Observations Layer (GLOS Buoys + NWS Coastal Shore Stations) */
window.UP_LAYERS = window.UP_LAYERS || {};

window.UP_LAYERS.buoys = (function () {
  const LATEST_URL = 'https://seagull-api.glos.org/api/v2/obs-latest';
  const FRESH_MS = 6 * 3600000; // Per-observation freshness threshold: 6 hours
  const MAX_PULSES = 4;

  let map = null;
  let layerGroup = null;
  let onUpdateCb = null;
  const prevReadings = new Map();
  let pulsedKeys = new Set();

  let state = {
    status: 'idle', // idle | loading | ok | offline | unavailable
    updatedAt: null,
    buoys: [],
    shoreStations: [],
    visible: false
  };

  function toFahrenheit(raw) {
    if (raw == null || !Number.isFinite(Number(raw))) return null;
    const v = Number(raw);
    const c = v > 150 ? v - 273.15 : v;
    return (c * 9) / 5 + 32;
  }

  function celsiusToF(c) {
    if (c == null || !Number.isFinite(Number(c))) return null;
    return (Number(c) * 9) / 5 + 32;
  }

  function toFeet(meters) {
    if (meters == null || !Number.isFinite(Number(meters))) return null;
    return Number(meters) * 3.28084;
  }

  function toMph(mps) {
    if (mps == null || !Number.isFinite(Number(mps))) return null;
    return Number(mps) * 2.23694;
  }

  function kmhToMph(kmh) {
    if (kmh == null || !Number.isFinite(Number(kmh))) return null;
    return Number(kmh) * 0.621371;
  }

  function degToCompass(deg) {
    if (deg == null || !Number.isFinite(Number(deg))) return '';
    const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
    return dirs[Math.round((((Number(deg) % 360) + 360) % 360) / 22.5) % 16];
  }

  function formatObsTime(ms) {
    if (!ms) return 'No recent data';
    const d = new Date(ms);
    const ageHrs = (Date.now() - ms) / 3600000;
    if (ageHrs <= 6) {
      const t = d.toLocaleTimeString('en-US', {
        timeZone: 'America/Detroit',
        hour: 'numeric',
        minute: '2-digit'
      });
      return `${t} ET`;
    }
    return d.toLocaleString('en-US', {
      timeZone: 'America/Detroit', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
    }) + ' ET';
  }

  function savedReading(row) {
    if (!row.saved || !row.observedAt) return '';
    return [
      Number.isFinite(row.waveFt) ? `${row.waveFt.toFixed(1)} ft waves` : '',
      Number.isFinite(row.windMph) ? `${Math.round(row.windMph)} mph wind` : '',
      Number.isFinite(row.waterTempF) ? `${Math.round(row.waterTempF)}°F water` : '',
      Number.isFinite(row.tempF ?? row.airTempF) ? `${Math.round(row.tempF ?? row.airTempF)}°F air` : ''
    ].filter(Boolean).join(' · ');
  }

  function readFreshParam(paramList, paramId, now) {
    if (!paramId || !Array.isArray(paramList)) return null;
    const entry = paramList.find((p) => Number(p.parameter_id) === Number(paramId));
    if (!entry || !Array.isArray(entry.observations) || !entry.observations.length) return null;
    const obs = entry.observations[0];
    if (!obs || obs.value == null || !Number.isFinite(Number(obs.value))) return null;
    const tsMs = obs.timestamp ? Number(obs.timestamp) * 1000 : null;
    const isFresh = !!(tsMs && tsMs <= now && now - tsMs <= FRESH_MS);
    return { value: Number(obs.value), tsMs, isFresh };
  }

  function avoidObstacles(lat, lon, placed, mapRect) {
    const zoom = map.getZoom();
    if (zoom > 10) return [0, 0];

    const pt = map.latLngToContainerPoint([lat, lon]);
    const bx = mapRect.left + pt.x;
    const by = mapRect.top + pt.y;
    const minDist = 34;

    const hits = (cx, cy) => placed.some((o) => Math.hypot(cx - o.x, cy - o.y) < (o.r || minDist));
    if (!hits(bx, by)) {
      placed.push({ x: bx, y: by, r: 22 });
      return [0, 0];
    }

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

  // Keep observation popups and ripples intact when only the viewport changed.
  // Each refresh produces new row objects, replacing the corresponding markers.
  const markers = new Map();
  function renderMarkers() {
    if (!layerGroup || !map) return;
    if (!state.visible) {
      layerGroup.clearLayers();
      markers.clear();
      return;
    }
    const mapRect = map.getContainer().getBoundingClientRect();
    const stale = new Set(markers.keys());
    function reposition(row, dx, dy) {
      const marker = markers.get(row);
      if (!marker) return false;
      stale.delete(row);
      const dot = marker.getElement()?.firstElementChild;
      if (dot) dot.style.transform = `translate(${dx}px,${dy}px)`;
      return true;
    }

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

    // 1. GLOS Offshore Buoys (ripple ONLY when fresh wave measurement exists)
    state.buoys.forEach((b) => {
      if (!b.fresh && zoom <= 7) return;

      const hasMeasuredWave = b.fresh && b.waveFt != null;
      const size = hasMeasuredWave ? Math.round(Math.max(13, Math.min(24, 12 + b.waveFt * 2.8))) : b.fresh ? 13 : 11;
      const rippleDur = hasMeasuredWave
        ? b.waveFt >= 4 ? '1.3s' : b.waveFt >= 2 ? '2.0s' : '3.0s'
        : '';
      const rippleScale = hasMeasuredWave
        ? b.waveFt >= 4 ? '2.6' : b.waveFt >= 2 ? '2.2' : '1.8'
        : '1.8';
      const [dx, dy] = avoidObstacles(b.lat, b.lon, obstacles, mapRect);
      if (reposition(b, dx, dy)) return;
      const justUpdated = pulsedKeys.has('buoy:' + b.id);

      const cls = [
        'buoy-dot',
        b.fresh ? '' : 'buoy-stale',
        hasMeasuredWave ? 'buoy-wave-active' : '',
        justUpdated ? 'live-pulse' : ''
      ].filter(Boolean).join(' ');

      const dot = L.DomUtil.create('div', cls);
      dot.style.width = dot.style.height = size + 'px';
      dot.style.transform = `translate(${dx}px,${dy}px)`;
      if (hasMeasuredWave) {
        dot.style.setProperty('--ripple-dur', rippleDur);
        dot.style.setProperty('--ripple-scale', rippleScale);
      }

      const icon = L.divIcon({
        className: 'buoy-icon-wrap',
        html: dot,
        iconSize: [0, 0],
        iconAnchor: [0, 0]
      });
      const marker = L.marker([b.lat, b.lon], { icon, zIndexOffset: b.fresh ? 240 : 120 });

      const primaryLine = hasMeasuredWave
        ? `${b.waveFt.toFixed(1)} ft waves (observed)`
        : b.fresh && b.airTempF != null
        ? `Air ${Math.round(b.airTempF)}°F (no wave sensor)`
        : b.fresh
        ? 'Active station (no wave reading)'
        : b.observedAt
        ? `Stale (${formatObsTime(b.observedAt)})`
        : 'No recent data';
      const detailParts = savedReading(b) ? [savedReading(b)] : [];
      if (b.fresh && b.windMph != null) detailParts.push(`Wind ${Math.round(b.windMph)} mph`);
      if (b.fresh && b.waterTempF != null) detailParts.push(`Water ${Math.round(b.waterTempF)}°F`);
      if (b.fresh && b.airTempF != null && hasMeasuredWave) detailParts.push(`Air ${Math.round(b.airTempF)}°F`);
      const obsTxt = b.fresh && b.observedAt ? `Obs ${formatObsTime(hasMeasuredWave ? b.waveAt : b.observedAt)}` : '';
      const ndbcLink = b.ndbcId
        ? `<div class="popup-links"><a class="popup-link" href="https://www.ndbc.noaa.gov/station_page.php?station=${esc(b.ndbcId)}" target="_blank" rel="noopener noreferrer">NDBC ${esc(b.ndbcId)} ↗</a></div>`
        : '';

      marker.bindPopup(`
        <div class="popup-title">${esc(b.name)} Buoy</div>
        <div class="popup-sub">${esc(primaryLine)}</div>
        ${detailParts.length ? `<div class="popup-sub">${esc(detailParts.join(' · '))}</div>` : ''}
        <div class="popup-sub">${esc([obsTxt, `GLOS ${b.orgId}`].filter(Boolean).join(' · '))}</div>
        ${ndbcLink}
      `);
      marker.addTo(layerGroup);
      markers.set(b, marker);
    });

    // 2. NWS Coastal Shore Stations (year-round wind & air temp)
    state.shoreStations.forEach((s) => {
      if (!s.fresh && zoom <= 7) return;
      const [dx, dy] = avoidObstacles(s.lat, s.lon, obstacles, mapRect);
      if (reposition(s, dx, dy)) return;
      const justUpdated = pulsedKeys.has('shore:' + s.id);
      const cls = ['buoy-dot', 'shore-dot', s.fresh ? '' : 'buoy-stale', justUpdated ? 'live-pulse' : '']
        .filter(Boolean)
        .join(' ');
      const dot = L.DomUtil.create('div', cls);
      dot.style.width = dot.style.height = '12px';
      dot.style.transform = `translate(${dx}px,${dy}px)`;
      const icon = L.divIcon({
        className: 'buoy-icon-wrap',
        html: dot,
        iconSize: [0, 0],
        iconAnchor: [0, 0]
      });
      const marker = L.marker([s.lat, s.lon], { icon, zIndexOffset: s.fresh ? 230 : 115 });

      const windDir = degToCompass(s.windDir);
      const windPart = s.fresh && s.windMph != null
        ? `Wind ${windDir ? windDir + ' ' : ''}${Math.round(s.windMph)} mph${s.gustMph != null ? ` (gust ${Math.round(s.gustMph)})` : ''}`
        : s.fresh
        ? 'Wind not reported'
        : s.observedAt
        ? `Stale (${formatObsTime(s.observedAt)})`
        : 'No recent data';
      const tempPart = s.fresh && s.tempF != null ? `Air ${Math.round(s.tempF)}°F` : savedReading(s);
      const obsTxt = s.fresh && s.observedAt ? `Obs ${formatObsTime(s.observedAt)}` : '';
      const ndbcLink = s.ndbcId
        ? `<div class="popup-links"><a class="popup-link" href="https://www.ndbc.noaa.gov/station_page.php?station=${esc(s.ndbcId)}" target="_blank" rel="noopener noreferrer">NDBC ${esc(s.ndbcId)} ↗</a></div>`
        : '';

      marker.bindPopup(`
        <div class="popup-title">${esc(s.name)} (Shore)</div>
        <div class="popup-sub">${esc(windPart)}</div>
        ${tempPart ? `<div class="popup-sub">${esc(tempPart)}</div>` : ''}
        <div class="popup-sub">${esc([obsTxt, `NWS ${s.id}`].filter(Boolean).join(' · '))}</div>
        ${ndbcLink}
      `);
      marker.addTo(layerGroup);
      markers.set(s, marker);
    });

    stale.forEach((row) => {
      layerGroup.removeLayer(markers.get(row));
      markers.delete(row);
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
    if (visible && (!state.updatedAt || Date.now() - state.updatedAt >= window.UP_CONFIG.refreshIntervalMs)) {
      state.status = 'loading';
      notify();
      refresh();
    } else {
      renderMarkers();
      notify();
    }
  }

  async function fetchShoreStation(cfg, now) {
    try {
      const json = await window.UP_STORE.fetchJson(
        `https://api.weather.gov/stations/${encodeURIComponent(cfg.id)}/observations/latest`, 8000);
      const p = (json && json.properties) || {};
      const tsMs = p.timestamp ? Date.parse(p.timestamp) : null;
      if (!Number.isFinite(tsMs) || tsMs > now) return null;
      const fresh = now - tsMs <= FRESH_MS;
      const rawTemp = p.temperature && p.temperature.value;
      const rawWind = p.windSpeed && p.windSpeed.value;
      const rawGust = p.windGust && p.windGust.value;
      const rawDir = p.windDirection && p.windDirection.value;
      const windUnit = p.windSpeed && p.windSpeed.unitCode;
      const gustUnit = p.windGust && p.windGust.unitCode;

      const parseSpeed = (val, unit) => {
        if (val == null || !Number.isFinite(Number(val))) return null;
        if (String(unit || '').includes('m_s')) return toMph(val);
        return kmhToMph(val);
      };

      return {
        id: cfg.id,
        name: cfg.name,
        lake: cfg.lake,
        lat: cfg.lat,
        lon: cfg.lon,
        ndbcId: cfg.ndbcId || null,
        tempF: fresh ? celsiusToF(rawTemp) : null,
        windMph: fresh ? parseSpeed(rawWind, windUnit) : null,
        gustMph: fresh ? parseSpeed(rawGust, gustUnit) : null,
        windDir: fresh && rawDir != null && Number.isFinite(Number(rawDir)) ? Number(rawDir) : null,
        observedAt: tsMs && Number.isFinite(tsMs) ? tsMs : null,
        fresh
      };
    } catch {
      return null;
    }
  }

  function computeChangedPulses(buoys, shores) {
    const nextPulses = new Set();
    const record = (key, sig) => {
      const prev = prevReadings.get(key);
      prevReadings.set(key, sig);
      if (prev !== undefined && prev !== sig && nextPulses.size < MAX_PULSES) {
        nextPulses.add(key);
      }
    };
    buoys.forEach((b) => {
      if (!b.fresh) return;
      record('buoy:' + b.id, `${b.waveFt ?? ''}|${b.waterTempF ?? ''}|${b.windMph ?? ''}|${b.observedAt ?? ''}`);
    });
    shores.forEach((s) => {
      if (!s.fresh) return;
      record('shore:' + s.id, `${s.windMph ?? ''}|${s.tempF ?? ''}|${s.observedAt ?? ''}`);
    });
    return nextPulses;
  }

  let pending;
  function refresh() {
    if (!pending) pending = loadObservations().finally(() => { pending = null; });
    return pending;
  }

  async function loadObservations() {
    const now = Date.now();
    const glosTask = (async () => {
      try {
        const all = await window.UP_STORE.fetchJson(LATEST_URL, 10000);
        if (!Array.isArray(all) || !all.length) throw new Error('Unexpected GLOS payload');

        const byId = new Map(all.map((d) => [Number(d.obs_dataset_id), d.parameters || []]));
        if (!window.UP_CONFIG.glosBuoys.some((b) => byId.has(b.id))) throw new Error('Missing stations');
        const buoys = window.UP_CONFIG.glosBuoys.map((cfg) => {
          const paramList = byId.get(cfg.id) || [];
          const pMap = cfg.params || {};
          const waveObj = readFreshParam(paramList, pMap.wave, now);
          const waterObj = readFreshParam(paramList, pMap.water, now);
          const windObj = readFreshParam(paramList, pMap.wind, now);
          const airObj = readFreshParam(paramList, pMap.airTemp, now);

          const freshTs = [
            waveObj && waveObj.isFresh ? waveObj.tsMs : null,
            waterObj && waterObj.isFresh ? waterObj.tsMs : null,
            windObj && windObj.isFresh ? windObj.tsMs : null,
            airObj && airObj.isFresh ? airObj.tsMs : null
          ].filter(Boolean);
          const anyTs = [
            waveObj && waveObj.tsMs,
            waterObj && waterObj.tsMs,
            windObj && windObj.tsMs,
            airObj && airObj.tsMs
          ].filter(Boolean);
          const fresh = freshTs.length > 0;
          const observedAt = fresh ? Math.max(...freshTs) : anyTs.length ? Math.max(...anyTs) : null;

          return {
            id: cfg.id,
            name: cfg.name,
            lake: cfg.lake || 'superior',
            lat: cfg.lat,
            lon: cfg.lon,
            orgId: cfg.orgId,
            ndbcId: cfg.ndbcId || null,
            waveAt: waveObj?.tsMs || null,
            waveFt: waveObj && waveObj.isFresh ? toFeet(waveObj.value) : null,
            waterTempF: waterObj && waterObj.isFresh ? toFahrenheit(waterObj.value) : null,
            windMph: windObj && windObj.isFresh ? toMph(windObj.value) : null,
            airTempF: airObj && airObj.isFresh ? toFahrenheit(airObj.value) : null,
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
        return { ok: true, buoys };
      } catch {
        return { ok: false, buoys: null };
      }
    })();

    const shoreCfgs = window.UP_CONFIG.coastalStations || [];
    const shoreTask = Promise.all(shoreCfgs.map((c) => fetchShoreStation(c, now))).then((results) => {
      const valid = results.filter(Boolean);
      valid.sort((a, b) => {
        if (a.fresh !== b.fresh) return a.fresh ? -1 : 1;
        return (b.observedAt || 0) - (a.observedAt || 0);
      });
      return valid;
    });

    const [glosOut, shoreOut] = await Promise.all([glosTask, shoreTask]);

    // A failed source must never inherit a new observation time or an animated marker.
    const cached = window.UP_STORE.loadCache('buoys');
    const old = cached?.payload;
    const saved = (rows) => (Array.isArray(rows) ? rows : []).map((row) => ({
      ...row, saved: true, fresh: false, recent: false, active: false
    }));
    state.buoys = glosOut.ok ? glosOut.buoys : saved(Array.isArray(old) ? old : old?.buoys);
    const missing = saved(old?.shoreStations).filter((s) => !shoreOut.some((item) => item.id === s.id));
    state.shoreStations = shoreOut.concat(missing);
    const anyLive = glosOut.ok || shoreOut.length > 0;
    state.updatedAt = anyLive ? now : cached?.updatedAt || null;
    state.status = anyLive
      ? glosOut.ok && shoreOut.length === shoreCfgs.length ? 'ok' : 'partial'
      : state.buoys.length || missing.length ? 'offline' : 'unavailable';
    pulsedKeys = computeChangedPulses(state.buoys, state.shoreStations);
    if (anyLive) window.UP_STORE.saveCache('buoys', { buoys: state.buoys, shoreStations: state.shoreStations });

    renderMarkers();
    if (pulsedKeys.size) {
      setTimeout(() => {
        pulsedKeys = new Set();
      }, 1700);
    }
    notify();
    return state;
  }

  return {
    init,
    setVisible,
    setOnUpdate,
    refresh,
    relayout: () => requestAnimationFrame(renderMarkers),
    savedReading,
    formatObsTime,
    degToCompass,
    getState: () => state
  };
})();
