// ხიდი Hub-თან: წმინდა ფუნქციები (ტესტირებადი). ავტორი: Claude, 2026-12-07
export type CallsMode = "limited" | "unlimited" | "working_hours" | "extra_charge";

/** Hub-ის „package_calls“ ტექსტი → ძველი აპის calls_mode/included_calls */
export function parsePackageCalls(v: string | null | undefined): {
  calls_mode: CallsMode | null;
  included_calls: number | null;
} {
  const t = (v ?? "").trim().toLowerCase();
  if (!t) return { calls_mode: null, included_calls: null };
  if (/^\d+$/.test(t)) return { calls_mode: "limited", included_calls: Number(t) };
  if (t.includes("ულიმიტ")) return { calls_mode: "unlimited", included_calls: null };
  if (t.includes("სამუშაო")) return { calls_mode: "working_hours", included_calls: null };
  if (t.includes("დამატებით")) return { calls_mode: "extra_charge", included_calls: null };
  return { calls_mode: null, included_calls: null };
}

/** სახელის შედარებისთვის: ასოები/ციფრები, პატარა რეგისტრი */
export function normName(s: string | null | undefined): string {
  return (s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

const PKG_ALIASES: Record<string, string[]> = {
  economy: ["economy", "ეკონომ"],
  standard: ["standard", "სტანდარტ"],
  premium: ["premium", "პრემიუმ"],
};

/** Hub-ის economy|standard|premium → tariff_packages.id (code ან სახელით), თუ ვერ იპოვა — null */
export function pickPackageId(
  packages: { id: string; code: string | null; name: string }[],
  hubPackage: string | null | undefined,
): string | null {
  const key = (hubPackage ?? "").trim().toLowerCase();
  const aliases = PKG_ALIASES[key];
  if (!aliases) return null;
  const hit = packages.find((p) => {
    const code = (p.code ?? "").toLowerCase();
    const name = p.name.toLowerCase();
    return aliases.some((a) => code === a || code.includes(a) || name.includes(a));
  });
  return hit?.id ?? null;
}

export function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/** ერთ ჯგუფში მხოლოდ ერთნაირი გასაღებების მქონე სტრიქონები — რომ ბაზამ გამოტოვებული ველი არ გააბათილოს */
export function groupByKeys<T extends Record<string, unknown>>(rows: T[]): T[][] {
  const groups = new Map<string, T[]>();
  for (const r of rows) {
    const sig = Object.keys(r).sort().join("|");
    const g = groups.get(sig);
    if (g) g.push(r);
    else groups.set(sig, [r]);
  }
  return [...groups.values()];
}
