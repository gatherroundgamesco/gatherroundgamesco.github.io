/* UP Live Map — "Tonight in the U.P." Priority Picker */
window.UP_TONIGHT = (function () {
  function getSeasonalTip(now) {
    const month = (now || new Date()).getMonth();
    return window.UP_CONFIG.seasonalTips[month] || window.UP_CONFIG.seasonalTips[0];
  }

  function pick(context) {
    const { aurora, alerts, buoys, daylight, places } = context;
    const now = new Date();
    const tip = getSeasonalTip(now);

    // 1. Aurora chance: dark AND Kp >= 5 OR OVATION >= 10% over the U.P.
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

    // 2. Severe or Extreme NWS alert
    const severeAlert = (alerts && alerts.alerts || []).find((a) => {
      const s = String(a.severity || '').toLowerCase();
      return s === 'extreme' || s === 'severe';
    });
    if (severeAlert) {
      return {
        badge: `${severeAlert.severity} Alert`,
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

    // 3. Calmest stretch of Lake Superior (only FRESH live buoy wave heights <= 6 hours old)
    const activeWaves = (buoys && buoys.buoys || []).filter((b) => b.fresh && b.waveFt != null);
    if (activeWaves.length) {
      activeWaves.sort((a, b) => a.waveFt - b.waveFt);
      const calm = activeWaves[0];
      return {
        badge: 'Calm Water',
        badgeClass: 'badge-water',
        title: `Calm water near ${calm.name}`,
        desc: `Latest buoy reports ${calm.waveFt.toFixed(1)} ft waves${calm.waterTempF != null ? ` and ${Math.round(calm.waterTempF)}°F water` : ''}.`,
        tip,
        lat: calm.lat,
        lon: calm.lon,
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

    // 5. Featured evergreen place (rotates cleanly each day of the year)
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

  return { pick, getSeasonalTip };
})();
