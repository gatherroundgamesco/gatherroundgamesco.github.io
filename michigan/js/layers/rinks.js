/* Bundled arenas and outdoor ice. Venue names distinguish co-located gyms. */
window.UP_LAYERS.rinks = (() => {
  const markers = new Map();
  const esc = window.UP_STORE.escapeHtml;
  let map, group;

  function popup(rink) {
    const events = window.UP_LAYERS.events;
    const next = events.getActiveEvents({ ignoreFilters: true })
      .find(e => e.sport === 'hockey' && e.venue === rink.name && e._status === 'upcoming');
    const url = window.UP_STORE.safeHref(rink.url, false);
    const body = document.createElement('div');
    body.dataset.rinkId = rink.id;
    body.innerHTML = `
      <div class="popup-title">${esc(rink.name)}</div>
      <div class="popup-sub rink-kind">${esc(rink.kind)} · ${esc(rink.town)}</div>
      ${rink.address ? `<div class="popup-sub">${esc(rink.address)}</div>` : ''}
      <p class="event-popup-desc">${esc(rink.note)}</p>
      ${next ? `<button class="event-cluster-row rink-next" type="button">
        <strong>Next game · ${esc(events.formatEventDates(next))}</strong>
        <span class="event-cluster-name">${esc(next.name)} →</span></button>` : ''}
      ${url ? `<div class="popup-links"><a class="popup-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Official site ↗</a></div>` : ''}`;
    if (next) body.querySelector('button').onclick = () => events.openEventPopup(next);
    // Nearby badges can cover one another at regional zoom levels.
    const point = map.project([rink.lat, rink.lon]);
    for (const {marker, rink: other} of markers.values()) {
      if (other === rink || point.distanceTo(map.project(marker.getLatLng())) > 30) continue;
      const link = document.createElement('button');
      link.type = 'button';
      link.className = 'mini-btn rink-nearby';
      link.textContent = 'Nearby · ' + other.name;
      link.onclick = () => marker.openPopup();
      body.append(link);
    }
    return body;
  }

  function update() {
    for (const {marker, rink} of markers.values()) {
      if (marker.isPopupOpen()) marker.getPopup().setContent(popup(rink));
    }
  }

  async function load() {
    const rows = await window.UP_STORE.fetchJson('data/rinks.json', 8000);
    for (const rink of rows) {
      if (!Number.isFinite(rink.lat) || !Number.isFinite(rink.lon)) continue;
      // Offset the badge from games at the same pin. The stem points to the venue.
      const icon = L.divIcon({
        className: 'rink-marker', iconSize: [28, 28], iconAnchor: [14, 46], popupAnchor: [0, -44],
        html: window.UP_ICONS.svg('hockey', 19)
      });
      const marker = L.marker([rink.lat, rink.lon], {
        icon, zIndexOffset: 320, title: rink.name, alt: rink.name
      }).bindPopup(() => popup(rink), { maxWidth: 275 }).addTo(group);
      markers.set(rink.id, {marker, rink});
    }
  }

  return {
    init(leafletMap) {
      map = leafletMap;
      group = L.layerGroup();
      map.on('zoomend', update);
      this.ready = load().catch(() => {
        document.querySelector('[data-layer="rinks"]').textContent = 'Rinks unavailable';
      });
    },
    setVisible(visible) {
      if (visible) group.addTo(map);
      else map.removeLayer(group);
    },
    open(id) {
      if (map.hasLayer(group)) markers.get(id)?.marker.openPopup();
    },
    update
  };
})();
