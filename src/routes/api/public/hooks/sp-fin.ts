// SP 营收利润表：panel = 页面取数（有「营收利润表」权限即可）；其余动作（上传、确认、锁定、汇率）仅管理员。不写飞书
import { createFileRoute } from "@tanstack/react-router";
import { adminDb, checkCoPasscode } from "@/lib/creator-orders.server";
import * as sp from "@/lib/sp-fin.server";

const jsonRes = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export const Route = createFileRoute("/api/public/hooks/sp-fin")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
          const db = adminDb(), open = b.action === "panel";
          const err = await checkCoPasscode(db, request, open ? "fin-report" : "", "营收利润表");
          if (err) return jsonRes({ error: err }, 401);
          let by = request.headers.get("x-admin-name") ?? "";
          try { by = decodeURIComponent(by); } catch { /* 保留原文 */ }
          by = by.slice(0, 40);
          switch (b.action) {
            case "panel": return jsonRes(await sp.loadSp(db, b.live === true));
            case "batches": return jsonRes(await sp.listBatches(db));
            case "begin": return jsonRes(await sp.begin(db, b, by));
            case "stage": return jsonRes(await sp.stage(db, b));
            case "done": return jsonRes(await sp.stageDone(db, b));
            case "overlap": return jsonRes(await sp.overlapOf(db, b));
            case "activate": return jsonRes(await sp.activate(db, b, by));
            case "refresh": return jsonRes(await sp.refreshMonth(db, b));
            case "discard": return jsonRes(await sp.discard(db, b));
            case "chain": return jsonRes(await sp.setChain(db, b));
            case "ads": return jsonRes(await sp.saveAds(db, b, by));
            case "adsClear": return jsonRes(await sp.clearAds(db, b));
            case "rates": return jsonRes(await sp.saveRates(db, b));
            case "lock": return jsonRes(await sp.lockMonths(db, b, by));
            case "unlock": return jsonRes(await sp.unlockMonth(db, b));
            default: return jsonRes({ error: "未知操作" }, 400);
          }
        } catch (e) {
          return jsonRes({ error: e instanceof Error ? e.message : String(e) }, 400);
        }
      },
    },
  },
});
