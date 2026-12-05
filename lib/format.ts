import type { Status } from "@/lib/dashboard";

export const STATUS_LABEL: Record<Status, string> = {
  dark: "Apagado",
  flashing_yellow: "Amarelo piscante",
  lamp_failure: "LED queimado",
  monitoring_fault: "Falha no sensor",
  no_communication: "Sem comunicação",
  unknown: "Desconhecido",
  ok: "Funcionando",
};

export const STATUS_COLOR: Record<Status, string> = {
  dark: "#1f1b2e",
  flashing_yellow: "#f2a900",
  lamp_failure: "#d64545",
  monitoring_fault: "#4a78c2",
  no_communication: "#8a8f98",
  unknown: "#b9bec6",
  ok: "#2f9e6b",
};

export const LAMP_LABEL: Record<string, string> = { red: "vermelho", yellow: "amarelo", green: "verde" };

export const LOCATION_LABEL = { rua: "Rua", avenida: "Avenida", cruzamento: "Cruzamento" } as const;

export function fmtDuration(seconds: number | null | undefined): string {
  if (seconds == null || !isFinite(seconds)) return "—";
  const m = Math.max(0, Math.round(seconds / 60));
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), min = m % 60;
  if (d > 0) return `${d}d ${h}h`;
  return `${h}h ${String(min).padStart(2, "0")}min`;
}

export function fmtHours(hours: number | null | undefined): string {
  return hours == null ? "—" : fmtDuration(hours * 3600);
}

export function failureDetail(status: Status, failedLamps: string[]): string {
  if (status === "lamp_failure" && failedLamps.length)
    return `LED ${failedLamps.map((l) => LAMP_LABEL[l] ?? l).join(", ")} queimado`;
  return STATUS_LABEL[status];
}
