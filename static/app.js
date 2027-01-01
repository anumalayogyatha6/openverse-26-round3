"use strict";

const $ = (id) => document.getElementById(id);

// TomTom API key from MyTomTom (rotate/regenerate if exposed publicly)
const TOMTOM_API_KEY = "mOAjJWcsSG1QUKqSZ1MLSqZDVoahQP0S";

// Bounds covering Andhra Pradesh & Telangana only
const AP_TS_BOUNDS = L.latLngBounds(
    [12.60, 76.70],
    [19.95, 84.85]
);

const map = L.map("map", {
    zoomControl: false,
    minZoom: 6,
    maxZoom: 19,
    maxBounds: AP_TS_BOUNDS,
    maxBoundsViscosity: 1.0
}).setView([16.5, 80.5], 7);

const streetLayer = L.tileLayer(
    "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    { maxZoom: 19, attribution: "&copy; OpenStreetMap contributors" }
).addTo(map);

const satelliteLayer = L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    { maxZoom: 19, attribution: "Tiles &copy; Esri" }
);

const trafficLayer = L.tileLayer(
    `https://api.tomtom.com/traffic/map/4/tile/flow/relative0/{z}/{x}/{y}.png?key=${TOMTOM_API_KEY}`,
    { maxZoom: 19, opacity: 0.78, attribution: "Traffic &copy; TomTom" }
);

L.control.layers(
    { "Street Map": streetLayer, "Satellite Map": satelliteLayer },
    { "Live Traffic": trafficLayer },
    { position: "topright" }
).addTo(map);

let trafficVisible = false;
let trafficProbeMarker = null;
let checkedTrafficTarget = null;

L.control.zoom({ position: "bottomleft" }).addTo(map);

let departure = null;
let destination = null;
let routeCoordinates = [];
let routeLayer = null;
let startMarker = null;
let destinationMarker = null;
let gpsMarker = null;
let gpsCircle = null;
let gpsWatchId = null;
let navigationActive = false;
let activeNavSteps = [];
let activeStepIndex = 0;
let safetyAreas = [];
let journeyId = null;
let lastLowAccuracyToast = 0;
let nearbyAbortController = null;

// Safety buzzer state
let buzzerAudioCtx = null;
let buzzerMuted = false;
let lastBuzzerAt = 0;
const BUZZER_COOLDOWN_MS = 12000;

let currentMode = "driving";
let modeRoutes = {};

const safetyMarkers = [];
const safePlacesLayer = L.layerGroup().addTo(map);
let loadedSafePlaces = [];

const NEARBY_CATEGORIES = [
    { key: "hospital", label: "Hospitals", icon: "fa-hospital", color: "#dc2626" },
    { key: "pharmacy", label: "Pharmacies", icon: "fa-pills", color: "#059669" },
    { key: "police", label: "Police", icon: "fa-shield-halved", color: "#2563eb" },
    { key: "fuel", label: "Petrol / Fuel", icon: "fa-gas-pump", color: "#d97706" }
];

// Community Incident Reports
const userReportsLayer = L.layerGroup().addTo(map);
const REPORTS_STORAGE_KEY = "saferoute_user_reports";
const DEMO_SEEDED_KEY = "saferoute_demo_seeded_v1";
let pendingReportCoords = null;
let selectedReportSeverity = "moderate";

const channel = "BroadcastChannel" in window
    ? new BroadcastChannel("saferoute-journeys")
    : null;

let toastTimer = null;

const monitor = {
    previousDistance: null,
    increasingCount: 0,
    lastAlerts: {},
    dismissed: new Set()
};

const ALERT_COOLDOWN = 30000;
const OFF_ROUTE_METERS = 100;
const MAX_GPS_ACCURACY = 50;

const MODE_SPEEDS_KMH = {
    driving: null,
    cycling: 16,
    foot: 4.8
};

const INDIAN_I18N = {
    en: {
        findRoute: "Find SafeRoute",
        startNav: "Start Navigation",
        modeCar: "Car",
        modeBike: "Bike",
        modeWalk: "Walk",
        settingsTitle: "Language Preferences",
        settingsDesc: "Choose an Indian language for SafeRoute labels and route summaries.",
        langLabel: "Indian Language",
        toastLang: "Language updated to English.",
        departStep: "Start your journey",
        arriveStep: "You have reached your destination",
        continueStep: "Continue along"
    },
    te: {
        findRoute: "సేఫ్‌రూట్ కనుగొనండి",
        startNav: "నావిగేషన్ ప్రారంభించండి",
        modeCar: "కారు",
        modeBike: "బైక్",
        modeWalk: "నడక",
        settingsTitle: "భాషా ప్రాధాన్యతలు",
        settingsDesc: "లేబుల్స్ మరియు మార్గ వివరాల కోసం భారతీయ భాషను ఎంచుకోండి.",
        langLabel: "భారతీయ భాష",
        toastLang: "భాష తెలుగుకు మార్చబడింది.",
        departStep: "మీ ప్రయాణాన్ని ప్రారంభించండి",
        arriveStep: "మీరు గమ్యస్థానానికి చేరుకున్నారు",
        continueStep: "కొనసాగించండి"
    },
    hi: {
        findRoute: "सेफ़रूट खोजें",
        startNav: "नेविगेशन शुरू करें",
        modeCar: "कार",
        modeBike: "बाइक",
        modeWalk: "पैदल",
        settingsTitle: "भाषा प्राथमिकताएँ",
        settingsDesc: "लेबल और मार्ग सारांश के लिए भारतीय भाषा चुनें।",
        langLabel: "भारतीय भाषा",
        toastLang: "भाषा हिन्दी में बदल गई है।",
        departStep: "अपनी यात्रा शुरू करें",
        arriveStep: "आप अपने गंतव्य पर पहुँच गए हैं",
        continueStep: "आगे बढ़ें"
    },
    ta: {
        findRoute: "சேஃப்ரூட் தேடு",
        startNav: "வழிகாட்டலைத் தொடங்கு",
        modeCar: "கார்",
        modeBike: "பைக்",
        modeWalk: "நடை",
        settingsTitle: "மொழி விருப்பங்கள்",
        settingsDesc: "பாதை விவரங்களுக்கு இந்திய மொழியைத் தேர்ந்தெடுக்கவும்.",
        langLabel: "இந்திய மொழி",
        toastLang: "மொழி தமிழுக்கு மாற்றப்பட்டது.",
        departStep: "உங்கள் பயணத்தைத் தொடங்குங்கள்",
        arriveStep: "நீங்கள் இலக்கை அடைந்துவிட்டீர்கள்",
        continueStep: "தொடரவும்"
    },
    kn: {
        findRoute: "ಸೇಫ್‌ರೂಟ್ ಹುಡುಕಿ",
        startNav: "ನ್ಯಾವಿಗೇಷನ್ ಪ್ರಾರಂಭಿಸಿ",
        modeCar: "ಕಾರು",
        modeBike: "ಬೈಕ್",
        modeWalk: "ನಡಿಗೆ",
        settingsTitle: "ಭಾಷಾ ಆದ್ಯತೆಗಳು",
        settingsDesc: "ದಾರಿಯ ವಿವರಗಳಿಗಾಗಿ ಭಾರತೀಯ ಭಾಷೆಯನ್ನು ಆರಿಸಿ.",
        langLabel: "ಭಾರತೀಯ ಭಾಷೆ",
        toastLang: "ಭಾಷೆ ಕನ್ನಡಕ್ಕೆ ಬದಲಾಯಿಸಲಾಗಿದೆ.",
        departStep: "ನಿಮ್ಮ ಪ್ರಯಾಣವನ್ನು ಪ್ರಾರಂಭಿಸಿ",
        arriveStep: "ನೀವು ಗಮ್ಯಸ್ಥಾನವನ್ನು ತಲುಪಿದ್ದೀರಿ",
        continueStep: "ಮುಂದುವರಿಸಿ"
    },
    ml: {
        findRoute: "സേഫ്‌റൂട്ട് കണ്ടെത്തുക",
        startNav: "നാവിഗേഷൻ ആരംഭിക്കുക",
        modeCar: "കാർ",
        modeBike: "ബൈക്ക്",
        modeWalk: "നടത്തം",
        settingsTitle: "ഭാഷാ മുൻഗണനകൾ",
        settingsDesc: "റൂട്ട് വിവരങ്ങൾക്ക് ഒരു ഇന്ത്യൻ ഭാഷ തിരഞ്ഞെടുക്കുക.",
        langLabel: "ഇന്ത്യൻ ഭാഷ",
        toastLang: "ഭാഷ മലയാളത്തിലേക്ക് മാറ്റി.",
        departStep: "യാത്ര ആരംഭിക്കുക",
        arriveStep: "നിങ്ങൾ ലക്ഷ്യസ്ഥാനത്ത് എത്തി",
        continueStep: "തുടരുക"
    },
    mr: {
        findRoute: "सेफरूट शोधा",
        startNav: "नेव्हिगेशन सुरू करा",
        modeCar: "कार",
        modeBike: "बाईक",
        modeWalk: "चालत",
        settingsTitle: "भाषा प्राधान्ये",
        settingsDesc: "मार्ग माहितीसाठी भारतीय भाषा निवडा.",
        langLabel: "भारतीय भाषा",
        toastLang: "भाषा मराठीत बदलली आहे.",
        departStep: "तुमचा प्रवास सुरू करा",
        arriveStep: "तुम्ही गंतव्यस्थानी पोहोचला आहात",
        continueStep: "पुढे सुरू ठेवा"
    },
    bn: {
        findRoute: "সেফরুট খুঁজুন",
        startNav: "নেভিগেশন শুরু করুন",
        modeCar: "গাড়ি",
        modeBike: "বাইক",
        modeWalk: "হাঁটা",
        settingsTitle: "ভাষা পছন্দ",
        settingsDesc: "রুট সারসংক্ষেপের জন্য ভারতীয় ভাষা নির্বাচন করুন।",
        langLabel: "ভারতীয় ভাষা",
        toastLang: "ভাষা বাংলায় পরিবর্তন হয়েছে।",
        departStep: "যাত্রা শুরু করুন",
        arriveStep: "আপনি গন্তব্যে পৌঁছেছেন",
        continueStep: "এগিয়ে যান"
    },
    gu: {
        findRoute: "સેફરૂટ શોધો",
        startNav: "નેવિગેશન શરૂ કરો",
        modeCar: "કાર",
        modeBike: "બાઈક",
        modeWalk: "ચાલવું",
        settingsTitle: "ભાષા પસંદગીઓ",
        settingsDesc: "રૂટ સારાંશ માટે ભારતીય ભાષા પસંદ કરો.",
        langLabel: "ભારતીય ભાષા",
        toastLang: "ભાષા ગુજરાતીમાં બદલાઈ છે.",
        departStep: "તમારી યાત્રા શરૂ કરો",
        arriveStep: "તમે ગંતવ્ય સ્થાને પહોંચી ગયા છો",
        continueStep: "આગળ વધો"
    }
};

function isOfflineMode() {
    const toggle = $("onlineToggle");
    return (toggle && !toggle.checked) || navigator.onLine === false;
}

function setPlacesOnlyMode(enabled) {
    document.body.classList.toggle("places-only-mode", Boolean(enabled));
    if (!enabled) {
        setTimeout(() => map.invalidateSize(), 120);
    }
}

function openOnlyPanel(panelName) {
    const searchPanel = document.querySelector(".search-panel");
    const overviewPanel = $("overviewPanel");
    const trafficPanel = $("trafficPanel");
    const safetyPanel = $("safetyPanel");
    const panelOverlay = $("panelOverlay");
    const settingsPanel = $("settingsPanel");
    const settingsOverlay = $("settingsOverlay");
    const routeCard = $("routeCard");

    searchPanel?.classList.add("hidden");
    overviewPanel?.classList.add("hidden");
    trafficPanel?.classList.add("hidden");
    routeCard?.classList.add("hidden");

    safetyPanel?.classList.remove("open");
    panelOverlay?.classList.remove("active");

    settingsPanel?.classList.add("hidden");
    settingsOverlay?.classList.remove("active");

    setPlacesOnlyMode(panelName === "safety");

    if (panelName === "search") {
        searchPanel?.classList.remove("hidden");
    } else if (panelName === "overview") {
        updateOverviewTrip();
        overviewPanel?.classList.remove("hidden");
    } else if (panelName === "traffic") {
        syncTrafficOverlayButton();
        trafficPanel?.classList.remove("hidden");
    } else if (panelName === "safety") {
        safetyPanel?.classList.add("open");
        panelOverlay?.classList.add("active");
    } else if (panelName === "settings") {
        settingsPanel?.classList.remove("hidden");
        settingsOverlay?.classList.add("active");
    } else if (panelName === "route") {
        routeCard?.classList.remove("hidden");
    }
}

function resetSidebarAndPanels() {
    setSidebarCollapsed(true);
    setActiveMenu(null);
    openOnlyPanel("none");
}

function getLangPack() {
    const code = localStorage.getItem("saferoute_lang") || "en";
    return INDIAN_I18N[code] ? code : "en";
}

function applyLanguage(lang) {
    const code = INDIAN_I18N[lang] ? lang : "en";
    const t = INDIAN_I18N[code];
    localStorage.setItem("saferoute_lang", code);
    if ($("langSelect")) $("langSelect").value = code;
    if ($("settingsTitle")) $("settingsTitle").textContent = t.settingsTitle;
    if ($("settingsDesc")) $("settingsDesc").textContent = t.settingsDesc;
    if ($("langLabel")) $("langLabel").textContent = t.langLabel;
    if ($("modeCarLabel")) $("modeCarLabel").textContent = t.modeCar;
    if ($("modeBikeLabel")) $("modeBikeLabel").textContent = t.modeBike;
    if ($("modeWalkLabel")) $("modeWalkLabel").textContent = t.modeWalk;
    if ($("startNavigation")) {
        $("startNavigation").innerHTML = `<i class="fa-solid fa-location-arrow"></i> ${t.startNav}`;
    }
    if ($("findRoute") && !$("findRoute").disabled) {
        $("findRoute").innerHTML = `<i class="fa-solid fa-route"></i> ${t.findRoute}`;
    }
}

function showToast(message) {
    const toast = $("toast");
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("show"), 3000);
}

function escapeHTML(value) {
    return String(value ?? "").replace(
        /[&<>"']/g,
        char => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#039;"
        })[char]
    );
}

function haversine(a, b) {
    const R = 6371000;
    const radians = degrees => degrees * Math.PI / 180;
    const dLat = radians(b.lat - a.lat);
    const dLng = radians(b.lng - a.lng);
    const lat1 = radians(a.lat);
    const lat2 = radians(b.lat);
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

function distanceToRoute(point, coordinates) {
    if (!coordinates.length) return Infinity;
    if (coordinates.length === 1) return haversine(point, coordinates[0]);
    const R = 6371000;
    const scaleLat = Math.PI / 180 * R;
    const scaleLng = scaleLat * Math.cos(point.lat * Math.PI / 180);
    let minimum = Infinity;
    for (let i = 0; i < coordinates.length - 1; i++) {
        const a = { x: (coordinates[i].lng - point.lng) * scaleLng, y: (coordinates[i].lat - point.lat) * scaleLat };
        const b = { x: (coordinates[i + 1].lng - point.lng) * scaleLng, y: (coordinates[i + 1].lat - point.lat) * scaleLat };
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const length = dx * dx + dy * dy;
        const t = length ? Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / length)) : 0;
        minimum = Math.min(minimum, Math.hypot(a.x + t * dx, a.y + t * dy));
    }
    return minimum;
}

function resetMonitor() {
    monitor.previousDistance = null;
    monitor.increasingCount = 0;
    monitor.lastAlerts = {};
    monitor.dismissed.clear();
}

function clearActiveRouteState() {
    routeCoordinates = [];
    activeNavSteps = [];
    activeStepIndex = 0;
    modeRoutes = {};
    if (routeLayer) {
        map.removeLayer(routeLayer);
        routeLayer = null;
    }
    $("routeCard")?.classList.add("hidden");
    resetMonitor();
}

function updateOverviewTrip() {
    const depEl = $("overviewDeparture");
    const arrEl = $("overviewArrival");
    if (depEl) depEl.textContent = departure ? departure.name : "Not selected yet";
    if (arrEl) arrEl.textContent = destination ? destination.name : "Not selected yet";
}

function setLocation(type, location) {
    const selected = { lat: Number(location.lat), lng: Number(location.lng), name: location.name };
    if (!Number.isFinite(selected.lat) || !Number.isFinite(selected.lng) || Math.abs(selected.lat) > 90 || Math.abs(selected.lng) > 180) {
        return showToast("Invalid location coordinates.");
    }
    if (!AP_TS_BOUNDS.contains([selected.lat, selected.lng])) {
        return showToast("Please choose a location within Andhra Pradesh or Telangana.");
    }
    clearActiveRouteState();
    if (type === "departure") {
        departure = selected;
        $("departure").value = selected.name;
        if (startMarker) map.removeLayer(startMarker);
        startMarker = L.marker([selected.lat, selected.lng]).addTo(map).bindPopup("Departure");
    } else {
        destination = selected;
        $("destination").value = selected.name;
        if (destinationMarker) map.removeLayer(destinationMarker);
        destinationMarker = L.marker([selected.lat, selected.lng]).addTo(map).bindPopup("Arrival");
    }
    updateOverviewTrip();
    map.setView([selected.lat, selected.lng], 14);
}

async function searchLocation(query) {
    if (isOfflineMode()) return [];
    const response = await fetch(`/api/search?q=${encodeURIComponent(query)}`);
    if (!response.ok) throw new Error("Location search unavailable.");
    return response.json();
}

function setupAutocomplete(inputId, listId, type) {
    const input = $(inputId);
    const list = $(listId);
    let timer;
    let controller;

    input.addEventListener("input", () => {
        clearTimeout(timer);
        if (controller) controller.abort();
        const query = input.value.trim();
        list.innerHTML = "";
        list.classList.remove("active");
        if (type === "departure") departure = null;
        else destination = null;
        updateOverviewTrip();
        if (query.length < 2) return;
        if (isOfflineMode()) return showToast("Offline mode — search requires Online connection.");

        timer = setTimeout(async () => {
            controller = new AbortController();
            try {
                const results = await searchLocation(query);
                list.innerHTML = "";
                if (!Array.isArray(results)) return;
                results.forEach(item => {
                    const el = document.createElement("div");
                    el.className = "suggestion-item";
                    el.textContent = item.name;
                    el.addEventListener("click", () => {
                        setLocation(type, item);
                        list.classList.remove("active");
                        list.innerHTML = "";
                    });
                    list.appendChild(el);
                });
                if (results.length) list.classList.add("active");
            } catch (error) {
                if (error.name !== "AbortError") console.error(error);
            }
        }, 350);
    });

    document.addEventListener("click", event => {
        if (!input.contains(event.target) && !list.contains(event.target)) {
            list.classList.remove("active");
        }
    });
}

setupAutocomplete("departure", "departureSuggestions", "departure");
setupAutocomplete("destination", "destinationSuggestions", "destination");

async function fetchOsrmProfile(profile) {
    const url =
        `https://router.project-osrm.org/route/v1/${profile}/` +
        `${departure.lng},${departure.lat};${destination.lng},${destination.lat}` +
        `?overview=full&geometries=geojson&steps=true&alternatives=true`;
    const response = await fetch(url);
    if (!response.ok) return [];
    const data = await response.json();
    return data.code === "Ok" && Array.isArray(data.routes) ? data.routes : [];
}

function analyzeRouteSafety(route) {
    const coords = route.geometry.coordinates.map(p => ({ lat: p[1], lng: p[0] }));
    const userReports = loadStoredReports();
    const recentCutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;

    let incidents = 0;
    let highCount = 0;
    let modCount = 0;
    let matchedReports = 0;

    safetyAreas.forEach(area => {
        const near = coords.some((pt, i) =>
            i % 2 === 0 && haversine(pt, area.center) <= (area.radiusMeters || 400)
        );
        if (!near) return;

        incidents += (area.accidents?.count || 0) + (area.crime?.count || 0) + (area.womensSafety?.reportedIncidents || 0);
        if (area.safetyIndicator === "lower") highCount++;
        else if (area.safetyIndicator === "moderate") modCount++;
    });

    userReports.forEach(report => {
        if (!Number.isFinite(Number(report.lat)) || !Number.isFinite(Number(report.lng))) return;
        const ptReport = { lat: Number(report.lat), lng: Number(report.lng) };
        const near = coords.some((pt, i) => i % 2 === 0 && haversine(pt, ptReport) <= 600);
        if (!near) return;

        const isRecent = Number(report.createdAt) >= recentCutoff;
        matchedReports += 1;
        incidents += 1;
        if (report.severity === "high") highCount += isRecent ? 2.5 : 1.5;
        else if (report.severity === "moderate") modCount += isRecent ? 1.2 : 0.7;
    });

    const score = Math.max(10, Math.min(95, Math.round(92 - incidents * 6 - highCount * 18 - modCount * 7)));
    const level = score >= 70 ? "low" : score >= 45 ? "mod" : "high";
    const label = level === "low" ? "Low risk" : level === "mod" ? "Moderate risk" : "High risk";

    const highPct = Math.min(85, Math.round(highCount * 24));
    const modPct = Math.min(60, Math.round(modCount * 18));
    const lowPct = Math.max(10, 100 - highPct - modPct);

    const viaNames = (route.legs?.[0]?.steps || [])
        .map(s => s.name)
        .filter((n, i, arr) => n && arr.indexOf(n) === i)
        .slice(0, 2)
        .join(" and ");

    return {
        score,
        level,
        label,
        incidents,
        matchedReports,
        via: viaNames || "Main road",
        bars: { lowPct, modPct, highPct }
    };
}

function renderRouteOptions(routes) {
    const listEl = $("routeOptionsList");
    if (!listEl) return;
    const analyzed = routes.map((route, idx) => ({ route, idx, letter: String.fromCharCode(65 + idx), ...analyzeRouteSafety(route) }));
    const safestIdx = analyzed.reduce((best, r) => (r.score > best.score ? r : best), analyzed[0]).idx;
    const fastestIdx = analyzed.reduce((best, r) => (r.route.duration < best.route.duration ? r : best), analyzed[0]).idx;

    listEl.innerHTML = analyzed.map(item => {
        const km = (item.route.distance / 1000).toFixed(1);
        const mins = Math.max(1, Math.ceil(item.route.duration / 60));
        const eta = new Date(Date.now() + item.route.duration * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
        const badge = item.idx === safestIdx
            ? `<span class="route-opt-badge badge-safe">Comparatively safer</span>`
            : item.idx === fastestIdx ? `<span class="route-opt-badge badge-fast">Fastest</span>` : "";
        const reportWarning = item.matchedReports > 0
            ? `<span class="risk-pill high">${item.matchedReports} report${item.matchedReports > 1 ? "s" : ""} nearby</span>`
            : "";

        return `
            <div class="route-option-card ${item.idx === safestIdx ? "recommended selected" : ""}" data-idx="${item.idx}">
                <div class="route-opt-top">
                    <div>
                        <div class="route-opt-title">Route ${item.letter} ${badge}</div>
                        <div class="route-opt-via">via ${escapeHTML(item.via)}</div>
                    </div>
                    <div class="route-opt-score score-${item.level}"><strong>${item.score}</strong>/100<small>safety score</small></div>
                </div>
                <div class="risk-bar">
                    <div class="risk-seg-low" style="width:${item.bars.lowPct}%"></div>
                    <div class="risk-seg-mod" style="width:${item.bars.modPct}%"></div>
                    <div class="risk-seg-high" style="width:${item.bars.highPct}%"></div>
                </div>
                <div class="route-opt-meta">
                    <span>${km} km</span><span>${mins} min</span>
                    <span class="risk-pill ${item.level}">${item.label}</span>
                    ${reportWarning}
                    <span>${item.incidents} incidents</span>
                </div>
                <div class="route-opt-footer"><span>Arrives ${eta}</span><button type="button" class="select-route-btn">Select route</button></div>
            </div>
        `;
    }).join("");

    listEl.querySelectorAll(".route-option-card").forEach(card => {
        card.addEventListener("click", () => {
            listEl.querySelectorAll(".route-option-card").forEach(c => c.classList.remove("selected"));
            card.classList.add("selected");
            modeRoutes.driving = analyzed[Number(card.dataset.idx)].route;
            renderSelectedMode("driving");
        });
    });
}

function getModeDurationSeconds(route, mode) {
    if (mode === "driving" && Number.isFinite(route.duration)) return route.duration;
    return ((route.distance || 0) / 1000 / (MODE_SPEEDS_KMH[mode] ?? 16)) * 3600;
}

function buildNavSteps(legs) {
    const t = INDIAN_I18N[getLangPack()];
    return (legs || []).flatMap(leg => leg.steps || []).map((step, idx) => {
        const loc = step.maneuver?.location;
        const instruction = step.maneuver?.type === "depart" ? t.departStep : step.maneuver?.type === "arrive" ? t.arriveStep : `${t.continueStep} ${step.name || "road"}`;
        return { index: idx, instruction, distance: step.distance || 0, lat: Array.isArray(loc) ? loc[1] : null, lng: Array.isArray(loc) ? loc[0] : null };
    });
}

function updateNavHud(currentLoc) {
    const hud = $("navHudBanner");
    if (!hud || !navigationActive || !activeNavSteps.length) return;
    if (currentLoc) {
        const nextStep = activeNavSteps[activeStepIndex];
        if (nextStep && Number.isFinite(nextStep.lat) && Number.isFinite(nextStep.lng) && haversine(currentLoc, { lat: nextStep.lat, lng: nextStep.lng }) < 60 && activeStepIndex < activeNavSteps.length - 1) {
            activeStepIndex += 1;
        }
    }
    const step = activeNavSteps[activeStepIndex] || activeNavSteps[0];
    const remainingKm = destination && currentLoc ? (haversine(currentLoc, destination) / 1000).toFixed(1) : ($("distanceValue")?.textContent || "--");
    if ($("navHudInstruction")) $("navHudInstruction").textContent = step.instruction;
    if ($("navHudSub")) $("navHudSub").textContent = `${remainingKm} km left · ETA ${$("etaValue")?.textContent || "--"}`;
}

function renderSelectedMode(mode) {
    currentMode = mode;
    document.querySelectorAll(".mode-pill").forEach(btn => btn.classList.toggle("active", btn.dataset.mode === mode));
    const route = modeRoutes[mode] || modeRoutes.driving;
    if (!route) return;
    routeCoordinates = route.geometry.coordinates.map(point => ({ lat: point[1], lng: point[0] }));
    activeNavSteps = buildNavSteps(route.legs);
    activeStepIndex = 0;
    if (routeLayer) map.removeLayer(routeLayer);
    routeLayer = L.polyline(routeCoordinates.map(p => [p.lat, p.lng]), { color: mode === "foot" ? "#0f766e" : mode === "cycling" ? "#0284c7" : "#059669", weight: 6, opacity: 0.85 }).addTo(map);
    map.fitBounds(routeLayer.getBounds(), { padding: [40, 40] });
    const durationSec = getModeDurationSeconds(route, mode);
    $("distanceValue").textContent = (route.distance / 1000).toFixed(2) + " km";
    $("durationValue").textContent = Math.max(1, Math.ceil(durationSec / 60)) + " min";
    $("etaValue").textContent = new Date(Date.now() + durationSec * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    displayDirections(route.legs);
}

async function loadAllTravelModes() {
    const carRoutes = await fetchOsrmProfile("driving");
    if (!carRoutes.length) throw new Error("No route found.");
    const carRoute = carRoutes[0];
    const walkRoute = (await fetchOsrmProfile("foot"))[0] || carRoute;
    modeRoutes = { driving: carRoute, cycling: carRoute, foot: walkRoute };
    renderRouteOptions(carRoutes);
    if ($("modeCarMeta")) $("modeCarMeta").textContent = `${(carRoute.distance / 1000).toFixed(1)} km · ${Math.max(1, Math.ceil(getModeDurationSeconds(carRoute, "driving") / 60))}m`;
    if ($("modeBikeMeta")) $("modeBikeMeta").textContent = `${(carRoute.distance / 1000).toFixed(1)} km · ${Math.max(1, Math.ceil(getModeDurationSeconds(carRoute, "cycling") / 60))}m`;
    if ($("modeWalkMeta")) $("modeWalkMeta").textContent = `${(walkRoute.distance / 1000).toFixed(1)} km · ${Math.max(1, Math.ceil(getModeDurationSeconds(walkRoute, "foot") / 60))}m`;
    renderSelectedMode(currentMode);
}

async function calculateRoute() {
    if (isOfflineMode()) return showToast("Offline mode — turn Online back on to calculate routes.");
    if (!departure || !destination) return showToast("Select both departure and arrival.");
    const button = $("findRoute");
    button.disabled = true;
    button.textContent = "Calculating route...";
    try {
        await loadAllTravelModes();
        openOnlyPanel("route");
        resetMonitor();
        showToast("Route calculated successfully.");
    } catch (error) {
        console.error(error);
        showToast(error.message || "Unable to calculate route.");
    } finally {
        button.disabled = false;
        applyLanguage(getLangPack());
    }
}

document.querySelectorAll(".mode-pill").forEach(btn => {
    btn.addEventListener("click", () => {
        if (modeRoutes[btn.dataset.mode]) renderSelectedMode(btn.dataset.mode);
    });
});

function displayDirections(legs) {
    const list = $("directionsList");
    const t = INDIAN_I18N[getLangPack()];
    list.innerHTML = "";
    legs.flatMap(leg => leg.steps || []).forEach((step, index) => {
        const li = document.createElement("li");
        const instruction = step.maneuver?.type === "depart" ? t.departStep : step.maneuver?.type === "arrive" ? t.arriveStep : `${t.continueStep} ${step.name || "road"}`;
        li.textContent = `${index + 1}. ${instruction} (${(step.distance / 1000).toFixed(2)} km)`;
        list.appendChild(li);
    });
}

$("findRoute").addEventListener("click", calculateRoute);
$("closeRoute").addEventListener("click", () => openOnlyPanel("none"));

function updateGPS(position) {
    const location = { lat: position.coords.latitude, lng: position.coords.longitude };
    const accuracy = position.coords.accuracy;
    if (!Number.isFinite(accuracy) || accuracy > MAX_GPS_ACCURACY) {
        if (navigationActive && Date.now() - lastLowAccuracyToast > 30000) {
            lastLowAccuracyToast = Date.now();
            showToast("GPS accuracy is currently too low.");
        }
        return;
    }
    if (!gpsMarker) {
        const icon = L.divIcon({ className: "", html: '<div class="gps-marker"></div>', iconSize: [30, 30], iconAnchor: [15, 15] });
        gpsMarker = L.marker(location, { icon, zIndexOffset: 1000 }).addTo(map);
        gpsCircle = L.circle(location, { radius: accuracy, color: "#0ea5e9", fillOpacity: 0.08 }).addTo(map);
    } else {
        gpsMarker.setLatLng(location);
        gpsCircle.setLatLng(location);
        gpsCircle.setRadius(accuracy);
    }
    if (navigationActive && routeCoordinates.length) {
        map.panTo(location, { animate: true });
        updateNavHud(location);
        checkDeviation(location, accuracy);
    }
    if (journeyId && $("shareJourney").checked) publishJourney(location);
}

function startGPSTracking() {
    if (!navigator.geolocation || gpsWatchId !== null) return;
    gpsWatchId = navigator.geolocation.watchPosition(
        updateGPS,
        error => showToast(({ 1: "Location permission denied.", 2: "GPS location unavailable.", 3: "GPS request timed out." })[error.code] || "GPS error."),
        { enableHighAccuracy: true, maximumAge: 2000, timeout: 15000 }
    );
}

function stopGPSTracking() {
    if (gpsWatchId !== null) {
        navigator.geolocation.clearWatch(gpsWatchId);
        gpsWatchId = null;
    }
}

$("useCurrentLocation").addEventListener("click", () => {
    if (!navigator.geolocation) return showToast("GPS is not supported.");
    navigator.geolocation.getCurrentPosition(
        position => {
            setLocation("destination", { lat: position.coords.latitude, lng: position.coords.longitude, name: "My current location" });
            startGPSTracking();
            showToast("Current location set as arrival.");
        },
        () => showToast("Please allow location permission."),
        { enableHighAccuracy: true, timeout: 15000 }
    );
});

$("recenterButton").addEventListener("click", () => {
    if (gpsMarker) map.setView(gpsMarker.getLatLng(), 16);
    else {
        startGPSTracking();
        showToast("Requesting your current location.");
    }
});

function unlockSafetyBuzzer() {
    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        buzzerAudioCtx = buzzerAudioCtx || new AudioCtx();
        if (buzzerAudioCtx.state === "suspended") buzzerAudioCtx.resume();
    } catch {}
}

function playSafetyBuzzer(pattern = "off-route") {
    if (buzzerMuted || Date.now() - lastBuzzerAt < BUZZER_COOLDOWN_MS) return;
    lastBuzzerAt = Date.now();
    try {
        unlockSafetyBuzzer();
        if (!buzzerAudioCtx) return;
        const freqs = pattern === "unsafe" ? [740, 520, 740] : [580, 440];
        let offset = 0;
        freqs.forEach(freq => {
            const osc = buzzerAudioCtx.createOscillator();
            const gain = buzzerAudioCtx.createGain();
            osc.type = "sawtooth";
            osc.frequency.setValueAtTime(freq, buzzerAudioCtx.currentTime + offset);
            gain.gain.setValueAtTime(0.001, buzzerAudioCtx.currentTime + offset);
            gain.gain.exponentialRampToValueAtTime(0.12, buzzerAudioCtx.currentTime + offset + 0.03);
            gain.gain.exponentialRampToValueAtTime(0.001, buzzerAudioCtx.currentTime + offset + 0.22);
            osc.connect(gain);
            gain.connect(buzzerAudioCtx.destination);
            osc.start(buzzerAudioCtx.currentTime + offset);
            osc.stop(buzzerAudioCtx.currentTime + offset + 0.24);
            offset += 0.28;
        });
    } catch (err) {
        console.warn("Buzzer playback skipped:", err);
    }
}

function speakSafetyWarning(text) {
    if (buzzerMuted || !("speechSynthesis" in window)) return;
    try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        utter.rate = 1.0;
        window.speechSynthesis.speak(utter);
    } catch {}
}

function createAlert(type, message, buzzerPattern = "off-route") {
    if (monitor.dismissed.has(type)) return;
    const now = Date.now();
    if (now - (monitor.lastAlerts[type] || 0) < ALERT_COOLDOWN) return;
    monitor.lastAlerts[type] = now;
    $("alertMessage").textContent = message;
    $("alertBanner").classList.remove("hidden");
    $("alertBanner").dataset.type = type;
    playSafetyBuzzer(buzzerPattern);
    speakSafetyWarning(message);
}

function checkDeviation(location, accuracy) {
    if (accuracy > MAX_GPS_ACCURACY) return;
    const lowerZone = safetyAreas.find(area => area.safetyIndicator === "lower" && haversine(location, area.center) <= area.radiusMeters);
    if (lowerZone) return createAlert("lower-safety-zone", "Be safe and drive slow — you are entering a less safe area. Recalculate or stay alert.", "unsafe");
    if (distanceToRoute(location, routeCoordinates) > OFF_ROUTE_METERS) return createAlert("off-route", "Wrong road! You moved off your selected route onto another road — be safe, drive slow, and recalculate.", "off-route");
    const destinationDistance = haversine(location, destination);
    if (monitor.previousDistance !== null) {
        if (destinationDistance - monitor.previousDistance > 25) monitor.increasingCount++;
        else monitor.increasingCount = 0;
    }
    monitor.previousDistance = destinationDistance;
    if (monitor.increasingCount >= 3) createAlert("wrong-direction", "Check your direction — be safe and drive slow.", "off-route");
}

$("toggleBuzzerMute")?.addEventListener("click", () => {
    buzzerMuted = !buzzerMuted;
    const icon = $("toggleBuzzerMute")?.querySelector("i");
    if (icon) icon.className = buzzerMuted ? "fa-solid fa-volume-xmark" : "fa-solid fa-volume-high";
    if (buzzerMuted && "speechSynthesis" in window) window.speechSynthesis.cancel();
    showToast(buzzerMuted ? "Safety buzzer muted." : "Safety buzzer enabled.");
});

$("dismissAlert").addEventListener("click", () => {
    const type = $("alertBanner").dataset.type;
    if (type) monitor.dismissed.add(type);
    $("alertBanner").classList.add("hidden");
});

$("recalculateRoute").addEventListener("click", () => {
    $("alertBanner").classList.add("hidden");
    monitor.previousDistance = null;
    monitor.increasingCount = 0;
    calculateRoute();
});

function stopNavigationMode() {
    navigationActive = false;
    $("navHudBanner")?.classList.add("hidden");
    $("navigationStatus")?.classList.add("hidden");
    openOnlyPanel("none");
    showToast("Navigation stopped.");
}

$("startNavigation").addEventListener("click", () => {
    if (!routeCoordinates.length) return showToast("Calculate a route first.");
    unlockSafetyBuzzer();
    navigationActive = true;
    activeStepIndex = 0;
    resetMonitor();
    startGPSTracking();
    setSidebarCollapsed(true);
    openOnlyPanel("none");
    $("navHudBanner")?.classList.remove("hidden");
    $("navigationStatus")?.classList.remove("hidden");
    const startPt = gpsMarker ? gpsMarker.getLatLng() : departure;
    if (startPt) map.setView(startPt, 16, { animate: true });
    updateNavHud(startPt);
    showToast("Navigation started.");
});

$("stopNavigation").addEventListener("click", stopNavigationMode);
$("navHudStop")?.addEventListener("click", stopNavigationMode);

// COMMUNITY INCIDENT REPORTS

function loadStoredReports() {
    try {
        const parsed = JSON.parse(localStorage.getItem(REPORTS_STORAGE_KEY) || "[]");
        return Array.isArray(parsed) ? parsed : [];
    } catch { return []; }
}

function saveStoredReports(reports) {
    localStorage.setItem(REPORTS_STORAGE_KEY, JSON.stringify(reports));
}

function seedDemoReports() {
    if (localStorage.getItem(DEMO_SEEDED_KEY) === "1") return;
    const now = Date.now();
    const center = map?.getCenter ? map.getCenter() : { lat: 18.571, lng: 83.362 };
    const demoReports = [
        {
            id: "demo-streetlight-1",
            category: "Streetlight Issue",
            severity: "high",
            locationName: "Bypass Junction, Bobbili",
            description: "3 streetlights out along the evening stretch.",
            lat: center.lat + 0.004,
            lng: center.lng + 0.003,
            createdAt: now - 2 * 3600 * 1000
        },
        {
            id: "demo-hazard-2",
            category: "Road Hazard / Accident",
            severity: "moderate",
            locationName: "Old Bus Stand Approach",
            description: "Uneven patch and loose gravel near turn.",
            lat: center.lat - 0.003,
            lng: center.lng + 0.005,
            createdAt: now - 18 * 3600 * 1000
        },
        {
            id: "demo-unsafe-3",
            category: "Unsafe Situation",
            severity: "low",
            locationName: "Station Road Underpass",
            description: "Dimly lit side lane after 9 PM; stay on main road.",
            lat: center.lat - 0.005,
            lng: center.lng - 0.004,
            createdAt: now - 3 * 86400 * 1000
        }
    ];
    const existing = loadStoredReports().filter(r => !String(r.id).startsWith("demo-"));
    saveStoredReports([...demoReports, ...existing]);
    localStorage.setItem(DEMO_SEEDED_KEY, "1");
}

function renderUserReportMarkers() {
    userReportsLayer.clearLayers();
    loadStoredReports().forEach(r => {
        if (!Number.isFinite(Number(r.lat)) || !Number.isFinite(Number(r.lng))) return;
        const color = r.severity === "high" ? "#dc2626" : r.severity === "low" ? "#16a34a" : "#ea580c";
        L.circleMarker([r.lat, r.lng], { radius: 9, color: "#ffffff", weight: 2, fillColor: color, fillOpacity: 0.95 })
            .addTo(userReportsLayer)
            .bindPopup(`<strong>${escapeHTML(r.category)}</strong> (${escapeHTML(r.severity)})<br>${escapeHTML(r.locationName || "Reported location")}<br><small>${escapeHTML(r.description || "")}</small>`);
    });
}

function openIncidentReportPanel() {
    $("safetyAreaName").textContent = "Report unsafe situations, streetlight or road issues";
    const reports = loadStoredReports();
    const listHtml = reports.length
        ? reports.map((r, idx) => `
            <div class="safety-record">
                <strong>${escapeHTML(r.category)}</strong>
                <div class="report-card-meta">${escapeHTML(r.severity.toUpperCase())} · ${escapeHTML(r.locationName || "Pinned location")} · ${escapeHTML(new Date(r.createdAt).toLocaleString())}</div>
                <p>${escapeHTML(r.description || "No details provided.")}</p>
                <div class="safe-actions">
                    <button type="button" class="safe-locate-btn report-locate-btn" data-idx="${idx}"><i class="fa-solid fa-location-dot"></i> Locate</button>
                    <button type="button" class="report-delete-btn" data-idx="${idx}"><i class="fa-solid fa-trash"></i> Remove</button>
                </div>
            </div>
        `).join("")
        : `<p class="empty-message">No community reports submitted yet.</p>`;

    $("safetyContent").innerHTML = `
        <section class="safety-section">
            <h3>Submit a Report</h3>
            <form id="incidentReportForm" class="report-form">
                <div>
                    <label for="reportCategory">Issue Type</label>
                    <select id="reportCategory">
                        <option value="Streetlight Issue">Streetlight Issue</option>
                        <option value="Unsafe Situation">Unsafe Situation</option>
                        <option value="Suspicious Activity">Suspicious Activity</option>
                        <option value="Harassment / Eve-teasing">Harassment / Eve-teasing</option>
                        <option value="Road Hazard / Accident">Road Hazard / Accident</option>
                        <option value="Other">Other</option>
                    </select>
                </div>
                <div>
                    <label for="reportLocation">Location</label>
                    <div class="report-loc-row">
                        <input type="text" id="reportLocation" placeholder="Area name or use GPS" value="${pendingReportCoords ? `${pendingReportCoords.lat.toFixed(4)}, ${pendingReportCoords.lng.toFixed(4)}` : ""}">
                        <button type="button" id="reportUseGpsBtn" class="report-gps-btn"><i class="fa-solid fa-crosshairs"></i> GPS</button>
                    </div>
                </div>
                <div>
                    <label>Severity</label>
                    <div class="report-severity-row">
                        <button type="button" class="sev-btn${selectedReportSeverity === "low" ? " active" : ""}" data-sev="low">Low</button>
                        <button type="button" class="sev-btn${selectedReportSeverity === "moderate" ? " active" : ""}" data-sev="moderate">Moderate</button>
                        <button type="button" class="sev-btn${selectedReportSeverity === "high" ? " active" : ""}" data-sev="high">High</button>
                    </div>
                </div>
                <div>
                    <label for="reportDescription">Details</label>
                    <textarea id="reportDescription" placeholder="Describe what happened..."></textarea>
                </div>
                <button type="submit" class="primary-button" style="margin-top: 6px;"><i class="fa-solid fa-paper-plane"></i> Submit Report</button>
            </form>
        </section>
        <section class="safety-section"><h3>Submitted Reports (${reports.length})</h3>${listHtml}</section>
    `;

    $("safetyContent").querySelectorAll(".sev-btn").forEach(btn => {
        btn.addEventListener("click", () => {
            selectedReportSeverity = btn.dataset.sev;
            $("safetyContent").querySelectorAll(".sev-btn").forEach(b => b.classList.remove("active"));
            btn.classList.add("active");
        });
    });

    $("reportUseGpsBtn")?.addEventListener("click", () => {
        if (gpsMarker) {
            const ll = gpsMarker.getLatLng();
            pendingReportCoords = { lat: ll.lat, lng: ll.lng };
            $("reportLocation").value = `My location (${ll.lat.toFixed(4)}, ${ll.lng.toFixed(4)})`;
            return;
        }
        if (!navigator.geolocation) return showToast("GPS is not supported.");
        navigator.geolocation.getCurrentPosition(pos => {
            pendingReportCoords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
            $("reportLocation").value = `My location (${pendingReportCoords.lat.toFixed(4)}, ${pendingReportCoords.lng.toFixed(4)})`;
            map.setView([pendingReportCoords.lat, pendingReportCoords.lng], 15);
        }, () => showToast("Allow location permission or type the location name."));
    });

    $("incidentReportForm")?.addEventListener("submit", e => {
        e.preventDefault();
        const fallbackCenter = gpsMarker ? gpsMarker.getLatLng() : map.getCenter();
        const coords = pendingReportCoords || { lat: fallbackCenter.lat, lng: fallbackCenter.lng };
        const updated = [{
            id: crypto.randomUUID(),
            category: $("reportCategory").value,
            severity: selectedReportSeverity,
            locationName: $("reportLocation").value.trim() || "Current map area",
            description: $("reportDescription").value.trim(),
            lat: Number(coords.lat),
            lng: Number(coords.lng),
            createdAt: Date.now()
        }, ...loadStoredReports()];
        saveStoredReports(updated);
        renderUserReportMarkers();
        pendingReportCoords = null;
        showToast("Incident report submitted and pinned on map.");
        openIncidentReportPanel();
    });

    $("safetyContent").querySelectorAll(".report-locate-btn").forEach(btn => {
        btn.addEventListener("click", () => {
            const r = reports[Number(btn.dataset.idx)];
            if (!r) return;
            openOnlyPanel("none");
            map.setView([r.lat, r.lng], 16);
        });
    });

    $("safetyContent").querySelectorAll(".report-delete-btn").forEach(btn => {
        btn.addEventListener("click", () => {
            const updated = reports.filter((_, i) => i !== Number(btn.dataset.idx));
            saveStoredReports(updated);
            renderUserReportMarkers();
            openIncidentReportPanel();
            showToast("Report removed.");
        });
    });

    openOnlyPanel("safety");
}

// SAFETY INFORMATION & NEARBY PLACES (PLACES-ONLY MODE)

async function loadSafetyData() {
    if (isOfflineMode()) return;
    try {
        const response = await fetch("/api/safety");
        if (!response.ok) throw new Error("Safety data unavailable.");
        const data = await response.json();
        safetyAreas = (data.areas || []).filter(area => area?.center && Number.isFinite(Number(area.center.lat)) && Number.isFinite(Number(area.center.lng)) && Number.isFinite(Number(area.radiusMeters)));
        safetyAreas.forEach(area => {
            const marker = L.circleMarker([area.center.lat, area.center.lng], {
                radius: 9,
                color: "#ffffff",
                weight: 2,
                fillColor: area.safetyIndicator === "lower" ? "#dc2626" : area.safetyIndicator === "moderate" ? "#eab308" : area.safetyIndicator === "higher" ? "#059669" : "#64748b",
                fillOpacity: 0.9
            }).addTo(map);
            marker.bindTooltip(escapeHTML(area.name));
            marker.on("click", () => openSafetyPanel(area));
            safetyMarkers.push(marker);
        });
    } catch (error) {
        console.error("Safety data error:", error);
    }
}

function renderNearbyCategoryPicker(activeCategory = null, places = [], radius = 5000, isLoading = false) {
    $("safetyAreaName").textContent = activeCategory
        ? `Nearby ${NEARBY_CATEGORIES.find(c => c.key === activeCategory)?.label || activeCategory} (${Math.round(radius / 1000)} km)`
        : "Choose one category to view nearby places";

    const buttonsHtml = NEARBY_CATEGORIES.map(cat => `
        <button type="button" class="record-type safe-filter${activeCategory === cat.key ? " active" : ""}" data-category="${cat.key}">
            <i class="fa-solid ${cat.icon}"></i> ${cat.label}
        </button>
    `).join(" ");

    if (!activeCategory) {
        $("safetyContent").innerHTML = `
            <section class="safety-section">
                <h3>Nearby Places</h3>
                <p>Select a category below — places are listed around your live GPS location without loading the map.</p>
                <div class="safe-filter-row" style="margin-top: 10px;">${buttonsHtml}</div>
            </section>
        `;
    } else if (isLoading) {
        $("safetyContent").innerHTML = `
            <section class="safety-section">
                <h3>Switch Category</h3>
                <div class="safe-filter-row">${buttonsHtml}</div>
                <p class="empty-message">Loading nearby ${escapeHTML(activeCategory)}...</p>
            </section>
        `;
    } else {
        const origin = gpsMarker ? gpsMarker.getLatLng() : null;
        const enriched = places.map(p => ({
            ...p,
            _meters: origin ? haversine(origin, { lat: Number(p.lat), lng: Number(p.lng) }) : Infinity
        }));
        if (origin) enriched.sort((a, b) => a._meters - b._meters);
        loadedSafePlaces = enriched;

        const itemsHtml = enriched.length
            ? enriched.map((p, idx) => {
                const distText = Number.isFinite(p._meters) ? `${(p._meters / 1000).toFixed(1)} km away` : "GPS distance unavailable";
                const details = [
                    `Category: ${String(p.category || activeCategory).toUpperCase()}`,
                    distText,
                    p.operator ? `Operator: ${p.operator}` : "",
                    p.address ? `Address: ${p.address}` : "",
                    p.phone ? `Phone: ${p.phone}` : "",
                    p.openingHours ? `Hours: ${p.openingHours}` : "",
                    `Coords: ${Number(p.lat).toFixed(5)}, ${Number(p.lng).toFixed(5)}`
                ].filter(Boolean).join(" · ");
                const callBtn = p.phone
                    ? `<a class="safe-locate-btn" href="tel:${escapeHTML(p.phone.replace(/[^+\d]/g, ""))}"><i class="fa-solid fa-phone"></i> Call</a>`
                    : "";
                return `
                    <div class="safety-record safe-place-item" data-index="${idx}">
                        <strong>${escapeHTML(p.name)}</strong>
                        <p>${escapeHTML(details)}</p>
                        <div class="safe-actions">
                            <button type="button" class="safe-locate-btn" data-index="${idx}"><i class="fa-solid fa-location-dot"></i> Locate</button>
                            <button type="button" class="safe-directions-btn" data-index="${idx}"><i class="fa-solid fa-route"></i> Directions</button>
                            ${callBtn}
                        </div>
                    </div>
                `;
            }).join("")
            : `
                <p class="empty-message">No ${escapeHTML(activeCategory)} records found within ${Math.round(radius / 1000)} km.</p>
                ${radius < 15000 ? `<button type="button" id="widenNearbyRadiusBtn" class="secondary-button" style="margin-top: 8px;">Search within 15 km</button>` : ""}
            `;

        $("safetyContent").innerHTML = `
            <section class="safety-section">
                <h3>Switch Category</h3>
                <div class="safe-filter-row">${buttonsHtml}</div>
                <div class="safety-count">${enriched.length}</div>
                <p>OpenStreetMap / Overpass records</p>
                ${itemsHtml}
            </section>
        `;

        $("widenNearbyRadiusBtn")?.addEventListener("click", () => loadNearbyPlacesByCategory(activeCategory, 15000));

        $("safetyContent").querySelectorAll(".safe-locate-btn[data-index]").forEach(btn => {
            btn.addEventListener("click", e => {
                e.stopPropagation();
                const place = enriched[Number(btn.dataset.index)];
                if (!place) return;
                openOnlyPanel("none");
                map.setView([Number(place.lat), Number(place.lng)], 16);
            });
        });

        $("safetyContent").querySelectorAll(".safe-directions-btn").forEach(btn => {
            btn.addEventListener("click", async e => {
                e.stopPropagation();
                const place = enriched[Number(btn.dataset.index)];
                if (!place) return;
                if (!departure && gpsMarker) {
                    const startOrigin = gpsMarker.getLatLng();
                    setLocation("departure", { lat: startOrigin.lat, lng: startOrigin.lng, name: "My current location" });
                }
                setLocation("destination", { lat: Number(place.lat), lng: Number(place.lng), name: place.name });
                openOnlyPanel("search");
                await calculateRoute();
            });
        });
    }

    $("safetyContent").querySelectorAll(".safe-filter").forEach(btn => {
        btn.addEventListener("click", () => loadNearbyPlacesByCategory(btn.dataset.category, 5000));
    });
}

function getCurrentCoordsForSafePlaces() {
    return new Promise(resolve => {
        if (gpsMarker) {
            const ll = gpsMarker.getLatLng();
            return resolve({ lat: ll.lat, lng: ll.lng, isLive: true });
        }
        if (!navigator.geolocation) return resolve(null);
        navigator.geolocation.getCurrentPosition(
            pos => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, isLive: true }),
            () => resolve(null),
            { enableHighAccuracy: false, maximumAge: 60000, timeout: 12000 }
        );
    });
}

async function loadNearbyPlacesByCategory(category, radius = 5000) {
    if (isOfflineMode()) return showToast("Offline mode — turn Online back on to fetch nearby places.");

    if (nearbyAbortController) nearbyAbortController.abort();
    nearbyAbortController = new AbortController();

    openOnlyPanel("safety");
    renderNearbyCategoryPicker(category, [], radius, true);

    const center = await getCurrentCoordsForSafePlaces();
    if (!center) {
        safePlacesLayer.clearLayers();
        $("safetyAreaName").textContent = "Location required";
        $("safetyContent").innerHTML = `
            <section class="safety-section">
                <h3>Current location unavailable</h3>
                <p class="empty-message">Allow browser location permission to see nearby ${escapeHTML(category)} around you.</p>
                <button type="button" id="retryNearbyGpsBtn" class="primary-button" style="margin-top: 10px;">
                    <i class="fa-solid fa-rotate-right"></i> Retry GPS
                </button>
            </section>
        `;
        $("retryNearbyGpsBtn")?.addEventListener("click", () => loadNearbyPlacesByCategory(category, radius));
        return;
    }

    try {
        const res = await fetch(
            `/api/safe-places?lat=${encodeURIComponent(center.lat)}&lng=${encodeURIComponent(center.lng)}&radius=${encodeURIComponent(radius)}&category=${encodeURIComponent(category)}`,
            { signal: nearbyAbortController.signal }
        );
        if (!res.ok) return showToast(`Could not load nearby ${category}.`);
        const data = await res.json();
        const places = (Array.isArray(data.places) ? data.places : []).filter(p => p.category === category);

        safePlacesLayer.clearLayers();
        const catMeta = NEARBY_CATEGORIES.find(c => c.key === category);
        places.forEach(place => {
            L.circleMarker([place.lat, place.lng], { radius: 8, color: "#ffffff", weight: 2, fillColor: catMeta?.color || "#0f766e", fillOpacity: 0.92 })
                .addTo(safePlacesLayer)
                .bindPopup(`<strong>${escapeHTML(place.name)}</strong><br>${escapeHTML(place.category)}`);
        });

        renderNearbyCategoryPicker(category, places, radius, false);
    } catch (error) {
        if (error.name === "AbortError") return;
        console.error("Nearby places error:", error);
        showToast(`Could not load nearby ${category}.`);
    }
}

function openNearbyPlacesMenu() {
    safePlacesLayer.clearLayers();
    loadedSafePlaces = [];
    renderNearbyCategoryPicker(null, [], 5000, false);
    openOnlyPanel("safety");
}

function sourceHTML(source) {
    if (!source) return "<p>Source information unavailable.</p>";
    const link = source.url ? `<a href="${escapeHTML(source.url)}" target="_blank" rel="noopener noreferrer">View source</a>` : "No source link available";
    return `<p>Source: ${escapeHTML(source.name || "Unknown source")}</p><p>Last updated: ${escapeHTML(source.lastUpdated || "Not specified")}</p><p>${link}</p>`;
}

function recordHTML(record) {
    return `<div class="safety-record"><strong>${escapeHTML(record.category || record.description || "Record")}</strong><p>${escapeHTML(record.description || "No description provided.")}</p><p>Date: ${escapeHTML(record.date || record.reportedDate || "Not specified")}</p><span class="record-type">${escapeHTML(record.recordType || "Reported")}</span>${sourceHTML(record.source)}</div>`;
}

function sectionHTML(title, count, records, countLabel = "Records") {
    const validRecords = Array.isArray(records) ? records : [];
    if (!validRecords.length) return `<section class="safety-section"><h3>${escapeHTML(title)}</h3><p class="empty-message">Data currently unavailable</p></section>`;
    return `<section class="safety-section"><h3>${escapeHTML(title)}</h3><div class="safety-count">${Number(count) || 0}</div><p>${escapeHTML(countLabel)}</p>${validRecords.map(recordHTML).join("")}</section>`;
}

function openSafetyPanel(area) {
    $("safetyAreaName").textContent = area.name;
    const accidents = area.accidents || {};
    const crime = area.crime || {};
    const missing = area.missingPersons || {};
    const women = area.womensSafety || {};
    $("safetyContent").innerHTML = `
        <section class="safety-section"><h3>Safety Indicator</h3><p>${escapeHTML(area.safetyIndicator || "unknown")}</p><p>${escapeHTML(area.description || "")}</p><p>Area last updated: ${escapeHTML(area.lastUpdated || "Not specified")}</p></section>
        ${sectionHTML("Accident Information", accidents.count, accidents.records, "Reported accidents")}
        ${sectionHTML("Theft and Crime Information", crime.count, crime.records, "Reported crime records")}
        ${sectionHTML("Missing Persons Information", missing.count, missing.records, "Public reference records")}
        ${sectionHTML("Women's Safety Information", women.reportedIncidents, women.records, "Reported incidents")}
    `;
    openOnlyPanel("safety");
}

function closeSafetyPanel() {
    if (nearbyAbortController) nearbyAbortController.abort();
    openOnlyPanel("none");
}

$("closeSafetyPanel").addEventListener("click", closeSafetyPanel);
$("panelOverlay").addEventListener("click", closeSafetyPanel);

// JOURNEY GUARDIAN

function getJourneyShareLink() {
    return journeyId ? `${window.location.origin}/journey/${journeyId}` : "";
}

function buildJourneyWhatsAppMessage(link) {
    return [
        "SafeRoute — Journey Guardian",
        `Departure: ${departure?.name || "Current starting point"}`,
        `Destination: ${destination?.name || "Destination"}`,
        `Track my live journey: ${link}`,
        "Please monitor my journey and let me know if I stop updating."
    ].join("\n");
}

function syncJourneyShareButtons(enabled) {
    $("copyJourneyLink").disabled = !enabled;
    if ($("shareJourneyWhatsApp")) $("shareJourneyWhatsApp").disabled = !enabled;
}

function saveJourney() {
    if (!journeyId) return;
    const state = { journeyId, departure, destination, routeCoordinates, active: true, updatedAt: Date.now() };
    localStorage.setItem(`saferoute-${journeyId}`, JSON.stringify(state));
    if (channel) channel.postMessage({ type: "journey-update", state });
}

function publishJourney(location) {
    if (!journeyId) return;
    const key = `saferoute-${journeyId}`;
    const previous = JSON.parse(localStorage.getItem(key) || "{}");
    const state = { ...previous, journeyId, departure, destination, routeCoordinates, currentLocation: location, active: true, updatedAt: Date.now() };
    localStorage.setItem(key, JSON.stringify(state));
    if (channel) channel.postMessage({ type: "journey-update", state });
}

$("shareJourney").addEventListener("change", event => {
    if (!event.target.checked) {
        if (journeyId) {
            const key = `saferoute-${journeyId}`;
            const previous = JSON.parse(localStorage.getItem(key) || "{}");
            localStorage.setItem(key, JSON.stringify({ ...previous, active: false, updatedAt: Date.now() }));
            if (channel) channel.postMessage({ type: "journey-stop", journeyId });
        }
        syncJourneyShareButtons(false);
        stopGPSTracking();
        showToast("Journey sharing stopped.");
        return;
    }
    if (!routeCoordinates.length) {
        event.target.checked = false;
        return showToast("Calculate a route first.");
    }
    journeyId = crypto.randomUUID();
    saveJourney();
    syncJourneyShareButtons(true);
    startGPSTracking();
    showToast("Journey sharing started.");
});

$("copyJourneyLink").addEventListener("click", async () => {
    const link = getJourneyShareLink();
    if (!link) return showToast("Unable to copy journey link. Enable Journey Guardian first.");
    try {
        await navigator.clipboard.writeText(link);
        showToast("Journey link copied successfully!");
    } catch {
        showToast("Unable to copy journey link. Please check clipboard permissions.");
    }
});

$("shareJourneyWhatsApp")?.addEventListener("click", () => {
    const link = getJourneyShareLink();
    if (!link) return showToast("Unable to share the journey link. Please try again.");
    const popup = window.open(`https://wa.me/?text=${encodeURIComponent(buildJourneyWhatsAppMessage(link))}`, "_blank", "noopener,noreferrer");
    if (!popup) return showToast("Unable to share the journey link. Please try again.");
    showToast("Journey link shared successfully!");
});

if (channel) {
    channel.addEventListener("message", event => {
        if (event.data?.type === "journey-stop" && event.data.journeyId === journeyId) {
            $("shareJourney").checked = false;
            syncJourneyShareButtons(false);
        }
    });
}

// TRAFFIC CHECKER

function syncTrafficOverlayButton() {
    if ($("trafficToggleLayer")) {
        $("trafficToggleLayer").innerHTML = trafficVisible
            ? '<i class="fa-solid fa-eye-slash"></i> Hide Traffic Overlay'
            : '<i class="fa-solid fa-layer-group"></i> Show Traffic Overlay';
    }
}

function setTrafficOverlay(enable) {
    trafficVisible = Boolean(enable);
    if (trafficVisible) trafficLayer.addTo(map);
    else if (map.hasLayer(trafficLayer)) map.removeLayer(trafficLayer);
    syncTrafficOverlayButton();
}

async function goToDirectionsFromCurrentLocation(target, autoStartNav = false) {
    if (!target) return showToast("Search and select a place first.");
    const startLoc = gpsMarker
        ? { lat: gpsMarker.getLatLng().lat, lng: gpsMarker.getLatLng().lng, name: "My current location" }
        : (departure || { ...map.getCenter(), name: "Current map location" });
    setLocation("departure", startLoc);
    setLocation("destination", { lat: target.lat, lng: target.lng, name: target.name });
    openOnlyPanel("search");
    await calculateRoute();
    if (autoStartNav && routeCoordinates.length) $("startNavigation")?.click();
}

async function checkTrafficAtLocation(lat, lng, label) {
    const numLat = Number(lat), numLng = Number(lng);
    if (!Number.isFinite(numLat) || !Number.isFinite(numLng)) return;
    if (!AP_TS_BOUNDS.contains([numLat, numLng])) return showToast("Please choose a location within Andhra Pradesh or Telangana.");
    checkedTrafficTarget = { lat: numLat, lng: numLng, name: label || "Checked Area" };
    map.setView([numLat, numLng], 15);
    if (trafficProbeMarker) map.removeLayer(trafficProbeMarker);
    trafficProbeMarker = L.circleMarker([numLat, numLng], { radius: 10, color: "#ffffff", weight: 2, fillColor: "#0284c7", fillOpacity: 0.9 })
        .addTo(map).bindPopup(escapeHTML(checkedTrafficTarget.name)).openPopup();
    if ($("trafficAreaTitle")) $("trafficAreaTitle").textContent = checkedTrafficTarget.name;
    if ($("trafficStatusBadge")) $("trafficStatusBadge").textContent = "Checking live traffic...";
    if ($("trafficScoreValue")) $("trafficScoreValue").textContent = "…";
    $("trafficStartNavBtn")?.classList.remove("hidden");
    if (isOfflineMode()) {
        if ($("trafficScoreValue")) $("trafficScoreValue").textContent = "—";
        if ($("trafficStatusBadge")) $("trafficStatusBadge").textContent = "Offline mode — live traffic unavailable";
        return;
    }
    try {
        const res = await fetch(`https://api.tomtom.com/traffic/services/4/flowSegmentData/absolute/10/json?point=${encodeURIComponent(numLat)},${encodeURIComponent(numLng)}&unit=KMPH&key=${encodeURIComponent(TOMTOM_API_KEY)}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const flow = (await res.json()).flowSegmentData || {};
        const currentSpeed = Number(flow.currentSpeed);
        const freeFlowSpeed = Number(flow.freeFlowSpeed);
        const ratio = freeFlowSpeed > 0 ? Math.max(0, Math.min(1, currentSpeed / freeFlowSpeed)) : 0.85;
        const trafficScore = Math.round((1 - ratio) * 100);
        const delayMin = (Number.isFinite(flow.currentTravelTime) && Number.isFinite(flow.freeFlowTravelTime)) ? Math.max(0, Math.round((flow.currentTravelTime - flow.freeFlowTravelTime) / 60)) : null;
        if ($("trafficScoreValue")) $("trafficScoreValue").textContent = `${trafficScore}`;
        if ($("trafficStatusBadge")) $("trafficStatusBadge").textContent = trafficScore >= 55 ? "Heavy traffic" : trafficScore >= 25 ? "Moderate traffic" : "Low traffic (Clear)";
        if ($("trafficCurrentSpeed")) $("trafficCurrentSpeed").textContent = Number.isFinite(currentSpeed) ? `${currentSpeed} km/h` : "—";
        if ($("trafficFreeFlowSpeed")) $("trafficFreeFlowSpeed").textContent = Number.isFinite(freeFlowSpeed) ? `${freeFlowSpeed} km/h` : "—";
        if ($("trafficJamFactor")) $("trafficJamFactor").textContent = delayMin !== null ? `+${delayMin}m` : (flow.roadClosure ? "Closed" : "Normal");
    } catch {
        if ($("trafficScoreValue")) $("trafficScoreValue").textContent = "—";
        if ($("trafficStatusBadge")) $("trafficStatusBadge").textContent = "Live segment unavailable — directions ready";
    }
}

// LEFT SIDEBAR MENU & OVERVIEW

const leftSidebar = $("leftSidebar");
const sidebarToggle = $("sidebarToggle");

function setSidebarCollapsed(collapsed) {
    if (!leftSidebar) return;
    leftSidebar.classList.toggle("collapsed", collapsed);
    document.body.classList.toggle("sidebar-closed", collapsed);
    setTimeout(() => map.invalidateSize(), 280);
}

function setActiveMenu(id) {
    document.querySelectorAll(".left-sidebar .menu-item").forEach(btn => btn.classList.remove("active"));
    if (id) $(id)?.classList.add("active");
}

function closeSettingsPanel() {
    openOnlyPanel("none");
}

if (sidebarToggle && leftSidebar) {
    sidebarToggle.addEventListener("click", () => setSidebarCollapsed(!leftSidebar.classList.contains("collapsed")));

    $("menuOverview").addEventListener("click", () => {
        setActiveMenu("menuOverview");
        setSidebarCollapsed(true);
        openOnlyPanel("overview");
        if (gpsMarker) map.setView(gpsMarker.getLatLng(), 14);
    });

    $("closeOverview").addEventListener("click", () => openOnlyPanel("none"));
    $("overviewCurrentLocation").addEventListener("click", () => $("useCurrentLocation").click());

    $("menuSmartRoute").addEventListener("click", () => {
        setActiveMenu("menuSmartRoute");
        setSidebarCollapsed(true);
        openOnlyPanel(routeCoordinates.length ? "route" : "search");
        if (!routeCoordinates.length) $("destination")?.focus();
    });

    $("menuRiskHeatmap").addEventListener("click", () => {
        setActiveMenu("menuRiskHeatmap");
        setSidebarCollapsed(true);
        openOnlyPanel("traffic");
        $("trafficSearchInput")?.focus();
    });

    $("closeTrafficPanel")?.addEventListener("click", () => openOnlyPanel("none"));

    $("trafficToggleLayer")?.addEventListener("click", () => {
        setTrafficOverlay(!trafficVisible);
        showToast(trafficVisible ? "Traffic overlay enabled." : "Traffic overlay hidden.");
    });

    $("trafficUseGps")?.addEventListener("click", () => {
        if (gpsMarker) return checkTrafficAtLocation(gpsMarker.getLatLng().lat, gpsMarker.getLatLng().lng, "My current location");
        if (!navigator.geolocation) return showToast("GPS is not supported.");
        navigator.geolocation.getCurrentPosition(pos => checkTrafficAtLocation(pos.coords.latitude, pos.coords.longitude, "My current location"), () => showToast("Allow location permission or search an area above."));
    });

    $("trafficSubmitSearch")?.addEventListener("click", async () => {
        const q = $("trafficSearchInput")?.value.trim() || "";
        if (q.length < 3) return showToast("Type at least 3 characters to search.");
        if (isOfflineMode()) return showToast("Offline mode — turn Online back on to search places.");
        try {
            const results = await searchLocation(q);
            if (Array.isArray(results) && results.length) checkTrafficAtLocation(results[0].lat, results[0].lng, results[0].name);
            else showToast("No matching place found.");
        } catch (err) {
            console.error(err);
            showToast("Search is temporarily unavailable.");
        }
    });

    $("trafficGoDirections")?.addEventListener("click", () => goToDirectionsFromCurrentLocation(checkedTrafficTarget, false));
    $("trafficStartNavBtn")?.addEventListener("click", () => goToDirectionsFromCurrentLocation(checkedTrafficTarget, true));

    $("menuSafePlaces").addEventListener("click", () => {
        setActiveMenu("menuSafePlaces");
        setSidebarCollapsed(true);
        openNearbyPlacesMenu();
    });

    $("menuIncidentReports").addEventListener("click", () => {
        setActiveMenu("menuIncidentReports");
        setSidebarCollapsed(true);
        openIncidentReportPanel();
    });

    $("menuJourneyGuardian").addEventListener("click", () => {
        setActiveMenu("menuJourneyGuardian");
        setSidebarCollapsed(true);
        if (!routeCoordinates.length) {
            openOnlyPanel("none");
            return showToast("Calculate a route first to use Journey Guardian.");
        }
        openOnlyPanel("route");
        $("shareJourney")?.scrollIntoView({ behavior: "smooth", block: "center" });
    });

    $("menuSettings").addEventListener("click", () => {
        setActiveMenu("menuSettings");
        setSidebarCollapsed(true);
        openOnlyPanel("settings");
    });

    $("closeSettings")?.addEventListener("click", closeSettingsPanel);
    $("settingsOverlay")?.addEventListener("click", closeSettingsPanel);

    $("langSelect")?.addEventListener("change", event => {
        applyLanguage(event.target.value);
        if (modeRoutes[currentMode]) renderSelectedMode(currentMode);
        showToast((INDIAN_I18N[event.target.value] || INDIAN_I18N.en).toastLang);
    });

    $("onlineToggle").addEventListener("change", event => {
        $("connectionStatusText").textContent = event.target.checked ? "Online" : "Offline";
        showToast(event.target.checked ? "Simulated connection: Online" : "Simulated connection: Offline (alerts queued locally)");
    });
}

// APP INITIALIZATION

function centerOnCurrentLocationOnOpen() {
    if (!navigator.geolocation) return;
    startGPSTracking();
    navigator.geolocation.getCurrentPosition(
        position => {
            if (!AP_TS_BOUNDS.contains([position.coords.latitude, position.coords.longitude])) return;
            updateGPS(position);
            map.setView([position.coords.latitude, position.coords.longitude], 15);
        },
        error => {
            const messages = { 1: "Location permission denied — showing AP & TS map.", 2: "Current location unavailable — showing AP & TS map.", 3: "Location lookup timed out — showing AP & TS map." };
            showToast(messages[error.code] || "Unable to fetch current location.");
        },
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 }
    );
}

async function initializeApp() {
    resetSidebarAndPanels();
    applyLanguage(getLangPack());
    seedDemoReports();
    await loadSafetyData();
    renderUserReportMarkers();

    setTimeout(() => {
        $("splashScreen")?.classList.add("fade-out");
        setTimeout(() => {
            $("splashScreen")?.remove();
            resetSidebarAndPanels();
            map.invalidateSize();
            centerOnCurrentLocationOnOpen();
        }, 350);
    }, 3000);
}

initializeApp();