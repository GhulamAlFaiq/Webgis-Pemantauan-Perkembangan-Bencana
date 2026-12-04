/* =========================================================
   WebGIS Pemantauan Bencana — Autentikasi (Masuk dengan Google)
   ========================================================= */

(function () {
  const openBtn = document.getElementById("authOpenBtn");
  const userBox = document.getElementById("authUser");
  const usernameEl = document.getElementById("authUsername");
  const logoutBtn = document.getElementById("logoutBtn");

  const modal = document.getElementById("authModal");
  const closeBtn = document.getElementById("authModalClose");
  const messageEl = document.getElementById("authMessage");
  const googleBtn = document.getElementById("googleSignInBtn");

  /* Sesuai kontrak: getCurrentUser() sinkron; role dari tabel profiles. */
  let currentUser = null;

  function notify(message) {
    if (typeof window.showToast === "function") window.showToast(message);
  }

  function isWebView() {
    const ua = navigator.userAgent || "";
    return /; wv\)|FBAN|FBAV|Instagram|Line\//i.test(ua);
  }

  function cryptoAvailable() {
    return !!(window.crypto && window.crypto.subtle);
  }

  function showMessage(text, type) {
    if (!messageEl) return;
    if (!text) {
      messageEl.hidden = true;
      messageEl.textContent = "";
      return;
    }
    messageEl.textContent = text;
    messageEl.className = "auth-message auth-message--" + (type || "error");
    messageEl.hidden = false;
  }

  function getCurrentUser() {
    return currentUser;
  }

  function isAdmin() {
    return !!(currentUser && currentUser.role === "admin");
  }

  async function refreshUserProfile() {
    const { data } = await window.sb.auth.getSession();
    if (!data || !data.session) {
      currentUser = null;
      return;
    }

    const session = data.session;
    const userId = session.user.id;
    const meta = session.user.user_metadata || {};
    let role = "user";
    let displayName = meta.name || meta.full_name || "Pengguna";

    try {
      const { data: profile, error } = await window.sb
        .from("profiles")
        .select("display_name, role")
        .eq("id", userId)
        .maybeSingle();
      if (!error && profile) {
        role = profile.role || "user";
        displayName = profile.display_name || displayName;
      }
    } catch (e) {
      /* pakai fallback dari metadata pengguna */
    }

    currentUser = { id: userId, username: displayName || "Pengguna", role };
  }

  function renderAuthState() {
    const loggedIn = !!currentUser;
    if (openBtn) openBtn.hidden = loggedIn;
    if (userBox) userBox.hidden = !loggedIn;
    if (usernameEl) usernameEl.textContent = loggedIn ? currentUser.username : "";
    if (userBox) userBox.title = loggedIn ? "Peran: " + currentUser.role : "";
  }

  async function handleAuthStateChange() {
    await refreshUserProfile();
    renderAuthState();
    window.dispatchEvent(new CustomEvent("auth:change", { detail: currentUser }));

    if (typeof window.checkAdminStatus === "function") window.checkAdminStatus();

    if (typeof window.refreshReportsFromServer === "function") {
      try {
        await window.refreshReportsFromServer();
      } catch (e) {
        /* abaikan, dibaca ulang pada refresh berkala */
      }
    }
  }

  function openAuthModal() {
    if (!modal) return;
    showMessage("");
    modal.classList.add("is-open");
    modal.setAttribute("aria-hidden", "false");
  }

  function closeAuthModal() {
    if (!modal) return;
    modal.classList.remove("is-open");
    modal.setAttribute("aria-hidden", "true");
    showMessage("");
  }

  async function handleGoogleLogin() {
    showMessage("");

    if (isWebView()) {
      showMessage("Buka di Chrome atau Safari untuk masuk dengan Google.", "error");
      return;
    }
    if (!cryptoAvailable()) {
      showMessage("Login tidak tersedia di browser ini. Buka lewat HTTPS atau localhost.", "error");
      return;
    }

    if (googleBtn) googleBtn.disabled = true;
    try {
      const { error } = await window.sb.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: location.origin + location.pathname },
      });
      if (error) throw error;
    } catch (err) {
      showMessage((err && err.message) || "Gagal masuk dengan Google.", "error");
      if (googleBtn) googleBtn.disabled = false;
    }
  }

  async function handleLogout() {
    try {
      // Hapus kunci sessionStorage lama
      sessionStorage.removeItem("username");
      sessionStorage.removeItem("user_role");

      currentUser = null;
      renderAuthState();
      window.dispatchEvent(new CustomEvent("auth:change", { detail: null }));

      await window.sb.auth.signOut();
      notify("Anda telah keluar.");
    } catch (err) {
      notify("Gagal keluar: " + ((err && err.message) || err));
    }
  }

  function handleUrlError() {
    const params = new URLSearchParams(window.location.search);
    const error = params.get("error");
    const errorDesc = params.get("error_description");
    if (!error) return;

    showMessage(errorDesc || error, "error");
    openAuthModal();

    // Bersihkan hanya parameter error
    params.delete("error");
    params.delete("error_description");
    const qs = params.toString();
    const clean = window.location.pathname + (qs ? "?" + qs : "") + window.location.hash;
    try {
      window.history.replaceState(null, "", clean);
    } catch (e) {
      /* abaikan */
    }
  }

  /* ---------- Wiring ---------- */
  if (openBtn) openBtn.addEventListener("click", openAuthModal);
  if (closeBtn) closeBtn.addEventListener("click", closeAuthModal);
  if (logoutBtn) logoutBtn.addEventListener("click", handleLogout);
  if (googleBtn) googleBtn.addEventListener("click", handleGoogleLogin);

  if (modal) {
    modal.addEventListener("click", (event) => {
      if (event.target === modal) closeAuthModal();
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && modal.classList.contains("is-open")) closeAuthModal();
    });
  }

  /* ---------- Inisialisasi sesi ---------- */
  window.sb.auth.onAuthStateChange(() => {
    // Jangan memanggil fungsi supabase langsung di callback (risiko deadlock).
    setTimeout(() => {
      handleAuthStateChange();
    }, 0);
  });

  setTimeout(() => {
    handleAuthStateChange().then(() => handleUrlError());
  }, 0);

  /* ---------- Public API (kontrak: nama fungsi tidak berubah) ---------- */
  window.getCurrentUser = getCurrentUser;
  window.isAdmin = isAdmin;
  window.openAuthModal = openAuthModal;
  window.closeAuthModal = closeAuthModal;
})();