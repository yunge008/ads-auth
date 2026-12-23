// 达人账号授权回调：与店铺授权共用 Partner Center 的重定向地址，靠 state 前缀 vp_ 区分（见 oauth.tts.callback_.$app.tsx）
import * as React from "react";
import { Link } from "@tanstack/react-router";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getPasscode } from "@/lib/api";
import { vpApi } from "@/lib/videoPostApi";

export function VideoPostCallback({ app, search }: { app: string; search: string }) {
  const [r, setR] = React.useState<{ ok: boolean; msg: string } | null>(null);
  const started = React.useRef(false);
  React.useEffect(() => {
    if (started.current) return; // code 只能用一次
    started.current = true;
    const sp = new URLSearchParams(search);
    window.history.replaceState(null, "", window.location.pathname);
    const code = sp.get("code") ?? sp.get("auth_code") ?? "";
    if (!code || code === "null") { setR({ ok: false, msg: sp.get("error") ? "授权被取消" : "链接里没有授权码" }); return; }
    vpApi.authFinish(app, code, sp.get("state") ?? "").then((x) => setR({ ok: true, msg: `@${x.username} 已授权${x.warn ? `（${x.warn}）` : ""}` }), (e) => setR({ ok: false, msg: (e as Error).message }));
  }, [app, search]);
  return (
    <div role="status" className="mx-4 mt-24 flex max-w-md sm:mx-auto flex-col items-center gap-4 rounded-lg border bg-card p-8 text-center">
      {!r ? <Loader2 className="h-10 w-10 animate-spin text-muted-foreground" /> : r.ok ? <CheckCircle2 className="h-10 w-10 text-emerald-600" /> : <XCircle className="h-10 w-10 text-red-600" />}
      <p className="break-words text-sm">{r?.msg ?? "正在保存授权…"}</p>
      {r && !getPasscode() && <p className="text-sm text-muted-foreground">{r.ok ? "可以关闭本页" : "在电脑上重新生成二维码"}</p>}
      {r && getPasscode() && <Button asChild size="sm"><Link to="/video-post">回到视频发布</Link></Button>}
    </div>
  );
}
