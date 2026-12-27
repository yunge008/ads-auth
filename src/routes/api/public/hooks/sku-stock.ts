// SEA 库存 →「链接库存」：{ q, mode } → 各店链接的实时库存（只读，不写库）。只需 Publish，不用部署 Edge Function。
import { createFileRoute } from "@tanstack/react-router";
import { adminDb, checkCoPasscode } from "@/lib/creator-orders.server";
import { searchSkuStock } from "@/lib/sku-stock.server";

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export const Route = createFileRoute("/api/public/hooks/sku-stock")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const db = adminDb();
          const err = await checkCoPasscode(db, request, "sea-inventory", "SEA 库存");
          if (err) return jsonRes({ error: err }, 401);
          const b = (await request.json().catch(() => ({}))) as { q?: unknown; mode?: unknown };
          return jsonRes(await searchSkuStock(db, String(b.q ?? "").trim().slice(0, 80), b.mode === "fuzzy" ? "fuzzy" : "exact"));
        } catch (e) {
          return jsonRes({ error: (e as Error).message }, 400);
        }
      },
    },
  },
});
