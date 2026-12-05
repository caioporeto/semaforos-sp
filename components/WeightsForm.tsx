"use client";

import { useState } from "react";
import type { Weights } from "@/lib/dashboard";

const FACTORS: { key: "w_time" | "w_type" | "w_road" | "w_traffic" | "w_poi"; label: string; help: string }[] = [
  { key: "w_time", label: "Tempo em falha", help: "Cresce linearmente até o teto de horas abaixo" },
  { key: "w_type", label: "Tipo de falha", help: "Notas por tipo abaixo" },
  { key: "w_road", label: "Importância da via", help: "Hierarquia viária (CET)" },
  { key: "w_traffic", label: "Volume de tráfego", help: "Nível 1–5 cadastrado no ponto" },
  { key: "w_poi", label: "Hospitais e escolas próximos", help: "Dentro do raio abaixo" },
];
const TYPE_LABELS: Record<string, string> = {
  dark: "Apagado", flashing_yellow: "Amarelo piscante", lamp_failure_red: "LED vermelho queimado",
  lamp_failure: "Outro LED queimado", no_communication: "Sem comunicação", monitoring_fault: "Falha no sensor",
};
const ROAD_LABELS: Record<string, string> = { transito_rapido: "Trânsito rápido", arterial: "Arterial", coletora: "Coletora", local: "Local" };
const POI_LABELS: Record<string, string> = { hospital: "Hospital", school: "Escola" };

export default function WeightsForm({ initial }: { initial: Weights }) {
  const [w, setW] = useState(initial);
  const [msg, setMsg] = useState<string | null>(null);
  const total = FACTORS.reduce((s, f) => s + Number(w[f.key]), 0);

  async function save() {
    setMsg("Salvando…");
    const res = await fetch("/api/weights", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(w) });
    if (res.ok) { setW(await res.json()); setMsg("Salvo. O ranking do dashboard já usa os novos pesos."); }
    else { const e = await res.json().catch(() => null); setMsg(`Erro: ${e?.error?.message ?? res.status}`); }
  }

  const scoreTable = (field: "type_scores" | "road_scores" | "poi_scores", labels: Record<string, string>) => (
    <div className="score-table">
      {Object.keys(labels).map((k) => (
        <label key={k}><span>{labels[k]}</span>
          <input type="number" step="0.05" min={0} max={1} value={w[field][k] ?? 0}
            onChange={(e) => setW({ ...w, [field]: { ...w[field], [k]: Number(e.target.value) } })} />
        </label>
      ))}
    </div>
  );

  return (
    <div className="weights">
      <section className="card">
        <h2>Pesos dos fatores</h2>
        {FACTORS.map((f) => (
          <div className="weight-row" key={f.key}>
            <div><b>{f.label}</b><small className="muted">{f.help}</small></div>
            <input type="range" min={0} max={100} value={w[f.key]} onChange={(e) => setW({ ...w, [f.key]: Number(e.target.value) })} />
            <span className="pct">{total ? Math.round((Number(w[f.key]) / total) * 100) : 0}%</span>
          </div>
        ))}
        <div className="weight-row">
          <div><b>Teto de tempo</b><small className="muted">horas para a nota de tempo chegar a 1</small></div>
          <input type="number" min={1} value={w.time_cap_hours} onChange={(e) => setW({ ...w, time_cap_hours: Number(e.target.value) })} />
          <span className="pct">h</span>
        </div>
        <div className="weight-row">
          <div><b>Raio de hospitais/escolas</b></div>
          <input type="number" min={50} step={50} value={w.poi_radius_m} onChange={(e) => setW({ ...w, poi_radius_m: Number(e.target.value) })} />
          <span className="pct">m</span>
        </div>
      </section>
      <section className="card"><h2>Nota por tipo de falha (0–1)</h2>{scoreTable("type_scores", TYPE_LABELS)}</section>
      <section className="card"><h2>Nota por hierarquia da via (0–1)</h2>{scoreTable("road_scores", ROAD_LABELS)}</section>
      <section className="card"><h2>Nota por ponto de interesse (0–1)</h2>{scoreTable("poi_scores", POI_LABELS)}</section>
      <div className="actions">
        <button className="primary" onClick={save}>Salvar critério</button>
        {msg && <span className="muted">{msg}</span>}
      </div>
    </div>
  );
}
