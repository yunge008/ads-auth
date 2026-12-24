// 视频发布页的接口（1223.741）：POST JSON {action,…}；PUT 二进制 = 视频分片 / 封面。
// 鉴权：口令头 x-admin-passcode / x-admin-name + 「视频发布」页面权限；唯一例外 auth_finish 凭一次性 state（扫码的手机没登录本系统）。
import { createFileRoute } from "@tanstack/react-router";
import { adminDb, checkCoPasscode } from "@/lib/creator-orders.server";
import { VP_TAB } from "@/lib/video-post";
import * as vp from "@/lib/video-post.server";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const whoOf = (r: Request) => { const n = r.headers.get("x-admin-name") ?? ""; try { return decodeURIComponent(n).trim().slice(0, 60) || "Root"; } catch { return n.slice(0, 60) || "Root"; } };
const PUT_MAX = 16 * 1024 * 1024;

async function guard(request: Request, run: (db: ReturnType<typeof adminDb>, who: string) => Promise<unknown>, open = false) {
  try {
    const db = adminDb();
    const deny = open ? null : await checkCoPasscode(db, request, VP_TAB, "视频发布");
    if (deny) return json({ error: deny }, 401);
    return json((await run(db, whoOf(request))) ?? { ok: true });
  } catch (e) {
    const known = e instanceof vp.VpError || e instanceof vp.TtError;
    if (!known) console.error("[video-post]", (e as Error).message);
    return json({ error: (e as Error).message }, known ? 400 : 500);
  }
}

export const Route = createFileRoute("/api/public/hooks/video-post")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const b = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
        if (b.action === "auth_finish") return guard(request, (db) => vp.authFinish(db, String(b.app ?? ""), String(b.code ?? ""), String(b.state ?? "")), true);
        return guard(request, async (db, who) => { switch (b.action) {
          case "apps": return vp.listApps(db);
          case "auth_start": return vp.authStart(db, String(b.app ?? ""), who);
          case "auth_status": return vp.authStatus(db, String(b.state ?? ""));
          case "accounts": return vp.listAccounts(db);
          case "account_save": return vp.saveAccount(db, b.id, b.daily_limit);
          case "account_refresh": return vp.refreshAccount(db, b.id);
          case "account_disconnect": return vp.disconnectAccount(db, b.id);
          case "products": return vp.listProducts(db, b);
          case "music": return vp.searchMusic(db, b);
          case "upload_init": return vp.uploadInit(db, b, who);
          case "jobs": return vp.listJobs(db, b);
          case "job_create": return vp.createJob(db, b, who);
          case "job_sync": return vp.syncJobs(db, b.ids, who);
          case "job_stats": return vp.jobStats(db, b.ids);
          case "job_update": return vp.updateJob(db, b);
          case "job_cancel": return vp.cancelJob(db, b.id);
          case "job_publish": return { status: await vp.publishJob(db, String(b.id ?? ""), who, "user", 16_000) };
          case "job_resolve": return vp.resolveJob(db, b.id, b.published, who);
          case "tags": return vp.listTags(db);
          case "tag_save": return vp.saveTags(db, b, who);
          case "tag_delete": return vp.deleteTags(db, b.id);
          default: throw new vp.VpError("未知操作");
        } });
      },
      PUT: ({ request }) => guard(request, async (db) => {
        const q = new URL(request.url).searchParams;
        if (Number(request.headers.get("content-length") ?? 0) > PUT_MAX) throw new vp.VpError("分片过大");
        const buf = await request.arrayBuffer();
        if (buf.byteLength > PUT_MAX) throw new vp.VpError("分片过大");
        if (q.get("kind") === "cover") return vp.uploadCover(db, q.get("account") ?? "", (request.headers.get("content-type") ?? "").split(";")[0], buf);
        return vp.uploadChunk(db, q.get("upload") ?? "", Number(q.get("chunk")), buf);
      }),
    },
  },
});
