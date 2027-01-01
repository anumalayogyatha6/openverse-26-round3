from flask import Flask, render_template, jsonify, request
from pathlib import Path
from datetime import datetime, timezone
import os
import copy
import json
import secrets
import threading
import time
import requests

app = Flask(__name__)

BASE_DIR = Path(__file__).resolve().parent
SAFETY_FILE = BASE_DIR / "safety_data.json"

HEADERS = {
    "User-Agent": "SafeRoute/1.0 (navigation safety prototype)"
}

ALLOWED_STATES = {"andhra pradesh", "telangana"}
ALLOWED_AMENITIES = {"police", "hospital", "pharmacy", "fuel"}

AP_TS_LAT_MIN, AP_TS_LAT_MAX = 12.60, 19.95
AP_TS_LNG_MIN, AP_TS_LNG_MAX = 76.70, 84.85

JOURNEYS = {}
JOURNEY_LOCK = threading.Lock()
JOURNEY_TTL_SECONDS = 60 * 60 * 24  # 24h expiry


def _in_ap_ts_bounds(lat, lng):
    return (AP_TS_LAT_MIN <= lat <= AP_TS_LAT_MAX) and (AP_TS_LNG_MIN <= lng <= AP_TS_LNG_MAX)


def _is_ap_ts_text(text):
    lower = (text or "").lower()
    return ("andhra pradesh" in lower) or ("telangana" in lower)


def _cleanup_journeys():
    now = time.time()
    expired = [
        journey_id
        for journey_id, record in JOURNEYS.items()
        if now - record.get("updatedAt", now) > JOURNEY_TTL_SECONDS
    ]
    for journey_id in expired:
        del JOURNEYS[journey_id]


def _sanitize_point(point):
    if not isinstance(point, dict):
        return None
    try:
        lat = float(point["lat"])
        lng = float(point["lng"])
    except (KeyError, TypeError, ValueError):
        return None
    if not (-90.0 <= lat <= 90.0 and -180.0 <= lng <= 180.0):
        return None
    payload = {"lat": lat, "lng": lng}
    name = point.get("name")
    if isinstance(name, str) and name.strip():
        payload["name"] = name.strip()[:200]
    return payload


def _sanitize_route(coords):
    if not isinstance(coords, list):
        return []
    cleaned = []
    for item in coords[:2000]:
        pt = _sanitize_point(item)
        if pt is not None:
            cleaned.append({"lat": pt["lat"], "lng": pt["lng"]})
    return cleaned


def load_safety_data():
    """Load verified safety information from local JSON."""

    if not SAFETY_FILE.exists():
        return {
            "version": "1.0",
            "lastUpdated": None,
            "areas": []
        }

    try:
        with SAFETY_FILE.open("r", encoding="utf-8") as file:
            data = json.load(file)

        if not isinstance(data, dict):
            raise ValueError("Safety data must be a JSON object.")

        if not isinstance(data.get("areas", []), list):
            raise ValueError("Safety areas must be a list.")

        return data

    except (json.JSONDecodeError, OSError, ValueError) as error:
        app.logger.error("Safety dataset error: %s", error)
        raise


@app.route("/")
def home():
    """Main SafeRoute map page."""
    return render_template("index.html")


@app.route("/journey/<journey_id>")
def shared_journey(journey_id):
    """Public shared journey tracking page."""

    if not journey_id or len(journey_id) > 100:
        return "Invalid journey ID", 400

    return render_template(
        "track.html",
        journey_id=journey_id
    )


@app.post("/api/journeys")
def create_journey():
    """Create a unique, non-account-linked live journey tracking record."""
    data = request.get_json(silent=True) or {}
    now = time.time()
    journey_id = secrets.token_urlsafe(18)

    try:
        distance_meters = float(data["distanceMeters"]) if data.get("distanceMeters") is not None else None
    except (TypeError, ValueError):
        distance_meters = None

    eta_text = data.get("etaText")
    if not isinstance(eta_text, str):
        eta_text = None
    else:
        eta_text = eta_text.strip()[:40]

    record = {
        "journeyId": journey_id,
        "departure": _sanitize_point(data.get("departure")),
        "destination": _sanitize_point(data.get("destination")),
        "routeCoordinates": _sanitize_route(data.get("routeCoordinates")),
        "currentLocation": _sanitize_point(data.get("currentLocation")),
        "etaText": eta_text,
        "distanceMeters": distance_meters,
        "active": True,
        "createdAt": now,
        "updatedAt": now,
    }

    with JOURNEY_LOCK:
        _cleanup_journeys()
        JOURNEYS[journey_id] = record

    response = jsonify({"journeyId": journey_id, "state": record})
    response.headers["Cache-Control"] = "no-store"
    return response, 201


@app.post("/api/journeys/<journey_id>/location")
def update_journey_location(journey_id):
    """Update live coordinates for an active journey."""
    if not journey_id or len(journey_id) > 100:
        return jsonify({"error": "Invalid journey ID"}), 400

    data = request.get_json(silent=True) or {}

    with JOURNEY_LOCK:
        _cleanup_journeys()
        record = JOURNEYS.get(journey_id)
        if not record or not record.get("active"):
            return jsonify({"active": False, "ended": True, "error": "Journey sharing has ended"}), 404

        loc = _sanitize_point(data.get("currentLocation"))
        if loc is not None:
            record["currentLocation"] = {"lat": loc["lat"], "lng": loc["lng"]}

        if "etaText" in data:
            eta_text = data.get("etaText")
            record["etaText"] = eta_text.strip()[:40] if isinstance(eta_text, str) else None

        if "distanceMeters" in data:
            try:
                record["distanceMeters"] = float(data["distanceMeters"]) if data["distanceMeters"] is not None else None
            except (TypeError, ValueError):
                pass

        record["updatedAt"] = time.time()

    response = jsonify({"ok": True})
    response.headers["Cache-Control"] = "no-store"
    return response


@app.post("/api/journeys/<journey_id>/stop")
def stop_journey(journey_id):
    """Deactivate live sharing for a journey."""
    if not journey_id or len(journey_id) > 100:
        return jsonify({"error": "Invalid journey ID"}), 400

    with JOURNEY_LOCK:
        record = JOURNEYS.get(journey_id)
        if record:
            record["active"] = False
            record["updatedAt"] = time.time()

    response = jsonify({"ok": True})
    response.headers["Cache-Control"] = "no-store"
    return response


# @app.get("/api/journeys/<journey_id>")
# def get_journey(journey_id):
#     """Fetch current status and coordinates for a shared journey."""
#     if not journey_id or len(journey_id) > 100:
#         return jsonify({"active": False, "ended": True, "message": "Journey sharing has ended"}), 400

#     with JOURNEY_LOCK:
#         _cleanup_journeys()
#         record = JOURNEYS.get(journey_id)
#         if not record:
#             response = jsonify({"active": False, "ended": True, "message": "Journey sharing has ended"})
#             response.headers["Cache-Control"] = "no-store"
#             return response, 404

#         snapshot = dict(record)

#     response = jsonify(snapshot)
#     response.headers["Cache-Control"] = "no-store"
#     return response

@app.get("/api/journeys/<journey_id>")
def get_journey(journey_id):
    """Fetch current status and coordinates for a shared journey."""
    if not journey_id or len(journey_id) > 100:
        return jsonify({"active": False, "ended": True, "message": "Journey sharing has ended"}), 400

    with JOURNEY_LOCK:
        _cleanup_journeys()
        record = JOURNEYS.get(journey_id)
        if not record:
            response = jsonify({"active": False, "ended": True, "message": "Journey sharing has ended"})
            response.headers["Cache-Control"] = "no-store"
            return response, 404

        snapshot = copy.deepcopy(record)

    response = jsonify(snapshot)
    response.headers["Cache-Control"] = "no-store"
    return response
@app.route("/api/safety")
def get_safety_data():
    """Return the local verified safety dataset."""

    try:
        data = load_safety_data()

        response = jsonify(data)
        response.headers["Cache-Control"] = "no-store"

        return response

    except (json.JSONDecodeError, OSError, ValueError):
        return jsonify({
            "error": "Safety information is currently unavailable."
        }), 500


def _search_photon(query):
    response = requests.get(
        "https://photon.komoot.io/api/",
        params={
            "q": query,
            "limit": 14,
            "lat": 16.5,
            "lon": 80.5,
            "lang": "en",
        },
        headers=HEADERS,
        timeout=8,
    )
    response.raise_for_status()
    features = (response.json() or {}).get("features") or []

    locations = []
    for feat in features:
        coords = ((feat.get("geometry") or {}).get("coordinates")) or []
        if len(coords) < 2:
            continue
        lng, lat = float(coords[0]), float(coords[1])
        if not _in_ap_ts_bounds(lat, lng):
            continue

        props = feat.get("properties") or {}
        state = (props.get("state") or "").strip().lower()
        parts = [
            props.get("name"),
            props.get("district") or props.get("county"),
            props.get("city") or props.get("locality"),
            props.get("state"),
            props.get("postcode"),
            props.get("country") or "India",
        ]
        display_name = ", ".join(dict.fromkeys([p.strip() for p in parts if isinstance(p, str) and p.strip()]))

        if state not in ALLOWED_STATES and not _is_ap_ts_text(display_name):
            continue

        locations.append({"name": display_name, "lat": lat, "lng": lng})
        if len(locations) >= 8:
            break

    return locations


def _search_nominatim(query):
    response = requests.get(
        "https://nominatim.openstreetmap.org/search",
        params={
            "q": query,
            "format": "jsonv2",
            "limit": 12,
            "addressdetails": 1,
            "countrycodes": "in",
            "viewbox": "76.70,19.95,84.85,12.60",
            "bounded": 1,
        },
        headers=HEADERS,
        timeout=10,
    )
    response.raise_for_status()

    locations = []
    for item in response.json() or []:
        lat, lng = float(item["lat"]), float(item["lon"])
        if not _in_ap_ts_bounds(lat, lng):
            continue
        address = item.get("address") or {}
        state = (address.get("state") or "").strip().lower()
        display_name = item.get("display_name", "")
        if state not in ALLOWED_STATES and not _is_ap_ts_text(display_name):
            continue
        locations.append({"name": display_name, "lat": lat, "lng": lng})
        if len(locations) >= 8:
            break

    return locations


@app.route("/api/search")
def search_location():
    """Search AP & TS villages, towns, cities, and places with typo tolerance."""

    query = request.args.get("q", "").strip()

    if len(query) < 2:
        return jsonify([])

    if len(query) > 200:
        return jsonify({
            "error": "Search query is too long."
        }), 400

    candidates = [query]
    if len(query) >= 6:
        candidates.append(query[:-1])
        candidates.append(query[:6])

    seen = set()
    merged = []

    for cand in candidates:
        for fn in (_search_photon, _search_nominatim):
            try:
                results = fn(cand)
            except (requests.RequestException, ValueError, KeyError) as error:
                app.logger.warning("Geocoder %s failed for '%s': %s", fn.__name__, cand, error)
                continue

            for loc in results:
                key = (loc["name"].lower(), round(loc["lat"], 3), round(loc["lng"], 3))
                if key not in seen:
                    seen.add(key)
                    merged.append(loc)
                    if len(merged) >= 8:
                        return jsonify(merged)
        if merged:
            break

    return jsonify(merged)


@app.route("/api/safe-places")
def get_safe_places():
    """Fetch nearby police stations, hospitals, pharmacies, and fuel stations via Overpass."""

    try:
        lat = float(request.args.get("lat", ""))
        lng = float(request.args.get("lng", ""))
        radius = int(request.args.get("radius", 5000))
    except (TypeError, ValueError):
        return jsonify({
            "error": "Invalid coordinates or radius."
        }), 400

    if not (-90 <= lat <= 90 and -180 <= lng <= 180):
        return jsonify({
            "error": "Coordinates out of range."
        }), 400

    category = (request.args.get("category") or "").strip().lower()
    if category and category not in ALLOWED_AMENITIES:
        return jsonify({
            "error": "Invalid category."
        }), 400

    radius = max(500, min(radius, 25000))

    if category == "pharmacy":
        amenity_filter = (
            f'nwr["amenity"="pharmacy"](around:{radius},{lat},{lng});'
            f'nwr["healthcare"="pharmacy"](around:{radius},{lat},{lng});'
            f'nwr["shop"="chemist"](around:{radius},{lat},{lng});'
        )
    elif category:
        amenity_filter = f'nwr["amenity"="{category}"](around:{radius},{lat},{lng});'
    else:
        amenity_filter = "\n      ".join(
            f'nwr["amenity"="{amenity}"](around:{radius},{lat},{lng});'
            for amenity in ("police", "hospital", "pharmacy", "fuel")
        )

    overpass_query = f"""
    [out:json][timeout:15];
    (
      {amenity_filter}
    );
    out center 60;
    """

    try:
        response = requests.post(
            "https://overpass-api.de/api/interpreter",
            data={"data": overpass_query},
            headers=HEADERS,
            timeout=20
        )
        response.raise_for_status()

        elements = response.json().get("elements", [])
        places = []

        for el in elements:
            center = el.get("center") or {}
            el_lat = el.get("lat", center.get("lat"))
            el_lng = el.get("lon", center.get("lon"))
            tags = el.get("tags") or {}
            amenity = tags.get("amenity")

            if el_lat is None or el_lng is None:
                continue

            is_pharmacy = (
                amenity == "pharmacy"
                or tags.get("healthcare") == "pharmacy"
                or tags.get("shop") == "chemist"
            )
            resolved_category = "pharmacy" if is_pharmacy else amenity

            if resolved_category not in ALLOWED_AMENITIES:
                continue
            if category and resolved_category != category:
                continue

            addr_parts = [
                tags.get("addr:housename"),
                tags.get("addr:street"),
                tags.get("addr:suburb") or tags.get("addr:neighbourhood"),
                tags.get("addr:city") or tags.get("addr:town") or tags.get("addr:village"),
                tags.get("addr:postcode"),
            ]
            address = ", ".join(dict.fromkeys([p.strip() for p in addr_parts if isinstance(p, str) and p.strip()]))
            operator = tags.get("operator") or tags.get("brand") or ""

            places.append({
                "id": f"{el.get('type', 'node')}-{el.get('id')}",
                "category": resolved_category,
                "name": tags.get("name") or operator or f"Unnamed {resolved_category}",
                "lat": float(el_lat),
                "lng": float(el_lng),
                "phone": tags.get("phone") or tags.get("contact:phone") or "",
                "address": address,
                "openingHours": tags.get("opening_hours") or "",
                "operator": operator,
            })

        return jsonify({"places": places})

    except (requests.RequestException, ValueError, KeyError) as error:
        app.logger.warning("Overpass safe places failed: %s", error)

        return jsonify({
            "error": "Nearby safe places are temporarily unavailable."
        }), 503


@app.route("/health")
def health():
    """Application health check."""

    return jsonify({
        "status": "running",
        "application": "SafeRoute",
        "timestamp": datetime.now(timezone.utc).isoformat()
    })


@app.errorhandler(404)
def not_found(error):
    return jsonify({
        "error": "Requested page or resource was not found."
    }), 404


@app.errorhandler(500)
def server_error(error):
    return jsonify({
        "error": "An internal server error occurred."
    }), 500


if __name__ == "__main__":
    app.run(
        host="0.0.0.0",
        port=int(os.environ.get("PORT",5000)),
        debug=False,
    )
