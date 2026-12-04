/* =========================================================
   WebGIS Pemantauan Bencana — Konfigurasi Supabase (satu sumber)
   Dimuat setelah supabase-js CDN, sebelum semua skrip aplikasi.
   ========================================================= */
window.sb = window.supabase.createClient(
  "https://vxynzouszcgnvrjyzivy.supabase.co",
  "sb_publishable_EtvBeDvLiJmQt537qLQGOw_jv-xHiNA",
  {
    auth: {
      flowType: "pkce",
      detectSessionInUrl: true,
      persistSession: true,
      autoRefreshToken: true,
    },
  }
);