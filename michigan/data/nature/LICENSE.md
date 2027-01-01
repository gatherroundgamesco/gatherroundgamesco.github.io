# Nature Data License & Attribution

The static GeoJSON datasets in this directory (`data/nature/*.geojson`) are generated at build time from two open public sources:

## 1. OpenStreetMap Data
- **Attribution:** `© OpenStreetMap contributors`
- **License:** Open Database License (**ODbL 1.0**) — [https://www.openstreetmap.org/copyright](https://www.openstreetmap.org/copyright)
- Data fetched via the Overpass API and clipped to Michigan's 15 Upper Peninsula county boundaries.

## 2. Michigan Department of Natural Resources (DNR) Open Data
- **Attribution:** Michigan Department of Natural Resources (DNR) Open Data
- **Sources:**
  - State Parks (`services3.arcgis.com/Jdnp1TjADvSDxMAX/arcgis/rest/services/State_Parks/FeatureServer/2`)
  - DNR Trails Open Data (`gisagodnr.state.mi.us/arcgis/rest/services/DNR/DNRTrailsOPENDATA/FeatureServer/2` & `/3`)
  - DNR Recreation Search Points (`services3.arcgis.com/Jdnp1TjADvSDxMAX/arcgis/rest/services/DNRRecreationSearchPointsOPENDATA/FeatureServer/0`)
  - DNR Developed Boating Access Sites (`services3.arcgis.com/Jdnp1TjADvSDxMAX/arcgis/rest/services/DNR_State_Sponsored_Developed_Boating_Access_Sites_Public_View/FeatureServer/0`)
- Provided as public open data by the State of Michigan.

No runtime API calls are made to Overpass or ArcGIS from the browser. Regenerate locally with:

```bash
python3 scripts/build-nature-data.py --refresh
```
