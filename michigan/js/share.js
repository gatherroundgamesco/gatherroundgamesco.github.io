/* Use the document's actual directory, including any Pages project prefix. */
window.UP_SHARE = function (map, selectPlace, getPlace) {
  const controls = [...document.querySelectorAll('#explore-panel .explore-chip[aria-pressed]')];
  function key(button) {
    const group = ['layer', 'nature', 'marine', 'gibs'].find(k => button.dataset[k]);
    return group + '.' + button.dataset[group];
  }
  const active = button => button.getAttribute('aria-pressed') === 'true';
  const filters = [...document.querySelectorAll('[data-cam-filter]')];
  const toast = document.getElementById('toast');
  let timer;
  function announce(message, link) {
    clearTimeout(timer);
    toast.hidden = false;
    toast.textContent = message;
    if (link) {
      const field = document.createElement('input');
      field.readOnly = true;
      field.value = link;
      toast.append(field);
      field.select();
    }
    timer = setTimeout(() => { toast.hidden = true; }, link ? 25000 : 3500);
  }

  function encode() {
    const { lat, lng } = map.getCenter();
    const params = new URLSearchParams({
      view: [lat.toFixed(6), lng.toFixed(6), map.getZoom()].join(','),
      layers: controls.filter(active).map(key).join(','),
      cams: filters.find(active)?.dataset.camFilter || 'all'
    });
    const popup = map.getContainer().querySelector('.leaflet-popup');
    const feature = popup?.querySelector('[data-cam-id],[data-event-id],[data-nature-id],[data-rink-id]')?.dataset;
    if (feature?.camId) params.set('cam', feature.camId);
    else if (feature?.eventId) params.set('event', feature.eventId);
    else if (feature?.rinkId) params.set('rink', feature.rinkId);
    else if (feature?.natureId) params.set('nature', feature.natureId);
    else if (getPlace()) params.set('place', getPlace());
    return '#' + params.toString();
  }

  async function share() {
    const hash = encode();
    try { history.replaceState(null, '', hash); } catch { /* Custom app schemes may prohibit navigation. */ }
    const web = location.protocol === 'https:' && /(^|\.)github\.io$/i.test(location.hostname);
    const base = web ? location.href.split('#')[0] : window.UP_STORE.safeHref(window.UP_CONFIG.publicUrl);
    const url = base + hash;
    if (navigator.share) {
      try {
        await navigator.share({ title: 'UP Live Map', url });
        return;
      }
      catch (error) { if (error.name === 'AbortError') return; }
    }
    try {
      await navigator.clipboard.writeText(url);
      announce('Map link copied');
    } catch { announce('Copy this map link', url); }
  }

  async function restore() {
    if (!location.hash || location.hash.length > 2048) return;
    const params = new URLSearchParams(location.hash.slice(1));
    const parts = params.get('view')?.split(',');
    if (parts?.length !== 3 || !parts.every(v => /^-?\d{1,9}(\.\d{1,10})?$/.test(v))) return;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v)));
    const center = [clamp(parts[0], 40, 54), clamp(parts[1], -100, -75)];
    const zoom = Math.round(clamp(parts[2], map.getMinZoom(), map.getMaxZoom()));
    const layers = new Set(params.get('layers')?.split(','));
    if (params.has('layers') && (!params.get('layers') || controls.some(b => layers.has(key(b))))) {
      for (const btn of controls) {
        if (active(btn) !== layers.has(key(btn))) btn.click();
      }
    }
    const filter = filters.find(b => b.dataset.camFilter === params.get('cams'));
    if (filter) window.UP_MEDIA.filterCams(filter.dataset.camFilter, false);
    map.closePopup();
    if (getPlace()) document.getElementById('back-to-tabs-btn').click();
    map.setView(center, zoom, { animate: false });
    const id = name => {
      const value = params.get(name);
      return value && /^[a-z0-9_-]{1,128}$/i.test(value) ? value : null;
    };
    if (id('place')) selectPlace(id('place'), false);
    else if (id('cam')) {
      await window.UP_MEDIA.ready;
      const cam = window.UP_MEDIA.searchCams('').find(c => c.id === id('cam'));
      if (cam) window.UP_MEDIA.openCam(cam);
    } else if (id('event')) {
      const events = window.UP_LAYERS.events;
      await events.ready;
      const event = events.getActiveEvents({ ignoreFilters: true }).find(e => e.id === id('event'));
      if (event) events.openEventPopup(event);
    } else if (id('rink')) {
      await window.UP_LAYERS.rinks.ready;
      window.UP_LAYERS.rinks.open(id('rink'));
    } else if (id('nature')) {
      const nature = window.UP_NATURE;
      const entry = (await nature.searchAll('', 'all')).find(n => n.id === id('nature'));
      if (entry) await nature.openSearchResult(entry);
    }
    if (map._popup) {
      const popup = map._popup;
      popup.options.autoPan = false;
      popup.once('remove', () => { popup.options.autoPan = true; });
    }
    map.stop().setView(center, zoom, { animate: false });
    announce('Map view restored');
  }
  document.getElementById('share-btn').onclick = share;
  window.addEventListener('hashchange', restore);
  restore();
};
