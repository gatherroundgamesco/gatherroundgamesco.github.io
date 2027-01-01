/* UP Live Map — Bundled Photos, Link-Only Live Cams & NASA Earth GIBS Layers */
window.UP_MEDIA = (function () {
  const esc = (s) => (window.UP_STORE ? window.UP_STORE.escapeHtml(s) : String(s || ''));
  const safeHref = (u) => {
    const s = String(u || '').trim();
    return s.startsWith('https://') || s.startsWith('http://') ? s : '';
  };
  const isHttpInsecure = (u) => /^http:\/\//i.test(String(u || '').trim());
  const PHOTO_FILE_RE = /^photos\/[a-zA-Z0-9._-]+\.webp$/;
  const safePosInt = (v, fallback) => {
    const n = Number(v);
    return Number.isInteger(n) && n > 0 && n <= 10000 ? n : fallback;
  };

  let photosMap = {};
  let photosLoaded = false;
  let camsList = [];
  let camsVisible = false;
  let camsLayer = null;
  let gibsDefs = [];
  let activeGibsId = null;
  let gibsTileLayer = null;
  let gibsDate = defaultYesterdayUtc();
  let gibsAutoBackSteps = 0;
  let gibsStatusMode = 'ok'; // 'ok' | 'offline' | 'missing'
  let gibsAttributionAdded = false;
  let map = null;
  let onDataReadyCb = null;
  let lastLightboxTrigger = null;

  function defaultYesterdayUtc() {
    const d = new Date(Date.now() - 86400000);
    return d.toISOString().slice(0, 10);
  }

  function shiftDate(iso, days, maxIso) {
    const d = new Date(iso + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + days);
    const maxStr = maxIso || new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const maxD = new Date(maxStr + 'T12:00:00Z');
    if (d > maxD) return maxStr;
    return d.toISOString().slice(0, 10);
  }

  function formatDisplayDate(iso) {
    const d = new Date(iso + 'T12:00:00Z');
    return d.toLocaleDateString('en-US', {
      timeZone: 'UTC',
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    });
  }

  function haversineMiles(lat1, lon1, lat2, lon2) {
    const R = 3958.8;
    const toRad = (v) => (v * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(Math.min(1, a)));
  }

  function initialDateForLayer(def) {
    if (!def || def.time !== 'daily') return def && def.testedTime ? def.testedTime : '2016-01-01';
    return defaultYesterdayUtc();
  }

  function maxDateForLayer(def) {
    if (!def || def.time !== 'daily') return '2016-01-01';
    return new Date().toISOString().slice(0, 10);
  }

  /* =========================================================
     1. Bundled Wikimedia Commons Photos (exact ID match only!)
     ========================================================= */
  async function loadPhotos() {
    if (photosLoaded) return;
    try {
      const res = await fetch('data/photos.json');
      if (!res.ok) return;
      const obj = await res.json();
      photosMap = (obj && obj.photos) || {};
      photosLoaded = true;
      if (typeof onDataReadyCb === 'function') onDataReadyCb('photos');
    } catch {
      photosMap = {};
    }
  }

  function getPhotoById(exactId) {
    if (!exactId || !photosMap) return null;
    return photosMap[exactId] || null;
  }

  function buildCreditHtml(p) {
    const author = p.author || 'Wikimedia Commons';
    const filePage = safeHref(p.filePage);
    const licUrl = safeHref(p.licenseUrl);
    const licLabel = p.license || '';
    const authorPart = filePage
      ? `<a href="${esc(filePage)}" target="_blank" rel="noopener noreferrer">${esc(author)}</a>`
      : esc(author);
    const commonsPart = filePage
      ? `<a href="${esc(filePage)}" target="_blank" rel="noopener noreferrer">Wikimedia Commons</a>`
      : 'Wikimedia Commons';
    if (licLabel && licUrl) {
      return `${authorPart} / ${commonsPart} / <a href="${esc(licUrl)}" target="_blank" rel="noopener noreferrer">${esc(licLabel)}</a>`;
    }
    if (licLabel) return `${authorPart} / ${commonsPart} / ${esc(licLabel)}`;
    return `${authorPart} / ${commonsPart}`;
  }

  function photoFigureHtml(exactId, extraClass) {
    const p = getPhotoById(exactId);
    if (!p || !p.file || !PHOTO_FILE_RE.test(String(p.file))) return '';
    const src = `data/${String(p.file)}`;
    const creditText = String(p.credit || 'Wikimedia Commons');
    const page = safeHref(p.filePage);
    const licUrl = safeHref(p.licenseUrl);
    const w = safePosInt(p.width, 640);
    const h = safePosInt(p.height, 360);
    const altText = String(p.name || 'Place photo');

    return `
      <figure class="place-photo-fig ${esc(extraClass || '')}">
        <button class="place-photo-btn" type="button" aria-label="Enlarge photo of ${esc(altText)}" data-lightbox-src="${esc(src)}" data-lightbox-credit="${esc(creditText)}" data-lightbox-author="${esc(p.author || 'Wikimedia Commons')}" data-lightbox-license="${esc(p.license || '')}" data-lightbox-licurl="${esc(licUrl)}" data-lightbox-page="${esc(page)}" data-lightbox-alt="${esc(altText)}">
          <img class="place-photo-img" src="${esc(src)}" alt="${esc(altText)}" width="${w}" height="${h}" loading="lazy" decoding="async" />
        </button>
        <figcaption class="place-photo-credit">${buildCreditHtml(p)}</figcaption>
      </figure>
    `;
  }

  function bindPhotoFallbacks(root) {
    if (!root) return;
    root.querySelectorAll('img.place-photo-img').forEach((img) => {
      if (img.dataset.boundErr) return;
      img.dataset.boundErr = '1';
      img.addEventListener('error', () => {
        const fig = img.closest('.place-photo-fig');
        if (fig) fig.remove();
      });
    });
    root.querySelectorAll('[data-lightbox-src]').forEach((btn) => {
      if (btn.dataset.boundLb) return;
      btn.dataset.boundLb = '1';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        lastLightboxTrigger = btn;
        openLightbox({
          src: btn.dataset.lightboxSrc,
          alt: btn.dataset.lightboxAlt,
          credit: btn.dataset.lightboxCredit,
          author: btn.dataset.lightboxAuthor,
          license: btn.dataset.lightboxLicense,
          licenseUrl: btn.dataset.lightboxLicurl,
          filePage: btn.dataset.lightboxPage
        });
      });
    });
  }

  function openLightbox(info) {
    let ov = document.getElementById('photo-lightbox');
    if (!ov) {
      ov = document.createElement('div');
      ov.id = 'photo-lightbox';
      ov.className = 'photo-lightbox';
      ov.setAttribute('role', 'dialog');
      ov.setAttribute('aria-modal', 'true');
      ov.setAttribute('aria-label', 'Enlarged photo preview');
      ov.innerHTML = `
        <button type="button" class="lightbox-close" aria-label="Close photo preview">✕</button>
        <img class="lightbox-img" alt="" />
        <div class="lightbox-caption"></div>
      `;
      ov.addEventListener('click', (e) => {
        if (e.target === ov || e.target.classList.contains('lightbox-close')) closeLightbox();
      });
      ov.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          closeLightbox();
          return;
        }
        if (e.key === 'Tab') {
          const focusables = ov.querySelectorAll('button, a[href]');
          if (!focusables.length) return;
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      });
      document.body.appendChild(ov);
    }
    const img = ov.querySelector('.lightbox-img');
    const cap = ov.querySelector('.lightbox-caption');
    const closeBtn = ov.querySelector('.lightbox-close');
    img.src = info.src;
    img.alt = info.alt || 'Place photo';
    cap.innerHTML = buildCreditHtml(info);
    ov.classList.remove('hidden');
    if (closeBtn) closeBtn.focus();
  }

  function closeLightbox() {
    const ov = document.getElementById('photo-lightbox');
    if (ov && !ov.classList.contains('hidden')) {
      ov.classList.add('hidden');
      if (lastLightboxTrigger && typeof lastLightboxTrigger.focus === 'function') {
        lastLightboxTrigger.focus();
      }
      lastLightboxTrigger = null;
    }
  }

  /* =========================================================
     2. Live Cams (Link-Only, Coincident Grouped, Off by Default)
     ========================================================= */
  async function loadCams() {
    try {
      const res = await fetch('data/cams.json');
      if (!res.ok) return;
      const obj = await res.json();
      camsList = Array.isArray(obj && obj.cams) ? obj.cams : [];
      if (camsVisible) renderCams();
      if (typeof onDataReadyCb === 'function') onDataReadyCb('cams');
    } catch {
      camsList = [];
    }
  }

  function camLinkHtml(cam, label) {
    const url = safeHref(cam.pageUrl);
    if (!url) return '';
    const insecure = !!(cam.insecure || isHttpInsecure(url));
    const txt = label || (insecure ? 'Watch live (HTTP) ↗' : 'Watch live ↗');
    const extra = insecure ? ' title="Opens an unencrypted HTTP link in a new tab"' : '';
    return `<a class="popup-link cam-watch-link${insecure ? ' is-insecure' : ''}" href="${esc(url)}" target="_blank" rel="noopener noreferrer"${extra}>${esc(txt)}</a>`;
  }

  function buildCamPopupHtml(camOrGroup) {
    const list = Array.isArray(camOrGroup) ? camOrGroup : [camOrGroup];
    if (list.length === 1) {
      const cam = list[0];
      const cat = cam.category ? String(cam.category).charAt(0).toUpperCase() + String(cam.category).slice(1) : 'Live cam';
      const insecureNote = cam.insecure || isHttpInsecure(cam.pageUrl) ? ' · HTTP (not HTTPS)' : '';
      return `
        <div class="popup-title">${esc(cam.name)}</div>
        <div class="popup-sub">${esc(cat)} · ${esc(cam.owner || 'Public cam')}${esc(insecureNote)}</div>
        <div class="popup-links">${camLinkHtml(cam)}</div>
      `;
    }
    const items = list
      .map((cam) => {
        const cat = cam.category ? String(cam.category).charAt(0).toUpperCase() + String(cam.category).slice(1) : 'Cam';
        const insecureNote = cam.insecure || isHttpInsecure(cam.pageUrl) ? ' · HTTP' : '';
        return `
          <div class="cam-group-row">
            <div class="cam-group-meta">
              <div class="cam-group-name">${esc(cam.name)}</div>
              <div class="popup-sub">${esc(cat)} · ${esc(cam.owner || 'Public cam')}${esc(insecureNote)}</div>
            </div>
            ${camLinkHtml(cam)}
          </div>
        `;
      })
      .join('');
    return `
      <div class="popup-title">${list.length} live cams here</div>
      <div class="cam-group-list">${items}</div>
    `;
  }

  function groupCoincidentCams(list) {
    const byKey = new Map();
    list.forEach((cam) => {
      if (typeof cam.lat !== 'number' || typeof cam.lon !== 'number') return;
      const key = `${cam.lat.toFixed(4)},${cam.lon.toFixed(4)}`;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(cam);
    });
    return Array.from(byKey.values());
  }

  const camMarkers = new Map();
  let camFrame;
  function scheduleCams() {
    if (!camsVisible || camFrame) return;
    camFrame = requestAnimationFrame(() => {
      camFrame = null;
      renderCams();
    });
  }

  function renderCams() {
    if (!map || !camsLayer) return;
    if (!camsVisible || !camsList.length) {
      camsLayer.clearLayers();
      camMarkers.clear();
      return;
    }
    const visible = new Set();

    const obstacles = [];
    document.querySelectorAll('.place-marker, .place-cluster, .weather-pin, .river-dot, .buoy-dot, .nat-marker, .must-see-badge').forEach((el) => {
      if (el.classList.contains('nat-cam')) return;
      if (el.style.display === 'none') return;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        obstacles.push({ left: r.left - 3, top: r.top - 3, right: r.right + 3, bottom: r.bottom + 3 });
      }
    });

    const mapRect = map.getContainer().getBoundingClientRect();
    const groups = groupCoincidentCams(camsList);
    const offsets = [
      [0, 0],
      [22, 0], [-22, 0], [0, 22], [0, -22],
      [18, 18], [-18, 18], [18, -18], [-18, -18]
    ];

    groups.forEach((group) => {
      const lead = group[0];
      const pt = map.latLngToContainerPoint([lead.lat, lead.lon]);
      if (pt.x < -30 || pt.y < -30 || pt.x > mapRect.width + 30 || pt.y > mapRect.height + 30) return;

      const size = group.length > 1 ? 24 : 22;
      const half = size / 2;
      const badgePad = group.length > 1 ? 6 : 0;
      let chosen = null;

      for (let oi = 0; oi < offsets.length; oi++) {
        const [dx, dy] = offsets[oi];
        const sx = mapRect.left + pt.x + dx;
        const sy = mapRect.top + pt.y + dy;
        const box = { left: sx - half, right: sx + half + badgePad, top: sy - half - badgePad, bottom: sy + half };
        let blocked = false;
        for (let bi = 0; bi < obstacles.length; bi++) {
          const o = obstacles[bi];
          if (!(box.right < o.left || box.left > o.right || box.bottom < o.top || box.top > o.bottom)) {
            blocked = true;
            break;
          }
        }
        if (!blocked) {
          chosen = { dx, dy, box };
          break;
        }
      }

      if (!chosen) return; // Skip colliding cam marker; still reachable via search!
      obstacles.push({
        left: chosen.box.left - 2,
        top: chosen.box.top - 2,
        right: chosen.box.right + 2,
        bottom: chosen.box.bottom + 2
      });

      const pos = chosen.dx === 0 && chosen.dy === 0
        ? [lead.lat, lead.lon]
        : map.containerPointToLatLng([pt.x + chosen.dx, pt.y + chosen.dy]);

      visible.add(lead.id);
      const existing = camMarkers.get(lead.id);
      if (existing) {
        if (!existing.getLatLng().equals(pos)) existing.setLatLng(pos);
        return;
      }
      const badge = group.length > 1 ? `<span class="cam-count-badge" aria-hidden="true">${group.length}</span>` : '';
      const label = group.length > 1 ? `${group.length} live cams near ${lead.name}` : `Live cam: ${lead.name}`;
      const icon = L.divIcon({
        className: 'nat-icon-wrap',
        html: `<div class="nat-marker nat-cam" style="width:${size}px;height:${size}px;" title="${esc(label)}" aria-hidden="true">${window.UP_ICONS.svg('cam', 14)}${badge}</div>`,
        iconSize: [size, size],
        iconAnchor: [half, half]
      });
      const m = L.marker(pos, { icon, zIndexOffset: 170, alt: label, title: label, keyboard: true });
      m.bindPopup(buildCamPopupHtml(group), { maxWidth: 290 });
      m.addTo(camsLayer);
      m.getElement().setAttribute('aria-label', label);
      camMarkers.set(lead.id, m);
    });
    camMarkers.forEach((marker, id) => {
      if (!visible.has(id)) {
        camsLayer.removeLayer(marker);
        camMarkers.delete(id);
      }
    });
  }

  function setCamsVisible(on) {
    camsVisible = !!on;
    const chip = document.querySelector('.explore-chip[data-cams]');
    if (chip) chip.setAttribute('aria-pressed', String(camsVisible));
    if (!map || !camsLayer) return;
    if (camsVisible && !map.hasLayer(camsLayer)) camsLayer.addTo(map);
    if (!camsVisible && map.hasLayer(camsLayer)) map.removeLayer(camsLayer);
    renderCams();
  }

  function getNearbyCams(lat, lon, maxMiles = 15, limit = 3) {
    if (!camsList.length || lat == null || lon == null) return [];
    return camsList
      .map((c) => ({ cam: c, dist: haversineMiles(lat, lon, c.lat, c.lon) }))
      .filter((x) => x.dist <= maxMiles)
      .sort((a, b) => a.dist - b.dist)
      .slice(0, limit);
  }

  function nearbyCamsHtml(lat, lon) {
    const hits = getNearbyCams(lat, lon, 15, 3);
    if (!hits.length) return '';
    const rows = hits
      .map(({ cam, dist }) => {
        const link = camLinkHtml(cam);
        if (!link) return '';
        return `
          <div class="nearby-cam-row">
            <div class="nearby-cam-info">
              <span class="nearby-cam-name">${window.UP_ICONS.svg('cam', 13)} ${esc(cam.name)}</span>
              <span class="nearby-cam-dist">${dist.toFixed(1)} mi away${cam.insecure || isHttpInsecure(cam.pageUrl) ? ' · HTTP' : ''}</span>
            </div>
            ${link}
          </div>
        `;
      })
      .filter(Boolean)
      .join('');
    if (!rows) return '';
    return `<div class="nearby-cams-box"><div class="nearby-cams-title">Nearby live cams</div>${rows}</div>`;
  }

  function searchCams(query) {
    const q = String(query || '').trim().toLowerCase();
    if (!camsList.length) return [];
    return camsList
      .filter((c) => !q || String(c.name || '').toLowerCase().includes(q) || String(c.county || '').toLowerCase().includes(q))
      .map((c) => ({
        id: c.id,
        name: c.name,
        type: 'cam',
        lat: c.lat,
        lon: c.lon,
        priority: 2,
        meta: c.county || 'Live cam',
        cam: c
      }));
  }

  function openCam(camOrWrapper) {
    const cam = camOrWrapper && camOrWrapper.cam ? camOrWrapper.cam : camOrWrapper;
    if (!cam) return;
    setCamsVisible(true);
    L.popup({ maxWidth: 270 })
      .setLatLng([cam.lat, cam.lon])
      .setContent(buildCamPopupHtml(cam))
      .openOn(map);
  }

  /* =========================================================
     3. NASA Earth GIBS Layers (Mutually Exclusive, Smart Date)
     ========================================================= */
  async function loadGibsDefs() {
    try {
      const res = await fetch('data/gibs-layers.json');
      if (!res.ok) return;
      const obj = await res.json();
      gibsDefs = Array.isArray(obj && obj.layers) ? obj.layers : [];
      if (activeGibsId) {
        const def = gibsDefs.find((l) => l.id === activeGibsId);
        if (def) {
          gibsDate = initialDateForLayer(def);
          applyGibsLayer();
        }
      }
    } catch {
      gibsDefs = [];
    }
  }

  function updateGibsAttribution(active) {
    if (!map || !map.attributionControl) return;
    if (active && !gibsAttributionAdded) {
      map.attributionControl.addAttribution('NASA EOSDIS GIBS');
      gibsAttributionAdded = true;
    } else if (!active && gibsAttributionAdded) {
      map.attributionControl.removeAttribution('NASA EOSDIS GIBS');
      gibsAttributionAdded = false;
    }
  }

  function statusMessage(def, isStatic) {
    if (gibsStatusMode === 'offline') return 'NASA layer unavailable offline';
    if (gibsStatusMode === 'missing') return 'NASA imagery is not available for this date. Try the previous day.';
    if (isStatic) return 'NASA Night Lights: 2016 composite';
    return `NASA satellite image: ${formatDisplayDate(gibsDate)}`;
  }

  function syncBar(prefix, def, isStatic, active) {
    const ctrl = document.getElementById(prefix);
    if (!ctrl) return;
    if (!active) {
      ctrl.classList.add('hidden');
      return;
    }
    ctrl.classList.remove('hidden');
    const note = ctrl.querySelector('.gibs-date-note');
    const label = ctrl.querySelector('.gibs-date-label');
    const prev = ctrl.querySelector('.gibs-prev-btn');
    const next = ctrl.querySelector('.gibs-next-btn');
    const title = ctrl.querySelector('.gibs-layer-name');
    if (title && def) title.textContent = def.label || 'NASA';
    if (prev) prev.classList.toggle('hidden', !!isStatic);
    if (next) next.classList.toggle('hidden', !!isStatic);
    if (label && !def) label.textContent = 'Loading…';
    else if (label) label.textContent = isStatic ? '2016 composite' : formatDisplayDate(gibsDate);
    if (note) {
      note.textContent = def ? statusMessage(def, isStatic) : '';
      note.hidden = prefix === 'gibs-floating-bar' && gibsStatusMode === 'ok';
    }
  }

  function updateGibsUI() {
    document.querySelectorAll('.explore-chip[data-gibs]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.gibs === activeGibsId));
    });
    const def = activeGibsId ? gibsDefs.find((l) => l.id === activeGibsId) : null;
    const isStatic = !!(def && def.time !== 'daily');
    syncBar('gibs-date-bar', def, isStatic, !!activeGibsId);
    syncBar('gibs-floating-bar', def, isStatic, !!activeGibsId);
    if (window.UP_UPDATE_HUD_METRICS) window.UP_UPDATE_HUD_METRICS();
  }

  function ensureFloatingGibsBar() {
    if (document.getElementById('gibs-floating-bar')) return;
    const bar = document.createElement('div');
    bar.id = 'gibs-floating-bar';
    bar.className = 'gibs-floating-bar hidden';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'NASA Earth layer date');
    bar.innerHTML = `
      <span class="gibs-layer-name">NASA</span>
      <div class="gibs-date-controls">
        <button type="button" class="mini-btn gibs-prev-btn" aria-label="Previous day">‹</button>
        <span class="gibs-date-label"></span>
        <button type="button" class="mini-btn gibs-next-btn" aria-label="Next day">›</button>
      </div>
      <div class="gibs-date-note"></div>
    `;
    bar.querySelector('.gibs-prev-btn').addEventListener('click', stepGibsDay.bind(null, -1));
    bar.querySelector('.gibs-next-btn').addEventListener('click', stepGibsDay.bind(null, 1));
    document.querySelector('.app-shell').appendChild(bar);
  }

  function stepGibsDay(delta) {
    const def = gibsDefs.find((l) => l.id === activeGibsId);
    if (!def || def.time !== 'daily') return;
    gibsAutoBackSteps = 6; // Manual selection shouldn't unexpectedly jump away
    gibsDate = shiftDate(gibsDate, delta, maxDateForLayer(def));
    applyGibsLayer();
  }

  function applyGibsLayer() {
    if (gibsTileLayer && map) {
      map.removeLayer(gibsTileLayer);
      gibsTileLayer = null;
    }
    gibsStatusMode = 'ok';
    if (!activeGibsId || !map) {
      updateGibsAttribution(false);
      updateGibsUI();
      return;
    }
    const def = gibsDefs.find((l) => l.id === activeGibsId);
    if (!def) {
      updateGibsAttribution(true);
      updateGibsUI();
      return;
    }

    const timeVal = def.time === 'daily' ? gibsDate : (def.testedTime || '2016-01-01');
    let errCount = 0;
    let loadCount = 0;


    if (def.leaflet === 'L.tileLayer.wms' && def.wmsParams) {
      const baseUrl = def.leafletUrlTemplate.split('?')[0];
      gibsTileLayer = L.tileLayer.wms(baseUrl, {
        ...def.wmsParams,
        TIME: timeVal,
        pane: 'gibsPane',
        opacity: 0.78
      });
    } else {
      const url = def.leafletUrlTemplate.replace('{time}', timeVal);
      gibsTileLayer = L.tileLayer(url, {
        pane: 'gibsPane',
        opacity: 0.76,
        maxNativeZoom: def.maxNativeZoom || 9,
        maxZoom: 18
      });
    }

    // Wait for the entire tile batch. A few early failures can precede valid tiles.
    const layer = gibsTileLayer;
    layer.on('loading', () => { errCount = loadCount = 0; });
    layer.on('tileerror', () => { errCount++; });
    layer.on('tileload', () => { loadCount++; });
    layer.on('load', () => {
      if (layer !== gibsTileLayer) return;
      if (loadCount) {
        gibsStatusMode = 'ok';
      } else if (!errCount) {
        return;
      } else if (navigator.onLine === false) {
        gibsStatusMode = 'offline';
      } else {
        // After five daily retries, try an older bundled snapshot once.
        const bundled = def.latestDateInCapabilities;
        const next = gibsAutoBackSteps < 5
          ? shiftDate(gibsDate, -1, maxDateForLayer(def))
          : gibsAutoBackSteps === 5 && /^\d{4}-\d{2}-\d{2}$/.test(bundled) && bundled < gibsDate
            ? bundled : null;
        if (def.time !== 'daily' || !next) {
          gibsStatusMode = 'missing';
          updateGibsUI();
          return;
        }
        // Leaflet still reads layer._map after emitting load. Replace the layer afterwards.
        Promise.resolve().then(() => {
          if (layer !== gibsTileLayer) return;
          gibsAutoBackSteps++;
          gibsDate = next;
          applyGibsLayer();
        });
        return;
      }
      updateGibsUI();
    });

    gibsTileLayer.addTo(map);
    updateGibsAttribution(true);
    updateGibsUI();
  }

  function toggleGibs(id) {
    if (activeGibsId === id) {
      activeGibsId = null;
      gibsAutoBackSteps = 0;
      applyGibsLayer();
      return;
    }
    activeGibsId = id;
    gibsAutoBackSteps = 0;
    const def = gibsDefs.find((l) => l.id === id);
    if (def) gibsDate = initialDateForLayer(def);
    applyGibsLayer();
  }

  function setAllOff() {
    setCamsVisible(false);
    activeGibsId = null;
    gibsAutoBackSteps = 0;
    applyGibsLayer();
  }

  function init(leafletMap, opts) {
    map = leafletMap;
    onDataReadyCb = opts && typeof opts.onDataReady === 'function' ? opts.onDataReady : null;

    const gibsPane = map.createPane('gibsPane');
    gibsPane.style.zIndex = '200'; // Above basemap (150), imagery (180), hillshade (190); below nature (215) & markers
    gibsPane.style.pointerEvents = 'none';

    camsLayer = L.layerGroup();
    window.addEventListener('online', () => {
      if (activeGibsId && gibsStatusMode === 'offline') applyGibsLayer();
    });

    ensureFloatingGibsBar();
    loadPhotos();
    loadCams();
    loadGibsDefs();

    const prev = document.getElementById('gibs-prev-day');
    const next = document.getElementById('gibs-next-day');
    if (prev) {
      prev.classList.add('gibs-prev-btn');
      prev.addEventListener('click', () => stepGibsDay(-1));
    }
    if (next) {
      next.classList.add('gibs-next-btn');
      next.addEventListener('click', () => stepGibsDay(1));
    }
    document.querySelectorAll('.explore-chip[data-gibs]').forEach((btn) => {
      btn.addEventListener('click', () => toggleGibs(btn.dataset.gibs));
    });
    const camChip = document.querySelector('.explore-chip[data-cams]');
    if (camChip) {
      camChip.addEventListener('click', () => setCamsVisible(!camsVisible));
    }
    updateGibsUI();
  }

  return {
    init,
    getPhotoById,
    photoFigureHtml,
    bindPhotoFallbacks,
    nearbyCamsHtml,
    searchCams,
    openCam,
    setCamsVisible,
    relayoutCams: scheduleCams,
    toggleGibs,
    setAllOff,
    isCamsVisible: () => camsVisible
  };
})();
