/* UP Live Map — Daylight & Night Terminator Layer (computed in-page) */
window.UP_LAYERS = window.UP_LAYERS || {};

window.UP_LAYERS.daylight = (function () {
  let map = null;
  let layerGroup = null;
  let state = {
    status: 'ok',
    updatedAt: null,
    visible: true
  };

  function draw() {
    if (!layerGroup) return;
    layerGroup.clearLayers();
    if (!state.visible) return;

    const { line, polygon } = window.UP_DAYLIGHT.getTerminatorGeometry(new Date());

    // Subtle night-side shading (keeps satellite imagery bright & legible)
    L.polygon(polygon, {
      color: 'transparent',
      fillColor: '#040916',
      fillOpacity: 0.24,
      interactive: false
    }).addTo(layerGroup);

    // Subtle outer violet-teal glow along the terminator
    L.polyline(line, {
      color: '#a78bfa',
      weight: 9,
      opacity: 0.22,
      interactive: false
    }).addTo(layerGroup);

    // Crisp glowing terminator line
    L.polyline(line, {
      color: '#fcd34d',
      weight: 2,
      opacity: 0.72,
      dashArray: '6 6',
      interactive: false
    }).addTo(layerGroup);

    state.updatedAt = Date.now();
  }

  function init(leafletMap) {
    map = leafletMap;
    layerGroup = L.layerGroup();
    if (state.visible) layerGroup.addTo(map);
    draw();
  }

  function setVisible(visible) {
    state.visible = visible;
    if (!map || !layerGroup) return;
    if (visible && !map.hasLayer(layerGroup)) layerGroup.addTo(map);
    if (!visible && map.hasLayer(layerGroup)) map.removeLayer(layerGroup);
    draw();
  }

  async function refresh() {
    draw();
    return state;
  }

  return {
    init,
    setVisible,
    refresh,
    getState: () => state
  };
})();
