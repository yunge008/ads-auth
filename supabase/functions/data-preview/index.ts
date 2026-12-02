// Read-only previews for centrally synced Feishu data.
import { corsHeaders } from "../_shared/feishu.ts";
import { admin, checkAdminPasscode, verifyPasscode } from "../_shared/auth.ts";

const TABLES = new Set(["staff_vid_map", "sku_product_map", "tiktok_comments", "gmv_max_vid_daily", "advertiser_countries"]);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const body = (await req.json().catch(() => ({}))) as {
      table?: string;
      page?: number;
      page_size?: number;
    };
    const table = (body.table ?? "").trim();
    if (!TABLES.has(table)) throw new Error("table 不支持");
    if (table === "advertiser_countries") {
      // 广告户名单只给「数据查阅」或「设置」页权限的人看（1202.450 安全扫描修：原来登录即可读）
      const acc = await verifyPasscode(req);
      if (!acc.isAdmin && !acc.tabs.includes("feishu-data") && !acc.tabs.includes("settings")) {
        throw Object.assign(new Error("无权限访问广告户列表"), { status: 403 });
      }
    } else {
      await checkAdminPasscode(req, table === "tiktok_comments" ? "comments" : "feishu-data");
    }
    const page = Math.max(1, Math.floor(Number(body.page ?? 1)) || 1);
    const pageSize = Math.min(2000, Math.max(20, Math.floor(Number(body.page_size ?? 100)) || 100));
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;

    const db = admin();
    const columns = table === "staff_vid_map"
      ? "country,staff_name,vid,source_type,source_sheet,updated_at"
      : table === "sku_product_map"
        ? "country,product_id,product_name,sku_id,merchant_sku,updated_at"
        : table === "gmv_max_vid_daily"
          ? "country,advertiser_id,vid,stat_date,tt_account_name,tt_account_authorization_type,shop_content_type,creative_delivery_status,cost,gross_revenue,orders,product_impressions,product_clicks,ad_video_view_rate_2s,ad_video_view_rate_6s,ad_video_view_rate_p25,ad_video_view_rate_p50,ad_video_view_rate_p75,ad_video_view_rate_p100,updated_at"
          : table === "advertiser_countries"
            ? "advertiser_id,advertiser_name,country,shop_id,updated_at"
            : "comment_id,advertiser_id,country,vid,text,text_zh,like_count,reply_count,username,avatar_url,comment_type,parent_comment_id,comment_create_time,updated_at";
    const orderCol = table === "gmv_max_vid_daily" ? "stat_date" : table === "advertiser_countries" ? "advertiser_id" : "updated_at";
    const { data, error, count } = await db
      .from(table)
      .select(columns, { count: "exact" })
      .order(orderCol, { ascending: false })
      .range(from, to);
    if (error) throw new Error(error.message);

    return new Response(JSON.stringify({ table, rows: data ?? [], count: count ?? 0, page, page_size: pageSize }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    const status = (e as Error & { status?: number }).status ?? 400;
    return new Response(JSON.stringify({ error: (e as Error).message }), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});