/* UP Live Map — localStorage Persistence, Caching, & Freshness Helpers */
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
    escapeHtml
  };
})();
