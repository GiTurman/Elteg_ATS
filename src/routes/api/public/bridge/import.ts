import { createFileRoute } from "@tanstack/react-router";

import { chunk, groupByKeys, normName, parsePackageCalls, pickPackageId } from "@/lib/bridge";
import { safeEqual } from "@/lib/telephony";

// POST /api/public/bridge/import  (Hub → ძველი აპი, ყოველ 15 წუთში)
// სათაური: x-bridge-token (გარემოს ცვლადი BRIDGE_TOKEN). სხეული: { dry_run?, clients[], objects[], teams[] } — Hub-ის სრული სურათი.
// Hub-ის service_objects → clients, service_units → objects, ბრიგადები → teams. არასოდეს შლის; არააქტიურს აფიქსირებს is_active=false-ით.
// არსებულ, ჯერ არშეკავშირებულ ჩანაწერს ამოიცნობს: კლიენტს ს/კ-ით ან სახელით, ობიექტს elevator_code-ით, ბრიგადას სახელით; დანარჩენს ამატებს.

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

type HubClient = {
  hub_object_id: string;
  name: string;
  address: string;
  contact_person: string | null;
  contact_phone: string | null;
  tax_id: string | null;
  monthly_fee: number | null;
  service_package: string | null;
  package_calls: string | null;
  is_active: boolean;
};
type HubUnit = {
  hub_unit_id: string;
  hub_object_id: string;
  unit_code: string | null;
  qr_code: string | null;
  brand: string | null;
  model: string | null;
  serial_number: string | null;
  name: string;
  address: string;
};
type HubTeam = {
  hub_team_id: string;
  name: string;
  description: string | null;
  phone: string | null;
  is_active: boolean;
  members: { full_name: string; phone: string | null }[] | null;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export const Route = createFileRoute("/api/public/bridge/import")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const expected = process.env["BRIDGE_TOKEN"] ?? "";
        const provided = request.headers.get("x-bridge-token") ?? "";
        if (!expected || !provided || !safeEqual(provided, expected)) {
          return json({ ok: false, error: "unauthorized" }, 401);
        }
        let body: {
          dry_run?: boolean;
          clients?: HubClient[];
          objects?: HubUnit[];
          teams?: HubTeam[];
        };
        try {
          body = await request.json();
        } catch {
          return json({ ok: false, error: "invalid_json" }, 400);
        }
        const hubClients = Array.isArray(body.clients) ? body.clients : [];
        const hubUnits = Array.isArray(body.objects) ? body.objects : [];
        const hubTeams = Array.isArray(body.teams) ? body.teams : [];
        // დაცვა ცარიელი/დაზიანებული ექსპორტისგან
        if (hubClients.length === 0) return json({ ok: false, error: "empty_snapshot" }, 400);
        const dry = body.dry_run === true;

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const db = supabaseAdmin as unknown as Db;

        try {
          // ---- კლიენტები ----
          const { data: pkgs } = await db.from("tariff_packages").select("id, code, name");
          const { data: existing, error: e1 } = await db
            .from("clients")
            .select("id, hub_object_id, name, tax_id");
          if (e1) throw e1;
          const byHub = new Map<string, string>();
          const unlinkedByTax = new Map<string, string>();
          const unlinkedByName = new Map<string, string>();
          for (const c of existing ?? []) {
            if (c.hub_object_id) byHub.set(c.hub_object_id, c.id);
            else {
              const tax = (c.tax_id ?? "").trim();
              if (tax) unlinkedByTax.set(tax, c.id);
              unlinkedByName.set(normName(c.name), c.id);
            }
          }
          const usedIds = new Set(byHub.values());
          const clientUpdates: Record<string, unknown>[] = [];
          const clientInserts: Record<string, unknown>[] = [];
          let linkedNew = 0;
          for (const h of hubClients) {
            const pc = parsePackageCalls(h.package_calls);
            // ცარიელი (null) მნიშვნელობით ძველი აპის უკვე შევსებულ მონაცემს არ ვშლით
            const row: Record<string, unknown> = {
              hub_object_id: h.hub_object_id,
              name: h.name,
              address: h.address,
              monthly_fee: h.monthly_fee,
              is_active: h.is_active,
            };
            if (h.contact_person) row["contact_person"] = h.contact_person;
            if (h.tax_id) row["tax_id"] = h.tax_id;
            const pid = pickPackageId(pkgs ?? [], h.service_package);
            if (pid) row["package_id"] = pid;
            if (pc.calls_mode) {
              row["calls_mode"] = pc.calls_mode;
              row["included_calls"] = pc.included_calls;
            }
            let id = byHub.get(h.hub_object_id);
            if (!id) {
              const tax = (h.tax_id ?? "").trim();
              const cand =
                (tax ? unlinkedByTax.get(tax) : undefined) ?? unlinkedByName.get(normName(h.name));
              if (cand && !usedIds.has(cand)) {
                id = cand;
                usedIds.add(cand);
                linkedNew++;
              }
            }
            if (id) clientUpdates.push({ ...row, id });
            else clientInserts.push(row);
          }
          if (!dry) {
            for (const part of groupByKeys(clientUpdates).flatMap((g) => chunk(g, 100))) {
              const { error } = await db.from("clients").upsert(part, { onConflict: "id" });
              if (error) throw error;
            }
            for (const part of groupByKeys(clientInserts).flatMap((g) => chunk(g, 100))) {
              const { error } = await db.from("clients").insert(part);
              if (error) throw error;
            }
          }

          // ---- ობიექტები (ლიფტები) + ბრიგადები (teams) ----
          let objUpdates = 0;
          let objInserts = 0;
          let objLinkedNew = 0;
          let teamUpdates = 0;
          let teamInserts = 0;
          let teamLinkedNew = 0;
          if (!dry) {
            const { data: cl } = await db.from("clients").select("id, hub_object_id, name");
            const clientByHub = new Map<string, { id: string; name: string }>();
            for (const c of cl ?? []) if (c.hub_object_id) clientByHub.set(c.hub_object_id, c);
            const { data: objs, error: e2 } = await db
              .from("objects")
              .select("id, hub_unit_id, elevator_code");
            if (e2) throw e2;
            const objByHub = new Map<string, string>();
            const unlinkedByCode = new Map<string, string>();
            for (const o of objs ?? []) {
              if (o.hub_unit_id) objByHub.set(o.hub_unit_id, o.id);
              else unlinkedByCode.set(normName(o.elevator_code), o.id);
            }
            const used = new Set(objByHub.values());
            const upd: Record<string, unknown>[] = [];
            const ins: Record<string, unknown>[] = [];
            for (const u of hubUnits) {
              const cli = clientByHub.get(u.hub_object_id);
              const code = (u.unit_code ?? u.qr_code ?? "").trim();
              if (!code) continue;
              const row: Record<string, unknown> = {
                hub_unit_id: u.hub_unit_id,
                name: [u.name, u.unit_code].filter(Boolean).join(" · "),
                address: u.address,
                elevator_code: code,
                client_id: cli?.id ?? null,
                client_name: cli?.name ?? u.name,
              };
              if (u.serial_number) row["serial_number"] = u.serial_number;
              if (u.brand) row["manufacturer"] = u.brand;
              let id = objByHub.get(u.hub_unit_id);
              if (!id) {
                const cand =
                  unlinkedByCode.get(normName(u.unit_code)) ??
                  unlinkedByCode.get(normName(u.qr_code));
                if (cand && !used.has(cand)) {
                  id = cand;
                  used.add(cand);
                  objLinkedNew++;
                }
              }
              if (id) upd.push({ ...row, id });
              else ins.push(row);
            }
            for (const part of groupByKeys(upd).flatMap((g) => chunk(g, 100))) {
              const { error } = await db.from("objects").upsert(part, { onConflict: "id" });
              if (error) throw error;
            }
            for (const part of groupByKeys(ins).flatMap((g) => chunk(g, 100))) {
              const { error } = await db.from("objects").insert(part);
              if (error) throw error;
            }
            objUpdates = upd.length;
            objInserts = ins.length;

            // ბრიგადები
            const { data: tms, error: e3 } = await db
              .from("teams")
              .select("id, hub_team_id, name");
            if (e3) throw e3;
            const teamByHub = new Map<string, string>();
            const teamUnlinkedByName = new Map<string, string>();
            for (const t of tms ?? []) {
              if (t.hub_team_id) teamByHub.set(t.hub_team_id, t.id);
              else teamUnlinkedByName.set(normName(t.name), t.id);
            }
            const teamUsed = new Set(teamByHub.values());
            const tUpd: Record<string, unknown>[] = [];
            const tIns: Record<string, unknown>[] = [];
            for (const h of hubTeams) {
              const membersNote = (h.members ?? [])
                .map((m) => m.full_name + (m.phone ? ` (${m.phone})` : ""))
                .filter(Boolean)
                .join(", ");
              const row: Record<string, unknown> = {
                hub_team_id: h.hub_team_id,
                name: h.name,
                is_active: h.is_active,
              };
              if (h.description) row["description"] = h.description;
              if (h.phone) row["phone"] = h.phone;
              if (membersNote) row["members_note"] = membersNote;
              let id = teamByHub.get(h.hub_team_id);
              if (!id) {
                const cand = teamUnlinkedByName.get(normName(h.name));
                if (cand && !teamUsed.has(cand)) {
                  id = cand;
                  teamUsed.add(cand);
                  teamLinkedNew++;
                }
              }
              if (id) tUpd.push({ ...row, id });
              else tIns.push(row);
            }
            for (const part of groupByKeys(tUpd).flatMap((g) => chunk(g, 100))) {
              const { error } = await db.from("teams").upsert(part, { onConflict: "id" });
              if (error) throw error;
            }
            for (const part of groupByKeys(tIns).flatMap((g) => chunk(g, 100))) {
              const { error } = await db.from("teams").insert(part);
              if (error) throw error;
            }
            teamUpdates = tUpd.length;
            teamInserts = tIns.length;
          }

          return json({
            ok: true,
            dry_run: dry,
            clients: {
              updated: clientUpdates.length,
              inserted: clientInserts.length,
              linked_existing: linkedNew,
            },
            objects: dry
              ? { note: "dry_run — ობიექტები არ მუშავდება, სანამ კლიენტები არ ჩაიწერება" }
              : { updated: objUpdates, inserted: objInserts, linked_existing: objLinkedNew },
            teams: dry
              ? { note: "dry_run — ბრიგადები არ მუშავდება" }
              : { updated: teamUpdates, inserted: teamInserts, linked_existing: teamLinkedNew },
          });
        } catch (e) {
          console.error("[bridge/import] failed", e);
          return json({ ok: false, error: "server_error", detail: String((e as Error)?.message ?? e) }, 500);
        }
      },
    },
  },
});
