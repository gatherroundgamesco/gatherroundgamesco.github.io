/* UP Live Map — Great Lakes Maritime Module
 * - NWS Marine Forecasts (numeric wave/wind gridpoints + nearshore text products)
 * - US National Ice Center / NWS Ice Cover polygons (poly_type='I' only, pale cyan)
 * - Bundled Underwater Preserves & Shipwrecks (lazy-loaded static GeoJSON)
 * - CHS IWLS Canadian Water Levels (Gros Cap & Soo Above Locks) + NOAA CO-OPS station links
 * - Beach Hazards / Rip Currents summary + Vessel / Soo Locks external links
 */
window.UP_LAYERS = window.UP_LAYERS || {};

window.UP_LAYERS.marine = (function () {
  const { fetchJson, validPolygon, safeHref } = window.UP_STORE;
  const NIC_ICE_URL =
    'https://mapservices.weather.noaa.gov/vector/rest/services/obs/usnic_greatlakes_ice_chart/MapServer/0/query' +
    '?where=poly_type%3D%27I%27' +
    '&outFields=icecode,ct,sa,poly_type,idp_filedate' +
    '&geometry=-92,45,-82,49&geometryType=esriGeometryEnvelope&inSR=4326' +
    '&spatialRel=esriSpatialRelIntersects&outSR=4326&maxAllowableOffset=0.01&f=geojson';

  const FORECAST_TTL_MS = 10 * 60 * 1000;
  const ICE_TTL_MS = 30 * 60 * 1000;
  const WL_TTL_MS = 10 * 60 * 1000;

  let map = null;
  let onUpdateCb = null;
  let forecastCell = null;
  let focusCell;
  let selectedLake = 'superior';
  let waterTabLoaded = false;

  // Map layers (all off by default, lazy-loaded)
  let iceLayer = null;
  let preservesLayer = null;
  let wrecksLayer = null;

  const toggleState = {
    ice: false,
    preserves: false,
    wrecks: false
  };

  const lakeForecasts = {}; // lakeId -> { status, updatedAt, grid, nshText, nshIssued, nshOffice }
  let iceState = { status: 'idle', updatedAt: null, fileDate: null, featureCount: 0, geojson: null };
  let waterLevelState = { status: 'idle', updatedAt: null, gauges: [] };
  let preservesGeojson = null;
  let wrecksGeojson = null;

  function esc(s) {
    return window.UP_STORE ? window.UP_STORE.escapeHtml(s) : String(s || '');
  }

  function degToCompass(deg) {
    if (deg == null || !Number.isFinite(Number(deg))) return '';
    const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
    return dirs[Math.round((((Number(deg) % 360) + 360) % 360) / 22.5) % 16];
  }

  function parseIsoDurationMs(dur) {
    if (!dur) return 3600000;
    const m = String(dur).match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/);
    if (!m) return 3600000;
    const days = Number(m[1] || 0);
    const hrs = Number(m[2] || 0);
    const mins = Number(m[3] || 0);
    return ((days * 24 + hrs) * 60 + mins) * 60000 || 3600000;
  }

  function pickGridValue(series, targetMs) {
    if (!series || !Array.isArray(series.values) || !series.values.length) return null;
    for (let i = 0; i < series.values.length; i++) {
      const item = series.values[i];
      if (!item || item.value == null || !Number.isFinite(Number(item.value))) continue;
      const parts = String(item.validTime || '').split('/');
      const startMs = Date.parse(parts[0]);
      if (!Number.isFinite(startMs)) continue;
      const durMs = parseIsoDurationMs(parts[1]);
      if (targetMs >= startMs && targetMs < startMs + durMs) {
        return Number(item.value);
      }
    }
    return null;
  }

  function maxGridValueWindow(series, startMs, endMs) {
    if (!series || !Array.isArray(series.values)) return null;
    let maxVal = null;
    for (let i = 0; i < series.values.length; i++) {
      const item = series.values[i];
      if (!item || item.value == null || !Number.isFinite(Number(item.value))) continue;
      const parts = String(item.validTime || '').split('/');
      const sMs = Date.parse(parts[0]);
      if (!Number.isFinite(sMs)) continue;
      const eMs = sMs + parseIsoDurationMs(parts[1]);
      if (eMs > startMs && sMs < endMs) {
        const v = Number(item.value);
        if (maxVal === null || v > maxVal) maxVal = v;
      }
    }
    return maxVal;
  }

  function speedToMph(val, uom) {
    if (val == null || !Number.isFinite(val)) return null;
    const u = String(uom || '');
    if (u.includes('m_s')) return val * 2.23694;
    if (u.includes('kt')) return val * 1.15078;
    return val * 0.621371; // wmoUnit:km_h-1
  }

  function metersToFt(val, uom) {
    if (val == null || !Number.isFinite(val)) return null;
    const u = String(uom || '');
    if (u.includes('ft')) return val;
    return val * 3.28084;
  }

  function formatEtTime(ms) {
    if (!ms || !Number.isFinite(ms)) return '';
    return new Date(ms).toLocaleString('en-US', {
      timeZone: 'America/Detroit',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    }) + ' ET';
  }

  function decodeSigridCt(ct) {
    const code = String(ct || '').trim();
    const mapCt = {
      '00': 'Open water (< 1/10)',
      '01': '< 1/10 ice',
      '02': 'Bergy water',
      '10': '1/10 ice cover',
      '20': '2/10 ice cover',
      '30': '3/10 ice cover',
      '40': '4/10 ice cover',
      '50': '5/10 ice cover',
      '60': '6/10 ice cover',
      '70': '7/10 ice cover',
      '80': '8/10 ice cover',
      '90': '9/10 ice cover',
      '91': '9+/10 ice cover',
      '92': '10/10 fast/consolidated ice',
      '13': '1–3/10 ice cover',
      '24': '2–4/10 ice cover',
      '35': '3–5/10 ice cover',
      '46': '4–6/10 ice cover',
      '57': '5–7/10 ice cover',
      '68': '6–8/10 ice cover',
      '79': '7–9/10 ice cover',
      '81': '8–10/10 ice cover',
      '99': 'Unknown concentration'
    };
    if (Object.prototype.hasOwnProperty.call(mapCt, code)) return mapCt[code];
    return code ? `SIGRID code ${code}` : 'Ice analyzed';
  }

  function iceFillOpacity(ct) {
    const n = Number(ct);
    if (!Number.isFinite(n) || n <= 10) return 0.22;
    if (n <= 40) return 0.34;
    if (n <= 70) return 0.46;
    return 0.58;
  }

  function notify() {
    const msg = document.getElementById('marine-status');
    if (msg) {
      const issues = [];
      if (toggleState.ice && iceState.status !== 'ok') issues.push(
        iceState.status === 'loading' ? 'Loading ice chart…' :
        iceState.geojson ? 'Saved ice chart · ' + formatEtTime(iceState.fileDate || iceState.updatedAt) : 'Ice chart unavailable');
      if (toggleState.ice && iceState.status === 'ok') issues.push(
        iceState.featureCount ? 'USNIC ice chart · ' + formatEtTime(iceState.fileDate || iceState.updatedAt) : 'No analyzed ice polygons');
      if (toggleState.preserves && preservesGeojson === false) issues.push('Preserves unavailable');
      if (toggleState.wrecks && wrecksGeojson === false) issues.push('Shipwrecks unavailable');
      msg.textContent = issues.join(' · ');
      msg.hidden = !issues.length;
    }
    if (typeof onUpdateCb === 'function') onUpdateCb();
  }

  /* =========================================================
     1. NWS Marine Forecasts (Gridpoints + Nearshore Text)
     ========================================================= */
  async function loadLakeForecast(lakeId, force) {
    const cfg = window.UP_CONFIG.marineLakes && window.UP_CONFIG.marineLakes[lakeId];
    if (!cfg) return;
    const existing = lakeForecasts[lakeId];
    if (existing?.status === 'loading') return;
    if (!force && existing && existing.status === 'ok' && Date.now() - existing.updatedAt < FORECAST_TTL_MS) {
      return;
    }

    lakeForecasts[lakeId] = {
      ...(existing || {}),
      status: 'loading'
    };
    notify();

    const now = Date.now();
    const fetchGrid = async () => {
      try {
        const json = await fetchJson(cfg.gridUrl);
        const p = (json && json.properties) || {};
        const waveNowM = pickGridValue(p.waveHeight, now);
        const waveMax12M = maxGridValueWindow(p.waveHeight, now, now + 12 * 3600000);
        const windNow = pickGridValue(p.windSpeed, now);
        const gustNow = pickGridValue(p.windGust, now);
        const gustMax12 = maxGridValueWindow(p.windGust, now, now + 12 * 3600000);
        const windDir = pickGridValue(p.windDirection, now);

        if ([waveNowM, waveMax12M, windNow, gustNow, gustMax12].every((v) => v == null)) return null;
        return {
          waveNowFt: metersToFt(waveNowM, p.waveHeight && p.waveHeight.uom),
          waveMax12Ft: metersToFt(waveMax12M, p.waveHeight && p.waveHeight.uom),
          windNowMph: speedToMph(windNow, p.windSpeed && p.windSpeed.uom),
          gustNowMph: speedToMph(gustNow, p.windGust && p.windGust.uom),
          gustMax12Mph: speedToMph(gustMax12, p.windGust && p.windGust.uom),
          windDir,
          wavePeriod: pickGridValue(p.wavePeriod, now)
        };
      } catch {
        return null;
      }
    };

    const fetchNearshoreText = async () => {
      try {
        const listJson = await fetchJson(`https://api.weather.gov/products/types/NSH/locations/${cfg.nshOffice}`, 8000);
        const newest = Array.isArray(listJson['@graph']) && listJson['@graph'][0];
        if (!newest || !newest.id) return null;

        const prodJson = await fetchJson(`https://api.weather.gov/products/${encodeURIComponent(newest.id)}`, 8000);
        if (typeof prodJson.productText !== 'string' || !prodJson.productText.trim()) return null;
        return {
          text: String(prodJson.productText || '').trim(),
          issued: prodJson.issuanceTime || newest.issuanceTime || null,
          office: prodJson.issuingOffice || newest.issuingOffice || cfg.nshOffice
        };
      } catch {
        return null;
      }
    };

    const [grid, nsh] = await Promise.all([fetchGrid(), fetchNearshoreText()]);

    // Cache each independent result without advancing the timestamp of a failed feed.
    const key = 'marine-fc:' + lakeId;
    const cached = window.UP_STORE.loadCache(key);
    const old = cached?.payload || {};
    const payload = {
      grid: grid || old.grid,
      gridAt: grid ? now : old.gridAt || cached?.updatedAt,
      nshText: nsh?.text || old.nshText,
      nshIssued: nsh ? nsh.issued : old.nshIssued,
      nshOffice: nsh ? nsh.office : old.nshOffice
    };
    const status = grid && nsh ? 'ok' : grid || nsh ? 'partial' :
      payload.grid || payload.nshText ? 'offline' : 'unavailable';
    lakeForecasts[lakeId] = {
      ...payload, status, updatedAt: grid || nsh ? now : cached?.updatedAt,
      savedGrid: !grid && !!payload.grid, savedText: !nsh && !!payload.nshText
    };
    if (grid || nsh) window.UP_STORE.saveCache(key, payload);
    notify();
  }

  /* =========================================================
     2. Canadian IWLS Water Levels (Gros Cap & Soo Above Locks)
     ========================================================= */
  async function loadWaterLevels(force) {
    if (waterLevelState.status === 'loading') return;
    if (!force && waterLevelState.status === 'ok' && Date.now() - waterLevelState.updatedAt < WL_TTL_MS) {
      return;
    }
    const cfgs = window.UP_CONFIG.canadaWaterLevels || [];
    if (!cfgs.length) return;
    waterLevelState.status = 'loading';
    notify();

    const toDate = new Date();
    const fromDate = new Date(toDate.getTime() - 6 * 3600000);
    const fromIso = fromDate.toISOString().replace(/\.\d{3}Z$/, 'Z');
    const toIso = toDate.toISOString().replace(/\.\d{3}Z$/, 'Z');

    const results = await Promise.all(
      cfgs.map(async (g) => {
        try {
          const url = `https://api-iwls.dfo-mpo.gc.ca/api/v1/stations/${encodeURIComponent(g.id)}/data?time-series-code=wlo&from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}`;
          const arr = await fetchJson(url, 8000);
          if (!Array.isArray(arr)) return null;
          const readings = arr.filter((r) => Number.isFinite(r?.value) &&
            Date.parse(r.eventDate) >= fromDate && Date.parse(r.eventDate) <= toDate)
            .sort((a, b) => Date.parse(a.eventDate) - Date.parse(b.eventDate));
          if (!readings.length) return null;
          const latest = readings[readings.length - 1];
          const first = readings[0];
          const valM = latest.value;
          const igldM = g.igldOffsetM != null ? g.igldOffsetM + valM : null;
          const deltaCm = Date.parse(latest.eventDate) - Date.parse(first.eventDate) >= 5.9 * 3600000 ? (valM - Number(first.value)) * 100 : null;
          return {
            id: g.id,
            name: g.name,
            lake: g.lake,
            valueM: valM,
            igldM,
            deltaCm,
            eventDate: latest.eventDate || null
          };
        } catch {
          return null;
        }
      })
    );

    const valid = results.filter(Boolean);
    if (valid.length) {
      waterLevelState = { status: valid.length === cfgs.length ? 'ok' : 'partial', updatedAt: Date.now(), gauges: valid };
      window.UP_STORE.saveCache('canada-wl', valid);
    } else {
      const cached = window.UP_STORE.loadCache('canada-wl');
      if (cached && Array.isArray(cached.payload) && cached.payload.length) {
        waterLevelState = { status: 'offline', updatedAt: cached.updatedAt, gauges: cached.payload };
      } else {
        waterLevelState = { status: 'unavailable', updatedAt: null, gauges: [] };
      }
    }
    notify();
  }

  /* =========================================================
     3. US National Ice Center / NWS Ice Cover Layer (poly_type='I')
     ========================================================= */
  function renderIceLayer() {
    if (!map || !iceLayer) return;
    iceLayer.clearLayers();
    if (!toggleState.ice || !iceState.geojson || !Array.isArray(iceState.geojson.features)) return;

    const gl = L.geoJSON(iceState.geojson, {
      pane: 'icePane',
      filter: (f) => f && f.properties && String(f.properties.poly_type || '').toUpperCase() === 'I',
      style: (f) => {
        const ct = f && f.properties ? f.properties.ct : null;
        return {
          color: '#67e8f9',
          weight: 1.2,
          opacity: 0.85,
          fillColor: '#a5f3fc',
          fillOpacity: iceFillOpacity(ct)
        };
      },
      onEachFeature: (f, layer) => {
        const p = f.properties || {};
        const ctLabel = decodeSigridCt(p.ct);
        const dt = p.idp_filedate ? formatEtTime(Number(p.idp_filedate)) : '';
        layer.bindPopup(`
          <div class="popup-title">Great Lakes Ice Analysis</div>
          <div class="popup-sub">${esc(ctLabel)}</div>
          ${dt ? `<div class="popup-sub">${iceState.status === 'offline' ? 'Saved · ' : ''}USNIC / NWS chart · ${esc(dt)}</div>` : '<div class="popup-sub">USNIC / NWS daily chart</div>'}
          <div class="popup-sub" data-format="ice-caution">Satellite/analysis product — not safe-ice guidance for walking or travel.</div>
          <div class="popup-links"><a class="popup-link" href="https://coastwatch.glerl.noaa.gov/statistics/great-lakes-ice-concentration/" target="_blank" rel="noopener noreferrer">GLERL ice stats ↗</a></div>
        `);
      }
    });
    gl.addTo(iceLayer);
  }

  async function loadIce(force) {
    if (iceState.status === 'loading') return;
    if (!force && iceState.status === 'ok' && iceState.geojson && Date.now() - iceState.updatedAt < ICE_TTL_MS) {
      renderIceLayer();
      return;
    }
    iceState.status = 'loading';
    notify();

    try {
      const json = await fetchJson(NIC_ICE_URL, 11000);
      // ArcGIS REST can return HTTP 200 with an error object
      if (!json || json.error || json.exceededTransferLimit || !Array.isArray(json.features) || json.features.some((f) => !f?.properties?.poly_type)) {
        throw new Error((json && json.error && json.error.message) || 'Invalid NIC payload');
      }
      const iceOnly = json.features.filter(
        (f) => f && f.properties && String(f.properties.poly_type || '').toUpperCase() === 'I'
      );
      if (iceOnly.some((f) => !validPolygon(f.geometry))) throw new Error('Invalid ice geometry');
      const fileDate = Number(iceOnly[0]?.properties.idp_filedate) || null;
      iceState = {
        status: 'ok',
        updatedAt: Date.now(),
        fileDate,
        featureCount: iceOnly.length,
        geojson: { type: 'FeatureCollection', features: iceOnly }
      };
      window.UP_STORE.saveCache('marine-ice', iceState);
    } catch {
      const saved = window.UP_STORE.loadCache('marine-ice')?.payload;
      if (!iceState.geojson && Array.isArray(saved?.geojson?.features) &&
          saved.geojson.features.every((f) => validPolygon(f?.geometry))) iceState = saved;
      iceState.status = iceState.geojson ? 'offline' : 'unavailable';
    }
    renderIceLayer();
    notify();
  }

  /* =========================================================
     4. Bundled Underwater Preserves & Shipwrecks (Lazy-Loaded)
     ========================================================= */
  async function loadPreserves() {
    if (!preservesGeojson) {
      try {
        const data = await fetchJson('data/maritime/preserves.geojson');
        if (!Array.isArray(data.features)) throw new Error('Invalid history data');
        preservesGeojson = data;
      } catch {
        preservesGeojson = false;
      }
    }
    renderPreserves();
    notify();
  }

  function renderPreserves() {
    if (!map || !preservesLayer) return;
    preservesLayer.clearLayers();
    if (!toggleState.preserves || !preservesGeojson || !Array.isArray(preservesGeojson.features)) return;

    L.geoJSON(preservesGeojson, {
      pane: 'maritimePane',
      filter: (f) => validPolygon(f.geometry),
      style: {
        color: '#38bdf8',
        weight: 1.6,
        opacity: 0.78,
        dashArray: '5 4',
        fillColor: '#0ea5e9',
        fillOpacity: 0.12
      },
      onEachFeature: (f, layer) => {
        const p = f.properties || {};
        const acres = p.acres ? `~${Number(p.acres).toLocaleString()} acres` : '';
        const link = safeHref(p.url)
          ? `<div class="popup-links"><a class="popup-link" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">Preserve info ↗</a></div>`
          : '';
        layer.bindPopup(`
          <div class="popup-title">${esc(p.name || 'Underwater Preserve')}</div>
          ${p.summary ? `<div class="popup-sub">${esc(p.summary)}</div>` : ''}
          ${acres ? `<div class="popup-sub">Area: ${esc(acres)}</div>` : ''}
          <div class="popup-sub">MI DNR · Michigan Underwater Preserves Council &amp; Noble Odyssey Foundation</div>
          ${link}
        `);
      }
    }).addTo(preservesLayer);
  }

  async function loadWrecks() {
    if (!wrecksGeojson) {
      try {
        const data = await fetchJson('data/maritime/wrecks.geojson');
        if (!Array.isArray(data.features)) throw new Error('Invalid history data');
        wrecksGeojson = data;
      } catch {
        wrecksGeojson = false;
      }
    }
    renderWrecks();
    notify();
  }

  const wreckMarkers = new Map();
  function renderWrecks() {
    if (!map || !wrecksLayer) return;
    const stale = new Set(wreckMarkers.keys());
    if (!toggleState.wrecks || !wrecksGeojson || !Array.isArray(wrecksGeojson.features)) return;

    const bounds = map.getBounds().pad(0.15);
    const zoom = map.getZoom();
    const maxWrecks = zoom >= 10 ? 160 : zoom >= 8 ? 80 : 35;
    let shown = 0;

    // Show verified wrecks first at regional zoom
    const feats = [...wrecksGeojson.features].sort((a, b) => {
      const av = a.properties && a.properties.verified ? 0 : 1;
      const bv = b.properties && b.properties.verified ? 0 : 1;
      return av - bv;
    });

    for (let i = 0; i < feats.length && shown < maxWrecks; i++) {
      const f = feats[i];
      if (f?.geometry?.type !== 'Point' || !Array.isArray(f.geometry.coordinates) ||
          !f.geometry.coordinates.slice(0, 2).every(Number.isFinite) || f.geometry.coordinates.length < 2) continue;
      const [lon, lat] = f.geometry.coordinates;
      if (!bounds.contains([lat, lon])) continue;
      shown++;
      if (wreckMarkers.has(f)) {
        stale.delete(f);
        continue;
      }
      const p = f.properties || {};
      const iconHtml = window.UP_ICONS ? window.UP_ICONS.svg('wreck', 12) : '⚓';
      const cls = p.verified ? 'nat-marker nat-wreck' : 'nat-marker nat-wreck nat-wreck-approx';
      const icon = L.divIcon({
        className: 'nat-icon-wrap',
        html: `<div class="${cls}" data-fit-icon title="${esc(p.name || 'Shipwreck')}">${iconHtml}</div>`,
        iconSize: [20, 20],
        iconAnchor: [10, 10]
      });
      const m = L.marker([lat, lon], { icon, zIndexOffset: 155 });
      const meta = [p.vesselType, p.lostYr ? `Lost ${p.lostYr}` : '', p.depth ? `Depth ${p.depth} ft` : ''].filter(Boolean).join(' · ');
      const locLine = [p.location, p.preserve ? `${p.preserve} Preserve` : '', p.lake ? `Lake ${p.lake}` : ''].filter(Boolean).join(' · ');
      const verLine = p.verified
        ? 'Verified coordinates (MUPC 2020)'
        : 'Approximate location (unverified · MUPC 2020)';
      const diveParts = [];
      if (p.difficulty && p.difficulty !== 'NA') diveParts.push(`Scuba: ${p.difficulty}`);
      if (p.snorkel && String(p.snorkel).toLowerCase() === 'yes') diveParts.push('Snorkel/kayak accessible');

      m.bindPopup(`
        <div class="popup-title">${esc(p.name || 'Shipwreck')}</div>
        ${meta ? `<div class="popup-sub">${esc(meta)}</div>` : ''}
        ${locLine ? `<div class="popup-sub">${esc(locLine)}</div>` : ''}
        ${diveParts.length ? `<div class="popup-sub">${esc(diveParts.join(' · '))}</div>` : ''}
        <div class="popup-sub" data-tone="${p.verified ? '' : 'warn'}">${esc(verLine)}</div>
      `);
      m.addTo(wrecksLayer);
      wreckMarkers.set(f, m);
    }
    stale.forEach((f) => {
      wrecksLayer.removeLayer(wreckMarkers.get(f));
      wreckMarkers.delete(f);
    });
  }

  /* =========================================================
     5. Toggle Management & Lifecycle
     ========================================================= */
  function syncMarineChips() {
    document.querySelectorAll('[data-marine]').forEach((btn) => {
      const k = btn.dataset.marine;
      if (k in toggleState) {
        btn.setAttribute('aria-pressed', String(!!toggleState[k]));
      }
    });
  }

  function setMarineLayer(name, on) {
    if (!(name in toggleState)) return;
    toggleState[name] = !!on;
    syncMarineChips();

    if (!map) return;
    if (name === 'ice') {
      if (toggleState.ice) {
        if (!map.hasLayer(iceLayer)) iceLayer.addTo(map);
        loadIce(false);
      } else {
        if (map.hasLayer(iceLayer)) map.removeLayer(iceLayer);
        iceLayer.clearLayers();
      }
    } else if (name === 'preserves') {
      if (toggleState.preserves) {
        if (!map.hasLayer(preservesLayer)) preservesLayer.addTo(map);
        loadPreserves();
      } else {
        if (map.hasLayer(preservesLayer)) map.removeLayer(preservesLayer);
        preservesLayer.clearLayers();
      }
    } else if (name === 'wrecks') {
      if (toggleState.wrecks) {
        if (!map.hasLayer(wrecksLayer)) wrecksLayer.addTo(map);
        loadWrecks();
      } else {
        if (map.hasLayer(wrecksLayer)) map.removeLayer(wrecksLayer);
        wrecksLayer.clearLayers();
        wreckMarkers.clear();
      }
    }
    notify();
  }

  function clearForecastCell() {
    forecastCell?.remove();
    forecastCell = null;
  }

  function toggleForecastCell(button) {
    if (forecastCell) {
      clearForecastCell();
    } else {
      const cfg = window.UP_CONFIG.marineLakes[selectedLake];
      forecastCell = L.polygon(cfg.gridCell, {
        color: '#2dd4bf', weight: 3, fillOpacity: 0.22, interactive: false
      }).addTo(map);
      forecastCell.bindTooltip(`NWS forecast · ${cfg.label}`, {
        permanent: true, direction: 'center', className: 'forecast-cell-label'
      });
      focusCell(forecastCell.getBounds());
    }
    button.setAttribute('aria-pressed', String(!!forecastCell));
    button.querySelector('span').textContent = forecastCell ? 'Hide cell' : 'Show cell';
  }

  function setAllOff() {
    clearForecastCell();
    setMarineLayer('ice', false);
    setMarineLayer('preserves', false);
    setMarineLayer('wrecks', false);
  }

  function selectLake(lakeId) {
    if (!window.UP_CONFIG.marineLakes || !window.UP_CONFIG.marineLakes[lakeId]) return;
    if (selectedLake !== lakeId) clearForecastCell();
    selectedLake = lakeId;
    loadLakeForecast(lakeId, false);
    notify();
  }

  function ensureWaterTabLoaded() {
    if (!waterTabLoaded) {
      waterTabLoaded = true;
    }
    loadLakeForecast(selectedLake, false);
    loadWaterLevels(false);
  }

  async function refresh() {
    const tasks = [];
    if (waterTabLoaded) {
      tasks.push(loadLakeForecast(selectedLake, true));
      tasks.push(loadWaterLevels(true));
    }
    if (toggleState.ice) {
      tasks.push(loadIce(true));
    }
    await Promise.allSettled(tasks);
    return [
      ...(waterTabLoaded ? [lakeForecasts[selectedLake]?.status, waterLevelState.status] : []),
      ...(toggleState.ice ? [iceState.status] : [])
    ];
  }

  /* =========================================================
     6. "Lake Conditions" Card Renderer (Water Tab)
     ========================================================= */
  function renderLakeConditionsHtml() {
    const lakes = window.UP_CONFIG.marineLakes || {};
    const cfg = lakes[selectedLake] || lakes.superior;
    const fc = lakeForecasts[selectedLake] || { status: 'idle' };
    const alertsApi = window.UP_LAYERS && window.UP_LAYERS.alerts;
    const alertsState = alertsApi ? alertsApi.getState() : { status: 'idle' };
    const lakeWarnings = alertsApi && alertsApi.getMarineAlerts ? alertsApi.getMarineAlerts(cfg.zonePrefix) : [];
    const beachAlerts = alertsApi && alertsApi.getBeachAlerts ? alertsApi.getBeachAlerts() : [];

    // 1. Lake Selector Tabs
    const lakeBtns = Object.values(lakes)
      .map(
        (lk) =>
          `<button class="lake-seg-btn${lk.id === selectedLake ? ' active' : ''}" type="button" data-select-lake="${esc(lk.id)}" aria-pressed="${lk.id === selectedLake}">${esc(lk.label)}</button>`
      )
      .join('');

    // 2. Marine Warnings Banner (never describe absence of alerts as "safe")
    let warningsHtml = '';
    if (alertsState.status !== 'ok') {
      warningsHtml = '<div class="status-banner">Marine warning status unavailable or incomplete right now.</div>';
    }
    if (lakeWarnings.length) {
      warningsHtml += lakeWarnings
        .map(
          (w) => `
            <div class="marine-warn-row sev-${esc(String(w.severity || 'moderate').toLowerCase())}">
              <div class="marine-warn-title">${alertsState.status === 'offline' ? 'Saved · ' : ''}${esc(w.event)}</div>
              <div class="marine-warn-sub">${esc(w.areaDesc)}</div>
            </div>
          `
        )
        .join('');
    } else if (alertsState.status === 'ok') {
      warningsHtml = `<div class="marine-note-line">No NWS warnings returned for monitored ${esc(cfg.fullName)} zones. Check local conditions before launching.</div>`;
    }

    // 3. Numeric NWS Marine Forecast (Wind, Gusts, Waves)
    const g = fc.grid;
    const waveText = g && g.waveNowFt != null
      ? `${g.waveNowFt.toFixed(1)} ft`
      : '—';
    const windText = g && g.windNowMph != null
      ? `${degToCompass(g.windDir)} ${Math.round(g.windNowMph)} mph`.trim()
      : '—';
    const gustText = g && (g.gustMax12Mph != null || g.gustNowMph != null)
      ? `${Math.round(g.gustMax12Mph != null ? g.gustMax12Mph : g.gustNowMph)} mph`
      : '—';
    const fcFresh =
      fc.status === 'loading'
        ? 'Loading…'
        : fc.status === 'partial'
        ? 'Partial data'
        : fc.status === 'offline'
        ? 'Offline · saved'
        : fc.status === 'unavailable'
        ? 'Unavailable'
        : fc.updatedAt
        ? window.UP_STORE.formatAgo(fc.updatedAt)
        : 'NWS forecast';

    // 4. Collapsible Nearshore Text Forecast (escaped plain text)
    const nshSummaryHtml = fc.nshText
      ? `
        <details class="marine-details">
          <summary>${fc.savedText ? 'Saved · ' : ''}NWS nearshore forecast (${esc(fc.nshOffice || cfg.nshOffice)})</summary>
          ${fc.nshIssued ? `<div class="marine-issued">Issued ${esc(formatEtTime(Date.parse(fc.nshIssued)))}</div>` : ''}
          <pre class="marine-text-pre">${esc(fc.nshText)}</pre>
        </details>
      `
      : '';

    // 5. Beach & Rip Current Hazards Row
    let beachRowHtml = '';
    if (alertsState.status !== 'ok' && !beachAlerts.length) {
      beachRowHtml = '<div class="marine-subrow"><span>Beach &amp; rip hazards</span><span class="freshness-text">Alert data unavailable</span></div>';
    } else if (beachAlerts.length) {
      beachRowHtml = `<div class="marine-subrow is-warn"><span>${alertsState.status === 'offline' ? 'Saved · ' : ''}Beach &amp; rip hazards</span><span>${esc(beachAlerts.map((a) => a.event).slice(0, 2).join(', '))}</span></div>`;
    } else {
      beachRowHtml = '<div class="marine-subrow"><span>Beach &amp; rip hazards</span><span class="freshness-text">None posted in U.P.</span></div>';
    }

    // 6. Ice Cover Quick Toggle + Status Row
    const iceMeta = toggleState.ice
      ? iceState.status === 'loading'
        ? 'Loading USNIC…'
        : iceState.status === 'offline'
        ? 'Saved · ' + formatEtTime(iceState.fileDate || iceState.updatedAt)
        : iceState.status === 'unavailable'
        ? 'Unavailable'
        : iceState.featureCount > 0
        ? `${iceState.featureCount} ice zones${iceState.fileDate ? ' · ' + formatEtTime(iceState.fileDate) : ''}`
        : 'No analyzed ice polygons'
      : 'Off (tap to overlay)';

    const iceRowHtml = `
      <div class="marine-subrow">
        <button class="mini-btn marine-inline-toggle" type="button" data-marine="ice" aria-pressed="${toggleState.ice}">
          ${window.UP_ICONS ? window.UP_ICONS.svg('ice', 12) : ''}
          <span>Ice cover</span>
        </button>
        <span class="freshness-text">${esc(iceMeta)}</span>
      </div>
    `;

    // 7. Water Levels Row (CHS IWLS verified gauges + NOAA CO-OPS station links)
    const noaaLinks = (window.UP_CONFIG.noaaWaterLevelLinks || [])
      .filter((l) => l.lake === selectedLake && safeHref(l.url))
      .slice(0, 3)
      .map((l) => `<a class="popup-link" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.name)} ↗</a>`)
      .join('');

    let wlValueHtml = '';
    if (waterLevelState.status === 'loading') {
      wlValueHtml = '<div class="marine-note-line">Loading Canadian IWLS gauges…</div>';
    } else if (waterLevelState.gauges.length) {
      wlValueHtml = waterLevelState.gauges
        .map((gw) => {
          const gauge = window.UP_CONFIG.canadaWaterLevels.find((g) => g.id === gw.id);
          const igldStr = gw.igldM != null && gauge?.igldOffsetM != null ? `${gw.igldM.toFixed(2)} m IGLD85` : `${gw.valueM.toFixed(2)} m local datum`;
          const trendStr = gw.deltaCm != null ? ` (${gw.deltaCm >= 0 ? '+' : ''}${gw.deltaCm.toFixed(1)} cm / 6h)` : '';
          const observed = Date.parse(gw.eventDate);
          const stale = !observed || Date.now() - observed > 3600000;
          return `<div class="marine-wl-item"><span>${esc(gw.name)}<br><small>${stale ? 'Stale · ' : ''}${esc(formatEtTime(observed))}</small></span><span class="marine-mono">${esc(igldStr)}${esc(trendStr)}</span></div>`;
        })
        .join('');
      if (waterLevelState.status !== 'ok') {
        wlValueHtml += `<div class="marine-note-line">${waterLevelState.status === 'offline' ? 'Offline · saved readings' : 'One gauge unavailable'}</div>`;
      }
    } else {
      wlValueHtml = '<div class="marine-note-line">Live water-level gauges unavailable right now.</div>';
    }

    // 8. Vessel & Soo Locks External Links
    const vesselLinksHtml = (window.UP_CONFIG.vesselLinks || [])
      .filter((v) => safeHref(v.url))
      .map((v) => `<a class="popup-link" href="${esc(v.url)}" target="_blank" rel="noopener noreferrer">${esc(v.label)} ↗</a>`)
      .join('');

    return `
      <div class="data-card marine-card">
        <div class="card-head">
          <h3 class="card-title"><span class="chip-dot dot-buoys"></span>Lake Conditions</h3>
          <span class="freshness-text ${fc.status === 'offline' ? 'is-offline' : ''}">${esc(fcFresh)}</span>
        </div>
        <div class="lake-seg-bar" role="group" aria-label="Select Great Lake">${lakeBtns}</div>
        ${warningsHtml}
        <button type="button" class="marine-note-line forecast-heading" aria-pressed="${!!forecastCell}">
          NWS point forecast · ${esc(cfg.gridLocation)}
          <span>${forecastCell ? 'Hide cell' : 'Show cell'}</span>
        </button>
        <div class="marine-note-line forecast-status">${fc.savedGrid ? 'Saved ' + esc(formatEtTime(fc.gridAt)) : !g && fc.status !== 'loading' ? 'Grid unavailable' : ''}</div>
        <div class="stat-grid">
          <div class="stat-box">
            <div class="stat-label">Waves (Fcst)</div>
            <div class="stat-value" data-format="solar-value">${esc(waveText)}</div>
            <div class="stat-sub">${g?.waveMax12Ft != null ? `12h high ${g.waveMax12Ft.toFixed(1)} ft` : 'NWS grid'}
              ${g?.wavePeriod ? `<br>Period ${Math.round(g.wavePeriod)}s` : ''}</div>
          </div>
          <div class="stat-box">
            <div class="stat-label">Wind (Fcst)</div>
            <div class="stat-value" data-format="solar-value">${esc(windText)}</div>
            <div class="stat-sub">Model forecast</div>
          </div>
          <div class="stat-box">
            <div class="stat-label">Peak Gust</div>
            <div class="stat-value" data-format="solar-value">${esc(gustText)}</div>
            <div class="stat-sub">Next 12h</div>
          </div>
        </div>
        ${nshSummaryHtml}
        ${beachRowHtml}
        ${iceRowHtml}
        <div class="marine-wl-block">
          <div class="marine-subhead">Water Levels · St. Marys / U.P.</div>
          ${wlValueHtml}
          <div class="marine-note-line">CHS IWLS gauges · NOAA CO-OPS station links</div>
          <div class="popup-links">${noaaLinks}</div>
        </div>
        <div class="marine-wl-block">
          <div class="marine-subhead">Vessels, Soo Locks &amp; Ice Stats</div>
          <div class="popup-links">
            ${vesselLinksHtml}
            <a class="popup-link" href="https://coastwatch.glerl.noaa.gov/statistics/great-lakes-ice-concentration/" target="_blank" rel="noopener noreferrer">GLERL Ice Stats ↗</a>
          </div>
        </div>
      </div>
    `;
  }

  function bindLakeConditionsEvents(container) {
    if (!container || container.dataset.marineBound) return;
    container.dataset.marineBound = '1';
    container.addEventListener('click', e => {
      const heading = e.target.closest('.forecast-heading');
      if (heading) toggleForecastCell(heading);
      const lake = e.target.closest('[data-select-lake]');
      if (lake) selectLake(lake.dataset.selectLake);
      const name = e.target.closest('.marine-inline-toggle[data-marine]')?.dataset.marine;
      if (name) setMarineLayer(name, !toggleState[name]);
    });
  }

  function init(leafletMap, opts) {
    map = leafletMap;
    focusCell = opts.focusCell;
    onUpdateCb = opts && typeof opts.onUpdate === 'function' ? opts.onUpdate : null;

    const icePane = map.createPane('icePane');
    icePane.style.zIndex = '210'; // Above lakeTint (195) & gibsPane (200); below nature (215)
    const maritimePane = map.createPane('maritimePane');
    maritimePane.style.zIndex = '212';

    iceLayer = L.layerGroup();
    preservesLayer = L.layerGroup();
    wrecksLayer = L.layerGroup();

    map.on('moveend', () => {
      if (toggleState.wrecks) renderWrecks();
    });

    document.querySelectorAll('.explore-chip[data-marine]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.marine;
        setMarineLayer(name, !toggleState[name]);
      });
    });
    syncMarineChips();
  }

  return {
    init,
    setMarineLayer,
    setAllOff,
    selectLake,
    ensureWaterTabLoaded,
    refresh,
    renderLakeConditionsHtml,
    bindLakeConditionsEvents,
    getState: () => ({
      selectedLake,
      toggles: { ...toggleState },
      ice: iceState,
      waterLevels: waterLevelState
    })
  };
})();
