/* =========================================================
   WebGIS Pemantauan Bencana — Admin Moderation & User Management Panel
   Hak akses ditegakkan oleh RLS di database (supabase/schema.sql);
   pengecekan di sini hanya untuk tampilan.
   ========================================================= */

(function () {
  const $ = (id) => document.getElementById(id);

  const adminBtn = $("adminPanelBtn");
  const modal = $("adminModal");
  const closeBtn = $("adminModalClose");
  const reportsTab = $("tabPendingReports");
  const usersTab = $("tabManageUsers");
  const reportsList = $("adminPendingList");
  const usersList = $("adminUsersList");

  function toast(message) {
    if (typeof window.showToast === "function") window.showToast(message);
  }

  function setModalOpen(open) {
    modal.classList.toggle("is-open", open);
    modal.setAttribute("aria-hidden", open ? "false" : "true");
  }

  function infoBox(text) {
    return `<div style="padding:15px;text-align:center;color:#666;">${escapeHtml(text)}</div>`;
  }

  // Tampilkan tombol panel hanya untuk admin
  window.checkAdminStatus = function checkAdminStatus() {
    const isAdmin = typeof window.isAdmin === "function" && window.isAdmin();
    adminBtn.style.display = isAdmin ? "inline-flex" : "none";
    if (!isAdmin) {
      setModalOpen(false);
      reportsList.innerHTML = "";
      usersList.innerHTML = "";
    }
  };

  function switchAdminTab(tabName) {
    const showReports = tabName === "reports";
    reportsTab.classList.toggle("is-active", showReports);
    usersTab.classList.toggle("is-active", !showReports);
    reportsList.style.display = showReports ? "flex" : "none";
    usersList.style.display = showReports ? "none" : "flex";
    if (showReports) loadPendingReportsList();
    else loadUsersList();
  }

  /* ---------- MODERASI LAPORAN ---------- */
  function reportCard(item) {
    const photo = item.photo_url && /^https:\/\//i.test(item.photo_url)
      ? `<a href="${escapeHtml(item.photo_url)}" target="_blank" rel="noopener"><img src="${escapeHtml(item.photo_url)}" alt="Foto laporan" style="width:100%;max-height:160px;object-fit:cover;border-radius:8px;margin-top:8px;"></a>`
      : '<div style="font-size:11px;color:#888;margin-top:6px;">(Tanpa Lampiran Foto)</div>';

    return `
      <div class="admin-card">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong style="color:#d32f2f;">🚨 Laporan ${escapeHtml(item.jenis || "Bencana")}</strong>
          <small style="color:#666;">${escapeHtml(formatWib(item.created_at))}</small>
        </div>
        <div style="font-size:13px;margin:6px 0;">${escapeHtml(item.deskripsi || "Tanpa deskripsi")}</div>
        <div style="font-size:12px;color:#555;"><strong>Pelapor:</strong> ${escapeHtml(item.nama || "Anonim")} (${Number(item.lat).toFixed(4)}, ${Number(item.lng).toFixed(4)})</div>
        ${photo}
        <div style="display:flex;gap:8px;margin-top:10px;">
          <button type="button" data-id="${escapeHtml(item.id)}" data-status="approved" class="btn-approve">✅ Setujui (Terbitkan)</button>
          <button type="button" data-id="${escapeHtml(item.id)}" data-status="rejected" class="btn-reject">❌ Tolak</button>
        </div>
      </div>
    `;
  }

  async function loadPendingReportsList() {
    reportsList.innerHTML = infoBox("Memuat laporan pending...");
    const { data, error } = await window.sb
      .from("reports")
      .select("*")
      .eq("status", "pending")
      .order("created_at", { ascending: true });

    if (error) {
      console.error("Gagal memuat laporan pending:", error);
      reportsList.innerHTML = infoBox("Gagal memuat laporan. Coba buka ulang panel.");
      return;
    }
    reportsList.innerHTML = data.length
      ? data.map(reportCard).join("")
      : infoBox("🎉 Tidak ada laporan pending yang perlu diverifikasi.");
  }

  async function moderateReport(id, status, button) {
    if (status === "rejected" && !confirm("Apakah Anda yakin ingin menolak laporan ini?")) return;
    button.disabled = true;

    const { data, error } = await window.sb.from("reports").update({ status }).eq("id", id).select("id");
    if (error || !data.length) {
      console.error("Gagal memoderasi laporan:", error);
      button.disabled = false;
      toast("Gagal memproses laporan. Pastikan akunmu admin.");
      return;
    }

    toast(status === "approved" ? "✅ Laporan disetujui & diterbitkan ke peta!" : "❌ Laporan ditolak");
    loadPendingReportsList();
    // Titik baru otomatis memicu pencarian faskes terdekat
    if (status === "approved") window.refreshReportsFromServer();
  }

  /* ---------- KELOLA PENGGUNA ---------- */
  function userCard(user, selfId) {
    const isAdminRole = user.role === "admin";
    const action = user.id === selfId
      ? '<small style="color:#666;">Akun kamu</small>'
      : `<button type="button" data-user="${escapeHtml(user.id)}" data-role="${isAdminRole ? "user" : "admin"}" style="background:${isAdminRole ? "#f5a623" : "#2e7d32"};color:white;border:none;padding:5px 10px;border-radius:6px;font-size:11px;cursor:pointer;">${isAdminRole ? "Demote ke User" : "Jadikan Admin"}</button>`;

    return `
      <div class="admin-card" style="display:flex;justify-content:space-between;align-items:center;">
        <div>
          <strong>👤 ${escapeHtml(user.username)}</strong>
          <span style="font-size:11px;padding:2px 8px;border-radius:10px;margin-left:6px;background:${isAdminRole ? "#e8f5e9" : "#f1f5f9"};color:${isAdminRole ? "#2e7d32" : "#475569"};font-weight:bold;">${escapeHtml(user.role.toUpperCase())}</span>
        </div>
        <div>${action}</div>
      </div>
    `;
  }

  async function loadUsersList() {
    usersList.innerHTML = infoBox("Memuat daftar pengguna...");
    const { data, error } = await window.sb.from("profiles").select("id, username, role").order("username");

    if (error) {
      console.error("Gagal memuat pengguna:", error);
      usersList.innerHTML = infoBox("Gagal memuat daftar pengguna.");
      return;
    }
    const self = window.getCurrentUser();
    usersList.innerHTML = data.map((user) => userCard(user, self && self.id)).join("");
  }

  async function changeRole(userId, role, button) {
    if (!confirm(`Ubah peran pengguna ini menjadi ${role.toUpperCase()}?`)) return;
    button.disabled = true;

    const { data, error } = await window.sb.from("profiles").update({ role }).eq("id", userId).select("id");
    if (error || !data.length) {
      console.error("Gagal mengubah peran:", error);
      button.disabled = false;
      toast("Gagal mengubah peran pengguna.");
      return;
    }
    toast(`✅ Peran berhasil diubah menjadi ${role.toUpperCase()}`);
    loadUsersList();
  }

  /* ---------- Event Listeners ---------- */
  adminBtn.addEventListener("click", () => {
    setModalOpen(true);
    switchAdminTab("reports");
  });
  closeBtn.addEventListener("click", () => setModalOpen(false));
  modal.addEventListener("click", (event) => {
    if (event.target === modal) setModalOpen(false);
  });
  reportsTab.addEventListener("click", () => switchAdminTab("reports"));
  usersTab.addEventListener("click", () => switchAdminTab("users"));
  reportsList.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-status]");
    if (button) moderateReport(button.dataset.id, button.dataset.status, button);
  });
  usersList.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-role]");
    if (button) changeRole(button.dataset.user, button.dataset.role, button);
  });

  window.checkAdminStatus();
})();
