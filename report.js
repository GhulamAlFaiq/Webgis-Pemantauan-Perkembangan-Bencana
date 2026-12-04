/* =========================================================
   WebGIS Pemantauan Bencana — Laporan Warga (Crowdsourcing)
   ========================================================= */

(function () {
  const TABLE_NAME = "reports";
  const PHOTO_BUCKET = "disaster-photos";
  const MAX_PHOTO_BYTES = 4 * 1024 * 1024; // 4 MB
  const REFRESH_INTERVAL_MS = 5 * 60 * 1000;

  const DISASTER_LABELS = {
    flood: "Banjir",
    landslide: "Tanah Longsor",
    wind: "Angin Kencang",
    earthquake: "Gempa Bumi",
    other: "Lainnya",
  };

  let mapRef = null;
  let userReportsLayer = null;
  let isSelectingLocation = false;

  let cachedReports = [];
  let visibleReports = [];
  let markersById = {};

  /* Escape untuk konteks teks DAN atribut (& < > " '). */
  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function rowToReport(row) {
    return {
      id: row.id,
      lat: typeof row.lat === "number" ? row.lat : parseFloat(row.lat),
      lng: typeof row.lng === "number" ? row.lng : parseFloat(row.lng),
      disasterType: row.jenis,
      description: row.deskripsi,
      reporterName: row.nama,
      createdAt: row.created_at || null,
      expiresAt: row.expires_at || null,
      status: row.status,
      photoUrl: row.photo_url || null,
      isAnonymous: !!row.is_anonymous,
      userId: row.user_id || null,
    };
  }

  function formatDateTime(isoString) {
    const date = new Date(isoString);
    if (isNaN(date.getTime())) return "-";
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

  function formatRemainingTime(expiresAtIso) {
    if (!expiresAtIso) return "Waktu kedaluwarsa tidak diketahui";
    const diffMs = new Date(expiresAtIso).getTime() - Date.now();
    if (Number.isNaN(diffMs)) return "Waktu kedaluwarsa tidak diketahui";
    if (diffMs <= 0) return "Kedaluwarsa";

    const totalMinutes = Math.floor(diffMs / 60000);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;

    if (hours >= 1) return `Sisa waktu: ${hours} jam lagi`;
    return `Sisa waktu: ${Math.max(minutes, 1)} menit lagi`;
  }

  function createUserReportIcon() {
    return L.divIcon({
      className: "user-report-marker",
      html: `
        <span style="
          position:relative;display:flex;align-items:center;justify-content:center;
          width:32px;height:32px;border-radius:50% 50% 50% 0;
          background:#FF6B35;transform:rotate(-45deg);
          box-shadow:0 3px 8px rgba(0,0,0,0.4);border:2px solid #fff;
        ">
          <i class="fa-solid fa-user" style="transform:rotate(45deg);color:#fff;font-size:13px;"></i>
        </span>
      `,
      iconSize: [32, 32],
      iconAnchor: [16, 32],
      popupAnchor: [0, -30],
    });
  }

  function buildReportPopup(report) {
    const label = DISASTER_LABELS[report.disasterType] || "Lainnya";
    const photoHtml = report.photoUrl
      ? `<div style="margin-top:8px;margin-bottom:6px;">
           <a href="${escapeHtml(report.photoUrl)}" target="_blank" rel="noopener noreferrer">
             <img src="${escapeHtml(report.photoUrl)}" style="width:100%;max-height:140px;object-fit:cover;border-radius:8px;cursor:pointer;" alt="Foto laporan">
           </a>
         </div>`
      : "";

    const currentUser = typeof window.getCurrentUser === "function" ? window.getCurrentUser() : null;
    const isAdmin = !!(currentUser && currentUser.role === "admin");
    const isOwner = !!(currentUser && report.userId && currentUser.id === report.userId);

    const actionHtml = (isAdmin || isOwner)
      ? `<button type="button" class="btn-delete-report" data-resolve-report="${escapeHtml(report.id)}">
           ✅ Selesaikan / Hapus Laporan
         </button>`
      : "";

    return `
      <div style="min-width:215px;font-family:inherit;">
        <div style="display:flex;align-items:center;gap:6px;font-weight:700;color:#FF6B35;margin-bottom:4px;">
          <i class="fa-solid fa-user"></i> Laporan Warga · ${escapeHtml(label)}
        </div>
        ${photoHtml}
        <div style="font-size:12.5px;color:#16212b;margin-bottom:6px;line-height:1.4;">
          ${escapeHtml(report.description || "Tidak ada deskripsi tambahan.")}
        </div>
        <div style="font-size:12px;color:#5A6472;margin-bottom:2px;">
          <i class="fa-regular fa-user"></i> ${escapeHtml(report.reporterName || "Anonim")}
        </div>
        <div style="font-size:11.5px;color:#5A6472;margin-bottom:6px;">
          <i class="fa-regular fa-clock"></i> ${escapeHtml(formatDateTime(report.createdAt))}
        </div>
        <div style="margin-bottom:8px;">
          <span class="ttl-badge">⏳ ${escapeHtml(formatRemainingTime(report.expiresAt))}</span>
          <span class="source-badge user-report">👤 Sumber: Crowdsourcing Warga</span>
        </div>
        ${actionHtml}
      </div>
    `;
  }

  function renderReportMarker(report) {
    if (!userReportsLayer || !report || report.id == null) return;
    if (Number.isNaN(report.lat) || Number.isNaN(report.lng)) return;

    const marker = L.marker([report.lat, report.lng], { icon: createUserReportIcon() });
    marker.bindPopup(buildReportPopup(report));
    marker.on("popupopen", () => marker.setPopupContent(buildReportPopup(report)));

    userReportsLayer.addLayer(marker);
    markersById[report.id] = marker;
  }

  function removeReportMarker(id) {
    const marker = markersById[id];
    if (marker && userReportsLayer) {
      userReportsLayer.removeLayer(marker);
    }
    delete markersById[id];
  }

  /* U4: kompres foto di client sebelum upload (sisi terpanjang 1600px, JPEG 0.8). */
  const PHOTO_MAX_EDGE_PX = 1600;
  const PHOTO_JPEG_QUALITY = 0.8;

  function loadImageElement(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("Gagal membaca berkas gambar."));
      };
      img.src = url;
    });
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise((resolve) => {
      if (!canvas.toBlob) {
        resolve(null);
        return;
      }
      canvas.toBlob((blob) => resolve(blob), type, quality);
    });
  }

  async function compressPhoto(file) {
    if (!file || !/^image\//.test(file.type || "")) return file;

    try {
      const img = await loadImageElement(file);
      const longest = Math.max(img.naturalWidth || 0, img.naturalHeight || 0);
      if (!longest) return file;

      const scale = longest > PHOTO_MAX_EDGE_PX ? PHOTO_MAX_EDGE_PX / longest : 1;
      const width = Math.max(1, Math.round((img.naturalWidth || longest) * scale));
      const height = Math.max(1, Math.round((img.naturalHeight || longest) * scale));

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;

      const ctx = canvas.getContext("2d");
      if (!ctx) return file;
      ctx.drawImage(img, 0, 0, width, height);

      const blob = await canvasToBlob(canvas, "image/jpeg", PHOTO_JPEG_QUALITY);
      if (!blob) return file;
      if (blob.size >= file.size) return file; // jangan malah memperbesar

      return new File([blob], "foto.jpg", { type: "image/jpeg" });
    } catch (error) {
      console.warn("Kompresi foto gagal, memakai berkas asli:", error);
      return file;
    }
  }

  async function uploadPhoto(file) {
    const { data: sessionData } = await window.sb.auth.getSession();
    const uid = sessionData && sessionData.session ? sessionData.session.user.id : null;
    if (!uid) throw new Error("Sesi berakhir. Silakan login kembali.");

    const fromMime = (file.type || "").split("/")[1] || "";
    const ext = /^[a-z0-9]{2,5}$/i.test(fromMime) ? fromMime.toLowerCase() : "jpg";
    const path = `${uid}/${crypto.randomUUID()}.${ext}`;

    const { error } = await window.sb.storage
      .from(PHOTO_BUCKET)
      .upload(path, file, { contentType: file.type || "image/jpeg", upsert: false });

    if (error) throw new Error((error && error.message) || "Gagal mengunggah foto.");

    const { data } = window.sb.storage.from(PHOTO_BUCKET).getPublicUrl(path);
    return data.publicUrl;
  }

  /* Hanya laporan approved yang belum kedaluwarsa, disaring di server. */
  async function fetchActiveReports() {
    const { data, error } = await window.sb
      .from(TABLE_NAME)
      .select("id, jenis, deskripsi, nama, lat, lng, created_at, expires_at, photo_url, status, is_anonymous, user_id")
      .eq("status", "approved")
      .gt("expires_at", new Date().toISOString())
      .order("created_at", { ascending: false })
      .limit(500);

    if (error) throw new Error((error && error.message) || "Gagal memuat laporan.");

    return (data || []).map(rowToReport);
  }

  async function insertReport(report) {
    const { error } = await window.sb.from(TABLE_NAME).insert({
      id: report.id,
      jenis: report.disasterType,
      deskripsi: report.description,
      lat: report.lat,
      lng: report.lng,
      is_anonymous: !!report.isAnonymous,
      photo_url: report.photoUrl || null,
    });

    if (error) throw new Error((error && error.message) || "Gagal mengirim laporan ke server.");

    return report;
  }

  async function resolveReportOnSupabase(id) {
    const { error } = await window.sb.rpc("resolve_report", { report_id: id });
    if (error) throw new Error((error && error.message) || "Gagal menyelesaikan laporan.");
  }

  function showToast(message) {
    const toast = document.getElementById("toast");
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("is-visible");
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => {
      toast.classList.remove("is-visible");
    }, 3500);
  }

  function safeUpdateDashboardStats() {
    if (typeof window.updateDashboardStats !== "function") return;
    try {
      window.updateDashboardStats();
    } catch (error) {
      console.error("Gagal memperbarui statistik dashboard:", error);
    }
  }

  function activateLocationSelectionMode(map) {
    if (isSelectingLocation) return;
    isSelectingLocation = true;
    const targetMap = map || mapRef || window.mapRef;
    if (!targetMap) return;

    targetMap.getContainer().classList.add("crosshair-cursor-enabled");
    showToast("Klik lokasi kejadian pada peta... (Tekan ESC untuk batal)");
    targetMap.once("click", handleMapClick);
  }

  function deactivateLocationSelectionMode(map) {
    isSelectingLocation = false;
    const targetMap = map || mapRef || window.mapRef;
    if (!targetMap) return;

    targetMap.getContainer().classList.remove("crosshair-cursor-enabled");
    targetMap.off("click", handleMapClick);
  }

  function handleMapClick(e) {
    if (!e || !e.latlng) return;
    deactivateLocationSelectionMode(mapRef);
    openReportModal(e.latlng);
  }

  function openReportModal(latlng) {
    const modal = document.getElementById("reportModal");
    const latInput = document.getElementById("reportLat");
    const lngInput = document.getElementById("reportLng");

    if (!modal || !latInput || !lngInput) return;
    latInput.value = latlng.lat.toFixed(6);
    lngInput.value = latlng.lng.toFixed(6);

    modal.classList.add("is-open");
    modal.setAttribute("aria-hidden", "false");
  }

  function closeReportModal() {
    const modal = document.getElementById("reportModal");
    const form = document.getElementById("reportForm");
    if (!modal) return;
    modal.classList.remove("is-open");
    modal.setAttribute("aria-hidden", "true");
    if (form) form.reset();
  }

  async function handleFormSubmit(event) {
    event.preventDefault();

    const currentUser = typeof window.getCurrentUser === "function" ? window.getCurrentUser() : null;
    if (!currentUser) {
      showToast("Silakan login terlebih dahulu untuk melapor.");
      if (typeof window.openAuthModal === "function") window.openAuthModal();
      return;
    }

    const latEl = document.getElementById("reportLat");
    const lngEl = document.getElementById("reportLng");
    const typeEl = document.getElementById("reportType");
    const descEl = document.getElementById("reportDescription");
    const photoEl = document.getElementById("reportPhoto");
    const anonEl = document.getElementById("reportAnonymous");

    const lat = parseFloat(latEl ? latEl.value : NaN);
    const lng = parseFloat(lngEl ? lngEl.value : NaN);

    if (Number.isNaN(lat) || Number.isNaN(lng)) {
      showToast("Lokasi belum valid. Silakan pilih titik pada peta terlebih dahulu.");
      return;
    }

    const rawFile = photoEl && photoEl.files ? photoEl.files[0] : null;
    const file = rawFile ? await compressPhoto(rawFile) : null;
    if (file && file.size > MAX_PHOTO_BYTES) {
      showToast("Ukuran foto masih melebihi 4 MB setelah dikompres. Pilih foto lain.");
      return;
    }

    const submitBtn = document.getElementById("reportSubmitBtn");
    if (submitBtn) submitBtn.disabled = true;

    try {
      const reportId = crypto.randomUUID();

      let photoUrl = null;
      if (file) {
        photoUrl = await uploadPhoto(file);
      }

      const draftReport = {
        id: reportId,
        lat,
        lng,
        disasterType: typeEl ? typeEl.value : "other",
        description: descEl ? descEl.value.trim() : "",
        isAnonymous: !!(anonEl && anonEl.checked),
        createdAt: new Date().toISOString(),
        photoUrl,
      };

      await insertReport(draftReport);
      closeReportModal();
      showToast("✅ Laporan berhasil dikirim! Menunggu verifikasi admin.");
    } catch (error) {
      console.error("Gagal mengirim laporan:", error);
      showToast((error && error.message) || "Gagal mengirim laporan ke server.");
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  async function refreshReportsFromServer() {
    try {
      const reports = await fetchActiveReports();
      cachedReports = reports;
      applyReportFilter();

      if (typeof window.invalidateShelterSignature === "function") window.invalidateShelterSignature();
      if (typeof window.requestShelterRefresh === "function") window.requestShelterRefresh(mapRef);
    } catch (error) {
      console.error("Gagal memuat laporan warga dari Supabase:", error);
    }
  }

  /* B3: laporan warga ikut filter layer, sama seperti sumber lain. */
  function applyReportFilter() {
    if (!userReportsLayer) return;

    userReportsLayer.clearLayers();
    markersById = {};

    visibleReports = cachedReports.filter((report) => {
      if (typeof window.isDisasterTypeVisible === "function") {
        return window.isDisasterTypeVisible(report.disasterType);
      }
      return true;
    });

    visibleReports.forEach(renderReportMarker);
    safeUpdateDashboardStats();
  }

  window.applyReportFilter = applyReportFilter;

  /* ---------- Menyelesaikan laporan (RPC, hak diperiksa server) ---------- */
  window.resolveReport = async function resolveReport(id) {
    if (id == null) return;

    const targetReport = cachedReports.find((r) => String(r.id) === String(id));
    const currentUser = typeof window.getCurrentUser === "function" ? window.getCurrentUser() : null;
    const isAdmin = !!(currentUser && currentUser.role === "admin");
    const isOwner = !!(currentUser && targetReport && currentUser.id === targetReport.userId);

    if (!isAdmin && !isOwner) {
      showToast("⛔ Anda tidak memiliki izin untuk menyelesaikan laporan ini.");
      return;
    }

    if (typeof window.confirm === "function") {
      if (!window.confirm("Tandai laporan ini sebagai selesai dan hapus dari peta?")) return;
    }

    const resolvedId = targetReport ? targetReport.id : id;
    try {
      await resolveReportOnSupabase(resolvedId);
      removeReportMarker(resolvedId);
      cachedReports = cachedReports.filter((r) => String(r.id) !== String(resolvedId));
      visibleReports = visibleReports.filter((r) => String(r.id) !== String(resolvedId));

      /* B5: himpunan titik berubah -> jadwalkan satu kali muat ulang faskes */
      if (typeof window.invalidateShelterSignature === "function") window.invalidateShelterSignature();
      if (typeof window.requestShelterRefresh === "function") window.requestShelterRefresh(mapRef, { force: true });

      showToast("Laporan ditandai selesai dan dihapus dari peta.");
    } catch (error) {
      showToast((error && error.message) || "Gagal menyelesaikan laporan.");
    } finally {
      safeUpdateDashboardStats();
    }
  };

  window.initReportFeature = async function initReportFeature(map) {
    mapRef = map;
    window.mapRef = map;
    userReportsLayer = L.layerGroup().addTo(map);

    const reportBtn = document.getElementById("reportBtn");
    if (reportBtn) {
      reportBtn.addEventListener("click", () => {
        const user = typeof window.getCurrentUser === "function" ? window.getCurrentUser() : null;
        if (!user) {
          showToast("Silakan login terlebih dahulu untuk melapor.");
          if (typeof window.openAuthModal === "function") window.openAuthModal();
          return;
        }
        activateLocationSelectionMode(mapRef);
      });
    }

    await refreshReportsFromServer();
    setInterval(refreshReportsFromServer, REFRESH_INTERVAL_MS);
  };

  document.addEventListener("DOMContentLoaded", () => {
    const form = document.getElementById("reportForm");
    const closeBtn = document.getElementById("reportModalClose");
    const cancelBtn = document.getElementById("reportCancelBtn");
    const modal = document.getElementById("reportModal");

    if (form) form.addEventListener("submit", handleFormSubmit);
    if (closeBtn) closeBtn.addEventListener("click", closeReportModal);
    if (cancelBtn) cancelBtn.addEventListener("click", closeReportModal);

    if (modal) {
      modal.addEventListener("click", (event) => {
        if (event.target === modal) closeReportModal();
      });
    }

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        if (isSelectingLocation) {
          deactivateLocationSelectionMode(mapRef);
          showToast("Sesi pemilihan lokasi dibatalkan.");
        } else if (modal && modal.classList.contains("is-open")) {
          closeReportModal();
        }
      }
    });
  });

  /* Delegasi klik tombol "Selesaikan" (popup Leaflet, tanpa onclick inline). */
  document.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-resolve-report]");
    if (btn) window.resolveReport(btn.getAttribute("data-resolve-report"));
  });

  /* ---------- Public API (kontrak) ---------- */
  window.refreshReportsFromServer = refreshReportsFromServer;
  window.getUserReports = function getUserReports() { return visibleReports.slice(); };
  window.showToast = showToast;
  window.isReportLocationSelectionActive = function isReportLocationSelectionActive() { return isSelectingLocation; };
})();