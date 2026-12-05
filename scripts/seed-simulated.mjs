// Gera dados SIMULADOS (is_simulated = true) espalhados por São Paulo.
// Apaga e recria só os dados simulados — nunca toca nos dados reais do piloto.
// O histórico passa pela MESMA função de ingestão usada pelas controladoras
// (ingest_batch), então estado atual, casos e KPIs ficam consistentes.
//
// Uso: npm run db:seed:sim   (rode de novo antes de uma apresentação para
//      "rejuvenescer" os dados — o tempo em falha é relativo a agora)
import crypto from "node:crypto";
import pg from "pg";

// PRNG determinístico → mesma cidade simulada a cada execução
let seed = 20261205;
const rand = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const weighted = (pairs) => { let r = rand() * pairs.reduce((s, p) => s + p[1], 0);
  for (const [v, w] of pairs) { if ((r -= w) <= 0) return v; } return pairs[0][0]; };

// [nome, lat, lon, região, hierarquia, tipo de local, tráfego 1-5]
// Coordenadas aproximadas de cruzamentos reais — apenas para demonstração.
const POINTS = [
  ["Av. Paulista × R. da Consolação", -23.5573, -46.6620, "Centro-Oeste", "arterial", "cruzamento", 5],
  ["Av. Paulista × R. Augusta", -23.5605, -46.6573, "Centro-Oeste", "arterial", "avenida", 5],
  ["Av. Paulista × Al. Campinas", -23.5634, -46.6539, "Centro-Oeste", "arterial", "avenida", 4],
  ["Av. Paulista × Av. Brig. Luís Antônio", -23.5680, -46.6491, "Centro", "arterial", "cruzamento", 5],
  ["Av. Ipiranga × Av. São João", -23.5428, -46.6420, "Centro", "arterial", "cruzamento", 5],
  ["Av. São Luís × R. da Consolação", -23.5465, -46.6450, "Centro", "arterial", "cruzamento", 4],
  ["R. da Consolação × R. Maria Antônia", -23.5468, -46.6519, "Centro", "arterial", "avenida", 3],
  ["Av. Liberdade × R. São Joaquim", -23.5610, -46.6360, "Centro", "coletora", "avenida", 3],
  ["Av. Tiradentes × R. Ribeiro de Lima", -23.5300, -46.6320, "Centro", "arterial", "avenida", 4],
  ["Av. Angélica × Av. Higienópolis", -23.5420, -46.6560, "Centro", "arterial", "cruzamento", 4],
  ["R. Pamplona × Al. Santos", -23.5650, -46.6560, "Centro-Oeste", "coletora", "rua", 3],
  ["R. Oscar Freire × R. Haddock Lobo", -23.5630, -46.6680, "Centro-Oeste", "local", "rua", 2],
  ["Av. Faria Lima × Av. Rebouças", -23.5677, -46.6930, "Oeste", "arterial", "cruzamento", 5],
  ["Av. Faria Lima × Av. Pedroso de Morais", -23.5617, -46.6965, "Oeste", "arterial", "cruzamento", 4],
  ["Av. Faria Lima × Av. Cidade Jardim", -23.5832, -46.6843, "Oeste", "arterial", "cruzamento", 5],
  ["Av. Faria Lima × Av. Juscelino Kubitschek", -23.5880, -46.6817, "Oeste", "arterial", "cruzamento", 5],
  ["Av. Rebouças × R. Henrique Schaumann", -23.5622, -46.6774, "Oeste", "arterial", "avenida", 4],
  ["Av. Rebouças × Av. Brasil", -23.5745, -46.6797, "Oeste", "arterial", "cruzamento", 5],
  ["R. Teodoro Sampaio × R. Henrique Schaumann", -23.5590, -46.6800, "Oeste", "coletora", "rua", 3],
  ["R. Cardeal Arcoverde × R. Fradique Coutinho", -23.5600, -46.6880, "Oeste", "coletora", "rua", 3],
  ["R. Butantã × R. Paes Leme", -23.5645, -46.6985, "Oeste", "coletora", "rua", 3],
  ["Av. Vital Brasil × R. Alvarenga", -23.5717, -46.7090, "Oeste", "arterial", "avenida", 4],
  ["Av. Corifeu de Azevedo Marques × Av. Vital Brasil", -23.5718, -46.7180, "Oeste", "arterial", "cruzamento", 4],
  ["Av. Francisco Morato × R. Camargo", -23.5779, -46.7134, "Oeste", "arterial", "avenida", 4],
  ["Av. Sumaré × Av. Dr. Arnaldo", -23.5512, -46.6788, "Oeste", "arterial", "cruzamento", 4],
  ["Av. Heitor Penteado × R. Cardeal Arcoverde", -23.5527, -46.6870, "Oeste", "arterial", "avenida", 3],
  ["Av. Pompeia × R. Clélia", -23.5265, -46.6885, "Oeste", "coletora", "avenida", 3],
  ["Av. Francisco Matarazzo × Av. Pompeia", -23.5267, -46.6795, "Oeste", "arterial", "cruzamento", 4],
  ["Av. Sumaré × R. Caiubi", -23.5400, -46.6780, "Oeste", "arterial", "avenida", 3],
  ["Av. Morumbi × Av. Giovanni Gronchi", -23.6040, -46.7210, "Sul", "arterial", "cruzamento", 4],
  ["Av. Giovanni Gronchi × R. Ernest Renan", -23.6230, -46.7380, "Sul", "arterial", "avenida", 3],
  ["Estr. de Itapecerica × Av. João Dias", -23.6400, -46.7330, "Sul", "arterial", "cruzamento", 4],
  ["Av. João Dias × Av. Santo Amaro", -23.6370, -46.7070, "Sul", "arterial", "cruzamento", 5],
  ["Av. Santo Amaro × Av. Juscelino Kubitschek", -23.5890, -46.6763, "Sul", "arterial", "cruzamento", 5],
  ["Av. Santo Amaro × Av. dos Bandeirantes", -23.6057, -46.6797, "Sul", "transito_rapido", "cruzamento", 5],
  ["Av. Ibirapuera × Av. República do Líbano", -23.5947, -46.6608, "Sul", "arterial", "cruzamento", 4],
  ["Av. Ibirapuera × Av. Moema", -23.6047, -46.6622, "Sul", "arterial", "avenida", 4],
  ["Av. Washington Luís × Av. Interlagos", -23.6510, -46.6710, "Sul", "arterial", "cruzamento", 5],
  ["Av. Interlagos × R. Alba", -23.6680, -46.6780, "Sul", "arterial", "avenida", 3],
  ["Av. Guarapiranga × Estr. do M'Boi Mirim", -23.6670, -46.7380, "Sul", "arterial", "cruzamento", 4],
  ["Av. Sen. Teotônio Vilela × Av. Atlântica", -23.7150, -46.7050, "Sul", "arterial", "cruzamento", 3],
  ["Av. Jabaquara × Av. Eng. Armando de Arruda Pereira", -23.6460, -46.6420, "Sul", "arterial", "cruzamento", 4],
  ["R. Domingos de Morais × R. Sena Madureira", -23.5890, -46.6355, "Sul", "coletora", "rua", 3],
  ["R. Vergueiro × R. Tutóia", -23.5770, -46.6430, "Sul", "coletora", "rua", 3],
  ["Av. Brasil × Av. Nove de Julho", -23.5750, -46.6730, "Oeste", "arterial", "cruzamento", 4],
  ["Av. Nove de Julho × Av. São Gabriel", -23.5810, -46.6750, "Oeste", "arterial", "cruzamento", 4],
  ["Av. Ricardo Jafet × Av. Dr. Gentil de Moura", -23.6040, -46.6230, "Sul", "arterial", "cruzamento", 4],
  ["Av. do Estado × Av. Prof. Luiz Ignácio Anhaia Mello", -23.5920, -46.5950, "Leste", "transito_rapido", "cruzamento", 5],
  ["R. da Mooca × Av. Paes de Barros", -23.5545, -46.5935, "Leste", "coletora", "avenida", 3],
  ["Av. Celso Garcia × R. Bresser", -23.5410, -46.6050, "Leste", "arterial", "avenida", 4],
  ["Av. Radial Leste × Av. Salim Farah Maluf", -23.5440, -46.5770, "Leste", "transito_rapido", "cruzamento", 5],
  ["R. Tuiuti × R. Itapura", -23.5390, -46.5760, "Leste", "local", "rua", 2],
  ["Av. Aricanduva × Av. Itaquera", -23.5600, -46.5100, "Leste", "arterial", "cruzamento", 4],
  ["Av. Sapopemba × Av. Prof. Luiz Ignácio Anhaia Mello", -23.5910, -46.5520, "Leste", "arterial", "cruzamento", 4],
  ["Av. Jacu-Pêssego × Av. Itaquera", -23.5480, -46.4520, "Leste", "arterial", "cruzamento", 4],
  ["Av. Marechal Tito × R. Dr. José Artur Nova", -23.4950, -46.4430, "Leste", "arterial", "avenida", 3],
  ["R. Voluntários da Pátria × Av. Cruzeiro do Sul", -23.5030, -46.6250, "Norte", "arterial", "cruzamento", 4],
  ["Av. Braz Leme × R. Voluntários da Pátria", -23.4990, -46.6330, "Norte", "arterial", "avenida", 3],
  ["Av. Eng. Caetano Álvares × Av. Inajar de Souza", -23.4770, -46.6660, "Norte", "arterial", "cruzamento", 4],
  ["Av. Inajar de Souza × Av. Dep. Emílio Carlos", -23.4900, -46.6750, "Norte", "arterial", "cruzamento", 4],
  ["R. Alfredo Pujol × R. Dr. César", -23.4985, -46.6265, "Norte", "local", "rua", 2],
];

// Hospitais e escolas (coordenadas aproximadas) — marcados como simulados
const POIS = [
  ["hospital", "Hospital das Clínicas", -23.5570, -46.6690], ["hospital", "Hospital São Paulo", -23.5980, -46.6450],
  ["hospital", "Santa Casa de São Paulo", -23.5430, -46.6500], ["hospital", "Hospital Sírio-Libanês", -23.5570, -46.6540],
  ["hospital", "Hospital do Servidor Público Estadual", -23.5880, -46.6510], ["hospital", "Hospital Municipal do Tatuapé", -23.5420, -46.5780],
  ["hospital", "Hospital Santa Marcelina", -23.5470, -46.4530], ["hospital", "Hospital Mandaqui", -23.4790, -46.6290],
  ["school", "E.E. Caetano de Campos", -23.5600, -46.6380], ["school", "Colégio Rio Branco", -23.5430, -46.6560],
  ["school", "E.E. Fernão Dias Paes", -23.5650, -46.6930], ["school", "EMEF Pompeia", -23.5270, -46.6880],
  ["school", "E.E. Santo Amaro", -23.6380, -46.7080], ["school", "ETEC Tatuapé", -23.5390, -46.5750],
];

const REGION_CONTROLLERS = { "Centro": "SIM-CENTRO", "Centro-Oeste": "SIM-PAULISTA", "Oeste": "SIM-OESTE",
  "Sul": "SIM-SUL", "Leste": "SIM-LESTE", "Norte": "SIM-NORTE" };
const OFFLINE_CONTROLLER = "SIM-NORTE"; // demonstra "sem comunicação"

const HOUR = 3600e3, now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const lampsFor = (status, failed) => {
  const l = {};
  for (const c of ["red", "yellow", "green"]) {
    const burnt = failed.includes(c);
    l[c] = { state: burnt ? "burnt" : "ok", current_ma: burnt ? Math.round(rand() * 5) : 150 + Math.round(rand() * 60) };
  }
  if (status === "dark") for (const c in l) l[c] = { state: "unknown", current_ma: 0 };
  return l;
};
const modeFor = (s) => (s === "flashing_yellow" ? "flashing_yellow" : s === "dark" ? "off" : "normal");
const randomFailure = () => {
  const type = weighted([["lamp_failure", 60], ["flashing_yellow", 28], ["dark", 7], ["monitoring_fault", 5]]);
  const failed = type === "lamp_failure" ? [weighted([["red", 35], ["yellow", 30], ["green", 35]])] : [];
  return { type, failed };
};

const db = new pg.Client({ connectionString: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL });
await db.connect();
await db.query("begin");
// Limpa simulados (cascade remove pontos, focos, eventos, estado, casos, heartbeats)
await db.query("delete from intersections where is_simulated");
await db.query("delete from controllers where is_simulated");
await db.query("delete from pois where is_simulated");

for (const [kind, name, lat, lon] of POIS)
  await db.query(`insert into pois (kind, name, location, source, is_simulated)
    values ($1, $2, st_setsrid(st_makepoint($4, $3), 4326)::geography, 'simulado (coord. aproximada)', true)`, [kind, name, lat, lon]);

const keys = {};
for (const [region, code] of Object.entries(REGION_CONTROLLERS)) {
  const interval = code === OFFLINE_CONTROLLER ? 60 : 86400; // simulados "vivos" por 3 dias
  const { rows } = await db.query(`insert into controllers (code, name, heartbeat_interval_s, is_simulated, firmware_version)
    values ($1, $2, $3, true, 'sim-1.0') returning id`, [code, `Controladora simulada — ${region}`, interval]);
  const key = "sk_ctrl_sim_" + crypto.randomBytes(16).toString("hex");
  await db.query("insert into controller_credentials (controller_id, key_prefix, key_hash) values ($1,$2,$3)",
    [rows[0].id, key.slice(0, 16), crypto.createHash("sha256").update(key).digest()]);
  keys[code] = { id: rows[0].id, hash: crypto.createHash("sha256").update(key).digest("hex"), events: [] };
}

let n = 0;
for (const [name, lat, lon, region, hierarchy, locType, traffic] of POINTS) {
  const ctrl = keys[REGION_CONTROLLERS[region]];
  const code = `SIM-${String(++n).padStart(3, "0")}`;
  const { rows: [{ id: pt }] } = await db.query(`insert into intersections
      (code, name, address, location, location_type, road_hierarchy, district, traffic_level, controller_id, is_simulated)
    values ($1, $2, $3, st_setsrid(st_makepoint($5, $4), 4326)::geography, $6, $7, $8, $9, $10, true) returning id`,
    [code, name, `${name}, São Paulo - SP`, lat, lon, locType, hierarchy, region, traffic, ctrl.id]);

  const heads = locType === "cruzamento" ? 2 : 1;
  for (let h = 1; h <= heads; h++) {
    const headCode = `${code}-F${h}`;
    await db.query(`insert into signal_heads (intersection_id, controller_id, code, description, is_simulated)
      values ($1, $2, $3, $4, true)`, [pt, ctrl.id, headCode, `Aproximação ${h}`]);

    // Histórico de 7 dias: episódios de falha fechados + talvez uma falha atual
    let t = now - 7 * 24 * HOUR, seq = 0;
    const push = (ts, status, failed) => ctrl.events.push({ event_id: `${headCode}-${++seq}`, head: headCode,
      ts: iso(ts), mode: modeFor(status), lamps: lampsFor(status, failed), node_ok: status !== "monitoring_fault" });
    push(t, "ok", []);
    while (true) {
      t += (24 + rand() * 72) * HOUR;                 // próxima falha em 1–4 dias
      if (t > now - 48 * HOUR) break;
      const f = randomFailure();
      push(t, f.type, f.failed);
      if (f.type === "lamp_failure" && rand() < 0.25)  // às vezes escala para amarelo piscante
        push(t + rand() * 2 * HOUR, "flashing_yellow", f.failed);
      t += (1 + rand() * 20) * HOUR;                  // reparo em 1–21 h
      push(t, "ok", []);
    }
    const lastTs = Date.parse(ctrl.events[ctrl.events.length - 1].ts);
    if (rand() < 0.3 / heads) {                       // ~30% dos pontos com falha aberta agora
      const f = randomFailure();
      const start = Math.max(now - (0.3 + rand() ** 2 * 40) * HOUR, lastTs + HOUR); // maioria recente, cauda ~40 h
      push(start, f.type, f.failed);
    } else {
      push(now - rand() * 6 * HOUR, "ok", []);        // leitura periódica recente de "ok"
    }
  }
}

// Envia pela função de ingestão (mesmo caminho das controladoras reais)
let accepted = 0;
for (const [code, c] of Object.entries(keys)) {
  // eventos que "acontecem" depois do último ok precisam vir em ordem; ingest_batch ordena por ts
  const { rows: [r] } = await db.query("select ingest_batch($1, $2::jsonb) as res",
    [c.hash, JSON.stringify({ v: 1, controller: code, events: c.events,
      heartbeat: { ts: iso(now), uptime_s: 86400 * 3, rssi_dbm: -55 - Math.round(rand() * 20), fw: "sim-1.0" } })]);
  accepted += r.res.accepted;
  if (r.res.rejected.length) console.warn(code, r.res.rejected);
}
await db.query("update controllers set last_seen_at = now() - interval '25 minutes', last_heartbeat_at = now() - interval '25 minutes' where code = $1", [OFFLINE_CONTROLLER]);
await db.query("commit");

const { rows: [k] } = await db.query("select dashboard_kpis('simulated') as k");
console.log(`✔ ${POINTS.length} pontos simulados, ${accepted} eventos ingeridos.`);
console.log(`  críticos: ${k.k.critical_points} · sem comunicação: ${k.k.no_communication} · casos abertos: ${k.k.open_cases} (>10h: ${k.k.open_cases_over_10h})`);
await db.end();
