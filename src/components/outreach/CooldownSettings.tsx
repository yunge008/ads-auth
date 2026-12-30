import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PageLoading } from "@/components/Loading";
import { Help } from "@/components/outreach/HubParts";
import { invokeFn } from "@/lib/api";
import { useIsAdmin } from "@/lib/account";

type Res = { sites: string[]; days: Record<string, number> };

/** 插件群发的站点冷却天数（负责人 12-30）：随标签快照下发，次日 07:45 起插件按它执行 */
export function CooldownSettings() {
  const admin = useIsAdmin();
  const [sites, setSites] = React.useState<string[] | null>(null);
  const [d, setD] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState(true);
  const [err, setErr] = React.useState("");
  const load = React.useCallback(async () => {
    setBusy(true); setErr("");
    try {
      const r = await invokeFn<Res>("creator-tags", { action: "cooldown_get" });
      setSites(r.sites);
      setD(Object.fromEntries(Object.entries(r.days).map(([k, v]) => [k, String(v)])));
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }, []);
  React.useEffect(() => { void load(); }, [load]);
  async function save() {
    setBusy(true);
    try {
      await invokeFn("creator-tags", { action: "cooldown_set", days: d });
      toast.success("已保存，新加坡 07:45 起插件生效");
      await load();
    } catch (e) { toast.error((e as Error).message); setBusy(false); }
  }
  return (
    <div className="max-w-md space-y-3">
      <PageLoading show={busy} error={err} onRetry={() => void load()} />
      {sites && <>
        <table className="w-full rounded-md border bg-background text-sm">
          <thead className="bg-muted/50 text-left"><tr>
            <th className="p-2 font-medium">站点</th>
            <th className="p-2 font-medium"><span className="inline-flex items-center gap-1">冷却天数 <Help text={[
              "插件登录后按这里的天数跳过「最近联系过」的达人",
              "保存后，下一个新加坡 07:45 起生效",
              "留空 = 用插件面板里填的天数（最少 14）",
              "例：VN 填 7 → 12-20 联系过的达人，12-27 起可再发",
              "连续 2 条没回的达人仍不再发",
              "未登录的插件不受影响",
            ]} /></span></th>
          </tr></thead>
          <tbody>{sites.map((s) => (
            <tr key={s} className="border-t">
              <td className="p-2 font-medium">{s}</td>
              <td className="p-2"><Input type="number" min={1} max={90} step={1} aria-label={`${s} 冷却天数`} placeholder="插件内填" disabled={!admin}
                value={d[s] ?? ""} onChange={(e) => setD((x) => ({ ...x, [s]: e.target.value }))} className="h-8 w-28 text-right" /></td>
            </tr>
          ))}</tbody>
        </table>
        <Button size="sm" disabled={!admin || busy} title={admin ? undefined : "仅管理员可改"} onClick={() => void save()}>保存</Button>
      </>}
    </div>
  );
}
