// 归因管理「数据就绪度」：手动同步结果的存取（仅管理员）。
//   {}                      读全部手动同步的最近一次结果
//   {kind, tone, text}      记一次手动同步结果（时间取服务器时间）
// 只读写 gmv_max_sync_state 的 manual_sync:* 行；每晚任务的 feishu_nightly_sync 行与告警不受影响。
import { createFileRoute } from "@tanstack/react-router";
import { adminDb, checkCoPasscode } from "@/lib/creator-orders.server";
import {
  MANUAL_SYNC_KINDS,
  type SyncResult,
  isManualSyncKind,
  manualNote,
  manualSyncId,
  parseManual,
} from "@/lib/sync-status";

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export const Route = createFileRoute("/api/public/hooks/sync-status")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const db = adminDb();
        const authErr = await checkCoPasscode(db, request, "", "归因管理"); // "" = 仅管理员
        if (authErr) return jsonRes({ error: authErr }, 401);
        const body = (await request.json().catch(() => ({}))) as { kind?: unknown; tone?: unknown; text?: unknown };
        if (body.kind !== undefined) {
          const tone = body.tone;
          if (!isManualSyncKind(body.kind) || (tone !== "ok" && tone !== "warn" && tone !== "bad"))
            return jsonRes({ error: "kind / tone 无效" }, 400);
          const { error } = await db.from("gmv_max_sync_state").upsert({
            id: manualSyncId(body.kind),
            last_synced_at: new Date().toISOString(),
            note: manualNote(tone, String(body.text ?? "")),
          });
          if (error) return jsonRes({ error: error.message }, 400);
        }
        const { data, error } = await db
          .from("gmv_max_sync_state")
          .select("id, note, last_synced_at")
          .in("id", MANUAL_SYNC_KINDS.map(manualSyncId));
        if (error) return jsonRes({ error: error.message }, 400);
        const manual: Record<string, SyncResult | null> = {};
        for (const k of MANUAL_SYNC_KINDS) manual[k] = parseManual(data?.find((r) => r.id === manualSyncId(k)));
        return jsonRes({ manual });
      },
    },
  },
});
