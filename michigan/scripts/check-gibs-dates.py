"""Check daily GIBS defaults at packaging time, optionally from local WMTS XML."""
import argparse
from datetime import date, datetime, timezone
import json
from pathlib import Path
import xml.etree.ElementTree as ET

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--capabilities", type=Path, help="saved EPSG:3857 best WMTS capabilities")
parser.add_argument("--update", action="store_true", help="save checked dates")
args = parser.parse_args()
if args.update and not args.capabilities:
    parser.error("--update requires --capabilities")

path = Path(__file__).resolve().parents[1] / "data/gibs-layers.json"
data = json.loads(path.read_text())
today = datetime.now(timezone.utc).date()
defaults = {}
if args.capabilities:
    for layer in ET.parse(args.capabilities).iterfind(".//{*}Layer"):
        for dim in layer.findall("{*}Dimension"):
            if dim.findtext("{*}Identifier", "").strip().lower() == "time":
                defaults[layer.findtext("{*}Identifier")] = dim.findtext("{*}Default", "").strip()

errors = []
for item in data["layers"]:
    if item["time"] != "daily":
        continue
    key = item["layerId"]
    old = item["latestDateInCapabilities"]
    value = defaults.get(key) if args.capabilities else old
    try:
        age = (today - date.fromisoformat(value or "")).days
    except ValueError:
        errors.append(f"{key} has a missing or invalid daily default {value!r}")
        continue
    print(key, value, age, "days old")
    if not 0 <= age <= 3:
        errors.append(f"{key} is outside the 0–3 day UTC release window")
    if old != value:
        if args.update:
            item["latestDateInCapabilities"] = value
        else:
            errors.append(f"{key} differs from bundled {old}. Review and run with --update.")
if errors:
    raise SystemExit("\n".join(errors))
if args.update:
    data["generatedAt"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    path.write_text(json.dumps(data, indent=1, ensure_ascii=False) + "\n")
