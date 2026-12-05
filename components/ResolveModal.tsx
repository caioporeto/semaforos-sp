"use client";

import { useState } from "react";
import type { Point } from "@/lib/dashboard";
import { STATUS_LABEL } from "@/lib/format";

type Props = { point: Point; action: "resolve" | "delete"; onClose: () => void; onDone: () => void };

export default function ResolveModal({ point, action, onClose, onDone }: Props) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isDelete = action === "delete";

  async function confirm() {
    setBusy(true); setError(null);
    const res = isDelete
      ? await fetch(`/api/manual/points/${point.intersection_id}`, { method: "DELETE" })
      : await fetch("/api/manual/resolve", { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ intersection_id: point.intersection_id, note: note || undefined }) });
    const json = await res.json().catch(() => null);
    setBusy(false);
    if (!res.ok) return setError(json?.error?.message ?? `Erro ${res.status}`);
    onDone();
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal small" role="dialog" aria-modal="true" aria-labelledby="resolve-title" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2 id="resolve-title">{isDelete ? "Excluir ponto manual" : "Marcar como resolvido"}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Fechar">×</button>
        </div>
        <p><b>{point.name}</b><br /><span className="muted">Status atual: {STATUS_LABEL[point.status]}</span></p>
        {isDelete ? (
          <p className="warn">O ponto e todo o seu histórico serão apagados. Isso não pode ser desfeito.</p>
        ) : (
          <>
            <p className="muted small-text">
              Fecha o caso aberto e volta o ponto para "Funcionando".
              {point.source === "sensor" && " Se o sensor continuar reportando falha, o ponto volta a aparecer na próxima leitura."}
              {point.status === "no_communication" && " Atenção: o ponto continuará \"Sem comunicação\" até a controladora voltar a enviar dados."}
            </p>
            <label className="field"><span>Observação</span>
              <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={500}
                placeholder="Ex.: equipe trocou o módulo de LED às 14h" />
            </label>
          </>
        )}
        {error && <p className="error">{error}</p>}
        <div className="modal-actions">
          <button className="secondary" onClick={onClose}>Cancelar</button>
          <button className={isDelete ? "danger" : "primary"} onClick={confirm} disabled={busy}>
            {busy ? "Salvando…" : isDelete ? "Excluir ponto" : "Marcar como resolvido"}
          </button>
        </div>
      </div>
    </div>
  );
}
