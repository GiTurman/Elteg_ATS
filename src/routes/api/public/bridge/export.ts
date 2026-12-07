import { createFileRoute } from "@tanstack/react-router";

import { safeEqual } from "@/lib/telephony";

// GET /api/public/bridge/export?since=ISO&after_id=UUID&limit=500  (ძველი აპი → Hub)
// სათაური: x-bridge-token (გარემოს ცვლადი BRIDGE_TOKEN). აბრუნებს call_logs-ს (updated_at, id) თანმიმდევრობით.
// matched_client_id ითარგმნება Hub-ის service_objects.id-ზე (clients.hub_object_id) — მხოლოდ წაკითხვაა, არაფერს ცვლის.

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export const Route = createFileRoute("/api/public/bridge/export")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const expected = process.env["BRIDGE_TOKEN"] ?? "";
        const provided = request.headers.get("x-bridge-token") ?? "";
        if (!expected || !provided || !safeEqual(provided, expected)) {
          return json({ ok: false, error: "unauthorized" }, 401);
        }
        const url = new URL(request.url);
        const sinceRaw = url.searchParams.get("since") ?? "";
        const afterId = url.searchParams.get("after_id") ?? "";
        const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 500, 1), 1000);
        const since = sinceRaw && !Number.isNaN(Date.parse(sinceRaw)) ? new Date(sinceRaw).toISOString() : null;
        if (afterId && !/^[0-9a-f-]{36}$/i.test(afterId)) {
          return json({ ok: false, error: "invalid_after_id" }, 400);
        }

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const db = supabaseAdmin as unknown as Db;
        try {
          let q = db.from("call_logs").select("*").order("updated_at", { ascending: true }).order("id", { ascending: true }).limit(limit);
          if (since && afterId) {
            q = q.or(`updated_at.gt.${since},and(updated_at.eq.${since},id.gt.${afterId})`);
          } else if (since) {
            q = q.gte("updated_at", since);
          }
          const { data: rows, error } = await q;
          if (error) throw error;
          const list = rows ?? [];
          const clientIds = [...new Set(list.map((r: { matched_client_id: string | null }) => r.matched_client_id).filter(Boolean))];
          const hubByClient = new Map<string, string>();
          if (clientIds.length) {
            const { data: cl } = await db.from("clients").select("id, hub_object_id").in("id", clientIds);
            for (const c of cl ?? []) if (c.hub_object_id) hubByClient.set(c.id, c.hub_object_id);
          }
          const calls = list.map((r: Record<string, unknown>) => ({
            old_call_id: r["id"],
            external_call_id: r["external_call_id"],
            direction: r["direction"],
            caller_number: r["caller_number"],
            caller_number_norm: r["caller_number_norm"],
            called_number: r["called_number"],
            queue_name: r["queue_name"],
            agent_extension: r["agent_extension"],
            status: r["status"],
            started_at: r["started_at"],
            answered_at: r["answered_at"],
            ended_at: r["ended_at"],
            wait_seconds: r["wait_seconds"],
            talk_seconds: r["talk_seconds"],
            recording_url: r["recording_url"],
            callback_status: r["callback_status"],
            callback_at: r["callback_at"],
            notes: r["notes"],
            updated_at: r["updated_at"],
            hub_object_id: r["matched_client_id"] ? (hubByClient.get(r["matched_client_id"] as string) ?? null) : null,
          }));
          const last = list[list.length - 1] as { updated_at: string; id: string } | undefined;
          return json({
            ok: true,
            calls,
            has_more: list.length === limit,
            next: last ? { since: last.updated_at, after_id: last.id } : null,
          });
        } catch (e) {
          console.error("[bridge/export] failed", e);
          return json({ ok: false, error: "server_error", detail: String((e as Error)?.message ?? e) }, 500);
        }
      },
    },
  },
});
