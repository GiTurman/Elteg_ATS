import { createFileRoute } from "@tanstack/react-router";

// POST /api/bridge/sync-now  — "სინქ ახლა" ღილაკი.
// მხოლოდ ავტორიზებული staff-ისთვის (dispatcher/manager). უშვებს joy-db-bridge-ის GitHub Action-ს.
// საჭირო გარემოს ცვლადები (Lovable → Cloud → Secrets):
//   GH_DISPATCH_TOKEN   — GitHub PAT, რომელსაც joy-db-bridge-ზე აქვს "Actions: write" (fine-grained)
//   GH_BRIDGE_REPO      — default "nugzar-code/joy-db-bridge"  (owner/repo)
//   GH_BRIDGE_WORKFLOW  — default "telephony-bridge.yml"       (workflow ფაილის სახელი)
//   GH_BRIDGE_REF       — default "main"
// გამოძახება ფრონტიდან: fetch("/api/bridge/sync-now", { method:"POST",
//   headers:{ Authorization: `Bearer ${session.access_token}` }, body: JSON.stringify({ dry_run:false }) })

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export const Route = createFileRoute("/api/bridge/sync-now")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = request.headers.get("authorization") ?? "";
        const token = auth.toLowerCase().startsWith("bearer ")
          ? auth.slice(7).trim()
          : "";
        if (!token) return json({ ok: false, error: "unauthorized" }, 401);

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const db = supabaseAdmin as unknown as Db;

        // ვინ არის — staff?
        const { data: userData, error: uErr } = await db.auth.getUser(token);
        const uid = userData?.user?.id;
        if (uErr || !uid) return json({ ok: false, error: "unauthorized" }, 401);
        const { data: roles } = await db
          .from("user_roles")
          .select("role")
          .eq("user_id", uid);
        const isStaff = (roles ?? []).some(
          (r: { role: string }) => r.role === "dispatcher" || r.role === "manager",
        );
        if (!isStaff) return json({ ok: false, error: "forbidden" }, 403);

        const ghToken = process.env["GH_DISPATCH_TOKEN"] ?? "";
        if (!ghToken) return json({ ok: false, error: "missing_gh_token" }, 500);
        const repo = process.env["GH_BRIDGE_REPO"] ?? "nugzar-code/joy-db-bridge";
        const workflow = process.env["GH_BRIDGE_WORKFLOW"] ?? "telephony-bridge.yml";
        const ref = process.env["GH_BRIDGE_REF"] ?? "main";

        let dry = false;
        try {
          const b = await request.json();
          dry = b?.dry_run === true;
        } catch {
          /* body არასავალდებულოა */
        }

        const res = await fetch(
          `https://api.github.com/repos/${repo}/actions/workflows/${workflow}/dispatches`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${ghToken}`,
              Accept: "application/vnd.github+json",
              "X-GitHub-Api-Version": "2022-11-28",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ ref, inputs: { dry_run: dry ? "1" : "0" } }),
          },
        );

        if (res.status === 204) {
          return json({ ok: true, triggered: true, dry_run: dry });
        }
        const detail = await res.text();
        return json(
          { ok: false, error: "github_dispatch_failed", status: res.status, detail },
          502,
        );
      },
    },
  },
});
