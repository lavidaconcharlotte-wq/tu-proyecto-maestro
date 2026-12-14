// Ganchos sugeridos (Estudio · paso 2): la estratega lee la idea del video, post o historias, cruza la marca,
// las objeciones de su audiencia y sus estadísticas reales, recomienda mecánicas y escribe ganchos originales.
//   POST /.netlify/functions/ganchos {idea, formato, objetivo, marca, mecanicas:[{id,nombre,desc}]}
//   GET  /.netlify/functions/ganchos?id=…  → estado y resultado
//   GET  /.netlify/functions/ganchos       → créditos disponibles
import { getStore, connectLambda } from "@netlify/blobs";
import { randomBytes } from "node:crypto";
import { STORE, J, loadAccount, view, monthKey, nextMonthStart, isAdmin, reqInfo } from "../lib/core.mjs";

const num = (v, d) => { const n = parseInt(String(v == null ? "" : v), 10); return isNaN(n) ? d : n; };
const str = (v, n) => String(v == null ? "" : v).slice(0, n).trim();

export const handler = async (event, context) => {
  connectLambda(event);
  const user = context.clientContext && context.clientContext.user;
  if (!user || !user.sub) return J(401, { error: "unauthorized" });
  const store = getStore({ name: STORE });
  const rec = await loadAccount(store, user, context.clientContext.identity, reqInfo(event));
  const v = view(rec, user.email);
  if (v.status !== "active") return J(403, { ok: false, msg: "Tu acceso no está activo." });
  const mk = monthKey(), ck = `${user.sub}/ganchos-credit`;
  const c = (await store.get(ck, { type: "json" })) || {};
  const used = c.mk === mk ? c.used || 0 : 0;
  const limit = isAdmin(user.email) ? 999 : v.tier === "pm" ? num(process.env.PM_GANCHOS_MES, 30) : num(process.env.PM_GANCHOS_MEM, 10);
  const credits = { used, limit, renews: nextMonthStart() };
  const q = event.queryStringParameters || {};

  if (event.httpMethod === "GET") {
    if (!q.id) return J(200, { credits });
    if (!/^[a-z0-9]{8,40}$/.test(q.id)) return J(400, { error: "bad id" });
    const r = await store.get(`${user.sub}/ganchos/${q.id}`, { type: "json" });
    if (!r) return J(404, { error: "not found" });
    if (r.status === "working" && Date.now() - r.created > 8 * 60000) r.status = "error";
    return J(200, r);
  }
  if (event.httpMethod !== "POST") return J(405, { error: "method not allowed" });
  if (used >= limit) return J(200, { ok: false, msg: "Ya usaste tus sugerencias de ganchos de este mes. Se renuevan el " + credits.renews + ". Mientras tanto, copia el prompt y úsalo en tu IA." });
  let b; try { b = JSON.parse(event.body || "{}"); } catch (e) { return J(400, { ok: false, msg: "Datos inválidos." }); }
  const idea = str(b.idea, 2000);
  if (idea.length < 15) return J(200, { ok: false, msg: "Cuéntanos en una o dos frases qué quieres hacer." });
  const stats = await store.get(`${user.sub}/igstats`, { type: "json" });
  await store.setJSON(ck, { mk, used: used + 1 });
  const id = Date.now().toString(36) + randomBytes(5).toString("hex"), key = randomBytes(16).toString("hex"), created = Date.now();
  await store.setJSON(`gjobs/${id}`, { id, key, sub: user.sub, idea, formato: str(b.formato, 30), objetivo: str(b.objetivo, 60), marca: str(b.marca, 4000),
    mecanicas: (Array.isArray(b.mecanicas) ? b.mecanicas : []).slice(0, 12).map((m) => ({ id: str(m && m.id, 20), nombre: str(m && m.nombre, 60), desc: str(m && m.desc, 220) })),
    stats: stats || null, created, mk });
  await store.setJSON(`${user.sub}/ganchos/${id}`, { id, status: "working", created });
  const { origin } = reqInfo(event);
  try {
    const r = await fetch(`${origin}/.netlify/functions/ganchos-run-background`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, key }) });
    if (r.status >= 400) throw new Error("bg " + r.status);
  } catch (e) {
    await store.setJSON(ck, { mk, used });
    await store.setJSON(`${user.sub}/ganchos/${id}`, { id, status: "error", created, msg: "No se pudo iniciar. No se descontó." });
    await store.delete(`gjobs/${id}`);
    return J(200, { ok: false, msg: "No se pudo iniciar. No se descontó. Intenta de nuevo en un momento." });
  }
  return J(200, { ok: true, id, credits: Object.assign({}, credits, { used: used + 1 }) });
};
