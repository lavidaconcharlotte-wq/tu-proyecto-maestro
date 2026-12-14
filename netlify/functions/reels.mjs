// Reels de prueba (dentro de Estudio · Edición de video): la estratega de Proyecto Maestro mira el video (fotogramas + lo que dice la persona),
// cruza su marca y sus estadísticas reales, y propone 3 a 5 versiones con ganchos virales distintos.
//   POST /.netlify/functions/reels {frames:[{type,data}], dice, objetivo, duracion, marca, cuantos (2 a 5), tipos:[{tipo,desc,ejemplo}]}
//        → descuenta 1 crédito de reels, crea el trabajo y lo envía a la función de fondo
//   GET  /.netlify/functions/reels?id=…  → estado y resultado
//   GET  /.netlify/functions/reels       → créditos disponibles
import { getStore, connectLambda } from "@netlify/blobs";
import { randomBytes } from "node:crypto";
import { STORE, J, loadAccount, view, monthKey, nextMonthStart, isAdmin, reqInfo } from "../lib/core.mjs";

const num = (v, d) => { const n = parseInt(String(v == null ? "" : v), 10); return isNaN(n) ? d : n; };
const LIM_PM = () => num(process.env.PM_REELS_MES, 8);
const LIM_MEM = () => num(process.env.PM_REELS_MEM, 2);
const str = (v, n) => String(v == null ? "" : v).slice(0, n).trim();
const TYPES = ["image/jpeg", "image/png", "image/webp"];

async function credits(store, sub, v, email) {
  const mk = monthKey(); const c = (await store.get(`${sub}/reels-credit`, { type: "json" })) || {};
  const used = c.mk === mk ? c.used || 0 : 0;
  const limit = isAdmin(email) ? 999 : v.tier === "pm" ? LIM_PM() : LIM_MEM();
  return { used, limit, mk, renews: nextMonthStart() };
}

export const handler = async (event, context) => {
  connectLambda(event);
  const user = context.clientContext && context.clientContext.user;
  if (!user || !user.sub) return J(401, { error: "unauthorized" });
  const store = getStore({ name: STORE });
  const rec = await loadAccount(store, user, context.clientContext.identity, reqInfo(event));
  const v = view(rec, user.email);
  if (v.status !== "active") return J(403, { ok: false, msg: "Tu acceso no está activo." });
  const q = event.queryStringParameters || {};
  const cr = await credits(store, user.sub, v, user.email);

  if (event.httpMethod === "GET") {
    if (q.id) {
      if (!/^[a-z0-9]{8,40}$/.test(q.id)) return J(400, { error: "bad id" });
      const r = await store.get(`${user.sub}/reels/${q.id}`, { type: "json" });
      if (!r) return J(404, { error: "not found" });
      if (r.status === "working" && Date.now() - r.created > 12 * 60000) r.status = "error";
      return J(200, r);
    }
    const list = (await store.get(`${user.sub}/reels-list`, { type: "json" })) || [];
    return J(200, { credits: cr, list });
  }
  if (event.httpMethod !== "POST") return J(405, { error: "method not allowed" });
  if (cr.used >= cr.limit) return J(200, { ok: false, code: "sin-creditos", msg: "Ya usaste tus análisis de reels de prueba de este mes. Se renuevan el " + cr.renews + "." });

  let b; try { b = JSON.parse(event.body || "{}"); } catch (e) { return J(400, { ok: false, msg: "Datos inválidos." }); }
  const frames = (Array.isArray(b.frames) ? b.frames : []).slice(0, 6).filter((x) => x && TYPES.includes(x.type) && typeof x.data === "string" && x.data.length < 400000);
  if (frames.length < 2) return J(200, { ok: false, msg: "No pudimos leer tu video. Vuelve a cargarlo." });
  const dice = str(b.dice, 2500);
  if (dice.length < 15) return J(200, { ok: false, msg: "Cuéntanos qué dices o qué pasa en tu video (al menos una frase)." });

  const list = (await store.get(`${user.sub}/reels-list`, { type: "json" })) || [];
  const busy = list.find((x) => x.status === "working" && Date.now() - x.created < 8 * 60000);
  if (busy) return J(200, { ok: true, id: busy.id, msg: "Tu análisis ya está en marcha." });

  const stats = await store.get(`${user.sub}/igstats`, { type: "json" });
  await store.setJSON(`${user.sub}/reels-credit`, { mk: cr.mk, used: cr.used + 1 });
  const id = Date.now().toString(36) + randomBytes(5).toString("hex"), key = randomBytes(16).toString("hex"), created = Date.now();
  await store.setJSON(`rjobs/${id}`, { id, key, sub: user.sub, frames, dice, objetivo: str(b.objetivo, 40), duracion: num(b.duracion, 0), cuantos: Math.min(5, Math.max(2, num(b.cuantos, 3))), tipos: (Array.isArray(b.tipos) ? b.tipos : []).slice(0, 5).map((t) => ({ tipo: str(t && t.tipo, 60), desc: str(t && t.desc, 160), ejemplo: str(t && t.ejemplo, 120) })).filter((t) => t.tipo), marca: str(b.marca, 4000), stats: stats || null, created, mk: cr.mk });
  await store.setJSON(`${user.sub}/reels/${id}`, { id, status: "working", created });
  list.unshift({ id, created, status: "working", titulo: str(b.titulo, 60) });
  await store.setJSON(`${user.sub}/reels-list`, list.slice(0, 15));

  const { origin } = reqInfo(event);
  try {
    const r = await fetch(`${origin}/.netlify/functions/reels-run-background`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, key }) });
    if (r.status >= 400) throw new Error("bg " + r.status);
  } catch (e) {
    await store.setJSON(`${user.sub}/reels-credit`, { mk: cr.mk, used: cr.used });
    await store.setJSON(`${user.sub}/reels/${id}`, { id, status: "error", created, msg: "No se pudo iniciar. No se descontó tu crédito." });
    list[0].status = "error"; await store.setJSON(`${user.sub}/reels-list`, list.slice(0, 15));
    await store.delete(`rjobs/${id}`);
    return J(200, { ok: false, msg: "No se pudo iniciar el análisis. No se descontó. Intenta de nuevo en un momento." });
  }
  return J(200, { ok: true, id, credits: Object.assign({}, cr, { used: cr.used + 1 }) });
};
