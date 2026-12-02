/* =========================================================
   Client Supabase bersama + helper umum.
   Harus dimuat SEBELUM script aplikasi lainnya.
   ========================================================= */

(function () {
  const SUPABASE_URL = "https://vxynzouszcgnvrjyzivy.supabase.co";
  // Publishable key memang aman ditaruh di frontend. Keamanan data dijaga oleh RLS (supabase/schema.sql).
  const SUPABASE_KEY = "sb_publishable_EtvBeDvLiJmQt537qLQGOw_jv-xHiNA";

  window.escapeHtml = function escapeHtml(value) {
    return String(value == null ? "" : value).replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]
    );
  };

  /* Selalu tampilkan waktu dalam WIB, apa pun zona waktu perangkat */
  window.formatWib = function formatWib(value, options) {
    const date = value ? new Date(value) : null;
    if (!date || Number.isNaN(date.getTime())) return "-";
    const format = options || { day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" };
    return date.toLocaleString("id-ID", { ...format, timeZone: "Asia/Jakarta" }) + " WIB";
  };

  if (!window.supabase || typeof window.supabase.createClient !== "function") {
    console.error("Library supabase-js gagal dimuat. Login dan laporan warga tidak tersedia.");
    window.sb = null;
    return;
  }

  /* Baca parameter link email SEBELUM client dibuat, karena supabase-js membersihkan URL */
  const hash = new URLSearchParams(window.location.hash.slice(1));
  window.authRedirect = {
    isRecovery: hash.get("type") === "recovery",
    error: hash.get("error_code") || hash.get("error") || null,
  };

  window.sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { flowType: "implicit", detectSessionInUrl: true, persistSession: true },
  });
})();
