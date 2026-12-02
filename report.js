/* =========================================================
   WebGIS Pemantauan Bencana — Laporan Warga (Crowdsourcing)
   ========================================================= */

(function () {
  const PHOTO_BUCKET = "disaster-photos";
  const MAX_PHOTO_BYTES = 4 * 1024 * 1024; // 4 MB
  const REFRESH_INTERVAL_MS = 5 * 60 * 1000;
  const PHOTO_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };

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
  let markersById = {};

  function rowToReport(row) {
    return {
      id: row.id,
      userId: row.user_id || null,
      lat: Number(row.lat),
      lng: Number(row.lng),
      disasterType: row.jenis,
      description: row.deskripsi,
      reporterName: row.nama,
      createdAt: row.created_at || null,
      expiresAt: row.expires_at,
      status: row.status,
      photoUrl: row.photo_url || null,
    };
  }

  /* status, user_id, created_at, dan expires_at diisi oleh database */
  function reportToPayload(report) {
    return {
      id: report.id,
      nama: report.reporterName,
      jenis: report.disasterType,
      deskripsi: report.description,
      lat: report.lat,
      lng: report.lng,
      photo_url: report.photoUrl || null,
    };
  }

  function requireClient() {
    if (!window.sb) throw new Error("Layanan data gagal dimuat. Muat ulang halaman.");
    return window.sb;
  }

  async function uploadPhoto(file, reportId, userId) {
    const bucket = requireClient().storage.from(PHOTO_BUCKET);
    const path = `${userId}/${reportId}.${PHOTO_TYPES[file.type]}`;
    const { error } = await bucket.upload(path, file, { contentType: file.type });
    if (error) {
      console.error("Upload foto gagal:", error);
      throw new Error("Gagal mengunggah foto. Coba lagi.");
    }
    return bucket.getPublicUrl(path).data.publicUrl;
  }

  function generateReportId() {
    return `rep_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  async function fetchActiveReports() {
    const { data, error } = await requireClient()
      .from(TABLE_NAME)
      .select("*")
      .eq("status", "approved")
      .gt("expires_at", new Date().toISOString())
      .order("created_at", { ascending: false });
    if (error) throw error;
    return data.map(rowToReport);
  }

  async function insertReport(report) {
    const { error } = await requireClient().from(TABLE_NAME).insert(reportToPayload(report));
    if (error) {
      console.error("Insert laporan gagal:", error);
      throw new Error("Gagal mengirim laporan ke server.");
    }
  }

  async function resolveReportOnSupabase(id) {
    // .select() memastikan ada baris yang benar-benar berubah (RLS bisa menolak tanpa error)
    const { data, error } = await requireClient()
      .from(TABLE_NAME)
      .update({ status: "resolved" })
      .eq("id", id)
      .select("id");
    if (error) throw error;
    if (!data.length) throw new Error("Tidak ada laporan yang diubah.");
  }

  function canResolve(report) {
    const user = typeof window.getCurrentUser === "function" ? window.getCurrentUser() : null;
    return !!user && !!report && (user.role === "admin" || report.userId === user.id);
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

  /* ---------- Pop-up Laporan dengan Validasi Hak Akses ---------- */
  function buildReportPopup(report) {
    const label = DISASTER_LABELS[report.disasterType] || "Lainnya";
    const photoHtml = report.photoUrl && /^https:\/\//i.test(report.photoUrl)
      ? `<a href="${escapeHtml(report.photoUrl)}" target="_blank" rel="noopener" style="display:block;margin:8px 0 6px;"><img src="${escapeHtml(report.photoUrl)}" alt="Foto kejadian" style="width:100%;max-height:140px;object-fit:cover;border-radius:8px;"></a>`
      : "";

    // Tombol Hapus hanya muncul untuk Admin atau Pemilik Laporan (database tetap memeriksa ulang)
    const deleteButtonHtml = canResolve(report)
      ? `<button type="button" data-resolve="${escapeHtml(report.id)}" class="btn-delete-report">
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
          <i class="fa-regular fa-clock"></i> ${formatWib(report.createdAt)}
        </div>
        <div style="margin-bottom:8px;">
          <span class="ttl-badge">⏳ ${escapeHtml(formatRemainingTime(report.expiresAt))}</span>
          <span class="source-badge user-report">👤 Sumber: Crowdsourcing Warga</span>
        </div>
        ${deleteButtonHtml}
      </div>
    `;
  }

  function renderReportMarker(report) {
    if (!userReportsLayer || !report || report.id == null) return;
    if (Number.isNaN(report.lat) || Number.isNaN(report.lng)) return;

    const marker = L.marker([report.lat, report.lng], { icon: createUserReportIcon() });
    marker.bindPopup(buildReportPopup(report));
    marker.on("popupopen", (event) => {
      marker.setPopupContent(buildReportPopup(report));
      const button = event.popup.getElement().querySelector("[data-resolve]");
      if (button) button.addEventListener("click", () => window.resolveReport(report.id));
    });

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

    // Otomatis isi Nama Pelapor jika user sedang login
    const currentUser = typeof window.getCurrentUser === "function" ? window.getCurrentUser() : null;
    const nameInput = document.getElementById("reportName");
    if (nameInput && currentUser) {
      nameInput.value = currentUser.username;
    }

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

  let toastTimer = null;
  function showToast(message) {
    const toast = document.getElementById("toast");
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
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

  async function handleFormSubmit(event) {
  event.preventDefault();

  const latEl = document.getElementById("reportLat");
  const lngEl = document.getElementById("reportLng");
  const typeEl = document.getElementById("reportType");
  const descEl = document.getElementById("reportDescription");
  const nameEl = document.getElementById("reportName");
  const photoEl = document.getElementById("reportPhoto");

  const lat = parseFloat(latEl ? latEl.value : NaN);
  const lng = parseFloat(lngEl ? lngEl.value : NaN);

  if (Number.isNaN(lat) || Number.isNaN(lng)) {
    showToast("Lokasi belum valid. Silakan pilih titik pada peta terlebih dahulu.");
    return;
  }

  const user = typeof window.getCurrentUser === "function" ? window.getCurrentUser() : null;
  if (!user) {
    showToast("Silakan login terlebih dahulu untuk mengirim laporan.");
    return;
  }

  const file = photoEl && photoEl.files ? photoEl.files[0] : null;
  if (file && !PHOTO_TYPES[file.type]) {
    showToast("Format foto harus JPG, PNG, WEBP, atau GIF.");
    return;
  }
  if (file && file.size > MAX_PHOTO_BYTES) {
    showToast("Ukuran foto melebihi batas 4 MB!");
    return;
  }

  const submitBtn = document.getElementById("reportSubmitBtn");
  if (submitBtn) submitBtn.disabled = true;

  try {
    const reportId = generateReportId();

    // Upload foto (jika ada) — gagal upload = laporan tidak dikirim, bukan diam-diam tanpa foto
    const photoUrl = file ? await uploadPhoto(file, reportId, user.id) : null;

    await insertReport({
      id: reportId,
      lat,
      lng,
      disasterType: typeEl ? typeEl.value : "other",
      description: descEl ? descEl.value.trim() : "",
      reporterName: (nameEl && nameEl.value.trim()) || "Anonim",
      photoUrl,
    });
    closeReportModal();
    showToast("✅ Laporan berhasil dikirim! Menunggu verifikasi admin.");
  } catch (error) {
    console.error("Gagal mengirim laporan:", error);
    showToast(error.message || "Gagal mengirim laporan ke server.");
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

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

  /* report.js — Perbaikan pada fungsi refreshReportsFromServer */
async function refreshReportsFromServer() {
  try {
    const reports = await fetchActiveReports();
    cachedReports = reports;

    if (userReportsLayer) userReportsLayer.clearLayers();
    markersById = {};
    reports.forEach(renderReportMarker);

    safeUpdateDashboardStats();

    // Faskes dimuat ulang hanya jika titik bencana berubah
    if (typeof window.refreshShelters === "function") window.refreshShelters();
  } catch (error) {
    console.error("Gagal memuat laporan warga dari Supabase:", error);
  }
}

  /* ---------- Eksekusi Penghapusan Laporan (dengan Proteksi ganda) ---------- */
  window.resolveReport = async function resolveReport(id) {
    if (id == null) return;

    const targetReport = cachedReports.find((r) => String(r.id) === String(id));

    // Blokir jika bukan Admin dan bukan Pemilik Laporan
    if (!canResolve(targetReport)) {
      showToast("⛔ Anda tidak memiliki izin untuk menghapus laporan ini.");
      return;
    }

    if (typeof window.confirm === "function") {
      if (!window.confirm("Tandai laporan ini sebagai selesai dan hapus dari peta?")) return;
    }

    try {
      await resolveReportOnSupabase(id);
      removeReportMarker(id);
      cachedReports = cachedReports.filter((report) => String(report.id) !== String(id));
      showToast("Laporan ditandai selesai dan dihapus dari peta.");
      if (typeof window.refreshShelters === "function") window.refreshShelters();
    } catch (error) {
      console.error("Gagal menyelesaikan laporan:", error);
      showToast("Gagal menghapus laporan. Coba lagi.");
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
      reportBtn.addEventListener("click", () => activateLocationSelectionMode(mapRef));
    }

    await refreshReportsFromServer();
    setInterval(refreshReportsFromServer, REFRESH_INTERVAL_MS);
  };

  /* Tutup popup lama agar tombol aksi mengikuti akun yang sedang login */
  window.addEventListener("auth:change", () => {
    if (mapRef) mapRef.closePopup();
    refreshReportsFromServer();
  });

  window.refreshReportsFromServer = refreshReportsFromServer;
  window.getUserReports = function getUserReports() { return cachedReports.slice(); };
  window.showToast = showToast;
  window.isReportLocationSelectionActive = function isReportLocationSelectionActive() { return isSelectingLocation; };
})();
