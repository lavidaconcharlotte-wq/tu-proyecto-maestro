// Función de fondo: la estratega de ganchos (Claude vía Netlify AI Gateway). Solo texto.
import { getStore, connectLambda } from "@netlify/blobs";
import { STORE, MODEL } from "../lib/core.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SYSTEM = `Eres la estratega digital de Proyecto Maestro, experta en ganchos para reels, posts, carruseles e historias de marcas personales.
Recibes la idea de la pieza, su formato y objetivo, la ficha de marca (incluidas las objeciones exactas de su audiencia), las mecánicas de gancho disponibles y, si existen, las estadísticas reales de Instagram con sus ganchos que mejor funcionaron.

Tu trabajo:
1. Elegir las 3 mecánicas que MEJOR le van a esta pieza y explicar por qué en una frase cada una, en lenguaje simple.
2. Escribir 6 ganchos originales (2 por mecánica), en la voz de la persona y basados solo en su idea real.

Reglas que nunca se rompen:
- El gancho va en los primeros 3 segundos o en la primera línea, sin saludo ni presentación. Máximo 12 palabras (15 si es post o carrusel).
- Abre con emoción o curiosidad y no revela el resultado.
- Sin precios, sin promesas de dinero ni ingresos garantizados, sin urgencia falsa, nunca "desde cero" (di "desde tus cimientos" o "desde lo que ya sabes"). La herramienta nunca es el mensaje.
- Nunca copies frases de otras personas: solo la mecánica.
- Español, lenguaje inclusivo, sin rayas largas (em dash).
- Si hay estadísticas, apóyate en lo que mejor le funcionó y dilo en "por_que".

Responde SOLO con un JSON válido, sin texto antes ni después:
{"lectura":"1 o 2 frases: qué tiene de fuerte esta idea","recomendadas":[{"id":"id de la mecánica","nombre":"nombre","por_que":"1 frase"}],"ganchos":[{"texto":"el gancho","mecanica":"id de la mecánica","por_que":"1 frase"}],"mejor":0}
"mejor" es el índice (desde 0) del gancho que tú grabarías primero.`;

function statsText(s) {
  if (!s) return "Sin estadísticas conectadas.";
  return [`@${s.usuario}: ${s.seguidores} seguidores, promedio ${s.views_prom_reel} reproducciones por reel, interacción ${s.interaccion} %.`, "Sus reels con más reproducciones:"]
    .concat((s.top || []).map((r, i) => `${i + 1}. ${r.views} reproducciones, ${r.comentarios} comentarios. Gancho: "${r.gancho}"`)).join("\n");
}

export const handler = async (event) => {
  connectLambda(event);
  let b = {}; try { b = JSON.parse(event.body || "{}"); } catch (e) { return; }
  if (!/^[a-z0-9]{8,40}$/.test(b.id || "")) return;
  const store = getStore({ name: STORE });
  const job = await store.get(`gjobs/${b.id}`, { type: "json" });
  if (!job || job.key !== b.key || job.started) return;
  job.started = Date.now(); await store.setJSON(`gjobs/${b.id}`, job);
  const rk = `${job.sub}/ganchos/${job.id}`;
  try {
    const base = (process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com").replace(/\/$/, "");
    const key = process.env.ANTHROPIC_API_KEY; if (!key) throw new Error("sin AI Gateway");
    const text = [`FORMATO: ${job.formato || "reel"}`, `OBJETIVO: ${job.objetivo || "atraer seguidores nuevos"}`, `MI IDEA: ${job.idea}`, `MI FICHA DE MARCA:\n${job.marca || "(sin datos)"}`,
      "MECÁNICAS DISPONIBLES (usa estos id):\n" + job.mecanicas.map((m) => `- ${m.id}: ${m.nombre}. ${m.desc}`).join("\n"), `MIS ESTADÍSTICAS REALES:\n${statsText(job.stats)}`].join("\n\n");
    const body = JSON.stringify({ model: MODEL(), max_tokens: 2500, system: SYSTEM, messages: [{ role: "user", content: text }] });
    let data = null, last = "";
    for (let i = 0; i < 3 && !data; i++) {
      const r = await fetch(base + "/v1/messages", { method: "POST", headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" }, body });
      if (r.ok) {
        const j = await r.json(); const t = (j.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
        const m = t.match(/\{[\s\S]*\}/); if (!m) throw new Error("sin JSON"); data = JSON.parse(m[0]);
      } else { last = r.status + " " + (await r.text()).slice(0, 200); if (![408, 429, 500, 502, 503, 504, 529].includes(r.status)) break; await sleep(5000 * (i + 1)); }
    }
    if (!data || !Array.isArray(data.ganchos)) throw new Error(last || "sin ganchos");
    data.ganchos = data.ganchos.slice(0, 8).map((g) => ({ texto: String(g.texto || "").slice(0, 160), mecanica: String(g.mecanica || ""), por_que: String(g.por_que || "") }));
    data.recomendadas = (data.recomendadas || []).slice(0, 3).map((m) => ({ id: String(m.id || ""), nombre: String(m.nombre || ""), por_que: String(m.por_que || "") }));
    await store.setJSON(rk, { id: job.id, status: "done", created: job.created, data, conStats: !!job.stats });
  } catch (e) {
    console.error("ganchos", job.id, String(e && e.message || e));
    const ck = `${job.sub}/ganchos-credit`; const c = await store.get(ck, { type: "json" });
    if (c && c.mk === job.mk) await store.setJSON(ck, { mk: c.mk, used: Math.max(0, (c.used || 0) - 1) });
    await store.setJSON(rk, { id: job.id, status: "error", created: job.created, msg: "No se pudo completar. No se descontó: intenta de nuevo en unos minutos." });
  }
  await store.delete(`gjobs/${job.id}`);
};
