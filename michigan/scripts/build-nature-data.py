#!/usr/bin/env python3
"""
Build-time data pipeline for UP Live Map natural features.

Fetches OpenStreetMap data via Overpass API (with public mirror fallback)
and Michigan DNR ArcGIS open data, clips everything to the 15-county
Michigan Upper Peninsula boundary, deduplicates against curated places,
computes accurate pre-simplification lengths/areas, simplifies geometries,
and writes budget-friendly static GeoJSON files into data/nature/.

Usage:
    python3 scripts/build-nature-data.py [--refresh]

Build-only dependency:
    pip install shapely
"""

from __future__ import annotations

import datetime as dt
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from shapely.geometry import (
    GeometryCollection,
    LineString,
    MultiLineString,
    MultiPoint,
    MultiPolygon,
    Point,
    Polygon,
    mapping,
    shape,
)
from shapely.ops import linemerge, unary_union
from shapely.strtree import STRtree
from shapely.validation import make_valid

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "data" / "nature"
CACHE_DIR = ROOT.parent / ".nature_cache"
PLACES_JS = ROOT / "js" / "places.js"

USER_AGENT = "UPLiveMapDataBuilder/1.0 (https://github.com/up-live-map; static GeoJSON builder)"
BBOX = "45.18,-90.42,47.62,-84.18"
UP_FIPS = (
    "26003|26013|26033|26041|26043|26053|26061|26071|"
    "26083|26095|26097|26103|26109|26131|26153"
)
UP_COUNTIES = (
    "Alger", "Baraga", "Chippewa", "Delta", "Dickinson",
    "Gogebic", "Houghton", "Iron", "Keweenaw", "Luce",
    "Mackinac", "Marquette", "Menominee", "Ontonagon", "Schoolcraft"
)
UP_AREA_CLAUSE = (
    f'area["boundary"="administrative"]["admin_level"="6"]'
    f'["nist:fips_code"~"^({UP_FIPS})$"]->.up;'
)

OVERPASS_ENDPOINTS = [
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass-api.de/api/interpreter",
]

DNR_SERVICES = {
    "state_parks": "https://services3.arcgis.com/Jdnp1TjADvSDxMAX/arcgis/rest/services/State_Parks/FeatureServer/2",
    "hiking_trails": "https://gisagodnr.state.mi.us/arcgis/rest/services/DNR/DNRTrailsOPENDATA/FeatureServer/2",
    "biking_trails": "https://gisagodnr.state.mi.us/arcgis/rest/services/DNR/DNRTrailsOPENDATA/FeatureServer/3",
    "rec_links": "https://services3.arcgis.com/Jdnp1TjADvSDxMAX/arcgis/rest/services/DNRRecreationSearchPointsOPENDATA/FeatureServer/0",
    "boating_access": "https://services3.arcgis.com/Jdnp1TjADvSDxMAX/arcgis/rest/services/DNR_State_Sponsored_Developed_Boating_Access_Sites_Public_View/FeatureServer/0",
}

GREAT_LAKES_EXCLUDE = {
    "lake superior", "lake michigan", "lake huron", "lake erie",
    "lake ontario", "lake st. clair", "lake saint clair", "georgian bay",
    "whitefish bay", "green bay", "keweenaw bay", "st. marys river",
    "straits of mackinac",
}

FORCED_OVERVIEW_LAKES = {
    "lake gogebic", "lake michigamme", "manistique lake", "indian lake",
}

MUST_SEE_CURATED_IDS = {
    "pictured-rocks", "miners-castle", "sugarloaf-mountain",
    "brockway-mountain", "lake-of-the-clouds", "grand-island",
    "copper-harbor", "presque-isle-park", "black-rocks",
}

MUST_SEE_SCENIC_NAMES = {
    "pictured rocks", "miners castle", "grand sable dunes",
    "grand sable lake overlook", "brockway mountain", "sugarloaf mountain",
    "hogback mountain", "mount arvon", "lake of the clouds",
    "chapel rock", "arch rock", "sugar loaf rock", "canyon falls overlook",
    "castle rock", "kitch-iti-kipi overlook", "mount baldy",
    "mount bohemia", "bare bluff", "thomas rock", "mt. horace greeley",
    "mount horace greeley",
}

MAX_FILE_BYTES = 490_000  # Keep comfortably under 500 KB uncompressed
FORCE_REFRESH = "--refresh" in sys.argv
META_USED_MIRRORS: List[str] = []


# ============================================================
# Utility & Geometry Math
# ============================================================

def log(msg: str) -> None:
    print(f"[build-nature] {msg}", flush=True)


def norm_name(s: str) -> str:
    s = (s or "").lower().strip()
    s = re.sub(r"[^a-z0-9\s]", " ", s)
    s = re.sub(r"\s+", " ", s)
    return s.strip()


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(min(1.0, a)))


def line_length_miles(geom) -> float:
    """Accurate great-circle length in miles for LineString/MultiLineString."""
    if geom is None or geom.is_empty:
        return 0.0
    total_m = 0.0
    if isinstance(geom, LineString):
        coords = list(geom.coords)
        for i in range(len(coords) - 1):
            total_m += haversine_m(coords[i][1], coords[i][0], coords[i + 1][1], coords[i + 1][0])
    elif isinstance(geom, (MultiLineString, GeometryCollection)):
        for part in geom.geoms:
            if isinstance(part, (LineString, MultiLineString)):
                total_m += line_length_miles(part) * 1609.344
    return total_m / 1609.344


def poly_area_km2(geom) -> float:
    """Approximate area in km² using local equirectangular projection (subtracts holes/islands)."""
    if geom is None or geom.is_empty:
        return 0.0

    def ring_area_m2(ring) -> float:
        coords = list(ring.coords)
        if len(coords) < 3:
            return 0.0
        lat0 = sum(c[1] for c in coords) / len(coords)
        kx = 111320.0 * math.cos(math.radians(lat0))
        ky = 110574.0
        s = 0.0
        for i in range(len(coords) - 1):
            x1, y1 = coords[i][0] * kx, coords[i][1] * ky
            x2, y2 = coords[i + 1][0] * kx, coords[i + 1][1] * ky
            s += x1 * y2 - x2 * y1
        return abs(s) / 2.0

    area_m2 = 0.0
    if isinstance(geom, Polygon):
        area_m2 += ring_area_m2(geom.exterior)
        for hole in geom.interiors:
            area_m2 -= ring_area_m2(hole)
    elif isinstance(geom, (MultiPolygon, GeometryCollection)):
        for part in geom.geoms:
            if isinstance(part, Polygon):
                area_m2 += poly_area_km2(part) * 1_000_000.0
    return max(0.0, area_m2 / 1_000_000.0)


def round_coords(obj: Any, decimals: int = 5) -> Any:
    if isinstance(obj, list):
        if len(obj) >= 2 and isinstance(obj[0], (int, float)) and isinstance(obj[1], (int, float)):
            return [round(float(obj[0]), decimals), round(float(obj[1]), decimals)]
        return [round_coords(x, decimals) for x in obj]
    if isinstance(obj, dict):
        return {k: round_coords(v, decimals) for k, v in obj.items()}
    return obj


def clean_access(tags: Dict[str, Any]) -> Optional[str]:
    acc = str(tags.get("access") or "").strip().lower()
    if acc in ("private", "no"):
        return "__EXCLUDE__"
    if acc in ("yes", "permissive", "public", "customers"):
        return acc
    return None


def safe_url(raw: Any) -> Optional[str]:
    s = str(raw or "").strip()
    if s.startswith("https://") or s.startswith("http://"):
        return s
    return None


def extract_elevation_ft(tags: Dict[str, Any]) -> Optional[int]:
    raw = str(tags.get("ele") or "").strip()
    if not raw:
        return None
    m = re.match(r"^(-?\d+(?:\.\d+)?)\s*(ft|feet|'|m)?", raw, re.I)
    if not m:
        return None
    val = float(m.group(1))
    unit = (m.group(2) or "m").lower()
    if unit in ("ft", "feet", "'"):
        return round(val)
    return round(val * 3.28084)


def extract_height_ft(tags: Dict[str, Any]) -> Optional[int]:
    raw = str(tags.get("height") or tags.get("waterfall:height") or "").strip()
    if not raw:
        return None
    m = re.match(r"^(\d+(?:\.\d+)?)\s*(ft|feet|'|m)?", raw, re.I)
    if not m:
        return None
    val = float(m.group(1))
    unit = (m.group(2) or "m").lower()
    if unit in ("ft", "feet", "'"):
        return round(val)
    return round(val * 3.28084)


def write_geojson_atomic(path: Path, features: List[Dict[str, Any]], simplify_tol: float = 0.0, decimals: int = 5) -> int:
    """Writes GeoJSON atomically, returning final byte size."""
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    processed = []
    for feat in features:
        g = feat.get("geometry")
        if g is None:
            continue
        if simplify_tol > 0 and g.get("type") in ("LineString", "MultiLineString", "Polygon", "MultiPolygon"):
            sg = shape(g)
            sg = sg.simplify(simplify_tol, preserve_topology=True)
            if sg.is_empty:
                continue
            if g["type"] in ("Polygon", "MultiPolygon"):
                sg = make_valid(sg)
            g = mapping(sg)
        g = round_coords(g, decimals)
        processed.append({
            "type": "Feature",
            "properties": feat["properties"],
            "geometry": g,
        })

    fc = {"type": "FeatureCollection", "features": processed}
    raw = json.dumps(fc, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    tmp = path.with_suffix(".geojson.tmp")
    tmp.write_bytes(raw)
    os.replace(tmp, path)
    return len(raw)


def region_of_lon(lon: float) -> str:
    if lon < -88.2:
        return "west"
    if lon < -86.2:
        return "central"
    return "east"


# ============================================================
# HTTP Fetchers with Cache, Retries, & Mirror Fallback
# ============================================================

DEAD_ENDPOINTS = set()


def fetch_overpass(cache_key: str, query: str, timeout_s: int = 180) -> Dict[str, Any]:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cache_path = CACHE_DIR / f"osm_{cache_key}.json"
    if cache_path.exists() and not FORCE_REFRESH:
        log(f"cache hit: {cache_key}")
        return json.loads(cache_path.read_text("utf-8"))

    last_err = None
    data_bytes = urllib.parse.urlencode({"data": query}).encode("utf-8")

    for endpoint in OVERPASS_ENDPOINTS:
        if endpoint in DEAD_ENDPOINTS:
            continue
        for attempt in range(3):
            try:
                log(f"overpass [{cache_key}] -> {endpoint} (attempt {attempt + 1})")
                req = urllib.request.Request(
                    endpoint,
                    data=data_bytes,
                    headers={
                        "User-Agent": USER_AGENT,
                        "Content-Type": "application/x-www-form-urlencoded",
                    },
                )
                with urllib.request.urlopen(req, timeout=timeout_s) as resp:
                    if resp.status != 200:
                        raise RuntimeError(f"HTTP {resp.status}")
                    body = resp.read().decode("utf-8")
                obj = json.loads(body)
                if "remark" in obj and ("error" in str(obj["remark"]).lower() or "timed out" in str(obj["remark"]).lower() or "out of memory" in str(obj["remark"]).lower()):
                    raise RuntimeError(f"Overpass remark error: {obj['remark']}")
                if "elements" not in obj:
                    raise RuntimeError("Missing elements in Overpass response")
                cache_path.write_text(json.dumps(obj), "utf-8")
                if endpoint not in META_USED_MIRRORS:
                    META_USED_MIRRORS.append(endpoint)
                time.sleep(1.5)  # courteous pacing between sequential requests
                return obj
            except Exception as e:
                last_err = e
                if "Network is unreachable" in str(e) or "Errno 101" in str(e):
                    log(f"  marking {endpoint} unreachable for this run")
                    DEAD_ENDPOINTS.add(endpoint)
                    break
                wait = 3 * (2 ** attempt)
                log(f"  retryable error on {endpoint}: {e} (backoff {wait}s)")
                time.sleep(wait)

    raise RuntimeError(f"All Overpass endpoints failed for {cache_key}: {last_err}")


def fetch_arcgis_geojson(cache_key: str, service_url: str, where: str, out_fields: str = "*") -> List[Dict[str, Any]]:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cache_path = CACHE_DIR / f"dnr_{cache_key}.json"
    if cache_path.exists() and not FORCE_REFRESH:
        log(f"cache hit: dnr_{cache_key}")
        return json.loads(cache_path.read_text("utf-8"))

    all_features: List[Dict[str, Any]] = []
    offset = 0
    page_size = 1000
    while True:
        params = urllib.parse.urlencode({
            "where": where,
            "outFields": out_fields,
            "outSR": "4326",
            "f": "geojson",
            "resultOffset": str(offset),
            "resultRecordCount": str(page_size),
        })
        url = f"{service_url}/query?{params}"
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        try:
            with urllib.request.urlopen(req, timeout=45) as resp:
                data = json.loads(resp.read().decode("utf-8"))
        except Exception as e:
            log(f"  DNR fetch error [{cache_key}] offset={offset}: {e}")
            break
        feats = data.get("features") or []
        all_features.extend(feats)
        if len(feats) < page_size:
            break
        offset += page_size
        time.sleep(0.4)

    cache_path.write_text(json.dumps(all_features), "utf-8")
    log(f"fetched DNR [{cache_key}]: {len(all_features)} features")
    return all_features


# ============================================================
# OSM Element -> Shapely Converters
# ============================================================

def build_ring_from_ways(way_coords: List[List[Tuple[float, float]]]) -> List[Polygon]:
    """Assemble closed linear rings from unordered outer/inner way coordinate lists."""
    lines = [LineString(wc) for wc in way_coords if len(wc) >= 2]
    if not lines:
        return []
    merged = safe_linemerge(lines)
    parts = [merged] if isinstance(merged, LineString) else list(merged.geoms) if isinstance(merged, MultiLineString) else []
    polys = []
    for p in parts:
        coords = list(p.coords)
        if len(coords) >= 4:
            if coords[0] != coords[-1]:
                coords.append(coords[0])
            try:
                poly = make_valid(Polygon(coords))
                if not poly.is_empty:
                    if isinstance(poly, Polygon):
                        polys.append(poly)
                    elif isinstance(poly, MultiPolygon):
                        polys.extend(list(poly.geoms))
            except Exception:
                pass
    return polys


def osm_el_to_geom(el: Dict[str, Any]):
    t = el.get("type")
    if t == "node":
        if "lat" in el and "lon" in el:
            return Point(el["lon"], el["lat"])
        return None
    if t == "way":
        geom = el.get("geometry") or []
        coords = [(pt["lon"], pt["lat"]) for pt in geom if pt and "lat" in pt and "lon" in pt]
        if len(coords) < 2:
            return None
        tags = el.get("tags") or {}
        is_area_hint = (
            coords[0] == coords[-1]
            and len(coords) >= 4
            and (
                tags.get("natural") in ("water", "beach", "sand", "cliff", "rock")
                or tags.get("leisure") in ("park", "nature_reserve")
                or tags.get("landuse") in ("reservoir", "forest")
                or tags.get("boundary") in ("protected_area", "national_park", "forest")
            )
        )
        if is_area_hint:
            return make_valid(Polygon(coords))
        return LineString(coords)
    if t == "relation":
        members = el.get("members") or []
        tags = el.get("tags") or {}
        is_mp = tags.get("type") in ("multipolygon", "boundary") or (
            tags.get("natural") == "water"
            or tags.get("leisure") in ("park", "nature_reserve")
            or tags.get("boundary") in ("administrative", "protected_area", "national_park", "forest")
            or tags.get("landuse") in ("reservoir", "forest")
        )
        outer_ways = []
        inner_ways = []
        for m in members:
            if m.get("type") != "way":
                continue
            geom = m.get("geometry") or []
            coords = [(pt["lon"], pt["lat"]) for pt in geom if pt and "lat" in pt and "lon" in pt]
            if len(coords) < 2:
                continue
            role = (m.get("role") or "outer").lower()
            if role == "inner":
                inner_ways.append(coords)
            else:
                outer_ways.append(coords)
        if is_mp:
            outers = build_ring_from_ways(outer_ways)
            if not outers:
                return None
            out_union = make_valid(unary_union(outers))
            if inner_ways:
                inners = build_ring_from_ways(inner_ways)
                if inners:
                    in_union = make_valid(unary_union(inners))
                    out_union = make_valid(out_union.difference(in_union))
            return out_union
        else:
            lines = [LineString(wc) for wc in outer_ways if len(wc) >= 2]
            if not lines:
                return None
            return safe_linemerge(lines) if len(lines) > 1 else lines[0]
    return None


def extract_poly_only(geom):
    if geom is None or geom.is_empty:
        return None
    if isinstance(geom, (Polygon, MultiPolygon)):
        return make_valid(geom)
    if isinstance(geom, GeometryCollection):
        polys = [g for g in geom.geoms if isinstance(g, (Polygon, MultiPolygon)) and not g.is_empty]
        if polys:
            return make_valid(unary_union(polys))
    return None


def safe_linemerge(geoms):
    flat = []
    for g in geoms:
        if g is None or g.is_empty:
            continue
        if isinstance(g, LineString):
            flat.append(g)
        elif isinstance(g, (MultiLineString, GeometryCollection)):
            for part in g.geoms:
                if isinstance(part, LineString) and not part.is_empty:
                    flat.append(part)
    if not flat:
        return None
    if len(flat) == 1:
        return flat[0]
    return linemerge(flat)



def dedupe_repeated_name(name: str) -> str:
    s = re.sub(r'\s+', ' ', (name or '').strip())
    # Collapse repeated prefix phrases like "Mackinac Island Mackinac Island Loop" -> "Mackinac Island Loop"
    words = s.split(' ')
    for k in (4, 3, 2, 1):
        i = 0
        out = []
        while i < len(words):
            if i + 2 * k <= len(words) and [w.lower() for w in words[i:i+k]] == [w.lower() for w in words[i+k:i+2*k]]:
                out.extend(words[i:i+k])
                i += 2 * k
            else:
                out.append(words[i])
                i += 1
        words = out
    return ' '.join(words)


def group_connected_lines(lines: list, gap_deg: float = 0.0012) -> list:
    """Group connected LineStrings (including branches within gap_deg) into one MultiLineString per river."""
    clean = [l for l in lines if l is not None and not l.is_empty]
    if not clean:
        return []
    tree = STRtree(clean)
    n = len(clean)
    parent = list(range(n))

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[ra] = rb

    for i, g in enumerate(clean):
        for j in tree.query(g.buffer(gap_deg)):
            j = int(j)
            if j > i and clean[i].distance(clean[j]) <= gap_deg:
                union(i, j)

    comps = {}
    for i, g in enumerate(clean):
        comps.setdefault(find(i), []).append(g)

    result = []
    for comp in comps.values():
        # Deduplicate overlapping segments via unary_union then linemerge
        u = unary_union(comp)
        merged = safe_linemerge([u])
        if merged and not merged.is_empty:
            result.append(merged)
    return result


def extract_line_only(geom):
    if geom is None or geom.is_empty:
        return None
    if isinstance(geom, (LineString, MultiLineString)):
        return geom
    if isinstance(geom, GeometryCollection):
        lines = [g for g in geom.geoms if isinstance(g, (LineString, MultiLineString)) and not g.is_empty]
        if lines:
            return safe_linemerge(lines)
    return None


def load_curated_places() -> List[Dict[str, Any]]:
    """Parse the 25 curated places directly from js/places.js."""
    txt = PLACES_JS.read_text("utf-8")
    places = []
    for m in re.finditer(r"\{([^{}]+id:\s*'[^']+'[^{}]+)\}", txt, re.S):
        block = m.group(1)
        pid = re.search(r"id:\s*'([^']+)'", block)
        name = re.search(r"name:\s*'((?:\\'|[^'])+)'", block)
        cat = re.search(r"category:\s*'([^']+)'", block)
        lat = re.search(r"lat:\s*(-?\d+\.\d+)", block)
        lon = re.search(r"lon:\s*(-?\d+\.\d+)", block)
        if pid and name and cat and lat and lon:
            places.append({
                "id": pid.group(1),
                "name": name.group(1).replace("\\'", "'"),
                "norm": norm_name(name.group(1).replace("\\'", "'")),
                "category": cat.group(1),
                "lat": float(lat.group(1)),
                "lon": float(lon.group(1)),
            })
    return places


def match_curated(name: str, lat: float, lon: float, curated: List[Dict[str, Any]], max_dist_m: float = 2200.0) -> Optional[str]:
    nn = norm_name(name)
    if not nn:
        return None
    for cp in curated:
        d = haversine_m(lat, lon, cp["lat"], cp["lon"])
        if d > max_dist_m:
            continue
        if nn == cp["norm"] or nn in cp["norm"] or cp["norm"] in nn:
            return cp["id"]
    return None


def osm_link(el_type: str, el_id: int) -> str:
    return f"https://www.openstreetmap.org/{el_type}/{el_id}"


# ============================================================
# Main Build Pipeline
# ============================================================

def build() -> None:
    started = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()
    curated = load_curated_places()
    log(f"loaded {len(curated)} curated places from js/places.js")

    # 1. County boundaries (15 Michigan U.P. counties)
    county_query = f"[out:json][timeout:180];{UP_AREA_CLAUSE}rel(pivot.up);out body geom;"
    county_raw = fetch_overpass("counties", county_query)
    county_polys = []
    for el in county_raw.get("elements", []):
        g = extract_poly_only(osm_el_to_geom(el))
        if g and not g.is_empty:
            county_polys.append(g)
    if len(county_polys) < 10:
        raise RuntimeError(f"Expected ~15 county polygons, got {len(county_polys)}")
    up_boundary = make_valid(unary_union(county_polys))
    up_buf = make_valid(up_boundary.buffer(0.002))  # preserve shared border rivers
    log(f"built U.P. boundary union from {len(county_polys)} counties")

    # 2. Access points (OSM + DNR boating access) for lake shoreline proximity
    access_query = f"""[out:json][timeout:180];
{UP_AREA_CLAUSE}
(
  nwr["leisure"~"^(slipway|fishing)$"](area.up)({BBOX});
  nwr["amenity"="boat_rental"](area.up)({BBOX});
  node["highway"="trailhead"](area.up)({BBOX});
);
out tags center;"""
    access_raw = fetch_overpass("access_points", access_query)
    access_pts: List[Tuple[Point, str, str]] = []
    for el in access_raw.get("elements", []):
        tags = el.get("tags") or {}
        if clean_access(tags) == "__EXCLUDE__":
            continue
        lat = el.get("lat") or (el.get("center") or {}).get("lat")
        lon = el.get("lon") or (el.get("center") or {}).get("lon")
        if lat is None or lon is None:
            continue
        if tags.get("leisure") == "slipway":
            atype = "Boat launch"
        elif tags.get("amenity") == "boat_rental":
            atype = "Boat rental"
        elif tags.get("highway") == "trailhead":
            atype = "Trailhead"
        else:
            atype = "Fishing access"
        access_pts.append((Point(lon, lat), atype, tags.get("name") or atype))

    dnr_status: Dict[str, Any] = {}
    dnr_boating = fetch_arcgis_geojson(
        "boating_access",
        DNR_SERVICES["boating_access"],
        "1=1",
        "*"
    )
    dnr_boat_added = 0
    for f in dnr_boating:
        g = f.get("geometry")
        if not g or g.get("type") != "Point":
            continue
        lon, lat = g["coordinates"][:2]
        pt = Point(lon, lat)
        if not up_buf.contains(pt):
            continue
        props = f.get("properties") or {}
        name = props.get("FacilityName") or props.get("Name") or props.get("SITE_NAME") or "Boating Access"
        access_pts.append((pt, "DNR boat launch", str(name)))
        dnr_boat_added += 1
    dnr_status["boating_access_up"] = dnr_boat_added

    access_tree = STRtree([p[0] for p in access_pts]) if access_pts else None

    def find_nearby_access(poly, max_m: float = 150.0) -> List[str]:
        if not access_tree or poly is None or poly.is_empty:
            return []
        deg = max_m / 111000.0 + 0.002
        idxs = access_tree.query(poly.buffer(deg))
        found = []
        seen = set()
        for i in idxs:
            pt, atype, aname = access_pts[int(i)]
            # Approximate distance in meters
            if poly.distance(pt) * 111000.0 <= max_m:
                label = f"{atype}" if norm_name(aname) == norm_name(atype) else f"{aname} ({atype})"
                if label not in seen:
                    seen.add(label)
                    found.append(label)
                if len(found) >= 6:
                    break
        return found

    # DNR Official Recreation Links
    dnr_rec = fetch_arcgis_geojson("rec_links", DNR_SERVICES["rec_links"], "1=1", "Title,Latitude,Longitude,PrimaryCTA")
    dnr_rec_pts = []
    for f in dnr_rec:
        props = f.get("properties") or {}
        lat = props.get("Latitude")
        lon = props.get("Longitude")
        url = safe_url(props.get("PrimaryCTA"))
        title = props.get("Title")
        if lat and lon and url and title:
            pt = Point(float(lon), float(lat))
            if up_buf.contains(pt):
                dnr_rec_pts.append((float(lat), float(lon), str(title), norm_name(str(title)), url))
    dnr_status["rec_links_up"] = len(dnr_rec_pts)

    def match_dnr_link(name: str, lat: float, lon: float) -> Optional[str]:
        nn = norm_name(name)
        if not nn:
            return None
        for rlat, rlon, _, rnorm, url in dnr_rec_pts:
            if haversine_m(lat, lon, rlat, rlon) <= 2500:
                if nn == rnorm or nn in rnorm or rnorm in nn:
                    return url
        return None

    # 3. Waterfalls (explicitly tagged waterfalls)
    wf_query = f"""[out:json][timeout:180];
{UP_AREA_CLAUSE}
(
  nwr["waterway"="waterfall"](area.up)({BBOX});
  nwr["natural"="waterfall"](area.up)({BBOX});
)->.wf;
.wf out body geom;"""
    wf_raw = fetch_overpass("waterfalls", wf_query)
    wf_features = []
    wf_seen = []
    for el in wf_raw.get("elements", []):
        tags = el.get("tags") or {}
        acc = clean_access(tags)
        if acc == "__EXCLUDE__":
            continue
        geom = osm_el_to_geom(el)
        if geom is None or geom.is_empty:
            continue
        c = geom.centroid
        lat, lon = c.y, c.x
        if not up_buf.contains(c):
            continue
        name = (tags.get("name") or "Waterfall").strip()
        nn = norm_name(name)
        # Deduplicate nearby identical waterfall names
        if any(abs(lat - slat) < 0.002 and abs(lon - slon) < 0.002 and nn == snn for slat, slon, snn in wf_seen):
            continue
        wf_seen.append((lat, lon, nn))
        curated_id = match_curated(name, lat, lon, curated)
        height_ft = extract_height_ft(tags)
        props: Dict[str, Any] = {
            "id": f"wf-{el['type']}-{el['id']}",
            "type": "waterfall",
            "name": name,
            "osmType": el["type"],
            "osmId": el["id"],
            "osmUrl": osm_link(el["type"], el["id"]),
            "priority": 1 if curated_id else (2 if tags.get("name") else 3),
        }
        if curated_id:
            props["curatedId"] = curated_id
        if height_ft:
            props["heightFt"] = height_ft
        if acc:
            props["access"] = acc
        if safe_url(tags.get("website")):
            props["website"] = safe_url(tags.get("website"))
        dl = match_dnr_link(name, lat, lon)
        if dl:
            props["dnrUrl"] = dl
        wf_features.append({"geometry": mapping(Point(lon, lat)), "properties": props})

    wf_features.sort(key=lambda f: (f["properties"]["priority"], f["properties"]["name"]))
    log(f"waterfalls: {len(wf_features)}")

    # 4. Lighthouses
    lh_query = f"""[out:json][timeout:180];
{UP_AREA_CLAUSE}
(
  nwr["man_made"="lighthouse"](area.up)({BBOX});
)->.lh;
.lh out body geom;"""
    lh_raw = fetch_overpass("lighthouses", lh_query)
    lh_features = []
    lh_seen = []
    for el in lh_raw.get("elements", []):
        tags = el.get("tags") or {}
        acc = clean_access(tags)
        if acc == "__EXCLUDE__":
            continue
        geom = osm_el_to_geom(el)
        if geom is None or geom.is_empty:
            continue
        c = geom.centroid
        lat, lon = c.y, c.x
        name = (tags.get("name") or "Lighthouse").strip()
        nn = norm_name(name)
        if any(haversine_m(lat, lon, slat, slon) < 120 for slat, slon in lh_seen):
            continue
        lh_seen.append((lat, lon))
        curated_id = match_curated(name, lat, lon, curated)
        props = {
            "id": f"lh-{el['type']}-{el['id']}",
            "type": "lighthouse",
            "name": name,
            "osmType": el["type"],
            "osmId": el["id"],
            "osmUrl": osm_link(el["type"], el["id"]),
            "priority": 1 if curated_id else (2 if tags.get("name") else 3),
        }
        if curated_id:
            props["curatedId"] = curated_id
        if acc:
            props["access"] = acc
        if safe_url(tags.get("website")):
            props["website"] = safe_url(tags.get("website"))
        lh_features.append({"geometry": mapping(Point(lon, lat)), "properties": props})
    log(f"lighthouses: {len(lh_features)}")

    # 5. Beaches
    bch_query = f"""[out:json][timeout:180];
{UP_AREA_CLAUSE}
(
  nwr["natural"="beach"](area.up)({BBOX});
)->.bch;
.bch out body geom;"""
    bch_raw = fetch_overpass("beaches", bch_query)
    bch_features = []
    bch_seen = []
    for el in bch_raw.get("elements", []):
        tags = el.get("tags") or {}
        acc = clean_access(tags)
        if acc == "__EXCLUDE__":
            continue
        geom = osm_el_to_geom(el)
        if geom is None or geom.is_empty:
            continue
        c = geom.centroid
        lat, lon = c.y, c.x
        if not up_buf.contains(c):
            continue
        name = (tags.get("name") or "Beach").strip()
        is_named = bool(tags.get("name"))
        if any(haversine_m(lat, lon, slat, slon) < 120 for slat, slon in bch_seen):
            continue
        bch_seen.append((lat, lon))
        curated_id = match_curated(name, lat, lon, curated)
        props = {
            "id": f"bch-{el['type']}-{el['id']}",
            "type": "beach",
            "name": name,
            "osmType": el["type"],
            "osmId": el["id"],
            "osmUrl": osm_link(el["type"], el["id"]),
            "priority": 1 if curated_id else (2 if is_named else 3),
        }
        if curated_id:
            props["curatedId"] = curated_id
        if acc:
            props["access"] = acc
        if tags.get("surface"):
            props["surface"] = str(tags["surface"])
        bch_features.append({"geometry": mapping(Point(lon, lat)), "properties": props})
    bch_features.sort(key=lambda f: (f["properties"]["priority"], f["properties"]["name"]))
    bch_features = bch_features[:170]
    log(f"beaches: {len(bch_features)}")

    # 6. Scenic Points
    sc_query = f"""[out:json][timeout:180];
{UP_AREA_CLAUSE}
(
  nwr["tourism"="viewpoint"](area.up)({BBOX});
  nwr["natural"="peak"]["name"](area.up)({BBOX});
  nwr["natural"~"^(arch|rock|stone|dune|cliff)$"]["name"](area.up)({BBOX});
  nwr["natural"="sand"]["name"](area.up)({BBOX});
  nwr["name"~"^(Grand Sable Dunes|Grand Sable Lake Overlook|Pictured Rocks|Chapel Rock|Miners Castle|Sugar Loaf Rock)$",i](area.up)({BBOX});
)->.sc;
.sc out body geom;"""
    sc_raw = fetch_overpass("scenic_points", sc_query)
    sc_features = []
    sc_seen = []
    for el in sc_raw.get("elements", []):
        tags = el.get("tags") or {}
        acc = clean_access(tags)
        if acc == "__EXCLUDE__":
            continue
        geom = osm_el_to_geom(el)
        if geom is None or geom.is_empty:
            continue
        c = geom.centroid
        lat, lon = c.y, c.x
        if not up_buf.contains(c):
            continue
        is_named = bool(tags.get("name"))
        name = (tags.get("name") or "Viewpoint").strip()
        nn = norm_name(name)
        if is_named and any(haversine_m(lat, lon, slat, slon) < 150 and nn == snn for slat, slon, snn in sc_seen):
            continue
        sc_seen.append((lat, lon, nn))
        curated_id = match_curated(name, lat, lon, curated)
        must_see = bool((curated_id in MUST_SEE_CURATED_IDS) or (nn in MUST_SEE_SCENIC_NAMES))
        subtype = tags.get("tourism") or tags.get("natural") or "viewpoint"
        props = {
            "id": f"sc-{el['type']}-{el['id']}",
            "type": "scenic",
            "subtype": subtype,
            "name": name,
            "osmType": el["type"],
            "osmId": el["id"],
            "osmUrl": osm_link(el["type"], el["id"]),
            "mustSee": must_see,
            "priority": 1 if must_see else (2 if is_named else 3),
        }
        if curated_id:
            props["curatedId"] = curated_id
        ele_ft = extract_elevation_ft(tags)
        if ele_ft:
            props["elevationFt"] = ele_ft
        if acc:
            props["access"] = acc
        sc_features.append({"geometry": mapping(Point(lon, lat)), "properties": props})
    sc_features.sort(key=lambda f: (f["properties"]["priority"], f["properties"]["name"]))
    log(f"scenic_points: {len(sc_features)} (mustSee={sum(1 for f in sc_features if f['properties']['mustSee'])})")

    # 7. Named Rivers (group by name + spatial connectivity, NOT name alone)
    rv_query = f"""[out:json][timeout:180];
{UP_AREA_CLAUSE}
(
  way["waterway"="river"]["name"](area.up)({BBOX});
)->.rv;
.rv out body geom;"""
    rv_raw = fetch_overpass("rivers", rv_query)
    rv_by_name: Dict[str, List[Tuple[LineString, Dict[str, Any], int]]] = {}
    for el in rv_raw.get("elements", []):
        if el.get("type") != "way":
            continue
        tags = el.get("tags") or {}
        name = dedupe_repeated_name((tags.get("name") or "").strip())
        if not name:
            continue
        line = extract_line_only(osm_el_to_geom(el))
        if not line or line.is_empty:
            continue
        rv_by_name.setdefault(name, []).append((line, tags, el["id"]))

    river_courses = []
    for name, segs in rv_by_name.items():
        grouped = group_connected_lines([s[0] for s in segs], gap_deg=0.0012)
        # Preserve the published Escanaba ID and the gap between its two sections.
        is_escanaba = name == "Escanaba River" and len(grouped) == 2 and grouped[0].distance(grouped[1]) < 0.008
        if is_escanaba:
            grouped = [safe_linemerge(grouped)]
        for idx, part in enumerate(grouped, start=int(is_escanaba)):
            clipped = extract_line_only(part.intersection(up_buf))
            if not clipped or clipped.is_empty:
                continue
            length_mi = line_length_miles(clipped)
            if length_mi < 0.15:
                continue
            first_el_id = segs[0][2]
            c = clipped.centroid
            river_courses.append({
                "geometry": mapping(clipped),
                "properties": {
                    "id": f"rv-{norm_name(name).replace(' ', '-')}-{idx}",
                    "type": "river",
                    "name": name,
                    "lengthMi": round(length_mi, 1),
                    "osmType": "way",
                    "osmId": first_el_id,
                    "osmUrl": osm_link("way", first_el_id),
                    "region": region_of_lon(c.x),
                    "priority": 1 if length_mi >= 28 else (2 if length_mi >= 10 else 3),
                }
            })

    # Also ensure top ~35 longest unique river names appear at overview zoom
    river_courses.sort(key=lambda f: f["properties"]["lengthMi"], reverse=True)
    seen_overview_names = set()
    for f in river_courses:
        nm = norm_name(f["properties"]["name"])
        if len(seen_overview_names) < 35 and nm not in seen_overview_names:
            f["properties"]["priority"] = 1
            seen_overview_names.add(nm)
    log(f"river_courses: {len(river_courses)} (overview={sum(1 for f in river_courses if f['properties']['priority']==1)})")

    # 8. Lakes (polygons, exclude Great Lakes, subtract islands, compute access within 150m)
    lk_query = f"""[out:json][timeout:180];
{UP_AREA_CLAUSE}
(
  nwr["natural"="water"]["water"="lake"]["name"](area.up)({BBOX});
  nwr["natural"="water"][!"water"]["name"~"(Lake|Lakes|Pond|Reservoir|Flowage|Basin)",i](area.up)({BBOX});
  nwr["natural"="water"]["water"~"^(reservoir|pond;lake)$"]["name"](area.up)({BBOX});
  nwr["landuse"="reservoir"]["name"](area.up)({BBOX});
)->.lk;
.lk out body geom;"""
    lk_raw = fetch_overpass("lakes", lk_query)
    lk_features = []
    lk_seen = set()
    for el in lk_raw.get("elements", []):
        if el.get("type") == "node":
            continue
        tags = el.get("tags") or {}
        if clean_access(tags) == "__EXCLUDE__":
            continue
        name = dedupe_repeated_name((tags.get("name") or "").strip())
        nn = norm_name(name)
        if not name or nn in GREAT_LAKES_EXCLUDE:
            continue
        poly = extract_poly_only(osm_el_to_geom(el))
        if not poly or poly.is_empty:
            continue
        clipped = extract_poly_only(poly.intersection(up_boundary))
        if not clipped or clipped.is_empty:
            continue
        area_km2 = poly_area_km2(clipped)
        if area_km2 < 0.004:
            continue
        c = clipped.centroid
        dedup_key = (nn, round(c.y, 2), round(c.x, 2))
        if dedup_key in lk_seen:
            continue
        lk_seen.add(dedup_key)
        is_forced = nn in FORCED_OVERVIEW_LAKES and not (nn == "indian lake" and area_km2 < 5.0)
        priority = 1 if (area_km2 >= 5.0 or is_forced) else (2 if area_km2 >= 1.0 else (3 if area_km2 >= 0.25 else 4))
        props: Dict[str, Any] = {
            "id": f"lk-{el['type']}-{el['id']}",
            "type": "lake",
            "name": name,
            "areaKm2": round(area_km2, 2),
            "areaAcres": round(area_km2 * 247.105),
            "osmType": el["type"],
            "osmId": el["id"],
            "osmUrl": osm_link(el["type"], el["id"]),
            "region": region_of_lon(c.x),
            "priority": priority,
            "labelLat": round(c.y, 5),
            "labelLon": round(c.x, 5),
        }
        ele_ft = extract_elevation_ft(tags)
        if ele_ft:
            props["elevationFt"] = ele_ft
        nearby_acc = find_nearby_access(clipped, 150.0) if area_km2 >= 0.1 else []
        if nearby_acc:
            props["accessPoints"] = nearby_acc
        lk_features.append({"geometry": mapping(clipped), "properties": props})

    lk_features.sort(key=lambda f: f["properties"]["areaKm2"], reverse=True)
    log(f"lakes: {len(lk_features)} (overview>=1km2={sum(1 for f in lk_features if f['properties']['priority']<=2)})")

    # 9. Parks & Reserves (OSM + DNR State Parks)
    pk_query = f"""[out:json][timeout:180];
{UP_AREA_CLAUSE}
(
  nwr["leisure"~"^(park|nature_reserve)$"]["name"](area.up)({BBOX});
  nwr["boundary"~"^(protected_area|national_park|forest)$"]["name"](area.up)({BBOX});
  nwr["landuse"="forest"]["name"~"National Forest|State Forest",i](area.up)({BBOX});
)->.pk;
.pk out body geom;"""
    pk_raw = fetch_overpass("parks", pk_query)
    pk_features = []
    pk_seen_names = set()
    for el in pk_raw.get("elements", []):
        if el.get("type") == "node":
            continue
        tags = el.get("tags") or {}
        acc = clean_access(tags)
        if acc == "__EXCLUDE__":
            continue
        name = dedupe_repeated_name((tags.get("name") or "").strip())
        if not name:
            continue
        poly = extract_poly_only(osm_el_to_geom(el))
        if not poly or poly.is_empty:
            continue
        clipped = extract_poly_only(poly.intersection(up_boundary))
        if not clipped or clipped.is_empty:
            continue
        area_km2 = poly_area_km2(clipped)
        if area_km2 < 0.005:
            continue
        nn = norm_name(name)
        c = clipped.centroid
        is_major = any(k in nn for k in ("national", "state park", "lakeshore", "wilderness", "state forest", "porcupine mountains"))
        priority = 1 if (is_major or area_km2 >= 40) else (2 if area_km2 >= 2 else 3)
        props = {
            "id": f"pk-{el['type']}-{el['id']}",
            "type": "park",
            "name": name,
            "areaKm2": round(area_km2, 2),
            "areaAcres": round(area_km2 * 247.105),
            "osmType": el["type"],
            "osmId": el["id"],
            "osmUrl": osm_link(el["type"], el["id"]),
            "region": region_of_lon(c.x),
            "priority": priority,
            "labelLat": round(c.y, 5),
            "labelLon": round(c.x, 5),
        }
        if acc:
            props["access"] = acc
        if safe_url(tags.get("website")):
            props["website"] = safe_url(tags.get("website"))
        dl = match_dnr_link(name, c.y, c.x)
        if dl:
            props["dnrUrl"] = dl
        pk_seen_names.add(nn)
        pk_features.append({"geometry": mapping(clipped), "properties": props})

    # DNR State Parks supplement
    dnr_parks = fetch_arcgis_geojson("state_parks", DNR_SERVICES["state_parks"], "1=1", "*")
    dnr_pk_added = 0
    for f in dnr_parks:
        g = f.get("geometry")
        if not g:
            continue
        poly = extract_poly_only(shape(g))
        if not poly or poly.is_empty:
            continue
        clipped = extract_poly_only(poly.intersection(up_boundary))
        if not clipped or clipped.is_empty:
            continue
        props_raw = f.get("properties") or {}
        name = str(props_raw.get("UNIT_NAME") or "").strip()
        if not name or norm_name(name) in pk_seen_names:
            continue
        area_km2 = poly_area_km2(clipped)
        c = clipped.centroid
        pk_seen_names.add(norm_name(name))
        pk_features.append({
            "geometry": mapping(clipped),
            "properties": {
                "id": f"pk-dnr-{props_raw.get('OBJECTID', dnr_pk_added)}",
                "type": "park",
                "name": name,
                "areaKm2": round(area_km2, 2),
                "areaAcres": round(area_km2 * 247.105),
                "dnrSource": "Michigan DNR State Parks",
                "dnrUrl": match_dnr_link(name, c.y, c.x) or "https://www.michigan.gov/recsearch",
                "region": region_of_lon(c.x),
                "priority": 1,
                "labelLat": round(c.y, 5),
                "labelLon": round(c.x, 5),
            }
        })
        dnr_pk_added += 1
    dnr_status["state_parks_added"] = dnr_pk_added
    pk_features.sort(key=lambda f: (f["properties"]["priority"], -f["properties"]["areaKm2"]))
    log(f"parks: {len(pk_features)} (dnr_added={dnr_pk_added})")

    # 10. Trails (OSM route relations + named ways + DNR hiking/biking trails)
    tr_rel_query = f"""[out:json][timeout:180];
{UP_AREA_CLAUSE}
(
  relation["route"~"^(hiking|foot|bicycle|mtb|ski|horse)$"]["name"](area.up)({BBOX});
)->.r;
.r out body;
way(r.r)({BBOX})->.w;
.w out tags geom({BBOX});"""
    tr_rel_raw = fetch_overpass("trail_relations", tr_rel_query)
    way_geom_map: Dict[int, LineString] = {}
    rels = []
    for el in tr_rel_raw.get("elements", []):
        if el.get("type") == "way":
            line = extract_line_only(osm_el_to_geom(el))
            if line and not line.is_empty:
                way_geom_map[el["id"]] = line
        elif el.get("type") == "relation":
            rels.append(el)

    trail_features = []
    trail_names_seen = set()
    for rel in rels:
        tags = rel.get("tags") or {}
        if clean_access(tags) == "__EXCLUDE__":
            continue
        name = dedupe_repeated_name((tags.get("name") or "").strip())
        if not name:
            continue
        lines = []
        for m in rel.get("members") or []:
            if m.get("type") == "way" and m.get("ref") in way_geom_map:
                lines.append(way_geom_map[m["ref"]])
        if not lines:
            continue
        merged = safe_linemerge(lines) if len(lines) > 1 else lines[0]
        clipped = extract_line_only(merged.intersection(up_buf))
        if not clipped or clipped.is_empty:
            continue
        length_mi = line_length_miles(clipped)
        if length_mi < 0.2:
            continue
        nn = norm_name(name)
        is_major = (
            "north country" in nn
            or "iron ore heritage" in nn
            or rel["id"] in (6157604, 11140515)
            or length_mi >= 18.0
        )
        c = clipped.centroid
        trail_names_seen.add(nn)
        props = {
            "id": f"tr-rel-{rel['id']}",
            "type": "trail",
            "name": name,
            "routeType": tags.get("route") or "hiking",
            "lengthMi": round(length_mi, 1),
            "osmType": "relation",
            "osmId": rel["id"],
            "osmUrl": osm_link("relation", rel["id"]),
            "region": region_of_lon(c.x),
            "priority": 1 if is_major else 2,
        }
        if tags.get("surface"):
            props["surface"] = str(tags["surface"])
        acc = clean_access(tags)
        if acc:
            props["access"] = acc
        dl = match_dnr_link(name, c.y, c.x)
        if dl:
            props["dnrUrl"] = dl
        trail_features.append({"geometry": mapping(clipped), "properties": props})

    # Named OSM trail ways
    tr_way_query = f"""[out:json][timeout:180];
{UP_AREA_CLAUSE}
(
  way["highway"~"^(path|footway|bridleway|cycleway)$"]["name"](area.up)({BBOX});
  way["highway"="track"]["name"~"Trail|Pathway|Route",i](area.up)({BBOX});
)->.tw;
.tw out body geom;"""
    tr_way_raw = fetch_overpass("trail_ways", tr_way_query)
    tw_by_name: Dict[str, List[Tuple[LineString, Dict[str, Any], int]]] = {}
    for el in tr_way_raw.get("elements", []):
        tags = el.get("tags") or {}
        if clean_access(tags) == "__EXCLUDE__":
            continue
        if tags.get("footway") in ("sidewalk", "crossing"):
            continue
        name = dedupe_repeated_name((tags.get("name") or "").strip())
        if not name or norm_name(name) in trail_names_seen:
            continue
        if any(bad in name.lower() for bad in ("sidewalk", "crosswalk", "snowmobile", "orv")):
            continue
        line = extract_line_only(osm_el_to_geom(el))
        if not line or line.is_empty:
            continue
        tw_by_name.setdefault(name, []).append((line, tags, el["id"]))

    for name, segs in tw_by_name.items():
        merged = safe_linemerge([s[0] for s in segs])
        clipped = extract_line_only(merged.intersection(up_buf))
        if not clipped or clipped.is_empty:
            continue
        length_mi = line_length_miles(clipped)
        if length_mi < 0.12:
            continue
        c = clipped.centroid
        trail_names_seen.add(norm_name(name))
        trail_features.append({
            "geometry": mapping(clipped),
            "properties": {
                "id": f"tr-way-{segs[0][2]}",
                "type": "trail",
                "name": name,
                "routeType": segs[0][1].get("highway") or "path",
                "lengthMi": round(length_mi, 1),
                "osmType": "way",
                "osmId": segs[0][2],
                "osmUrl": osm_link("way", segs[0][2]),
                "region": region_of_lon(c.x),
                "priority": 2 if length_mi >= 4.0 else 3,
            }
        })

    # DNR Hiking & Biking trails supplement (unmatched by name)
    where_counties = "County IN (" + ",".join(f"'{c}'" for c in UP_COUNTIES) + ")"
    dnr_hike = fetch_arcgis_geojson("hiking_trails", DNR_SERVICES["hiking_trails"], where_counties, "OBJECTID,HikingName,County")
    dnr_bike = fetch_arcgis_geojson("biking_trails", DNR_SERVICES["biking_trails"], where_counties, "OBJECTID,BikingName,County")
    dnr_tr_groups: Dict[Tuple[str, str], List[LineString]] = {}
    for src_type, dataset, name_field in [("hiking", dnr_hike, "HikingName"), ("bicycle", dnr_bike, "BikingName")]:
        for f in dataset:
            g = f.get("geometry")
            props = f.get("properties") or {}
            tname = str(props.get(name_field) or "").strip()
            if not g or not tname or norm_name(tname) in trail_names_seen:
                continue
            line = extract_line_only(shape(g))
            if line and not line.is_empty:
                dnr_tr_groups.setdefault((src_type, tname), []).append(line)

    dnr_tr_added = 0
    for (src_type, tname), lines in dnr_tr_groups.items():
        merged = safe_linemerge(lines) if len(lines) > 1 else lines[0]
        clipped = extract_line_only(merged.intersection(up_buf))
        if not clipped or clipped.is_empty:
            continue
        length_mi = line_length_miles(clipped)
        if length_mi < 0.2:
            continue
        c = clipped.centroid
        trail_features.append({
            "geometry": mapping(clipped),
            "properties": {
                "id": f"tr-dnr-{src_type}-{norm_name(tname).replace(' ', '-')}",
                "type": "trail",
                "name": dedupe_repeated_name(tname),
                "routeType": src_type,
                "lengthMi": round(length_mi, 1),
                "dnrSource": "Michigan DNR Trails",
                "dnrUrl": match_dnr_link(tname, c.y, c.x) or "https://www.michigan.gov/dnr/things-to-do/trails",
                "region": region_of_lon(c.x),
                "priority": 2 if length_mi >= 6.0 else 3,
            }
        })
        dnr_tr_added += 1
    dnr_status["trails_added"] = dnr_tr_added
    # Canonical trail deduplication: drop shorter duplicate "North Country Trail" overlapping "North Country National Scenic Trail (MI)"
    nct_main = [f for f in trail_features if f["properties"].get("osmId") == 11140515]
    if nct_main:
        trail_features = [
            f for f in trail_features
            if not (
                "north country" in norm_name(f["properties"]["name"])
                and f["properties"].get("osmId") != 11140515
                and f["properties"].get("lengthMi", 0) > 80
            )
        ]
    # Remove exact/near-duplicate names keeping longest
    canon_tr = {}
    for f in sorted(trail_features, key=lambda x: -x["properties"].get("lengthMi", 0)):
        k = norm_name(f["properties"]["name"])
        if k not in canon_tr:
            canon_tr[k] = f
    trail_features = list(canon_tr.values())
    trail_features.sort(key=lambda f: (f["properties"]["priority"], -f["properties"]["lengthMi"]))
    log(f"trails: {len(trail_features)} (dnr_added={dnr_tr_added})")

    # 11. Scenic Drives
    dr_query = f"""[out:json][timeout:180];
{UP_AREA_CLAUSE}
(
  way["highway"]["name"~"Brockway Mountain Drive",i](area.up)({BBOX});
  way["highway"]["ref"~"(^|;)H-58($|;)"](area.up)({BBOX});
  way["highway"~"^(trunk|primary|secondary|tertiary)$"]["ref"~"(^|;)(US[ -]?41|M[ -]?41|M[ -]?26|MI[ -]?41|MI[ -]?26)($|;)"](area.up)(46.90,-89.10,47.48,-87.60);
)->.dr;
.dr out body geom;"""
    dr_raw = fetch_overpass("scenic_drives", dr_query)
    dr_groups: Dict[str, List[Tuple[LineString, int]]] = {}
    for el in dr_raw.get("elements", []):
        if el.get("type") != "way":
            continue
        tags = el.get("tags") or {}
        name = str(tags.get("name") or "")
        ref = str(tags.get("ref") or "")
        if "brockway mountain drive" in name.lower():
            label = "Brockway Mountain Drive"
        elif "H-58" in ref:
            label = "H-58 (Pictured Rocks Drive)"
        elif "26" in ref:
            label = "M-26 Keweenaw Shoreline Drive"
        elif "41" in ref:
            label = "US-41 Keweenaw Scenic Drive"
        else:
            continue
        line = extract_line_only(osm_el_to_geom(el))
        if line and not line.is_empty:
            dr_groups.setdefault(label, []).append((line, el["id"]))

    drive_features = []
    for label, segs in dr_groups.items():
        merged = safe_linemerge([s[0] for s in segs])
        clipped = extract_line_only(merged.intersection(up_buf))
        if not clipped or clipped.is_empty:
            continue
        length_mi = line_length_miles(clipped)
        drive_features.append({
            "geometry": mapping(clipped),
            "properties": {
                "id": f"drv-{norm_name(label).replace(' ', '-')}",
                "type": "drive",
                "name": label,
                "lengthMi": round(length_mi, 1),
                "osmType": "way",
                "osmId": segs[0][1],
                "osmUrl": osm_link("way", segs[0][1]),
                "priority": 1,
            }
        })
    # Additional verified OSM scenic drive route relations (fetched recursively)
    scenic_rel_specs = [
        ("Copper Country Trail", [2962897, 22382142]),
        ("Lake Superior Circle Tour", [12930152, 5377986]),
        ("Lake Michigan Circle Tour", [8350777]),
        ("Lake Huron Circle Tour", [14652059]),
        ("US-2 Top of the Lake Scenic Byway", [22390216]),
    ]
    all_rel_ids = [rid for _, rids in scenic_rel_specs for rid in rids]
    rel_id_str = ",".join(str(r) for r in all_rel_ids)
    dr_rel_query = f"""[out:json][timeout:180];
relation(id:{rel_id_str})->.r;
.r >> ->.sub;
(way.sub; way(r.r); way(r.sub);)->.w;
.r out body;
.w out geom({BBOX});"""
    try:
        dr_rel_raw = fetch_overpass("scenic_drive_relations", dr_rel_query)
        dr_way_map = {}
        dr_rels_map = {}
        for el in dr_rel_raw.get("elements", []):
            if el.get("type") == "way":
                ln = extract_line_only(osm_el_to_geom(el))
                if ln and not ln.is_empty:
                    dr_way_map[el["id"]] = ln
            elif el.get("type") == "relation":
                dr_rels_map[el["id"]] = el

        def collect_rel_ways(rid, seen_r=None):
            if seen_r is None:
                seen_r = set()
            if rid in seen_r or rid not in dr_rels_map:
                return []
            seen_r.add(rid)
            out = []
            for m in dr_rels_map[rid].get("members") or []:
                if m.get("type") == "way" and m.get("ref") in dr_way_map:
                    out.append(dr_way_map[m["ref"]])
                elif m.get("type") == "relation":
                    out.extend(collect_rel_ways(m.get("ref"), seen_r))
            return out

        for label, rids in scenic_rel_specs:
            lines = []
            for rid in rids:
                lines.extend(collect_rel_ways(rid))
            if not lines:
                continue
            merged = safe_linemerge([unary_union(lines)])
            clipped = extract_line_only(merged.intersection(up_buf)) if merged else None
            if not clipped or clipped.is_empty:
                continue
            length_mi = line_length_miles(clipped)
            if length_mi < 0.5:
                continue
            drive_features.append({
                "geometry": mapping(clipped),
                "properties": {
                    "id": f"drv-{norm_name(label).replace(' ', '-')}",
                    "type": "drive",
                    "name": label,
                    "lengthMi": round(length_mi, 1),
                    "osmType": "relation",
                    "osmId": rids[0],
                    "osmUrl": osm_link("relation", rids[0]),
                    "priority": 1,
                }
            })
    except Exception as e:
        log(f"WARNING: scenic drive relations skipped: {e}")
    log(f"scenic_drives: {len(drive_features)}")

    # ============================================================
    # Write Budgeted Static GeoJSON Files (<= 500 KB each)
    # ============================================================
    sizes: Dict[str, int] = {}

    def save_split(prefix: str, items: List[Dict[str, Any]], ov_pred, ov_tol: float, det_tol: float) -> None:
        ov = [f for f in items if ov_pred(f)]
        sizes[f"{prefix}-overview.geojson"] = write_geojson_atomic(OUT_DIR / f"{prefix}-overview.geojson", ov, simplify_tol=ov_tol)
        for reg in ("west", "central", "east"):
            subset = [f for f in items if not ov_pred(f) and f["properties"].get("region") == reg]
            if not subset:
                continue
            fname = f"{prefix}-{reg}.geojson"
            sz = write_geojson_atomic(OUT_DIR / fname, subset, simplify_tol=det_tol)
            if sz > MAX_FILE_BYTES:
                sz = write_geojson_atomic(OUT_DIR / fname, subset, simplify_tol=det_tol * 2.2, decimals=4)
            sizes[fname] = sz

    sizes["waterfalls.geojson"] = write_geojson_atomic(OUT_DIR / "waterfalls.geojson", wf_features)
    sizes["lighthouses.geojson"] = write_geojson_atomic(OUT_DIR / "lighthouses.geojson", lh_features)
    sizes["beaches.geojson"] = write_geojson_atomic(OUT_DIR / "beaches.geojson", bch_features)
    sizes["scenic-points.geojson"] = write_geojson_atomic(OUT_DIR / "scenic-points.geojson", sc_features)
    sizes["scenic-drives.geojson"] = write_geojson_atomic(OUT_DIR / "scenic-drives.geojson", drive_features, simplify_tol=0.0012)

    save_split("rivers", river_courses, lambda f: f["properties"]["priority"] == 1, 0.0035, 0.0015)
    save_split("trails", trail_features, lambda f: f["properties"]["priority"] == 1, 0.0035, 0.0015)
    save_split("lakes", lk_features, lambda f: f["properties"]["priority"] <= 2, 0.0022, 0.0010)
    save_split("parks", pk_features, lambda f: f["properties"]["priority"] == 1, 0.0040, 0.0018)

    # Tighten any overview file that exceeds 500 KB
    for fname, sz in list(sizes.items()):
        if sz > MAX_FILE_BYTES and fname.endswith(".geojson"):
            fpath = OUT_DIR / fname
            fc = json.loads(fpath.read_text("utf-8"))
            new_sz = write_geojson_atomic(fpath, fc["features"], simplify_tol=0.007, decimals=4)
            sizes[fname] = new_sz
            log(f"re-simplified {fname}: {sz} -> {new_sz} bytes")

    # Compact static search index covering ALL bundled nature features
    def feature_point(feat):
        p = feat["properties"]
        if p.get("labelLat") and p.get("labelLon"):
            return round(float(p["labelLat"]), 4), round(float(p["labelLon"]), 4)
        sg = shape(feat["geometry"])
        c = sg.centroid
        return round(float(c.y), 4), round(float(c.x), 4)

    search_entries = []
    all_for_idx = [
        ("waterfalls.geojson", wf_features),
        ("lighthouses.geojson", lh_features),
        ("beaches.geojson", bch_features),
        ("scenic-points.geojson", sc_features),
        ("scenic-drives.geojson", drive_features),
        ("rivers", river_courses),
        ("trails", trail_features),
        ("lakes", lk_features),
        ("parks", pk_features),
    ]
    for src, flist in all_for_idx:
        for f in flist:
            p = f["properties"]
            if p.get("curatedId"):
                continue
            name = p.get("name")
            if not name:
                continue
            lat, lon = feature_point(f)
            if src in ("rivers", "trails", "lakes", "parks"):
                is_ov = (src == "lakes" and p.get("priority", 4) <= 2) or (src != "lakes" and p.get("priority", 4) == 1)
                fname = f"{src}-overview.geojson" if is_ov else f"{src}-{p.get('region', 'central')}.geojson"
            else:
                fname = src
            # Compact tuple: [id, name, type, lat, lon, priority, file, meta]
            meta = ""
            if p.get("lengthMi"): meta = f"{p['lengthMi']} mi"
            elif p.get("heightFt"): meta = f"~{p['heightFt']} ft"
            elif p.get("areaAcres"): meta = f"{int(p['areaAcres']):,} ac"
            elif p.get("elevationFt"): meta = f"{int(p['elevationFt']):,} ft"
            row = [p["id"], name, p["type"], lat, lon, p.get("priority", 3), fname, meta]
            if p.get("subtype") == "peak":
                row.append("peak")
            search_entries.append(row)

    idx_raw = json.dumps(search_entries, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    idx_tmp = OUT_DIR / "search-index.json.tmp"
    idx_tmp.write_bytes(idx_raw)
    os.replace(idx_tmp, OUT_DIR / "search-index.json")
    sizes["search-index.json"] = len(idx_raw)
    log(f"search-index.json: {len(search_entries)} entries ({len(idx_raw)/1024:.1f} KB)")

    manifest = {
        "generatedAt": started,
        "osmMirrorsUsed": META_USED_MIRRORS,
        "dnrStatus": dnr_status,
        "counts": {
            "waterfalls": len(wf_features),
            "rivers": len(river_courses),
            "trails": len(trail_features),
            "lakes": len(lk_features),
            "parks": len(pk_features),
            "scenicPoints": len(sc_features),
            "scenicDrives": len(drive_features),
            "beaches": len(bch_features),
            "lighthouses": len(lh_features),
        },
        "files": sizes,
        "totalBytes": sum(sizes.values()),
    }
    manifest_tmp = OUT_DIR / "manifest.json.tmp"
    manifest_tmp.write_text(json.dumps(manifest, indent=2), "utf-8")
    os.replace(manifest_tmp, OUT_DIR / "manifest.json")

    log(f"DONE! Total size: {manifest['totalBytes'] / 1024:.1f} KB across {len(sizes)} files")
    for k, v in sizes.items():
        log(f"  {k}: {v / 1024:.1f} KB")


if __name__ == "__main__":
    build()
