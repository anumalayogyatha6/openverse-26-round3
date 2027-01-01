
"use strict";

const journeyId = window.SAFEROUTE_JOURNEY_ID;

const $ = id => document.getElementById(id);

const storageKey = `saferoute-${journeyId}`;

const map = L.map("sharedMap").setView(
    [17.6868, 83.2185],
    13
);

L.tileLayer(
    "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    {
        maxZoom: 19,
        attribution: "&copy; OpenStreetMap contributors"
    }
).addTo(map);

let routeLayer = null;
let liveMarker = null;
let departureMarker = null;
let destinationMarker = null;
let journeyState = null;

const channel = "BroadcastChannel" in window
    ? new BroadcastChannel("saferoute-journeys")
    : null;

function haversine(a, b) {
    const R = 6371000;

    const radians = degrees => degrees * Math.PI / 180;

    const dLat = radians(b.lat - a.lat);
    const dLng = radians(b.lng - a.lng);

    const lat1 = radians(a.lat);
    const lat2 = radians(b.lat);

    const x =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(lat1) *
        Math.cos(lat2) *
        Math.sin(dLng / 2) ** 2;

    return 2 * R * Math.atan2(
        Math.sqrt(x),
        Math.sqrt(1 - x)
    );
}

function routeLength(coordinates) {
    let total = 0;

    for (let i = 1; i < coordinates.length; i++) {
        total += haversine(
            coordinates[i - 1],
            coordinates[i]
        );
    }

    return total;
}

function remainingRouteDistance(location, coordinates) {
    if (!coordinates.length) return 0;

    let closestIndex = 0;
    let closestDistance = Infinity;

    coordinates.forEach((point, index) => {
        const distance = haversine(location, point);

        if (distance < closestDistance) {
            closestDistance = distance;
            closestIndex = index;
        }
    });

    let remaining = closestDistance;

    for (let i = closestIndex + 1; i < coordinates.length; i++) {
        remaining += haversine(
            coordinates[i - 1],
            coordinates[i]
        );
    }

    return remaining;
}

function safeText(value) {
    return String(value || "Unavailable");
}

function stopPage(message) {
    $("trackingMessage").textContent = message;

    $("stopSharing").disabled = true;

    $("stopSharing").textContent = "Sharing stopped";
}

function updateJourney(state) {
    if (!state || state.journeyId !== journeyId) {
        return;
    }

    journeyState = state;

    if (!state.active) {
        stopPage("The journey owner has stopped sharing.");
        return;
    }

    const start = state.departure;
    const end = state.destination;
    const coordinates = state.routeCoordinates || [];
    const current = state.currentLocation;

    if (!start || !end || coordinates.length < 2) {
        $("trackingMessage").textContent =
            "Waiting for complete journey information.";

        return;
    }

    $("trackDeparture").textContent = safeText(start.name);
    $("trackDestination").textContent = safeText(end.name);

    if (!departureMarker) {
        departureMarker = L.marker([
            start.lat,
            start.lng
        ]).addTo(map).bindPopup("Departure");
    } else {
        departureMarker.setLatLng([start.lat, start.lng]);
    }

    if (!destinationMarker) {
        destinationMarker = L.marker([
            end.lat,
            end.lng
        ]).addTo(map).bindPopup("Destination");
    } else {
        destinationMarker.setLatLng([end.lat, end.lng]);
    }

    if (routeLayer) {
        map.removeLayer(routeLayer);
    }

    routeLayer = L.polyline(
        coordinates.map(point => [
            point.lat,
            point.lng
        ]),
        {
            color: "#059669",
            weight: 6,
            opacity: 0.85
        }
    ).addTo(map);

    if (current) {
        if (!liveMarker) {
            const icon = L.divIcon({
                className: "",
                html: '<div class="gps-marker"></div>',
                iconSize: [30, 30],
                iconAnchor: [15, 15]
            });

            liveMarker = L.marker(current, {
                icon,
                zIndexOffset: 1000
            }).addTo(map);

        } else {
            liveMarker.setLatLng(current);
        }

        const totalDistance = routeLength(coordinates);

        const remaining = remainingRouteDistance(
            current,
            coordinates
        );

        const progress = totalDistance > 0
            ? Math.max(
                0,
                Math.min(
                    100,
                    ((totalDistance - remaining) / totalDistance) * 100
                )
            )
            : 0;

        const remainingKm = remaining / 1000;

        const estimatedMinutes =
            remainingKm / 30 * 60;

        const eta = new Date(
            Date.now() + estimatedMinutes * 60000
        );

        $("progressPercent").textContent =
            `${Math.round(progress)}%`;

        $("progressBar").style.width =
            `${progress}%`;

        $("remainingDistance").textContent =
            `${remainingKm.toFixed(2)} km`;

        $("remainingTime").textContent =
            `${Math.ceil(estimatedMinutes)} min`;

        $("trackETA").textContent =
            eta.toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit"
            });

        $("trackingMessage").textContent =
            "Latest location update received.";

    } else {
        $("trackingMessage").textContent =
            "Waiting for the first GPS location update.";
    }

    const bounds = routeLayer.getBounds();

    if (bounds.isValid()) {
        map.fitBounds(bounds, {
            padding: [35, 35]
        });
    }
}

function readJourney() {
    try {
        const saved = localStorage.getItem(storageKey);

        if (!saved) {
            $("trackingMessage").textContent =
                "Journey information is unavailable in this browser.";

            return;
        }

        updateJourney(JSON.parse(saved));

    } catch (error) {
        console.error(error);

        $("trackingMessage").textContent =
            "Unable to read journey information.";
    }
}

// Receive live same-browser updates.
if (channel) {
    channel.addEventListener("message", event => {
        if (
            event.data?.type === "journey-update" &&
            event.data.state?.journeyId === journeyId
        ) {
            updateJourney(event.data.state);
        }

        if (
            event.data?.type === "journey-stop" &&
            event.data.journeyId === journeyId
        ) {
            stopPage("Journey sharing has stopped.");
        }
    });
}

// Listen to LocalStorage changes from other tabs.
window.addEventListener("storage", event => {
    if (event.key === storageKey) {
        if (event.newValue) {
            try {
                updateJourney(JSON.parse(event.newValue));
            } catch (error) {
                console.error(error);
            }
        } else {
            stopPage("Journey information was removed.");
        }
    }
});

// Stop sharing from the tracking page.
$("stopSharing").addEventListener("click", () => {
    if (!journeyState) {
        stopPage("No active journey found.");
        return;
    }

    const stoppedState = {
        ...journeyState,
        active: false,
        updatedAt: Date.now()
    };

    localStorage.setItem(
        storageKey,
        JSON.stringify(stoppedState)
    );

    if (channel) {
        channel.postMessage({
            type: "journey-stop",
            journeyId
        });
    }

    updateJourney(stoppedState);

    showStoppedMessage();
});

function showStoppedMessage() {
    $("trackingMessage").textContent =
        "Journey sharing has been stopped.";
}

readJourney();
