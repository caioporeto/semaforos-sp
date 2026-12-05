"use client";

import { useEffect, useRef } from "react";
import { Map as MLMap, Marker, NavigationControl, Popup, setWorkerUrl, type GeoJSONSource } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { FeatureCollection } from "geojson";
import type { Point } from "@/lib/dashboard";
import { STATUS_COLOR, STATUS_LABEL, failureDetail, fmtHours } from "@/lib/format";

// Mapa base gratuito e sem chave (OpenFreeMap / dados OpenStreetMap)
const STYLE_URL = "https://tiles.openfreemap.org/styles/positron";
const SP_CENTER: [number, number] = [-46.6333, -23.5505];
setWorkerUrl("/maplibre/maplibre-gl-worker.mjs"); // copiado por scripts/copy-maplibre-worker.mjs

// Fallback se o mapa base não carregar (ex.: internet ruim): pontos continuam visíveis
const FALLBACK_STYLE = {
  version: 8 as const, sources: {},
  layers: [{ id: "bg", type: "background" as const, paint: { "background-color": "#e9ecf1" } }],
};

type Props = {
  points: Point[]; selectedId: string | null; onSelect: (id: string) => void; fitKey: string;
  // Modo "marcar no mapa" (reportar falha em ponto novo)
  pickMode?: boolean; onPick?: (lat: number, lon: number) => void; pickPoint?: { lat: number; lon: number } | null;
};

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function popupHtml(p: Point) {
  const failingHeads = p.heads.filter((h) => !["ok", "unknown"].includes(h.effective_status));
  const lastKnown = p.status === "no_communication"
    ? p.heads.map((h) => `${h.code}: último estado ${STATUS_LABEL[h.last_known_status ?? "unknown"]}`).join("<br>") : "";
  return `<div class="popup">
    <strong>${escapeHtml(p.name)}</strong>${p.is_simulated ? ' <span class="sim-tag">simulado</span>' : ""}${p.source === "manual" ? ' <span class="manual-tag">manual</span>' : ""}
    <div class="popup-status" style="color:${STATUS_COLOR[p.status]}">● ${STATUS_LABEL[p.status]}</div>
    ${failingHeads.map((h) => `<div>${escapeHtml(h.code)}: ${failureDetail(h.effective_status, h.failed_lamps)}</div>`).join("")}
    ${lastKnown ? `<div class="muted">${lastKnown}</div>` : ""}
    ${p.failure_since ? `<div>Tempo em espera: <b>${fmtHours(p.hours_in_failure)}</b></div>` : ""}
    ${p.priority_score != null ? `<div>Prioridade: <b>${p.priority_score.toFixed(0)}</b>/100</div>` : ""}
    <a href="${p.maps_url}" target="_blank" rel="noopener">Abrir no Google Maps ↗</a>
  </div>`;
}

export default function MapView({ points, selectedId, onSelect, fitKey, pickMode = false, onPick, pickPoint = null }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<MLMap | null>(null);
  const popup = useRef<Popup | null>(null);
  const pointsRef = useRef(points);
  pointsRef.current = points;
  const pickRef = useRef({ pickMode, onPick });
  pickRef.current = { pickMode, onPick };
  const pickMarker = useRef<Marker | null>(null);

  useEffect(() => {
    if (!container.current) return;
    const m = new MLMap({ container: container.current, style: STYLE_URL, center: SP_CENTER, zoom: 10.3, attributionControl: { compact: true } });
    map.current = m;
    m.addControl(new NavigationControl({ showCompass: false }), "top-right");
    popup.current = new Popup({ closeButton: true, maxWidth: "280px", offset: 10 });

    let usedFallback = false;
    m.on("error", (e) => {
      const msg = String(e?.error?.message ?? "");
      if (!usedFallback && !m.isStyleLoaded() && /fetch|style/i.test(msg)) {
        usedFallback = true;
        m.setStyle(FALLBACK_STYLE);
      }
    });
    // "style.load" dispara no estilo inicial e em setStyle → recria fonte e camadas
    m.on("style.load", () => {
      if (m.getSource("points")) return;
      m.addSource("points", { type: "geojson", data: toGeoJSON(pointsRef.current) });
      // Pontos OK: discretos
      m.addLayer({ id: "ok", type: "circle", source: "points", filter: ["==", ["get", "status"], "ok"],
        paint: { "circle-radius": 4, "circle-color": STATUS_COLOR.ok, "circle-opacity": 0.55,
                 "circle-stroke-width": 1, "circle-stroke-color": "#fff" } });
      // Pontos com problema: tamanho cresce com a prioridade
      m.addLayer({ id: "problems", type: "circle", source: "points", filter: ["!=", ["get", "status"], "ok"],
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["coalesce", ["get", "priority"], 0], 0, 6, 100, 13],
          "circle-color": ["get", "color"],
          "circle-stroke-width": ["case", ["get", "simulated"], 1.5, 2.5],
          "circle-stroke-color": ["case", ["get", "selected"], "#111", "#fff"],
        } });
      // Anel roxo = dado real do piloto
      m.addLayer({ id: "real-ring", type: "circle", source: "points", filter: ["!", ["get", "simulated"]],
        paint: { "circle-radius": 17, "circle-opacity": 0, "circle-stroke-width": 2, "circle-stroke-color": "#3b2db3" } });
    });
    m.on("click", (e) => {
      if (pickRef.current.pickMode) pickRef.current.onPick?.(e.lngLat.lat, e.lngLat.lng);
    });
    for (const layer of ["ok", "problems"]) {
      m.on("click", layer, (e) => {
        if (pickRef.current.pickMode) return;
        const id = e.features?.[0]?.properties?.id; if (id) onSelect(String(id));
      });
      m.on("mouseenter", layer, () => { if (!pickRef.current.pickMode) m.getCanvas().style.cursor = "pointer"; });
      m.on("mouseleave", layer, () => (m.getCanvas().style.cursor = pickRef.current.pickMode ? "crosshair" : ""));
    }
    return () => { m.remove(); map.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Atualiza dados sem recriar o mapa (polling)
  useEffect(() => {
    const src = map.current?.getSource("points") as GeoJSONSource | undefined;
    src?.setData(toGeoJSON(points, selectedId));
  }, [points, selectedId]);

  // Modo de marcação: cursor em cruz e marcador temporário
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    m.getCanvas().style.cursor = pickMode ? "crosshair" : "";
    if (pickMode) popup.current?.remove();
  }, [pickMode]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (!pickPoint) { pickMarker.current?.remove(); pickMarker.current = null; return; }
    if (!pickMarker.current) pickMarker.current = new Marker({ color: "#3b2db3" });
    pickMarker.current.setLngLat([pickPoint.lon, pickPoint.lat]).addTo(m);
  }, [pickPoint]);

  // Enquadra os pontos ao abrir e ao trocar a origem dos dados (piloto / simulados / todos)
  useEffect(() => {
    const m = map.current;
    if (!m || points.length === 0) return;
    const fit = () => {
      const lons = points.map((p) => p.lon), lats = points.map((p) => p.lat);
      m.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]],
        { padding: 50, maxZoom: 15, animate: false });
    };
    if (m.loaded()) fit(); else m.once("load", fit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey]);

  // Seleção a partir da lista → voa até o ponto e abre o popup
  useEffect(() => {
    const m = map.current;
    const p = points.find((x) => x.intersection_id === selectedId);
    if (!m || !p) { popup.current?.remove(); return; }
    m.flyTo({ center: [p.lon, p.lat], zoom: Math.max(m.getZoom(), 14), speed: 1.4 });
    popup.current?.setLngLat([p.lon, p.lat]).setHTML(popupHtml(p)).addTo(m);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  return <div ref={container} className="map" aria-label="Mapa de São Paulo com os pontos semafóricos" />;
}

function toGeoJSON(points: Point[], selectedId: string | null = null): FeatureCollection {
  return {
    type: "FeatureCollection",
    // ordem: OK embaixo, maiores prioridades por cima
    features: [...points].sort((a, b) => (a.priority_score ?? -1) - (b.priority_score ?? -1)).map((p) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [p.lon, p.lat] },
      properties: { id: p.intersection_id, status: p.status, color: STATUS_COLOR[p.status],
        priority: p.priority_score, simulated: p.is_simulated, selected: p.intersection_id === selectedId },
    })),
  };
}
