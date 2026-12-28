// 店铺「商品表现」服务端：读库里每日结果（fin_refresh_month 每天早上顺带写，见 migration 20261228120000）
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ProdPacked } from "./prod-report";

export async function loadProd(db: SupabaseClient, site: string, from: string, to: string, money: boolean): Promise<ProdPacked & { sites: string[] }> {
  const shops = await db.from("fin_shops").select("site").eq("enabled", true);
  if (shops.error) throw new Error(shops.error.message);
  const sites = (shops.data as { site: string }[]).map((s) => s.site);
  if (!sites.includes(site)) throw new Error(`没有站点 ${site}`);
  const { data, error } = await db.rpc("prod_day_read", { p_site: site, p_from: from, p_to: to, p_money: money });
  if (error) throw new Error(/prod_day/.test(error.message) ? `数据表未建（先执行 migration 20261228120000）：${error.message}` : error.message);
  return { ...(data as ProdPacked), sites };
}
