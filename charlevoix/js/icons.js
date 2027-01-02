/* Lake Charlevoix Live — Custom Inline SVG Icons (Neon Line Style, Zero Emoji/CDNs) */
window.UP_ICONS = (function () {
  const SVGS = {
    sledding:'<path d="M3 10l14 6M7 12l-2 5m10-2-2 5M2 16l13 5q5 1 6-5"/><circle cx="10" cy="5" r="2"/>',
    xc_ski:'<circle cx="15" cy="4" r="2"/><path d="M14 8l-6 5 5 2-1 4m-4-6-5 5m9-9 4 3 4-3m0 0-3 11M2 21h17l3-2"/>',
    snowmobile_trail:'<path d="M3 12h8l4-4 6 7H3zM13 6l3 2m1 7 2 4m-5 0h7l1-1"/><rect x="3" y="15" width="9" height="5" rx="2"/>',
    scenic_drive:'<path d="M2 12l5-8 5 7 4-5 6 6M4 21q12-3 7-5t3-3m0 8q8-3 3-5"/>',
    elk_viewing:'<path d="M8 11Q2 9 3 3m1 4 3-3m1 7 1-5m7 5q6-2 5-8m-1 4-3-3m-1 7-1-5M7 10l3 10h4l3-10zM11 17h2"/>',
    dark_sky:'<path d="M11 3a9 9 0 1 0 10 11A8 8 0 0 1 11 3zM18 3v6m-3-3h6"/>',
    state_park:'<path d="M12 2L3 5v7q0 6 9 10 9-4 9-10V5zM12 6l-4 8h8zM12 14v3"/>',
    preserve:'<path d="M4 18Q0 5 21 3q0 20-17 15zm-2 3L15 9"/>',
    hockey: '<path d="M20 2L11 19Q10 21 8 21H3V17H9L17 2Z"/><rect x="15" y="17" width="7" height="4" rx="1.5"/>',
    basketball: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2v20M5 5q8 7 0 14M19 5q-8 7 0 14"/>',
    // Water falling over a rock ledge
    waterfall:
      '<path d="M3 6h9v12"/><path d="M12 6c2.5 0 4 1.8 4 4v8"/><path d="M12 9.5c1.5 0 2.5 1 2.5 2.5v6"/><path d="M9 19c1.5-1 3.5-1 5 0s3.5 1 5 0"/><path d="M3 10h6"/>',
    // Wavy flowing river lines
    river:
      '<path d="M3 8c2.2-2 4.4-2 6.6 0s4.4 2 6.6 0 3.2-2 4.8-1"/><path d="M3 13c2.2-2 4.4-2 6.6 0s4.4 2 6.6 0 3.2-2 4.8-1"/><path d="M3 18c2.2-2 4.4-2 6.6 0s4.4 2 6.6 0 3.2-2 4.8-1"/>',
    // Mountain peak
    peak:
      '<path d="M3 19L9.5 6l4 7.5L16 10l5 9H3z"/><path d="M7.6 10l1.9 1.6L11.5 10"/>',
    // Lake shoreline with small waves
    lake:
      '<path d="M4 13c0-4 3.6-7 8-7s8 3 8 7c0 2.8-3 5-8 5s-8-2.2-8-5z"/><path d="M8 13.2c1-.8 2-.8 3 0s2 .8 3 0 2-.8 2 0"/>',
    // Pine tree (park / forest)
    park:
      '<path d="M12 3L6.5 10.5h3L5.5 16h13l-4-5.5h3L12 3z"/><path d="M12 16v5"/>',
    // Beach umbrella on sand / shore
    beach:
      '<path d="M4 12a8 8 0 0 1 16 0H4z"/><path d="M12 12v7"/><path d="M3 19c2.5-1.2 5.5-1.2 8 0s5.5 1.2 10 0"/>',
    // Lighthouse tower with light beam
    lighthouse:
      '<path d="M9 21l1.2-11h3.6L15 21"/><path d="M9.5 10h5"/><path d="M10.2 10V7.5L12 5l1.8 2.5V10"/><path d="M17.5 6.5l3-1"/><path d="M17.5 9l3 1"/><path d="M6.5 6.5l-3-1"/><path d="M6 21h12"/>',
    // Hiker / trail marker
    trail:
      '<circle cx="13" cy="5" r="2"/><path d="M9 21l2.5-6 3 2 1 4"/><path d="M10.5 15l1.5-5-3-1-2 3"/><path d="M12 10l4 2 2-1.5"/>',
    // Scenic viewpoint / binoculars
    scenic:
      '<circle cx="7" cy="14" r="3.5"/><circle cx="17" cy="14" r="3.5"/><path d="M10.5 13h3"/><path d="M5 11l1.5-4h3L10 10"/><path d="M19 11l-1.5-4h-3L14 10"/>',
    // Scenic road
    drive:
      '<path d="M6 20L10 4"/><path d="M18 20L14 4"/><path d="M12 7v2"/><path d="M12 12v2"/><path d="M12 17v2"/>',
    // Mining / history pickaxe
    history:
      '<path d="M5 19L15 9"/><path d="M9 5c3.5 0 7 2 9 6"/><path d="M11 7l5 5"/>',
    // Live camera
    cam:
      '<rect x="3" y="7" width="13" height="10" rx="2"/><path d="M16 10.5l5-2.5v8l-5-2.5z"/><circle cx="9.5" cy="12" r="2"/>',
    // Great Lakes ice crystal
    ice:
      '<path d="M12 2v20"/><path d="M2 12h20"/><path d="M5 5l14 14"/><path d="M19 5L5 19"/><path d="M10 4l2 2 2-2"/><path d="M10 20l2-2 2 2"/>',
    // Shipwreck / anchor
    wreck:
      '<circle cx="12" cy="5.5" r="2"/><path d="M12 7.5V20"/><path d="M8.5 10.5h7"/><path d="M5.5 15c0 3 2.9 5 6.5 5s6.5-2 6.5-5"/><path d="M4.5 16l1-1 1.5 1"/><path d="M19.5 16l-1-1-1.5 1"/>',
    // Marine vessel / freighter
    ship:
      '<path d="M3 16l2 3h14l2-3-9-3-9 3z"/><path d="M6 15V9h12v6"/><path d="M9 9V6h6v3"/>',
    // Calendar event with sparkle dot
    event:
      '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M8 3v4"/><path d="M16 3v4"/><path d="M3.5 10h17"/><path d="M12 13l.9 1.9 2.1.3-1.5 1.4.4 2.1-1.9-1-1.9 1 .4-2.1-1.5-1.4 2.1-.3z"/>',
    // Marine wind / lake flow streamlines
    windflow:
      '<path d="M3 8h11a2.5 2.5 0 1 0-2.5-2.5"/><path d="M3 12.5h15a2.5 2.5 0 1 1-2.5 2.5"/><path d="M4 17h8a2 2 0 1 1-2 2"/>',
    // Stacked layers icon
    layers:
      '<polygon points="12 3 3 8 12 13 21 8 12 3"/><polyline points="3 12.5 12 17.5 21 12.5"/><polyline points="3 17 12 22 21 17"/>',
    // Must-see star
    star:
      '<polygon points="12 3 14.8 8.7 21 9.6 16.5 14 17.6 20.2 12 17.2 6.4 20.2 7.5 14 3 9.6 9.2 8.7 12 3"/>'
  };

  function resolveKey(type) {
    const t = String(type || '').toLowerCase();
    if (Object.hasOwn(SVGS,t)) return t;
    if (t === 'overlook' || t === 'viewpoint' || t === 'arch' || t === 'rock' || t === 'sand' || t === 'cliff') return 'scenic';
    if (t === 'peak' || t === 'mountain') return 'peak';
    if (t === 'river' || t === 'rivers') return 'river';
    if (t === 'lake' || t === 'lakes') return 'lake';
    if (t === 'park' || t === 'parks' || t === 'forest') return 'park';
    if (t === 'waterfall' || t === 'waterfalls') return 'waterfall';
    if (t === 'beach' || t === 'beaches') return 'beach';
    if (t === 'lighthouse' || t === 'lighthouses') return 'lighthouse';
    if (t === 'trail' || t === 'trails') return 'trail';
    if (t === 'drive' || t === 'scenic drive') return 'drive';
    if (t === 'history') return 'history';
    if (t === 'cam' || t === 'camera' || t === 'cams') return 'cam';
    if (t === 'hockey' || t === 'basketball') return t;
    if (t === 'ice') return 'ice';
    if (t === 'preserve' || t === 'preserves') return 'preserve';
    if (t === 'wreck' || t === 'wrecks' || t === 'shipwreck') return 'wreck';
    if (t === 'ship' || t === 'vessel') return 'ship';
    if (t === 'event' || t === 'events' || t === 'calendar') return 'event';
    if (t === 'windflow' || t === 'flow' || t === 'wind') return 'windflow';
    if (t === 'layers' || t === 'layer') return 'layers';
    if (t === 'star' || t === 'mustsee') return 'star';
    return 'scenic';
  }

  const paths = {
    share:'M12 15V2m-5 5 5-5 5 5M6 10H4v11h16V10h-2',
    refresh:'M21 4v6h-6M3 20v-6h6M4 9a8.5 8.5 0 0 1 16-1M4 16a8.5 8.5 0 0 0 16-1',
    fit:'M8 3H3v5M16 3h5v5M3 16v5h5M21 16v5h-5M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
    explore:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M16.5 7.5l-3 6-6 3 3-6z',
    weather:'M7 18H5a4 4 0 0 1 0-8 6 6 0 0 1 11-1 4.5 4.5 0 1 1 2 9H7M16 4v-2m4 5 2-2M4 22q2-2 4 0t4 0 4 0 4 0',
    moon:'M20 15A10 10 0 0 1 9 3a9.5 9.5 0 1 0 11 12ZM17 3v6m3-3h-6',
    boat_launch:'M3 4h4l5 12H4m5-6 12 2-4 5H8M2 20h19',
    marina:'M15 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0M12 8v13M8 11h8M3 14q1 6 9 7 8-1 9-7M3 14l4 2m14-2-4 2',
    mushroom:'M2 13a10 10 0 0 1 20 0H2M9 13l-1 8h8l-1-8M7 10l1-1m5-2 1 1',
    ski:'M3 16 9 4l4 7 2-3 6 8H3M3 20h16l2-1M7 9l2 2 2-2',
    ice_rink:'M4 4h7v7l8 3 1 3H4zM7 17v4m9-4v4M3 21h17l2-2'
  };

  function svg(type, size) {
    const px = size || 16;
    const key = resolveKey(type);
    const body = paths[type] && Object.hasOwn(paths,type) ? '<path d="' + paths[type] + '"/>' : SVGS[key] || SVGS.scenic;
    return `<svg viewBox="0 0 24 24" width="${px}" height="${px}" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  }

  return { svg, resolveKey };
})();
