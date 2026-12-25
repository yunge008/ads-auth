// 评论查看 →「导出 Judge.me」：summary = 网店商品清单（实时）+ 各款号条数；rows = 取可导评论 / 某个已导出文件的评论；
// export = 标记已导出；undo = 撤销某个文件的标记（两者仅管理员）。只需 Publish，不用部署 Edge Function。
import { createFileRoute } from "@tanstack/react-router";
import { adminDb, checkCoPasscode } from "@/lib/creator-orders.server";
import { skuCode, type JmProduct } from "@/lib/judgeme";

const SHOP = "https://artphro.com";
const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type ShopProduct = { id: number; handle: string; title: string; variants: { sku: string | null }[]; images: { src: string }[] };
/** 网店公开商品清单：只含已上架且发布到网店的商品 */
async function shopProducts(): Promise<JmProduct[]> {
  const out: JmProduct[] = [];
  for (let page = 1; page <= 10; page++) {
    const res = await fetch(`${SHOP}/products.json?limit=250&page=${page}`, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`读取网店商品清单失败：HTTP ${res.status}`);
    const { products } = (await res.json()) as { products: ShopProduct[] };
    for (const p of products) {
      const codes = [...new Set(p.variants.flatMap((v) => (v.sku ?? "").split("+").map(skuCode)).filter((c): c is string => !!c))];
      if (codes.length) out.push({ id: String(p.id), handle: p.handle, title: p.title, codes, img: p.images[0]?.src ?? null });
    }
    if (products.length < 250) return out;
  }
  return out;
}

export const Route = createFileRoute("/api/public/hooks/review-judgeme")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const b = (await request.json().catch(() => ({}))) as { action?: string; codes?: unknown; ids?: unknown; file?: unknown; handles?: unknown };
          const db = adminDb();
          const write = b.action === "export" || b.action === "undo";
          const err = await checkCoPasscode(db, request, write ? "" : "reviews", "评论查看");
          if (err) return jsonRes({ error: err }, 401);
          const strs = (v: unknown, max: number) => (Array.isArray(v) ? v.map(String).filter(Boolean).slice(0, max) : []);
          const file = String(b.file ?? "").slice(0, 200);
          const by = decodeURIComponent(request.headers.get("x-admin-name") ?? "").trim() || "Root";
          const rpc = async (name: string, args: Record<string, unknown> = {}) => {
            const { data, error } = await db.rpc(name, args);
            if (error) throw new Error(error.message);
            return data;
          };
          switch (b.action) {
            case "summary": {
              const [products, sum] = await Promise.all([shopProducts(), rpc("review_jm_summary")]);
              return jsonRes({ products, ...(sum as object) });
            }
            case "rows": return jsonRes({ rows: await rpc("review_jm_rows", file ? { p_file: file } : { p_codes: strs(b.codes, 500) }) });
            case "export": {
              const ids = strs(b.ids, 5000);
              if (!ids.length || !file) return jsonRes({ error: "没有可导评论" }, 400);
              return jsonRes(await rpc("review_jm_export", { p_ids: ids, p_file: file, p_handles: strs(b.handles, 500).join(","), p_by: by }) as object);
            }
            case "undo": return jsonRes(await rpc("review_jm_undo", { p_file: file, p_by: by }) as object);
          }
          return jsonRes({ error: "未知 action" }, 400);
        } catch (e) {
          return jsonRes({ error: e instanceof Error ? e.message : String(e) }, 400);
        }
      },
    },
  },
});
