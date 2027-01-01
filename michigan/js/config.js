/* UP Live Map — Configuration, Stations, and Evergreen Seasonal Tips */
window.UP_CONFIG = {
  // Whole U.P. bounds (Ironwood west through Sault Ste. Marie east, Menominee south to Keweenaw north)
  upBounds: [
    [45.18, -90.42],
    [47.62, -84.18]
  ],
  center: [46.52, -87.38],
  zoom: 7,
  minZoom: 5,
  maxZoom: 17,
  refreshIntervalMs: 10 * 60 * 1000, // At most every 10 minutes while visible
  cachePrefix: 'up-live-map:v3:',
  refPoint: { name: 'Marquette', lat: 46.5436, lon: -87.3954 },

  // Esri World Imagery + World Hillshade + optional Reference Labels/Roads (no API key)
  tiles: {
    imagery: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    hillshade: 'https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}',
    labels: 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
    roads: 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics, USGS, GIS User Community | <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">&copy; OpenStreetMap contributors</a> · MI DNR'
  },

  // 8 U.P. Weather spots queried in a single batched Open-Meteo call
  // Uses readable shortName for compact pins (no cryptic airport codes)
  weatherSpots: [
    { id: 'marquette', name: 'Marquette', shortName: 'Marquette', lat: 46.5436, lon: -87.3954, tz: 'America/Detroit', offsetPx: [28, -26] },
    { id: 'ishpeming', name: 'Ishpeming', shortName: 'Ishp.', lat: 46.4885, lon: -87.6676, tz: 'America/Detroit', offsetPx: [-44, 24] },
    { id: 'munising', name: 'Munising', shortName: 'Munising', lat: 46.4111, lon: -86.6476, tz: 'America/Detroit', offsetPx: [22, 26] },
    { id: 'houghton', name: 'Houghton', shortName: 'Houghton', lat: 47.1211, lon: -88.5694, tz: 'America/Detroit', offsetPx: [-32, 12] },
    { id: 'copper-harbor', name: 'Copper Harbor', shortName: 'Copper H.', lat: 47.4685, lon: -87.8904, tz: 'America/Detroit', offsetPx: [26, -22] },
    { id: 'escanaba', name: 'Escanaba', shortName: 'Escanaba', lat: 45.7453, lon: -87.0646, tz: 'America/Detroit', offsetPx: [0, 18] },
    { id: 'sault', name: 'Sault Ste. Marie', shortName: 'Soo', lat: 46.4953, lon: -84.3453, tz: 'America/Detroit', offsetPx: [-12, -20] },
    { id: 'ironwood', name: 'Ironwood', shortName: 'Ironwood', lat: 46.4547, lon: -90.1710, tz: 'America/Menominee', offsetPx: [12, 20] }
  ],

  // Key active U.P. USGS streamgage site IDs (removed dead sites 04042500, 04043200, 04029990, 04044724)
  usgsSites: [
    '04059000', // Escanaba River at Cornell, MI
    '04058100', // Middle Branch Escanaba River near Princeton, MI
    '04057800', // Middle Branch Escanaba River at Humboldt, MI
    '04044003', // Dead River at Marquette, MI
    '04031000', // Black River near Bessemer, MI
    '04040000', // Ontonagon River near Rockland, MI
    '04041500', // Sturgeon River near Alston, MI
    '04045500', // Tahquamenon River near Paradise, MI
    '04056500', // Manistique River near Manistique, MI
    '04067500'  // Menominee River near McAllister, WI/MI
  ],

  // Curated active Lake Superior GLOS Seagull buoys for /api/v2/obs-latest
  // Removed unused empty datasets (136, 65, 64, 66). Units in v2/obs-latest: wave (m), water (K), wind (m/s)
  glosBuoys: [
    { id: 140, name: 'Grand Marais', lat: 46.6957, lon: -86.0038, orgId: 'SPOT-1361', params: { wave: 2287, water: 2286, wind: 2290 } },
    { id: 172, name: 'Munising', lat: 46.5703, lon: -86.5682, orgId: 'SPOT-1362', params: { wave: 3018, water: 3017, wind: 3021 } },
    { id: 632, name: 'East Superior', lat: 47.5880, lon: -86.5880, orgId: 'SPOT-31300C', params: { wave: 9456, water: 9904, wind: 9459 } },
    { id: 692, name: 'Crisp Point', lat: 46.7757, lon: -85.2645, orgId: 'SPOT-33251C', params: { wave: 10284, water: 10289, wind: 10293 } },
    { id: 139, name: 'Marquette', lat: 46.5983, lon: -87.3720, orgId: 'SPOT-1360', params: { wave: 2279, water: 2278, wind: 2282 } }
  ],

  // Evergreen seasonal tips keyed to month (0 = Jan .. 11 = Dec)
  seasonalTips: [
    'January: Bundle up for ice formations at waterfalls and dramatic lake-effect steam rising off Lake Superior.',
    'February: Peak ice-cave and snowshoe season—check ice conditions from shore and pack traction cleats.',
    'March: Late-winter sun lingers past 7 PM; watch south-facing sandstone bluffs for early meltwater icicles.',
    'April: Spring runoff swells U.P. waterfalls toward their roaring peak—muddy trails call for waterproof boots.',
    'May: Returning warblers, crisp Lake Superior visibility, and thawing forest roads open up quieter trailheads.',
    'June: Longest evenings of the year with twilight glowing past 10 PM—ideal for late lighthouse walks.',
    'July: Prime calm-water window for paddling near Pictured Rocks and sunset dips along sandy bays.',
    'August: Warmest Lake Superior surface temps of the year plus Perseid dark-sky nights along the north shore.',
    'September: Early hardwoods turn gold inland, crowds thin, and crisp nights sharpen aurora viewing.',
    'October: Peak fall color sweeps from the Keweenaw south—pair ridge overlooks with stormy Superior surf.',
    'November: Big-wave "Gales of November" season on Lake Superior; enjoy dramatic breakers from high overlooks.',
    'December: Earliest sunsets make golden hour arrive mid-afternoon, with long dark skies for stargazing.'
  ],

  // All U.P. NWS land county UGC codes (MIZ) and FIPS/SAME codes (MIC)
  upCountyCodes: [
    '026003', '026013', '026033', '026041', '026043',
    '026053', '026061', '026071', '026083', '026095',
    '026097', '026103', '026109', '026131', '026153',
    'MIC003', 'MIC013', 'MIC033', 'MIC041', 'MIC043',
    'MIC053', 'MIC061', 'MIC071', 'MIC083', 'MIC095',
    'MIC097', 'MIC103', 'MIC109', 'MIC131', 'MIC153'
  ],
  upForecastZones: [
    'MIZ001', 'MIZ002', 'MIZ003', 'MIZ004', 'MIZ005', 'MIZ006', 'MIZ007',
    'MIZ009', 'MIZ010', 'MIZ011', 'MIZ012', 'MIZ013', 'MIZ014', 'MIZ015',
    'MIZ084', 'MIZ085', 'MIZ086', 'MIZ087', 'MIZ088', 'MIZ095', 'MIZ096', 'MIZ097', 'MIZ098'
  ],
  // Great Lakes marine zones surrounding the U.P.
  upMarineZones: [
    // Lake Superior (central & eastern, Keweenaw, Whitefish Bay)
    'LSZ162', 'LSZ240', 'LSZ241', 'LSZ242', 'LSZ243', 'LSZ244', 'LSZ245',
    'LSZ246', 'LSZ247', 'LSZ248', 'LSZ249', 'LSZ250', 'LSZ251',
    'LSZ261', 'LSZ262', 'LSZ263', 'LSZ264', 'LSZ265', 'LSZ266', 'LSZ267',
    // Northern Lake Michigan & Green Bay
    'LMZ221', 'LMZ248', 'LMZ250', 'LMZ261', 'LMZ323', 'LMZ341', 'LMZ342', 'LMZ344',
    // St. Marys River & Northern Lake Huron / Straits
    'LHZ345', 'LHZ346', 'LHZ347'
  ]
};
