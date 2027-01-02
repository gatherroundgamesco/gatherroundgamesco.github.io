/* Lake Charlevoix Live — localStorage Persistence, Caching, & Freshness Helpers */
window.UP_STORE = (function () {
  const PREFIX = window.UP_CONFIG.cachePrefix;

  function safeRead(key, fallback) {
    try {
      const raw = localStorage.getItem(PREFIX + key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }

  function safeWrite(key, value) {
    try {
      localStorage.setItem(PREFIX + key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  function loadLayerState(defaults) {
    const saved = safeRead('layers', null);
    if (!saved || typeof saved !== 'object') return { ...defaults };
    return { ...defaults, ...saved };
  }

  function saveLayerState(state) {
    safeWrite('layers', state);
  }

  function saveCache(feedKey, payload) {
    safeWrite('cache:' + feedKey, {
      updatedAt: Date.now(),
      payload
    });
  }

  function loadCache(feedKey) {
    return safeRead('cache:' + feedKey, null);
  }

  function saveZoneShape(zoneUrl, geometry) {
    const shapes = safeRead('nws-zones', {});
    shapes[zoneUrl] = { savedAt: Date.now(), geometry };
    // Cap cached zones to avoid blowing localStorage quota
    const keys = Object.keys(shapes);
    if (keys.length > 45) {
      keys.sort((a, b) => shapes[a].savedAt - shapes[b].savedAt);
      for (let i = 0; i < keys.length - 40; i++) delete shapes[keys[i]];
    }
    safeWrite('nws-zones', shapes);
  }

  function loadZoneShape(zoneUrl) {
    const shapes = safeRead('nws-zones', {});
    const entry = shapes[zoneUrl];
    if (!entry) return null;
    // Zone polygons rarely change; cache for 30 days
    if (Date.now() - entry.savedAt > 30 * 86400000) return null;
    return entry.geometry;
  }

  function formatAgo(timestampMs) {
    if (!timestampMs) return 'not yet synced';
    const diffSec = Math.max(0, Math.round((Date.now() - timestampMs) / 1000));
    if (diffSec < 45) return 'updated just now';
    const mins = Math.round(diffSec / 60);
    if (mins < 60) return `updated ${mins} min ago`;
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return `updated ${hrs} hr ago`;
    return `updated ${Math.round(hrs / 24)} d ago`;
  }

  // Keep the deadline active through body parsing (a server may stall after headers).
  async function fetchJson(url, timeout = 9000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, { signal: controller.signal, cache: url === 'data/events.json' ? 'no-cache' : 'default' });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  function validPolygon(geom) {
    if (!geom || !Array.isArray(geom.coordinates)) return false;
    const polygons = geom.type === 'Polygon' ? [geom.coordinates] :
      geom.type === 'MultiPolygon' ? geom.coordinates : [];
    return polygons.length > 0 && polygons.every((poly) =>
      Array.isArray(poly) && poly.length && poly.every((ring) =>
        Array.isArray(ring) && ring.length >= 4 && ring.every((point) =>
          Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1]))));
  }

  function safeHref(value) {
    if (typeof value !== 'string' || !/^https?:\/\//i.test(value) || /[\x00-\x1f\\]/.test(value)) return '';
    try {
      const url = new URL(value);
      if (url.username || url.password) return '';
      if (url.protocol === 'https:') return value;
    } catch { /* Invalid provider link */ }
    return '';
  }

  // Retain focused controls, expanded details and horizontal scroll when rows change.
  const markup = new WeakMap();
  function patchPanel(root, html) {
    if (root.hasChildNodes() && markup.get(root) === html) return;
    markup.set(root, html);
    const template = document.createElement('template');
    template.innerHTML = html;
    function patch(parent, next) {
      const old = Array.from(parent.childNodes);
      next.childNodes.forEach((node, i) => {
        const prev = old[i];
        if (!prev) parent.append(node.cloneNode(true));
        else if (prev.nodeName !== node.nodeName) prev.replaceWith(node.cloneNode(true));
        else if (node.nodeType === Node.TEXT_NODE) {
          if (prev.data !== node.data) prev.data = node.data;
        } else if (node.nodeType === Node.ELEMENT_NODE && !prev.isEqualNode(node)) {
          for (const attr of Array.from(prev.attributes)) {
            if (!node.hasAttribute(attr.name) && attr.name !== 'open') prev.removeAttribute(attr.name);
          }
          for (const attr of node.attributes) {
            if (prev.getAttribute(attr.name) !== attr.value) prev.setAttribute(attr.name, attr.value);
          }
          patch(prev, node);
        }
      });
      old.slice(next.childNodes.length).forEach(node => node.remove());
    }
    patch(root, template.content);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  return {
    loadLayerState,
    saveLayerState,
    saveCache,
    loadCache,
    saveZoneShape,
    loadZoneShape,
    formatAgo,
    fetchJson,
    validPolygon,
    safeHref,
    patchPanel,
    escapeHtml
  };
})();
