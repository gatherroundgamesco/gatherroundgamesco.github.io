/* UP Live Map — Bundled Photos, Link-Only Live Cams & NASA Earth GIBS Layers */
window.UP_MEDIA = (function () {
  const esc = (s) => (window.UP_STORE ? window.UP_STORE.escapeHtml(s) : String(s || ''));
  const safeHref = window.UP_STORE.safeHref;
  const cameraUrl = (cam) => safeHref(cam.pageUrl);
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
  let activeCamPopup = null;
  let gibsDefs = [];
  let activeGibsId = null;
  let gibsTileLayer = null;
  let gibsDate = defaultYesterdayUtc();
  let gibsAutoBackSteps = 0;
  let gibsStatusMode = 'ok'; // 'ok' | 'offline' | 'missing'
  let gibsAttributionAdded = false;
  let map = null;
  let onDataReadyCb = null;
  let onCamsChangeCb = null;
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
    const licUrl = safeHref(String(p.licenseUrl || '').replace('http://creativecommons.org/', 'https://creativecommons.org/'));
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
    const licUrl = safeHref(String(p.licenseUrl || '').replace('http://creativecommons.org/', 'https://creativecommons.org/'));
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
     2. Live Cams (Link-Only, Separate Layer, Camera-Only Groups)
     ========================================================= */
  function isCamInsecure(cam) {
    return !!(cam && (cam.https === false || cam.insecure === true || isHttpInsecure(cam.pageUrl)));
  }

  function camKind(cam) {
    return cam && cam.kind === 'video' ? 'video' : 'still';
  }

  function camKindLabel(cam) {
    return camKind(cam) === 'video' ? 'Live video' : 'Still image';
  }

  function camActionLabel(cam) {
    const insecure = isCamInsecure(cam);
    if (camKind(cam) === 'video') {
      return insecure ? 'Watch live video (HTTP) ↗' : 'Watch live video ↗';
    }
    return insecure ? 'View still image (HTTP) ↗' : 'View still image ↗';
  }

  let category = 'all';
  const filteredCams = () => camsList.filter(cam => category === 'all' || cam.category === category);
  function filterCams(value, enable = true) {
    category = value;
    document.querySelectorAll('[data-cam-filter]').forEach(btn =>
      btn.setAttribute('aria-pressed', String(category === btn.dataset.camFilter)));
    if (enable) setCamsVisible(true);
    else renderCams();
    onDataReadyCb?.('cams');
  }

  async function loadCams() {
    try {
      const res = await fetch('data/cams.json');
      if (!res.ok) return;
      const obj = await res.json();
      const raw = Array.isArray(obj && obj.cams) ? obj.cams : [];
      camsList = raw.filter(
        (c) =>
          c &&
          c.status === 'working' &&
          typeof c.lat === 'number' &&
          typeof c.lon === 'number' &&
          Number.isFinite(c.lat) &&
          Number.isFinite(c.lon) &&
          ['video', 'still'].includes(c.kind) && !!cameraUrl(c)
      );
      if (camsVisible) renderCams();
      if (typeof onDataReadyCb === 'function') onDataReadyCb('cams');
    } catch {
      camsList = [];
    }
  }

  function camLinkHtml(cam, grouped = false) {
    const url = cameraUrl(cam);
    if (!url) return '';
    const insecure = isCamInsecure(cam);
    const txt = camActionLabel(cam);
    const accessible = grouped ? ` aria-label="${esc(txt)} — ${esc(cam.name)}"` : '';
    const extra = insecure ? ' title="Opens an unencrypted HTTP link in a new tab"' : '';
    const cls = ['popup-link', 'cam-watch-link', insecure ? 'is-insecure' : '', grouped ? 'cam-kind-pill cam-kind-' + camKind(cam) : '']
      .filter(Boolean)
      .join(' ');
    return `<a class="${cls}" href="${esc(url)}" target="_blank" rel="noopener noreferrer"${extra}${accessible}>${esc(txt)}</a>`;
  }

  function camTypeBadgeHtml(cam) {
    const k = camKind(cam);
    return `<span class="cam-kind-pill cam-kind-${k}">${esc(camKindLabel(cam))}</span>`;
  }

  function buildCamPopupHtml(camOrGroup) {
    const list = Array.isArray(camOrGroup) ? camOrGroup : [camOrGroup];
    if (list.length === 1) {
      const cam = list[0];
      const cat = cam.category ? String(cam.category).charAt(0).toUpperCase() + String(cam.category).slice(1) : 'Camera';
      const insecureNote = isCamInsecure(cam) ? ' · HTTP (not HTTPS)' : '';
      return `
        <div class="popup-title" data-cam-id="${esc(cam.id)}">${esc(cam.name)}</div>
        ${window.UP_RESOURCES.access(cam)}
        <div class="cam-popup-badges">${camTypeBadgeHtml(cam)}<span class="popup-sub">${esc(cat)}</span></div>
        <div class="popup-sub">${esc(cam.owner || 'Public camera')}${esc(insecureNote)}</div>
        <div class="popup-links">${camLinkHtml(cam)}</div>
      `;
    }
    const sorted = [...list].sort((a, b) => {
      if (camKind(a) !== camKind(b)) return camKind(a) === 'video' ? -1 : 1;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
    const vidCount = sorted.filter((c) => camKind(c) === 'video').length;
    const stillCount = sorted.length - vidCount;
    const summaryParts = [];
    if (vidCount) summaryParts.push(`${vidCount} live video`);
    if (stillCount) summaryParts.push(`${stillCount} still image${stillCount === 1 ? '' : 's'}`);
    const items = sorted
      .map((cam) => {
        return `
          <div class="cam-group-row">
            <div class="cam-group-meta">
              <div class="cam-group-name">${esc(cam.name)}</div>
              ${window.UP_RESOURCES.access(cam)}
              <div class="popup-sub">${esc(cam.owner || 'Public camera')}</div>
            </div>
            ${camLinkHtml(cam, true)}
          </div>
        `;
      })
      .join('');
    return `
      <div class="popup-title">${sorted.length} cameras here</div>
      <div class="popup-sub">${esc(summaryParts.join(' · '))}</div>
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

  function clusterVisibleCamGroups(baseGroups, mapRect, zoom) {
    // At high zoom (>= 15) only exact-coincident cameras group; otherwise merge overlapping
    // camera-only markers in screen space so EVERY camera stays reachable on the map.
    const mergeDist = zoom >= 15 ? 14 : zoom >= 12 ? 24 : 30;
    const clusters = [];

    baseGroups.forEach((grp) => {
      const lat = grp.reduce((s, c) => s + c.lat, 0) / grp.length;
      const lon = grp.reduce((s, c) => s + c.lon, 0) / grp.length;
      const pt = map.latLngToContainerPoint([lat, lon]);
      if (pt.x < -40 || pt.y < -40 || pt.x > mapRect.width + 40 || pt.y > mapRect.height + 40) return;

      let merged = false;
      for (let i = 0; i < clusters.length; i++) {
        const cl = clusters[i];
        if (Math.hypot(pt.x - cl.pt.x, pt.y - cl.pt.y) <= mergeDist) {
          cl.cams = cl.cams.concat(grp);
          const n = cl.cams.length;
          cl.lat = cl.cams.reduce((s, c) => s + c.lat, 0) / n;
          cl.lon = cl.cams.reduce((s, c) => s + c.lon, 0) / n;
          cl.pt = map.latLngToContainerPoint([cl.lat, cl.lon]);
          merged = true;
          break;
        }
      }
      if (!merged) {
        clusters.push({ lat, lon, pt, cams: [...grp] });
      }
    });

    // Second pass: merge any clusters whose badges would still touch each other
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = 0; i < clusters.length; i++) {
        for (let j = i + 1; j < clusters.length; j++) {
          const a = clusters[i];
          const b = clusters[j];
          const minD = a.cams.length > 1 || b.cams.length > 1 ? mergeDist + 4 : mergeDist;
          if (Math.hypot(a.pt.x - b.pt.x, a.pt.y - b.pt.y) < minD) {
            a.cams = a.cams.concat(b.cams);
            const n = a.cams.length;
            a.lat = a.cams.reduce((s, c) => s + c.lat, 0) / n;
            a.lon = a.cams.reduce((s, c) => s + c.lon, 0) / n;
            a.pt = map.latLngToContainerPoint([a.lat, a.lon]);
            clusters.splice(j, 1);
            changed = true;
            break;
          }
        }
        if (changed) break;
      }
    }

    return clusters;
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
    const zoom = map.getZoom();
    const baseGroups = groupCoincidentCams(filteredCams());
    const clusters = clusterVisibleCamGroups(baseGroups, mapRect, zoom);
    const offsets = [
      [0, 0],
      [22, 0], [-22, 0], [0, 22], [0, -22],
      [18, 18], [-18, 18], [18, -18], [-18, -18]
    ];

    clusters.forEach((cluster) => {
      const group = cluster.cams;
      const lead = group[0];
      const pt = cluster.pt;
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

      // Never silently drop a camera marker — fall back to exact anchor if all offset slots touch other markers
      if (!chosen) {
        const sx = mapRect.left + pt.x;
        const sy = mapRect.top + pt.y;
        chosen = {
          dx: 0,
          dy: 0,
          box: { left: sx - half, right: sx + half + badgePad, top: sy - half - badgePad, bottom: sy + half }
        };
      }

      obstacles.push({
        left: chosen.box.left - 2,
        top: chosen.box.top - 2,
        right: chosen.box.right + 2,
        bottom: chosen.box.bottom + 2
      });

      const pos = chosen.dx === 0 && chosen.dy === 0
        ? [cluster.lat, cluster.lon]
        : map.containerPointToLatLng([pt.x + chosen.dx, pt.y + chosen.dy]);

      const key = group.map((c) => c.id).sort().join('|');
      visible.add(key);
      const existing = camMarkers.get(key);
      if (existing) {
        if (!existing.getLatLng().equals(pos)) existing.setLatLng(pos);
        return;
      }
      const badge = group.length > 1 ? `<span class="cam-count-badge" aria-hidden="true">${group.length}</span>` : '';
      const kindStr = group.length === 1 ? ` (${camKindLabel(lead)})` : '';
      const label = group.length > 1 ? `${group.length} cameras near ${lead.name}` : `Cam: ${lead.name}${kindStr}`;
      const icon = L.divIcon({
        className: 'nat-icon-wrap',
        html: `<div class="nat-marker nat-cam" data-fit-icon title="${esc(label)}" aria-hidden="true">${window.UP_ICONS.svg('cam', 14)}${badge}</div>`,
        iconSize: [size, size],
        iconAnchor: [half, half]
      });
      const m = L.marker(pos, { icon, zIndexOffset: 245, alt: label, title: label, keyboard: true });
      m.bindPopup(buildCamPopupHtml(group), { maxWidth: 300, className: 'cam-popup' });
      m.on('popupopen', (ev) => {
        activeCamPopup = ev.popup;
      });
      m.on('popupclose', (ev) => {
        if (activeCamPopup === ev.popup) activeCamPopup = null;
      });
      m.addTo(camsLayer);
      const el = m.getElement();
      if (el) el.setAttribute('aria-label', label);
      camMarkers.set(key, m);
    });
    camMarkers.forEach((marker, key) => {
      if (!visible.has(key)) {
        camsLayer.removeLayer(marker);
        camMarkers.delete(key);
      }
    });
  }

  function setCamsVisible(on, opts) {
    camsVisible = !!on;
    document.querySelectorAll('[data-layer="cams"]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(camsVisible));
    });
    if (map && camsLayer) {
      if (camsVisible && !map.hasLayer(camsLayer)) camsLayer.addTo(map);
      if (!camsVisible) {
        if (activeCamPopup && map.hasLayer(activeCamPopup)) {
          map.closePopup(activeCamPopup);
        }
        activeCamPopup = null;
        if (map.hasLayer(camsLayer)) map.removeLayer(camsLayer);
      }
      renderCams();
    }
    if (!opts || !opts.silent) {
      if (typeof onCamsChangeCb === 'function') onCamsChangeCb(camsVisible);
    }
  }

  function getCamsForPlace(placeId, extraIds) {
    if (!placeId) return [];
    return camsList.filter((cam) =>
      cam.place_id === placeId ||
      (Array.isArray(extraIds) && (
        (cam.place_id && extraIds.includes(cam.place_id)) ||
        (Array.isArray(cam.also_place_ids) && cam.also_place_ids.includes(placeId))
      ))
    );
  }

  function placeCamHtml(placeId, extraIds) {
    const matches = getCamsForPlace(placeId, extraIds);
    if (!matches.length) return '';
    const links = matches
      .map((cam) => {
        const url = cameraUrl(cam);
        if (!url) return '';
        const insecure = isCamInsecure(cam);
        const typeText = camKind(cam) === 'video' ? 'Video' : 'Still image';
        const label = insecure ? `Live cam · ${typeText} (HTTP) ↗` : `Live cam · ${typeText} ↗`;
        const extra = insecure ? ' title="Opens an unencrypted HTTP link in a new tab"' : '';
        const icon = window.UP_ICONS ? window.UP_ICONS.svg('cam', 13) : '';
        return `<a class="place-cam-link${insecure ? ' is-insecure' : ''}" href="${esc(url)}" target="_blank" rel="noopener noreferrer"${extra}>${icon}<span>${esc(label)}</span></a>`;
      })
      .filter(Boolean)
      .join('');
    if (!links) return '';
    return `<div class="place-cam-links">${links}</div>`;
  }

  function searchCams(query) {
    const q = String(query || '').trim().toLowerCase();
    if (!camsList.length) return [];
    return filteredCams()
      .filter(
        (c) =>
          !q ||
          String(c.name || '').toLowerCase().includes(q) ||
          String(c.county || '').toLowerCase().includes(q) ||
          String(c.owner || '').toLowerCase().includes(q)
      )
      .map((c) => ({
        id: c.id,
        name: c.name,
        type: 'cam',
        kind: camKind(c),
        kindLabel: camKindLabel(c),
        owner: c.owner || '',
        county: c.county || '',
        lat: c.lat,
        lon: c.lon,
        priority: 2,
        meta: c.county || camKindLabel(c),
        cam: c
      }));
  }

  function openCam(camOrWrapper) {
    const cam = camOrWrapper && camOrWrapper.cam ? camOrWrapper.cam : camOrWrapper;
    if (!cam || !camsList.includes(cam)) return;
    setCamsVisible(true);
    const pop = L.popup({ maxWidth: 290, className: 'cam-popup' })
      .setLatLng([cam.lat, cam.lon])
      .setContent(buildCamPopupHtml(cam))
      .openOn(map);
    activeCamPopup = pop;
    pop.once('remove', () => {
      if (activeCamPopup === pop) activeCamPopup = null;
    });
  }

  /* =========================================================
     3. NASA Earth GIBS Layers (Mutually Exclusive, Smart Date)
     ========================================================= */
  async function loadGibsDefs() {
    try {
      const res = await fetch('data/gibs-layers.json');
      if (!res.ok) return;
      const obj = await res.json();
      gibsDefs = Array.isArray(obj?.layers) ? obj.layers.filter((layer) =>
        safeHref(layer.leafletUrlTemplate).startsWith('https://gibs.earthdata.nasa.gov/')) : [];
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
    onCamsChangeCb = opts && typeof opts.onCamsChange === 'function' ? opts.onCamsChange : null;

    const gibsPane = map.createPane('gibsPane');
    gibsPane.style.zIndex = '200'; // Above basemap (150), imagery (180), hillshade (190), lakeTint (195); below ice (210) & nature (215)
    gibsPane.style.pointerEvents = 'none';

    camsLayer = L.layerGroup();
    map.on('zoomend moveend', scheduleCams);
    window.addEventListener('online', () => {
      if (activeGibsId && gibsStatusMode === 'offline') applyGibsLayer();
    });

    ensureFloatingGibsBar();
    loadPhotos();
    document.querySelectorAll('[data-cam-filter]').forEach(btn => {
      btn.onclick = () => filterCams(btn.dataset.camFilter);
    });
    window.UP_MEDIA.ready = loadCams();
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
    if (opts && opts.initialCamsVisible) {
      setCamsVisible(true, { silent: true });
    }
    updateGibsUI();
  }

  return {
    init,
    getPhotoById,
    photoFigureHtml,
    bindPhotoFallbacks,
    getCamsForPlace,
    placeCamHtml,
    searchCams,
    filterCams,
    openCam,
    setCamsVisible,
    relayoutCams: scheduleCams,
    toggleGibs,
    setAllOff,
    isCamsVisible: () => camsVisible,
    getCamsCount: () => camsList.length
  };
})();
