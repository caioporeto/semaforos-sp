"use client";

import { useMemo, useState } from "react";
import type { Point, Status } from "@/lib/dashboard";
import { LAMP_LABEL, STATUS_COLOR, STATUS_LABEL } from "@/lib/format";

type FailureType = "flashing_yellow" | "lamp_failure" | "dark" | "monitoring_fault";
const FAILURES: FailureType[] = ["flashing_yellow", "lamp_failure", "dark", "monitoring_fault"];
const LAMPS = ["red", "yellow", "green"] as const;

export type NewPointDraft = {
  name: string; address: string; district: string; lat: number | null; lon: number | null;
  location_type: "rua" | "avenida" | "cruzamento";
  road_hierarchy: "transito_rapido" | "arterial" | "coletora" | "local"; bus_lines: number;
};
export const emptyDraft = (): NewPointDraft => ({
  name: "", address: "", district: "", lat: null, lon: null,
  location_type: "cruzamento", road_hierarchy: "arterial", bus_lines: 0,
});

type Props = {
  points: Point[];
  regions: string[];
  mode: "existing" | "new";
  onModeChange: (m: "existing" | "new") => void;
  draft: NewPointDraft;
  onDraftChange: (d: NewPointDraft) => void;
  presetPointId?: string | null;
  onPickOnMap: () => void;
  onClose: () => void;
  onDone: (intersectionId: string) => void;
};

export default function ReportModal(props: Props) {
  const { points, regions, mode, draft } = props;
  const [pointId, setPointId] = useState<string>(props.presetPointId ?? "");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<FailureType>("lamp_failure");
  const [lamps, setLamps] = useState<string[]>(["red"]);
  const [headIds, setHeadIds] = useState<string[] | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return points.filter((p) => !q || p.name.toLowerCase().includes(q) || (p.address ?? "").toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name)).slice(0, 200);
  }, [points, search]);
  const selected = points.find((p) => p.intersection_id === pointId);

  async function submit() {
    setError(null);
    if (status === "lamp_failure" && lamps.length === 0) return setError("Marque qual LED está queimado.");
    let body: Record<string, unknown> = { status, failed_lamps: status === "lamp_failure" ? lamps : [], note: note || undefined };
    if (mode === "existing") {
      if (!pointId) return setError("Escolha o ponto.");
      body = { ...body, intersection_id: pointId, head_ids: headIds && headIds.length ? headIds : undefined };
    } else {
      if (draft.name.trim().length < 3) return setError("Dê um nome ao ponto (ex.: Av. X × R. Y).");
      if (draft.lat == null || draft.lon == null) return setError("Marque o local no mapa.");
      body = { ...body, new_point: { ...draft, address: draft.address || undefined, district: draft.district || undefined } };
    }
    setBusy(true);
    const res = await fetch("/api/manual/report", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const json = await res.json().catch(() => null);
    setBusy(false);
    if (!res.ok) return setError(json?.error?.message ?? `Erro ${res.status}`);
    props.onDone(json.intersection_id);
  }

  const set = (patch: Partial<NewPointDraft>) => props.onDraftChange({ ...draft, ...patch });

  return (
    <div className="modal-backdrop" onClick={props.onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="report-title" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 id="report-title">Reportar falha manualmente</h2>
          <button className="icon-btn" onClick={props.onClose} aria-label="Fechar">×</button>
        </div>

        <div className="seg" role="tablist">
          <button role="tab" aria-selected={mode === "existing"} className={mode === "existing" ? "active" : ""} onClick={() => props.onModeChange("existing")}>Ponto existente</button>
          <button role="tab" aria-selected={mode === "new"} className={mode === "new" ? "active" : ""} onClick={() => props.onModeChange("new")}>Novo ponto</button>
        </div>

        {mode === "existing" ? (
          <div className="field-group">
            <label className="field"><span>Buscar ponto</span>
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Nome da rua ou avenida" />
            </label>
            <label className="field"><span>Ponto</span>
              <select value={pointId} onChange={(e) => { setPointId(e.target.value); setHeadIds(null); }} size={Math.min(6, Math.max(3, filtered.length))}>
                {filtered.map((p) => (
                  <option key={p.intersection_id} value={p.intersection_id}>
                    {p.name}{p.is_simulated ? " (simulado)" : ""} — {STATUS_LABEL[p.status]}
                  </option>
                ))}
              </select>
            </label>
            {selected && selected.heads.length > 1 && (
              <fieldset className="field"><legend>Focos afetados</legend>
                <div className="checks">
                  {selected.heads.map((h) => (
                    <label key={h.id}><input type="checkbox" checked={headIds ? headIds.includes(h.id) : true}
                      onChange={(e) => {
                        const all = selected.heads.map((x) => x.id);
                        const cur = headIds ?? all;
                        setHeadIds(e.target.checked ? [...cur, h.id] : cur.filter((x) => x !== h.id));
                      }} /> {h.code}</label>
                  ))}
                </div>
              </fieldset>
            )}
          </div>
        ) : (
          <div className="field-group">
            <label className="field"><span>Nome do ponto *</span>
              <input value={draft.name} onChange={(e) => set({ name: e.target.value })} placeholder="Ex.: Av. Rebouças × R. Oscar Freire" />
            </label>
            <label className="field"><span>Endereço / referência</span>
              <input value={draft.address} onChange={(e) => set({ address: e.target.value })} placeholder="Opcional" />
            </label>
            <div className="field"><span>Local no mapa *</span>
              <div className="pick-row">
                <span className={draft.lat != null ? "coords" : "muted"}>
                  {draft.lat != null ? `${draft.lat.toFixed(5)}, ${draft.lon!.toFixed(5)}` : "Nenhum local marcado"}
                </span>
                <button className="secondary" onClick={props.onPickOnMap}>{draft.lat != null ? "Ajustar no mapa" : "Marcar no mapa"}</button>
              </div>
            </div>
            <div className="field-row">
              <label className="field"><span>Região</span>
                <input list="regions" value={draft.district} onChange={(e) => set({ district: e.target.value })} placeholder="Ex.: Oeste" />
                <datalist id="regions">{regions.map((r) => <option key={r} value={r} />)}</datalist>
              </label>
              <label className="field"><span>Tipo de local</span>
                <select value={draft.location_type} onChange={(e) => set({ location_type: e.target.value as NewPointDraft["location_type"] })}>
                  <option value="cruzamento">Cruzamento</option><option value="avenida">Avenida</option><option value="rua">Rua</option>
                </select>
              </label>
            </div>
            <div className="field-row">
              <label className="field"><span>Classificação viária (CET)</span>
                <select value={draft.road_hierarchy} onChange={(e) => set({ road_hierarchy: e.target.value as NewPointDraft["road_hierarchy"] })}>
                  <option value="transito_rapido">Trânsito rápido</option><option value="arterial">Arterial</option>
                  <option value="coletora">Coletora</option><option value="local">Local</option>
                </select>
              </label>
              <label className="field"><span>Linhas de ônibus no cruzamento</span>
                <input type="number" min={0} max={500} step={1} value={draft.bus_lines}
                  onChange={(e) => set({ bus_lines: Math.max(0, Math.min(500, Math.round(Number(e.target.value) || 0))) })} />
              </label>
            </div>
          </div>
        )}

        <fieldset className="field"><legend>Tipo de falha *</legend>
          <div className="radio-cards">
            {FAILURES.map((f) => (
              <label key={f} className={status === f ? "on" : ""} style={{ ["--c" as string]: STATUS_COLOR[f as Status] }}>
                <input type="radio" name="status" checked={status === f} onChange={() => setStatus(f)} />
                <i /> {STATUS_LABEL[f as Status]}
              </label>
            ))}
          </div>
          {status === "lamp_failure" && (
            <div className="checks lamps">
              {LAMPS.map((l) => (
                <label key={l}><input type="checkbox" checked={lamps.includes(l)}
                  onChange={(e) => setLamps(e.target.checked ? [...lamps, l] : lamps.filter((x) => x !== l))} /> LED {LAMP_LABEL[l]}</label>
              ))}
            </div>
          )}
        </fieldset>

        <label className="field"><span>Observação</span>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={500}
            placeholder="Quem informou, o que foi visto… (fica registrado no histórico)" />
        </label>

        {error && <p className="error">{error}</p>}
        <div className="modal-actions">
          <button className="secondary" onClick={props.onClose}>Cancelar</button>
          <button className="primary" onClick={submit} disabled={busy}>{busy ? "Salvando…" : "Reportar falha"}</button>
        </div>
      </div>
    </div>
  );
}
