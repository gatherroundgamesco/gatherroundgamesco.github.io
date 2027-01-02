/* UP Live Map — Pure-JS Solar & Terminator Calculations (NOAA Equations) */
window.UP_DAYLIGHT = (function () {
  const DEG = Math.PI / 180;
  const RAD = 180 / Math.PI;

  function julianDay(date) {
    return date.getTime() / 86400000 + 2440587.5;
  }

  function solarCoords(jd) {
    const T = (jd - 2451545.0) / 36525.0;
    const L0 = (280.46646 + T * (36000.76983 + 0.0003032 * T)) % 360;
    const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
    const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
    const C =
      (1.914602 - T * (0.004817 + 0.000014 * T)) * Math.sin(M * DEG) +
      (0.019993 - 0.000101 * T) * Math.sin(2 * M * DEG) +
      0.000289 * Math.sin(3 * M * DEG);
    const trueLong = L0 + C;
    const omega = 125.04 - 1934.136 * T;
    const lambda = trueLong - 0.00569 - 0.00478 * Math.sin(omega * DEG);
    const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
    const eps = eps0 + 0.00256 * Math.cos(omega * DEG);

    const decl = Math.asin(Math.sin(eps * DEG) * Math.sin(lambda * DEG)) * RAD;
    const y = Math.tan((eps / 2) * DEG) ** 2;
    const eqTime =
      4 *
      RAD *
      (y * Math.sin(2 * L0 * DEG) -
        2 * e * Math.sin(M * DEG) +
        4 * e * y * Math.sin(M * DEG) * Math.cos(2 * L0 * DEG) -
        0.5 * y * y * Math.sin(4 * L0 * DEG) -
        1.25 * e * e * Math.sin(2 * M * DEG));

    return { decl, eqTime };
  }

  function solarElevation(date, lat, lon) {
    const jd = julianDay(date);
    const { decl, eqTime } = solarCoords(jd);
    const utcMinutes = date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
    const trueSolarTime = (utcMinutes + eqTime + 4 * lon + 1440) % 1440;
    let hourAngle = trueSolarTime / 4 - 180;
    if (hourAngle < -180) hourAngle += 360;

    const sinAlt =
      Math.sin(lat * DEG) * Math.sin(decl * DEG) +
      Math.cos(lat * DEG) * Math.cos(decl * DEG) * Math.cos(hourAngle * DEG);
    return Math.asin(Math.max(-1, Math.min(1, sinAlt))) * RAD;
  }

  function eventTime(date, lat, lon, zenithDeg, isRise) {
    const midday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 17, 0, 0));
    const { decl, eqTime } = solarCoords(julianDay(midday));
    const cosH =
      Math.cos(zenithDeg * DEG) / (Math.cos(lat * DEG) * Math.cos(decl * DEG)) -
      Math.tan(lat * DEG) * Math.tan(decl * DEG);
    if (cosH > 1 || cosH < -1) return null;
    const ha = Math.acos(cosH) * RAD;
    const offsetMin = isRise ? -ha * 4 : ha * 4;
    const solarNoonUtcMin = 720 - 4 * lon - eqTime;
    const targetUtcMin = solarNoonUtcMin + offsetMin;
    const startOfUtcDay = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 0, 0, 0);
    return new Date(startOfUtcDay + targetUtcMin * 60000);
  }

  function zoneForCounty(county) {
    return /^(Gogebic|Iron|Dickinson|Menominee)( County)?$/i.test(county)
      ? 'America/Menominee' : 'America/Detroit';
  }

  function getSunTimes(lat, lon, now, timeZone = 'America/Detroit') {
    const d = now || new Date();
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone, year: 'numeric', month: 'numeric', day: 'numeric'
    }).formatToParts(d);
    const field = name => Number(parts.find(p => p.type === name).value);
    const anchor = new Date(Date.UTC(field('year'), field('month') - 1, field('day'), 12));

    const sunrise = eventTime(anchor, lat, lon, 90.833, true);
    const sunset = eventTime(anchor, lat, lon, 90.833, false);
    const civilDawn = eventTime(anchor, lat, lon, 96.0, true);
    const civilDusk = eventTime(anchor, lat, lon, 96.0, false);
    const goldenMorningEnd = eventTime(anchor, lat, lon, 84.0, true);
    const goldenEveningStart = eventTime(anchor, lat, lon, 84.0, false);
    const elevation = solarElevation(d, lat, lon);
    const tomorrow = new Date(+anchor + 86400000);
    const nextMorning = d < sunrise ? anchor : tomorrow;
    const nextEvening = d < sunset ? anchor : tomorrow;

    return {
      elevation,
      isDark: elevation < -0.5,
      isTwilight: elevation >= -6 && elevation <= 0,
      nextSunrise: eventTime(nextMorning, lat, lon, 90.833, true),
      nextSunset: eventTime(nextEvening, lat, lon, 90.833, false),
      nextDawn: eventTime(nextMorning, lat, lon, 96, true),
      nextGoldenEnd: eventTime(nextMorning, lat, lon, 84, true),
      nextGoldenStart: eventTime(nextEvening, lat, lon, 84, false),
      sunrise,
      sunset,
      civilDawn,
      civilDusk,
      goldenMorningEnd,
      goldenEveningStart
    };
  }

  function tzAbbr(tz) {
    return tz === 'America/Menominee' ? 'CT' : 'ET';
  }

  function formatTime(date, tz) {
    if (!date || Number.isNaN(date.getTime())) return '—';
    const zone = tz || 'America/Detroit';
    const str = date.toLocaleTimeString('en-US', {
      timeZone: zone,
      hour: 'numeric',
      minute: '2-digit'
    });
    return `${str} ${tzAbbr(zone)}`;
  }

  /**
   * Computes the solar terminator curve & night-side polygon for Leaflet.
   * Returns { line: [[lat, lon], ...], polygon: [[lat, lon], ...] }
   */
  function getTerminatorGeometry(date) {
    const d = date || new Date();
    const jd = julianDay(d);
    const { decl, eqTime } = solarCoords(jd);
    const utcHours = d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600;
    const subsolarLon = -((utcHours * 60 + eqTime) / 4 - 180);

    const line = [];
    const safeDecl = Math.abs(decl) < 0.15 ? (decl >= 0 ? 0.15 : -0.15) : decl;
    for (let lon = -180; lon <= 180; lon += 2) {
      const ha = (lon - subsolarLon) * DEG;
      const lat = Math.atan(-Math.cos(ha) / Math.tan(safeDecl * DEG)) * RAD;
      line.push([lat, lon]);
    }

    const nightPole = safeDecl > 0 ? -90 : 90;
    const polygon = [...line, [nightPole, 180], [nightPole, -180]];
    return { line, polygon, subsolarLon, decl };
  }

  return {
    solarElevation,
    getSunTimes,
    formatTime,
    zoneForCounty,
    tzAbbr,
    getTerminatorGeometry
  };
})();
