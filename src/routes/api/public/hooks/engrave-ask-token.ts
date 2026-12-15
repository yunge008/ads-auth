// 刻字单自动询问：给 Cloudflare Worker `engrave-ask` 发店铺短期令牌（负责人 2026-12-15，cloudflare/engrave-ask）。
// Worker 每天新加坡 07:45（早晨已唤醒窗口）调一次；鉴权 = 请求头 x-engrave-ask-key 等于 engrave_ask_settings.ask_key。
// 返回 engrave_ask_settings.shop_ids 各店的 shop_cipher / access_token / app_key / app_secret（签名必须用 app_secret）；不返回 refresh_token。
import { createFileRoute } from "@tanstack/react-router";
import { createClient } from "@supabase/supabase-js";
import { timingSafeEqual } from "node:crypto";
import { loadShops } from "@/lib/engrave-followup.server";

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

const same = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export const Route = createFileRoute("/api/public/hooks/engrave-ask-token")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const key = request.headers.get("x-engrave-ask-key") ?? "";
        if (key.length < 32) return jsonRes({ error: "unauthorized" }, 401);
        const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
          auth: { autoRefreshToken: false, persistSession: false },
        });
        const { data: st, error } = await db.from("engrave_ask_settings").select("ask_key,shop_ids").eq("id", 1).maybeSingle();
        if (error || !st) return jsonRes({ error: error?.message ?? "未建 engrave_ask_settings" }, 500);
        if (!same(key, String(st.ask_key))) return jsonRes({ error: "unauthorized" }, 401);
        const ids = (st.shop_ids as string[]) ?? [];
        const shops = await loadShops(db, ids);
        const { data: exp } = await db.from("tts_shops").select("shop_id,access_expires_at").in("shop_id", ids);
        const expOf = new Map(((exp ?? []) as { shop_id: string; access_expires_at: string | null }[]).map((r) => [String(r.shop_id), r.access_expires_at]));
        return jsonRes({
          at: new Date().toISOString(),
          shops: shops.map((s) => ({
            shop_id: s.shop_id, site: s.region, shop_name: s.shop_name, shop_cipher: s.shop_cipher,
            access_token: s.access_token, app_key: s.app_key, app_secret: s.app_secret,
            access_expires_at: expOf.get(s.shop_id) ?? null,
          })),
        });
      },
    },
  },
});
