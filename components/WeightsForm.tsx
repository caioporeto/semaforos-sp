"use client";

import { useState } from "react";
import type { Weights } from "@/lib/dashboard";

const FACTORS: { key: "w_time" | "w_road" | "w_bus" | "w_recurrence"; label: string; help: string }[] = [
  { key: "w_time", label: "Tempo em falha", help: "Automático: cresce linearmente até o teto de horas" },
  { key: "w_road", label: "Classificação viária", help: "Cadastro: classe da via na CET (GeoSampa)" },
  { key: "w_bus", label: "Linhas de ônibus", help: "Cadastro: linhas que passam no cruzamento (GTFS SPTrans)" },
  { key: "w_recurrence", label: "Reincidência", help: "Automático: falhas anteriores no ponto, já encerradas" },
];
const ROAD_LABELS: Record<string, string> = { transito_rapido: "Trânsito rápido", arterial: "Arterial", coletora: "Coletora", local: "Local" };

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

  const roadTable = (
    <div className="score-table">
      {Object.keys(ROAD_LABELS).map((k) => (
        <label key={k}><span>{ROAD_LABELS[k]}</span>
          <input type="number" step="0.05" min={0} max={1} value={w.road_scores[k] ?? 0}
            onChange={(e) => setW({ ...w, road_scores: { ...w.road_scores, [k]: Number(e.target.value) } })} />
        </label>
      ))}
    </div>
  );

  const capRow = (key: "time_cap_hours" | "bus_cap" | "recurrence_cap" | "recurrence_days", label: string, help: string,
                  unit: string, min: number) => (
    <div className="weight-row">
      <div><b>{label}</b><small className="muted">{help}</small></div>
      <input type="number" min={min} value={w[key]} onChange={(e) => setW({ ...w, [key]: Number(e.target.value) })} />
      <span className="pct">{unit}</span>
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
        {capRow("time_cap_hours", "Teto de tempo", "horas em falha para a nota de tempo chegar a 1", "h", 1)}
        {capRow("bus_cap", "Teto de linhas de ônibus", "nº de linhas para a nota chegar a 1", "linhas", 1)}
        {capRow("recurrence_cap", "Teto de reincidência", "falhas anteriores para a nota chegar a 1", "falhas", 1)}
        {capRow("recurrence_days", "Janela da reincidência", "quantos dias para trás contar as falhas", "dias", 1)}
      </section>
      <section className="card"><h2>Nota por classificação viária (0–1)</h2>{roadTable}</section>
      <div className="actions">
        <button className="primary" onClick={save}>Salvar critério</button>
        {msg && <span className="muted">{msg}</span>}
      </div>
    </div>
  );
}
