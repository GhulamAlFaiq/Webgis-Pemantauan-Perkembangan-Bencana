/* =========================================================
   WebGIS Pemantauan Bencana — Admin Moderation & User Management Panel
   ========================================================= */

(function () {
  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  /* Cek status Admin (role dari profiles via window.isAdmin()). */
  window.checkAdminStatus = function checkAdminStatus() {
    const adminBtn = document.getElementById("adminPanelBtn");
    const isAdmin = typeof window.isAdmin === "function" ? window.isAdmin() : false;
    if (adminBtn) {
      adminBtn.style.display = isAdmin ? "inline-flex" : "none";
    }
  };

  /* Switch Tab Admin (Moderasi Laporan <-> Kelola Pengguna). */
  window.switchAdminTab = function switchAdminTab(tabName) {
    const reportsTab = document.getElementById("tabPendingReports");
    const usersTab = document.getElementById("tabManageUsers");
    const reportsList = document.getElementById("adminPendingList");
    const usersList = document.getElementById("adminUsersList");

    if (!reportsTab || !usersTab || !reportsList || !usersList) return;

    if (tabName === "reports") {
      reportsTab.classList.add("is-active");
      usersTab.classList.remove("is-active");
      reportsList.style.display = "flex";
      usersList.style.display = "none";
      loadPendingReportsList();
    } else {
      usersTab.classList.add("is-active");
      reportsTab.classList.remove("is-active");
      reportsList.style.display = "none";
      usersList.style.display = "flex";
      loadUsersList();
    }
  };

  function notifyError(err) {
    const message = (err && err.message) || (err && String(err)) || "Terjadi kesalahan.";
    if (window.showToast) window.showToast("Gagal: " + message);
    else alert(message);
  }

  /* ---------- MODERASI LAPORAN ---------- */
  async function fetchPendingReports() {
    const { data, error } = await window.sb
      .from("reports")
      .select("*")
      .eq("status", "pending")
      .order("created_at", { ascending: false });

    if (error) {
      console.error("Gagal memuat laporan pending:", error);
      return [];
    }
    return data || [];
  }

  window.approveReport = async function approveReport(id) {
    try {
      const { error } = await window.sb.from("reports").update({ status: "approved" }).eq("id", id);
      if (error) throw new Error(error.message || "Gagal menyetujui laporan");

      if (window.showToast) window.showToast("✅ Laporan berhasil disetujui & diterbitkan ke peta!");
      loadPendingReportsList();

      if (typeof window.refreshReportsFromServer === "function") {
        await window.refreshReportsFromServer();
      }

      /* B5: jangan memanggil loadShelterData langsung; pakai penjadwal tunggal */
      if (typeof window.invalidateShelterSignature === "function") window.invalidateShelterSignature();
      if (typeof window.requestShelterRefresh === "function") {
        window.requestShelterRefresh(window.mapRef, { force: true });
      }
    } catch (err) {
      notifyError(err);
    }
  };

  window.rejectReport = async function rejectReport(id) {
    if (!confirm("Apakah Anda yakin ingin menolak & menghapus laporan ini?")) return;

    try {
      const { error } = await window.sb.from("reports").update({ status: "rejected" }).eq("id", id);
      if (error) throw new Error(error.message || "Gagal menolak laporan");

      if (window.showToast) window.showToast("❌ Laporan ditolak");
      loadPendingReportsList();
    } catch (err) {
      notifyError(err);
    }
  };

  async function loadPendingReportsList() {
    const container = document.getElementById("adminPendingList");
    if (!container) return;

    container.innerHTML = '<div style="padding:15px;text-align:center;">Memuat laporan pending...</div>';

    let pendingList;
    try {
      pendingList = await fetchPendingReports();
    } catch (err) {
      container.innerHTML = '<div style="padding:15px;text-align:center;color:#c0392b;">Gagal memuat laporan pending.</div>';
      return;
    }

    if (pendingList.length === 0) {
      container.innerHTML = '<div style="padding:20px;text-align:center;color:#666;">🎉 Tidak ada laporan pending yang perlu diverifikasi.</div>';
      return;
    }

    container.innerHTML = pendingList
      .map((item) => {
        const photo = item.photo_url
          ? `<a href="${escapeHtml(item.photo_url)}" target="_blank" rel="noopener noreferrer">
               <img src="${escapeHtml(item.photo_url)}" style="width:100%;max-height:160px;object-fit:cover;border-radius:8px;margin-top:8px;" alt="Foto laporan">
             </a>`
          : '<div style="font-size:11px;color:#888;margin-top:6px;">(Tanpa Lampiran Foto)</div>';

        const lat = typeof item.lat === "number" ? item.lat : parseFloat(item.lat);
        const lng = typeof item.lng === "number" ? item.lng : parseFloat(item.lng);
        const coords = Number.isFinite(lat) && Number.isFinite(lng)
          ? ` (${lat.toFixed(4)}, ${lng.toFixed(4)})`
          : "";
        const created = item.created_at ? new Date(item.created_at).toLocaleString("id-ID") : "-";

        return `
          <div class="admin-card">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <strong style="color:#d32f2f;">🚨 Laporan ${escapeHtml(item.jenis || "Bencana")}</strong>
              <small style="color:#666;">${escapeHtml(created)}</small>
            </div>
            <div style="font-size:13px;margin:6px 0;">${escapeHtml(item.deskripsi || "Tanpa deskripsi")}</div>
            <div style="font-size:12px;color:#555;"><strong>Pelapor:</strong> ${escapeHtml(item.nama || "Anonim")}${coords}</div>
            ${photo}
            <div style="display:flex;gap:8px;margin-top:10px;">
              <button type="button" class="btn-approve" data-approve="${escapeHtml(item.id)}">✅ Setujui (Terbitkan)</button>
              <button type="button" class="btn-reject" data-reject="${escapeHtml(item.id)}">❌ Tolak</button>
            </div>
          </div>
        `;
      })
      .join("");
  }

  /* ---------- KELOLA PENGGUNA ---------- */
  async function loadUsersList() {
    const container = document.getElementById("adminUsersList");
    if (!container) return;

    container.innerHTML = '<div style="padding:15px;text-align:center;">Memuat daftar pengguna...</div>';

    let users;
    try {
      const { data, error } = await window.sb.rpc("admin_list_users");
      if (error) throw new Error(error.message || "Gagal memuat daftar pengguna");
      users = data || [];
    } catch (err) {
      container.innerHTML = `<div style="padding:15px;text-align:center;color:#c0392b;">${escapeHtml(err.message || "Gagal memuat daftar pengguna.")}</div>`;
      return;
    }

    if (users.length === 0) {
      container.innerHTML = '<div style="padding:15px;text-align:center;">Tidak ada pengguna terdaftar.</div>';
      return;
    }

    container.innerHTML = users
      .map((u) => {
        const isAdminRole = u.role === "admin";
        const badge = `<span style="font-size:11px;padding:2px 8px;border-radius:10px;margin-left:6px;background:${isAdminRole ? '#e8f5e9' : '#f1f5f9'};color:${isAdminRole ? '#2e7d32' : '#475569'};font-weight:bold;">${escapeHtml((u.role || '').toUpperCase())}</span>`;
        const email = u.email ? `<div style="font-size:11px;color:#888;">${escapeHtml(u.email)}</div>` : "";
        const action = isAdminRole
          ? `<button type="button" data-action-role data-user="${escapeHtml(u.id)}" data-role="user" style="background:#f5a623;color:white;border:none;padding:5px 10px;border-radius:6px;font-size:11px;cursor:pointer;">Demote ke User</button>`
          : `<button type="button" data-action-role data-user="${escapeHtml(u.id)}" data-role="admin" style="background:#2e7d32;color:white;border:none;padding:5px 10px;border-radius:6px;font-size:11px;cursor:pointer;">Jadikan Admin</button>`;

        return `
          <div class="admin-card" style="display:flex;justify-content:space-between;align-items:center;">
            <div>
              <strong>👤 ${escapeHtml(u.display_name || "Pengguna")}</strong>${badge}${email}
            </div>
            <div>${action}</div>
          </div>
        `;
      })
      .join("");
  }

  window.toggleUserRole = async function toggleUserRole(userId, newRole) {
    try {
      const { error } = await window.sb.rpc("set_user_role", { target_user: userId, new_role: newRole });
      if (error) throw new Error(error.message || "Gagal mengubah peran pengguna");

      if (window.showToast) window.showToast(`✅ Peran berhasil diubah menjadi ${newRole.toUpperCase()}`);
      loadUsersList();
    } catch (err) {
      notifyError(err);
    }
  };

  /* ---------- Delegasi klik (tanpa onclick inline) ---------- */
  document.addEventListener("click", (event) => {
    const approve = event.target.closest("[data-approve]");
    if (approve) {
      window.approveReport(approve.getAttribute("data-approve"));
      return;
    }
    const reject = event.target.closest("[data-reject]");
    if (reject) {
      window.rejectReport(reject.getAttribute("data-reject"));
      return;
    }
    const roleBtn = event.target.closest("[data-action-role]");
    if (roleBtn) {
      window.toggleUserRole(roleBtn.getAttribute("data-user"), roleBtn.getAttribute("data-role"));
      return;
    }
  });

  /* ---------- Event Listeners ---------- */
  document.addEventListener("DOMContentLoaded", () => {
    window.checkAdminStatus();

    const adminBtn = document.getElementById("adminPanelBtn");
    const adminModal = document.getElementById("adminModal");
    const adminCloseBtn = document.getElementById("adminModalClose");
    const reportsTab = document.getElementById("tabPendingReports");
    const usersTab = document.getElementById("tabManageUsers");

    if (adminBtn && adminModal) {
      adminBtn.addEventListener("click", () => {
        adminModal.classList.add("is-open");
        adminModal.setAttribute("aria-hidden", "false");
        window.switchAdminTab("reports");
      });
    }

    if (adminCloseBtn && adminModal) {
      adminCloseBtn.addEventListener("click", () => {
        adminModal.classList.remove("is-open");
        adminModal.setAttribute("aria-hidden", "true");
      });
    }

    /* U5: modal admin bisa ditutup dengan klik latar dan Escape */
    if (adminModal) {
      adminModal.addEventListener("click", (event) => {
        if (event.target === adminModal) {
          adminModal.classList.remove("is-open");
          adminModal.setAttribute("aria-hidden", "true");
        }
      });

      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && adminModal.classList.contains("is-open")) {
          adminModal.classList.remove("is-open");
          adminModal.setAttribute("aria-hidden", "true");
        }
      });
    }

    if (reportsTab) reportsTab.addEventListener("click", () => window.switchAdminTab("reports"));
    if (usersTab) usersTab.addEventListener("click", () => window.switchAdminTab("users"));
  });
})();