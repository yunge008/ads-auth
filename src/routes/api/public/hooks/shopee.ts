// Shopee 授权与店铺（设置 → Shopee授权，仅管理员）。只读 Shopee 数据，不写店铺
import { createFileRoute } from "@tanstack/react-router";
import { adminDb, checkCoPasscode } from "@/lib/creator-orders.server";
import * as sh from "@/lib/shopee.server";
import { setSync, step } from "@/lib/shopee-sync.server";

const jsonRes = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const text = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n);

export const Route = createFileRoute("/api/public/hooks/shopee")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const b = (await request.json().catch(() => ({}))) as Record<string, unknown>, db = adminDb();
          const err = await checkCoPasscode(db, request, "", "设置");
          if (err) return jsonRes({ error: err }, 401);
          let by = request.headers.get("x-admin-name") ?? "";
          try { by = decodeURIComponent(by); } catch { /* 保留原文 */ }
          by = by.slice(0, 40);
          if (b.action === "list") return jsonRes(await sh.listShops(db));
          if (b.action === "saveApp") {
            const partner_id = Number(b.partner_id), secret = text(b.partner_key, 200), key_until = text(b.key_until, 10) || null;
            if (!Number.isSafeInteger(partner_id) || partner_id <= 0) return jsonRes({ error: "Partner ID 是一串数字" }, 400);
            if (key_until && !/^\d{4}-\d{2}-\d{2}$/.test(key_until)) return jsonRes({ error: "到期日格式 YYYY-MM-DD" }, 400);
            const row = { partner_id, key_until, updated_by: by, updated_at: new Date().toISOString(), ...(secret ? { partner_secret: secret } : {}) };
            const old = (await db.from("shopee_app").select("id").eq("id", 1).maybeSingle()).data;
            if (!old && !secret) return jsonRes({ error: "填 Partner Key" }, 400);
            const r = old ? await db.from("shopee_app").update(row).eq("id", 1) : await db.from("shopee_app").insert({ id: 1, ...row });
            if (r.error) throw new Error(/shopee_app/.test(r.error.message) ? "数据表未建（先执行 migration 20270102160000）" : r.error.message);
            return jsonRes(await sh.listShops(db));
          }
          const app = await sh.loadApp(db);
          switch (b.action) {
            case "authUrl": return jsonRes({ url: sh.authUrl(app, b.host === "global" || b.host === "br" ? b.host : "cn") });
            case "exchange": {
              const code = text(b.code, 300), shop_id = Number(b.shop_id) || undefined, main_account_id = Number(b.main_account_id) || undefined;
              if (!code || (!shop_id && !main_account_id)) return jsonRes({ error: "链接里没有 code 或店铺 ID" }, 400);
              if (!sh.checkState(app, text(b.state, 100))) return jsonRes({ error: "授权链接不是本页生成的，或已超过 24 小时，重新点「授权」" }, 400);
              return jsonRes(await sh.exchange(db, app, { code, shop_id, main_account_id }, by));
            }
            // 授权后逐店：店铺信息 → 日广告费（最早 6 个月前）→ 字段样例
            case "setup": {
              const s = await sh.fresh(db, app, await sh.loadShop(db, b.shop_id));
              await sh.syncInfo(db, app, s);
              if (!s.sync) return jsonRes({ ads: { days: 0, errors: [] }, samples: {} }); // 没启用：只读店铺信息
              const ads = await sh.pullAds(db, app, s, true);
              return jsonRes({ ads, samples: await sh.pullSamples(db, app, s) });
            }
            // 启用开关：开 = 补 6 个月日广告费 + 排订单、结算、到账任务；step = 手动接着读（定时任务没跑时用）
            case "sync": {
              const s = await sh.loadShop(db, b.shop_id);
              await setSync(db, s.shop_id, b.on === true);
              if (b.on === true) { const ads = await sh.pullAds(db, app, await sh.fresh(db, app, s), true); if (ads.errors.length && !/permission/.test(ads.errors[0])) throw new Error(`已启用；广告费没读全：${ads.errors[0]}`); }
              return jsonRes(await sh.listShops(db));
            }
            case "step": return jsonRes(await step(db));
            case "refresh": await sh.fresh(db, app, await sh.loadShop(db, b.shop_id), true); return jsonRes({ ok: true });
            default: return jsonRes({ error: "未知操作" }, 400);
          }
        } catch (e) {
          return jsonRes({ error: e instanceof Error ? e.message : String(e) }, 400);
        }
      },
    },
  },
});
