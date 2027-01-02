/* UP Live Map — Local Static Nature Layers (OSM + Michigan DNR GeoJSON)
 * Loads ONLY relative local files from data/nature/. Never calls Overpass or ArcGIS.
 * r6: Cached Leaflet layers (zero rebuild on pan/zoom), exact precomputed bboxes,
 * point-in-polygon fallback for every visible lake & park, full lazy search-index.json,
 * and collision avoidance against weather labels, river gauges, and buoys.
 */
window.UP_NATURE = (function () {
  const STORE_KEY = 'up-live-map:nature-layers:v1';
  const MAX_POINTS_ON_SCREEN = 60;

  const DEFAULTS = {
    waterfalls: true,
    rivers: true,
    trails: true,
    lakes: true,
    scenic: true,
    parks: false,
    beaches: false,
    lighthouses: false
  };

  let state = loadState();
  let map = null;
  let canvasRenderer = null;
  let polyLayer = null;
  let lineLayer = null;
  let pointLayer = null;
  let onSelectCuratedCb = null;
  let onRenderCompleteCb = null;
  let onFilesLoaded;
  let refreshPopup = null;
  const activePoints = new Set();
  let pointFrame;
  let pointsPending = true;
  let onStatusChangeCb = null;

  // In-memory caches only (never stored in localStorage)
  const fileCache = new Map();        // filename -> GeoJSON FC with _bbox on each feature
  const inFlight = new Map();         // filename -> Promise
  const fileErrors = new Map();       // filename -> error string
  const layerCache = new Map();       // cacheKey -> L.Layer (reused across pans/zooms!)
  const activePolySet = new Set();    // active keys currently on polyLayer
  const activeLineSet = new Set();    // active keys currently on lineLayer
  const activePolyMeta = new Map();          // key -> { feat, isLake } currently visible for click fallback
  let searchIndex = null;             // loaded lazily from data/nature/search-index.json
  let searchIndexPromise = null;
  let renderRaf = null;

  function loadState() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) return { ...DEFAULTS };
      return { ...DEFAULTS, ...JSON.parse(raw) };
    } catch {
      return { ...DEFAULTS };
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(state));
    } catch {
      // Ignore quota errors
    }
  }

  function esc(s) {
    return window.UP_STORE.escapeHtml(s);
  }

  const safeHref = (url) => window.UP_STORE.safeHref(url, true);

  /**
   * Computes exact [minLat, minLon, maxLat, maxLon] bounding box ONCE per feature on load.
   */
  function computeExactBbox(geom) {
    if (!geom || !geom.coordinates) return null;
    let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
    const scan = (arr) => {
      if (!Array.isArray(arr) || !arr.length) return;
      if (typeof arr[0] === 'number') {
        const lon = arr[0], lat = arr[1];
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
      } else {
        for (let i = 0; i < arr.length; i++) scan(arr[i]);
      }
    };
    scan(geom.coordinates);
    return minLat <= maxLat ? [minLat, minLon, maxLat, maxLon] : null;
  }

  function bboxIntersects(bb, west, south, east, north) {
    if (!bb) return false;
    return !(bb[2] < south || bb[0] > north || bb[3] < west || bb[1] > east);
  }

  // Fast ray-casting point-in-ring test for lake/park click fallback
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

  function pointInPolygonGeom(lon, lat, geom) {
    if (!geom || !geom.coordinates) return false;
    const checkPoly = (rings) => {
      if (!rings.length || !pointInRing(lon, lat, rings[0])) return false;
      for (let h = 1; h < rings.length; h++) {
        if (pointInRing(lon, lat, rings[h])) return false; // inside island/hole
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

  async function fetchLocalJson(filename) {
    if (fileCache.has(filename)) return fileCache.get(filename);
    if (inFlight.has(filename)) return inFlight.get(filename);

    const p = fetch(`data/nature/${filename}`)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data) => {
        if (data && Array.isArray(data.features)) {
          // Precompute exact bbox once per feature for zero-cost viewport culling
          for (let i = 0; i < data.features.length; i++) {
            const f = data.features[i];
            f._bbox = computeExactBbox(f.geometry);
          }
        }
        fileCache.set(filename, data);
        fileErrors.delete(filename);
        inFlight.delete(filename);
        return data;
      })
      .catch((err) => {
        fileErrors.set(filename, String(err.message || err));
        inFlight.delete(filename);
        if (onStatusChangeCb) onStatusChangeCb();
        return null;
      });

    inFlight.set(filename, p);
    return p;
  }

  let searchFailed = false;

  async function loadSearchIndex(retry = false) {
    if (searchIndex) return searchIndex;
    if (searchIndexPromise) return searchIndexPromise;
    if (searchFailed && !retry) return null;
    searchFailed = false;
    searchIndexPromise = fetch('data/nature/search-index.json')
      .then((r) => (r.ok ? r.json() : []))
      .then((arr) => {
        if (!Array.isArray(arr) || !arr.length || !arr.every(Array.isArray)) throw new Error('Invalid search index');
        searchIndex = arr;
        return searchIndex;
      })
      .catch(() => {
        searchFailed = true;
        searchIndexPromise = null;
        return null;
      });
    return searchIndexPromise;
  }

  function visibleRegions(bounds) {
    const regs = [];
    const west = bounds.getWest();
    const east = bounds.getEast();
    if (west < -88.2) regs.push('west');
    if (west < -86.2 && east > -88.2) regs.push('central');
    if (east > -86.2) regs.push('east');
    return regs;
  }

  function requiredFiles() {
    if (!map) return [];
    const zoom = map.getZoom();
    const bounds = map.getBounds();
    const regs = visibleRegions(bounds);
    const files = [];

    if (state.waterfalls) files.push('waterfalls.geojson');
    if (state.lighthouses) files.push('lighthouses.geojson');
    if (state.beaches) files.push('beaches.geojson');
    if (state.scenic) {
      files.push('scenic-points.geojson');
      files.push('scenic-drives.geojson');
    }
    if (state.rivers) {
      files.push('rivers-overview.geojson');
      if (zoom >= 9) regs.forEach((r) => files.push(`rivers-${r}.geojson`));
    }
    if (state.trails) {
      files.push('trails-overview.geojson');
      if (zoom >= 9) regs.forEach((r) => files.push(`trails-${r}.geojson`));
    }
    if (state.lakes) {
      files.push('lakes-overview.geojson');
      if (zoom >= 10) regs.forEach((r) => files.push(`lakes-${r}.geojson`));
    }
    if (state.parks) {
      files.push('parks-overview.geojson');
      if (zoom >= 9) regs.forEach((r) => files.push(`parks-${r}.geojson`));
    }

    return [...new Set(files)];
  }

  function buildPopupHtml(props, latlng) {
    const lines = [];
    if (window.UP_MEDIA && props.id) {
      const fig = window.UP_MEDIA.photoFigureHtml(props.id, 'popup-photo');
      if (fig) lines.push(fig);
    }
    const title = props.name || props.type || 'Feature';
    const typeLabel =
      props.type === 'drive'
        ? 'Scenic Drive'
        : props.type === 'river'
        ? 'River Course'
        : props.type === 'scenic'
        ? (props.mustSee ? 'Must-See Scenic' : 'Scenic Point')
        : String(props.type || '').charAt(0).toUpperCase() + String(props.type || '').slice(1);
    const iconKey = props.type === 'scenic' && props.subtype === 'peak' ? 'peak' : props.type;
    const iconHtml = window.UP_ICONS ? `<span class="popup-type-icon">${window.UP_ICONS.svg(iconKey, 13)}</span> ` : '';

    lines.push(`<div class="popup-title" data-nature-id="${esc(props.id)}">${esc(title)}</div>`);
    lines.push(`<div class="popup-sub">${iconHtml}${esc(typeLabel)}</div>`);

    lines.push(window.UP_RESOURCES.access(props));
    if (props.heightFt) lines.push(`<div class="popup-sub">Height: ~${esc(props.heightFt)} ft</div>`);
    if (props.elevationFt) lines.push(`<div class="popup-sub">Elevation: ${esc(Number(props.elevationFt).toLocaleString())} ft</div>`);
    if (props.lengthMi) lines.push(`<div class="popup-sub">${esc(props.lengthMi)} mi mapped length in the U.P.</div>`);
    if (props.areaAcres && props.areaKm2) {
      lines.push(`<div class="popup-sub">Area: ~${esc(Number(props.areaAcres).toLocaleString())} acres (${esc(props.areaKm2)} km²)</div>`);
    }
    if (props.routeType) lines.push(`<div class="popup-sub">Route: ${esc(props.routeType)}</div>`);
    if (props.surface) lines.push(`<div class="popup-sub">Surface: ${esc(props.surface)}</div>`);
    if (props.access) lines.push(`<div class="popup-sub">Access: ${esc(props.access)}</div>`);

    if (Array.isArray(props.accessPoints) && props.accessPoints.length) {
      lines.push(`<div class="popup-sub" data-format="popup-gap">Nearby mapped access: ${esc(props.accessPoints.join(', '))}</div>`);
    }

    if (window.UP_MEDIA && props.id) {
      const extraIds = props.curatedId ? [props.curatedId] : [];
      const cams = window.UP_MEDIA.placeCamHtml(props.id, extraIds);
      if (cams) lines.push(cams);
    }

    if (props.type === 'beach' && latlng && window.UP_LAYERS && window.UP_LAYERS.alerts && window.UP_LAYERS.alerts.getBeachAlertsAt) {
      const lat = Array.isArray(latlng) ? latlng[0] : latlng.lat;
      const lon = Array.isArray(latlng) ? latlng[1] : latlng.lng;
      const beachAlerts = window.UP_LAYERS.alerts.getBeachAlertsAt(lat, lon);
      if (beachAlerts.length) {
        const items = beachAlerts
          .map((a) => `<div class="beach-hazard-item"><strong>${esc(a.event)}</strong>${a.headline ? ` — ${esc(a.headline)}` : ''}</div>`)
          .join('');
        lines.push(`<div class="beach-hazard-box">${window.UP_LAYERS.alerts.getState().status === 'offline' ? 'Saved alerts · check NWS for updates' : ''}${items}</div>`);
      }
    }

    const links = [];
    if (safeHref(props.osmUrl)) {
      links.push(`<a class="popup-link" href="${esc(safeHref(props.osmUrl))}" target="_blank" rel="noopener noreferrer">OSM ↗</a>`);
    }
    if (safeHref(props.dnrUrl)) {
      links.push(`<a class="popup-link" href="${esc(safeHref(props.dnrUrl))}" target="_blank" rel="noopener noreferrer">MI DNR ↗</a>`);
    }
    if (safeHref(props.website)) {
      links.push(`<a class="popup-link" href="${esc(safeHref(props.website))}" target="_blank" rel="noopener noreferrer">Website ↗</a>`);
    }
    if (links.length) {
      lines.push(`<div class="popup-links">${links.join('')}</div>`);
    }
    return lines.join('');
  }

  function openFeature(props, latlng) {
    // A nature-only camera belongs to the feature popup, never the curated panel.
    const featureCam = props.curatedId && window.UP_MEDIA?.getCamsForPlace(props.id, [])
      .some((cam) => cam.place_id !== props.curatedId);
    if (props.curatedId && !featureCam && typeof onSelectCuratedCb === 'function') {
      onSelectCuratedCb(props.curatedId, props);
      return;
    }
    const pop = L.popup({ maxWidth: 270, className: 'nature-popup' })
      .setLatLng(latlng)
      .setContent(buildPopupHtml(props, latlng))
      .openOn(map);
    if (window.UP_MEDIA) {
      window.UP_MEDIA.bindPhotoFallbacks(pop.getElement());
      refreshPopup = () => {
        pop.setContent(buildPopupHtml(props, latlng));
        window.UP_MEDIA.bindPhotoFallbacks(pop.getElement());
      };
      pop.once('remove', () => { refreshPopup = null; });
    }
  }

  function getPointGlyph(props) {
    const iconKey = props.type === 'scenic' && props.subtype === 'peak' ? 'peak' : props.type;
    const base = window.UP_ICONS ? window.UP_ICONS.svg(iconKey, props.mustSee ? 15 : 14) : '';
    if (props.type === 'scenic' && props.mustSee) {
      return `${base}<span class="must-see-badge" aria-hidden="true">★</span>`;
    }
    return base;
  }

  function getOrBuildPolyLayer(key, f, isLake) {
    if (layerCache.has(key)) return layerCache.get(key);
    const gl = L.geoJSON(f, {
      renderer: canvasRenderer,
      interactive: false,
      style: isLake
        ? { color: '#38bdf8', weight: 1.0, opacity: 0.72, fillColor: '#0ea5e9', fillOpacity: 0.22 }
        : { color: '#34d399', weight: 1.2, opacity: 0.65, fillColor: '#10b981', fillOpacity: 0.12 }
    });
    layerCache.set(key, gl);
    return gl;
  }

  function getOrBuildLineLayer(key, f, kind) {
    if (layerCache.has(key)) return layerCache.get(key);
    const p = f.properties || {};
    const style =
      kind === 'river'
        ? { color: '#2dd4bf', weight: p.priority === 1 ? 1.8 : 1.1, opacity: 0.68 }
        : kind === 'trail'
        ? { color: '#a78bfa', weight: p.priority === 1 ? 2.1 : 1.3, opacity: 0.82 }
        : { color: '#fbbf24', weight: 2.3, opacity: 0.85, dashArray: '6 5' };
    const gl = L.geoJSON(f, {
      renderer: canvasRenderer,
      style,
      onEachFeature: (_, layer) => {
        layer.on('click', (ev) => {
          L.DomEvent.stopPropagation(ev);
          openFeature(p, ev.latlng);
        });
      }
    });
    layerCache.set(key, gl);
    return gl;
  }

  function syncGroup(activeSet, targetGroup, nextMap) {
    // Remove only layers that left viewport or zoom tier
    activeSet.forEach((key) => {
      if (!nextMap.has(key)) {
        const lyr = layerCache.get(key);
        if (lyr && targetGroup.hasLayer(lyr)) targetGroup.removeLayer(lyr);
        activeSet.delete(key);
      }
    });
    // Add only newly visible cached layers
    nextMap.forEach((lyr, key) => {
      if (!activeSet.has(key)) {
        targetGroup.addLayer(lyr);
        activeSet.add(key);
      }
    });
  }

  function* vectorChanges(polys, lines) {
    for (const key of activePolySet) {
      if (polys.has(key)) continue;
      polyLayer.removeLayer(layerCache.get(key));
      activePolySet.delete(key);
      activePolyMeta.delete(key);
      yield;
    }
    for (const key of activeLineSet) {
      if (lines.has(key)) continue;
      lineLayer.removeLayer(layerCache.get(key));
      activeLineSet.delete(key);
      yield;
    }
    for (const [key, item] of polys) {
      if (activePolySet.has(key)) continue;
      polyLayer.addLayer(getOrBuildPolyLayer(key, item.feat, item.isLake));
      activePolySet.add(key);
      activePolyMeta.set(key, item);
      yield;
    }
    for (const [key, item] of lines) {
      if (activeLineSet.has(key)) continue;
      lineLayer.addLayer(getOrBuildLineLayer(key, item.feat, item.kind));
      activeLineSet.add(key);
      yield;
    }
  }

  function render() {
    if (!map || !polyLayer || !lineLayer || !pointLayer) return;

    const zoom = map.getZoom();
    const padded = map.getBounds().pad(0.16);
    const west = padded.getWest(), south = padded.getSouth();
    const east = padded.getEast(), north = padded.getNorth();

    // 1. Cached Parks & Lakes polygons (no rebuild on pan!)
    const nextPolys = new Map();

    const collectPolys = (fname, isLake) => {
      const fc = fileCache.get(fname);
      if (!fc || !Array.isArray(fc.features)) return;
      for (let i = 0; i < fc.features.length; i++) {
        const f = fc.features[i];
        const p = f.properties || {};
        if (isLake) {
          if (zoom <= 7 && p.priority > 1) continue;
          if (zoom <= 9 && p.priority > 2) continue;
          if (zoom <= 11 && p.priority > 3) continue;
        } else {
          if (zoom <= 8 && p.priority > 1) continue;
          if (zoom <= 10 && p.priority > 2) continue;
        }
        if (!bboxIntersects(f._bbox, west, south, east, north)) continue;
        const key = `${isLake ? 'lk' : 'pk'}:${p.id}`;
        nextPolys.set(key, { feat: f, isLake });
      }
    };

    if (state.parks) {
      collectPolys('parks-overview.geojson', false);
      if (zoom >= 9) visibleRegions(map.getBounds()).forEach((r) => collectPolys(`parks-${r}.geojson`, false));
    }
    if (state.lakes) {
      collectPolys('lakes-overview.geojson', true);
      if (zoom >= 10) visibleRegions(map.getBounds()).forEach((r) => collectPolys(`lakes-${r}.geojson`, true));
    }

    // 2. Cached Rivers, Trails, and Scenic Drives
    const nextLines = new Map();
    const collectLines = (fname, kind) => {
      const fc = fileCache.get(fname);
      if (!fc || !Array.isArray(fc.features)) return;
      for (let i = 0; i < fc.features.length; i++) {
        const f = fc.features[i];
        const p = f.properties || {};
        if (kind === 'river' || kind === 'trail') {
          if (zoom <= 8 && p.priority > 1) continue;
          if (zoom <= 10 && p.priority > 2) continue;
        }
        if (!bboxIntersects(f._bbox, west, south, east, north)) continue;
        const key = `${kind}:${p.id}`;
        nextLines.set(key, { feat: f, kind });
      }
    };

    if (state.rivers) {
      collectLines('rivers-overview.geojson', 'river');
      if (zoom >= 9) visibleRegions(map.getBounds()).forEach((r) => collectLines(`rivers-${r}.geojson`, 'river'));
    }
    if (state.trails) {
      collectLines('trails-overview.geojson', 'trail');
      if (zoom >= 9) visibleRegions(map.getBounds()).forEach((r) => collectLines(`trails-${r}.geojson`, 'trail'));
    }
    if (state.scenic) {
      collectLines('scenic-drives.geojson', 'drive');
    }
    // Delay construction as well as attachment. Each yield leaves the active
    // sets and click metadata consistent if another viewport takes over.
    const work = vectorChanges(nextPolys, nextLines);
    let batches = 0;
    function drawBatch() {
      canvasRenderer.batching = true;
      const deadline = performance.now() + 6;
      let remaining = 32; // Also bound work with coarse browser clocks.
      do {
        if (work.next().done) {
          canvasRenderer.flushBatch();
          return;
        }
      } while (--remaining && performance.now() < deadline);
      // Keep progressive drawing for large sets without repainting every slice.
      if (++batches % 3 === 0) canvasRenderer.flushBatch();
      vectorFrame = requestAnimationFrame(drawBatch);
    }
    drawBatch();

    // 3. Point markers avoiding curated places, clusters, weather labels, river gauges, AND buoys
    cancelAnimationFrame(pointFrame);
    pointFrame = requestAnimationFrame(() => renderPoints(zoom, west, south, east, north));
  }

  function renderPoints(zoom, west, south, east, north) {
    if (map.getZoom() !== zoom) return;
    const nextPoints = new Map();
    const candidates = [];
    const collectPts = (fname, check) => {
      const fc = fileCache.get(fname);
      if (!fc || !Array.isArray(fc.features)) return;
      for (let i = 0; i < fc.features.length; i++) {
        const f = fc.features[i];
        const p = f.properties || {};
        if (p.curatedId) continue;
        if (!check(p)) continue;
        if (!f.geometry || f.geometry.type !== 'Point') continue;
        const [lon, lat] = f.geometry.coordinates;
        if (lat < south || lat > north || lon < west || lon > east) continue;
        candidates.push({ lat, lon, props: p });
      }
    };

    if (state.scenic) {
      collectPts('scenic-points.geojson', (p) => {
        if (p.mustSee) return true;
        if (zoom <= 7) return false;
        if (zoom >= 9 && p.priority === 2) return true;
        return zoom >= 12;
      });
    }
    if (state.waterfalls) {
      collectPts('waterfalls.geojson', (p) => {
        if (zoom >= 10) return true;
        if (zoom <= 7) return !!p.mustSee;
        return p.priority <= 2;
      });
    }
    if (state.lighthouses) collectPts('lighthouses.geojson', () => true);
    if (state.beaches) {
      collectPts('beaches.geojson', (p) => {
        if (zoom >= 10) return true;
        if (zoom <= 7) return !!p.mustSee;
        return p.priority <= 2;
      });
    }

    // Must-see & peak markers take priority over lower-priority markers AND weather labels
    candidates.sort((a, b) => {
      const summit = 'sc-node-354001977'; // Mount Arvon
      if (a.props.id !== b.props.id) {
        if (a.props.id === summit) return -1;
        if (b.props.id === summit) return 1;
      }
      const aTop = (a.props.mustSee ? 0 : a.props.subtype === 'peak' ? 1 : 2);
      const bTop = (b.props.mustSee ? 0 : b.props.subtype === 'peak' ? 1 : 2);
      if (aTop !== bTop) return aTop - bTop;
      return (a.props.priority || 3) - (b.props.priority || 3);
    });

    const coreObstacles = [];
    document.querySelectorAll('.place-marker, .place-cluster, .river-dot, .buoy-dot').forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        coreObstacles.push({ left: r.left - 2, top: r.top - 2, right: r.right + 2, bottom: r.bottom + 2 });
      }
    });
    const weatherObstacles = [];
    document.querySelectorAll('.weather-pin').forEach((el) => {
      if (el.style.display === 'none') return;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        weatherObstacles.push({ left: r.left - 2, top: r.top - 2, right: r.right + 2, bottom: r.bottom + 2 });
      }
    });

    const mapRect = map.getContainer().getBoundingClientRect();
    const priorityOffsets = [[0, 0], [12, 0], [-12, 0], [0, -12], [0, 12],
      [24, 0], [-24, 0], [0, -24], [0, 24], [20, 20], [-20, 20], [20, -20], [-20, -20]];
    let count = 0;

    for (let i = 0; i < candidates.length && count < MAX_POINTS_ON_SCREEN; i++) {
      const { lat, lon, props } = candidates[i];
      const pt = map.latLngToContainerPoint([lat, lon]);
      const sx = mapRect.left + pt.x;
      const sy = mapRect.top + pt.y;
      const isPeakOrStar = !!(props.mustSee || props.subtype === 'peak');
      const size = props.mustSee ? 24 : 22;
      const half = size / 2;
      // Try short offsets for priority icons near a place or gauge. Popups retain exact coordinates.
      const obstacles = isPeakOrStar ? coreObstacles : coreObstacles.concat(weatherObstacles);
      const offsets = isPeakOrStar ? priorityOffsets : [[0, 0]];
      let box, position;
      for (const [dx, dy] of offsets) {
        const x = sx + dx, y = sy + dy;
        box = { left: x - half, right: x + half, top: y - half, bottom: y + half };
        if (obstacles.some(o => box.right >= o.left && box.left <= o.right &&
                                box.bottom >= o.top && box.top <= o.bottom)) continue;
        position = dx || dy ? map.containerPointToLatLng([pt.x + dx, pt.y + dy]) : [lat, lon];
        break;
      }
      if (!position) continue;
      coreObstacles.push({ left: box.left - 2, right: box.right + 2, top: box.top - 2, bottom: box.bottom + 2 });

      const key = 'point:' + props.id;
      if (!layerCache.has(key)) {
        const cls = props.mustSee ? 'nat-star' : (props.subtype === 'peak' ? 'nat-peak' : `nat-${props.type}`);
        const icon = L.divIcon({
          className: 'nat-icon-wrap',
          html: `<div class="nat-marker ${esc(cls)}" data-fit-icon title="${esc(props.name)}" aria-label="${esc(props.name)}">${getPointGlyph(props)}</div>`,
          iconSize: [size, size],
          iconAnchor: [half, half]
        });
        const m = L.marker([lat, lon], { icon, zIndexOffset: props.mustSee ? 220 : props.subtype === 'peak' ? 200 : 130 });
        m.on('click', () => openFeature(props, [lat, lon]));
        layerCache.set(key, m);
      }
      const marker = layerCache.get(key);
      if (!marker.getLatLng().equals(position)) marker.setLatLng(position);
      nextPoints.set(key, marker);
      count++;
    }

    syncGroup(activePoints, pointLayer, nextPoints);
    pointsPending = false;
    if (typeof onRenderCompleteCb === 'function') onRenderCompleteCb();
  }

  /**
   * Single fallback map click handler so EVERY visible lake and park opens its details
   * (smallest visible lake first, otherwise smallest visible park) without adding extra dots!
   */
  function handleFallbackMapClick(e) {
    if (!map || !activePolyMeta.size) return;
    const lat = e.latlng.lat;
    const lon = e.latlng.lng;

    let bestLake = null;
    let bestLakeArea = Infinity;
    let bestPark = null;
    let bestParkArea = Infinity;

    for (const { feat, isLake } of activePolyMeta.values()) {
      const bb = feat._bbox;
      if (!bb || lat < bb[0] || lat > bb[2] || lon < bb[1] || lon > bb[3]) continue;
      if (!pointInPolygonGeom(lon, lat, feat.geometry)) continue;
      const area = (feat.properties && feat.properties.areaKm2) || Infinity;
      if (isLake && area < bestLakeArea) {
        bestLakeArea = area;
        bestLake = feat;
      } else if (!isLake && area < bestParkArea) {
        bestParkArea = area;
        bestPark = feat;
      }
    }

    const hit = bestLake || bestPark;
    if (hit) {
      openFeature(hit.properties, e.latlng);
    }
  }

  let vectorFrame;
  let generation = 0;
  let moving = false;

  function cancelRender() {
    cancelAnimationFrame(renderRaf);
    cancelAnimationFrame(vectorFrame);
    if (canvasRenderer) canvasRenderer.flushBatch();
    cancelAnimationFrame(pointFrame);
  }

  function scheduleRender() {
    if (moving) return;
    cancelRender();
    renderRaf = requestAnimationFrame(render);
  }

  async function ensureLoadedAndRender() {
    const current = ++generation;
    cancelRender();
    pointsPending = true;
    const files = requiredFiles();
    const toLoad = files.filter((f) => !fileCache.has(f));
    if (toLoad.length) {
      await Promise.allSettled(toLoad.map(fetchLocalJson));
      if (onFilesLoaded && toLoad.some((f) => fileCache.has(f))) onFilesLoaded();
    }
    if (current === generation) scheduleRender();
  }

  function init(leafletMap, callbacks) {
    map = leafletMap;
    if (callbacks) {
      onSelectCuratedCb = callbacks.onSelectCurated;
      onRenderCompleteCb = callbacks.onRenderComplete;
      onFilesLoaded = callbacks.onFilesLoaded;
      onStatusChangeCb = callbacks.onStatusChange;
    }

    const naturePane = map.createPane('naturePane');
    naturePane.style.zIndex = '215';

    // Leaflet 1.9 Canvas normally schedules a paint for every frame of changes.
    // Accumulate the same dirty bounds and let Leaflet perform the actual paint.
    const NatureCanvas = L.Canvas.extend({
      _requestRedraw(layer) {
        if (!this.batching) return L.Canvas.prototype._requestRedraw.call(this, layer);
        this._extendRedrawBounds(layer);
        this.pendingLayer = layer;
      },
      flushBatch() {
        this.batching = false;
        if (this.pendingLayer) {
          this._requestRedraw(this.pendingLayer);
          this.pendingLayer = null;
        }
      }
    });
    canvasRenderer = new NatureCanvas({ pane: 'naturePane', padding: 0.25, tolerance: 5 });
    polyLayer = L.layerGroup().addTo(map);
    lineLayer = L.layerGroup().addTo(map);
    pointLayer = L.layerGroup().addTo(map);

    map.on('movestart zoomstart', () => {
      moving = true;
      generation++;
      cancelRender();
    });
    map.on('moveend', () => {
      moving = false;
      ensureLoadedAndRender();
    });
    map.on('click', handleFallbackMapClick);

    ensureLoadedAndRender();
  }

  function toggleLayer(name, enabled, persist = true) {
    if (!(name in DEFAULTS)) return;
    state[name] = !!enabled;
    if (persist) saveState();
    ensureLoadedAndRender();
    if (onStatusChangeCb) onStatusChangeCb();
  }

  function setAll(enabled) {
    Object.keys(DEFAULTS).forEach((k) => {
      state[k] = !!enabled;
    });
    saveState();
    ensureLoadedAndRender();
    if (onStatusChangeCb) onStatusChangeCb();
  }

  async function openSearchResult(entry) {
    // entry: { id, name, type, lat, lon, file, meta }
    const typeToLayer = {
      waterfall: 'waterfalls',
      river: 'rivers',
      trail: 'trails',
      lake: 'lakes',
      park: 'parks',
      scenic: 'scenic',
      drive: 'scenic',
      beach: 'beaches',
      lighthouse: 'lighthouses'
    };
    const lyrName = typeToLayer[entry.type];
    // Turn on layer for current session only (preserve user's saved choices!)
    if (lyrName && !state[lyrName]) {
      toggleLayer(lyrName, true, false);
    }
    const idAlias = { 'rv-escanaba-river-0': 'rv-escanaba-river-1' };
    const targetId = idAlias[entry.id] || entry.id;
    const targetFile = entry.id === 'rv-escanaba-river-0' ? 'rivers-overview.geojson' : entry.file;
    const fc = await fetchLocalJson(targetFile);
    scheduleRender();
    if (fc && Array.isArray(fc.features)) {
      const feat = fc.features.find((f) => f.properties && f.properties.id === targetId);
      if (feat) {
        openFeature(feat.properties, [entry.lat, entry.lon]);
        return;
      }
    }
    openFeature({ id: targetId, name: entry.name, type: entry.type, subtype: entry.subtype }, [entry.lat, entry.lon]);
  }

  function searchLoadedOnly(query, typeFilter) {
    const q = String(query || '').trim().toLowerCase();
    const out = [];
    const seen = new Set();
    fileCache.forEach((fc, fname) => {
      if (!fc || !Array.isArray(fc.features)) return;
      for (let i = 0; i < fc.features.length; i++) {
        const f = fc.features[i];
        const p = f.properties || {};
        if (!p.id || !p.name || p.curatedId || seen.has(p.id)) continue;
        const type = p.type;
        if (typeFilter && typeFilter !== 'all') {
          if (typeFilter === 'scenic' && type !== 'scenic' && type !== 'drive') continue;
          if (typeFilter !== 'scenic' && type !== typeFilter) continue;
        }
        if (q && !String(p.name).toLowerCase().includes(q)) continue;
        seen.add(p.id);
        let lat = 0, lon = 0;
        if (f.geometry && f.geometry.type === 'Point') {
          lon = f.geometry.coordinates[0];
          lat = f.geometry.coordinates[1];
        } else if (f._bbox) {
          lat = (f._bbox[0] + f._bbox[2]) / 2;
          lon = (f._bbox[1] + f._bbox[3]) / 2;
        } else continue;
        const meta = p.lengthMi ? `${p.lengthMi} mi` : p.areaAcres ? `${Number(p.areaAcres).toLocaleString()} ac` : '';
        out.push({
          id: p.id,
          name: p.name,
          type,
          subtype: p.subtype || '',
          lat,
          lon,
          priority: p.priority || 3,
          file: fname,
          meta
        });
      }
    });
    out.sort((a, b) => (a.priority || 3) - (b.priority || 3) || a.name.localeCompare(b.name));
    return out;
  }

  async function searchAll(query, typeFilter) {
    const idx = await loadSearchIndex();
    if (!idx) return searchLoadedOnly(query, typeFilter);
    const q = String(query || '').trim().toLowerCase();
    const exact = [];
    const prefix = [];
    const contains = [];

    for (let i = 0; i < idx.length; i++) {
      const row = idx[i]; // [id, name, type, lat, lon, priority, file, meta, subtype?]
      const type = row[2];
      if (typeFilter && typeFilter !== 'all') {
        if (typeFilter === 'scenic' && type !== 'scenic' && type !== 'drive') continue;
        if (typeFilter !== 'scenic' && type !== typeFilter) continue;
      }
      const name = String(row[1] || '');
      const nl = name.toLowerCase();
      if (q && !nl.includes(q)) continue;
      const item = {
        id: row[0],
        name,
        type,
        lat: row[3],
        lon: row[4],
        priority: row[5],
        file: row[6],
        meta: row[7],
        subtype: row[8] || ''
      };
      if (!q || nl === q) exact.push(item);
      else if (nl.startsWith(q)) prefix.push(item);
      else contains.push(item);
    }

    const byPrio = (a, b) => (a.priority || 3) - (b.priority || 3) || a.name.localeCompare(b.name);
    exact.sort(byPrio);
    prefix.sort(byPrio);
    contains.sort(byPrio);
    return [...exact, ...prefix, ...contains];
  }

  return {
    init,
    toggleLayer,
    setAll,
    getState: () => ({ ...state }),
    pointsPending: () => pointsPending,
    getErrors: () => Array.from(fileErrors.entries()),
    searchIndexFailed: () => searchFailed,
    isSearchIndexLoaded: () => Array.isArray(searchIndex) && searchIndex.length > 0,
    loadSearchIndex,
    searchLoadedOnly,
    searchAll,
    openSearchResult,
    openFeature,
    refreshPopup: () => { if (refreshPopup) refreshPopup(); },
    ensureLoadedAndRender,
    relayout: () => scheduleRender()
  };
})();
