/* UP Live Map — Main Application Orchestrator */
(function () {
  const CFG = window.UP_CONFIG;
  const PLACES = window.UP_PLACES;
  const STORE = window.UP_STORE;
  const DAY = window.UP_DAYLIGHT;
  const LYR = window.UP_LAYERS;
  const esc = STORE.escapeHtml;

  const DEFAULT_LAYERS = {
    aurora: true,
    weather: true,
    radar: false,
    alerts: true,
    rivers: true,
    buoys: false,
    daylight: true,
    labels: true,
    cams: false,
    events: true,
    rinks: true,
    windflow: false
  };

  let layerState = STORE.loadLayerState(DEFAULT_LAYERS);
  // Keep Marine Flow OFF by default on phones and under prefers-reduced-motion
  if (window.innerWidth <= 600 || (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)) {
    layerState.windflow = false;
  }
  let map = null;
  let labelsGroup = null;
  let placeGroup = null;
  const placeMarkers = new Map();
  let selectedPlaceId = null;
  let activePlaceFilter = 'all';
  let currentTonight = null;
  let currentSnap = 'peek';
  let refreshTimer = null;
  let isRefreshing = false;
  let lastAttempt = null;
  let lastSuccess = null;
  let outcome = '';

  function updateSync() {
    const age = lastSuccess == null ? '' : STORE.formatAgo(lastSuccess).replace('updated ', '');
    document.getElementById('last-sync-pill').textContent = isRefreshing ? 'Syncing…' :
      [outcome, outcome === 'Failed' && age ? 'last success ' + age : age].filter(Boolean).join(' · ');
  }

  function isReducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function isShortLandscape() {
    return window.matchMedia('(max-height: 480px) and (orientation: landscape)').matches;
  }

  function isLeftSidePanel() {
    return window.matchMedia('(min-width: 900px) and (orientation: landscape) and (min-height: 481px), (min-width: 1024px)').matches;
  }

  function isSidePanelMode() {
    return isLeftSidePanel() || isShortLandscape();
  }

  const GREAT_LAKES_NAMES = new Set([
    'Lake Superior',
    'Lake Michigan',
    'Lake Huron',
    'Lake Erie',
    'Lake Saint Clair'
  ]);

  let hudMetricsRaf = null;

  function updateHudMetrics() {
    const hud = document.querySelector('.top-hud');
    if (!hud) return;
    const hudRect = hud.getBoundingClientRect();
    if (hudRect.height <= 0) return;

    const hudBottom = Math.ceil(hudRect.bottom);
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty('--hud-bottom', `${hudBottom}px`);

    let controlsBottom = hudBottom;
    const radar = document.getElementById('radar-bar');
    if (radar && !radar.classList.contains('hidden')) {
      const radarRect = radar.getBoundingClientRect();
      if (radarRect.height > 0 && radarRect.width > 0) {
        controlsBottom = Math.max(controlsBottom, Math.ceil(radarRect.bottom));
      }
    }

    const zoomGap = isShortLandscape() ? 6 : 8;
    rootStyle.setProperty('--zoom-top', `${controlsBottom + zoomGap}px`);
  }

  function scheduleHudMetricsUpdate() {
    updateHudMetrics();
    if (hudMetricsRaf !== null) cancelAnimationFrame(hudMetricsRaf);
    hudMetricsRaf = requestAnimationFrame(() => {
      hudMetricsRaf = null;
      updateHudMetrics();
      scheduleWeatherRelayout();
    });
  }

  function initHudObservers() {
    const hud = document.querySelector('.top-hud');
    const radar = document.getElementById('radar-bar');

    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => scheduleHudMetricsUpdate());
      if (hud) ro.observe(hud);
      if (radar) ro.observe(radar);
    }

    if (radar && typeof MutationObserver === 'function') {
      const mo = new MutationObserver(() => scheduleHudMetricsUpdate());
      mo.observe(radar, { attributes: true, attributeFilter: ['class', 'style'] });
    }

    window.addEventListener('load', scheduleHudMetricsUpdate);
    window.addEventListener('orientationchange', () => {
      scheduleHudMetricsUpdate();
      setTimeout(scheduleHudMetricsUpdate, 160);
    });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', scheduleHudMetricsUpdate);
    }
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(scheduleHudMetricsUpdate).catch(() => {});
    }

    scheduleHudMetricsUpdate();
    setTimeout(scheduleHudMetricsUpdate, 120);
    setTimeout(scheduleHudMetricsUpdate, 350);
  }

  window.UP_UPDATE_HUD_METRICS = scheduleHudMetricsUpdate;

  /**
   * Computes unobstructed map padding including header, radar bar (when visible),
   * zoom controls, desktop left sidebar, landscape right sidebar, or mobile bottom sheet.
   */
  function getVisiblePadding(targetSnap) {
    const hud = document.querySelector('.top-hud');
    const radar = document.getElementById('radar-bar');
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let top = 16;
    let left = 16;
    let right = 16;
    let bottom = 24;

    if (hud) top = Math.max(top, Math.ceil(hud.getBoundingClientRect().bottom) + 12);
    if (radar && !radar.classList.contains('hidden')) {
      const rr = radar.getBoundingClientRect();
      if (rr.width > 0) top = Math.max(top, Math.ceil(rr.bottom) + 12);
    }

    if (isLeftSidePanel()) {
      left = 408;
      right = 60; // room for top-right zoom controls
    } else if (isShortLandscape()) {
      right = 346;
      left = 14;
      bottom = 24;
    } else {
      const snap = targetSnap || currentSnap;
      const sheet = document.getElementById('sheet');
      const sheetH = sheet ? sheet.getBoundingClientRect().height : vh * 0.85;
      const visibleSheet =
        snap === 'full' ? Math.round(vh * 0.72) : snap === 'half' ? Math.round(sheetH * 0.60) : 86;
      const attr = document.querySelector('.leaflet-control-attribution');
      const attrH = attr ? Math.ceil(attr.getBoundingClientRect().height) : 24;
      bottom = visibleSheet + attrH + 22;
      right = 52;
    }

    return { topLeft: [left, top], bottomRight: [right, bottom] };
  }

  function fitUpBounds(animate) {
    if (!map) return;
    updateHudMetrics();
    const pad = getVisiblePadding('peek');
    map.fitBounds(CFG.upBounds, {
      paddingTopLeft: pad.topLeft,
      paddingBottomRight: pad.bottomRight,
      animate: !!(animate && !isReducedMotion())
    });
  }

  /**
   * Centers [lat, lon] inside the actually visible gap below header + radar bar
   * and above the bottom sheet (or beside the side panel).
   */
  function flyTo(lat, lon, zoom, targetSnap) {
    if (!map) return;
    const z = zoom || map.getZoom();
    const pad = getVisiblePadding(targetSnap);
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    // Desired screen position = center of the unobstructed box
    const targetX = pad.topLeft[0] + (vw - pad.topLeft[0] - pad.bottomRight[0]) / 2;
    const targetY = pad.topLeft[1] + (vh - pad.topLeft[1] - pad.bottomRight[1]) / 2;
    const offsetX = vw / 2 - targetX;
    const offsetY = vh / 2 - targetY;

    const pt = map.project([lat, lon], z);
    const adjLatLng = map.unproject([pt.x + offsetX, pt.y + offsetY], z);

    if (isReducedMotion()) {
      map.setView(adjLatLng, z, { animate: false });
    } else {
      map.flyTo(adjLatLng, z, { duration: 0.95 });
    }
  }

  function scheduleWeatherRelayout() {
    if (LYR.weather && LYR.weather.relayout) {
      LYR.weather.relayout();
    }
  }

  /* =========================================================
     Map & Base Layers
     ========================================================= */
  function attachTransparentTileHandlers(tileLayer) {
    tileLayer.on('tileerror', (e) => {
      if (e && e.tile) {
        e.tile.style.display = 'none';
        e.tile.style.opacity = '0';
        e.tile.style.visibility = 'hidden';
      }
    });
    tileLayer.on('tileload', (e) => {
      if (e && e.tile) {
        e.tile.style.display = '';
        e.tile.style.opacity = '';
        e.tile.style.visibility = '';
      }
    });
    return tileLayer;
  }

  async function loadOfflineBasemap() {
    if (!map) return;
    try {
      const res = await fetch('data/up-basemap.geojson');
      if (!res.ok) return;
      const geojson = await res.json();
      if (!geojson || !Array.isArray(geojson.features)) return;

      const canada = [];
      const neighbor = [];
      const lp = [];
      const up = [];
      const greatLakes = [];
      const inlandLakes = [];
      const counties = [];

      geojson.features.forEach((f) => {
        const props = (f && f.properties) || {};
        const kind = props.kind;
        const region = props.region;
        if (kind === 'land') {
          if (region === 'up') up.push(f);
          else if (region === 'lp') lp.push(f);
          else if (region === 'canada') canada.push(f);
          else neighbor.push(f);
        } else if (kind === 'lake') {
          if (GREAT_LAKES_NAMES.has(props.name)) greatLakes.push(f);
          else inlandLakes.push(f);
        } else if (kind === 'county') {
          counties.push(f);
        }
      });

      const renderer = L.svg({ pane: 'basemapPane', padding: 0.5 });
      const baseOpts = { pane: 'basemapPane', renderer, interactive: false };
      const fc = (list) => ({ type: 'FeatureCollection', features: list });

      if (canada.length) L.geoJSON(fc(canada), { ...baseOpts, style: { fillColor: '#0e1e2e', fillOpacity: 1, stroke: false } }).addTo(map);
      if (greatLakes.length) L.geoJSON(fc(greatLakes), { ...baseOpts, style: { fillColor: '#081529', fillOpacity: 1, stroke: false } }).addTo(map);
      if (lp.length) L.geoJSON(fc(lp), { ...baseOpts, style: { fill: false, color: '#2dd4bf', weight: 1.8, opacity: 0.48, lineJoin: 'round', lineCap: 'round' } }).addTo(map);
      if (up.length) {
        L.geoJSON(fc(up), { ...baseOpts, style: { fill: false, color: '#2dd4bf', weight: 5.5, opacity: 0.24, lineJoin: 'round', lineCap: 'round' } }).addTo(map);
        L.geoJSON(fc(up), { ...baseOpts, style: { fill: false, color: '#2dd4bf', weight: 2.6, opacity: 0.92, lineJoin: 'round', lineCap: 'round' } }).addTo(map);
      }
      if (neighbor.length) L.geoJSON(fc(neighbor), { ...baseOpts, style: { fillColor: '#102434', fillOpacity: 1, color: '#102434', weight: 0.7, opacity: 1 } }).addTo(map);
      if (lp.length) L.geoJSON(fc(lp), { ...baseOpts, style: { fillColor: '#142d3e', fillOpacity: 1, color: '#142d3e', weight: 0.7, opacity: 1 } }).addTo(map);
      if (up.length) L.geoJSON(fc(up), { ...baseOpts, style: { fillColor: '#1a3f50', fillOpacity: 1, color: '#1a3f50', weight: 0.8, opacity: 1 } }).addTo(map);
      if (inlandLakes.length) L.geoJSON(fc(inlandLakes), { ...baseOpts, style: { fillColor: '#081529', fillOpacity: 0.96, color: '#2dd4bf', weight: 0.9, opacity: 0.38 } }).addTo(map);
      if (greatLakes.length) L.geoJSON(fc(greatLakes), { ...baseOpts, style: { fill: false, color: '#2dd4bf', weight: 1.4, opacity: 0.62, lineJoin: 'round', lineCap: 'round' } }).addTo(map);
      if (greatLakes.length) {
        window.UP_GREAT_LAKES_FEATURES = greatLakes;
        window.dispatchEvent(new Event('up-basemap-ready'));
        const lakeTintRenderer = L.svg({ pane: 'lakeTintPane', padding: 0.5 });
        // Deep midnight-blue tint over satellite water with layered teal shoreline glow
        L.geoJSON(fc(greatLakes), {
          pane: 'lakeTintPane',
          renderer: lakeTintRenderer,
          interactive: false,
          style: {
            fill: false,
            color: '#14b8a6',
            weight: 3.4,
            opacity: 0.16,
            lineJoin: 'round',
            lineCap: 'round'
          }
        }).addTo(map);
        L.geoJSON(fc(greatLakes), {
          pane: 'lakeTintPane',
          renderer: lakeTintRenderer,
          interactive: false,
          style: {
            fillColor: '#071D32',
            fillOpacity: 0.34,
            color: '#2dd4bf',
            weight: 1.5,
            opacity: 0.48,
            lineJoin: 'round',
            lineCap: 'round'
          }
        }).addTo(map);
      }
      if (counties.length) {
        L.geoJSON(fc(counties), {
          ...baseOpts,
          style: (feature) => {
            const isUP = feature && feature.properties && feature.properties.region === 'up';
            return { fill: false, color: isUP ? '#2dd4bf' : '#5eead4', weight: isUP ? 0.75 : 0.55, opacity: isUP ? 0.24 : 0.14 };
          }
        }).addTo(map);
      }
    } catch {
      // Progressive enhancement
    }
  }

  function initMap() {
    map = L.map('map', {
      center: CFG.center,
      zoom: CFG.zoom,
      minZoom: CFG.minZoom,
      maxZoom: CFG.maxZoom,
      zoomControl: false,
      // Avoid per-frame opacity scans across the stacked tile layers on phones.
      zoomAnimation: !isReducedMotion(),
      markerZoomAnimation: !isReducedMotion(),
      inertia: !isReducedMotion(),
      fadeAnimation: !isReducedMotion() && !window.matchMedia('(max-width: 480px), (max-height: 480px)').matches,
      attributionControl: true
    });

    window.matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', (event) => {
      if (event.matches) map.stop();
      map.options.inertia = !event.matches;
      map.options.zoomAnimation = !event.matches;
    });

    const basemapPane = map.createPane('basemapPane');
    basemapPane.style.zIndex = '150';
    basemapPane.style.pointerEvents = 'none';
    basemapPane.classList.add('leaflet-basemap-pane');

    const imageryPane = map.createPane('imageryPane');
    imageryPane.style.zIndex = '180';
    imageryPane.classList.add('leaflet-imagery-pane');

    const hillshadePane = map.createPane('hillshadePane');
    hillshadePane.style.zIndex = '190';
    hillshadePane.classList.add('leaflet-hillshade-pane');

    const lakeTintPane = map.createPane('lakeTintPane');
    lakeTintPane.style.zIndex = '195';
    lakeTintPane.style.pointerEvents = 'none';
    lakeTintPane.classList.add('leaflet-lake-tint-pane');

    const labelsPane = map.createPane('labelsPane');
    labelsPane.style.zIndex = '340';
    labelsPane.style.pointerEvents = 'none';
    labelsPane.classList.add('leaflet-labels-pane');

    L.control.zoom({ position: 'topright' }).addTo(map);

    loadOfflineBasemap();

    attachTransparentTileHandlers(
      L.tileLayer(CFG.tiles.imagery, {
        pane: 'imageryPane',
        maxZoom: 18,
        errorTileUrl: '',
        attribution: CFG.tiles.attribution
      })
    ).addTo(map);

    attachTransparentTileHandlers(
      L.tileLayer(CFG.tiles.hillshade, {
        pane: 'hillshadePane',
        maxZoom: 16,
        opacity: 0.30,
        errorTileUrl: '',
        attribution: ''
      })
    ).addTo(map);

    labelsGroup = L.layerGroup([
      attachTransparentTileHandlers(
        L.tileLayer(CFG.tiles.roads, { pane: 'labelsPane', maxZoom: 18, opacity: 0.50, errorTileUrl: '', attribution: '' })
      ),
      attachTransparentTileHandlers(
        L.tileLayer(CFG.tiles.labels, { pane: 'labelsPane', maxZoom: 18, opacity: 0.88, errorTileUrl: '', attribution: '' })
      )
    ]);
    if (layerState.labels) labelsGroup.addTo(map);

    placeGroup = L.layerGroup().addTo(map);

    // Ensure EVERY popup (cluster, place, weather, river, buoy, alert) auto-pans clear of header/radar/sheet
    map.on('movestart zoomstart', () => document.body.classList.add('map-moving'));
    map.on('moveend', () => document.body.classList.remove('map-moving'));

    map.on('popupopen', (e) => {
      const popup = e.popup;
      if (!popup) return;
      const pad = getVisiblePadding();
      if (window.innerWidth <= 400 && popup.getElement()?.querySelector('.cam-group-list')) {
        const zoom = document.querySelector('.leaflet-control-zoom');
        if (zoom) pad.topLeft[1] = Math.max(pad.topLeft[1], zoom.getBoundingClientRect().bottom + 8);
        pad.bottomRight[0] = 16;
      }
      popup.options.autoPanPaddingTopLeft = L.point(pad.topLeft[0], pad.topLeft[1]);
      popup.options.autoPanPaddingBottomRight = L.point(pad.bottomRight[0], pad.bottomRight[1]);
      setTimeout(() => {
        if (popup && map.hasLayer(popup) && popup._adjustPan) {
          popup._adjustPan();
        }
      }, 40);
    });

    updateHudMetrics();
    fitUpBounds(false);

    Object.keys(DEFAULT_LAYERS).forEach((name) => {
      if (name === 'labels' || name === 'cams' || name === 'events' || name === 'windflow') return;
      if (LYR[name] && typeof LYR[name].init === 'function') {
        LYR[name].init(map);
        LYR[name].setVisible(!!layerState[name]);
      }
    });

    if (LYR.events && typeof LYR.events.init === 'function') {
      LYR.events.init(map, {
        onUpdate: () => {
          syncChipUI();
          LYR.rinks.update();
          renderEventsTab();
          renderStatusFooter();
        },
        onFocusEvent: (ev, opts) => {
          if (!layerState.events) toggleMainLayer('events');
          if (opts && opts.enableOnly) return;
          if (!ev) return;
          if (!isSidePanelMode()) setSheetSnap('peek');
          map.stop();
          map.once('moveend', () => {
            if (layerState.events) LYR.events.openEventPopup(ev);
          });
          flyTo(ev.lat, ev.lon, 11, isSidePanelMode() ? currentSnap : 'peek');
        }
      });
      LYR.events.setVisible(!!layerState.events);
    }

    if (LYR.windflow && typeof LYR.windflow.init === 'function') {
      LYR.windflow.init(map, {
        onChange: (st) => {
          layerState.windflow = !!st.visible;
          STORE.saveLayerState(layerState);
          syncChipUI();
          renderStatusFooter();
        }
      });
      LYR.windflow.setVisible(!!layerState.windflow);
    }

    map.on('zoomend', renderPlaceMarkers);
    renderPlaceMarkers();
  }

  function categoryGlyph(cat) {
    if (window.UP_ICONS && window.UP_ICONS.svg) {
      return window.UP_ICONS.svg(cat, 15);
    }
    return '•';
  }

  /**
   * Self-hosted clustering up to zoom 13 whenever markers overlap on screen.
   * Includes a second merge pass so cluster badges never overlap one another.
   */
  function renderPlaceMarkers() {
    if (!map || !placeGroup) return;
    // Leaflet already repositions unchanged markers during zoom.
    const stale = new Set(placeMarkers.keys());
    function keep(key, create) {
      stale.delete(key);
      if (!placeMarkers.has(key)) placeMarkers.set(key, create().addTo(placeGroup));
    }
    function single(p) {
      keep(p.id === selectedPlaceId ? 'selected:' + p.id : p.id, () => buildSinglePlaceMarker(p));
    }
    function finish() {
      stale.forEach(key => {
        placeGroup.removeLayer(placeMarkers.get(key));
        placeMarkers.delete(key);
      });
      scheduleWeatherRelayout();
    }

    const zoom = map.getZoom();
    const shouldCluster = zoom <= 13;
    const radiusPx = zoom <= 6 ? 46 : zoom <= 7 ? 40 : zoom <= 9 ? 34 : 30;

    if (!shouldCluster) {
      PLACES.forEach(single);
      finish();
      return;
    }

    const clusters = [];
    PLACES.forEach((p) => {
      if (p.id === selectedPlaceId) {
        single(p);
        return;
      }
      const pt = map.latLngToLayerPoint([p.lat, p.lon]);
      let placed = false;
      for (let i = 0; i < clusters.length; i++) {
        const c = clusters[i];
        if (Math.hypot(pt.x - c.x, pt.y - c.y) <= radiusPx) {
          c.places.push(p);
          const n = c.places.length;
          c.lat = c.places.reduce((s, item) => s + item.lat, 0) / n;
          c.lon = c.places.reduce((s, item) => s + item.lon, 0) / n;
          const npt = map.latLngToLayerPoint([c.lat, c.lon]);
          c.x = npt.x;
          c.y = npt.y;
          placed = true;
          break;
        }
      }
      if (!placed) {
        clusters.push({ lat: p.lat, lon: p.lon, x: pt.x, y: pt.y, places: [p] });
      }
    });

    // Second pass: merge any clusters whose rendered badges still overlap
    let merged = true;
    while (merged) {
      merged = false;
      for (let i = 0; i < clusters.length; i++) {
        for (let j = i + 1; j < clusters.length; j++) {
          const a = clusters[i];
          const b = clusters[j];
          const minDist = (a.places.length > 1 || b.places.length > 1) ? 40 : 30;
          if (Math.hypot(a.x - b.x, a.y - b.y) < minDist) {
            a.places = a.places.concat(b.places);
            const n = a.places.length;
            a.lat = a.places.reduce((s, item) => s + item.lat, 0) / n;
            a.lon = a.places.reduce((s, item) => s + item.lon, 0) / n;
            const npt = map.latLngToLayerPoint([a.lat, a.lon]);
            a.x = npt.x;
            a.y = npt.y;
            clusters.splice(j, 1);
            merged = true;
            break;
          }
        }
        if (merged) break;
      }
    }

    clusters.forEach((c) => {
      if (c.places.length === 1) {
        single(c.places[0]);
      } else {
        keep('cluster:' + c.places.map(p => p.id).join(','), () => buildClusterMarker(c));
      }
    });
    finish();
  }

  function buildClusterMarker(c) {
    const count = c.places.length;
    const size = count >= 6 ? 38 : 34;
    const icon = L.divIcon({
      className: 'cluster-icon-wrap',
      html: `<div class="place-cluster" data-fit-icon title="${count} places">${count}</div>`,
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2]
    });
    const marker = L.marker([c.lat, c.lon], { icon, zIndexOffset: 280 });
    marker.on('click', () => {
      const bounds = L.latLngBounds(c.places.map((p) => [p.lat, p.lon]));
      const span = bounds.getNorthEast().distanceTo(bounds.getSouthWest());
      if (map.getZoom() < 11 && span > 900) {
        const pad = getVisiblePadding();
        map.fitBounds(bounds, {
          paddingTopLeft: pad.topLeft,
          paddingBottomRight: pad.bottomRight,
          maxZoom: 12,
          animate: !isReducedMotion()
        });
      } else {
        openClusterPopup(c);
      }
    });
    return marker;
  }

  function openClusterPopup(cluster) {
    const pad = getVisiblePadding();
    const listHtml = cluster.places
      .map((p) => `<button class="popup-btn" data-format="cluster-action" data-cluster-place="${esc(p.id)}">${esc(p.name)}</button>`)
      .join('');
    const pop = L.popup({
      maxWidth: 250,
      autoPan: true,
      autoPanPaddingTopLeft: L.point(pad.topLeft[0], pad.topLeft[1]),
      autoPanPaddingBottomRight: L.point(pad.bottomRight[0], pad.bottomRight[1])
    })
      .setLatLng([cluster.lat, cluster.lon])
      .setContent(`<div class="popup-title">${cluster.places.length} places here</div>${listHtml}`)
      .openOn(map);
    setTimeout(() => {
      const el = pop.getElement();
      if (!el) return;
      el.querySelectorAll('[data-cluster-place]').forEach((btn) => {
        btn.addEventListener('click', () => {
          map.closePopup();
          selectPlace(btn.dataset.clusterPlace, true);
        });
      });
    }, 30);
  }

  function buildSinglePlaceMarker(p) {
    const catClass = 'cat-' + p.category.toLowerCase();
    const selClass = p.id === selectedPlaceId ? 'selected' : '';
    const icon = L.divIcon({
      className: 'place-icon-wrap',
      html: `<div class="place-marker ${esc(catClass)} ${selClass}" title="${esc(p.name)}" aria-label="${esc(p.name)}">${categoryGlyph(p.category)}</div>`,
      iconSize: [28, 28],
      iconAnchor: [14, 14]
    });
    const marker = L.marker([p.lat, p.lon], { icon, zIndexOffset: p.id === selectedPlaceId ? 800 : 180 });
    marker.on('click', () => selectPlace(p.id, true));
    return marker;
  }

  /* =========================================================
     Bottom Sheet Drag & 3-Height Snap (peek, half, full)
     ========================================================= */
  function getSnapOffsets() {
    const sheet = document.getElementById('sheet');
    const h = sheet.getBoundingClientRect().height || window.innerHeight * 0.85;
    const safeBottom = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-bottom')) || 0;
    return {
      full: 0,
      half: Math.round(h * 0.40),
      peek: Math.max(0, Math.round(h - 84 - safeBottom))
    };
  }

  function setSheetSnap(snap) {
    currentSnap = snap;
    const sheet = document.getElementById('sheet');
    if (!sheet) return;
    sheet.dataset.snap = snap;
    const handle = document.getElementById('sheet-handle');
    handle.setAttribute('aria-label', snap === 'full' ? 'Collapse panel' : 'Expand panel');
    handle.setAttribute('aria-expanded', String(snap !== 'peek'));
    if (isSidePanelMode()) {
      sheet.style.removeProperty('--sheet-y');
      document.documentElement.style.setProperty('--sheet-visible-h', '0px');
      scheduleWeatherRelayout();
      return;
    }
    const offsets = getSnapOffsets();
    const y = offsets[snap] != null ? offsets[snap] : offsets.peek;
    sheet.style.setProperty('--sheet-y', `${y}px`);
    const sheetH = sheet.getBoundingClientRect().height || window.innerHeight * 0.85;
    const visibleH = Math.max(0, Math.round(sheetH - y));
    document.documentElement.style.setProperty('--sheet-visible-h', `${visibleH}px`);
    // Wait until the CSS transform transition completes before recalculating label positions
    scheduleWeatherRelayout(420);
  }

  function initSheetDrag() {
    const sheet = document.getElementById('sheet');
    const handle = document.getElementById('sheet-handle');
    const peekBtn = document.getElementById('peek-expand-btn');
    if (!sheet || !handle) return;

    sheet.addEventListener('transitionend', (e) => {
      if (e.target === sheet && e.propertyName === 'transform') {
        scheduleWeatherRelayout(0);
      }
    });

    let startY = 0;
    let startOffset = 0;
    let dragging = false;
    let moved = false;

    handle.addEventListener('pointerdown', (e) => {
      if (isSidePanelMode()) return;
      dragging = true;
      moved = false;
      startY = e.clientY;
      const offsets = getSnapOffsets();
      startOffset = offsets[currentSnap] ?? offsets.peek;
      sheet.classList.add('dragging');
      handle.setPointerCapture(e.pointerId);
    });

    handle.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dy = e.clientY - startY;
      if (Math.abs(dy) > 4) moved = true;
      const offsets = getSnapOffsets();
      const clamped = Math.max(offsets.full, Math.min(offsets.peek + 24, startOffset + dy));
      sheet.style.setProperty('--sheet-y', `${clamped}px`);
    });

    function endDrag(e) {
      if (!dragging) return;
      dragging = false;
      sheet.classList.remove('dragging');
      if (!moved) { setSheetSnap(currentSnap); return; }
      const offsets = getSnapOffsets();
      const dy = e.clientY - startY;
      const currentY = startOffset + dy;
      const candidates = Object.entries(offsets).sort((a, b) => Math.abs(a[1] - currentY) - Math.abs(b[1] - currentY));
      setSheetSnap(candidates[0][0]);
    }

    handle.addEventListener('click', e => {
      if (isSidePanelMode() || (e.detail && moved)) return;
      setSheetSnap(currentSnap === 'peek' ? 'half' : currentSnap === 'half' ? 'full' : 'peek');
    });
    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);

    if (peekBtn) {
      peekBtn.addEventListener('click', () => {
        setSheetSnap(currentSnap === 'peek' ? 'half' : currentSnap === 'half' ? 'full' : 'peek');
      });
    }

    window.addEventListener('resize', () => {
      scheduleHudMetricsUpdate();
      setSheetSnap(currentSnap);
      if (map) map.invalidateSize({ animate: false });
      renderPeekStatus();
      scheduleWeatherRelayout();
    });
    setSheetSnap('peek');
  }

  /* =========================================================
     Layer Toggle Chips
     ========================================================= */
  function syncChipUI() {
    document.querySelectorAll('[data-layer]').forEach((btn) => {
      const name = btn.dataset.layer;
      btn.setAttribute('aria-pressed', String(!!layerState[name]));
      const st = LYR[name] && LYR[name].getState ? LYR[name].getState() : null;
      const offline = st && (st.status === 'offline' || st.status === 'unavailable' || st.status === 'partial');
      btn.classList.toggle('is-offline', !!layerState[name] && !!offline);
    });
  }

  function toggleMainLayer(name) {
    layerState[name] = !layerState[name];
    STORE.saveLayerState(layerState);

    if (name === 'labels') {
      if (layerState.labels && !map.hasLayer(labelsGroup)) labelsGroup.addTo(map);
      if (!layerState.labels && map.hasLayer(labelsGroup)) map.removeLayer(labelsGroup);
    } else if (name === 'cams') {
      if (window.UP_MEDIA && window.UP_MEDIA.setCamsVisible) {
        window.UP_MEDIA.setCamsVisible(layerState.cams, { silent: true });
      }
    } else if (name === 'windflow') {
      if (LYR.windflow && LYR.windflow.setVisible) {
        LYR.windflow.setVisible(layerState.windflow);
        const st = LYR.windflow.getState();
        layerState.windflow = !!st.visible;
        STORE.saveLayerState(layerState);
        const msg = document.getElementById('marine-status');
        if (msg && st.status === 'reduced-motion') {
          msg.textContent = 'Lake flow particles stay off while Reduced Motion is enabled.';
          msg.hidden = false;
        }
      }
    } else if (LYR[name] && LYR[name].setVisible) {
      LYR[name].setVisible(layerState[name]);
    }

    syncChipUI();
    scheduleHudMetricsUpdate();
    renderStatusFooter();
    scheduleWeatherRelayout();
  }

  function initLayerChips() {
    document.querySelectorAll('[data-layer]').forEach((btn) => {
      btn.addEventListener('click', () => toggleMainLayer(btn.dataset.layer));
    });
    syncChipUI();
  }

  function triggerPanelEnter(el) {
    if (!el || isReducedMotion()) return;
    el.classList.remove('panel-enter');
    void el.offsetWidth;
    el.classList.add('panel-enter');
  }

  /* =========================================================
     Tabs & Place Filtering
     ========================================================= */
  function switchTab(tabName) {
    document.getElementById('sheet').classList.remove('detail-open');
    document.getElementById('place-detail-view').classList.add('hidden');
    document.getElementById('tabs-view').classList.remove('hidden');

    document.querySelectorAll('.tab-btn').forEach((b) => {
      const active = b.dataset.tab === tabName;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
      b.tabIndex = active ? 0 : -1;
    });
    document.querySelectorAll('.tab-panel').forEach((p) => {
      const active = p.id === 'panel-' + tabName;
      p.classList.toggle('active', active);
      p.hidden = !active;
      if (active) triggerPanelEnter(p);
    });

    if (tabName === 'alerts') renderAlertsTab();
    if (tabName === 'water') renderWaterTab();
    if (tabName === 'water' && LYR.marine && LYR.marine.ensureWaterTabLoaded) {
      LYR.marine.ensureWaterTabLoaded();
    }

    // On mobile and short-wide landscape, scroll cleanly to #tabs-view relative to #sheet-body
    // (offsetTop was relative to .sheet, which included the handle+peekBar and overscrolled ~93px)
    if (!isLeftSidePanel()) {
      const body = document.getElementById('sheet-body');
      const tabsView = document.getElementById('tabs-view');
      if (body && tabsView) {
        const bodyTop = body.getBoundingClientRect().top;
        const tabsTop = tabsView.getBoundingClientRect().top;
        const padTop = parseFloat(getComputedStyle(body).paddingTop) || 12;
        const target = Math.max(0, Math.round(body.scrollTop + (tabsTop - bodyTop) - padTop));
        body.scrollTo({ top: target, behavior: isReducedMotion() ? 'auto' : 'smooth' });
      }
    }
  }

  function initTabs() {
    const tabs = Array.from(document.querySelectorAll('.tab-btn'));
    tabs.forEach((b, i) => {
      b.addEventListener('click', () => switchTab(b.dataset.tab));
      b.addEventListener('keydown', (event) => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        let next;
        switch (event.key) {
          case 'ArrowLeft': next = (i + tabs.length - 1) % tabs.length; break;
          case 'ArrowRight': next = (i + 1) % tabs.length; break;
          case 'Home': next = 0; break;
          case 'End': next = tabs.length - 1; break;
          default: return;
        }
        event.preventDefault();
        tabs[next].focus({ preventScroll: true });
        switchTab(tabs[next].dataset.tab);
      });
    });

    document.querySelectorAll('.filter-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        activePlaceFilter = chip.dataset.cat;
        document.querySelectorAll('.filter-chip').forEach((c) => c.classList.toggle('active', c === chip));
        renderPlacesList();
      });
    });

    document.getElementById('back-to-tabs-btn').addEventListener('click', () => {
      selectedPlaceId = null;
      renderSkyTab();
      document.getElementById('sheet').classList.remove('detail-open');
      renderPlaceMarkers();
      renderPeekStatus(); // Immediately restore overview sunrise/sunset summary
      document.getElementById('place-detail-view').classList.add('hidden');
      document.getElementById('tabs-view').classList.remove('hidden');
      if (!isSidePanelMode()) setSheetSnap('half');
    });
  }

  /* =========================================================
     Renderers: Peek Line, Tonight Card, Tabs, Place Detail
     ========================================================= */
  function getSelectedRef() {
    if (selectedPlaceId) {
      const p = PLACES.find((x) => x.id === selectedPlaceId);
      if (p) return { name: p.name, lat: p.lat, lon: p.lon, tz: p.tz || DAY.zoneForCounty(p.county) };
    }
    return { ...CFG.refPoint, tz: 'America/Detroit' };
  }

  function renderPeekStatus() {
    const aurora = LYR.aurora.getState();
    const alerts = LYR.alerts.getState();
    const ref = getSelectedRef();
    const sun = DAY.getSunTimes(ref.lat, ref.lon, new Date(), ref.tz);
    const narrow = window.innerWidth <= 420;

    const kpText = LYR.aurora.isFresh() && aurora.kp != null ? `Kp ${aurora.kp.toFixed(1)}` : aurora.isDark ? 'Kp —' : 'Day';
    const alertCount = alerts.alerts ? alerts.alerts.length : 0;

    let alertText = '';
    if (alerts.status === 'idle') {
      alertText = narrow ? 'Alerts…' : 'Alerts loading';
    } else if (alerts.status === 'unavailable') {
      alertText = narrow ? 'Alerts N/A' : 'Alerts unavailable';
    } else if (alerts.status === 'partial') {
      const failed = (alerts.failedFeeds || []).join('/');
      alertText = alertCount > 0 ? `${alertCount}+ alerts (${failed} N/A)` : `${failed} alerts N/A`;
    } else if (alerts.status === 'offline') {
      alertText = `${alertCount} saved ${alertCount === 1 ? 'alert' : 'alerts'}`;
    } else {
      alertText = `${alertCount} ${alertCount === 1 ? 'alert' : 'alerts'}`;
    }

    const rising = sun.nextSunrise < sun.nextSunset;
    const sunPrefix = narrow ? (rising ? '↑' : '↓') : (rising ? 'sunrise' : 'sunset');
    const sunText = `${sunPrefix} ${DAY.formatTime(rising ? sun.nextSunrise : sun.nextSunset, ref.tz)}`;

    document.getElementById('peek-status').textContent = `${kpText} • ${alertText} • ${sunText}`;

    const badge = document.getElementById('alerts-count-badge');
    if ((alerts.status === 'ok' || alerts.status === 'partial') && alertCount > 0) {
      badge.textContent = alerts.status === 'partial' ? `${alertCount}+` : String(alertCount);
      badge.classList.remove('hidden');
    } else if (alerts.status === 'offline' && alertCount > 0) {
      badge.textContent = `${alertCount}*`;
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }

  function renderTonightCard() {
    currentTonight = window.UP_TONIGHT.pick({
      aurora: LYR.aurora.getState(),
      alerts: LYR.alerts.getState(),
      buoys: LYR.buoys.getState(),
      places: PLACES
    });

    const badge = document.getElementById('tonight-badge');
    badge.textContent = currentTonight.badge;
    badge.className = 'tonight-badge ' + (currentTonight.badgeClass || '');
    document.getElementById('tonight-title').textContent = currentTonight.title;
    document.getElementById('tonight-desc').textContent = currentTonight.desc;
    document.getElementById('tonight-tip').textContent = currentTonight.tip;

    const detBtn = document.getElementById('tonight-details-btn');
    detBtn.classList.toggle('hidden', !currentTonight.placeId);
  }

  function renderSkyTab() {
    const container = document.getElementById('sky-content');
    const aurora = LYR.aurora.getState();
    const weather = LYR.weather.getState();
    const ref = getSelectedRef();
    const sun = DAY.getSunTimes(ref.lat, ref.lon, new Date(), ref.tz);

    const auroraStatusText = aurora.status === 'ok' && !LYR.aurora.isFresh() ? 'Stale observation' :
      aurora.status === 'daytime'
        ? 'Daytime · fetches after dark'
        : aurora.status === 'offline'
        ? `Offline · saved (${STORE.formatAgo(aurora.updatedAt)})`
        : aurora.status === 'unavailable'
        ? 'Unavailable'
        : STORE.formatAgo(aurora.updatedAt);

    const auroraBanner =
      aurora.status === 'daytime'
        ? '<div class="status-banner info">Sun is above the horizon over the U.P. — Kp &amp; OVATION refresh automatically after dark.</div>'
        : aurora.status === 'offline'
        ? '<div class="status-banner">Offline · showing saved aurora data.</div>'
        : aurora.status === 'unavailable'
        ? '<div class="status-banner">Aurora feed unavailable right now.</div>'
        : '';

    const weatherFresh =
      weather.status === 'offline'
        ? 'Offline · saved'
        : weather.status === 'unavailable'
        ? 'Unavailable'
        : STORE.formatAgo(weather.updatedAt);

    const weatherRows = (weather.spots || [])
      .map((s) => {
        const tzAbbr = DAY.tzAbbr(s.tz);
        const nextStr = (s.next3 || [])
          .map((h) => `${h.label} ${Math.round(h.temp)}°`)
          .join(' · ');
        return `
          <button class="list-row" type="button" data-fly-lat="${Number(s.lat)}" data-fly-lon="${Number(s.lon)}" data-fly-zoom="10">
            <div class="row-main">
              <span class="row-title">${esc(s.name)}</span>
              <span class="row-sub">${esc(s.condition)} · Cloud ${esc(s.cloud)}% · Wind ${s.wind == null ? '—' : Math.round(s.wind) + ' mph'}</span>
              ${nextStr ? `<span class="row-sub">Next (${tzAbbr}): ${esc(nextStr)}</span>` : ''}
            </div>
            <div class="row-right">
              <span class="row-temp">${Math.round(s.temp)}°F</span>
              <span class="row-feels">feels ${Math.round(s.feelsLike)}°</span>
            </div>
          </button>
        `;
      })
      .join('');

    const pair = ['ishpeming', 'marquette'].map(id => weather.spots.find(s => s.id === id));
    const comparison = pair.every(Boolean) ? `
      <section class="data-card comparison">
        <div class="card-head"><h3 class="card-title">Ishpeming vs Marquette</h3></div>
        <div class="compare-grid">${pair.map(s => {
          const hour = s.next3?.[0];
          return `<div><strong>${esc(s.name)}</strong>
            <b>${Math.round(s.temp)}°F</b>Wind ${s.wind == null ? '—' : Math.round(s.wind) + ' mph'}<br>
            Precip ${hour?.precip == null ? '—' : Math.round(hour.precip) + '%'}<br>
            ${hour ? esc(LYR.weather.wmoLabel(hour.code)) : '—'}</div>`;
        }).join('')}</div>
        <div class="popup-sub">Precipitation &amp; outlook next hour · ${esc(weatherFresh)}</div>
      </section>` : '';
    STORE.patchPanel(container, `
      ${comparison}
      <div class="data-card ${aurora.status === 'offline' || aurora.status === 'unavailable' ? 'dimmed' : ''}">
        <div class="card-head">
          <h3 class="card-title"><span class="chip-dot dot-aurora"></span>Aurora (NOAA SWPC)</h3>
          <span class="freshness-text ${aurora.status === 'offline' ? 'is-offline' : ''}">${esc(auroraStatusText)}</span>
        </div>
        ${auroraBanner}
        <div class="stat-grid">
          <div class="stat-box">
            <div class="stat-label">Kp Index</div>
            <div class="stat-value">${aurora.kp != null ? aurora.kp.toFixed(1) : '—'}</div>
            <div class="stat-sub">${!LYR.aurora.isFresh() ? 'Not current' : aurora.kp >= 5 ? 'Storm watch' : aurora.kp >= 4 ? 'Active' : aurora.kp != null ? 'Quiet' : '—'}</div>
          </div>
          <div class="stat-box">
            <div class="stat-label">U.P. Prob</div>
            <div class="stat-value">${aurora.isDark ? Math.round(aurora.upMaxProb) + '%' : 'Dark only'}</div>
            <div class="stat-sub">OVATION model</div>
          </div>
          <div class="stat-box">
            <div class="stat-label">Sky State</div>
            <div class="stat-value" data-format="solar-value">${sun.isDark ? 'Night' : sun.isTwilight ? 'Twilight' : 'Day'}</div>
            <div class="stat-sub">${sun.elevation.toFixed(1)}° sun</div>
          </div>
        </div>
      </div>

      <div class="data-card">
        <div class="card-head">
          <h3 class="card-title"><span class="chip-dot dot-daylight"></span>Daylight · ${esc(ref.name)}</h3>
          <span class="freshness-text">computed live</span>
        </div>
        <div class="stat-grid cols-2">
          <div class="stat-box">
            <div class="stat-label">Sunrise / Golden</div>
            <div class="stat-value" data-format="solar-value">${DAY.formatTime(sun.nextSunrise, ref.tz)}</div>
            <div class="stat-sub">Golden until ${DAY.formatTime(sun.nextGoldenEnd, ref.tz)}</div>
          </div>
          <div class="stat-box">
            <div class="stat-label">Sunset / Golden</div>
            <div class="stat-value" data-format="solar-value">${DAY.formatTime(sun.nextSunset, ref.tz)}</div>
            <div class="stat-sub">Golden from ${DAY.formatTime(sun.nextGoldenStart, ref.tz)}</div>
          </div>
        </div>
      </div>

      <div class="data-card ${weather.status === 'offline' || weather.status === 'unavailable' ? 'dimmed' : ''}">
        <div class="card-head">
          <h3 class="card-title"><span class="chip-dot dot-weather"></span>Weather (8 U.P. Spots)</h3>
          <span class="freshness-text ${weather.status === 'offline' ? 'is-offline' : ''}">${esc(weatherFresh)}</span>
        </div>
        ${weatherRows || '<div class="status-banner">Weather feed unavailable right now.</div>'}
      </div>
    `);

    bindFlyRows(container);
  }

  function renderWaterTab() {
    const container = document.getElementById('water-content');
    const rivers = LYR.rivers.getState();
    const buoys = LYR.buoys.getState();

    const riverFresh =
      rivers.status === 'offline'
        ? 'Offline · saved'
        : rivers.status === 'unavailable'
        ? 'Unavailable'
        : STORE.formatAgo(rivers.updatedAt);

    const riverRows = (rivers.stations || [])
      .map((r) => {
        const val = LYR.rivers.formatReading(r);
        const chgText = LYR.rivers.formatChange(r);
        const note = r.isFallback ? ' · gauge height' : '';
        const pillHtml = r.trend === 'none'
          ? ''
          : `<span class="trend-pill trend-${esc(r.trend)}">${esc(r.trend)}</span>`;
        return `
          <button class="list-row river-row" type="button" data-fly-lat="${Number(r.lat)}" data-fly-lon="${Number(r.lon)}" data-fly-zoom="11">
            <div class="row-main">
              <span class="row-title">${esc(r.name)}</span>
              <span class="row-sub">USGS ${esc(r.siteId)}${esc(note)} · ${esc(chgText)}</span>
            </div>
            <div class="row-right">
              <span data-format="river-reading">${esc(val)}</span>
              ${pillHtml}
            </div>
          </button>
        `;
      })
      .join('');

    const buoyFresh = !layerState.buoys
      ? 'Off (toggle chip)'
      : buoys.status === 'loading'
      ? 'Loading…'
      : buoys.status === 'partial'
      ? 'Partial data'
      : buoys.status === 'offline'
      ? 'Offline · saved'
      : buoys.status === 'unavailable'
      ? 'Unavailable'
      : STORE.formatAgo(buoys.updatedAt);

    const buoyRows = (buoys.buoys || [])
      .map((b) => {
        const wave = b.fresh && b.waveFt != null
          ? `${b.waveFt.toFixed(1)} ft`
          : b.fresh && b.airTempF != null
          ? `${Math.round(b.airTempF)}°F`
          : b.fresh
          ? 'Active'
          : '';
        const obsLabel = b.observedAt ? `Obs ${LYR.buoys.formatObsTime(b.waveFt != null && b.waveAt ? b.waveAt : b.observedAt)}` : 'No recent data';
        const sub = [
          b.fresh && b.windMph != null ? `Wind ${Math.round(b.windMph)} mph` : null,
          b.fresh && b.waterTempF != null ? `Water ${Math.round(b.waterTempF)}°F` : null,
          LYR.buoys.savedReading(b),
          obsLabel,
          `GLOS ${b.orgId}`
        ]
          .filter(Boolean)
          .join(' · ');
        const rightHtml = b.fresh
          ? `<span data-format="wave-reading">${esc(wave)}</span>`
          : `<span class="trend-pill trend-none">stale</span>`;
        return `
          <button class="list-row" type="button" data-fly-lat="${Number(b.lat)}" data-fly-lon="${Number(b.lon)}" data-fly-zoom="10" data-tone="${b.fresh ? '' : 'stale'}">
            <div class="row-main">
              <span class="row-title">${esc(b.name)}</span>
              <span class="row-sub">${esc(sub)}</span>
            </div>
            <div class="row-right">
              ${rightHtml}
            </div>
          </button>
        `;
      })
      .join('');

    const shoreRows = (buoys.shoreStations || [])
      .map((s) => {
        const dir = LYR.buoys.degToCompass ? LYR.buoys.degToCompass(s.windDir) : '';
        const windStr = s.fresh && s.windMph != null ? `${dir ? dir + ' ' : ''}${Math.round(s.windMph)} mph` : '';
        const obsLabel = s.observedAt ? `Obs ${LYR.buoys.formatObsTime(s.observedAt)}` : 'No recent data';
        const sub = [
          s.fresh && s.gustMph != null ? `Gust ${Math.round(s.gustMph)} mph` : null,
          s.fresh && s.tempF != null ? `Air ${Math.round(s.tempF)}°F` : null,
          LYR.buoys.savedReading(s),
          obsLabel,
          `NWS ${s.id}`
        ]
          .filter(Boolean)
          .join(' · ');
        const rightHtml = s.fresh
          ? `<span data-format="wind-reading">${esc(windStr || 'Obs')}</span>`
          : `<span class="trend-pill trend-none">stale</span>`;
        return `
          <button class="list-row" type="button" data-fly-lat="${Number(s.lat)}" data-fly-lon="${Number(s.lon)}" data-fly-zoom="10" data-tone="${s.fresh ? '' : 'stale'}">
            <div class="row-main">
              <span class="row-title">${esc(s.name)} <span class="station-tag">Shore</span></span>
              <span class="row-sub">${esc(sub)}</span>
            </div>
            <div class="row-right">
              ${rightHtml}
            </div>
          </button>
        `;
      })
      .join('');

    const expandedLake = container.querySelector('.marine-details[open]') &&
      container.querySelector('[data-select-lake].active')?.dataset.selectLake;
    const lakeConditionsHtml = LYR.marine && LYR.marine.renderLakeConditionsHtml
      ? LYR.marine.renderLakeConditionsHtml()
      : '';

    STORE.patchPanel(container, `
      ${lakeConditionsHtml}

      <div class="data-card ${!layerState.buoys ? '' : buoys.status === 'offline' || buoys.status === 'unavailable' ? 'dimmed' : ''}">
        <div class="card-head">
          <h3 class="card-title"><span class="chip-dot dot-buoys"></span>Lake Observations (Buoys &amp; Shore)</h3>
          <span class="freshness-text ${buoys.status === 'offline' ? 'is-offline' : ''}">${esc(buoyFresh)}</span>
        </div>
        ${
          !layerState.buoys
            ? '<div class="status-banner info">Lake observations are off by default. Tap the <strong>Buoys</strong> chip (or Marine → Lake obs) to load GLOS buoys &amp; NWS shore stations.</div>'
            : (buoyRows + shoreRows) || '<div class="status-banner">No recent lake observations available right now.</div>'
        }
      </div>

      <div class="data-card ${rivers.status === 'offline' || rivers.status === 'unavailable' ? 'dimmed' : ''}">
        <div class="card-head">
          <h3 class="card-title"><span class="chip-dot dot-rivers"></span>U.P. Rivers (USGS)</h3>
          <span class="freshness-text ${rivers.status === 'offline' ? 'is-offline' : ''}">${esc(riverFresh)}</span>
        </div>
        ${riverRows || '<div class="status-banner">River gauge data is currently unavailable or timed out. Tap Refresh to retry.</div>'}
      </div>
    `);

    if (LYR.marine && LYR.marine.bindLakeConditionsEvents) {
      LYR.marine.bindLakeConditionsEvents(container);
      const details = container.querySelector('.marine-details');
      if (details && expandedLake === LYR.marine.getState().selectedLake) details.open = true;
    }
    bindFlyRows(container);
  }

  function showAlert(alert) {
    const bounds = L.latLngBounds([]);
    for (const geometry of alert.geometries || []) {
      if (STORE.validPolygon(geometry)) bounds.extend(L.geoJSON(geometry).getBounds());
    }
    if (bounds.isValid()) {
      if (!layerState.alerts) toggleMainLayer('alerts');
      if (!isSidePanelMode()) setSheetSnap('peek');
      const pad = getVisiblePadding('peek');
      map.closePopup();
      map.fitBounds(bounds, { paddingTopLeft: pad.topLeft, paddingBottomRight: pad.bottomRight,
        maxZoom: 12, animate: false });
    } else {
      if (!isSidePanelMode()) setSheetSnap('full');
      switchTab('alerts');
      const index = LYR.alerts.getState().alerts.indexOf(alert);
      const entry = document.querySelectorAll('.alert-card')[index];
      entry?.focus({ preventScroll: true });
      entry?.scrollIntoView({ block: 'nearest' });
    }
  }

  function renderAlertsTab() {
    const container = document.getElementById('alerts-content');
    const alertsState = LYR.alerts.getState();

    const freshText =
      alertsState.status === 'idle'
        ? 'Loading…'
        : alertsState.status === 'partial'
        ? `Partial (${(alertsState.failedFeeds || []).join('/')} unavailable)`
        : alertsState.status === 'offline'
        ? `Offline · saved (${STORE.formatAgo(alertsState.updatedAt)})`
        : alertsState.status === 'unavailable'
        ? 'Unavailable'
        : STORE.formatAgo(alertsState.updatedAt);

    const cards = (alertsState.alerts || [])
      .map((a, index) => {
        const id = String(a.id).split('/').pop();
        const link = 'https://api.weather.gov/alerts/' + encodeURIComponent(id);
        const sev = String(a.severity || 'unknown').toLowerCase();
        const exp = a.expires
          ? new Date(a.expires).toLocaleString('en-US', {
              timeZone: 'America/Detroit',
              month: 'short',
              day: 'numeric',
              hour: 'numeric',
              minute: '2-digit'
            }) + ' ET'
          : '—';
        return `
          <article tabindex="-1" class="alert-card sev-${esc(sev)}">
            <div class="card-head">
              <h3 class="alert-headline">${esc(a.event)}</h3>
              <span class="freshness-text">${esc(a.severity)}</span>
            </div>
            <div class="alert-meta">${esc(a.areaDesc)} · Until ${esc(exp)}</div>
            <p class="alert-desc">${esc(a.headline || a.description)}</p>
            <div class="popup-links">
              <a class="popup-link" target="_blank" rel="noopener noreferrer" href="${esc(link)}">Full NWS alert ↗</a>
              <button class="mini-btn" data-alert-index="${index}" ${a.geometries.length ? '' : 'disabled'}>Show affected area</button>
            </div>
          </article>
        `;
      })
      .join('');

    let warningBanner = '';
    if (alertsState.status === 'partial') {
      warningBanner = `<div class="status-banner">Partial data: ${esc((alertsState.failedFeeds || []).join(' and '))} alerts could not be checked right now.</div>`;
    } else if (alertsState.status === 'offline' && cards) {
      warningBanner = '<div class="status-banner">Offline · showing saved alerts.</div>';
    }

    let emptyHtml = '';
    if (!cards) {
      if (alertsState.status === 'idle') {
        emptyHtml = '<div class="status-banner info">Loading active NWS alerts for the U.P. and surrounding Great Lakes marine zones…</div>';
      } else if (alertsState.status === 'unavailable') {
        emptyHtml = '<div class="status-banner">NWS alert feed unavailable right now. Active advisories could not be checked.</div>';
      } else if (alertsState.status === 'partial') {
        emptyHtml = '<div class="status-banner">No alerts returned from the available feed; the other feed could not be checked.</div>';
      } else if (alertsState.status === 'offline') {
        const lastCheck = alertsState.updatedAt ? ` (${STORE.formatAgo(alertsState.updatedAt).replace('updated ', '')})` : '';
        emptyHtml = `<div class="status-banner">Offline · no active alerts at the last successful check${esc(lastCheck)}.</div>`;
      } else {
        emptyHtml = '<div class="status-banner info">No active NWS weather or marine advisories for the Upper Peninsula right now.</div>';
      }
    }

    STORE.patchPanel(container, `
      <div class="data-card ${alertsState.status === 'offline' || alertsState.status === 'unavailable' || alertsState.status === 'partial' ? 'dimmed' : ''}">
        <div class="card-head">
          <h3 class="card-title"><span class="chip-dot dot-alerts"></span>NWS Active Alerts (U.P. &amp; Superior)</h3>
          <span class="freshness-text ${alertsState.status === 'offline' || alertsState.status === 'partial' ? 'is-offline' : ''}">${esc(freshText)}</span>
        </div>
        ${warningBanner}
        ${cards || emptyHtml}
      </div>
    `);
  }

  let placesSearchQuery = '';
  let placesPageLimit = 50;
  let placesSearchSeq = 0;
  let searchIndexRequested = false;
  let announcementTimer;

  async function renderPlacesList() {
    clearTimeout(announcementTimer);
    const seq = ++placesSearchSeq;
    const container = document.getElementById('places-list');
    const loadMoreBtn = document.getElementById('places-load-more');
    if (!container) return;
    const q = placesSearchQuery.trim().toLowerCase();

    const curatedMatches = PLACES.filter((p) => {
      if (activePlaceFilter !== 'all' && p.category !== activePlaceFilter) return false;
      if (q && !p.name.toLowerCase().includes(q) && !p.category.toLowerCase().includes(q)) return false;
      return true;
    }).map((p) => ({ kind: 'curated', item: p }));

    let natureMatches = [];
    if (window.UP_NATURE) {
      const typeMap = {
        all: 'all',
        Waterfall: 'waterfall',
        Lighthouse: 'lighthouse',
        Overlook: 'scenic',
        Beach: 'beach',
        Trail: 'trail',
        Lake: 'lake',
        River: 'river',
        Park: 'park'
      };
      const natType = typeMap[activePlaceFilter];
      if (natType) {
        const shouldUseFullIndex =
          searchIndexRequested || !!q || activePlaceFilter !== 'all' || (window.UP_NATURE.isSearchIndexLoaded && window.UP_NATURE.isSearchIndexLoaded());
        if (shouldUseFullIndex && window.UP_NATURE.searchAll) {
          searchIndexRequested = true;
          const raw = await window.UP_NATURE.searchAll(q, natType);
          if (seq !== placesSearchSeq) return; // stale async search
          natureMatches = raw.map((n) => ({ kind: 'nature', item: n }));
        } else if (window.UP_NATURE.searchLoadedOnly) {
          natureMatches = window.UP_NATURE.searchLoadedOnly(q, natType).map((n) => ({ kind: 'nature', item: n }));
        }
      }
    }

    // Only include live cams in search results when user actively searches
    let camMatches = [];
    if (q && activePlaceFilter === 'all' && window.UP_MEDIA && window.UP_MEDIA.searchCams) {
      camMatches = window.UP_MEDIA.searchCams(q).map((c) => ({ kind: 'cam', item: c }));
    }

    // Keep default order: curated places -> nature features (and cams only on search)
    const combined = q
      ? [...curatedMatches, ...camMatches, ...natureMatches]
      : [...curatedMatches, ...natureMatches];
    const slice = combined.slice(0, placesPageLimit);
    const partial = window.UP_NATURE?.searchIndexFailed() && activePlaceFilter !== 'History';
    const retry = document.getElementById('retry-search');
    retry.classList.toggle('hidden', !partial);
    const status = document.getElementById('search-status');
    status.classList.toggle('partial', !!partial);
    if (searchIndexRequested || activePlaceFilter !== 'all') {
      announcementTimer = setTimeout(() => {
        const count = combined.length;
        const query = q ? ' for “' + q + '”' : '';
        const warning = partial ? ' Full search unavailable. Showing loaded places only.' : '';
        status.textContent = count + (count === 1 ? ' result' : ' results') + query + '.' + warning;
      }, 250);
    }

    STORE.patchPanel(container, slice.length
      ? slice
          .map((entry) => {
            if (entry.kind === 'curated') {
              const p = entry.item;
              const ico = window.UP_ICONS ? `<span class="search-row-icon type-${esc(p.category.toLowerCase())}">${window.UP_ICONS.svg(p.category, 13)}</span>` : '';
              return `
                <button class="list-row" type="button" data-place-id="${esc(p.id)}">
                  <div class="row-main">
                    <span class="row-title">${ico}${esc(p.name)}</span>
                    <span class="row-sub">${esc(p.category)} · ${esc(p.bestFor)} · ${esc(p.bestSeason)}</span>
                  </div>
                  <div class="row-right">
                    <span data-format="drive-time">${esc(p.driveFromIshpeming)}</span>
                  </div>
                </button>
              `;
            }
            if (entry.kind === 'cam') {
              const c = entry.item;
              const ico = window.UP_ICONS ? `<span class="search-row-icon type-cam">${window.UP_ICONS.svg('cam', 13)}</span>` : '';
              const kindLabel = c.kindLabel || (c.kind === 'video' ? 'Live video' : 'Still image');
              const rightTag = c.kind === 'video' ? 'Video' : 'Still';
              const meta = [kindLabel, c.owner, c.county].filter(Boolean).join(' · ');
              return `
                <button class="list-row" type="button" data-cam-id="${esc(c.id)}">
                  <div class="row-main">
                    <span class="row-title">${ico}${esc(c.name)}</span>
                    <span class="row-sub">${esc(meta)}</span>
                  </div>
                  <div class="row-right">
                    <span data-format="camera-kind">${esc(rightTag)}</span>
                  </div>
                </button>
              `;
            }
            const n = entry.item;
            const typeLabel =
              n.type === 'drive'
                ? 'Scenic Drive'
                : n.type === 'river'
                ? 'River'
                : String(n.type || '').charAt(0).toUpperCase() + String(n.type || '').slice(1);
            const icoKey = n.subtype === 'peak' ? 'peak' : n.type;
            const ico = window.UP_ICONS ? `<span class="search-row-icon type-${esc(icoKey)}">${window.UP_ICONS.svg(icoKey, 13)}</span>` : '';
            const meta = [n.subtype === 'peak' ? 'Peak' : typeLabel, n.meta].filter(Boolean).join(' · ');
            return `
              <button class="list-row" type="button" data-nat-id="${esc(n.id)}">
                <div class="row-main">
                  <span class="row-title">${ico}${esc(n.name)}</span>
                  <span class="row-sub">${esc(meta)}</span>
                </div>
                <div class="row-right">
                  <span data-format="map-action">Map</span>
                </div>
              </button>
            `;
          })
          .join('')
      : '<div class="status-banner info">No matching places found.</div>');

    container.onclick = e => {
      const btn = e.target.closest('button');
      if (!btn) return;
      if (btn.dataset.placeId) return selectPlace(btn.dataset.placeId, true);
      const cam = camMatches.find(row => row.item.id === btn.dataset.camId)?.item;
      const feature = cam || natureMatches.find(row => row.item.id === btn.dataset.natId)?.item;
      if (!feature) return;
      if (!isSidePanelMode()) setSheetSnap('peek');
      if (cam) window.UP_MEDIA.setCamsVisible(true);
      const zoom = feature.type === 'drive' ? 8 : (cam || ['lake', 'park'].includes(feature.type)) ? 11 : 12;
      map.stop();
      map.once('moveend', () => {
        if (!cam) window.UP_NATURE.openSearchResult(feature);
        else if (window.UP_MEDIA.isCamsVisible()) window.UP_MEDIA.openCam(cam);
      });
      flyTo(feature.lat, feature.lon, zoom, isSidePanelMode() ? currentSnap : 'peek');
    };

    if (loadMoreBtn) {
      const remaining = combined.length - slice.length;
      if (remaining > 0) {
        loadMoreBtn.textContent = `Show more (${remaining} more)`;
        loadMoreBtn.classList.remove('hidden');
      } else {
        loadMoreBtn.classList.add('hidden');
      }
    }
  }

  function selectPlace(placeId, shouldFly) {
    const p = PLACES.find((x) => x.id === placeId);
    if (!p) return;
    if (shouldFly) map.closePopup();
    selectedPlaceId = p.id;
    renderSkyTab();
    renderPlaceMarkers();
    renderPeekStatus();

    const tz = p.tz || DAY.zoneForCounty(p.county);
    const sun = DAY.getSunTimes(p.lat, p.lon, new Date(), tz);
    const photoHtml = window.UP_MEDIA && window.UP_MEDIA.photoFigureHtml
      ? window.UP_MEDIA.photoFigureHtml(p.id, 'detail-photo')
      : '';
    const exactCamHtml = window.UP_MEDIA && window.UP_MEDIA.placeCamHtml
      ? window.UP_MEDIA.placeCamHtml(p.id)
      : '';
    const sooVesselHtml = p.id === 'soo-locks' && Array.isArray(CFG.vesselLinks)
      ? `
        <div class="data-card" data-format="section-gap">
          <div class="card-head">
            <h3 class="card-title"><span class="exp-icon ic-ship">${window.UP_ICONS ? window.UP_ICONS.svg('ship', 14) : ''}</span>Vessels &amp; Soo Locks Passage</h3>
          </div>
          <div class="popup-links" data-format="flush-links">
            ${CFG.vesselLinks.filter((v) => STORE.safeHref(v.url)).map((v) => `<a class="popup-link" href="${esc(v.url)}" target="_blank" rel="noopener noreferrer">${esc(v.label)} ↗</a>`).join('')}
          </div>
        </div>
      `
      : '';
    const catIcon = window.UP_ICONS
      ? `<span class="popup-type-icon">${window.UP_ICONS.svg(p.category, 13)}</span>`
      : '';

    const detailHtml = `
      ${photoHtml}
      <div class="detail-header">
        <span class="fact-chip cat-violet" data-format="category-label">${catIcon}${esc(p.category)}</span>
        <h2 class="detail-title">${esc(p.name)}</h2>
        <div id="detail-access">${window.UP_RESOURCES.access(p)}</div>
        <div class="detail-coords">${p.lat.toFixed(4)}° N, ${Math.abs(p.lon).toFixed(4)}° W</div>
      </div>
      <p class="detail-blurb">${esc(p.blurb)}</p>
      <div class="fact-chips">
        <span class="fact-chip">Season: ${esc(p.bestSeason)}</span>
        <span class="fact-chip">Best for: ${esc(p.bestFor)}</span>
        <span class="fact-chip">${esc(p.driveFromIshpeming)} from Ishpeming</span>
      </div>
      ${exactCamHtml}
      ${sooVesselHtml}
      <div class="data-card" data-format="section-gap">
        <div class="card-head">
          <h3 class="card-title"><span class="chip-dot dot-daylight"></span>Daylight here today</h3>
        </div>
        <div class="stat-grid cols-2">
          <div class="stat-box">
            <div class="stat-label">Sunrise</div>
            <div class="stat-value" data-format="solar-value"><span data-solar="nextSunrise">${DAY.formatTime(sun.nextSunrise, tz)}</span></div>
            <div class="stat-sub">Dawn <span data-solar="nextDawn">${DAY.formatTime(sun.nextDawn, tz)}</span></div>
          </div>
          <div class="stat-box">
            <div class="stat-label">Sunset</div>
            <div class="stat-value" data-format="solar-value"><span data-solar="nextSunset">${DAY.formatTime(sun.nextSunset, tz)}</span></div>
            <div class="stat-sub">Golden <span data-solar="nextGoldenStart">${DAY.formatTime(sun.nextGoldenStart, tz)}</span></div>
          </div>
        </div>
      </div>
      <div class="detail-actions">
        <button id="detail-fly-btn" class="primary-btn" type="button">Center on map</button>
        <a class="official-link" href="${esc(STORE.safeHref(p.url))}" target="_blank" rel="noopener noreferrer">${esc(p.linkLabel)} ↗</a>
      </div>
    `;

    const detailEl = document.getElementById('place-detail-content');
    detailEl.innerHTML = detailHtml;
    if (window.UP_MEDIA && window.UP_MEDIA.bindPhotoFallbacks) {
      window.UP_MEDIA.bindPhotoFallbacks(detailEl);
    }
    document.getElementById('detail-fly-btn').addEventListener('click', () => {
      if (!isSidePanelMode()) setSheetSnap('peek');
      flyTo(p.lat, p.lon, 12, 'peek');
    });

    document.getElementById('sheet').classList.add('detail-open');
    document.getElementById('tabs-view').classList.add('hidden');
    document.getElementById('place-detail-view').classList.remove('hidden');
    triggerPanelEnter(detailEl);

    const sheetBody = document.getElementById('sheet-body');
    if (sheetBody) sheetBody.scrollTop = 0;

    const targetSnap = isSidePanelMode() ? currentSnap : 'half';
    if (!isSidePanelMode()) setSheetSnap(targetSnap);
    if (shouldFly) flyTo(p.lat, p.lon, 11, targetSnap);
  }

  function renderEventsTab() {
    const container = document.getElementById('events-content');
    if (container && LYR.events && LYR.events.renderEventsTab) {
      LYR.events.renderEventsTab(container);
    }
  }

  function renderStatusFooter() {
    const el = document.getElementById('data-status-list');
    const names = ['aurora', 'weather', 'radar', 'alerts', 'rivers', 'buoys', 'windflow', 'daylight', 'labels', 'cams', 'events'];
    STORE.patchPanel(el, names
      .map((name) => {
        if (name === 'labels' || name === 'cams') {
          return `<span class="status-chip ${layerState[name] ? 'ok' : 'off'}">${name}: ${layerState[name] ? 'on' : 'off'}</span>`;
        }
        if (name === 'windflow') {
          return `<span class="status-chip ${layerState[name] ? 'ok' : 'off'}">flow: ${layerState[name] ? 'on' : 'off'}</span>`;
        }
        if (name === 'events') {
          const evState = LYR.events && LYR.events.getState ? LYR.events.getState() : { status: 'idle' };
          const activeCount = LYR.events && LYR.events.getActiveEvents ? LYR.events.getActiveEvents({ ignoreFilters: true }).length : 0;
          const label = !layerState.events ? 'events: off' : evState.status === 'ok' ? `events: ${activeCount}` : `events: ${evState.status === 'idle' ? 'loading' : evState.status}`;
          return `<span class="status-chip ${!layerState.events ? 'off' : evState.status === 'ok' ? 'ok' : ''}">${esc(label)}</span>`;
        }
        const st = LYR[name] && LYR[name].getState ? LYR[name].getState() : { status: 'idle' };
        let cls = 'status-chip';
        let label = name;
        if (!layerState[name]) {
          cls += ' off';
          label += ': off';
        } else if (st.status === 'offline' || st.status === 'unavailable' || st.status === 'partial') {
          cls += ' offline';
          label += `: ${st.status}`;
        } else if (name === 'aurora' && st.status === 'ok' && !LYR.aurora.isFresh()) {
          cls += ' offline';
          label += ': stale';
        } else if (st.status === 'daytime') {
          label += ': daytime';
        } else if (st.updatedAt) {
          cls += ' ok';
          label += `: ${STORE.formatAgo(st.updatedAt).replace('updated ', '')}`;
        } else {
          label += ': syncing';
        }
        return `<span class="${cls}">${esc(label)}</span>`;
      })
      .join(''));
  }

  function bindFlyRows(container) {
    if (container.dataset.flyBound) return;
    container.dataset.flyBound = '1';
    container.addEventListener('click', e => {
      const btn = e.target.closest('[data-fly-lat]');
      if (!btn) return;
      if (!isSidePanelMode()) setSheetSnap('peek');
      flyTo(Number(btn.dataset.flyLat), Number(btn.dataset.flyLon), Number(btn.dataset.flyZoom || 10), 'peek');
    });
  }

  function renderAll() {
    syncChipUI();
    renderPeekStatus();
    renderTonightCard();
    renderSkyTab();
    renderWaterTab();
    renderAlertsTab();
    renderEventsTab();
    renderStatusFooter();
    scheduleWeatherRelayout();
  }

  /* =========================================================
     Refresh Scheduler — renders EACH layer as soon as it arrives
     ========================================================= */
  async function refreshAll(force) {
    if (document.hidden) return;
    if (isRefreshing) {
      if (force) LYR.events.ready = LYR.events.refresh();
      return;
    }
    if (!force && lastAttempt !== null && Date.now() - lastAttempt < CFG.refreshIntervalMs) {
      startVisiblePolling();
      return;
    }
    lastAttempt = Date.now();
    isRefreshing = true;
    stopVisiblePolling();
    const btn = document.getElementById('refresh-btn');
    btn.classList.add('spinning');
    updateSync();
    const names = ['aurora', 'weather', 'alerts', 'rivers', 'marine'];
    if (layerState.radar) names.push('radar');
    if (layerState.buoys) names.push('buoys');
    LYR.daylight.refresh();
    if (force || !LYR.events.ready) LYR.events.ready = LYR.events.refresh();
    const results = await Promise.allSettled(names.map(async name => {
      const result = await LYR[name].refresh();
      if (name === 'alerts') {
        renderAlertsTab();
        window.UP_NATURE?.refreshPopup();
      }
      if (['alerts', 'rivers', 'buoys'].includes(name)) renderWaterTab();
      if (['aurora', 'weather'].includes(name)) renderSkyTab();
      if (['aurora', 'alerts', 'buoys'].includes(name)) {
        renderPeekStatus();
        renderTonightCard();
      }
      return name === 'marine' ? result : [result.status];
    }));
    const statuses = results.flatMap(r => r.status === 'fulfilled' ? r.value : ['failed'])
      .filter(status => status !== 'daytime');
    const any = statuses.some(status => status === 'ok' || status === 'partial');
    if (any) lastSuccess = Date.now();
    outcome = !any ? 'Failed' : statuses.every(status => status === 'ok') ? '' : 'Partial';
    isRefreshing = false;
    startVisiblePolling();
    syncChipUI();
    btn.classList.remove('spinning');
    updateSync();
    renderStatusFooter();
    scheduleWeatherRelayout();
  }

  function startVisiblePolling() {
    stopVisiblePolling();
    if (document.hidden || lastAttempt === null) return;
    refreshTimer = setTimeout(() => refreshAll(false),
      Math.max(0, lastAttempt + CFG.refreshIntervalMs - Date.now()));
  }

  function stopVisiblePolling() {
    if (refreshTimer) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }
  }

  /* =========================================================
     Bootstrap
     ========================================================= */
  function init() {
    initMap();
    if (LYR.buoys && LYR.buoys.setOnUpdate) {
      LYR.buoys.setOnUpdate(() => {
        syncChipUI();
        renderWaterTab();
        renderTonightCard();
        renderStatusFooter();
        scheduleWeatherRelayout(0);
        if (LYR.windflow && LYR.windflow.notifyWindUpdated) LYR.windflow.notifyWindUpdated();
      });
    }
    if (LYR.marine && LYR.marine.init) {
      LYR.marine.init(map, {
        focusCell: (bounds) => {
          const snap = window.innerHeight >= 800 ? 'half' : 'peek';
          if (!isSidePanelMode()) setSheetSnap(snap);
          const pad = getVisiblePadding(snap);
          map.closePopup();
          map.fitBounds(bounds, {
            paddingTopLeft: pad.topLeft, paddingBottomRight: pad.bottomRight,
            maxZoom: 13, animate: false
          });
        },
        onUpdate: () => {
          renderWaterTab();
        }
      });
    }
    document.addEventListener('alertgeometry', () => {
      document.querySelectorAll('[data-alert-index]').forEach(btn => {
        btn.disabled = !LYR.alerts.getState().alerts[btn.dataset.alertIndex]?.geometries.length;
      });
    });
    document.getElementById('alerts-content').onclick = e => {
      const alert = LYR.alerts.getState().alerts[e.target.closest('[data-alert-index]')?.dataset.alertIndex];
      if (alert) showAlert(alert);
    };
    initSheetDrag();
    initLayerChips();
    initTabs();

    const phone = window.matchMedia('(max-width: 600px)');
    const flowButton = document.querySelector('[data-layer="windflow"]');
    const updateFlowButton = () => {
      flowButton.setAttribute('aria-disabled', String(phone.matches));
      flowButton.title = phone.matches ? 'Lake flow requires a wider display' : '';
    };
    phone.addEventListener('change', updateFlowButton);
    updateFlowButton();
    document.getElementById('refresh-btn').addEventListener('click', () => refreshAll(true));
    document.getElementById('fit-up-btn').addEventListener('click', () => fitUpBounds(true));

    document.getElementById('tonight-fly-btn').addEventListener('click', () => {
      if (!currentTonight) return;
      if (currentTonight.alert) return showAlert(currentTonight.alert);
      if (currentTonight.placeId) {
        selectPlace(currentTonight.placeId, true);
      } else {
        if (!isSidePanelMode()) setSheetSnap('peek');
        flyTo(currentTonight.lat, currentTonight.lon, currentTonight.zoom || 10, 'peek');
      }
    });

    document.getElementById('tonight-details-btn').addEventListener('click', () => {
      if (currentTonight && currentTonight.placeId) {
        selectPlace(currentTonight.placeId, true);
      }
    });

    document.body.classList.toggle('page-hidden', document.hidden);
    document.addEventListener('visibilitychange', () => {
      const hidden = document.visibilityState !== 'visible';
      document.body.classList.toggle('page-hidden', hidden);
      if (!hidden) {
        LYR.events.ready = LYR.events.refresh();
        updateAges();
        refreshAll(false);
      } else {
        stopVisiblePolling();
        LYR.radar.stopPlayback();
      }
    });

    function renderExploreErrors() {
      const box = document.getElementById('explore-errors');
      if (!box || !window.UP_NATURE) return;
      const errs = window.UP_NATURE.getErrors();
      if (!errs.length) {
        box.classList.add('hidden');
        box.textContent = '';
      } else {
        box.classList.remove('hidden');
        box.textContent = `Some local nature files failed to load (${errs.map((e) => e[0]).join(', ')}).`;
      }
    }

    function syncExploreChips() {
      if (!window.UP_NATURE) return;
      const ns = window.UP_NATURE.getState();
      document.querySelectorAll('.explore-chip[data-nature]').forEach((btn) => {
        btn.setAttribute('aria-pressed', String(!!ns[btn.dataset.nature]));
      });
    }

    function hydrateIcons() {
      if (!window.UP_ICONS || !window.UP_ICONS.svg) return;
      const classMap = {
        'ic-wf': 'waterfall',
        'ic-rv': 'river',
        'ic-tr': 'trail',
        'ic-lk': 'lake',
        'ic-sc': 'scenic',
        'ic-pk': 'park',
        'ic-peak': 'peak',
        'ic-bch': 'beach',
        'ic-lh': 'lighthouse',
        'ic-cam': 'cam',
        'ic-ice': 'ice',
        'ic-pres': 'preserve',
        'ic-wreck': 'wreck',
        'ic-ship': 'ship',
        'ic-drv': 'drive',
        'ic-hist': 'history',
        'ic-event': 'event',
        "ic-rink": "hockey",
        'ic-flow': 'windflow',
        'ic-layers': 'layers'
      };
      document.querySelectorAll('.exp-icon').forEach((el) => {
        for (const [cls, key] of Object.entries(classMap)) {
          if (el.classList.contains(cls)) {
            el.innerHTML = window.UP_ICONS.svg(key, 13);
            break;
          }
        }
      });
      const filterClassMap = {
        Waterfall: 'ic-wf',
        Lighthouse: 'ic-lh',
        Overlook: 'ic-sc',
        Beach: 'ic-bch',
        Trail: 'ic-tr',
        Lake: 'ic-lk',
        River: 'ic-rv',
        Park: 'ic-pk',
        History: 'ic-hist'
      };
      document.querySelectorAll('.filter-chip[data-cat]').forEach((btn) => {
        const cat = btn.dataset.cat;
        if (!cat || cat === 'all' || btn.querySelector('.exp-icon')) return;
        const cls = filterClassMap[cat] || '';
        btn.insertAdjacentHTML('afterbegin', `<span class="exp-icon ${cls}">${window.UP_ICONS.svg(cat, 13)}</span>`);
      });
    }

    if (window.UP_MEDIA && window.UP_MEDIA.init) {
      window.UP_MEDIA.init(map, {
        initialCamsVisible: !!layerState.cams,
        onCamsChange: (visible) => {
          layerState.cams = !!visible;
          STORE.saveLayerState(layerState);
          syncChipUI();
          renderStatusFooter();
        },
        onDataReady: (kind) => {
          if (kind === 'cams' && placesSearchQuery.trim()) renderPlacesList();
          if (window.UP_NATURE) window.UP_NATURE.refreshPopup();
          // If a curated place detail panel is already open, refresh it cleanly
          if (selectedPlaceId) {
            const detView = document.getElementById('place-detail-view');
            if (detView && !detView.classList.contains('hidden')) {
              const sb = document.getElementById('sheet-body');
              const prevScroll = sb ? sb.scrollTop : 0;
              selectPlace(selectedPlaceId, false);
              if (sb) sb.scrollTop = prevScroll;
            }
          }
        }
      });
    }
    hydrateIcons();

    if (window.UP_NATURE) {
      window.UP_NATURE.init(map, {
        onSelectCurated: (curatedId) => selectPlace(curatedId, true),
        onRenderComplete: scheduleWeatherRelayout,
        onFilesLoaded: () => {
          if (window.UP_NATURE.searchIndexFailed() ||
              (!searchIndexRequested && activePlaceFilter === 'all' &&
               document.querySelectorAll('#places-list .list-row').length < placesPageLimit)) {
            renderPlacesList();
          }
        },
        onStatusChange: () => {
          syncExploreChips();
          renderExploreErrors();
        }
      });
      syncExploreChips();
    }

    const exploreBtn = document.getElementById('explore-toggle-btn');
    const explorePanel = document.getElementById('explore-panel');
    const exploreClose = document.getElementById('explore-close-btn');
    const exploreAllOff = document.getElementById('explore-all-off-btn');
    const openEventsTabBtn = document.getElementById('open-events-tab-btn');
    if (exploreBtn && explorePanel) {
      exploreBtn.addEventListener('click', () => {
        const open = explorePanel.classList.toggle('hidden') === false;
        exploreBtn.setAttribute('aria-expanded', String(open));
        if (open) { triggerPanelEnter(explorePanel); exploreClose.focus(); }
        else exploreBtn.focus();
      });
    }
    if (exploreClose && explorePanel && exploreBtn) {
      exploreClose.addEventListener('click', () => {
        explorePanel.classList.add('hidden');
        exploreBtn.setAttribute('aria-expanded', 'false');
        exploreBtn.focus();
      });
    }
    if (openEventsTabBtn && explorePanel && exploreBtn) {
      openEventsTabBtn.addEventListener('click', () => {
        explorePanel.classList.add('hidden');
        exploreBtn.setAttribute('aria-expanded', 'false');
        exploreBtn.focus();
        if (!layerState.events) toggleMainLayer('events');
        if (!isSidePanelMode()) setSheetSnap('full');
        switchTab('events');
      });
    }
    if (exploreAllOff) {
      exploreAllOff.addEventListener('click', () => {
        if (window.UP_NATURE) window.UP_NATURE.setAll(false);
        if (window.UP_MEDIA && window.UP_MEDIA.setAllOff) window.UP_MEDIA.setAllOff();
        Object.keys(layerState).forEach((key) => { if (layerState[key]) toggleMainLayer(key); });
        if (LYR.marine && LYR.marine.setAllOff) LYR.marine.setAllOff();
        syncExploreChips();
        syncChipUI();
        renderStatusFooter();
      });
    }
    document.querySelectorAll('.explore-chip[data-nature]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!window.UP_NATURE) return;
        const name = btn.dataset.nature;
        const next = !window.UP_NATURE.getState()[name];
        window.UP_NATURE.toggleLayer(name, next);
        syncExploreChips();
      });
    });

    const searchInput = document.getElementById('place-search-input');
    explorePanel.addEventListener('keydown', e => {
      if (e.key === 'Escape') exploreClose.click();
    });
    if (searchInput) {
      document.getElementById('clear-search').onclick = () => {
        searchInput.value = '';
        searchInput.dispatchEvent(new Event('input'));
        searchInput.focus();
      };
      document.getElementById('retry-search').addEventListener('click', () => {
        window.UP_NATURE.loadSearchIndex(true);
        searchInput.focus();
        renderPlacesList();
      });
      searchInput.addEventListener('focus', () => {
        if (!searchIndexRequested) {
          searchIndexRequested = true;
          if (window.UP_NATURE) window.UP_NATURE.loadSearchIndex();
          renderPlacesList();
        }
      });
      searchInput.addEventListener('input', (e) => {
        placesSearchQuery = e.target.value;
        placesPageLimit = 50;
        searchIndexRequested = true;
        renderPlacesList();
      });
    }
    const loadMoreBtn = document.getElementById('places-load-more');
    if (loadMoreBtn) {
      loadMoreBtn.addEventListener('click', () => {
        placesPageLimit += 50;
        renderPlacesList();
      });
    }

    initHudObservers();
    renderPlacesList();
    renderAll();
    function updateAges() {
      if (document.hidden) return;
      updateSync();
      renderStatusFooter();
      LYR.aurora.redraw();
      renderTonightCard();
      renderPeekStatus();
      renderSkyTab();
      if (!document.getElementById('panel-water').hidden) renderWaterTab();
      if (!document.getElementById('panel-alerts').hidden) renderAlertsTab();
      if (selectedPlaceId) {
        const ref = getSelectedRef();
        const sun = DAY.getSunTimes(ref.lat, ref.lon, new Date(), ref.tz);
        document.querySelectorAll('#place-detail-content [data-solar]').forEach(el => {
          el.textContent = DAY.formatTime(sun[el.dataset.solar], ref.tz);
        });
      }
    }
    setInterval(updateAges, 60000);
    refreshAll(true);
    window.UP_SHARE(map, selectPlace, () => document.getElementById('sheet').classList.contains('detail-open') ? selectedPlaceId : null);
    window.UP_RESOURCES.ready.then(() => {
      if (selectedPlaceId) {
        const place = PLACES.find(p => p.id === selectedPlaceId);
        document.getElementById('detail-access').innerHTML = window.UP_RESOURCES.access(place);
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
