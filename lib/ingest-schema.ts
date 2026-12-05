import { z } from "zod";

// Contrato de ingestão v1 (documentado em docs/contrato-ingestao.md).
// A validação rigorosa acontece aqui; regras de negócio ficam no banco (ingest_batch).

const lamp = z.object({
  state: z.enum(["ok", "burnt", "unknown"]),
  current_ma: z.number().min(0).max(5000).optional(),
}).strict();

export const eventSchema = z.object({
  event_id: z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/, "event_id: 1–64 caracteres [A-Za-z0-9_.:-]"),
  head: z.string().regex(/^[A-Za-z0-9_-]{1,20}$/),
  ts: z.iso.datetime({ offset: true }),
  clock_synced: z.boolean().optional(),
  mode: z.enum(["normal", "flashing_yellow", "off"]),
  lamps: z.object({ red: lamp.optional(), yellow: lamp.optional(), green: lamp.optional() }).strict(),
  node_ok: z.boolean().optional(),
  node_error: z.string().max(120).optional(),
}).strict();

export const heartbeatSchema = z.object({
  ts: z.iso.datetime({ offset: true }),
  uptime_s: z.number().int().min(0).optional(),
  rssi_dbm: z.number().int().min(-127).max(0).optional(),
  fw: z.string().max(40).optional(),
  free_heap: z.number().int().min(0).optional(),
  buffered: z.number().int().min(0).optional(),
  nodes_online: z.number().int().min(0).optional(),
}).strict();

export const batchSchema = z.object({
  v: z.literal(1),
  controller: z.string().regex(/^[A-Za-z0-9_-]{3,40}$/),
  sent_at: z.iso.datetime({ offset: true }).optional(),
  events: z.array(eventSchema).max(500).default([]),
  heartbeat: heartbeatSchema.optional(),
}).strict().refine((b) => b.events.length > 0 || b.heartbeat, {
  message: "Envie ao menos um evento ou um heartbeat",
});

export type Batch = z.infer<typeof batchSchema>;
export const MAX_BODY_BYTES = 256 * 1024;
