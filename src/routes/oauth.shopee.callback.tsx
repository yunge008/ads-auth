// Shopee 店铺授权回调：登录本系统后自动换令牌，再逐店读店铺信息、日广告费、字段样例
import * as React from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { parseLink, setupShops, shopeeApi } from "@/lib/shopeeApi";

export const Route = createFileRoute("/oauth/shopee/callback")({
  head: () => ({ meta: [{ title: "AR看板 - Shopee 授权" }] }),
  component: ShopeeCallback,
});

function ShopeeCallback() {
  const [s, setS] = React.useState<{ stage: "run" | "ok" | "err"; msg: string; bad: string[] }>({ stage: "run", msg: "正在完成授权…", bad: [] });
  const started = React.useRef(false);
  React.useEffect(() => {
    if (started.current) return; // code 只能用一次
    started.current = true;
    const link = parseLink(window.location.href);
    window.history.replaceState(null, "", window.location.pathname);
    (async () => {
      if (!link) { setS({ stage: "err", msg: "链接里没有 code（刷新过本页时属正常）", bad: [] }); return; }
      const ids = await shopeeApi.exchange(link);
      const bad = await setupShops(ids, (n) => setS({ stage: "run", msg: `已授权 ${ids.length} 家店，读取数据 ${n} / ${ids.length}，不要关闭本页`, bad: [] }));
      setS({ stage: "ok", msg: `已授权 ${ids.length} 家店`, bad });
    })().catch((e: Error) => setS({ stage: "err", msg: e.message, bad: [] }));
  }, []);
  const Icon = s.stage === "run" ? Loader2 : s.stage === "ok" ? CheckCircle2 : XCircle;
  return (
    <div className="max-w-2xl space-y-3 text-sm" role="status">
      <p className="flex items-center gap-2 text-base font-medium"><Icon className={`h-5 w-5 ${s.stage === "run" ? "animate-spin motion-reduce:animate-none" : s.stage === "ok" ? "text-green-600" : "text-red-600"}`} />{s.msg}</p>
      {s.bad.length > 0 && <ul className="list-disc pl-6 text-destructive">{s.bad.map((x) => <li key={x}>{x}</li>)}</ul>}
      {s.stage !== "run" && <Button asChild size="sm" variant="outline"><Link to="/settings" search={{ tab: "shopee" }}>店铺列表</Link></Button>}
    </div>
  );
}
