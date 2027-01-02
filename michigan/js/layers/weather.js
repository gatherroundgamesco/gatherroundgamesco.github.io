/* UP Live Map — Weather Layer (Open-Meteo batched + collision-aware layout + leader lines) */
window.UP_LAYERS = window.UP_LAYERS || {};

window.UP_LAYERS.weather = (function () {
  let map = null;
  let layerGroup = null;
  let leaderSvg = null;
  const prevSpotTemps = new Map();
  let pulsedSpots = new Set();
  let state = {
    status: 'idle',
    updatedAt: null,
    spots: [],
    visible: true
  };

  function wmoLabel(code) {
    const mapCodes = {
      0: 'Clear',
      1: 'Mainly clear',
      2: 'Partly cloudy',
      3: 'Overcast',
      45: 'Fog',
      48: 'Rime fog',
      51: 'Light drizzle',
      53: 'Drizzle',
      55: 'Dense drizzle',
      56: 'Freezing drizzle',
      61: 'Light rain',
      63: 'Rain',
      65: 'Heavy rain',
      66: 'Freezing rain',
      71: 'Light snow',
      73: 'Snow',
      75: 'Heavy snow',
      77: 'Snow grains',
      80: 'Rain showers',
      81: 'Showers',
      82: 'Heavy showers',
      85: 'Snow showers',
      86: 'Heavy snow shwrs',
      95: 'Thunderstorm',
      96: 'T-storm hail',
      99: 'Severe t-storm'
    };
    return mapCodes[code] || 'Mixed';
  }

  function formatHour(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) {
      const m = String(iso).match(/T(\d{2}):/);
      if (!m) return '';
      const h = Number(m[1]);
      return h === 0 ? '12a' : h < 12 ? `${h}a` : h === 12 ? '12p' : `${h - 12}p`;
    }
    return d.toLocaleTimeString('en-US', { hour: 'numeric' }).replace(' ', '').toLowerCase();
  }

  function ensureLeaderSvg() {
    if (leaderSvg) return leaderSvg;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'weather-leaders');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.cssText = 'position:fixed;inset:0;width:100vw;height:100dvh;pointer-events:none;z-index:390;';
    document.body.appendChild(svg);
    leaderSvg = svg;
    return svg;
  }

  function clearLeaders() {
    if (leaderSvg) leaderSvg.innerHTML = '';
  }

  function rectsOverlap(a, b, pad) {
    const p = pad || 3;
    return !(
      a.right + p <= b.left ||
      a.left - p >= b.right ||
      a.bottom + p <= b.top ||
      a.top - p >= b.bottom
    );
  }

  function getObstacleRects() {
    const rects = [];
    // Protect place markers, cluster badges, event markers, must-see peaks/stars, peaks, active buoys, AND river dots
    document.querySelectorAll('.place-marker, .place-cluster, .event-marker, .event-cluster, .nat-star, .nat-peak, .must-see-badge, .buoy-dot, .river-dot').forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        rects.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
      }
    });
    const selectors = ['.top-hud', '#radar-bar:not(.hidden)', '#gibs-floating-bar:not(.hidden)', '.leaflet-top.leaflet-right', '.leaflet-bottom.leaflet-right'];
    selectors.forEach((sel) => {
      const el = document.querySelector(sel);
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        rects.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
      }
    });
    return rects;
  }

  function getSafeBounds() {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = 6;
    let right = vw - 6;
    let top = 6;
    let bottom = vh - 6;

    const hud = document.querySelector('.top-hud');
    if (hud) {
      const r = hud.getBoundingClientRect();
      if (r.width > vw * 0.5) top = Math.max(top, r.bottom + 4);
    }
    const radar = document.getElementById('radar-bar');
    if (radar && !radar.classList.contains('hidden')) {
      const r = radar.getBoundingClientRect();
      if (r.width > 0 && r.top < vh * 0.4) {
        // Keep labels clear of the radar bar only where horizontally relevant
        // (handled directly via obstacle rect as well)
      }
    }
    const sheet = document.getElementById('sheet');
    if (sheet) {
      const r = sheet.getBoundingClientRect();
      if (r.width < vw * 0.6) {
        if (r.left < vw * 0.3) left = Math.max(left, r.right + 4);
        else right = Math.min(right, r.left - 4);
      } else {
        bottom = Math.min(bottom, r.top - 4);
      }
    }
    return { left, top, right, bottom };
  }

  function estimatePillSize(text, compact) {
    const charW = compact ? 6.1 : 6.7;
    const h = compact ? 20 : 22;
    const w = Math.round(text.length * charW + (compact ? 14 : 18));
    return { w, h };
  }

  // Keep candidate offsets strictly close to each town (max ~76px)
  const CANDIDATES = [
    [0, -28], [0, 26], [34, -22], [-34, -22],
    [34, 22], [-34, 22], [50, 0], [-50, 0],
    [0, -46], [0, 44], [52, -36], [-52, -36],
    [52, 36], [-52, 36], [70, -18], [-70, -18],
    [70, 18], [-70, 18], [0, -64], [0, 62]
  ];

  const MAJOR_SPOT_IDS = new Set(['marquette', 'houghton', 'escanaba', 'sault', 'ironwood']);

  function layoutLabels() {
    clearLeaders();
    if (!layerGroup || !map || !state.visible || !state.spots.length) return;

    const zoom = map.getZoom();
    const compact = zoom <= 7;
    const useFull = zoom >= 9;
    const mapRect = map.getContainer().getBoundingClientRect();
    const safe = getSafeBounds();
    const placed = getObstacleRects();
    const svg = ensureLeaderSvg();

    state.spots.forEach((spot) => {
      const pin = document.querySelector(`.weather-pin[data-spot-id="${spot.id}"]`);
      if (!pin) return;

      // Progressive weather labels by zoom: prioritize major U.P. anchor cities at regional zoom (<= 7)
      if (zoom <= 7 && !MAJOR_SPOT_IDS.has(spot.id)) {
        pin.style.display = 'none';
        return;
      }

      pin.classList.toggle('compact', compact);
      const pt = map.latLngToContainerPoint([spot.lat, spot.lon]);
      const ax = mapRect.left + pt.x;
      const ay = mapRect.top + pt.y;

      // HIDE labels whose town is off-screen, behind a side panel, or under the sheet/header
      if (ax < safe.left - 8 || ax > safe.right + 8 || ay < safe.top - 8 || ay > safe.bottom + 8) {
        pin.style.display = 'none';
        return;
      }

      const fullLabel = `${Math.round(spot.temp)}° ${useFull ? spot.name : spot.shortName}`;
      const tempLabel = `${Math.round(spot.temp)}°`;
      const labelChoices = [fullLabel, tempLabel];
      let chosen = null;

      for (let li = 0; li < labelChoices.length && !chosen; li++) {
        const text = labelChoices[li];
        const { w, h } = estimatePillSize(text, compact);

        for (let ci = 0; ci < CANDIDATES.length; ci++) {
          const [dx, dy] = CANDIDATES[ci];
          const cx = ax + dx;
          const cy = ay + dy;
          const rect = {
            left: cx - w / 2,
            right: cx + w / 2,
            top: cy - h / 2,
            bottom: cy + h / 2
          };
          if (rect.left < safe.left || rect.right > safe.right || rect.top < safe.top || rect.bottom > safe.bottom) {
            continue;
          }
          let collides = false;
          for (let oi = 0; oi < placed.length; oi++) {
            if (rectsOverlap(rect, placed[oi], 3)) {
              collides = true;
              break;
            }
          }
          if (!collides) {
            chosen = { text, dx, dy, cx, cy, rect };
            break;
          }
        }
      }

      // Hide rather than clamping far away or overlapping another marker/label
      if (!chosen) {
        pin.style.display = 'none';
        return;
      }

      pin.style.display = 'inline-flex';
      pin.textContent = chosen.text;
      pin.style.transform = `translate(${chosen.dx}px, ${chosen.dy}px)`;
      placed.push(chosen.rect);

      // Add a subtle thin leader line when displaced noticeably (> 30px) from its town
      const dist = Math.hypot(chosen.dx, chosen.dy);
      if (dist > 30) {
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('x1', ax.toFixed(1));
        line.setAttribute('y1', ay.toFixed(1));
        line.setAttribute('x2', chosen.cx.toFixed(1));
        line.setAttribute('y2', chosen.cy.toFixed(1));
        line.setAttribute('stroke', 'rgba(56, 189, 248, 0.45)');
        line.setAttribute('stroke-width', '1');
        line.setAttribute('stroke-dasharray', '2 2');
        svg.appendChild(line);

        const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        dot.setAttribute('cx', ax.toFixed(1));
        dot.setAttribute('cy', ay.toFixed(1));
        dot.setAttribute('r', '2');
        dot.setAttribute('fill', 'rgba(56, 189, 248, 0.7)');
        svg.appendChild(dot);
      }
    });
  }

  function readNwsCache(key) {
    try {
      const raw = localStorage.getItem('up-live-map:nws-hr:' + key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function writeNwsCache(key, value) {
    try {
      localStorage.setItem('up-live-map:nws-hr:' + key, JSON.stringify(value));
    } catch {
      // Ignore quota errors
    }
  }

  function pickClosestPeriod(periods, targetMs) {
    if (!Array.isArray(periods) || !periods.length) return null;
    let best = null;
    let bestDiff = Infinity;
    for (let i = 0; i < periods.length; i++) {
      const p = periods[i];
      if (!p || typeof p.temperature !== 'number' || !Number.isFinite(p.temperature)) continue;
      const t = Date.parse(p.startTime);
      if (!Number.isFinite(t)) continue;
      const diff = Math.abs(t - targetMs);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = p;
      }
    }
    // Reject stale or mismatched forecast periods (> 2h away from target)
    if (!best || bestDiff > 2 * 3600000) return null;
    const pop = best.probabilityOfPrecipitation && best.probabilityOfPrecipitation.value != null
      ? `${Math.round(best.probabilityOfPrecipitation.value)}%`
      : '–%';
    return { temp: Math.round(best.temperature), pop, start: Date.parse(best.startTime) };
  }

  async function fetchNws1224(spot) {
    const cacheKey = spot.id;
    const cachedHr = readNwsCache('fc:' + cacheKey);
    const now = Date.now();
    const near = (period, hours) => period && Number.isFinite(period.temp) &&
      Math.abs(period.start - (now + hours * 3600000)) <= 2 * 3600000;
    if (cachedHr && cachedHr.savedAt <= now && now - cachedHr.savedAt < 3600000 &&
        near(cachedHr.current, 0) && near(cachedHr.p12, 12) && near(cachedHr.p24, 24)) {
      return { p12: cachedHr.p12, p24: cachedHr.p24 };
    }

    try {
      // 1. Cached gridpoint lookup
      let hourlyUrl = readNwsCache('pt:' + cacheKey);
      let r2;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (!hourlyUrl) {
          const latR = spot.lat.toFixed(4);
          const lonR = spot.lon.toFixed(4);
          const c1 = new AbortController();
          const t1 = setTimeout(() => c1.abort(), 7000);
          const r1 = await fetch(`https://api.weather.gov/points/${latR},${lonR}`, { signal: c1.signal });
          clearTimeout(t1);
          if (!r1.ok) return null;
          const j1 = await r1.json();
          hourlyUrl = j1 && j1.properties && j1.properties.forecastHourly;
          if (!hourlyUrl) return null;
          writeNwsCache('pt:' + cacheKey, hourlyUrl);
        }

        if (!/^https:\/\/api\.weather\.gov\/gridpoints\/[A-Z0-9]+\/\d+,\d+\/forecast\/hourly$/i.test(hourlyUrl)) return null;
        // 2. Fetch hourly forecast (no custom User-Agent header allowed in browsers)
        const c2 = new AbortController();
        const t2 = setTimeout(() => c2.abort(), 7000);
        r2 = await fetch(hourlyUrl, { signal: c2.signal });
        clearTimeout(t2);
        if (r2.status !== 404 && r2.status !== 410) break;
        try {
          localStorage.removeItem('up-live-map:nws-hr:pt:' + cacheKey);
        } catch {
          // Still retry in memory when storage is unavailable.
        }
        hourlyUrl = null;
      }
      if (!r2.ok) return null;
      const j2 = await r2.json();
      const periods = (j2 && j2.properties && j2.properties.periods) || [];
      const current = pickClosestPeriod(periods, now);
      const p12 = pickClosestPeriod(periods, now + 12 * 3600000);
      const p24 = pickClosestPeriod(periods, now + 24 * 3600000);
      if (!current || !p12 || !p24) return null;
      writeNwsCache('fc:' + cacheKey, { savedAt: now, current, p12, p24 });
      return { p12, p24 };
    } catch {
      return null;
    }
  }

  function buildPopupContent(s, extra) {
    const esc = window.UP_STORE.escapeHtml;
    const tzLabel = s.tz === 'America/Menominee' ? 'CT' : 'ET';
    const rows = (s.next3 || []).map((h) => `${esc(h.label)} ${tzLabel}: ${Math.round(h.temp)}° · ${esc(h.precip)}%`);
    if (extra && extra.p12) {
      rows.push(`+12 hours ${tzLabel}: ${esc(extra.p12.temp)}° · ${esc(extra.p12.pop)}`);
    }
    if (extra && extra.p24) {
      rows.push(`+24 hours ${tzLabel}: ${esc(extra.p24.temp)}° · ${esc(extra.p24.pop)}`);
    }
    const nextHtml = rows.join('<br>');
    return `
      <div class="popup-title">${esc(s.name)} — ${Math.round(s.temp)}°F</div>
      <div class="popup-sub">${esc(s.condition)} · Feels ${Math.round(s.feelsLike)}°F</div>
      <div class="popup-sub">Wind ${s.wind == null ? '—' : Math.round(s.wind) + ' mph'} · Cloud ${esc(s.cloud)}%</div>
      ${nextHtml ? `<div class="popup-sub" data-format="forecast-block">${nextHtml}</div>` : ''}
    `;
  }

  function renderMarkers() {
    if (!layerGroup || !map) return;
    layerGroup.clearLayers();
    clearLeaders();
    if (!state.visible || !state.spots.length) return;

    const zoom = map.getZoom();
    const compact = zoom <= 7;
    const esc = window.UP_STORE.escapeHtml;

    state.spots.forEach((s) => {
      const label = `${Math.round(s.temp)}° ${zoom >= 9 ? s.name : s.shortName}`;
      const pulseCls = pulsedSpots.has(s.id) ? ' live-pulse' : '';
      const icon = L.divIcon({
        className: 'weather-icon-wrap',
        html: `<div data-format="unplaced-pin" class="weather-pin ${compact ? 'compact' : ''}${pulseCls}" data-spot-id="${esc(s.id)}" title="${esc(s.name)}: ${Math.round(s.temp)}°F">${esc(label)}</div>`,
        iconSize: [0, 0],
        iconAnchor: [0, 0]
      });
      const marker = L.marker([s.lat, s.lon], { icon, zIndexOffset: 420 });
      const original = buildPopupContent(s);
      marker.bindPopup(original);
      let request = 0;
      marker.on('popupopen', async () => {
        const seq = ++request;
        marker.setPopupContent(original);
        const nws = await fetchNws1224(s);
        if (seq === request && nws && marker.isPopupOpen()) {
          marker.setPopupContent(buildPopupContent(s, nws));
        }
      });
      marker.addTo(layerGroup);
    });

    relayout();
  }

  let layoutFrame;
  function relayout() {
    if (layoutFrame) return;
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = null;
      // Nature requests a fresh layout once its priority markers are in the DOM.
      if (window.UP_NATURE && window.UP_NATURE.pointsPending()) return;
      layoutLabels();
      if (window.UP_MEDIA) window.UP_MEDIA.relayoutCams();
    });
  }

  function init(leafletMap) {
    map = leafletMap;
    layerGroup = L.layerGroup();
    if (state.visible) layerGroup.addTo(map);
    map.on('zoomend moveend resize', relayout);
  }

  function setVisible(visible) {
    state.visible = visible;
    if (!map || !layerGroup) return;
    if (visible && !map.hasLayer(layerGroup)) layerGroup.addTo(map);
    if (!visible && map.hasLayer(layerGroup)) {
      map.removeLayer(layerGroup);
      clearLeaders();
    }
    renderMarkers();
  }

  async function refresh() {
    const spotsCfg = window.UP_CONFIG.weatherSpots;
    const lats = spotsCfg.map((s) => s.lat).join(',');
    const lons = spotsCfg.map((s) => s.lon).join(',');
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}` +
      `&current=temperature_2m,apparent_temperature,wind_speed_10m,wind_direction_10m,weather_code,cloud_cover` +
      `&hourly=temperature_2m,precipitation_probability,cloud_cover,weather_code` +
      `&forecast_hours=4&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) throw new Error('Open-Meteo HTTP ' + res.status);
      const data = await res.json();
      const arr = Array.isArray(data) ? data : [data];

      if (arr.length !== spotsCfg.length || arr.some(item => !Number.isFinite(item?.current?.temperature_2m))) {
        throw new Error('Incomplete weather batch');
      }
      state.spots = spotsCfg.map((cfg, idx) => {
        const entry = arr[idx] || {};
        const cur = entry.current || {};
        const hr = entry.hourly || {};
        const next3 = [];
        for (let i = 1; i <= 3; i++) {
          if (hr.time && hr.time[i] != null) {
            next3.push({
              label: formatHour(hr.time[i]),
              temp: hr.temperature_2m ? hr.temperature_2m[i] : cur.temperature_2m,
              precip: hr.precipitation_probability ? hr.precipitation_probability[i] : null,
              cloud: hr.cloud_cover ? hr.cloud_cover[i] : cur.cloud_cover,
              code: hr.weather_code ? hr.weather_code[i] : cur.weather_code
            });
          }
        }
        return {
          id: cfg.id,
          name: cfg.name,
          shortName: cfg.shortName || cfg.name,
          tz: cfg.tz || 'America/Detroit',
          lat: cfg.lat,
          lon: cfg.lon,
          temp: cur.temperature_2m ?? 0,
          feelsLike: cur.apparent_temperature ?? cur.temperature_2m ?? 0,
          wind: cur.wind_speed_10m ?? null,
          windDir: cur.wind_speed_10m == null ? null : cur.wind_direction_10m,
          cloud: cur.cloud_cover ?? 0,
          code: cur.weather_code ?? 0,
          condition: wmoLabel(cur.weather_code ?? 0),
          next3
        };
      });

      const nextPulsed = new Set();
      state.spots.forEach((s) => {
        const rounded = Math.round(s.temp);
        const prev = prevSpotTemps.get(s.id);
        prevSpotTemps.set(s.id, rounded);
        if (prev !== undefined && prev !== rounded && nextPulsed.size < 4) {
          nextPulsed.add(s.id);
        }
      });
      pulsedSpots = nextPulsed;

      state.updatedAt = Date.now();
      state.status = 'ok';
      window.UP_STORE.saveCache('weather', state.spots);
      if (pulsedSpots.size) {
        setTimeout(() => {
          pulsedSpots = new Set();
        }, 1700);
      }
    } catch {
      clearTimeout(timer);
      const cached = window.UP_STORE.loadCache('weather');
      if (cached && Array.isArray(cached.payload)) {
        state.spots = cached.payload;
        state.updatedAt = cached.updatedAt;
        state.status = 'offline';
      } else {
        state.status = 'unavailable';
      }
    }

    window.UP_LAYERS.windflow?.notifyWindUpdated();
    renderMarkers();
    return state;
  }

  return {
    init,
    setVisible,
    refresh,
    relayout,
    wmoLabel,
    getState: () => state
  };
})();
