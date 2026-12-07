/* =========================================================
   WebGIS Pemantauan Perkembangan Bencana — Multi-API Data Layer
   Sources: PetaBencana.id (nasional) + BMKG TEWS + Overpass API (OSM)

   Fungsi publik (tidak berubah):
     window.loadPetaBencanaData(map)
     window.filterPetaBencanaData(selectedTypes)
     window.getPetaBencanaReports()
     window.loadBmkgData(map)
     window.removeBmkgOverlay(map)
     window.loadShelterData(map)
     window.removeShelterOverlay(map)

   Perbaikan utama:
     - Timeout + retry untuk PetaBencana & BMKG
     - Cache localStorage: data lama tetap tampil jika API gagal
     - Overpass: mirror dicoba bertahap (hedged), bukan satu per satu
       menunggu timeout; mirror yang kalah dibatalkan
     - Overpass: POST, hasil di-cache, request kembar digabung,
       respons dipangkas (hanya name + amenity)
     - Overpass: titik berdekatan digabung, viewport terlalu luas
       diganti pencarian radius dari titik tengah
     - Request lama dibatalkan jika layer dinyalakan/dimatikan cepat

   Perbaikan faskes (Overpass) — banyak titik bencana:
     - Faskes TIDAK PERNAH lagi digambar di luar buffer: mode "tampilan peta" hanya
       dipakai jika benar-benar tidak ada titik bencana
     - Respons Overpass berisi "remark: runtime error/timed out" ditolak (tidak di-cache)
     - Query dipecah per OVERPASS_POINTS_PER_QUERY titik, paralel terbatas, retry 1x;
       titik yang gagal ditandai lingkaran abu-abu (bukan dianggap "tanpa faskes")
     - Titik berdekatan digabung berdasarkan jarak sebenarnya (SHELTER_MERGE_DISTANCE_KM)
   ========================================================= */

(function () {
  /* Cegah eksekusi ganda jika api.js tidak sengaja dimuat dua kali */
  if (window.__webgisApiLoaded) {
    console.warn("api.js sudah dimuat sebelumnya, pemuatan kedua diabaikan.");
    return;
  }
  window.__webgisApiLoaded = true;

  /* Tanpa parameter admin: PetaBencana mengembalikan laporan seluruh Indonesia. */
  const API_URL = "https://data.petabencana.id/reports?geoformat=geojson";
  const BMKG_FELT_QUAKE_URL = "https://data.bmkg.go.id/DataMKG/TEWS/gempadirasakan.json";

  /* ---------- Network & Cache Config ---------- */
  const FETCH_TIMEOUT_MS = 10000;
  const FETCH_RETRIES = 1;
  const STALE_MAX_AGE_MS = 24 * 60 * 60 * 1000; // data cache dipakai maks. 24 jam saat API gagal
  const OVERPASS_CACHE_TTL_MS = 15 * 60 * 1000; // hasil Overpass dianggap segar 15 menit
  const CACHE_PREFIX = "webgis:";

  /* B6: waktu data terakhir BERHASIL diambil, dipakai kartu "Update Terakhir".
     Tidak dipakai untuk mencatat waktu render. */
  let lastDataUpdate = null;

  function markDataUpdated(stale) {
    lastDataUpdate = { at: Date.now(), stale: !!stale };
  }

  window.markDataUpdated = markDataUpdated;
  window.getLastDataUpdate = function getLastDataUpdate() {
    return lastDataUpdate;
  };

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function cacheGet(key, maxAgeMs) {
    try {
      const raw = localStorage.getItem(CACHE_PREFIX + key);
      if (!raw) return null;
      const entry = JSON.parse(raw);
      if (!entry || typeof entry.t !== "number") return null;
      if (maxAgeMs && Date.now() - entry.t > maxAgeMs) return null;
      return entry;
    } catch (e) {
      return null;
    }
  }

  function cacheSet(key, data) {
    try {
      localStorage.setItem(CACHE_PREFIX + key, JSON.stringify({ t: Date.now(), data }));
    } catch (e) {
      /* quota penuh / storage dinonaktifkan: abaikan */
    }
  }

  function hashString(str) {
    let h = 5381;
    for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  /* fetch JSON dengan timeout + retry */
  async function fetchJson(url, options) {
    const timeoutMs = (options && options.timeoutMs) || FETCH_TIMEOUT_MS;
    const retries = options && typeof options.retries === "number" ? options.retries : FETCH_RETRIES;
    let lastError;

    for (let attempt = 0; attempt <= retries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error(`Status ${response.status}`);
        return await response.json();
      } catch (err) {
        lastError = err;
        if (attempt < retries) await sleep(600 * (attempt + 1));
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError;
  }

  /* Ambil dari jaringan; jika gagal, pakai cache terakhir yang masih layak */
  async function fetchWithStaleFallback(url, cacheKey) {
    try {
      const data = await fetchJson(url);
      cacheSet(cacheKey, data);
      return { data, stale: false };
    } catch (err) {
      const cached = cacheGet(cacheKey, STALE_MAX_AGE_MS);
      if (cached) {
        console.warn(`Jaringan gagal untuk ${cacheKey}, memakai data cache.`, err);
        return { data: cached.data, stale: true, cachedAt: cached.t };
      }
      throw err;
    }
  }

  /* ---------- Visual Config ---------- */
  const DISASTER_CONFIG = {
    flood: { label: "Banjir", icon: "fa-water", color: "#2A6F97" },
    wind: { label: "Angin Kencang", icon: "fa-wind", color: "#F4A100" },
    landslide: { label: "Tanah Longsor", icon: "fa-mountain", color: "#8B5E34" },
    earthquake: { label: "Gempa Bumi", icon: "fa-house-crack", color: "#E63946" },
    haze: { label: "Kabut Asap", icon: "fa-smog", color: "#6C757D" },
    fire: { label: "Kebakaran", icon: "fa-fire", color: "#D62828" },
    volcano: { label: "Gunung Berapi", icon: "fa-volcano", color: "#B5179E" },
  };

  const DEFAULT_CONFIG = { label: "Lainnya", icon: "fa-circle-exclamation", color: "#5A6472" };

  function getDisasterConfig(type) {
    if (!type) return DEFAULT_CONFIG;
    const key = String(type).toLowerCase().trim();
    return DISASTER_CONFIG[key] || { ...DEFAULT_CONFIG, label: titleCase(key) };
  }

  function titleCase(str) {
    return String(str)
      .replace(/_/g, " ")
      .replace(/\w\S*/g, (word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase());
  }

  /* ---------- Marker Icon PetaBencana ---------- */
  function createDisasterIcon(disasterType) {
    const cfg = getDisasterConfig(disasterType);
    return L.divIcon({
      className: "pb-marker",
      html: `
        <span style="
          display:flex;align-items:center;justify-content:center;
          width:30px;height:30px;border-radius:50% 50% 50% 0;
          background:${cfg.color};transform:rotate(-45deg);
          box-shadow:0 2px 6px rgba(0,0,0,0.35);border:2px solid #fff;
        ">
          <i class="fa-solid ${cfg.icon}" style="transform:rotate(45deg);color:#fff;font-size:13px;"></i>
        </span>
      `,
      iconSize: [30, 30],
      iconAnchor: [15, 30],
      popupAnchor: [0, -28],
    });
  }

  function escapeHtml(str) {
    const div = document.createElement("div");
    div.textContent = str == null ? "" : String(str);
    return div.innerHTML;
  }

  function formatDateTime(isoString) {
    if (!isoString) return "Waktu tidak diketahui";
    const date = new Date(isoString);
    if (isNaN(date.getTime())) return "Waktu tidak diketahui";
    return (
      date.toLocaleString("id-ID", {
        day: "2-digit",
        month: "long",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }) + " WIB"
    );
  }

  function getWaterLevel(reportData) {
    if (!reportData || typeof reportData !== "object") return null;
    const depth = reportData.flood_depth ?? reportData.water_level ?? reportData.depth;
    if (depth === undefined || depth === null || depth === "") return null;
    return `${depth} cm`;
  }

  function buildPopupContent(props) {
    const cfg = getDisasterConfig(props.disaster_type);
    const title =
      props.title && props.title.trim()
        ? props.title.trim()
        : props.text && props.text.trim()
        ? props.text.trim().slice(0, 60)
        : "Lokasi tidak diketahui";
    const description =
      props.text && props.text.trim() ? props.text.trim() : "Tidak ada deskripsi tambahan.";
    const waterLevel = getWaterLevel(props.report_data);
    const dateTime = formatDateTime(props.created_at);

    return `
      <div class="pb-popup" style="min-width:200px;font-family:inherit;">
        <div style="display:flex;align-items:center;gap:6px;font-weight:700;color:${cfg.color};margin-bottom:4px;">
          <i class="fa-solid ${cfg.icon}"></i> ${escapeHtml(cfg.label)}
        </div>
        <div style="font-weight:600;margin-bottom:4px;">${escapeHtml(title)}</div>
        <div style="font-size:12.5px;color:#5A6472;margin-bottom:6px;line-height:1.4;">
          ${escapeHtml(description)}
        </div>
        ${
          waterLevel
            ? `<div style="font-size:12.5px;margin-bottom:4px;"><i class="fa-solid fa-ruler-vertical"></i> Ketinggian air: ${escapeHtml(
                waterLevel
              )}</div>`
            : ""
        }
        <div style="font-size:11.5px;color:#5A6472;margin-bottom:2px;">
          <i class="fa-regular fa-clock"></i> ${dateTime}
        </div>
        <span class="source-badge petabencana">🌐 Sumber: PetaBencana.id</span>
      </div>
    `;
  }

  function setStatus(state, message) {
    const dot = document.querySelector(".status-dot");
    const label = document.getElementById("lastUpdated");
    if (label) label.textContent = message;
    if (!dot) return;

    if (state === "loading") dot.style.background = "#F4A100";
    else if (state === "error") dot.style.background = "#E63946";
    else dot.style.background = "#2A9D8F";
  }

  function formatShortNow(date) {
    return (date || new Date()).toLocaleString("id-ID", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  /* ---------- PetaBencana.id Layer ---------- */
  let clusterGroup = null;
  let allMarkers = [];
  let pbLoadingPromise = null;

  async function doLoadPetaBencana(map) {
    setStatus("loading", "Memuat data bencana...");

    if (!clusterGroup) {
      /* P3: chunkedLoading agar penambahan banyak marker tidak membekukan UI */
      clusterGroup = L.markerClusterGroup({ chunkedLoading: true });
      clusterGroup.addTo(map);
    }

    try {
      const result = await fetchWithStaleFallback(API_URL, "petabencana");
      const payload = result.data;
      const featureCollection = payload && payload.result ? payload.result : payload;
      const features =
        featureCollection && Array.isArray(featureCollection.features) ? featureCollection.features : [];

      const nextMarkers = [];
      features.forEach((feature) => {
        const geometry = feature.geometry;
        const props = feature.properties || {};

        if (!geometry || geometry.type !== "Point") return;
        const [lng, lat] = geometry.coordinates;
        if (!lat && !lng) return;

        const type = (props.disaster_type || "").toLowerCase().trim();
        const marker = L.marker([lat, lng], { icon: createDisasterIcon(type) });
        marker.bindPopup(buildPopupContent(props));
        marker.disasterType = type;
        nextMarkers.push({ marker, type, createdAt: props.created_at || null });
      });

      /* Ganti marker lama hanya setelah data baru siap (tidak berkedip) */
      clusterGroup.clearLayers();
      allMarkers = nextMarkers;
      markDataUpdated(result.stale);

      /* B4: setelah muat ulang, filter aktif tetap dihormati */
      window.filterPetaBencanaData();

      if (result.stale) {
        setStatus(
          "loading",
          `Data tersimpan (${formatShortNow(new Date(result.cachedAt))}) · server tidak merespons`
        );
      } else {
        setStatus("ok", `Data termutakhir: ${formatShortNow()}`);
      }
    } catch (error) {
      console.error("Gagal memuat PetaBencana:", error);
      setStatus("error", "Gagal memuat data bencana (PetaBencana.id)");
    }
  }

  window.loadPetaBencanaData = function loadPetaBencanaData(map) {
    if (pbLoadingPromise) return pbLoadingPromise; // hindari request ganda
    pbLoadingPromise = doLoadPetaBencana(map).finally(() => {
      pbLoadingPromise = null;
    });
    return pbLoadingPromise;
  };

  /* B2: jenis tanpa checkbox sendiri (fire, haze, volcano, disaster, ...)
     dikendalikan checkbox "Lainnya", jadi tidak hilang permanen. */
  function isEntryVisible(entry) {
    if (typeof window.isDisasterTypeVisible === "function") {
      return window.isDisasterTypeVisible(entry.type);
    }
    return true;
  }

  window.filterPetaBencanaData = function filterPetaBencanaData(selectedTypes) {
    if (!clusterGroup) return;

    const usePredicate = typeof window.isDisasterTypeVisible === "function";
    const visibleMarkers = allMarkers
      .filter((entry) => {
        if (usePredicate) return window.isDisasterTypeVisible(entry.type);
        if (!selectedTypes) return true;
        return selectedTypes.includes(entry.type);
      })
      .map((entry) => entry.marker);

    clusterGroup.clearLayers();
    clusterGroup.addLayers(visibleMarkers);
  };

  /* B3: hanya titik yang lolos filter layer. Dipakai statistik dan buffer faskes. */
  window.getPetaBencanaReports = function getPetaBencanaReports() {
    return allMarkers
      .filter(isEntryVisible)
      .map((entry) => ({
        type: entry.type,
        latlng: entry.marker.getLatLng(),
        createdAt: entry.createdAt || null,
      }));
  };

  /* ---------- BMKG TEWS Layer ---------- */
  let bmkgLayerGroup = null;
  let bmkgDataLoaded = false;
  let bmkgLoadingPromise = null;

  function quakeIcon(magnitude) {
    const mag = parseFloat(magnitude) || 0;
    const size = mag >= 5 ? 34 : mag >= 4 ? 28 : 22;
    return L.divIcon({
      className: "pb-marker",
      html: `
        <span style="
          display:flex;align-items:center;justify-content:center;
          width:${size}px;height:${size}px;border-radius:50%;
          background:rgba(230,57,70,0.88);border:2px solid #fff;
          box-shadow:0 2px 6px rgba(0,0,0,0.35);color:#fff;
          font-weight:700;font-size:11px;
        ">${mag.toFixed(1)}</span>
      `,
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
      popupAnchor: [0, -size / 2],
    });
  }

  function buildQuakePopup(gempa) {
    return `
      <div style="min-width:190px;font-family:inherit;">
        <div style="font-weight:700;color:#E63946;margin-bottom:4px;">
          <i class="fa-solid fa-house-crack"></i> Gempa Dirasakan M${escapeHtml(gempa.Magnitude)}
        </div>
        <div style="font-size:12.5px;margin-bottom:4px;">${escapeHtml(gempa.Wilayah || "Wilayah tidak diketahui")}</div>
        <div style="font-size:12px;color:#5A6472;margin-bottom:2px;">Kedalaman: ${escapeHtml(gempa.Kedalaman || "-")}</div>
        <div style="font-size:12px;color:#5A6472;margin-bottom:2px;">Dirasakan: ${escapeHtml(gempa.Dirasakan || "-")}</div>
        <div style="font-size:11.5px;color:#5A6472;margin-bottom:2px;">
          <i class="fa-regular fa-clock"></i> ${escapeHtml(gempa.Tanggal || "")} ${escapeHtml(gempa.Jam || "")}
        </div>
        <span class="source-badge bmkg">🌐 Sumber: BMKG TEWS</span>
      </div>
    `;
  }

  async function doLoadBmkg(map, force) {
    if (!bmkgLayerGroup) bmkgLayerGroup = L.layerGroup();
    if (bmkgDataLoaded && !force) {
      bmkgLayerGroup.addTo(map);
      return;
    }

    try {
      const result = await fetchWithStaleFallback(BMKG_FELT_QUAKE_URL, "bmkg");
      const payload = result.data;
      const quakes =
        payload && payload.Infogempa && Array.isArray(payload.Infogempa.gempa)
          ? payload.Infogempa.gempa
          : [];

      bmkgLayerGroup.clearLayers();
      quakes.forEach((gempa) => {
        if (!gempa.Coordinates) return;
        const [lat, lng] = gempa.Coordinates.split(",").map(Number);
        if (Number.isNaN(lat) || Number.isNaN(lng)) return;

        const marker = L.marker([lat, lng], { icon: quakeIcon(gempa.Magnitude) });
        marker.bindPopup(buildQuakePopup(gempa));
        bmkgLayerGroup.addLayer(marker);
      });

      bmkgDataLoaded = true;
      markDataUpdated(result.stale);

      /* Jangan tampilkan kembali jika checkbox layer gempa sedang dimatikan */
      const gempaCheckbox = document.querySelector('[data-layer="gempa"]');
      if (!gempaCheckbox || gempaCheckbox.checked) bmkgLayerGroup.addTo(map);
    } catch (error) {
      console.error("Gagal memuat data BMKG:", error);
      setStatus("error", "Gagal memuat titik gempa BMKG");
    }
  }

  window.loadBmkgData = function loadBmkgData(map, options) {
    const force = !!(options && options.force);
    if (bmkgLoadingPromise) return bmkgLoadingPromise;
    bmkgLoadingPromise = doLoadBmkg(map, force).finally(() => {
      bmkgLoadingPromise = null;
    });
    return bmkgLoadingPromise;
  };

  window.removeBmkgOverlay = function removeBmkgOverlay(map) {
    if (bmkgLayerGroup) map.removeLayer(bmkgLayerGroup);
  };

  /* =========================================================
     Overpass API — Faskes Terdekat (POST + Hedged Multi Mirror + Cache)
     ========================================================= */

  const OVERPASS_ENDPOINTS = [
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass-api.de/api/interpreter",
  ];

  const OVERPASS_SERVER_TIMEOUT_S = 20; // batas eksekusi query di server Overpass
  const OVERPASS_REQUEST_TIMEOUT_MS = 25000; // batas tiap mirror di sisi browser (harus > timeout server)
  const OVERPASS_STAGGER_MS = 2000; // mirror berikutnya dimulai jika yang sebelumnya belum menjawab
  const OVERPASS_POINTS_PER_QUERY = 4; // titik bencana per query: query kecil lebih tahan timeout/rate-limit
  const OVERPASS_CONCURRENCY = 2; // jumlah query paralel (jangan membanjiri server Overpass publik)
  const OVERPASS_CHUNK_RETRIES = 1; // ulangi satu kali query yang gagal total
  const OVERPASS_RETRY_DELAY_MS = 1500;
  const SHELTER_MERGE_DISTANCE_KM = 1; // titik bencana lebih dekat dari ini dianggap satu titik
  const SHELTER_RADIUS_STEPS_KM = [5, 8, 10, 15]; // tahapan buffer: dicoba berurutan sampai ada faskes
  const SHELTER_BASE_RADIUS_M = SHELTER_RADIUS_STEPS_KM[0] * 1000; // lingkaran awal di peta
  const SHELTER_FIRST_QUERY_RADIUS_M = 8000; // query tahap 1 (semua titik) cukup sampai tahapan 8 km
  const SHELTER_MAX_RADIUS_M = SHELTER_RADIUS_STEPS_KM[SHELTER_RADIUS_STEPS_KM.length - 1] * 1000; // query tahap 2 (hanya titik kosong)
  const MAX_BUFFER_POINTS = 20;
  const SHELTERS_FOR_VIEWPORT = 4; // jumlah faskes pada mode fallback tampilan peta

  /* Makin banyak titik bencana, makin sedikit faskes per titik agar peta tidak penuh */
  function getSheltersPerPoint(pointCount) {
    if (pointCount <= 6) return 4;
    if (pointCount <= 12) return 3;
    return 2;
  }
  const MAX_VIEWPORT_SPAN_DEG = 0.5; // viewport lebih luas dari ini => pakai radius dari titik tengah
  const VIEWPORT_FALLBACK_RADIUS_M = 10000;
  const SHELTER_AMENITY_REGEX = "hospital|clinic|shelter|doctors";
  const EARTHQUAKE_EXCLUDED_TYPES = ["gempa", "earthquake", "prep"];

  let shelterLayerGroup = null;
  let activeBufferCircles = []; // lingkaran buffer yang sedang tampil (B8)
  const renderedShelterKeys = new Set(); // cegah marker faskes dobel antar-pencarian
  let shelterRequestId = 0; // penanda request terbaru, request lama dibuang
  const overpassInflight = new Map();

  /* Hitung Jarak Haversine (km) */
  function getDistanceInKm(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos((lat1 * Math.PI) / 180) *
        Math.cos((lat2 * Math.PI) / 180) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }

  /* B8: true jika titik klik berada di dalam salah satu lingkaran buffer faskes */
  window.isInsideActiveShelterBuffer = function isInsideActiveShelterBuffer(latlng) {
    if (!latlng) return false;
    return activeBufferCircles.some((circle) => {
      const center = circle.getLatLng();
      const radiusM = circle.getRadius();
      if (!center || !radiusM) return false;
      return getDistanceInKm(latlng.lat, latlng.lng, center.lat, center.lng) * 1000 <= radiusM;
    });
  };

  function getActiveNonEarthquakeDisasterPoints() {    const points = [];

    if (typeof window.getPetaBencanaReports === "function") {
      window.getPetaBencanaReports().forEach((entry) => {
        if (!entry.latlng) return;
        points.push({
          lat: entry.latlng.lat,
          lng: entry.latlng.lng,
          type: (entry.type || "other").toLowerCase(),
          createdAt: entry.createdAt || null,
        });
      });
    }

    if (typeof window.getUserReports === "function") {
      window.getUserReports().forEach((report) => {
        if (typeof report.lat !== "number" || typeof report.lng !== "number") return;
        points.push({
          lat: report.lat,
          lng: report.lng,
          type: (report.disasterType || "other").toLowerCase(),
          createdAt: report.createdAt || null,
        });
      });
    }

    const nonEarthquakePoints = points.filter(
      (point) => !EARTHQUAKE_EXCLUDED_TYPES.includes(point.type)
    );

    const timeOf = (point) => {
      const t = point.createdAt ? new Date(point.createdAt).getTime() : NaN;
      return Number.isNaN(t) ? -Infinity : t;
    };
    nonEarthquakePoints.sort((a, b) => timeOf(b) - timeOf(a) || 0); // terbaru dulu (|| 0 menangani -Infinity - -Infinity)

    /* Gabungkan titik yang berdekatan berdasarkan JARAK SEBENARNYA (bukan sel grid),
       sehingga hasilnya konsisten di mana pun posisi titik. Titik yang lebih baru dipertahankan. */
    const unique = [];
    nonEarthquakePoints.forEach((point) => {
      if (!Number.isFinite(point.lat) || !Number.isFinite(point.lng)) return;
      const isDuplicate = unique.some(
        (kept) => getDistanceInKm(kept.lat, kept.lng, point.lat, point.lng) < SHELTER_MERGE_DISTANCE_KM
      );
      if (!isDuplicate) unique.push(point);
    });

    return {
      points: unique.slice(0, MAX_BUFFER_POINTS),
      overflowCount: Math.max(0, unique.length - MAX_BUFFER_POINTS),
    };
  }

  /* Query faskes di sekitar kumpulan titik pada radius tertentu (meter).
     Pemilihan tahapan 5/8/10/15 km per titik dilakukan di renderShelterElements. */
  function buildBufferOverpassQuery(points, radiusM) {
    const aroundQueries = points.map(
      (point) =>
        `nwr["amenity"~"${SHELTER_AMENITY_REGEX}"](around:${radiusM},${point.lat.toFixed(4)},${point.lng.toFixed(4)});`
    );
    return `[out:json][timeout:${OVERPASS_SERVER_TIMEOUT_S}];(${aroundQueries.join("")});out tags center;`;
  }

  function buildViewportOverpassQuery(map) {
    const bounds = map.getBounds();
    const latSpan = bounds.getNorth() - bounds.getSouth();
    const lngSpan = bounds.getEast() - bounds.getWest();

    /* Peta terlalu luas (misalnya zoom satu provinsi): batasi ke radius dari titik tengah */
    if (latSpan > MAX_VIEWPORT_SPAN_DEG || lngSpan > MAX_VIEWPORT_SPAN_DEG) {
      const c = map.getCenter();
      return `[out:json][timeout:${OVERPASS_SERVER_TIMEOUT_S}];nwr["amenity"~"${SHELTER_AMENITY_REGEX}"](around:${VIEWPORT_FALLBACK_RADIUS_M},${c.lat.toFixed(3)},${c.lng.toFixed(3)});out tags center;`;
    }

    const bbox = [
      bounds.getSouth().toFixed(3),
      bounds.getWest().toFixed(3),
      bounds.getNorth().toFixed(3),
      bounds.getEast().toFixed(3),
    ].join(",");
    return `[out:json][timeout:${OVERPASS_SERVER_TIMEOUT_S}];nwr["amenity"~"${SHELTER_AMENITY_REGEX}"](${bbox});out tags center;`;
  }

  /* Pangkas respons: hanya data yang dipakai (hemat memori & ruang cache) */
  function slimElements(elements) {
    return elements.map((el) => ({
      type: el.type,
      id: el.id,
      lat: el.lat,
      lon: el.lon,
      center: el.center ? { lat: el.center.lat, lon: el.center.lon } : undefined,
      tags: {
        name: el.tags && el.tags.name,
        amenity: el.tags && el.tags.amenity,
      },
    }));
  }

  /* Hedged request: mulai dari mirror pertama; jika lambat atau gagal,
     mirror berikutnya ikut dimulai. Yang pertama berhasil menang,
     sisanya dibatalkan. */
  function raceOverpass(query) {
    return new Promise((resolve, reject) => {
      const controllers = [];
      const staggerTimers = [];
      let settled = false;
      let failures = 0;
      let nextIndex = 0;

      function finish(fn, value) {
        if (settled) return;
        settled = true;
        staggerTimers.forEach(clearTimeout);
        controllers.forEach((c) => c.abort());
        fn(value);
      }

      function launch() {
        if (settled || nextIndex >= OVERPASS_ENDPOINTS.length) return;
        const endpoint = OVERPASS_ENDPOINTS[nextIndex++];
        const controller = new AbortController();
        controllers.push(controller);

        const abortTimer = setTimeout(() => controller.abort(), OVERPASS_REQUEST_TIMEOUT_MS);
        let staggerTimer = null;
        if (nextIndex < OVERPASS_ENDPOINTS.length) {
          staggerTimer = setTimeout(launch, OVERPASS_STAGGER_MS);
          staggerTimers.push(staggerTimer);
        }

        console.log(`Mengirim Overpass Query ke: ${endpoint}`);

        fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
          body: "data=" + encodeURIComponent(query),
          signal: controller.signal,
        })
          .then((response) => {
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return response.json();
          })
          .then((json) => {
            /* Overpass bisa membalas HTTP 200 dengan "remark: runtime error ..." (timeout / kehabisan
               memori) dan elements kosong/parsial. Itu BUKAN hasil valid: jangan di-cache, coba mirror lain. */
            if (json && typeof json.remark === "string" && /runtime error|timed out|out of memory/i.test(json.remark)) {
              throw new Error("Overpass: " + json.remark);
            }
            if (!json || !Array.isArray(json.elements)) throw new Error("Respons tidak valid");
            finish(resolve, { elements: slimElements(json.elements) });
          })
          .catch((err) => {
            if (settled) return;
            console.warn(`Gagal terhubung ke ${endpoint}:`, err.message);
            failures++;
            if (failures >= OVERPASS_ENDPOINTS.length) {
              finish(reject, new Error("Semua endpoint Overpass API gagal merespons."));
            } else if (staggerTimer) {
              /* Jangan menunggu jeda: langsung coba mirror berikutnya */
              clearTimeout(staggerTimer);
              launch();
            } else {
              launch();
            }
          })
          .finally(() => clearTimeout(abortTimer));
      }

      launch();
    });
  }

  /* Pemanggilan Overpass: cache segar -> request yang sedang jalan -> jaringan -> cache lama */
  function fetchOverpass(query) {
    const cacheKey = "ovp:" + hashString(query);

    const fresh = cacheGet(cacheKey, OVERPASS_CACHE_TTL_MS);
    if (fresh) {
      console.log("Overpass: memakai hasil cache.");
      return Promise.resolve(fresh.data);
    }

    if (overpassInflight.has(cacheKey)) return overpassInflight.get(cacheKey);

    const promise = raceOverpass(query)
      .then((data) => {
        cacheSet(cacheKey, data);
        return data;
      })
      .catch((err) => {
        const stale = cacheGet(cacheKey, STALE_MAX_AGE_MS);
        if (stale) {
          console.warn("Overpass gagal, memakai cache lama.", err);
          return stale.data;
        }
        throw err;
      })
      .finally(() => overpassInflight.delete(cacheKey));

    overpassInflight.set(cacheKey, promise);
    return promise;
  }

  function chunkArray(items, size) {
    const chunks = [];
    for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
    return chunks;
  }

  /* Jalankan worker untuk setiap item dengan batas paralelisme; worker tidak boleh melempar error */
  async function mapWithConcurrency(items, limit, worker) {
    const results = new Array(items.length);
    let next = 0;
    async function lane() {
      while (next < items.length) {
        const index = next++;
        results[index] = await worker(items[index], index);
      }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
    return results;
  }

  /* Ambil faskes untuk sekumpulan titik, dipecah menjadi query kecil (OVERPASS_POINTS_PER_QUERY titik).
     Kegagalan satu query tidak menggagalkan yang lain: titik pada query gagal dilaporkan di failedPoints,
     BUKAN dianggap "tidak punya faskes". */
  async function fetchShelterElements(points, radiusM, isStale) {
    const chunks = chunkArray(points, OVERPASS_POINTS_PER_QUERY);

    const results = await mapWithConcurrency(chunks, OVERPASS_CONCURRENCY, async (chunk) => {
      const query = buildBufferOverpassQuery(chunk, radiusM);
      for (let attempt = 0; attempt <= OVERPASS_CHUNK_RETRIES; attempt++) {
        if (isStale()) break;
        try {
          const payload = await fetchOverpass(query);
          return { chunk, ok: true, elements: Array.isArray(payload.elements) ? payload.elements : [] };
        } catch (err) {
          console.warn(`Query faskes (${chunk.length} titik) gagal, percobaan ${attempt + 1}:`, err.message);
          if (attempt < OVERPASS_CHUNK_RETRIES) await sleep(OVERPASS_RETRY_DELAY_MS);
        }
      }
      return { chunk, ok: false, elements: [] };
    });

    const output = { elements: [], okPoints: [], failedPoints: [] };
    results.forEach((result) => {
      if (result.ok) {
        output.okPoints.push(...result.chunk);
        output.elements.push(...result.elements); // duplikat antar-query dibuang di renderShelterElements
      } else {
        output.failedPoints.push(...result.chunk);
      }
    });
    return output;
  }

  /* Tandai lingkaran titik yang datanya gagal dimuat (abu-abu) supaya tidak tampak "aman/kosong" */
  function markCirclesFailed(points) {
    points.forEach((pt) => {
      if (pt.circle && typeof pt.circle.setStyle === "function") {
        pt.circle.setStyle({ color: "#9e9e9e", dashArray: "2, 6", fillOpacity: 0.03 });
      }
    });
  }

  function shelterIcon() {
    return L.divIcon({
      className: "pb-marker",
      html: `
        <span style="
          display:flex;align-items:center;justify-content:center;
          width:16px;height:16px;border-radius:50% 50% 50% 0;
          background:#2e7d32;transform:rotate(-45deg);
          box-shadow:0 1px 4px rgba(0,0,0,0.3);border:1.5px solid #fff;
        ">
          <i class="fa-solid fa-hospital" style="transform:rotate(45deg);color:#fff;font-size:8px;"></i>
        </span>
      `,
      iconSize: [16, 16],
      iconAnchor: [8, 16],
      popupAnchor: [0, -16],
    });
  }

  function shelterTypeLabel(amenity) {
    if (amenity === "hospital") return "Rumah Sakit";
    if (amenity === "clinic") return "Klinik / Puskesmas";
    if (amenity === "shelter") return "Tempat Perlindungan";
    if (amenity === "doctors") return "Praktik Dokter";
    return titleCase(amenity || "Fasilitas Kesehatan");
  }

  function buildShelterPopup(tags, distanceInKm) {
    const name = (tags && tags.name && String(tags.name).trim()) || "Fasilitas Kesehatan";
    const typeLabel = shelterTypeLabel(tags && tags.amenity);
    const distLabel =
      typeof distanceInKm === "number" && distanceInKm !== Infinity
        ? `<div style="font-size:12px;color:#2e7d32;font-weight:600;margin-bottom:4px;"><i class="fa-solid fa-route"></i> Jarak: ±${distanceInKm.toFixed(2)} km dari lokasi bencana</div>`
        : "";

    return `
      <div style="min-width:190px;font-family:inherit;">
        <div style="display:flex;align-items:center;gap:6px;font-weight:700;color:#2e7d32;margin-bottom:4px;">
          <i class="fa-solid fa-hospital"></i> ${escapeHtml(name)}
        </div>
        <div style="font-size:12.5px;color:#5A6472;margin-bottom:4px;">
          ${escapeHtml(typeLabel)}
        </div>
        ${distLabel}
        <div style="font-size:11px;color:#8a6d3b;background:#fcf8e3;border:1px solid #faebcc;border-radius:6px;padding:5px 7px;margin:4px 0 6px;line-height:1.35;">
          Catatan: ini fasilitas kesehatan terdekat dari OpenStreetMap, bukan titik evakuasi resmi.
        </div>
        <span class="source-badge overpass">🏥 Sumber: OpenStreetMap (Overpass API)</span>
      </div>
    `;
  }

  /* Pilih faskes untuk setiap titik, HANYA yang berada di dalam buffer titik itu.
     - Buffer dicoba bertahap (SHELTER_RADIUS_STEPS_KM = 5, 8, 10, 15 km); tahapan pertama
       yang berisi faskes dipakai, dan lingkaran titik itu diperbesar sesuai tahapan.
     - maxStepKm membatasi tahapan yang dievaluasi, sesuai radius data yang sudah diambil
       (supaya "faskes terdekat" tidak keliru karena datanya belum lengkap).
     - Faskes di area tumpang tindih beberapa buffer hanya digambar satu kali.
     Mengembalikan jumlah marker baru, titik yang belum dapat faskes, dan jumlah titik yang
     tetap kosong setelah tahapan terakhir. */
  function renderShelterElements(elements, referencePoints, perPoint, maxStepKm) {
    const stepLimitKm = typeof maxStepKm === "number" ? maxStepKm : Infinity;
    const seenIds = new Set();
    const validElements = [];

    elements.forEach((el) => {
      const lat =
        typeof el.lat === "number"
          ? el.lat
          : el.center && typeof el.center.lat === "number"
          ? el.center.lat
          : null;
      const lon =
        typeof el.lon === "number"
          ? el.lon
          : el.center && typeof el.center.lon === "number"
          ? el.center.lon
          : null;

      if (lat === null || lon === null) return;

      /* id OSM bisa sama antara node/way/relation, jadi kuncinya digabung dengan tipe */
      const uniqueKey = `${el.type}/${el.id}`;
      if (seenIds.has(uniqueKey)) return;
      seenIds.add(uniqueKey);

      validElements.push({ _key: uniqueKey, tags: el.tags || {}, _lat: lat, _lon: lon, _distance: Infinity });
    });

    const chosen = new Map();
    const emptyPoints = [];
    let emptyCount = 0;

    referencePoints.forEach((pt) => {
      const ptLng = typeof pt.lng === "number" ? pt.lng : pt.lon;
      const sorted = validElements
        .map((el) => ({ el, d: getDistanceInKm(pt.lat, ptLng, el._lat, el._lon) }))
        .sort((a, b) => a.d - b.d);

      const allSteps = pt.fixedRadius ? [Infinity] : SHELTER_RADIUS_STEPS_KM;
      const steps = allSteps.filter((s) => s <= stepLimitKm);
      const isFinalStage = steps.length > 0 && steps[steps.length - 1] === allSteps[allSteps.length - 1];

      let radiusKm = null;
      let nearby = [];
      for (const step of steps) {
        nearby = sorted.filter((item) => item.d <= step).slice(0, perPoint);
        if (nearby.length > 0) {
          radiusKm = step;
          break;
        }
      }

      if (radiusKm === null) {
        nearby = [];
        emptyPoints.push(pt);
        if (isFinalStage) {
          emptyCount++;
          radiusKm = steps[steps.length - 1]; // tampilkan buffer terluas yang sudah dicoba
        }
      }

      /* radiusKm = 0 berarti "belum ada buffer yang berisi faskes" pada tahap ini */
      pt.radiusKm = radiusKm === null ? 0 : radiusKm;
      if (pt.circle && Number.isFinite(pt.radiusKm) && pt.radiusKm > 0) {
        pt.circle.setRadius(pt.radiusKm * 1000);
      }

      nearby.forEach(({ el }) => chosen.set(el._key, el));

      console.log(
        `📍 Titik (${pt.lat.toFixed(4)}, ${Number(ptLng).toFixed(4)}): ${nearby.length} faskes, buffer ${
          radiusKm === null ? "belum ditemukan" : Number.isFinite(radiusKm) ? radiusKm + " km" : "tampilan peta"
        }`
      );
    });

    const selected = Array.from(chosen.values());

    /* Jarak di popup = jarak ke titik bencana terdekat yang buffernya memuat faskes itu */
    selected.forEach((el) => {
      let minDistance = Infinity;
      referencePoints.forEach((pt) => {
        const ptLng = typeof pt.lng === "number" ? pt.lng : pt.lon;
        const dist = getDistanceInKm(pt.lat, ptLng, el._lat, el._lon);
        if (dist <= pt.radiusKm && dist < minDistance) minDistance = dist;
      });
      el._distance = minDistance;
    });
    selected.sort((a, b) => a._distance - b._distance);

    let renderedCount = 0;
    selected.forEach((el) => {
      if (renderedShelterKeys.has(el._key)) return;
      renderedShelterKeys.add(el._key);

      const marker = L.marker([el._lat, el._lon], {
        icon: shelterIcon(),
        zIndexOffset: -1000,
      });
      marker.bindPopup(buildShelterPopup(el.tags, el._distance));
      shelterLayerGroup.addLayer(marker);
      renderedCount++;
    });

    console.log(`🏥 Berhasil merender ${renderedCount} titik faskes.`);
    return { renderedCount, emptyCount, emptyPoints };
  }

  async function loadShelterViewportFallback(map, notify, isStale) {
    try {
      const query = buildViewportOverpassQuery(map);
      const payload = await fetchOverpass(query);
      if (isStale()) return;

      const elements = Array.isArray(payload.elements) ? payload.elements : [];

      const center = map.getCenter();
      const referencePoints = [{ lat: center.lat, lng: center.lng, fixedRadius: true }];

      const result = renderShelterElements(elements, referencePoints, SHELTERS_FOR_VIEWPORT);

      if (result.renderedCount === 0 && notify) {
        notify("Tidak ditemukan fasilitas kesehatan pada tampilan peta saat ini.");
      }
    } catch (error) {
      if (isStale()) return;
      console.error("Gagal memuat data faskes fallback Overpass:", error);
      setStatus("error", "Gagal memuat titik evakuasi/faskes (Overpass API)");
      if (notify) notify("Gagal memuat data faskes. Coba lagi nanti.");
    }
  }

  window.loadShelterData = async function loadShelterData(map) {
    const requestId = ++shelterRequestId;
    const isStale = () => requestId !== shelterRequestId;

    if (!shelterLayerGroup) shelterLayerGroup = L.layerGroup();

    shelterLayerGroup.clearLayers();
    renderedShelterKeys.clear();
    activeBufferCircles = [];
    shelterLayerGroup.addTo(map);

    const notify = typeof window.showToast === "function" ? window.showToast : null;
    const { points, overflowCount } = getActiveNonEarthquakeDisasterPoints();

    /* Mode tampilan peta HANYA dipakai jika memang tidak ada titik bencana.
       Jika ada titik bencana tetapi Overpass gagal, jangan menampilkan faskes sembarang
       di luar buffer: lebih baik kosong + pesan error daripada menyesatkan. */
    if (points.length === 0) {
      if (notify) notify("Tidak ada bencana aktif — menampilkan faskes pada tampilan peta.");
      await loadShelterViewportFallback(map, notify, isStale);
      return;
    }

    /* Lingkaran awal 5 km; diperbesar per titik sesuai tahapan yang berhasil (8/10/15 km).
       B8: non-interaktif agar tidak menangkap klik peta. */
    points.forEach((point) => {
      point.circle = L.circle([point.lat, point.lng], {
        radius: SHELTER_BASE_RADIUS_M,
        color: "#2e7d32",
        weight: 1,
        dashArray: "4, 4",
        fillOpacity: 0.08,
        interactive: false,
      }).addTo(shelterLayerGroup);
      activeBufferCircles.push(point.circle);
    });

    const perPoint = getSheltersPerPoint(points.length);
    const maxKm = SHELTER_MAX_RADIUS_M / 1000;
    const failedPoints = [];
    let emptyCount = 0;

    try {
      /* Tahap 1: semua titik, data sampai 8 km -> tahapan 5 dan 8 km (query dipecah per beberapa titik) */
      const stage1 = await fetchShelterElements(points, SHELTER_FIRST_QUERY_RADIUS_M, isStale);
      if (isStale()) return;
      failedPoints.push(...stage1.failedPoints);

      if (stage1.okPoints.length === 0) {
        markCirclesFailed(failedPoints);
        setStatus("error", "Gagal memuat titik evakuasi/faskes (Overpass API)");
        if (notify) notify("Gagal memuat data faskes. Coba lagi nanti.");
        return;
      }

      const first = renderShelterElements(
        stage1.elements,
        stage1.okPoints,
        perPoint,
        SHELTER_FIRST_QUERY_RADIUS_M / 1000
      );

      /* Tahap 2: hanya titik yang masih kosong, data sampai 15 km -> tahapan 10 dan 15 km */
      if (first.emptyPoints.length > 0) {
        const stage2 = await fetchShelterElements(first.emptyPoints, SHELTER_MAX_RADIUS_M, isStale);
        if (isStale()) return;
        failedPoints.push(...stage2.failedPoints);

        if (stage2.okPoints.length > 0) {
          const wide = renderShelterElements(stage2.elements, stage2.okPoints, perPoint, maxKm);
          emptyCount = wide.emptyCount;
        }
      }

      markCirclesFailed(failedPoints);

      const notes = [];
      if (failedPoints.length > 0) {
        notes.push(`${failedPoints.length} titik gagal dimuat faskenya (lingkaran abu-abu), coba lagi nanti`);
      }
      if (emptyCount > 0) {
        notes.push(`${emptyCount} dari ${points.length} titik tidak punya faskes dalam ${maxKm} km`);
      }
      if (overflowCount > 0) {
        notes.push(`${overflowCount} titik bencana terlama tidak diproses (maks. ${MAX_BUFFER_POINTS} titik)`);
      }
      if (notes.length > 0 && notify) notify(notes.join(" · ") + ".");
    } catch (error) {
      if (isStale()) return;
      console.error("Gagal memuat data faskes Overpass:", error);
      markCirclesFailed(points);
      setStatus("error", "Gagal memuat titik evakuasi/faskes (Overpass API)");
      if (notify) notify("Gagal memuat data faskes. Coba lagi nanti.");
    }
  };

  window.removeShelterOverlay = function removeShelterOverlay(map) {
    shelterRequestId++; // batalkan request yang masih berjalan agar tidak muncul setelah layer dimatikan
    activeBufferCircles = [];
    if (shelterLayerGroup) map.removeLayer(shelterLayerGroup);
  };

  /* =========================================================
     B5: SATU penjadwal untuk pemuatan faskes.
     Semua pemanggil (init, refresh laporan, approve, resolve,
     kedaluwarsa, perubahan filter) masuk ke sini.
     - Debounce agar tidak ada balapan saat init.
     - Muat ulang hanya jika himpunan titik berubah.
     ========================================================= */
  const SHELTER_SCHEDULE_DELAY_MS = 800;
  let shelterScheduleTimer = null;
  let shelterLastSignature = null;

  function computeShelterSignature() {
    const { points } = getActiveNonEarthquakeDisasterPoints();
    const checkbox = document.getElementById("chk-shelter");
    const enabled = !checkbox || checkbox.checked;
    const parts = points.map((p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)},${p.type}`);
    return (enabled ? "on" : "off") + "|" + parts.sort().join(";");
  }

  window.requestShelterRefresh = function requestShelterRefresh(map, options) {
    const targetMap = map || window.mapRef;
    if (!targetMap) return;

    const force = !!(options && options.force);
    clearTimeout(shelterScheduleTimer);
    shelterScheduleTimer = setTimeout(() => {
      const signature = computeShelterSignature();
      if (!force && signature === shelterLastSignature) return;
      shelterLastSignature = signature;
      window.loadShelterData(targetMap);
    }, SHELTER_SCHEDULE_DELAY_MS);
  };

  /* Dipanggil saat himpunan titik berubah tanpa lewat filter (mis. setelah resolve) */
  window.invalidateShelterSignature = function invalidateShelterSignature() {
    shelterLastSignature = null;
  };
})();
