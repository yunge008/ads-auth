import * as React from "react";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { reviewsApi, type EditItem } from "@/lib/reviewsApi";
import { addDays, Help, ListingLabel, Pager, STAR_COLORS, useFitRows } from "./shared";
import { PageLoading } from "@/components/Loading";

type Props = { ver: number; active: boolean; sites: string[]; from: string; to: string; onPick: (pid: string) => void };

const Star = ({ n }: { n: number | null }) =>
  n ? <span style={{ color: STAR_COLORS[n - 1] }}>{n}★</span> : <span className="text-muted-foreground">—</span>;
const changed = (a: unknown, b: unknown) => (a ?? null) !== (b ?? null);

/** 修改记录：每晚抓取发现同一评论的星级 / 内容 / 图片数和库里不同就记一条（日期 = 发现日） */
export function EditsView({ ver, active, sites, from, to, onPick }: Props) {
  const [q, setQ] = React.useState("");
  const [qDeb, setQDeb] = React.useState("");
  const [page, setPage] = React.useState(0);
  const [data, setData] = React.useState<{ total: number; rows: EditItem[] } | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [err, setErr] = React.useState("");
  const [retry, setRetry] = React.useState(0);
  const boxRef = React.useRef<HTMLDivElement>(null);
  const per = useFitRows(boxRef, 64, 120);
  React.useEffect(() => { const t = setTimeout(() => setQDeb(q.trim()), 300); return () => clearTimeout(t); }, [q]);
  React.useEffect(() => setPage(0), [sites, from, to, qDeb, per]);
  React.useEffect(() => {
    if (!active) return;
    let stale = false;
    setErr("");
    setLoading(true);
    // 抓取在北京凌晨入库，结束日多放一天，昨天选中时也能看到今天凌晨发现的
    reviewsApi.edits({ sites, from, to: addDays(to, 1), q: qDeb }, per, page * per)
      .then((r) => { if (!stale) setData(r); }).catch((e) => { if (!stale) setErr((e as Error).message); }).finally(() => { if (!stale) setLoading(false); });
    return () => { stale = true; };
  }, [ver, active, sites, from, to, qDeb, per, page, retry]);
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / per));

  return (
    <div ref={boxRef} className="grid gap-2">
      <PageLoading show={active && loading} error={err} onRetry={() => setRetry((n) => n + 1)} />
      <div className="flex flex-wrap items-center gap-2">
        <Input type="search" aria-label="搜索修改记录" placeholder="订单号 / 评论内容 / 买家 / 商品" value={q} onChange={(e) => setQ(e.target.value)} className="h-8 w-72" autoComplete="off" />
        <Help label="修改记录说明" text={["每晚抓取近 60 天评价，同一评论 ID 星级 / 内容 / 图片数变了 → 记一条", "日期 = 发现日，不是买家改的确切时间", "超过抓取回看天数后再改的发现不了", "内容比对忽略空白差异；图片只比数量", "买家名：评价页有返回才有"]} />
      </div>
      <div className="rounded-md border overflow-x-auto">
        <Table className="text-sm">
          <TableHeader><TableRow>
            <TableHead className="w-[92px]">发现</TableHead><TableHead>站点</TableHead><TableHead>链接</TableHead><TableHead>订单号</TableHead><TableHead>买家</TableHead>
            <TableHead>星级</TableHead><TableHead className="min-w-[260px]">改前</TableHead><TableHead className="min-w-[260px]">改后</TableHead><TableHead>图片</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {(data?.rows ?? []).map((r) => (
              <TableRow key={r.id} className="align-top">
                <TableCell className="whitespace-nowrap text-xs">{new Date(Date.parse(r.detected_at) + 8 * 3600_000).toISOString().slice(0, 10)}</TableCell>
                <TableCell>{r.shop_key}</TableCell>
                <TableCell className="max-w-[200px]">
                  {r.product_id ? <button type="button" className="text-left hover:underline" onClick={() => onPick(r.product_id!)}><ListingLabel sku={r.sku} title={r.title} pid={r.product_id} /></button> : "—"}
                </TableCell>
                <TableCell className="whitespace-nowrap font-mono text-xs">{r.order_id ?? "—"}</TableCell>
                <TableCell className="text-xs">{r.user_name ?? "—"}</TableCell>
                <TableCell className="whitespace-nowrap">{changed(r.old_star, r.new_star) ? <><Star n={r.old_star} /> → <Star n={r.new_star} /></> : <Star n={r.new_star} />}</TableCell>
                <TableCell className="whitespace-pre-wrap break-words text-muted-foreground">{r.old_content ?? "—"}</TableCell>
                <TableCell className={`whitespace-pre-wrap break-words ${changed(r.old_content, r.new_content) ? "" : "text-muted-foreground"}`}>{r.new_content ?? "—"}</TableCell>
                <TableCell className="whitespace-nowrap text-xs">{changed(r.old_img_count, r.new_img_count) ? `${r.old_img_count ?? 0} → ${r.new_img_count ?? 0}` : r.new_img_count ?? 0}</TableCell>
              </TableRow>
            ))}
            {data && !data.rows.length && <TableRow><TableCell colSpan={9} className="text-center text-muted-foreground">无修改记录</TableCell></TableRow>}
          </TableBody>
        </Table>
      </div>
      <Pager page={page} pages={pages} total={data?.total ?? 0} onPage={setPage} />
    </div>
  );
}
