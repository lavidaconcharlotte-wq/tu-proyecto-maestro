// Estadísticas reales de Instagram de cada persona, a través de su propia cuenta de Windsor.ai.
// La API key de Windsor se guarda en el servidor y nunca vuelve a la página.
//   GET    /.netlify/functions/ig            → { connected, user_name, stats? }
//   GET    /.netlify/functions/ig?a=stats    → { ok, stats } (lee Windsor; guarda copia 6 h)
//   POST   /.netlify/functions/ig  {key}     → conecta: prueba la key y la guarda
//   DELETE /.netlify/functions/ig            → desconecta (borra la key y las estadísticas)
import { getStore, connectLambda } from "@netlify/blobs";
import { STORE, J, loadAccount, view, reqInfo } from "../lib/core.mjs";

const W = "https://connectors.windsor.ai/instagram";
const CACHE = 6 * 3600 * 1000;

function rows(j) { if (Array.isArray(j)) return j; if (j && Array.isArray(j.data)) return j.data; return []; }
async function wq(key, fields, extra, ms) {
  const u = W + "?api_key=" + encodeURIComponent(key) + "&fields=" + fields.join(",") + (extra || "");
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms || 8000);
  try {
    const r = await fetch(u, { signal: ctl.signal, headers: { accept: "application/json" } });
    const txt = await r.text(); let j = null; try { j = JSON.parse(txt); } catch (e) {}
    if (r.status === 401 || r.status === 403) throw { own: "Windsor.ai no aceptó tu API key. Revisa que esté completa." };
    if (!r.ok) throw { own: (j && (j.error || j.message || j.detail)) ? String(j.error || j.message || j.detail).slice(0, 200) : "Windsor.ai no respondió (" + r.status + ")." };
    return rows(j);
  } catch (e) { if (e && e.name === "AbortError") throw { slow: 1 }; throw e; } finally { clearTimeout(t); }
}
const n = (v) => { const x = Number(v); return isFinite(x) ? x : 0; };
const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
function hook(c) { const s = String(c || "").replace(/\r/g, "").split("\n").map((x) => x.trim()).filter(Boolean)[0] || ""; const m = s.match(/^.{0,140}?[.!?¿¡…](?=\s|$)/); return (m ? m[0] : s).slice(0, 140); }

function summarize(prof, media, daily) {
  const p = prof[0] || {};
  const seen = new Set(); const M = [];
  for (const r of media) { if (!r.media_id || seen.has(r.media_id)) continue; seen.add(r.media_id); M.push(r); }
  const isReel = (r) => /REEL|VIDEO/i.test(String(r.media_type || ""));
  const reels = M.filter(isReel);
  const eng = (r) => n(r.media_like_count) + n(r.media_comments_count) + n(r.media_saved) + n(r.media_shares);
  const top = reels.slice().sort((a, b) => n(b.media_views) - n(a.media_views)).slice(0, 5).map((r) => ({
    fecha: r.date, gancho: hook(r.media_caption), views: n(r.media_views), alcance: n(r.media_reach), likes: n(r.media_like_count),
    comentarios: n(r.media_comments_count), guardados: n(r.media_saved), compartidos: n(r.media_shares), link: r.media_permalink || "" }));
  const byType = {};
  for (const r of M) { const t = /CAROUSEL/i.test(r.media_type) ? "Carrusel" : isReel(r) ? "Reel" : "Foto"; const o = byType[t] || (byType[t] = { n: 0, views: 0, alcance: 0, eng: 0 }); o.n++; o.views += n(r.media_views); o.alcance += n(r.media_reach); o.eng += eng(r); }
  const formatos = Object.keys(byType).map((k) => { const o = byType[k]; return { tipo: k, publicaciones: o.n, views_prom: Math.round(o.views / o.n), alcance_prom: Math.round(o.alcance / o.n), interaccion: o.alcance ? +(o.eng / o.alcance * 100).toFixed(1) : 0 }; }).sort((a, b) => b.views_prom - a.views_prom);
  const wd = {};
  for (const r of M) { const d = new Date(String(r.date) + "T12:00:00Z"); if (isNaN(d)) continue; const k = d.getUTCDay(); const o = wd[k] || (wd[k] = { n: 0, v: 0 }); o.n++; o.v += n(r.media_views) || n(r.media_reach); }
  const dias = Object.keys(wd).map((k) => ({ dia: DIAS[k], publicaciones: wd[k].n, views_prom: Math.round(wd[k].v / wd[k].n) })).sort((a, b) => b.views_prom - a.views_prom);
  const totR = M.reduce((s, r) => s + n(r.media_reach), 0), totE = M.reduce((s, r) => s + eng(r), 0);
  const nuevos = daily.reduce((s, r) => s + n(r.follower_count), 0);
  const alcDia = daily.length ? Math.round(daily.reduce((s, r) => s + n(r.reach), 0) / daily.length) : 0;
  return {
    usuario: p.user_name || "", seguidores: n(p.followers_count), siguiendo: n(p.follows_count), publicaciones_total: n(p.media_count),
    periodo: "últimos 90 días", publicaciones_90d: M.length, reels_90d: reels.length,
    views_reels_90d: reels.reduce((s, r) => s + n(r.media_views), 0),
    views_prom_reel: reels.length ? Math.round(reels.reduce((s, r) => s + n(r.media_views), 0) / reels.length) : 0,
    interaccion: totR ? +(totE / totR * 100).toFixed(1) : 0,
    nuevos_seguidores_30d: nuevos, alcance_diario_prom_30d: alcDia,
    top, formatos, dias, t: Date.now() };
}

export const handler = async (event, context) => {
  connectLambda(event);
  const user = context.clientContext && context.clientContext.user;
  if (!user || !user.sub) return J(401, { error: "unauthorized" });
  const store = getStore({ name: STORE });
  const rec = await loadAccount(store, user, context.clientContext && context.clientContext.identity, reqInfo(event));
  const v = view(rec, user.email);
  if (v.status !== "active") return J(403, { error: "sin-acceso", msg: "Tu acceso no está activo." });
  const kKey = `${user.sub}/windsor`, sKey = `${user.sub}/igstats`;
  const a = (event.queryStringParameters && event.queryStringParameters.a) || "";
  const cur = await store.get(kKey, { type: "json" });

  if (event.httpMethod === "DELETE") { await store.delete(kKey); await store.delete(sKey); return J(200, { ok: true }); }

  if (event.httpMethod === "POST") {
    let body = {}; try { body = JSON.parse(event.body || "{}"); } catch (e) { return J(400, { error: "bad json" }); }
    const key = String(body.key || "").trim();
    if (!/^[A-Za-z0-9_\-]{16,200}$/.test(key)) return J(200, { ok: false, msg: "Esa no parece una API key de Windsor.ai. Cópiala completa, sin espacios." });
    try {
      const prof = await wq(key, ["user_name", "followers_count", "media_count"], "", 9000);
      if (!prof.length || !prof[0].user_name) return J(200, { ok: false, msg: "Tu API key funciona, pero no vemos un Instagram conectado en tu Windsor.ai. Conecta tu cuenta de Instagram allí y vuelve a intentar." });
      await store.setJSON(kKey, { key, user_name: prof[0].user_name, t: Date.now() });
      await store.delete(sKey);
      return J(200, { ok: true, user_name: prof[0].user_name, seguidores: n(prof[0].followers_count) });
    } catch (e) {
      if (e && e.slow) { await store.setJSON(kKey, { key, user_name: "", t: Date.now() }); return J(200, { ok: true, user_name: "", pending: true }); }
      return J(200, { ok: false, msg: (e && e.own) || "No pudimos conectar con Windsor.ai. Intenta de nuevo." });
    }
  }

  if (event.httpMethod === "GET") {
    if (!cur || !cur.key) return J(200, { connected: false });
    const cached = await store.get(sKey, { type: "json" });
    if (a !== "stats" || (cached && Date.now() - cached.t < CACHE && !(event.queryStringParameters || {}).fresh)) return J(200, { connected: true, user_name: cur.user_name, stats: cached || null });
    try {
      const [prof, media, daily] = await Promise.all([
        wq(cur.key, ["user_name", "followers_count", "follows_count", "media_count"], "", 9000),
        wq(cur.key, ["date", "media_id", "media_type", "media_caption", "media_permalink", "media_views", "media_reach", "media_like_count", "media_comments_count", "media_saved", "media_shares"], "&date_preset=last_90d", 9000),
        wq(cur.key, ["date", "reach", "follower_count"], "&date_preset=last_30d", 9000)]);
      const s = summarize(prof, media, daily);
      await store.setJSON(sKey, s);
      if (s.usuario && s.usuario !== cur.user_name) await store.setJSON(kKey, Object.assign(cur, { user_name: s.usuario }));
      return J(200, { connected: true, user_name: s.usuario || cur.user_name, stats: s });
    } catch (e) {
      if (e && e.slow) return J(200, { connected: true, user_name: cur.user_name, stats: cached || null, pending: true });
      return J(200, { connected: true, user_name: cur.user_name, stats: cached || null, msg: (e && e.own) || "Windsor.ai no respondió. Intenta en unos minutos." });
    }
  }
  return J(405, { error: "method not allowed" });
};
