/* UP Live Map — "Tonight in the U.P." Priority Picker
 * Priority order:
 *   1. Severe or Extreme NWS alert (ALWAYS ahead of aurora)
 *   2. Aurora chance (dark AND Kp >= 5 OR OVATION >= 10% over U.P.)
 *   3. Lake Superior wave readout with real thresholds (<1 ft calm, 1–3 ft moderate, >3 ft rough)
 *   4. Sunset or sunrise window at a scenic spot
 *   5. Featured evergreen place
 */
window.UP_TONIGHT = (function () {
  function getSeasonalTip(now) {
    const month = (now || new Date()).getMonth();
    return window.UP_CONFIG.seasonalTips[month] || window.UP_CONFIG.seasonalTips[0];
  }

  function classifyWaves(waveFt) {
    if (waveFt < 1.0) {
      return { badge: 'Calm Water', label: 'Calm water', badgeClass: 'badge-water' };
    }
    if (waveFt <= 3.0) {
      return { badge: 'Moderate Waves', label: 'Moderate waves', badgeClass: 'badge-water' };
    }
    return { badge: 'Rough Water', label: 'Rough water', badgeClass: 'badge-alert' };
  }

  function pick(context) {
    const { aurora, alerts, buoys, daylight, places } = context;
    const now = new Date();
    const tip = getSeasonalTip(now);

    // 1. Severe or Extreme NWS alert ALWAYS outranks aurora
    const severeAlert = (alerts && alerts.alerts || []).find((a) => {
      const s = String(a.severity || '').toLowerCase();
      return s === 'extreme' || s === 'severe';
    });
    if (severeAlert) {
      return {
        badge: `${alerts.status === 'offline' ? 'Saved · ' : ''}${severeAlert.severity} Alert`,
        badgeClass: 'badge-alert',
        title: severeAlert.event,
        desc: `${severeAlert.areaDesc}. ${severeAlert.headline || 'Check the Alerts tab for full details and timing.'}`,
        tip,
        lat: window.UP_CONFIG.center[0],
        lon: window.UP_CONFIG.center[1],
        zoom: 7,
        placeId: null
      };
    }

    // 2. Aurora chance: dark AND Kp >= 5 OR OVATION >= 10% over the U.P.
    if (aurora && aurora.isDark && ((aurora.kp != null && aurora.kp >= 5) || (aurora.upMaxProb >= 10))) {
      const spot = places.find((p) => p.id === 'copper-harbor') || places[0];
      return {
        badge: 'Aurora Watch',
        badgeClass: 'badge-aurora',
        title: `Aurora potential over the U.P. (Kp ${aurora.kp != null ? aurora.kp.toFixed(1) : '—'})`,
        desc: `NOAA OVATION shows up to ${Math.round(aurora.upMaxProb || 0)}% aurora probability near Lake Superior tonight. Look north away from town lights with an unobstructed horizon.`,
        tip,
        lat: spot.lat,
        lon: spot.lon,
        zoom: 10,
        placeId: spot.id
      };
    }

    // 3. Lake Superior wave readout using real thresholds (<1 ft calm, 1–3 ft moderate, >3 ft rough)
    const activeWaves = (buoys && buoys.buoys || []).filter((b) => buoys.visible && b.fresh && b.waveFt != null);
    if (activeWaves.length) {
      activeWaves.sort((a, b) => a.waveFt - b.waveFt);
      const best = activeWaves[0];
      const cls = classifyWaves(best.waveFt);
      const height = best.waveFt < 1 ? Math.trunc(best.waveFt * 10) / 10 : best.waveFt;
      return {
        badge: cls.badge,
        badgeClass: cls.badgeClass,
        title: `${cls.label} near ${best.name}`,
        desc: `Latest buoy reports ${height.toFixed(1)} ft waves${best.waterTempF != null ? ` and ${Math.round(best.waterTempF)}°F water` : ''}.`,
        tip,
        lat: best.lat,
        lon: best.lon,
        zoom: 10,
        placeId: null
      };
    }

    // 4. Sunset or sunrise window at a scenic spot (within 2h before/after)
    if (daylight) {
      const nowMs = now.getTime();
      const sunsetDiff = daylight.sunset ? (daylight.sunset.getTime() - nowMs) / 60000 : 9999;
      const sunriseDiff = daylight.sunrise ? (daylight.sunrise.getTime() - nowMs) / 60000 : 9999;
      if (Math.abs(sunsetDiff) <= 120) {
        const spot = places.find((p) => p.id === 'presque-isle-park') || places[0];
        return {
          badge: 'Golden Hour',
          badgeClass: 'badge-sky',
          title: `Sunset ${window.UP_DAYLIGHT.formatTime(daylight.sunset)} at Presque Isle`,
          desc: `Golden hour opens around ${window.UP_DAYLIGHT.formatTime(daylight.goldenEveningStart)}. West-facing rock coves along Presque Isle catch the last Lake Superior glow.`,
          tip,
          lat: spot.lat,
          lon: spot.lon,
          zoom: 12,
          placeId: spot.id
        };
      }
      if (Math.abs(sunriseDiff) <= 120) {
        const spot = places.find((p) => p.id === 'sugarloaf-mountain') || places[0];
        return {
          badge: 'Sunrise',
          badgeClass: 'badge-sky',
          title: `Sunrise ${window.UP_DAYLIGHT.formatTime(daylight.sunrise)} over Sugarloaf`,
          desc: `Dawn light breaks across Lake Superior near Marquette. The short summit climb rewards early risers with 360-degree views.`,
          tip,
          lat: spot.lat,
          lon: spot.lon,
          zoom: 12,
          placeId: spot.id
        };
      }
    }

    // 5. Featured evergreen place
    const dayIndex = Math.floor(Date.now() / 86400000) % places.length;
    const featured = places[dayIndex];
    return {
      badge: 'Featured Spot',
      badgeClass: '',
      title: featured.name,
      desc: featured.blurb,
      tip,
      lat: featured.lat,
      lon: featured.lon,
      zoom: 11,
      placeId: featured.id
    };
  }

  return { pick, classifyWaves, getSeasonalTip };
})();
