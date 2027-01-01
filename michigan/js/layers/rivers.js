/* UP Live Map — Rivers Layer (USGS instantaneous streamflow with gauge height fallback) */
window.UP_LAYERS = window.UP_LAYERS || {};

window.UP_LAYERS.rivers = (function () {
  let map = null;
  let layerGroup = null;
  const prevReadings = new Map();
  let pulsedSites = new Set();
  let state = {
    status: 'idle',
    updatedAt: null,
    stations: [],
    visible: true
  };

  function classifyTrend(values, unit) {
    const nums = values
      .map((v) => ({ t: Date.parse(v.dateTime), val: Number(v.value) }))
      .filter((x) => Number.isFinite(x.val) && x.val > -900000 && Number.isFinite(x.t))
      .sort((a, b) => a.t - b.t);

    if (nums.length === 0) {
      return { trend: 'none', latest: null, diff: null, pctChange: null };
    }
    if (nums.length === 1) {
      return { trend: 'steady', latest: nums[0].val, diff: 0, pctChange: 0 };
    }

    const latest = nums[nums.length - 1].val;
    const targetTime = nums[nums.length - 1].t - 3 * 3600000;
    let base = nums[0];
    for (let i = 0; i < nums.length; i++) {
      if (Math.abs(nums[i].t - targetTime) < Math.abs(base.t - targetTime)) {
        base = nums[i];
      }
    }
    const diff = latest - base.val;
    const pct = base.val > 0 ? (diff / base.val) * 100 : 0;

    // For gauge height (ft), use an absolute threshold (0.25 ft / 3 in) rather than percentage
    if (unit === 'ft') {
      if (diff >= 0.25) return { trend: 'rising', latest, diff, pctChange: pct };
      if (diff <= -0.25) return { trend: 'falling', latest, diff, pctChange: pct };
      return { trend: 'steady', latest, diff, pctChange: pct };
    }

    // For discharge (cfs), use relative percentage change
    if (pct >= 4 || (base.val < 20 && diff >= 2)) return { trend: 'rising', latest, diff, pctChange: pct };
    if (pct <= -4 || (base.val < 20 && diff <= -2)) return { trend: 'falling', latest, diff, pctChange: pct };
    return { trend: 'steady', latest, diff, pctChange: pct };
  }

  function cleanName(raw) {
    let s = String(raw || 'River Gauge')
      .replace(/,?\s*MI\b/gi, '')
      .replace(/,?\s*WI\/MI\b/gi, ', WI')
      .replace(/,?\s*WI\b/gi, ', WI')
      .replace(/\bNR\.?\b/gi, 'near')
      .replace(/\bM\s+BR\b/gi, 'Middle Branch')
      .replace(/\bR\b/gi, 'River')
      .toLowerCase()
      .replace(/\b\w/g, (c) => c.toUpperCase());

    // Natural English prepositions & proper nouns
    s = s
      .replace(/\bAt\b/g, 'at')
      .replace(/\bNear\b/g, 'near')
      .replace(/\bMc\s+Allister\b/g, 'McAllister')
      .replace(/,\s*Wi\b/g, ', WI')
      .replace(/\s+/g, ' ')
      .trim();
    return s;
  }

  function formatReading(st) {
    if (st.latest == null) return 'No data';
    if (st.unit === 'ft') return `${st.latest.toFixed(2)} ft`;
    return `${Math.round(st.latest)} cfs`;
  }

  function formatChange(st) {
    if (st.latest == null || st.diff == null) return 'No recent reading';
    if (st.unit === 'ft') {
      const sign = st.diff >= 0 ? '+' : '';
      return `${sign}${st.diff.toFixed(2)} ft (3h)`;
    }
    const sign = (st.pctChange || 0) >= 0 ? '+' : '';
    return `${sign}${(st.pctChange || 0).toFixed(1)}% (3h)`;
  }

  function renderMarkers() {
    if (!layerGroup || !map) return;
    layerGroup.clearLayers();
    if (!state.visible || !state.stations.length) return;

    const zoom = map.getZoom();
    // Shrink dots at low zoom so they don't crowd place/weather markers
    const compact = zoom <= 7;
    const dotPx = compact ? 9 : 14;
    const esc = window.UP_STORE.escapeHtml;

    const clusterCenters = [];
    if (compact) {
      document.querySelectorAll('.place-cluster').forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.width > 0) clusterCenters.push({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
      });
    }
    const mapRect = map.getContainer().getBoundingClientRect();

    state.stations.forEach((st) => {
      if (st.trend === 'none' && compact) return; // hide empty dots at low zoom
      if (compact && clusterCenters.length) {
        const pt = map.latLngToContainerPoint([st.lat, st.lon]);
        const sx = mapRect.left + pt.x;
        const sy = mapRect.top + pt.y;
        if (clusterCenters.some((c) => Math.hypot(c.x - sx, c.y - sy) < 22)) return;
      }
      const pulseCls = pulsedSites.has(st.siteId) ? ' live-pulse' : '';
      const icon = L.divIcon({
        className: 'river-icon-wrap',
        html: `<div class="river-dot ${esc(st.trend)}${pulseCls}" style="width:${dotPx}px;height:${dotPx}px;" title="${esc(st.name)}"></div>`,
        iconSize: [dotPx, dotPx],
        iconAnchor: [dotPx / 2, dotPx / 2]
      });
      const marker = L.marker([st.lat, st.lon], { icon, zIndexOffset: 220 });
      const valText = formatReading(st);
      const trendLabel = st.trend === 'none' ? '' : ` · ${st.trend.toUpperCase()}`;
      const chgText = formatChange(st);
      const paramNote = st.isFallback ? ' (gauge height)' : '';
      marker.bindPopup(`
        <div class="popup-title">${esc(st.name)}</div>
        <div class="popup-sub">${esc(valText)}${esc(paramNote)}${esc(trendLabel)}</div>
        <div class="popup-sub">${esc(chgText)} · USGS ${esc(st.siteId)}</div>
      `);
      marker.addTo(layerGroup);
    });
  }

  function init(leafletMap) {
    map = leafletMap;
    layerGroup = L.layerGroup();
    if (state.visible) layerGroup.addTo(map);
    map.on('zoomend', renderMarkers);
  }

  function setVisible(visible) {
    state.visible = visible;
    if (!map || !layerGroup) return;
    if (visible && !map.hasLayer(layerGroup)) layerGroup.addTo(map);
    if (!visible && map.hasLayer(layerGroup)) map.removeLayer(layerGroup);
    renderMarkers();
  }

  async function refresh() {
    const sites = window.UP_CONFIG.usgsSites.join(',');
    const url = `https://waterservices.usgs.gov/nwis/iv/?format=json&sites=${sites}&parameterCd=00060,00065&period=PT4H`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);

    try {
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) throw new Error('USGS HTTP ' + res.status);
      const data = await res.json();
      const series = (data.value && data.value.timeSeries) || [];

      const bySite = new Map();
      series.forEach((s) => {
        const si = s.sourceInfo || {};
        const siteId = si.siteCode && si.siteCode[0] ? si.siteCode[0].value : '';
        if (!siteId) return;
        const param = s.variable && s.variable.variableCode && s.variable.variableCode[0] ? s.variable.variableCode[0].value : '';
        const unit = param === '00060' ? 'cfs' : 'ft';
        const gl = si.geoLocation && si.geoLocation.geogLocation ? si.geoLocation.geogLocation : {};
        const vals = s.values && s.values[0] && Array.isArray(s.values[0].value) ? s.values[0].value : [];
        const parsed = classifyTrend(vals, unit);

        const record = {
          siteId,
          param,
          name: cleanName(si.siteName),
          lat: Number(gl.latitude),
          lon: Number(gl.longitude),
          unit,
          isFallback: false,
          ...parsed
        };

        if (!bySite.has(siteId)) {
          bySite.set(siteId, { q: null, gh: null, base: record });
        }
        const entry = bySite.get(siteId);
        if (param === '00060') entry.q = record;
        else if (param === '00065') entry.gh = record;
      });

      const stations = [];
      bySite.forEach(({ q, gh, base }) => {
        if (q && q.latest != null) {
          stations.push(q);
        } else if (gh && gh.latest != null) {
          stations.push({ ...gh, isFallback: !!q });
        } else if (q || gh) {
          stations.push(q || gh || base);
        }
      });

      state.stations = stations.filter((x) => Number.isFinite(x.lat) && Number.isFinite(x.lon));
      const nextPulses = new Set();
      state.stations.forEach((st) => {
        if (st.latest == null) return;
        const sig = `${st.unit}:${st.unit === 'ft' ? st.latest.toFixed(2) : Math.round(st.latest)}`;
        const prev = prevReadings.get(st.siteId);
        prevReadings.set(st.siteId, sig);
        if (prev !== undefined && prev !== sig && nextPulses.size < 4) {
          nextPulses.add(st.siteId);
        }
      });
      pulsedSites = nextPulses;
      state.updatedAt = Date.now();
      state.status = state.stations.length ? 'ok' : 'unavailable';
      if (state.stations.length) window.UP_STORE.saveCache('rivers', state.stations);
      if (pulsedSites.size) {
        setTimeout(() => {
          pulsedSites = new Set();
        }, 1700);
      }
    } catch {
      clearTimeout(timer);
      const cached = window.UP_STORE.loadCache('rivers');
      if (cached && Array.isArray(cached.payload) && cached.payload.length) {
        state.stations = cached.payload;
        state.updatedAt = cached.updatedAt;
        state.status = 'offline';
      } else {
        state.status = 'unavailable';
      }
    }

    renderMarkers();
    return state;
  }

  return {
    init,
    setVisible,
    refresh,
    formatReading,
    formatChange,
    getState: () => state
  };
})();
