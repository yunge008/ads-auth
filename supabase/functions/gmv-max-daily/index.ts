// GMV Max 日报（2026-12-01，1201.429）：页面「投放 → GMV Max 日报」（tab key material-performance）。
// 只读：调 RPC gmv_daily_agg 聚合 co_daily（达人出单每 5 分钟同步的 BC-GMV MAX 素材 × 商品 × 天）。
// Body: { start: 'YYYY-MM-DD', end, view: 'country'|'campaign'|'creator'|'vid'|'spu', countries?: string[], spu?: string, campaign?: string, creator?: string }
//   view → RPC gmv_daily_view（1201.439 改版：下钻 / CTR / CVR / 走势）；旧参数 dim → RPC gmv_daily_agg（兼容未刷新的页面）
import { corsHeaders } from "../_shared/feishu.ts";
import { admin, verifyPasscode } from "../_shared/auth.ts";

const DIMS = new Set(["country", "advertiser", "vid", "spu", "day"]);
const VIEWS = new Set(["country", "campaign", "creator", "vid", "spu"]);
const isDate = (s: unknown) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    await verifyPasscode(req, "material-performance");
    const body = (await req.json().catch(() => ({}))) as { start?: string; end?: string; dim?: string; view?: string; spu?: string; campaign?: string; creator?: string; countries?: string[] };
    if (!isDate(body.start) || !isDate(body.end)) throw new Error("start / end 需为 YYYY-MM-DD");
    const countries = Array.isArray(body.countries) && body.countries.length ? body.countries.map(String) : null;
    if (body.view) {
      if (!VIEWS.has(String(body.view))) throw new Error("view 无效");
      const spu = body.spu && /^\d+$/.test(String(body.spu)) ? String(body.spu) : null;
      // 广告组下钻（1203.475）：campaign = 组 id 或 'none'
      const campaign = body.campaign && /^(\d+|none)$/.test(String(body.campaign)) ? String(body.campaign) : null;
      const args = { _start: body.start, _end: body.end, _view: body.view, _countries: countries, _spu: spu, _limit: 500, _campaign: campaign };
      // 达人展开素材（1222.728）：creator = 用户名 / '#card' / '#unknown'；SQL 20261222120000 未执行时退回旧参数（页面自己过滤）
      const creator = body.view === "vid" && body.creator ? String(body.creator) : null;
      let { data, error } = await admin().rpc("gmv_daily_view", creator ? { ...args, _creator: creator } : args);
      if (creator && error && /function .* does not exist|schema cache/i.test(error.message)) ({ data, error } = await admin().rpc("gmv_daily_view", args));
      if (error) throw new Error(/function .* does not exist|schema cache/i.test(error.message) ? "数据库函数 gmv_daily_view 需更新（执行 migration 20261203160000）" : error.message);
      return new Response(JSON.stringify(data ?? {}), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    const dim = DIMS.has(String(body.dim)) ? String(body.dim) : "country";
    const { data, error } = await admin().rpc("gmv_daily_agg", { _start: body.start, _end: body.end, _dim: dim, _countries: countries, _limit: 300 });
    if (error) throw new Error(/function .* does not exist|schema cache/i.test(error.message) ? "数据库函数 gmv_daily_agg 未创建（需执行 migration 20261201180000）" : error.message);
    return new Response(JSON.stringify(data ?? {}), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ error: (e as Error).message }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});
