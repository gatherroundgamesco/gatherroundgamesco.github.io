/* UP Live Map — NWS Active Alerts Layer (MI U.P. counties + Great Lakes marine zones) */
window.UP_LAYERS = window.UP_LAYERS || {};

window.UP_LAYERS.alerts = (function () {
  const ALERTS_MI_URL = 'https://api.weather.gov/alerts/active?area=MI';

  let map = null;
  let layerGroup = null;
  let state = {
    status: 'idle', // idle | ok | partial | offline | unavailable
    failedFeeds: [],
    updatedAt: null,
    alerts: [],
    visible: true
  };

  function severityColor(sev) {
    switch (String(sev || '').toLowerCase()) {
      case 'extreme': return '#f87171';
      case 'severe': return '#fb923c';
      case 'moderate': return '#fbbf24';
      case 'minor': return '#38bdf8';
      default: return '#a78bfa';
    }
  }

  function buildMarineUrl() {
    const zones = window.UP_CONFIG.upMarineZones || [];
    return `https://api.weather.gov/alerts/active?zone=${zones.join(',')}`;
  }

  function getAllowedCodeSets() {
    return {
      counties: new Set(window.UP_CONFIG.upCountyCodes || []),
      zones: new Set([
        ...(window.UP_CONFIG.upForecastZones || []),
        ...(window.UP_CONFIG.upMarineZones || [])
      ])
    };
  }

  function isUpOrMarineAlert(feature, allowed) {
    const props = feature.properties || {};
    const geocodes = props.geocode || {};
    const same = Array.isArray(geocodes.SAME) ? geocodes.SAME : [];
    const ugc = Array.isArray(geocodes.UGC) ? geocodes.UGC : [];

    if (same.some((c) => allowed.counties.has(String(c)))) return true;
    if (ugc.some((c) => allowed.zones.has(String(c)) || allowed.counties.has(String(c)))) return true;
    return false;
  }

  function zoneCodeFromUrl(zoneUrl) {
    const m = String(zoneUrl || '').match(/\/([A-Z]{2}[CZ]\d{3})$/);
    return m ? m[1] : null;
  }

  async function fetchZoneGeometry(zoneUrl) {
    const cached = window.UP_STORE.loadZoneShape(zoneUrl);
    if (cached) return cached;
    try {
      const res = await fetch(zoneUrl);
      if (!res.ok) return null;
      const geo = await res.json();
      if (geo && geo.geometry) {
        window.UP_STORE.saveZoneShape(zoneUrl, geo.geometry);
        return geo.geometry;
      }
    } catch {
      return null;
    }
    return null;
  }

  function renderAlertShapes() {
    if (!layerGroup) return;
    layerGroup.clearLayers();
    if (!state.visible || !state.alerts.length) return;

    const esc = window.UP_STORE.escapeHtml;
    state.alerts.forEach((a) => {
      const color = severityColor(a.severity);
      const geoms = a.geometries || [];
      geoms.forEach((geom) => {
        if (!geom) return;
        const gLayer = L.geoJSON(geom, {
          style: {
            color,
            weight: 2.4,
            opacity: 0.9,
            fillColor: color,
            fillOpacity: 0.16
          }
        });
        gLayer.bindPopup(`
          <div class="popup-title">${esc(a.event)}</div>
          <div class="popup-sub">${esc(a.severity)} · ${esc(a.areaDesc)}</div>
          ${a.headline ? `<div class="popup-sub" style="margin-top:6px;">${esc(a.headline)}</div>` : ''}
        `);
        gLayer.addTo(layerGroup);
      });
    });
  }

  function init(leafletMap) {
    map = leafletMap;
    layerGroup = L.layerGroup();
    if (state.visible) layerGroup.addTo(map);
  }

  function setVisible(visible) {
    state.visible = visible;
    if (!map || !layerGroup) return;
    if (visible && !map.hasLayer(layerGroup)) layerGroup.addTo(map);
    if (!visible && map.hasLayer(layerGroup)) map.removeLayer(layerGroup);
    renderAlertShapes();
  }

  async function safeFetchJson(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) return { ok: false, data: null };
      return { ok: true, data: await res.json() };
    } catch {
      clearTimeout(timer);
      return { ok: false, data: null };
    }
  }

  async function refresh() {
    const allowed = getAllowedCodeSets();
    const [miOut, marOut] = await Promise.all([
      safeFetchJson(ALERTS_MI_URL),
      safeFetchJson(buildMarineUrl())
    ]);

    const failed = [];
    if (!miOut.ok) failed.push('Michigan');
    if (!marOut.ok) failed.push('Marine');

    if (failed.length === 2) {
      const cached = window.UP_STORE.loadCache('alerts');
      state.failedFeeds = failed;
      if (cached && Array.isArray(cached.payload)) {
        state.alerts = cached.payload;
        state.updatedAt = cached.updatedAt;
        state.status = 'offline';
      } else {
        state.status = 'unavailable';
      }
      renderAlertShapes();
      return state;
    }

    const miFeatures = miOut.ok && miOut.data && Array.isArray(miOut.data.features) ? miOut.data.features : [];
    const marFeatures = marOut.ok && marOut.data && Array.isArray(marOut.data.features) ? marOut.data.features : [];

    const seen = new Set();
    const rawFeatures = [...miFeatures, ...marFeatures].filter((f) => {
      const id = f.id || (f.properties && f.properties.id);
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return isUpOrMarineAlert(f, allowed);
    });

    const alerts = [];
    for (const f of rawFeatures) {
      const p = f.properties || {};
      const geometries = [];
      if (f.geometry) {
        geometries.push(f.geometry);
      } else if (Array.isArray(p.affectedZones)) {
        const relevantUrls = p.affectedZones.filter((u) => {
          const code = zoneCodeFromUrl(u);
          return !code || allowed.zones.has(code) || allowed.counties.has(code);
        });
        const fetched = await Promise.all(relevantUrls.map(fetchZoneGeometry));
        fetched.forEach((g) => {
          if (g) geometries.push(g);
        });
      }
      alerts.push({
        id: f.id || p.id,
        event: p.event || 'Weather Alert',
        severity: p.severity || 'Unknown',
        urgency: p.urgency || '',
        headline: p.headline || p.event || '',
        description: p.description || '',
        areaDesc: p.areaDesc || 'Upper Peninsula',
        expires: p.expires || null,
        geometries
      });
    }

    const rank = { extreme: 0, severe: 1, moderate: 2, minor: 3, unknown: 4 };
    alerts.sort((a, b) => (rank[String(a.severity).toLowerCase()] ?? 4) - (rank[String(b.severity).toLowerCase()] ?? 4));

    state.alerts = alerts;
    state.failedFeeds = failed;
    state.updatedAt = Date.now();
    if (failed.length > 0) {
      // Partial failure: do NOT overwrite full cache with incomplete result
      state.status = 'partial';
    } else {
      state.status = 'ok';
      window.UP_STORE.saveCache('alerts', alerts);
    }

    renderAlertShapes();
    return state;
  }

  return {
    init,
    setVisible,
    refresh,
    getState: () => state
  };
})();
