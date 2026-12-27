// SEA 库存 →「链接库存」取数：链接清单读 sku_catalog（每晚同步），库存当场读 TikTok（只读），不写库。
import type { SupabaseClient } from "@supabase/supabase-js";
import { type Shop, ttsReq } from "@/lib/creator-orders.server";
import { bySiteOrder, ttsShopSite } from "@/lib/sites";
import {
  coarseTerm, skuStockMatch, type SkuStockResult, type SkuStockRow, type SkuStockShop, type SkuStockWarehouse, type StockMode,
  type TtsWarehouse, warehouseKey,
} from "@/lib/sku-stock";

const MAX_SKUS = 3000;
const API_BATCH = 600; // Inventory Search 单次上限
/** 没有授权店铺的站点：页面明示读不到。授权后（tts_shops 出现该站点）自动按正常店铺处理 */
const KNOWN_NO_AUTH = [{ site: "PHL", country: "PH" }];

type ShopRow = { shop_id: string; region: string | null; app_code: string; access_token: string; shop_cipher: string | null; status: string | null };
type CatRow = { shop_id: string; country: string; sku_id: string; product_id: string; product_name: string | null; seller_sku: string };
type Inventory = { inventory?: { skus?: { id?: string; warehouse_inventory?: { warehouse_id?: string; available_quantity?: number }[] }[] }[] };

const must = <T>(r: { data: T | null; error: { message: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data as T;
};
const errText = (what: string, r: { code: number | null; message: string }) => `${what}：${r.code ?? "-"} ${r.message}`.slice(0, 300);

// 店铺仓库列表很少变：实例内缓存 6 小时
const whCache = new Map<string, { at: number; list: TtsWarehouse[] }>();
async function shopWarehouses(shop: Shop): Promise<TtsWarehouse[]> {
  const hit = whCache.get(shop.shop_id);
  if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.list;
  const r = await ttsReq<{ warehouses?: TtsWarehouse[] }>(shop, "/logistics/202309/warehouses", {});
  if (r.code !== 0) throw new Error(errText("读取仓库列表失败", r));
  const list = r.data?.warehouses ?? [];
  whCache.set(shop.shop_id, { at: Date.now(), list });
  return list;
}

/** SKU ID → (TikTok 仓库 ID → 可售件数) */
async function liveStock(shop: Shop, ids: string[]): Promise<Map<string, Map<string, number>>> {
  const out = new Map<string, Map<string, number>>();
  for (let i = 0; i < ids.length; i += API_BATCH) {
    if (i) await new Promise((r) => setTimeout(r, 350));
    const r = await ttsReq<Inventory>(shop, "/product/202309/inventory/search", {}, { sku_ids: ids.slice(i, i + API_BATCH) });
    if (r.code !== 0) throw new Error(errText("读取库存失败", r));
    for (const p of r.data?.inventory ?? []) for (const s of p.skus ?? []) {
      if (!s.id) continue;
      out.set(String(s.id), new Map((s.warehouse_inventory ?? []).map((w) => [String(w.warehouse_id), Number(w.available_quantity ?? 0)])));
    }
  }
  return out;
}

export async function searchSkuStock(db: SupabaseClient, query: string, mode: StockMode): Promise<SkuStockResult> {
  const term = coarseTerm(query);
  if (term.length < 2) throw new Error("SKU 至少输入 2 位数字或字母");

  const [shopsR, appsR, stateR, whsR, stockR] = await Promise.all([
    db.from("tts_shops").select("shop_id,region,app_code,access_token,shop_cipher,status"),
    db.from("tts_apps").select("code,app_key,app_secret"),
    db.from("sku_sync_state").select("state").eq("id", "main").maybeSingle(),
    db.from("sea_inv_warehouses").select("code,name,provider,links,stock_synced_at,kind,status"),
    db.from("sea_inv_wh_stock").select("warehouse_code,wh_sku,available").ilike("wh_sku", `%${term}%`).order("wh_sku").limit(1000),
  ]);
  const shops = must(shopsR) as ShopRow[];
  const apps = new Map((must(appsR) as { code: string; app_key: string; app_secret: string }[]).map((a) => [a.code, a]));
  const state = ((stateR.data?.state ?? {}) as { last_api_at?: string });
  const listedAt = state.last_api_at ?? null;

  // 链接清单：在售，且最近 3 天内在店铺里还能看到
  const since = new Date((listedAt ? Date.parse(listedAt) : Date.now()) - 3 * 86400_000).toISOString();
  const cat: CatRow[] = [];
  for (let from = 0; ; from += 1000) {
    const page = must(await db.from("sku_catalog").select("shop_id,country,sku_id,product_id,product_name,seller_sku")
      .eq("product_status", "ACTIVATE").gte("api_seen_at", since).ilike("seller_sku", `%${term}%`)
      .order("country").order("product_id").order("sku_order").order("sku_id").range(from, from + 999)) as CatRow[];
    cat.push(...page.filter((r) => skuStockMatch(r.seller_sku, query, mode)));
    if (page.length < 1000) break;
  }
  const truncated = cat.length > MAX_SKUS ? cat.length : null;
  if (truncated) cat.length = MAX_SKUS;

  const byShop = new Map<string, CatRow[]>();
  for (const r of cat) byShop.set(r.shop_id, [...(byShop.get(r.shop_id) ?? []), r]);

  const whOut = new Map<string, SkuStockWarehouse>();
  const ttsIdToKey = new Map<string, string>(); // `${shop_id}|${TikTok 仓库 ID}` → 仓库 key
  const perShop = await Promise.all(shops.map(async (s): Promise<{ shop: SkuStockShop; rows: SkuStockRow[] }> => {
    const site = ttsShopSite(s), country = s.region ?? site;
    const mine = byShop.get(s.shop_id) ?? [];
    const base: SkuStockShop = { site, country, state: "ok", links: new Set(mine.map((r) => r.product_id)).size };
    const row = (r: CatRow, qty: SkuStockRow["qty"]): SkuStockRow =>
      ({ site, country, product_id: r.product_id, title: r.product_name, sku_id: r.sku_id, seller_sku: r.seller_sku, qty });
    const app = apps.get(s.app_code);
    if ((s.status && s.status !== "ACTIVE") || !app?.app_key) return { shop: { ...base, state: "no_auth" }, rows: mine.map((r) => row(r, null)) };
    if (!mine.length) return { shop: base, rows: [] };
    const shop: Shop = { shop_id: s.shop_id, access_token: s.access_token, shop_cipher: s.shop_cipher, app_key: app.app_key, app_secret: app.app_secret };
    try {
      const [list, live] = await Promise.all([shopWarehouses(shop).catch(() => [] as TtsWarehouse[]), liveStock(shop, mine.map((r) => r.sku_id))]);
      const known = new Map(list.map((w) => [String(w.id), w]));
      const rows = mine.map((r) => {
        const inv = live.get(r.sku_id);
        if (!inv) return row(r, null);
        const qty: Record<string, number> = {};
        for (const [id, n] of inv) {
          const k = warehouseKey(country, known.get(id) ?? { id });
          qty[k.key] = (qty[k.key] ?? 0) + n;
          ttsIdToKey.set(`${s.shop_id}|${id}`, k.key);
          if (!whOut.has(k.key)) whOut.set(k.key, { key: k.key, country, name: k.name, cn: k.cn, physical: null });
        }
        return row(r, qty);
      });
      return { shop: base, rows };
    } catch (e) {
      return { shop: { ...base, state: "error", error: (e as Error).message }, rows: mine.map((r) => row(r, null)) };
    }
  }));

  // 实物库存：海外仓通过「仓库与库存」里的绑定（任一店铺绑了就算这个仓）对应过来
  const stock = (must(stockR) as { warehouse_code: string; wh_sku: string; available: number }[]).filter((r) => skuStockMatch(r.wh_sku, query, mode));
  for (const w of must(whsR) as { code: string; provider: string; kind: string; status: string; links: { shop_id: string; tts_warehouse_id: string }[] | null; stock_synced_at: string | null }[]) {
    if (w.kind !== "overseas" || w.status === "disabled") continue;
    for (const key of new Set((w.links ?? []).map((l) => ttsIdToKey.get(`${l.shop_id}|${l.tts_warehouse_id}`)))) {
      const g = key ? whOut.get(key) : undefined;
      if (!g || !w.stock_synced_at) continue;
      g.physical = {
        code: w.code, at: w.stock_synced_at, canSync: ["qianyi", "dingmiao"].includes(w.provider),
        rows: stock.filter((r) => r.warehouse_code === w.code).map((r) => ({ sku: r.wh_sku, available: Number(r.available) })),
      };
    }
  }

  const shopsOut = perShop.map((x) => x.shop);
  for (const k of KNOWN_NO_AUTH) if (!shopsOut.some((s) => s.site === k.site)) shopsOut.push({ ...k, state: "no_auth", links: 0 });
  return {
    rows: perShop.sort((a, b) => bySiteOrder(a.shop.site, b.shop.site)).flatMap((x) => x.rows),
    shops: shopsOut.sort((a, b) => bySiteOrder(a.site, b.site)),
    // 海外仓在前、国内仓在后
    warehouses: [...whOut.values()].sort((a, b) => Number(a.cn) - Number(b.cn) || a.name.localeCompare(b.name)),
    listed_at: listedAt, read_at: new Date().toISOString(), truncated,
  };
}
