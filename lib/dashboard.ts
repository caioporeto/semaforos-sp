import { query } from "@/lib/db";

export type Scope = "real" | "simulated" | "all";
export const parseScope = (s: string | null): Scope => (s === "simulated" || s === "all" ? s : "real");

export type Status = "ok" | "flashing_yellow" | "lamp_failure" | "dark" | "monitoring_fault" | "no_communication" | "unknown";

export type HeadInfo = {
  id: string; code: string; effective_status: Status; last_known_status: Status | null; failed_lamps: string[];
};

export type Point = {
  intersection_id: string; code: string; name: string; address: string | null; district: string | null;
  location_type: "rua" | "avenida" | "cruzamento"; road_hierarchy: string; traffic_level: number;
  lat: number; lon: number; maps_url: string; status: Status; heads_total: number; heads_failing: number;
  red_lamp_failed: boolean | null; comm_lost: boolean | null; last_seen_at: string | null;
  failure_since: string | null; hours_in_failure: number | null; priority_score: number | null;
  hospitals_nearby: number; schools_nearby: number; is_simulated: boolean; source: "sensor" | "manual";
  heads: HeadInfo[];
};

export type Kpis = {
  points_total: number; points_ok: number; critical_points: number;
  critical_by_location: { rua: number; avenida: number; cruzamento: number };
  critical_by_type: { flashing_yellow: number; lamp_failure: number; dark: number };
  no_communication: number; monitoring_fault: number; open_cases: number; open_cases_over_10h: number;
  avg_wait_open_s: number | null; max_wait_open_s: number | null;
  top3_waits: { name: string; type: string; opened_at: string; wait_s: number }[];
  avg_resolution_30d_s: number | null; resolved_30d: number;
};

export type DashboardData = { scope: Scope; generated_at: string; kpis: Kpis; points: Point[] };

export async function getDashboardData(scope: Scope): Promise<DashboardData> {
  const filter = scope === "all" ? "true" : `is_simulated = ${scope === "simulated"}`;
  const [[{ kpis }], points, heads] = await Promise.all([
    query<{ kpis: Kpis }>("select dashboard_kpis($1) as kpis", [scope]),
    query<Omit<Point, "heads">>(`select intersection_id, code, name, address, district, location_type, road_hierarchy,
        traffic_level, lat, lon, maps_url, status, heads_total, heads_failing, red_lamp_failed, comm_lost,
        last_seen_at, failure_since, hours_in_failure::float8 as hours_in_failure,
        priority_score::float8 as priority_score, hospitals_nearby::int, schools_nearby::int, is_simulated, source
      from v_intersection_status where ${filter}
      order by priority_score desc nulls last, name`),
    query<HeadInfo & { intersection_id: string }>(`select intersection_id, signal_head_id as id, head_code as code, effective_status,
        last_known_status, failed_lamps::text[] as failed_lamps from v_head_status where ${filter} order by head_code`),
  ]);
  const byPoint = new Map<string, HeadInfo[]>();
  for (const h of heads) {
    const { intersection_id, ...rest } = h;
    byPoint.set(intersection_id, [...(byPoint.get(intersection_id) ?? []), rest]);
  }
  return {
    scope, generated_at: new Date().toISOString(), kpis,
    points: points.map((p) => ({ ...p, heads: byPoint.get(p.intersection_id) ?? [] })),
  };
}

export type Weights = {
  w_time: number; w_type: number; w_road: number; w_traffic: number; w_poi: number;
  time_cap_hours: number; poi_radius_m: number;
  type_scores: Record<string, number>; road_scores: Record<string, number>; poi_scores: Record<string, number>;
  updated_at: string;
};

export async function getWeights(): Promise<Weights> {
  const [w] = await query<Weights>(`select w_time::float8 w_time, w_type::float8 w_type, w_road::float8 w_road,
    w_traffic::float8 w_traffic, w_poi::float8 w_poi, time_cap_hours::float8 time_cap_hours,
    poi_radius_m::float8 poi_radius_m, type_scores, road_scores, poi_scores, updated_at from priority_weights where id = 1`);
  return w;
}
