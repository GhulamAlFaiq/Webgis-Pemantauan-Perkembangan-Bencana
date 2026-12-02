/* =========================================================
   WebGIS Pemantauan Bencana — Autentikasi (Supabase Auth)
   Login / Daftar / Lupa Sandi / Buat Sandi Baru
   ========================================================= */

(function () {
  const USERNAME_PATTERN = /^[A-Za-z0-9_.-]{3,30}$/;
  const MIN_PASSWORD_LENGTH = 8;

  const $ = (id) => document.getElementById(id);

  const openBtn = $("authOpenBtn");
  const userBox = $("authUser");
  const usernameEl = $("authUsername");
  const logoutBtn = $("logoutBtn");
  const modal = $("authModal");
  const closeBtn = $("authModalClose");
  const messageEl = $("authMessage");
  const tabList = $("authTabs");
  const tabButtons = document.querySelectorAll("[data-auth-tab]");

  const forms = {
    login: $("loginForm"),
    signup: $("signupForm"),
    forgot: $("forgotForm"),
    reset: $("resetForm"),
  };

  let currentUser = null; // { id, email, username, role }
  let recoveryMode = !!(window.authRedirect && window.authRedirect.isRecovery);

  function notify(message) {
    if (typeof window.showToast === "function") window.showToast(message);
  }

  /* Alamat halaman ini tanpa query/hash: tujuan link dari email */
  function redirectUrl() {
    return window.location.origin + window.location.pathname;
  }

  /* ---------- Pesan error berbahasa Indonesia ---------- */
  function translateError(error) {
    const code = (error && error.code) || "";
    const messages = {
      invalid_credentials: "Email atau password salah.",
      email_not_confirmed: "Email belum dikonfirmasi. Cek inbox atau folder spam kamu.",
      user_already_exists: "Email sudah terdaftar. Silakan login.",
      weak_password: "Password terlalu lemah. Gunakan kombinasi yang lebih kuat.",
      same_password: "Password baru tidak boleh sama dengan yang lama.",
      over_email_send_rate_limit: "Terlalu sering meminta email. Coba lagi beberapa menit lagi.",
      over_request_rate_limit: "Terlalu banyak percobaan. Coba lagi beberapa menit lagi.",
      email_address_invalid: "Alamat email tidak valid.",
      email_address_not_authorized: "Server email belum mengizinkan alamat ini. Hubungi admin.",
    };
    if (messages[code]) return messages[code];
    if (error && error.name === "AuthRetryableFetchError") {
      return "Tidak dapat terhubung ke server. Periksa koneksi internet kamu.";
    }
    return (error && error.message) || "Terjadi kesalahan. Coba lagi.";
  }

  /* ---------- Modal ---------- */
  function showMessage(text, type) {
    if (!messageEl) return;
    messageEl.hidden = !text;
    messageEl.textContent = text || "";
    messageEl.className = `auth-message auth-message--${type || "error"}`;
  }

  function showView(view) {
    Object.entries(forms).forEach(([name, form]) => {
      if (form) form.hidden = name !== view;
    });
    if (tabList) tabList.hidden = view !== "login" && view !== "signup";
    tabButtons.forEach((btn) => {
      const active = btn.dataset.authTab === view;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    showMessage("");
    const firstInput = forms[view] && forms[view].querySelector("input");
    if (firstInput) setTimeout(() => firstInput.focus(), 50);
  }

  function setModalOpen(open) {
    if (!modal) return;
    modal.classList.toggle("is-open", open);
    modal.setAttribute("aria-hidden", open ? "false" : "true");
  }

  /* Modal hanya boleh ditutup jika sudah login dan tidak sedang membuat sandi baru */
  function canClose() {
    return !!currentUser && !recoveryMode;
  }

  function closeAuthModal() {
    if (!canClose()) return;
    setModalOpen(false);
    Object.values(forms).forEach((form) => form && form.reset());
    showMessage("");
  }

  function render() {
    if (openBtn) openBtn.hidden = !!currentUser;
    if (userBox) {
      userBox.hidden = !currentUser;
      userBox.title = currentUser ? `${currentUser.email} · Peran: ${currentUser.role}` : "";
    }
    if (usernameEl) usernameEl.textContent = currentUser ? currentUser.username : "";
    if (closeBtn) closeBtn.style.display = canClose() ? "flex" : "none";
    if (typeof window.checkAdminStatus === "function") window.checkAdminStatus();
  }

  /* ---------- Sesi ---------- */
  async function loadUser(session) {
    if (!session || !session.user) return null;
    const { user } = session;
    const { data, error } = await window.sb
      .from("profiles")
      .select("username, role")
      .eq("id", user.id)
      .maybeSingle();
    if (error) console.error("Gagal memuat profil:", error);
    return {
      id: user.id,
      email: user.email,
      username: (data && data.username) || user.email.split("@")[0],
      role: (data && data.role) || "user",
    };
  }

  let syncCounter = 0;
  async function syncSession(session) {
    const syncId = ++syncCounter;
    const user = await loadUser(session);
    if (syncId !== syncCounter) return; // sudah ada perubahan sesi yang lebih baru

    const changed = JSON.stringify(user) !== JSON.stringify(currentUser);
    currentUser = user;
    render();

    if (recoveryMode && user) {
      showView("reset");
      setModalOpen(true);
    } else if (!user) {
      if (!modal.classList.contains("is-open")) showView("login");
      setModalOpen(true);
    } else if (changed) {
      closeAuthModal();
    }

    if (changed) window.dispatchEvent(new CustomEvent("auth:change", { detail: currentUser }));
  }

  /* ---------- Form handlers ---------- */
  function handleSubmit(form, handler) {
    if (!form) return;
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!window.sb) {
        showMessage("Layanan akun gagal dimuat. Muat ulang halaman.");
        return;
      }
      const button = form.querySelector('[type="submit"]');
      button.disabled = true;
      showMessage("");
      try {
        await handler();
      } catch (error) {
        console.error(error);
        showMessage(translateError(error));
      } finally {
        button.disabled = false;
      }
    });
  }

  handleSubmit(forms.login, async () => {
    const { data, error } = await window.sb.auth.signInWithPassword({
      email: $("loginEmail").value.trim(),
      password: $("loginPassword").value,
    });
    if (error) throw error;
    await syncSession(data.session);
    if (currentUser) notify(`Selamat datang, ${currentUser.username}!`);
  });

  handleSubmit(forms.signup, async () => {
    const username = $("signupUsername").value.trim();
    const email = $("signupEmail").value.trim();
    const password = $("signupPassword").value;

    if (!USERNAME_PATTERN.test(username)) {
      showMessage("Username 3–30 karakter: huruf, angka, titik, garis bawah, atau strip.");
      return;
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      showMessage(`Password minimal ${MIN_PASSWORD_LENGTH} karakter.`);
      return;
    }

    const check = await window.sb.rpc("username_available", { candidate: username });
    if (check.error) throw check.error;
    if (!check.data) {
      showMessage("Username sudah digunakan. Pilih username lain.");
      return;
    }

    const { data, error } = await window.sb.auth.signUp({
      email,
      password,
      options: { data: { username }, emailRedirectTo: redirectUrl() },
    });
    if (error) throw error;
    forms.signup.reset();

    if (data.session) {
      await syncSession(data.session);
      notify("Pendaftaran berhasil!");
      return;
    }
    showView("login");
    $("loginEmail").value = email;
    showMessage("Cek email kamu untuk konfirmasi akun. Jika sudah pernah terdaftar, langsung login.", "success");
  });

  handleSubmit(forms.forgot, async () => {
    const { error } = await window.sb.auth.resetPasswordForEmail($("forgotEmail").value.trim(), {
      redirectTo: redirectUrl(),
    });
    if (error) throw error;
    // Pesan sengaja sama untuk email terdaftar maupun tidak
    showMessage("Jika email terdaftar, link reset password sudah dikirim. Cek inbox atau folder spam.", "success");
  });

  handleSubmit(forms.reset, async () => {
    const password = $("resetPassword").value;
    if (password.length < MIN_PASSWORD_LENGTH) {
      showMessage(`Password minimal ${MIN_PASSWORD_LENGTH} karakter.`);
      return;
    }
    if (password !== $("resetPasswordConfirm").value) {
      showMessage("Konfirmasi password tidak sama.");
      return;
    }
    const { error } = await window.sb.auth.updateUser({ password });
    if (error) throw error;
    recoveryMode = false;
    render();
    closeAuthModal();
    notify("Password berhasil diganti.");
  });

  /* ---------- Wiring ---------- */
  if (openBtn) {
    openBtn.addEventListener("click", () => {
      showView("login");
      setModalOpen(true);
    });
  }
  if (logoutBtn) {
    logoutBtn.addEventListener("click", async () => {
      // scope "local": hanya keluar dari perangkat ini
      const { error } = await window.sb.auth.signOut({ scope: "local" });
      if (error) {
        console.error(error);
        notify("Gagal logout. Coba lagi.");
        return;
      }
      recoveryMode = false;
      await syncSession(null);
      notify("Kamu telah logout.");
    });
  }
  if (closeBtn) closeBtn.addEventListener("click", closeAuthModal);
  tabButtons.forEach((btn) => btn.addEventListener("click", () => showView(btn.dataset.authTab)));
  document.querySelectorAll("[data-auth-view]").forEach((btn) =>
    btn.addEventListener("click", () => showView(btn.dataset.authView))
  );
  if (modal) {
    modal.addEventListener("click", (event) => {
      if (event.target === modal) closeAuthModal();
    });
  }
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && modal && modal.classList.contains("is-open")) closeAuthModal();
  });

  /* ---------- Public API ---------- */
  window.getCurrentUser = () => (currentUser ? { ...currentUser } : null);
  window.isAdmin = () => !!currentUser && currentUser.role === "admin";

  render();
  showView("login");

  if (!window.sb) {
    setModalOpen(true);
    showMessage("Layanan akun gagal dimuat. Muat ulang halaman.");
    return;
  }

  /* Event pertama (INITIAL_SESSION) memuat sesi tersimpan.
     setTimeout: memanggil API Supabase langsung di dalam callback ini bisa membuat deadlock. */
  window.sb.auth.onAuthStateChange((event, session) => {
    if (event === "PASSWORD_RECOVERY") recoveryMode = true;
    setTimeout(async () => {
      await syncSession(session);
      if (event === "INITIAL_SESSION" && window.authRedirect.error && !session) {
        showView("forgot");
        showMessage("Link sudah kedaluwarsa atau tidak valid. Minta link baru.");
      }
    }, 0);
  });
})();
