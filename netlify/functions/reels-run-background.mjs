// Función de fondo: la estratega de reels de prueba (Claude vía Netlify AI Gateway).
import { getStore, connectLambda } from "@netlify/blobs";
import { STORE, MODEL } from "../lib/core.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SYSTEM = `Eres la estratega digital de Proyecto Maestro, experta en reels virales para marcas personales en Instagram y TikTok, y en la función "reels de prueba" de Instagram (se muestran primero a personas que no te siguen, para probar qué versión funciona).
Recibes: fotogramas del video que grabó la persona, lo que dice o pasa en el video, su objetivo, su marca (nicho, promesa, pilares, esencia, ubicación) y, si existen, sus estadísticas reales de Instagram con sus reels que mejor funcionaron.

Tu trabajo: proponer N versiones del MISMO video, cada una con un gancho viral distinto para los primeros 3 segundos, para publicarlas como reels de prueba y descubrir cuál engancha más.

Reglas:
- Si la persona eligió tipos de gancho, usa exactamente esos tipos, en ese orden, con su mismo nombre en "tipo". Si eligió menos tipos que versiones, completa con los tipos que mejor le vayan al video. Si no eligió ninguno, elige tú. Nunca repitas un tipo.
- El gancho en pantalla tiene máximo 9 palabras y crea una deuda que el video paga. Nada de "en este video", saludos ni presentarse.
- Basa los ganchos en lo que la persona de verdad dice y muestra. No prometas algo que el video no entrega.
- Si hay estadísticas, apóyate en los ganchos y formatos que mejor le funcionaron y dilo en "por_que".
- Escribe en español, en la voz de la persona, con lenguaje inclusivo. Sin promesas de ingresos ni resultados garantizados. Sin rayas largas (em dash).
- "inicio" es el segundo del video desde donde conviene arrancar esa versión (0 si se empieza desde el principio), según el momento más fuerte que veas o que la persona describa. Nunca mayor que la duración menos 5 segundos.

Responde SOLO con un JSON válido, sin texto antes ni después, con esta forma:
{"lectura":"2 o 3 frases: qué tiene de fuerte este video y qué le falta","versiones":[{"tipo":"Confesión","gancho":"texto en pantalla","voz":"frase opcional para decir en voz al inicio, o vacío","inicio":0,"por_que":"1 frase","descripcion":"descripción para el post, 2 a 4 líneas, con llamado a la acción","hashtags":["#uno","#dos","#tres"]}],"prueba":{"como":"cómo publicarlas como reels de prueba, 2 o 3 frases","medir":"qué mirar a las 24 a 72 horas para elegir la ganadora, 2 frases"}}`;

function statsText(s) {
  if (!s) return "Sin estadísticas conectadas.";
  return [`@${s.usuario}: ${s.seguidores} seguidores, ${s.reels_90d} reels en 90 días, promedio ${s.views_prom_reel} reproducciones por reel, interacción ${s.interaccion} %.`,
    "Sus reels con más reproducciones:"].concat((s.top || []).map((r, i) => `${i + 1}. ${r.views} reproducciones, ${r.comentarios} comentarios, ${r.guardados} guardados. Gancho: "${r.gancho}"`))
    .concat([`Formatos: ${(s.formatos || []).map((f) => f.tipo + " " + f.views_prom).join(", ")}. Mejores días: ${(s.dias || []).slice(0, 3).map((d) => d.dia).join(", ")}.`]).join("\n");
}

async function call(job) {
  const base = (process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com").replace(/\/$/, "");
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("Falta activar AI Gateway (ANTHROPIC_API_KEY)");
  const content = job.frames.map((im) => ({ type: "image", source: { type: "base64", media_type: im.type, data: im.data } }));
  content.push({ type: "text", text: [
    `Estos son ${job.frames.length} fotogramas de mi video, en orden. Dura ${job.duracion || "?"} segundos.`,
    `Lo que digo o pasa en el video: ${job.dice}`,
    `Mi objetivo con este reel: ${job.objetivo || "atraer seguidores nuevos"}.`,
    `MI MARCA:\n${job.marca || "(sin datos)"}`,
    `MIS ESTADÍSTICAS REALES:\n${statsText(job.stats)}`,
    (job.tipos && job.tipos.length ? "Tipos de gancho que elegí, en orden:\n" + job.tipos.map((t, i) => `${i + 1}. ${t.tipo}${t.desc ? ": " + t.desc : ""}${t.ejemplo ? " (ejemplo: " + t.ejemplo + ")" : ""}`).join("\n") : "No elegí tipos de gancho: elige tú los mejores."),
    `Dame ${job.cuantos} versiones para reels de prueba.`].join("\n\n") });
  const body = JSON.stringify({ model: MODEL(), max_tokens: 3500, system: SYSTEM, messages: [{ role: "user", content }] });
  let last;
  for (let i = 0; i < 3; i++) {
    const r = await fetch(base + "/v1/messages", { method: "POST", headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" }, body });
    if (r.ok) {
      const j = await r.json();
      const text = (j.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n").trim();
      const m = text.match(/\{[\s\S]*\}/); if (!m) throw new Error("sin JSON");
      const data = JSON.parse(m[0]);
      if (!Array.isArray(data.versiones) || !data.versiones.length) throw new Error("sin versiones");
      data.versiones = data.versiones.slice(0, 5).map((x) => ({ tipo: String(x.tipo || ""), gancho: String(x.gancho || "").slice(0, 90), voz: String(x.voz || "").slice(0, 200),
        inicio: Math.max(0, Math.min(Number(x.inicio) || 0, Math.max(0, (job.duracion || 0) - 5))), por_que: String(x.por_que || ""), descripcion: String(x.descripcion || ""),
        hashtags: (Array.isArray(x.hashtags) ? x.hashtags : []).slice(0, 6).map(String) }));
      return { data, usage: j.usage || null };
    }
    last = r.status + " " + (await r.text()).slice(0, 300);
    if (![408, 429, 500, 502, 503, 504, 529].includes(r.status)) break;
    await sleep(6000 * (i + 1));
  }
  throw new Error(last || "error");
}

export const handler = async (event) => {
  connectLambda(event);
  let b = {}; try { b = JSON.parse(event.body || "{}"); } catch (e) { return; }
  if (!/^[a-z0-9]{8,40}$/.test(b.id || "")) return;
  const store = getStore({ name: STORE });
  const job = await store.get(`rjobs/${b.id}`, { type: "json" });
  if (!job || job.key !== b.key || job.started) return;
  job.started = Date.now(); await store.setJSON(`rjobs/${b.id}`, job);
  const rk = `${job.sub}/reels/${job.id}`;
  const setList = async (patch) => { const list = (await store.get(`${job.sub}/reels-list`, { type: "json" })) || []; const it = list.find((x) => x.id === job.id); if (it) Object.assign(it, patch); await store.setJSON(`${job.sub}/reels-list`, list); };
  try {
    const out = await call(job);
    await store.setJSON(rk, { id: job.id, status: "done", created: job.created, finished: Date.now(), data: out.data, usage: out.usage, conStats: !!job.stats });
    await setList({ status: "done" });
  } catch (e) {
    console.error("reels", job.id, String(e && e.message || e));
    const ck = `${job.sub}/reels-credit`; const c = await store.get(ck, { type: "json" });
    if (c && c.mk === job.mk) await store.setJSON(ck, { mk: c.mk, used: Math.max(0, (c.used || 0) - 1) });
    await store.setJSON(rk, { id: job.id, status: "error", created: job.created, msg: "El análisis no se pudo completar. No se descontó tu crédito: intenta de nuevo en unos minutos." });
    await setList({ status: "error" });
  }
  await store.delete(`rjobs/${job.id}`);
};
