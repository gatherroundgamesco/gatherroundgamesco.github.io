# UP Live Map

An interactive, night-mode mission-control map of **Michigan's Upper Peninsula** built for iPhone, iPad, and desktop browsers.

- **Static site only**: plain HTML, CSS, and JavaScript with self-hosted **Leaflet 1.9.4** (no CDN, no build step, no frameworks, no accounts, no API keys).
- **Mobile-first**: full-screen map with a draggable bottom sheet (`peek`, `half`, `full`), automatically switching to a docked side panel on iPad landscape and desktop.
- **Resilient & respectful**: layer toggle state and NWS zone polygons are cached in `localStorage`. Each feed degrades independently if offline, refreshes only when visible (on open, tab return, manual Refresh, or every 10 minutes max), and respects `prefers-reduced-motion`.

## Run Locally

```bash
cd up-live-map
python3 -m http.server 8000
```

Then open `http://localhost:8000` in your browser.

## Deploy to GitHub Pages

1. Push the contents of this folder to a GitHub repository (the included `.nojekyll` file ensures clean static serving).
2. In repository **Settings → Pages**, set **Source** to deploy from your branch root (`/`).

## Features

- **11 main layers** accessible from the top bar and grouped Layers sheet:
  1. **Aurora** (on by default): NOAA SWPC planetary Kp index + OVATION aurora model, fetched only after dark.
  2. **Weather** (on by default): Open-Meteo current conditions + next 3 hours for 8 U.P. spots.
  3. **Radar** (off by default): RainViewer last ~1 hour of precipitation frames with play/pause and scrubber.
  4. **Alerts** (on by default): NWS active alerts for Michigan U.P. counties and Superior, Michigan and Huron marine zones with severity-colored outlines and cached zone shapes.
  5. **Rivers** (on by default): USGS instantaneous streamflow for major U.P. rivers (including the Escanaba, Black, Dead, Tahquamenon, Ontonagon, Sturgeon, Manistique, and Montreal), colored by 3-hour change (`rising`, `falling`, `steady`).
  6. **Buoys** (off by default) combines GLOS observations with NWS coastal readings. Fresh measured waves drive marker size and ripples.
  7. **Daylight** (on by default): computed in-page using NOAA solar equations (sunrise, sunset, golden hour, civil twilight, night shading, and glowing terminator line).
  8. **Labels** shows road and place labels by default.
  9. **Cams** opens the separate camera overlay, off by default.
  10. **Events** displays the local [2027 calendar](data/events-sources.md). Use Sports for college games or Hockey for the ice hockey schedule. Timed games stay through their estimated end. Other dated events stay through their final day in Detroit. Only confirmed dates have calendar downloads. In Layers → Explore, Rinks shows local ice arenas and links to upcoming home games.
  11. **Lake flow** in Marine uses nearby weather and coastal wind estimates. The animation is illustrative and cannot predict water currents. It defaults off and requires wind data and normal motion settings.
- **Water** shows NWS point forecasts, nearshore text, warning and beach status, Canadian Hydrographic Service IWLS readings and links to US gauges and vessel information. Layers groups USNIC ice, preserves, wrecks and lighthouses under Marine. Ice charts and historical positions are unsuitable for navigation or assessing ice safety.
- **25 Curated U.P. Places**: waterfalls, lighthouses, overlooks, beaches, trails, mining history, and ghost towns — each with a blurb, fact chips (best season, best for, drive time from Ishpeming), daylight times, and an official link.
- **"Tonight in the U.P." Card**: data-driven pick prioritizing (1) severe alert, (2) aurora chance, (3) calmest reporting buoy, (4) sunset/sunrise window, or (5) a daily featured place, with an evergreen seasonal tip keyed to the month and a **Fly there** button.

## Data Sources & Credits

- **Offline Vector Basemap (`data/up-basemap.geojson`)** — Static, keyless neon dark-mode basemap rendered beneath satellite imagery so the Upper Peninsula, Lower Peninsula tip, Great Lakes shorelines, and Michigan county lines remain visible offline and while tiles load. Public domain geometry from **U.S. Census Bureau Cartographic Boundary Files (2023, 1:500,000 counties)** and **Natural Earth (1:10m lakes and admin-1 boundaries)**.
- **Esri** — World Imagery & World Hillshade base map tiles (`server.arcgisonline.com`).
- **NOAA SWPC (Space Weather Prediction Center)** — Planetary K-index (`noaa-planetary-k-index.json`) and OVATION Aurora Forecast (`ovation_aurora_latest.json`).
- **Open-Meteo** — Free keyless weather forecasts and current conditions (`api.open-meteo.com`).
- **RainViewer** — Precipitation radar frames and tiles (`api.rainviewer.com`).
- **NWS (National Weather Service)** — Active weather & marine alerts and zone geometries (`api.weather.gov`).
- **USGS (U.S. Geological Survey)** — Instantaneous streamflow & gage height data (`waterservices.usgs.gov`).
- **GLOS (Great Lakes Observing System / Seagull)** — Superior and Huron buoy observations (`seagull-api.glos.org`).
- **Leaflet 1.9.4** — Open-source JavaScript library for interactive maps (`vendor/leaflet/`, self-hosted).

## Natural Features Data (Static Build-Time Pipeline)

UP Live Map includes pre-built, simplified static GeoJSON layers under `data/nature/` covering waterfalls, river courses, trails, inland lakes, parks & reserves, scenic points & drives, beaches, and lighthouses across Michigan's 15 Upper Peninsula counties.

- **No runtime API calls**: the browser loads only local relative files under `data/nature/` (lazily by layer and zoom). Overpass and ArcGIS are never called from the browser.
- **Data credits & license**:
  - **OpenStreetMap** — `&copy; OpenStreetMap contributors`, licensed under **ODbL 1.0** ([openstreetmap.org/copyright](https://www.openstreetmap.org/copyright)).
  - **Michigan DNR Open Data** — State Parks, DNR Trails (hiking & biking), Recreation Search Points, and Developed Boating Access Sites.
  - See [data/nature/LICENSE.md](data/nature/LICENSE.md) and [data/nature/manifest.json](data/nature/manifest.json) for full source dates, counts, and file sizes.

### Regenerate Nature Data

Build-only dependency: `shapely` (`pip install shapely`).

```bash
python3 scripts/build-nature-data.py --refresh
```

Raw downloads are cached in `../.nature_cache/` (outside the published site), and outputs are written atomically into `data/nature/`.

## Photos, Live Cams & NASA Earth Layers

- **Bundled Wikimedia Commons Photos (`data/photos.json`, `data/photos/*.webp`)** — All 25 curated places plus selected waterfalls, lakes, and scenic points include bundled WebP photos matched strictly by exact feature ID. Each photo displays its required author/license credit linking to the Wikimedia Commons file page.
- **Cams** uses 113 public links from `data/cams.json` (59 live video, 54 still images). The map never loads camera media. Markers group only cameras. Places show links only for direct ID matches.
- **NASA EOSDIS GIBS Earth Layers (`data/gibs-layers.json`)** — Five mutually exclusive satellite layers under **Layers → Sky** (all off by default): True color (daily), Snow cover, Lake surface temperature, Fire detections (WMS), and Night lights (2016 composite). Tiles load directly from `gibs.earthdata.nasa.gov`.
- **City Weather +12h / +24h Rows** — Tapping any city weather label lazily fetches NWS `points` + `forecastHourly` (`api.weather.gov`) and appends `+12 hours` and `+24 hours` rows (cached 1 hour in `localStorage`, rejecting stale/mismatched periods).
- **River data notes** — The two adjacent Escanaba River sections are merged into one `MultiLineString` entry (`rv-escanaba-river-1`, `51.9 mi`) without inventing a connector line. The **Menominee River** (MI/WI border) currently includes 9 short U.P.-clipped OpenStreetMap segments totaling ~6.1 mi because no fuller course is present in the bundled local source data.


### NASA dates

Daily imagery opens on yesterday UTC. If all tiles fail online, the map tries up to five earlier days, then an older bundled date once if available. Manual choices through today UTC stay selected. Night lights stays on the 2016 composite. No metadata download or release is needed to advance the date.

### Optional bundled fallback check

From the site directory run `python3 -B scripts/check-gibs-dates.py`. The release check fails for missing, future or more than three days old daily fallback dates (UTC). The 2016 night lights composite is static. A passing age check does not guarantee tile availability.

For a refresh, save the EPSG:3857 best WMTS capabilities XML referenced in `data/gibs-layers.json` outside the site. Run `python3 -B scripts/check-gibs-dates.py --capabilities ../.build-cache/WMTSCapabilities.xml` to compare Time defaults by layer ID. Review differences and repeat with `--update` to write all validated defaults together. Keep historical tile test fields unchanged. The browser never downloads capabilities.
