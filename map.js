/* map.js */
(function () {
  /* =========================================================
     Filter layer bersama — dipakai api.js, report.js, stats.js
     ========================================================= */

  /* Jenis yang punya checkbox sendiri memakai checkbox itu.
     Jenis tanpa checkbox (fire, haze, volcano, disaster, dsb.)
     dikendalikan checkbox "Lainnya", jadi tidak pernah hilang permanen. */
  function isDisasterTypeVisible(type) {
    const key = String(type == null ? "" : type).toLowerCase().trim() || "other";

    const ownCheckbox = document.querySelector('[data-layer="' + key + '"]');
    if (ownCheckbox) return !!ownCheckbox.checked;

    const otherCheckbox = document.querySelector('[data-layer="other"]');
    return otherCheckbox ? !!otherCheckbox.checked : true;
  }

  function getActiveDisasterTypes() {
    const types = [];
    document.querySelectorAll("[data-layer]").forEach((checkbox) => {
      const key = checkbox.dataset.layer;
      if (key === "gempa" || key === "shelter" || key === "weather") return;
      if (checkbox.checked) types.push(key);
    });
    return types;
  }

  window.isDisasterTypeVisible = isDisasterTypeVisible;
  window.getActiveDisasterTypes = getActiveDisasterTypes;

  /* =========================================================
     Inisialisasi peta
     ========================================================= */

  document.addEventListener("DOMContentLoaded", function () {
    const INDONESIA_CENTER = [-2.5, 118.0];
    const DEFAULT_ZOOM = 5;
    const DATA_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
    const MOBILE_QUERY = "(max-width: 720px)";

    function safeUpdateDashboardStats() {
      try {
        if (typeof window.updateDashboardStats === "function") {
          window.updateDashboardStats();
        }
      } catch (error) {
        console.error("Gagal memperbarui statistik dashboard:", error);
      }
    }
    window.safeUpdateDashboardStats = safeUpdateDashboardStats;

    const map = L.map("map", {
      center: INDONESIA_CENTER,
      zoom: DEFAULT_ZOOM,
      zoomControl: false,
    });

    window.mapRef = map;

    map.invalidateSize();
    setTimeout(() => map.invalidateSize(), 300);

    const osmBasemap = L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
      {
        attribution: "Tiles &copy; Esri &mdash; World Street Map",
        maxZoom: 19,
      }
    );
    osmBasemap.addTo(map);

    /* U2: kontrol zoom dipindah ke kanan bawah agar tidak tertutup sidebar */
    L.control.zoom({ position: "bottomright" }).addTo(map);
    L.control.scale({ position: "bottomleft", imperial: false }).addTo(map);

    /* ---------- Sidebar ---------- */
    const sidebar = document.getElementById("sidebar");
    const sidebarToggle = document.getElementById("sidebarToggle");
    const sidebarCollapse = document.getElementById("sidebarCollapse");

    function collapseSidebar() {
      if (!sidebar) return;
      sidebar.classList.add("is-collapsed");
      if (sidebarToggle) {
        sidebarToggle.classList.add("is-visible");
        sidebarToggle.setAttribute("aria-expanded", "false");
      }
    }

    function expandSidebar() {
      if (!sidebar) return;
      sidebar.classList.remove("is-collapsed");
      if (sidebarToggle) {
        sidebarToggle.classList.remove("is-visible");
        sidebarToggle.setAttribute("aria-expanded", "true");
      }
      map.invalidateSize();
    }

    if (sidebarCollapse) sidebarCollapse.addEventListener("click", collapseSidebar);
    if (sidebarToggle) sidebarToggle.addEventListener("click", expandSidebar);

    /* U3: di layar kecil sidebar tertutup saat awal */
    if (window.matchMedia(MOBILE_QUERY).matches) {
      collapseSidebar();
      setTimeout(() => map.invalidateSize(), 320);
    }

    /* ---------- Filter terpadu ---------- */
    let openMeteoClickEnabled = true;

    function applyAllFilters() {
      if (typeof window.filterPetaBencanaData === "function") window.filterPetaBencanaData();
      if (typeof window.applyReportFilter === "function") window.applyReportFilter();
      safeUpdateDashboardStats();
      if (typeof window.requestShelterRefresh === "function") window.requestShelterRefresh(map);
    }
    window.applyAllFilters = applyAllFilters;

    /* ---------- Checkbox layer ---------- */
    document.querySelectorAll("[data-layer]").forEach((checkbox) => {
      checkbox.addEventListener("change", (event) => {
        const layerKey = event.target.dataset.layer;
        const checked = event.target.checked;

        if (layerKey === "gempa") {
          if (checked) {
            if (typeof window.loadBmkgData === "function") window.loadBmkgData(map);
          } else if (typeof window.removeBmkgOverlay === "function") {
            window.removeBmkgOverlay(map);
          }
          return;
        }

        if (layerKey === "shelter") {
          if (checked) {
            if (typeof window.requestShelterRefresh === "function") window.requestShelterRefresh(map);
          } else if (typeof window.removeShelterOverlay === "function") {
            window.removeShelterOverlay(map);
          }
          return;
        }

        if (layerKey === "weather") {
          openMeteoClickEnabled = checked;
          return;
        }

        /* Semua layer bencana: flood, wind, landslide, earthquake, other */
        applyAllFilters();
      });
    });

    /* ---------- B7: satu marker "Lokasi Saya" ---------- */
    let locateMarker = null;

    const locateBtn = document.getElementById("locateBtn");
    if (locateBtn) {
      locateBtn.addEventListener("click", () => {
        if (!navigator.geolocation) {
          alert("Geolocation tidak didukung browser ini.");
          return;
        }

        navigator.geolocation.getCurrentPosition(
          (position) => {
            const { latitude, longitude } = position.coords;

            if (locateMarker) {
              locateMarker.setLatLng([latitude, longitude]);
            } else {
              locateMarker = L.marker([latitude, longitude])
                .addTo(map)
                .bindPopup("Lokasi Anda saat ini");
            }

            locateMarker.openPopup();
            map.flyTo([latitude, longitude], 13);
          },
          () => alert("Tidak dapat mengambil lokasi Anda.")
        );
      });
    }

    /* ---------- Fitur pelaporan warga ---------- */
    try {
      if (typeof initReportFeature === "function") {
        initReportFeature(map);
      }
    } catch (error) {
      console.error("Gagal menginisialisasi fitur pelaporan warga:", error);
    }

    safeUpdateDashboardStats();

    const exportGeoJsonBtn = document.getElementById("exportGeoJsonBtn");
    if (exportGeoJsonBtn && typeof exportUserReportsGeoJSON === "function") {
      exportGeoJsonBtn.addEventListener("click", exportUserReportsGeoJSON);
    }

    window.addEventListener("resize", () => map.invalidateSize());

    /* =========================================================
       B4: muat ulang berkala, jeda saat tab tersembunyi
       ========================================================= */
    let lastExternalRefresh = 0;
    let externalRefreshRunning = false;

    async function refreshExternalData() {
      if (document.hidden || externalRefreshRunning) return;
      externalRefreshRunning = true;

      try {
        if (typeof window.loadPetaBencanaData === "function") {
          await window.loadPetaBencanaData(map);
        }

        const gempaCheckbox = document.querySelector('[data-layer="gempa"]');
        const gempaActive = !gempaCheckbox || gempaCheckbox.checked;
        if (gempaActive && typeof window.loadBmkgData === "function") {
          await window.loadBmkgData(map, { force: true });
        }

        lastExternalRefresh = Date.now();
        applyAllFilters();
      } catch (error) {
        console.error("Gagal memuat ulang data eksternal:", error);
      } finally {
        externalRefreshRunning = false;
      }
    }

    (async function initializeDataSources() {
      try {
        if (typeof loadPetaBencanaData === "function") await loadPetaBencanaData(map);
      } catch (error) {
        console.error("PetaBencana Error:", error);
      } finally {
        safeUpdateDashboardStats();
      }

      try {
        if (typeof loadBmkgData === "function") await loadBmkgData(map);
      } catch (error) {
        console.error("BMKG Error:", error);
      }

      const shelterCheckbox = document.getElementById("chk-shelter");
      if (shelterCheckbox && shelterCheckbox.checked) {
        try {
          if (typeof window.requestShelterRefresh === "function") window.requestShelterRefresh(map);
        } catch (error) {
          console.error("Shelter Error:", error);
        }
      }

      lastExternalRefresh = Date.now();
    })();

    setInterval(refreshExternalData, DATA_REFRESH_INTERVAL_MS);

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) return;
      if (Date.now() - lastExternalRefresh >= DATA_REFRESH_INTERVAL_MS) {
        refreshExternalData();
      }
    });

    /* =========================================================
       Klik peta untuk cuaca
       ========================================================= */
    map.on("click", async function (e) {
      // Abaikan jika sedang memilih lokasi bencana atau jika modal sedang terbuka
      if (
        typeof window.isReportLocationSelectionActive === "function" &&
        window.isReportLocationSelectionActive()
      ) {
        return;
      }

      if (document.querySelector(".modal-overlay.is-open")) {
        return;
      }

      if (!openMeteoClickEnabled) return;

      // B8: klik di dalam lingkaran buffer faskes tidak memunculkan popup cuaca
      if (
        typeof window.isInsideActiveShelterBuffer === "function" &&
        window.isInsideActiveShelterBuffer(e.latlng)
      ) {
        return;
      }

      const { lat, lng } = e.latlng;
      await fetchWeatherOnClick(lat, lng, map, e.latlng);
    });

    function escapeHtmlText(str) {
      return String(str == null ? "" : str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    }

    async function fetchWeatherOnClick(lat, lng, mapInstance, latlng) {
      const popup = L.popup()
        .setLatLng(latlng)
        .setContent('<div style="font-size:12.5px;padding:2px 0;">Memuat data cuaca...</div>')
        .openOn(mapInstance);

      try {
        const response = await fetch(
          `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current_weather=true`
        );

        if (!response.ok) throw new Error("Gagal memuat cuaca");

        const payload = await response.json();
        const current = payload && payload.current_weather;

        if (!current) throw new Error("Data cuaca tidak lengkap");

        /* K2: data eksternal di-escape sebelum masuk innerHTML */
        popup.setContent(`
          <div style="min-width:190px;font-family:inherit;">
            <div style="display:flex;align-items:center;gap:6px;font-weight:700;color:#00695c;margin-bottom:6px;">
              <i class="fa-solid fa-cloud-sun"></i> Cuaca Lokasi Ini
            </div>
            <div style="font-size:12.5px;margin-bottom:3px;">
              <i class="fa-solid fa-temperature-half"></i> Suhu: ${escapeHtmlText(current.temperature)}°C
            </div>
            <div style="font-size:12.5px;margin-bottom:3px;">
              <i class="fa-solid fa-wind"></i> Kecepatan Angin: ${escapeHtmlText(current.windspeed)} km/h
            </div>
            <span class="source-badge openmeteo">🌤️ Sumber: Open-Meteo API</span>
          </div>
        `);
      } catch (error) {
        popup.setContent('<div style="font-size:12.5px;color:#E63946;">Gagal memuat data cuaca.</div>');
      }
    }
  });
})();