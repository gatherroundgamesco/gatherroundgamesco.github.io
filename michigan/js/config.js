/* UP Live Map — Configuration, Stations, and Evergreen Seasonal Tips */
window.UP_CONFIG = {
  publicUrl: 'https://gatherroundgamesco.github.io/michigan/',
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

  // Curated Great Lakes GLOS Seagull buoys for /api/v2/obs-latest
  // Units in v2/obs-latest: wave (m), water (K), wind (m/s), airTemp (K)
  glosBuoys: [
    { id: 140, name: 'Grand Marais', lake: 'superior', lat: 46.6957, lon: -86.0038, orgId: 'SPOT-1361', params: { wave: 2287, water: 2286, wind: 2290 } },
    { id: 172, name: 'Munising', lake: 'superior', lat: 46.5703, lon: -86.5682, orgId: 'SPOT-1362', params: { wave: 3018, water: 3017, wind: 3021 } },
    { id: 632, name: 'East Superior', lake: 'superior', lat: 47.5880, lon: -86.5880, orgId: 'SPOT-31300C', ndbcId: '45213', params: { wave: 9456, water: 9904, wind: 9459 } },
    { id: 692, name: 'Crisp Point', lake: 'superior', lat: 46.7757, lon: -85.2645, orgId: 'SPOT-33251C', params: { wave: 10284, water: 10289, wind: 10293 } },
    { id: 139, name: 'Marquette', lake: 'superior', lat: 46.5983, lon: -87.3720, orgId: 'SPOT-1360', params: { wave: 2279, water: 2278, wind: 2282 } },
    { id: 633, name: 'North Lake Huron', lake: 'huron', lat: 45.3515, lon: -82.8450, orgId: 'SPOT-31302C', params: { wave: 9463, water: 9902, wind: 9466 } },
    { id: 11, name: 'Spectacle Reef', lake: 'huron', lat: 45.7730, lon: -84.1370, orgId: 'GLOS-11', params: { airTemp: 13 } }
  ],

  // NWS coastal shore stations (active year-round, filling winter & northern Lake Michigan gaps)
  coastalStations: [
    { id: 'MCGM4', name: 'Marquette C.G.', lake: 'superior', lat: 46.5500, lon: -87.3800, ndbcId: 'MCGM4' },
    { id: 'KP53', name: 'Munising Lakeshore', lake: 'superior', lat: 46.4100, lon: -86.6500 },
    { id: 'PNLM4', name: 'Port Inland', lake: 'michigan', lat: 45.9680, lon: -85.8690, ndbcId: 'PNLM4' },
    { id: 'NABM4', name: 'Naubinway', lake: 'michigan', lat: 46.0880, lon: -85.4480, ndbcId: 'NABM4' },
    { id: 'MACM4', name: 'Mackinaw City', lake: 'huron', lat: 45.7800, lon: -84.7300, ndbcId: 'MACM4' }
  ],

  // Fixed NWS marine gridpoints & nearshore forecast offices per Great Lake (no /points lookup)
  // gridCell lists Leaflet [lat, lon] corners from each fixed NWS gridUrl polygon.
  marineLakes: {
    superior: {
      id: 'superior',
      label: 'Superior',
      fullName: 'Lake Superior',
      zonePrefix: 'LSZ',
      gridLocation: '46.63°N 87.35°W',
      gridUrl: 'https://api.weather.gov/gridpoints/MQT/154,75',
      gridCell: [[46.6306, -87.3536], [46.6516, -87.3519], [46.6528, -87.3826], [46.6317, -87.3843]],
      nshOffice: 'MQT',
      center: [46.9, -86.8],
      zoom: 7
    },
    michigan: {
      id: 'michigan',
      label: 'Michigan',
      fullName: 'Northern Lake Michigan',
      zonePrefix: 'LMZ',
      gridLocation: '45.93°N 85.85°W',
      gridUrl: 'https://api.weather.gov/gridpoints/APX/17,101',
      gridCell: [[45.9296, -85.8509], [45.9508, -85.8488], [45.9522, -85.8793], [45.931, -85.8813]],
      nshOffice: 'APX',
      center: [45.85, -86.1],
      zoom: 8
    },
    huron: {
      id: 'huron',
      label: 'Huron',
      fullName: 'Northern Lake Huron & Straits',
      zonePrefix: 'LHZ',
      gridLocation: '45.84°N 84.09°W',
      gridUrl: 'https://api.weather.gov/gridpoints/DTX/17,194',
      gridCell: [[45.8386, -84.0861], [45.8597, -84.0836], [45.8614, -84.114], [45.8403, -84.1164]],
      nshOffice: 'APX',
      center: [45.85, -84.2],
      zoom: 8
    }
  },

  // Verified CHS IWLS Canadian water-level gauges near Sault Ste. Marie (supplement while NOAA CO-OPS is offline)
  canadaWaterLevels: [
    { id: '5cebf1e43d0f4a073c4bc385', code: '10920', name: 'Gros Cap (Whitefish Bay)', lake: 'superior', lat: 46.5291, lon: -84.5863, igldOffsetM: 183.2 },
    { id: '5cebf1e43d0f4a073c4bc387', code: '10980', name: 'Sault Ste. Marie (Above Locks)', lake: 'superior', lat: 46.5123, lon: -84.3672 }
  ],

  // External NOAA CO-OPS US water-level station pages (live API skipped due to verified HTTP 504 outage)
  noaaWaterLevelLinks: [
    { id: '9099018', name: 'Marquette C.G.', lake: 'superior', url: 'https://tidesandcurrents.noaa.gov/stationhome.html?id=9099018' },
    { id: '9076070', name: 'Sault Ste. Marie (SW Pier)', lake: 'superior', url: 'https://tidesandcurrents.noaa.gov/stationhome.html?id=9076070' },
    { id: '9087096', name: 'Port Inland', lake: 'michigan', url: 'https://tidesandcurrents.noaa.gov/stationhome.html?id=9087096' },
    { id: '9075080', name: 'Mackinaw City', lake: 'huron', url: 'https://tidesandcurrents.noaa.gov/stationhome.html?id=9075080' }
  ],

  // External vessel tracking & Soo Locks links (link-only per MARITIME.md)
  vesselLinks: [
    { label: 'BoatNerd Vessel Map', url: 'https://ais.boatnerd.com/passage' },
    { label: 'BoatNerd Passages', url: 'https://www.boatnerd.com/vessel-passage/' },
    { label: 'LCA Soo Locks', url: 'https://lcaships.com/programs/infrastructure/soo-locks/' },
    { label: 'MarineTraffic', url: 'https://www.marinetraffic.com/' }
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
  // Great Lakes marine zones surrounding the U.P. (includes LSZ321 Whitefish Bay & LSZ322 St. Marys River)
  upMarineZones: [
    // Lake Superior (central & eastern, Keweenaw, Whitefish Bay, St. Marys River)
    'LSZ162', 'LSZ240', 'LSZ241', 'LSZ242', 'LSZ243', 'LSZ244', 'LSZ245',
    'LSZ246', 'LSZ247', 'LSZ248', 'LSZ249', 'LSZ250', 'LSZ251',
    'LSZ261', 'LSZ262', 'LSZ263', 'LSZ264', 'LSZ265', 'LSZ266', 'LSZ267',
    'LSZ321', 'LSZ322',
    // Northern Lake Michigan & Green Bay
    'LMZ221', 'LMZ248', 'LMZ250', 'LMZ261', 'LMZ323', 'LMZ341', 'LMZ342', 'LMZ344',
    // St. Marys River & Northern Lake Huron / Straits
    'LHZ345', 'LHZ346', 'LHZ347'
  ]
};
