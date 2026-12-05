"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { DashboardData, Point, Scope, Status } from "@/lib/dashboard";
import { LOCATION_LABEL, STATUS_COLOR, STATUS_LABEL, failureDetail, fmtDuration, fmtHours } from "@/lib/format";
import ReportModal, { emptyDraft, type NewPointDraft } from "@/components/ReportModal";
import ResolveModal from "@/components/ResolveModal";

const MapView = dynamic(() => import("@/components/MapView"), { ssr: false, loading: () => <div className="map map-loading">Carregando mapa…</div> });

const POLL_MS = 15_000;
const FAILURE_TYPES: Status[] = ["dark", "flashing_yellow", "lamp_failure", "monitoring_fault", "no_communication"];
const TIME_FILTERS = [
  { label: "Qualquer tempo", h: 0 }, { label: "> 1 h", h: 1 }, { label: "> 6 h", h: 6 },
  { label: "> 10 h", h: 10 }, { label: "> 24 h", h: 24 },
];
const SCOPES: { value: Scope; label: string }[] = [
  { value: "real", label: "Piloto (real)" }, { value: "simulated", label: "Simulados" }, { value: "all", label: "Todos" },
];

// Sugestões minhas (fora do protótipo) ficam marcadas quando a URL tem ?sugestoes
const sug = (on: boolean) => (on ? " sug" : "");

export default function Dashboard({ initial, showSuggestions }: { initial: DashboardData; showSuggestions: boolean }) {
  const [data, setData] = useState(initial);
  const [scope, setScope] = useState<Scope>(initial.scope);
  const [region, setRegion] = useState("");
  const [types, setTypes] = useState<Status[]>(FAILURE_TYPES);
  const [minHours, setMinHours] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Operações manuais
  const [reportOpen, setReportOpen] = useState(false);
  const [reportMode, setReportMode] = useState<"existing" | "new">("existing");
  const [reportPreset, setReportPreset] = useState<string | null>(null);
  const [draft, setDraft] = useState<NewPointDraft>(emptyDraft());
  const [picking, setPicking] = useState(false);
  const [actionTarget, setActionTarget] = useState<{ point: Point; action: "resolve" | "delete" } | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const load = useCallback(async (s: Scope) => {
    try {
      const res = await fetch(`/api/dashboard?scope=${s}`, { cache: "no-store" });
      if (res.status === 401) { window.location.href = "/login"; return; }
      if (!res.ok) throw new Error(String(res.status));
      setData(await res.json()); setError(null);
    } catch { setError("Sem conexão com o servidor — exibindo últimos dados"); }
  }, []);

  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.set("scope", scope);
    window.history.replaceState(null, "", url);
    if (scope !== data.scope) load(scope);
    const t = setInterval(() => load(scope), POLL_MS);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, load]);

  const regions = useMemo(() => [...new Set(data.points.map((p) => p.district).filter(Boolean))].sort() as string[], [data.points]);

  const failing = useMemo(() => data.points.filter((p) =>
    p.status !== "ok" && p.status !== "unknown" && types.includes(p.status) &&
    (!region || p.district === region) && (p.hours_in_failure ?? 0) >= minHours), [data.points, types, region, minHours]);

  const mapPoints = useMemo(() => {
    const ok = data.points.filter((p) => (p.status === "ok" || p.status === "unknown") && (!region || p.district === region));
    return [...ok, ...failing];
  }, [data.points, failing, region]);

  const k = data.kpis;
  const showToast = (msg: string) => { setToast(msg); setTimeout(() => setToast(null), 4000); };
  const openReport = (mode: "existing" | "new", presetId: string | null = null) => {
    setReportMode(mode); setReportPreset(presetId); setDraft(emptyDraft()); setReportOpen(true);
  };
  const afterReport = async (id: string) => {
    setReportOpen(false); setPicking(false);
    // Pontos manuais são dados reais: se estiver vendo só simulados, mostra todos
    const next = reportMode === "new" && scope === "simulated" ? "all" : scope;
    if (next !== scope) setScope(next);
    await load(next); setSelectedId(id); showToast("Falha registrada.");
  };
  const toggleType = (t: Status) => setTypes((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t]));

  return (
    <div className="page">
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden>
            <i style={{ background: STATUS_COLOR.lamp_failure }} /><i style={{ background: STATUS_COLOR.flashing_yellow }} /><i style={{ background: STATUS_COLOR.ok }} />
          </span>
          <div>
            <h1>Monitoramento de Semáforos</h1>
            <p>Município de São Paulo · falhas críticas em tempo quase real</p>
          </div>
        </div>
        <div className={"scope" + sug(showSuggestions)} role="radiogroup" aria-label="Origem dos dados">
          {SCOPES.map((s) => (
            <button key={s.value} role="radio" aria-checked={scope === s.value}
              className={scope === s.value ? "active" : ""} onClick={() => { setScope(s.value); setSelectedId(null); }}>
              {s.label}
            </button>
          ))}
        </div>
        <div className="topbar-right">
          <span className="updated">{error ?? `Atualizado ${new Date(data.generated_at).toLocaleTimeString("pt-BR")}`}</span>
          <a href="/config" className={"link" + sug(showSuggestions)}>Critério de prioridade</a>
          <form action="/api/logout" method="post"><button className="link">Sair</button></form>
        </div>
      </header>

      {scope !== "real" && (
        <div className="sim-banner">
          {scope === "simulated" ? "Exibindo apenas DADOS SIMULADOS (demonstração)." : "Exibindo dados reais do piloto e dados simulados. Pontos reais têm anel roxo no mapa."}
        </div>
      )}

      <section className="grid-top">
        <div className="card map-card">
          <div className="card-title">Mapa Municipal</div>
          <div className="map-wrap">
            <MapView points={mapPoints} selectedId={selectedId} onSelect={setSelectedId} fitKey={`${data.scope}|${region}`}
              pickMode={picking}
              onPick={(lat, lon) => { setDraft((d) => ({ ...d, lat, lon })); setPicking(false); setReportOpen(true); }}
              pickPoint={reportOpen || picking ? (draft.lat != null ? { lat: draft.lat, lon: draft.lon! } : null) : null} />
            {picking && (
              <div className="pick-banner">
                Clique no mapa para marcar o local do semáforo
                <button className="link" onClick={() => { setPicking(false); setReportOpen(true); }}>Cancelar</button>
              </div>
            )}
          </div>
          <div className="legend">
            {(["dark", "flashing_yellow", "lamp_failure", "monitoring_fault", "no_communication", "ok"] as Status[]).map((s) => (
              <span key={s}><i style={{ background: STATUS_COLOR[s] }} />{STATUS_LABEL[s]}</span>
            ))}
          </div>
        </div>

        <div className="card list-card">
          <div className="card-title">Pontos de Falha <span className="count">{failing.length}</span>
            <span className={"hint" + sug(showSuggestions)}>ordenados por prioridade</span></div>
          <button className="report-btn" onClick={() => openReport("existing")}>+ Reportar falha manualmente</button>
          <div className={"filters" + sug(showSuggestions)}>
            <select value={region} onChange={(e) => setRegion(e.target.value)} aria-label="Região">
              <option value="">Todas as regiões</option>
              {regions.map((r) => <option key={r}>{r}</option>)}
            </select>
            <select value={minHours} onChange={(e) => setMinHours(Number(e.target.value))} aria-label="Tempo em falha">
              {TIME_FILTERS.map((t) => <option key={t.h} value={t.h}>{t.label}</option>)}
            </select>
            <div className="chips">
              {FAILURE_TYPES.map((t) => (
                <button key={t} className={"chip" + (types.includes(t) ? " on" : "")} onClick={() => toggleType(t)}
                  style={{ ["--c" as string]: STATUS_COLOR[t] }}>{STATUS_LABEL[t]}</button>
              ))}
            </div>
          </div>
          <ol className="fail-list">
            {failing.length === 0 && <li className="empty">Nenhum ponto em falha com estes filtros. 🎉</li>}
            {failing.map((p, i) => <FailureItem key={p.intersection_id} p={p} rank={i + 1} selected={p.intersection_id === selectedId}
              onClick={() => setSelectedId(p.intersection_id)} showSuggestions={showSuggestions}
              onResolve={() => setActionTarget({ point: p, action: "resolve" })}
              onDelete={() => setActionTarget({ point: p, action: "delete" })} />)}
          </ol>
        </div>
      </section>

      <section className="grid-kpis">
        <div className="card kpi">
          <div className="kpi-title">Número de Pontos Críticos</div>
          <div className="kpi-value" style={{ color: k.critical_points ? STATUS_COLOR.lamp_failure : undefined }}>{k.critical_points}</div>
          <ul className="kpi-sub">
            <li><span>Nº Ruas</span><b>{k.critical_by_location.rua}</b></li>
            <li><span>Nº Avenidas</span><b>{k.critical_by_location.avenida}</b></li>
            <li><span>Nº Cruzamentos</span><b>{k.critical_by_location.cruzamento}</b></li>
          </ul>
          <div className="kpi-foot">de {k.points_total} pontos monitorados</div>
        </div>

        <div className="card kpi">
          <div className="kpi-title">Tempo Médio de Espera p/ Manutenção</div>
          <div className="kpi-value">{fmtDuration(k.avg_wait_open_s)}</div>
          <ul className="kpi-sub">
            <li><span>Maior tempo</span><b>{fmtDuration(k.max_wait_open_s)}</b></li>
            <li className="kpi-sub-head"><span>3 maiores tempos</span></li>
            {k.top3_waits.length === 0 && <li className="muted"><span>—</span></li>}
            {k.top3_waits.map((t, i) => (
              <li key={i}><span className="ellipsis" title={t.name}>{t.name}</span><b>{fmtDuration(t.wait_s)}</b></li>
            ))}
          </ul>
          <div className={"kpi-foot" + sug(showSuggestions)}>Reparo médio (30 dias): {fmtDuration(k.avg_resolution_30d_s)} · {k.resolved_30d} casos</div>
        </div>

        <div className="card kpi">
          <div className="kpi-title">Casos Abertos e Não Fechados há &gt; 10h</div>
          <div className="kpi-value" style={{ color: k.open_cases_over_10h ? STATUS_COLOR.lamp_failure : STATUS_COLOR.ok }}>{k.open_cases_over_10h}</div>
          <div className="kpi-foot">de {k.open_cases} casos abertos</div>
        </div>

        <div className={"card kpi" + sug(showSuggestions)}>
          <div className="kpi-title">Saúde do Monitoramento</div>
          <ul className="kpi-sub big">
            <li><span><i className="dot" style={{ background: STATUS_COLOR.no_communication }} />Sem comunicação</span><b>{k.no_communication}</b></li>
            <li><span><i className="dot" style={{ background: STATUS_COLOR.monitoring_fault }} />Falha no sensor</span><b>{k.monitoring_fault}</b></li>
            <li><span><i className="dot" style={{ background: STATUS_COLOR.ok }} />Funcionando</span><b>{k.points_ok}</b></li>
          </ul>
          <div className="kpi-foot">Sem comunicação ≠ semáforo OK: status desconhecido</div>
        </div>
      </section>

      {reportOpen && (
        <ReportModal points={data.points} regions={regions} mode={reportMode} onModeChange={setReportMode}
          draft={draft} onDraftChange={setDraft} presetPointId={reportPreset}
          onPickOnMap={() => { setReportOpen(false); setPicking(true); window.scrollTo({ top: 0, behavior: "smooth" }); }}
          onClose={() => { setReportOpen(false); setPicking(false); }} onDone={afterReport} />
      )}
      {actionTarget && (
        <ResolveModal point={actionTarget.point} action={actionTarget.action} onClose={() => setActionTarget(null)}
          onDone={async () => {
            const msg = actionTarget.action === "delete" ? "Ponto excluído." : "Ponto marcado como resolvido.";
            setActionTarget(null); setSelectedId(null); await load(scope); showToast(msg);
          }} />
      )}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

function FailureItem({ p, rank, selected, onClick, showSuggestions, onResolve, onDelete }:
  { p: Point; rank: number; selected: boolean; onClick: () => void; showSuggestions: boolean;
    onResolve: () => void; onDelete: () => void }) {
  const details = p.heads.filter((h) => !["ok", "unknown"].includes(h.effective_status))
    .map((h) => failureDetail(h.effective_status, h.failed_lamps));
  return (
    <li className={"fail-item" + (selected ? " selected" : "")} onClick={onClick}>
      <span className={"rank" + sug(showSuggestions)} title="Nota de prioridade (0–100)">
        <small>#{rank}</small>{p.priority_score?.toFixed(0) ?? "–"}
      </span>
      <span className="status-icon" style={{ background: STATUS_COLOR[p.status] }} aria-hidden />
      <div className="fail-body">
        <div className="fail-name">{p.name}{p.is_simulated && <span className="sim-tag">simulado</span>}
          {p.source === "manual" && <span className="manual-tag">manual</span>}</div>
        <div className="fail-meta">
          <span style={{ color: STATUS_COLOR[p.status] }}>{[...new Set(details)].join(" · ") || STATUS_LABEL[p.status]}</span>
          {p.district && <span>· {p.district}</span>}
          <span>· {LOCATION_LABEL[p.location_type]}</span>
        </div>
        <div className="fail-meta">
          <span>Tempo em espera: <b>{fmtHours(p.hours_in_failure)}</b></span>
          <a href={p.maps_url} target="_blank" rel="noopener" onClick={(e) => e.stopPropagation()}>Link do Maps ↗</a>
        </div>
        <div className="item-actions" onClick={(e) => e.stopPropagation()}>
          <button className="mini" onClick={onResolve}>✓ Marcar como resolvido</button>
          {p.source === "manual" && <button className="mini danger-text" onClick={onDelete}>Excluir ponto</button>}
        </div>
      </div>
    </li>
  );
}
