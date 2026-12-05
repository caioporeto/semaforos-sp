#!/usr/bin/env node
// Simulador de controladora (ESP32) — implementa o contrato de ingestão v1 e o
// comportamento recomendado para o firmware: event_id = <boot_id>-<seq>, buffer
// local quando offline, reenvio em lote, heartbeat periódico.
//
// Uso:
//   CONTROLLER_KEY=sk_ctrl_... npm run sim -- --scenario test   (bateria de testes com verificações)
//   CONTROLLER_KEY=sk_ctrl_... npm run sim -- --scenario live   (roda continuamente; Ctrl+C para parar)
// Opções: --url http://localhost:3000  --controller CTRL-USP-01  --heads F1,F2  --heartbeat 60
import crypto from "node:crypto";

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, arr) => {
  if (a.startsWith("--")) acc.push([a.slice(2), arr[i + 1]?.startsWith("--") ? "true" : arr[i + 1]]);
  return acc;
}, []));
const URL_BASE = (args.url ?? process.env.INGEST_URL ?? "http://localhost:3000").replace(/\/$/, "");
const KEY = args.key ?? process.env.CONTROLLER_KEY;
const CONTROLLER = args.controller ?? "CTRL-USP-01";
const HEADS = (args.heads ?? "F1,F2").split(",");
const HEARTBEAT_S = Number(args.heartbeat ?? 60);
const SCENARIO = args.scenario ?? "test";
if (!KEY) { console.error("Defina CONTROLLER_KEY (ou --key). Gere com: npm run key:controller -- CTRL-USP-01"); process.exit(1); }

const BOOT_ID = crypto.randomBytes(3).toString("hex"); // muda a cada reinício da controladora
let seq = 0;
const bootedAt = Date.now();
const nowIso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();

const lamps = (burnt = []) => Object.fromEntries(["red", "yellow", "green"].map((c) =>
  [c, burnt.includes(c) ? { state: "burnt", current_ma: 2 } : { state: "ok", current_ma: 170 + Math.round(Math.random() * 30) }]));

function makeEvent(head, { mode = "normal", burnt = [], node_ok = true, tsOffsetMs = 0 } = {}) {
  return { event_id: `${BOOT_ID}-${++seq}`, head, ts: nowIso(tsOffsetMs), mode, lamps: lamps(burnt), node_ok };
}
const heartbeat = (buffered = 0) => ({ ts: nowIso(), uptime_s: Math.round((Date.now() - bootedAt) / 1000),
  rssi_dbm: -50 - Math.round(Math.random() * 25), fw: "sim-0.1.0", buffered });

async function post(body, key = KEY) {
  const res = await fetch(`${URL_BASE}/api/v1/ingest`, {
    method: "POST", headers: { "content-type": "application/json", "x-api-key": key }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const batch = (events, hb) => ({ v: 1, controller: CONTROLLER, sent_at: nowIso(), events, ...(hb ? { heartbeat: hb } : {}) });

// ---------------------------------------------------------------- teste
async function runTests() {
  let fails = 0;
  const check = (name, cond, detail) => { console.log(`${cond ? "✔" : "✘"} ${name}`); if (!cond) { fails++; console.log("   ", JSON.stringify(detail)); } };

  const h = await fetch(`${URL_BASE}/api/v1/health`).then((r) => r.json());
  check("health responde com server_time", !!h.server_time, h);

  let r = await post(batch([], heartbeat()));
  check("heartbeat aceito (200)", r.status === 200 && r.body.ok, r);

  r = await post(batch(HEADS.map((hd) => makeEvent(hd))));
  check(`estado normal de ${HEADS.length} focos aceito`, r.status === 200 && r.body.accepted === HEADS.length, r);

  r = await post(batch([makeEvent(HEADS[0], { burnt: ["red"] })]));
  check("LED vermelho queimado aceito", r.body?.accepted === 1, r);

  // Ficou offline: acumulou eventos e envia tudo depois, fora de ordem
  const offline = [
    makeEvent(HEADS[1], { mode: "flashing_yellow", tsOffsetMs: -120_000 }),
    makeEvent(HEADS[1], { tsOffsetMs: -60_000 }),                           // voltou ao normal
    makeEvent(HEADS[0], { burnt: ["red"], tsOffsetMs: -30_000 }),
  ];
  const shuffled = [offline[2], offline[0], offline[1]];
  r = await post(batch(shuffled, heartbeat(3)));
  check("lote offline (fora de ordem) aceito: 3 eventos", r.body?.accepted === 3, r);

  r = await post(batch(shuffled));
  check("reenvio do mesmo lote → 3 duplicatas, 0 aceitos", r.body?.duplicates === 3 && r.body?.accepted === 0, r);

  r = await post(batch([makeEvent(HEADS[0], { tsOffsetMs: -3_600_000 })]));
  check("evento atrasado (1 h atrás) gravado só no histórico", r.body?.accepted === 1, r);

  r = await post(batch([makeEvent("F99")]));
  check("foco desconhecido → rejeitado com motivo", r.body?.rejected?.[0]?.reason === "unknown_head", r);

  r = await post(batch([makeEvent(HEADS[0], { tsOffsetMs: 3_600_000 })]));
  check("timestamp no futuro → rejeitado", r.body?.rejected?.[0]?.reason === "timestamp_in_future", r);

  r = await post({ v: 1, controller: CONTROLLER, events: [{ event_id: "x", head: "F1", mode: "verde" }] });
  check("payload inválido → 400 invalid_payload", r.status === 400 && r.body?.error?.code === "invalid_payload", r);

  r = await post(batch([], heartbeat()), "sk_ctrl_chave_errada");
  check("chave errada → 401", r.status === 401, r);

  r = await post({ ...batch([], heartbeat()), controller: "OUTRA-CTRL" });
  check("controller diferente da chave → 403", r.status === 403, r);

  console.log(fails ? `\n${fails} verificação(ões) falharam` : "\nTodas as verificações passaram.");
  console.log(`Estado esperado agora: ${HEADS[0]} = LED vermelho queimado; ${HEADS[1]} = normal.`);
  process.exit(fails ? 1 : 0);
}

// ---------------------------------------------------------------- contínuo
async function runLive() {
  const state = Object.fromEntries(HEADS.map((hd) => [hd, { mode: "normal", burnt: [] }]));
  const buffer = [];
  let online = true, lastHb = 0;
  console.log(`Controladora ${CONTROLLER} (boot ${BOOT_ID}) → ${URL_BASE}. Ctrl+C para parar.`);
  HEADS.forEach((hd) => buffer.push(makeEvent(hd)));

  for (;;) {
    // Muda estado aleatoriamente (~1 mudança a cada ~2 min por foco)
    for (const hd of HEADS) {
      if (Math.random() < 0.08) {
        const s = state[hd];
        const roll = Math.random();
        if (s.mode !== "normal" || s.burnt.length) { s.mode = "normal"; s.burnt = []; }
        else if (roll < 0.6) s.burnt = [["red", "yellow", "green"][Math.floor(Math.random() * 3)]];
        else s.mode = "flashing_yellow";
        buffer.push(makeEvent(hd, s));
        console.log(`  ${hd}: ${s.mode}${s.burnt.length ? " + queimado " + s.burnt : ""}`);
      }
    }
    // Conectividade instável: às vezes cai por ~1 min
    if (online && Math.random() < 0.03) { online = false; console.log("  ⚠ Wi-Fi caiu — acumulando eventos"); }
    else if (!online && Math.random() < 0.2) { online = true; console.log(`  ↺ Wi-Fi voltou — enviando ${buffer.length} eventos`); }

    const due = Date.now() - lastHb >= HEARTBEAT_S * 1000;
    if (online && (buffer.length || due)) {
      const toSend = buffer.slice(0, 200);
      try {
        const r = await post(batch(toSend, due ? heartbeat(buffer.length) : undefined));
        if (r.status === 200) {
          buffer.splice(0, toSend.length); // aceitos, duplicados e rejeitados saem do buffer
          if (due) lastHb = Date.now();
          if (toSend.length) console.log(`  → enviados ${toSend.length}: aceitos ${r.body.accepted}, dup ${r.body.duplicates}, rejeitados ${r.body.rejected.length}`);
        } else if (r.status >= 500) console.log(`  servidor ${r.status}; tento de novo`);
        else { console.error("  erro definitivo", r.status, r.body); process.exit(1); }
      } catch (e) { console.log("  falha de rede; mantendo buffer", e.message); }
    }
    await new Promise((res) => setTimeout(res, 5000));
  }
}

(SCENARIO === "live" ? runLive : runTests)();
