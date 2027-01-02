/* Lake Charlevoix Live — 2027 Events Overlay, Clustering, Filtering & Client-Side .ics Export
 * - Loads bundled static data/events.json (no external API calls, works offline & in iOS WKWebView)
 * - Auto-hides past events based on Michigan local time (America/Detroit), keeping events visible through end date
 * - Re-checks today's date when the tab becomes visible or stays open across midnight
 * - Self-hosted two-pass screen-space clustering (zero CDN)
 * - Generates RFC 5545 .ics calendar downloads client-side for verified dated events only
 */
window.UP_LAYERS = window.UP_LAYERS || {};

window.UP_LAYERS.events = (function () {
  const esc = (s) => (window.UP_STORE ? window.UP_STORE.escapeHtml(s) : String(s || ''));
  const safeHttps = (url) => (window.UP_STORE ? window.UP_STORE.safeHref(url, false) : '');
  const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const SEASONS = ['winter', 'spring', 'summer', 'fall'];
  const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  let map = null;
  let layerGroup = null;
  let onUpdateCb = null;
  let onFocusEventCb = null;
  const markerMap = new Map();
  let renderFrame = null;
  let dateCheckTimer = null;
  let lastTodayIso = '';

  let state = {
    status: 'idle', // idle | ok | unavailable
    updatedAt: null,
    visible: true,
    rawEvents: [],
    categories: [],
    timeFilter: 'all', // all | week | month | season
    seasonFilter: 'winter',
    categoryFilter: 'all'
  };

  /* =========================================================
     Michigan Local Date (America/Detroit) Helpers
     ========================================================= */
  function getDetroitTodayIso(dateObj) {
    const d = dateObj || new Date();
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Detroit',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).formatToParts(d);
      const y = parts.find((p) => p.type === 'year')?.value;
      const m = parts.find((p) => p.type === 'month')?.value;
      const day = parts.find((p) => p.type === 'day')?.value;
      if (y && m && day) return `${y}-${m}-${day}`;
    } catch {
      // Fallback below
    }
    const local = new Date(d.toLocaleString('en-US', { timeZone: 'America/Detroit' }));
    const y = local.getFullYear();
    const m = String(local.getMonth() + 1).padStart(2, '0');
    const day = String(local.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function addDaysIso(iso, days) {
    if (!ISO_DATE_RE.test(iso)) return iso;
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + days));
    const yy = dt.getUTCFullYear();
    const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(dt.getUTCDate()).padStart(2, '0');
    return `${yy}-${mm}-${dd}`;
  }

  function endOfMonthIso(iso) {
    if (!ISO_DATE_RE.test(iso)) return iso;
    const [y, m] = iso.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m, 0));
    const yy = dt.getUTCFullYear();
    const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(dt.getUTCDate()).padStart(2, '0');
    return `${yy}-${mm}-${dd}`;
  }

  function seasonForIso(iso) {
    const month = Number(String(iso || '').slice(5, 7)) || 1;
    if (month === 12 || month <= 2) return 'winter';
    if (month <= 5) return 'spring';
    if (month <= 8) return 'summer';
    return 'fall';
  }

  const clock = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Detroit', hour: 'numeric', minute: '2-digit'
  });

  function sportBadge(ev) {
    return ev.sport ? window.UP_ICONS.svg(ev.sport, 15) + ' Hockey' : esc(ev.category);
  }

  function formatEventDates(ev) {
    if (!ev.verified || !ev.start || !ev.end) {
      return ev.date_status || 'Date TBA';
    }
    if (ev.next) return 'Next · ' + formatEventDates({...ev, next:null, start:ev.next, end:ev.next});
    const [sy, sm, sd] = ev.start.split('-').map(Number);
    const [ey, em, ed] = ev.end.split('-').map(Number);
    const sMon = MONTH_NAMES[sm - 1] || '';
    const eMon = MONTH_NAMES[em - 1] || '';
    if (ev.start === ev.end) {
      return `${sMon} ${sd}, ${sy}${ev.gameTime ? " · " + ev.gameTime : ""}`;
    }
    if (sy === ey && sm === em) {
      return `${sMon} ${sd}–${ed}, ${sy}`;
    }
    if (sy === ey) {
      return `${sMon} ${sd} – ${eMon} ${ed}, ${sy}`;
    }
    return `${sMon} ${sd}, ${sy} – ${eMon} ${ed}, ${ey}`;
  }

  function normalizeEvent(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const lat = Number(raw.lat);
    const lon = Number(raw.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    if (lat < 45.08 || lat > 45.53 || lon < -85.5 || lon > -84.75) return null;
    const id = String(raw.id || '').trim();
    const name = String(raw.name || '').trim();
    if (!id || !name) return null;

    const verified = raw.verified === true;
    const day = raw.start?.slice(0, 10);
    const last = raw.end || day;
    const hasDates = verified && ISO_DATE_RE.test(day) && ISO_DATE_RE.test(last) && last >= day;
    const start = hasDates ? day : null;
    const end = hasDates ? last : null;
    const sport = raw.category === 'Hockey & Sports' && /hockey/i.test(name) ? 'hockey' : null;
    const startMs = Date.parse(raw.start);
    const timed = hasDates && raw.start.includes('T') && Number.isFinite(startMs);
    const occurrences = (raw.occurrences || []).filter(d => ISO_DATE_RE.test(d) && d >= start && d <= end);
    const typical = String(raw.date_status).split('usually ')[1];
    const month = MONTH_NAMES.indexOf(typical?.slice(0, 3)) + 1;
    const season = raw.season || (month ? seasonForIso('2027-' + String(month).padStart(2, '0') + '-01') : typical);
    return {
      id,
      name,
      category: String(raw.category || 'Festivals & Fairs').trim(),
      season,
      sport,
      time_tba: raw.time_tba === true,
      startMs: timed ? startMs : null,
      occurrences,
      gameTime: timed ? clock.format(startMs) + ' ET' : raw.time_tba ? 'Time TBA' : '',
      region: String(raw.region || 'central').toLowerCase(),
      start,
      end,
      date_status: hasDates ? 'confirmed' : String(raw.date_status || 'date TBA').trim(),
      venue: String(raw.venue || '').trim(),
      town: String(raw.town || '').trim(),
      lat,
      lon,
      description: String(raw.description || '').trim(),
      source_url: safeHttps(raw.source_url),
      verified: hasDates,
      verified_from: String(raw.verified_from || '').trim()
    };
  }

  /* =========================================================
     Filtering & Upcoming-First Sorting
     ========================================================= */
  function getActiveEvents(opts) {
    const todayIso = getDetroitTodayIso();
    const now = Date.now();
    const curSeason = seasonForIso(todayIso);
    const curSeasonIdx = Math.max(0, SEASONS.indexOf(curSeason));
    const applyFilters = !opts || opts.ignoreFilters !== true;

    const weekEndIso = addDaysIso(todayIso, 6 - new Date(todayIso + 'T00:00:00Z').getUTCDay());
    const monthEndIso = endOfMonthIso(todayIso);

    const out = [];
    for (let i = 0; i < state.rawEvents.length; i++) {
      const ev = state.rawEvents[i];
      const next = ev.occurrences.find(d => d >= todayIso);
      if (ev.occurrences.length && !next) continue;
      // Past events auto-hide after their end date (Michigan local time)
      if (ev.verified && ev.end && ev.end < todayIso) continue;

      let status = 'tba';
      if (ev.verified && ev.start && ev.end) {
        status = (ev.startMs > now || ev.time_tba) ? 'upcoming' :
          ev.start <= todayIso && ev.end >= todayIso ? (ev.end >= addDaysIso(ev.start, 7) ? 'ongoing' : 'now') : 'upcoming';
      }

      if (applyFilters) {
        if (state.categoryFilter !== 'all' && ev.category !== state.categoryFilter) continue;
        if (state.timeFilter === 'week') {
          if (status === 'tba') continue;
          if ((next || ev.start) > weekEndIso || ev.end < todayIso) continue;
        } else if (state.timeFilter === 'month') {
          if (status === 'tba') continue;
          if ((next || ev.start) > monthEndIso || ev.end < todayIso) continue;
        } else if (state.timeFilter === 'season') {
          if (ev.season !== state.seasonFilter) continue;
        }
      }

      out.push({ ...ev, next, _status: status });
    }

    const rankStatus = { now: 0, ongoing: 1, upcoming: 2, tba: 3 };
    const seasonDist = (s) => {
      const idx = SEASONS.indexOf(s);
      if (idx < 0) return 9;
      return (idx - curSeasonIdx + 4) % 4;
    };

    out.sort((a, b) => {
      const sr = rankStatus[a._status] - rankStatus[b._status];
      if (sr !== 0) return sr;
      if (a._status === 'now' || a._status === 'ongoing') {
        if (a.end !== b.end) return a.end.localeCompare(b.end);
        if (a.start !== b.start) return a.start.localeCompare(b.start);
        return a.name.localeCompare(b.name);
      }
      if (a._status === 'upcoming') {
        if (a.start !== b.start) return a.start.localeCompare(b.start);
        if (a.end !== b.end) return a.end.localeCompare(b.end);
        if (a.startMs || b.startMs) return (a.startMs || Infinity) - (b.startMs || Infinity);
        return a.name.localeCompare(b.name);
      }
      // TBA events after dated events, ordered by seasonal proximity then name
      const sd = seasonDist(a.season) - seasonDist(b.season);
      if (sd !== 0) return sd;
      return a.name.localeCompare(b.name);
    });

    return out;
  }

  /* =========================================================
     Client-Side RFC 5545 .ics Calendar Export
     ========================================================= */
  function escapeIcsText(val) {
    return String(val || '')
      .replace(/\\/g, '\\\\')
      .replace(/\r?\n/g, '\\n')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,');
  }

  function foldIcsLine(line) {
    // RFC 5545 counts UTF-8 octets including the continuation space.
    const chunks = [''];
    let bytes = 0;
    for (const ch of line) {
      const cp = ch.codePointAt(0);
      const width = cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
      if (bytes + width > 75) {
        chunks.push(' ');
        bytes = 1;
      }
      chunks[chunks.length - 1] += ch;
      bytes += width;
    }
    return chunks.join('\r\n');
  }

  function calendarLocation(ev) {
    return [ev.venue, ev.town ? `${ev.town}, MI` : 'Lake Charlevoix, MI'].filter(Boolean).join(', ');
  }

  // CalendarEvent.swift consumes inclusive local dates and limits strings by UTF-8 bytes.
  function nativeDraft(ev) {
    const encoder = new TextEncoder();
    const fits = (text, limit) => encoder.encode(text).length <= limit;
    const validDay = day => ISO_DATE_RE.test(day) && Number.isFinite(Date.parse(day)) &&
      new Date(day).toISOString().slice(0, 10) === day;
    const title = ev.name;
    const location = calendarLocation(ev);
    const notes = [ev.gameTime, ev.description].filter(Boolean).join(' · ');
    const url = safeHttps(ev.source_url);
    if (!title?.trim() || !fits(title, 256) || !fits(location, 512) ||
        !fits(notes, 8192) || !fits(url, 2048) ||
        !validDay(ev.start) || !validDay(ev.end) || ev.end < ev.start) return null;
    return { allDay: true, title, start: ev.start, end: ev.end, location, notes, url };
  }

  function buildIcsString(ev) {
    if (!ev || !ev.verified || !ev.start || !ev.end) return '';
    if (ev.next) ev = {...ev, start:ev.next, end:ev.next};
    const dtStart = ev.start.replace(/-/g, '');
    // RFC 5545 all-day DTEND is exclusive (+1 day)
    const dtEnd = addDaysIso(ev.end, 1).replace(/-/g, '');
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    const location = calendarLocation(ev);
    const utc = ms => new Date(ms).toISOString().replace(/[-:]/g, '').replace('.000Z', 'Z');
    const descParts = [ev.time_tba ? 'Time TBA' : '', ev.description];
    if (ev.source_url) descParts.push(`Event source: ${ev.source_url}`);
    const uid = `${ev.id.replace(/[^a-zA-Z0-9._-]/g, '')}${ev.next ? '-' + ev.next : ''}@lakecharlevoix.local`;

    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Lake Charlevoix Live//2027 Events//EN',
      'CALSCALE:GREGORIAN',
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTAMP:${stamp}`,
      ev.startMs ? `DTSTART:${utc(ev.startMs)}` : `DTSTART;VALUE=DATE:${dtStart}`,
      ...(ev.startMs ? [] : [ `DTEND;VALUE=DATE:${dtEnd}`]),
      `SUMMARY:${escapeIcsText(ev.name)}`,
      `LOCATION:${escapeIcsText(location)}`,
      `DESCRIPTION:${escapeIcsText(descParts.filter(Boolean).join('\n'))}`
    ];
    if (ev.source_url) {
      lines.push(`URL:${ev.source_url}`);
    }
    lines.push('END:VEVENT', 'END:VCALENDAR');
    return lines.map(foldIcsLine).join('\r\n') + '\r\n';
  }

  function downloadEventIcs(ev) {
    const ics = buildIcsString(ev);
    if (!ics) return false;
    const filename = `${ev.id.replace(/[^a-z0-9_-]/gi, '-')}.ics`;
    try {
      const bridge = window.webkit?.messageHandlers?.addEvent;
      const draft = bridge?.postMessage && nativeDraft(ev.next ? {...ev,start:ev.next,end:ev.next} : ev);
      if (draft) {
        bridge.postMessage(draft);
        return true;
      }
    } catch { /* Continue with the browser download. */ }
    const fallback = document.getElementById('calendar-fallback');
    fallback.querySelector('textarea').value = ics;
    if (fallback.showModal) fallback.showModal();
    else fallback.setAttribute('open', '');
    try {
      const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.rel = 'noopener';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        a.remove();
        URL.revokeObjectURL(url);
      }, 4000);
      return true;
    } catch {
      try {
        const dataUrl = 'data:text/calendar;charset=utf-8,' + encodeURIComponent(ics);
        const a = document.createElement('a');
        a.href = dataUrl;
        a.download = filename;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => a.remove(), 1000);
        return true;
      } catch {
        return false;
      }
    }
  }

  /* =========================================================
     Event Popups (Safe Escaping, HTTPS Only, Conditional .ics)
     ========================================================= */
  function buildEventPopupHtml(ev) {
    const dateLabel = formatEventDates(ev);
    const isNow = ev._status === 'now';
    const isTba = !ev.verified || !ev.start || !ev.end;
    const venueLine = [ev.venue, ev.town].filter(Boolean).join(' · ');
    const srcUrl = safeHttps(ev.source_url);

    const statusBadge = ev._status === 'ongoing' ? '<span class="event-pill event-pill-cat">Ongoing</span>' : isNow
      ? '<span class="event-pill event-pill-now">Happening now</span>'
      : isTba
      ? '<span class="event-pill event-pill-tba">Date TBA</span>'
      : '';

    const actions = [];
    if (srcUrl) {
      actions.push(`<a class="popup-link event-source-link" href="${esc(srcUrl)}" target="_blank" rel="noopener noreferrer">Event source ↗</a>`);
    }
    if (!isTba) {
      actions.push(`<button type="button" class="popup-link event-ics-btn" data-event-ics="${esc(ev.id)}">Add to calendar (.ics)</button>`);
    }

    return `
      <div class="event-popup-body" data-event-id="${esc(ev.id)}">
        <div class="event-popup-badges">
          <span class="event-pill event-pill-cat">${sportBadge(ev)}</span>
          ${statusBadge}
        </div>
        <div class="popup-title">${esc(ev.name)}</div>
        ${ev.next ? '<details><summary>Series dates</summary>' + esc(ev.occurrences.join(' · ')) + '</details>' : ''}
        <div class="popup-sub event-popup-date">${esc(dateLabel)}</div>
        ${venueLine ? `<div class="popup-sub event-popup-venue">${esc(venueLine)}</div>` : ''}
        ${ev.description ? `<p class="event-popup-desc">${esc(ev.description)}</p>` : ''}
        ${actions.length ? `<div class="popup-links">${actions.join('')}</div>` : ''}
      </div>
    `;
  }

  function bindEventPopupActions(popupEl) {
    if (!popupEl) return;
    popupEl.querySelectorAll('[data-event-ics]').forEach((btn) => {
      if (btn.dataset.boundIcs) return;
      btn.dataset.boundIcs = '1';
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const ev = getActiveEvents({ ignoreFilters: true }).find((item) => item.id === btn.dataset.eventIcs);
        if (ev) downloadEventIcs(ev);
      });
    });
  }

  function openEventPopup(ev) {
    if (!map || !ev) return;
    const pop = L.popup({ maxWidth: Math.min(290, innerWidth - 68), className: 'event-popup' })
      .setLatLng([ev.lat, ev.lon])
      .setContent(buildEventPopupHtml(ev))
      .openOn(map);
    bindEventPopupActions(pop.getElement());
  }

  function openClusterPopup(cluster) {
    if (!map || !cluster || !cluster.events.length) return;
    const groups = new Map();
    for (const ev of cluster.events) {
      const venue = ev.sport ? ev.venue : '';
      if (!groups.has(venue)) groups.set(venue, []);
      groups.get(venue).push(ev);
    }
    const rows = Array.from(groups, ([venue, games]) =>
      (venue ? `<strong class="venue-heading">Next at ${esc(venue)}</strong>` : '') + games
      .map((ev) => {
        const dt = ev._status === 'now' ? 'Now · ' + formatEventDates(ev) : formatEventDates(ev);
        return `
          <button type="button" class="event-cluster-row" data-cluster-event="${esc(ev.id)}">
            <span class="event-cluster-name">${ev.sport ? window.UP_ICONS.svg(ev.sport, 14) : ''} ${esc(ev.name)}</span>
            <span class="event-cluster-date">${esc(dt)}</span>
          </button>
        `;
      })
      .join('')).join('');
    const pop = L.popup({ maxWidth: Math.min(290, innerWidth - 68), className: 'event-popup' })
      .setLatLng([cluster.lat, cluster.lon])
      .setContent(`
        <div class="popup-title">${cluster.events.length} events here</div>
        <div class="event-cluster-list">${rows}</div>

      `)
      .openOn(map);
    const el = pop.getElement();
    if (el) {
      el.querySelectorAll('[data-cluster-event]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const hit = cluster.events.find((x) => x.id === btn.dataset.clusterEvent);
          if (hit) {
            map.closePopup();
            openEventPopup(hit);
          }
        });
      });
    }
  }

  /* =========================================================
     Self-Hosted Two-Pass Screen-Space Clustering
     ========================================================= */
  let pendingMarkers = false;
  function scheduleRenderMarkers() {
    if (!map || !layerGroup) return;
    pendingMarkers = document.body.classList.contains('map-moving');
    if (pendingMarkers) return;
    if (renderFrame) cancelAnimationFrame(renderFrame);
    renderFrame = requestAnimationFrame(() => {
      renderFrame = null;
      renderMarkers();
    });
  }

  function renderMarkers() {
    if (!map || !layerGroup) return;
    if (!state.visible) {
      layerGroup.clearLayers();
      markerMap.clear();
      return;
    }

    const events = getActiveEvents();
    const zoom = map.getZoom();
    const radiusPx = zoom <= 6 ? 44 : zoom <= 7 ? 38 : zoom <= 9 ? 32 : zoom <= 12 ? 26 : 16;

    // Cluster in zoom-level world pixel space (invariant under pan -> 0ms pan cost & stable popups)
    const clusters = [];
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      const pt = map.project([ev.lat, ev.lon], zoom);

      let placed = false;
      for (let ci = 0; ci < clusters.length; ci++) {
        const c = clusters[ci];
        if (Math.hypot(pt.x - c.pt.x, pt.y - c.pt.y) <= radiusPx) {
          c.events.push(ev);
          const n = c.events.length;
          c.lat = c.events.reduce((s, x) => s + x.lat, 0) / n;
          c.lon = c.events.reduce((s, x) => s + x.lon, 0) / n;
          c.pt = map.project([c.lat, c.lon], zoom);
          placed = true;
          break;
        }
      }
      if (!placed) {
        clusters.push({ lat: ev.lat, lon: ev.lon, pt, events: [ev] });
      }
    }

    // Second merge pass so cluster badges never overlap each other
    let merged = true;
    while (merged) {
      merged = false;
      for (let i = 0; i < clusters.length; i++) {
        for (let j = i + 1; j < clusters.length; j++) {
          const a = clusters[i];
          const b = clusters[j];
          const minDist = a.events.length > 1 || b.events.length > 1 ? Math.max(30, radiusPx) : Math.max(24, radiusPx - 4);
          if (Math.hypot(a.pt.x - b.pt.x, a.pt.y - b.pt.y) < minDist) {
            a.events = a.events.concat(b.events);
            const n = a.events.length;
            a.lat = a.events.reduce((s, x) => s + x.lat, 0) / n;
            a.lon = a.events.reduce((s, x) => s + x.lon, 0) / n;
            a.pt = map.project([a.lat, a.lon], zoom);
            clusters.splice(j, 1);
            merged = true;
            break;
          }
        }
        if (merged) break;
      }
    }

    const nextKeys = new Set();
    clusters.forEach((c) => {
      const hasNow = c.events.some((e) => e._status === 'now');
      const key = c.events.length === 1
        ? `ev:${c.events[0].id}:${c.events[0]._status}`
        : `cl:${c.events.map((e) => e.id).sort().join(',')}:${hasNow ? '1' : '0'}`;
      nextKeys.add(key);

      if (markerMap.has(key)) {
        const existing = markerMap.get(key);
        const cur = existing.getLatLng();
        if (Math.abs(cur.lat - c.lat) > 1e-5 || Math.abs(cur.lng - c.lon) > 1e-5) {
          existing.setLatLng([c.lat, c.lon]);
        }
        return;
      }

      let marker;
      if (c.events.length === 1) {
        const ev = c.events[0];
        const size = hasNow ? 26 : 24;
        const iconHtml = window.UP_ICONS ? window.UP_ICONS.svg(ev.sport || 'event', 16) : '★';
        const icon = L.divIcon({
          className: 'event-icon-wrap',
          html: `<div class="event-marker${hasNow ? ' is-now' : ''}" data-fit-icon title="${esc(ev.name)}" aria-label="${esc(ev.name)}">${iconHtml}</div>`,
          iconSize: [size, size],
          iconAnchor: [size / 2, size / 2]
        });
        marker = L.marker([ev.lat, ev.lon], { icon, zIndexOffset: hasNow ? 290 : 250, alt: ev.name });
        marker.bindPopup(buildEventPopupHtml(ev), { maxWidth: Math.min(290, innerWidth - 68), className: 'event-popup' });
        marker.on('popupopen', (e) => bindEventPopupActions(e.popup.getElement()));
      } else {
        const count = c.events.length;
        const size = count >= 10 ? 34 : 30;
        const iconHtml = window.UP_ICONS ? window.UP_ICONS.svg(c.events.every(e => e.sport === c.events[0].sport) && c.events[0].sport || 'event', 15) : '';
        const icon = L.divIcon({
          className: 'event-icon-wrap',
          html: `<div class="event-cluster${hasNow ? ' is-now' : ''}" data-fit-icon title="${count} events" aria-label="${count} events">${iconHtml}<span class="event-cluster-badge">${count}</span></div>`,
          iconSize: [size, size],
          iconAnchor: [size / 2, size / 2]
        });
        marker = L.marker([c.lat, c.lon], { icon, zIndexOffset: hasNow ? 295 : 260, alt: `${count} events` });
        marker.on('click', () => {
          const bounds = L.latLngBounds(c.events.map((e) => [e.lat, e.lon]));
          const span = bounds.getNorthEast().distanceTo(bounds.getSouthWest());
          const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
          if (map.getZoom() < 11 && span > 800) {
            map.fitBounds(bounds.pad(0.18), { maxZoom: 12, animate: !reduced });
          } else {
            openClusterPopup(c);
          }
        });
      }

      marker.addTo(layerGroup);
      markerMap.set(key, marker);
    });

    markerMap.forEach((m, k) => {
      if (!nextKeys.has(k)) {
        layerGroup.removeLayer(m);
        markerMap.delete(k);
      }
    });
  }

  /* =========================================================
     Events Tab List Renderer (Upcoming-first + Filters)
     ========================================================= */
  function renderEventsTab(container) {
    if (!container) return;
    const allActive = getActiveEvents({ ignoreFilters: true });
    const filtered = getActiveEvents();
    const nowCount = filtered.filter((e) => e._status === 'now').length;
    const datedCount = filtered.filter((e) => e._status !== 'tba').length;
    const tbaCount = filtered.length - datedCount;

    const timeButtons = [
      { id: 'all', label: 'All' },
      { id: 'week', label: 'This week' },
      { id: 'month', label: 'This month' },
      { id: 'season', label: 'Season' }
    ]
      .map((t) => `<button type="button" class="event-seg-btn${state.timeFilter === t.id ? ' active' : ''}" data-event-time="${t.id}" aria-pressed="${state.timeFilter === t.id}">${t.label}</button>`)
      .join('');

    const seasonRow = state.timeFilter === 'season'
      ? `
        <div class="event-season-row" role="group" aria-label="Filter by season">
          ${SEASONS.map((s) => `<button type="button" class="event-season-btn${state.seasonFilter === s ? ' active' : ''}" data-event-season="${s}" aria-pressed="${state.seasonFilter === s}">${s.charAt(0).toUpperCase() + s.slice(1)}</button>`).join('')}
        </div>
      `
      : '';

    const cats = ['all', ...state.categories];
    const catChips = cats
      .map((c) => {
        const label = c === 'all' ? 'All categories' : c;
        return `<button type="button" class="event-cat-chip${state.categoryFilter === c ? ' active' : ''}" data-event-cat="${esc(c)}" aria-pressed="${state.categoryFilter === c}">${esc(label)}</button>`;
      })
      .join('');

    const summaryParts = [];
    if (nowCount > 0) summaryParts.push(`${nowCount} happening now`);
    summaryParts.push(`${datedCount} dated`);
    if (tbaCount > 0) summaryParts.push(`${tbaCount} TBA`);

    const layerNote = !state.visible
      ? `<div class="status-banner info event-off-banner"><span>Events map pins are currently hidden.</span><button type="button" class="mini-btn" id="events-turn-on-btn">Show on map</button></div>`
      : '';

    let listHtml = '';
    if (state.status === 'idle') {
      listHtml = '<div class="status-banner info">Loading 2027 events…</div>';
    } else if (state.status === 'unavailable') {
      listHtml = '<div class="status-banner">Could not load bundled events data.</div>';
    } else if (!filtered.length) {
      listHtml = `<div class="status-banner info">No upcoming events match these filters (${allActive.length} active total across 2027).</div>`;
    } else {
      listHtml = filtered
        .map((ev) => {
          const isNow = ev._status === 'now';
          const isTba = ev._status === 'tba';
          const dateLabel = formatEventDates(ev);
          const badge = ev._status === 'ongoing' ? '<span class="event-pill event-pill-cat">Ongoing</span>' : isNow
            ? '<span class="event-pill event-pill-now">Happening now</span>'
            : isTba
            ? '<span class="event-pill event-pill-tba">TBA</span>'
            : '';
          const loc = [ev.town, ev.venue].filter(Boolean).join(' · ');
          const srcUrl = safeHttps(ev.source_url);
          return `
            <article class="event-card${isNow ? ' is-now' : ''}${isTba ? ' is-tba' : ''}">
              <div class="event-card-top">
                <span class="event-pill event-pill-cat">${sportBadge(ev)}</span>
                ${badge}
                <span class="event-card-date">${esc(dateLabel)}</span>
              </div>
              <button type="button" class="event-card-main" data-focus-event="${esc(ev.id)}">
                <h3 class="event-card-title">${esc(ev.name)}</h3>
                <div class="event-card-loc">${esc(loc)}</div>
                <p class="event-card-desc">${esc(ev.description)}</p>
              </button>
              <div class="event-card-actions">
                <button type="button" class="mini-btn event-map-btn" data-focus-event="${esc(ev.id)}">Show on map</button>
                ${!isTba ? `<button type="button" class="mini-btn event-ics-mini" data-list-ics="${esc(ev.id)}">Add to calendar</button>` : ''}
                ${srcUrl ? `<a class="mini-btn event-src-mini" href="${esc(srcUrl)}" target="_blank" rel="noopener noreferrer">Source ↗</a>` : ''}
              </div>
            </article>
          `;
        })
        .join('');
    }

    window.UP_STORE.patchPanel(container, `
      <div class="data-card events-header-card">
        <div class="card-head">
          <h3 class="card-title"><span class="exp-icon ic-event">${window.UP_ICONS ? window.UP_ICONS.svg('event', 14) : ''}</span>Events (2027)</h3>
          <span class="freshness-text">${esc(summaryParts.join(' · '))}</span>
        </div>
        ${state.status === 'offline' ? '<div class="status-banner">Update failed · showing saved events</div>' : ''}
        ${layerNote}
        <div class="event-seg-bar" role="group" aria-label="Filter events by time range">${timeButtons}</div>
        ${seasonRow}
        <div class="event-cat-bar" role="group" aria-label="Filter events by category">${catChips}</div>
      </div>
      <div class="events-list-stack">${listHtml}</div>
    `);
    if (container.dataset.bound) return;
    container.dataset.bound = '1';
    container.addEventListener('click', e => {
      const btn = e.target.closest('button');
      if (!btn) return;
      const d = btn.dataset;
      if (d.eventTime) state.timeFilter = d.eventTime;
      else if (d.eventSeason) state.seasonFilter = d.eventSeason;
      else if (d.eventCat) state.categoryFilter = d.eventCat;
      else if (btn.id === 'events-turn-on-btn') return onFocusEventCb(null, { enableOnly: true });
      else {
        const ev = getActiveEvents().find(ev => ev.id === (d.focusEvent || d.listIcs));
        if (ev) d.listIcs ? downloadEventIcs(ev) : onFocusEventCb(ev);
        return;
      }
      renderEventsTab(container);
      scheduleRenderMarkers();
    });
  }

  /* =========================================================
     Lifecycle & Cross-Day Date Watch
     ========================================================= */
  function notify() {
    if (typeof onUpdateCb === 'function') onUpdateCb(state);
  }

  let boundaryTimer;
  let boundary = Infinity;
  function scheduleBoundary() {
    clearTimeout(boundaryTimer);
    const now = Date.now();
    boundary = Infinity;
    for (const ev of state.rawEvents) {
      if (ev.startMs > now) boundary = Math.min(boundary, ev.startMs);

    }
    // The daily rollover reschedules games farther away than one day.
    if (boundary - now <= 86400000) boundaryTimer = setTimeout(checkDateRollover, boundary - now + 1);
  }

  function checkDateRollover() {
    const today = getDetroitTodayIso();
    if (Date.now() >= boundary || (lastTodayIso && today !== lastTodayIso)) {
      lastTodayIso = today;
      layerGroup.clearLayers();
      markerMap.clear();
      scheduleBoundary();
      if (document.querySelector('.leaflet-popup .event-popup-body, .leaflet-popup .event-cluster-list')) map.closePopup();
      scheduleRenderMarkers();
      notify();
    } else if (!lastTodayIso) {
      lastTodayIso = today;
      layerGroup.clearLayers();
      markerMap.clear();
    }
  }

  let revision = 0;
  async function refresh() {
    const request = ++revision;
    checkDateRollover();
    try {
      const data = await window.UP_STORE.fetchJson('data/events.json', 8000);
      if (request !== revision) return state;
      const list = Array.isArray(data && data.events) ? data.events.map(normalizeEvent).filter(Boolean) : [];
      if (!list.length && state.rawEvents.length) throw new Error('Empty events update');
      const changed = JSON.stringify(state.rawEvents) !== JSON.stringify(list);
      if (changed) {
        layerGroup.clearLayers();
        markerMap.clear();
        state.rawEvents = list;
        scheduleBoundary();
      }
      const catSet = new Set(Array.isArray(data && data.categories) ? data.categories : []);
      list.forEach((e) => catSet.add(e.category));
      state.categories = Array.from(catSet);
      if (!catSet.has(state.categoryFilter)) state.categoryFilter = 'all';
      state.updatedAt = Date.now();
      state.status = list.length ? 'ok' : 'unavailable';
    } catch {
      if (request !== revision) return state;
      state.status = state.rawEvents.length ? 'offline' : 'unavailable';
    }
    scheduleRenderMarkers();
    notify();
    return state;
  }

  function setVisible(visible) {
    state.visible = !!visible;
    if (!map || !layerGroup) return;
    if (state.visible && !map.hasLayer(layerGroup)) layerGroup.addTo(map);
    if (!state.visible && map.hasLayer(layerGroup)) {
      map.removeLayer(layerGroup);
      layerGroup.clearLayers();
      markerMap.clear();
    }
    if (state.visible) scheduleRenderMarkers();
    notify();
  }

  function init(leafletMap, opts) {
    map = leafletMap;
    if (opts) {
      if (typeof opts.onUpdate === 'function') onUpdateCb = opts.onUpdate;
      if (typeof opts.onFocusEvent === 'function') onFocusEventCb = opts.onFocusEvent;
    }
    lastTodayIso = getDetroitTodayIso();
    state.seasonFilter = seasonForIso(lastTodayIso);
    layerGroup = L.layerGroup();
    if (state.visible) layerGroup.addTo(map);

    map.on('zoomend', scheduleRenderMarkers);
    map.on('moveend', () => { if (pendingMarkers) scheduleRenderMarkers(); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') checkDateRollover();
    });
    window.addEventListener('focus', checkDateRollover);

    if (dateCheckTimer) clearInterval(dateCheckTimer);
    dateCheckTimer = setInterval(() => {
      if (document.visibilityState === 'visible') checkDateRollover();
    }, 60 * 1000);
  }

  return {
    init,
    setVisible,
    refresh,
    renderEventsTab,
    openEventPopup,
    downloadEventIcs,
    buildIcsString,
    getActiveEvents,
    getDetroitTodayIso,
    formatEventDates,
    getState: () => state
  };
})();
