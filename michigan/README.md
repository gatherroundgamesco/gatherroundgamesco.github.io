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

- **7 Live Layers** (toggle chips at top, persisted in `localStorage`):
  1. **Aurora** (on by default): NOAA SWPC planetary Kp index + OVATION aurora model, fetched only after dark.
  2. **Weather** (on by default): Open-Meteo current conditions + next 3 hours for 8 U.P. spots.
  3. **Radar** (off by default): RainViewer last ~1 hour of precipitation frames with play/pause and scrubber.
  4. **Alerts** (on by default): NWS active alerts for Michigan U.P. counties and Lake Superior/Michigan marine zones with severity-colored outlines and cached zone shapes.
  5. **Rivers** (on by default): USGS instantaneous streamflow for major U.P. rivers (including the Escanaba, Black, Dead, Tahquamenon, Ontonagon, Sturgeon, Manistique, and Montreal), colored by 3-hour change (`rising`, `falling`, `steady`).
  6. **Lake Superior Buoys** (off by default): GLOS Seagull latest observations with dot size and pulse scaled by wave height.
  7. **Daylight** (on by default): computed in-page using NOAA solar equations (sunrise, sunset, golden hour, civil twilight, night shading, and glowing terminator line).
- **25 Curated U.P. Places**: waterfalls, lighthouses, overlooks, beaches, trails, mining history, and ghost towns — each with a blurb, fact chips (best season, best for, drive time from Ishpeming), daylight times, and an official link.
- **"Tonight in the U.P." Card**: data-driven pick prioritizing (1) aurora chance, (2) severe alert, (3) calmest Lake Superior water, (4) sunset/sunrise window, or (5) a daily featured place, with an evergreen seasonal tip keyed to the month and a **Fly there** button.

## Data Sources & Credits

- **Offline Vector Basemap (`data/up-basemap.geojson`)** — Static, keyless neon dark-mode basemap rendered beneath satellite imagery so the Upper Peninsula, Lower Peninsula tip, Great Lakes shorelines, and Michigan county lines remain visible offline and while tiles load. Public domain geometry from **U.S. Census Bureau Cartographic Boundary Files (2023, 1:500,000 counties)** and **Natural Earth (1:10m lakes and admin-1 boundaries)**.
- **Esri** — World Imagery & World Hillshade base map tiles (`server.arcgisonline.com`).
- **NOAA SWPC (Space Weather Prediction Center)** — Planetary K-index (`noaa-planetary-k-index.json`) and OVATION Aurora Forecast (`ovation_aurora_latest.json`).
- **Open-Meteo** — Free keyless weather forecasts and current conditions (`api.open-meteo.com`).
- **RainViewer** — Precipitation radar frames and tiles (`api.rainviewer.com`).
- **NWS (National Weather Service)** — Active weather & marine alerts and zone geometries (`api.weather.gov`).
- **USGS (U.S. Geological Survey)** — Instantaneous streamflow & gage height data (`waterservices.usgs.gov`).
- **GLOS (Great Lakes Observing System / Seagull)** — Lake Superior buoy & coastal observations (`seagull-api.glos.org`).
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
