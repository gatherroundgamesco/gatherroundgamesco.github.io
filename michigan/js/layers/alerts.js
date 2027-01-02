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

  const BEACH_HAZARD_EVENTS = new Set([
    'beach hazards statement',
    'rip current statement',
    'high surf advisory',
    'high surf warning',
    'rip current advisory',
    'high rip risk'
  ]);

  function pointInRing(lon, lat, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1];
      const xj = ring[j][0], yj = ring[j][1];
      const intersect = ((yi > lat) !== (yj > lat)) && (lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function pointInGeom(lon, lat, geom) {
    if (!geom || !geom.coordinates) return false;
    const checkPoly = (rings) => {
      if (!rings.length || !pointInRing(lon, lat, rings[0])) return false;
      for (let h = 1; h < rings.length; h++) {
        if (pointInRing(lon, lat, rings[h])) return false;
      }
      return true;
    };
    if (geom.type === 'Polygon') return checkPoly(geom.coordinates);
    if (geom.type === 'MultiPolygon') {
      for (let i = 0; i < geom.coordinates.length; i++) {
        if (checkPoly(geom.coordinates[i])) return true;
      }
    }
    return false;
  }

  function getMarineAlerts(zonePrefix) {
    const pfx = zonePrefix ? String(zonePrefix).toUpperCase() : '';
    return (state.alerts || []).filter((a) => {
      const ugcs = Array.isArray(a.ugc) ? a.ugc : [];
      if (pfx) return ugcs.some((c) => String(c).toUpperCase().startsWith(pfx));
      return ugcs.some((c) => /^(LSZ|LMZ|LHZ)/i.test(String(c)));
    });
  }

  function getBeachAlerts() {
    return (state.alerts || []).filter((a) => BEACH_HAZARD_EVENTS.has(String(a.event || '').toLowerCase()));
  }

  function getBeachAlertsAt(lat, lon) {
    if (typeof lat !== 'number' || typeof lon !== 'number') return [];
    return getBeachAlerts().filter((a) => {
      const geoms = Array.isArray(a.geometries) ? a.geometries : [];
      return geoms.some((g) => pointInGeom(lon, lat, g));
    });
  }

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
    if (window.UP_STORE.validPolygon(cached)) return cached;
    try {
      const geo = await window.UP_STORE.fetchJson(zoneUrl, 5000);
      if (window.UP_STORE.validPolygon(geo.geometry)) {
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
        if (!window.UP_STORE.validPolygon(geom)) return;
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
          <div class="popup-title">${state.status === 'offline' ? 'Saved · ' : ''}${esc(a.event)}</div>
          <div class="popup-sub">${esc(a.severity)} · ${esc(a.areaDesc)}</div>
          ${a.headline ? `<div class="popup-sub" data-format="popup-spacing">${esc(a.headline)}</div>` : ''}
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
    try {
      const data = await window.UP_STORE.fetchJson(url);
      return { ok: Array.isArray(data.features) && data.features.every((f) => f?.properties), data };
    } catch {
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
        state.alerts = cached.payload.filter((a) => !a.expires || Date.parse(a.expires) > Date.now());
        state.updatedAt = cached.updatedAt;
        state.status = 'offline';
      } else {
        state.alerts = [];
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

    const zones = new Map();
    const alerts = [];
    for (const f of rawFeatures) {
      const p = f.properties || {};
      const geometries = [];
      if (p.expires && Date.parse(p.expires) <= Date.now()) continue;
      if (window.UP_STORE.validPolygon(f.geometry)) {
        geometries.push(f.geometry);
      } else if (Array.isArray(p.affectedZones)) {
        const relevantUrls = p.affectedZones.filter((u) => {
          const code = zoneCodeFromUrl(u);
          return /^https:\/\/api\.weather\.gov\/zones\/(forecast|county|marine|public)\/[A-Z]{3}\d{3}$/.test(u) &&
            (allowed.zones.has(code) || allowed.counties.has(code));
        });
        for (const url of new Set(relevantUrls)) {
          if (!zones.has(url)) zones.set(url, []);
          zones.get(url).push(geometries);
        }
      }
      const geocodes = p.geocode || {};
      const ugc = Array.isArray(geocodes.UGC) ? geocodes.UGC.map(String) : [];
      alerts.push({
        id: f.id || p.id,
        event: p.event || 'Weather Alert',
        severity: p.severity || 'Unknown',
        urgency: p.urgency || '',
        headline: p.headline || p.event || '',
        description: p.description || '',
        areaDesc: p.areaDesc || 'Upper Peninsula',
        expires: p.expires || null,
        ugc,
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
    // Publish headlines before the first zone request. Ignore work superseded by a newer bulletin.
    if (zones.size) {
      const queue = zones.entries();
      async function worker() {
        for (const [url, targets] of queue) {
          if (state.alerts !== alerts) return;
          const geometry = await fetchZoneGeometry(url);
          if (geometry) targets.forEach(target => target.push(geometry));
        }
      }
      Promise.all(Array.from({ length: Math.min(4, zones.size) }, worker)).then(() => {
        if (state.alerts !== alerts) return;
        if (!failed.length) window.UP_STORE.saveCache('alerts', alerts);
        renderAlertShapes();
        document.dispatchEvent(new Event('alertgeometry'));
      });
    }
    return state;
  }

  return {
    init,
    setVisible,
    refresh,
    getMarineAlerts,
    getBeachAlerts,
    getBeachAlertsAt,
    getState: () => state
  };
})();
