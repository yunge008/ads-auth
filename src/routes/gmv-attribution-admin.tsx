// GMV 归因 · 管理视图：全量进度板（含离职/6 桶口径）+ Excel 上传 + 审查与飞书回写。
import * as React from "react";
import { callSyncStatus, invokeFn } from "@/lib/api";
import { createFileRoute } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { RotateCw, RefreshCw, Users, Target as TargetIcon, ArrowLeftRight, Upload, Download, HelpCircle } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { toast } from "sonner";
import * as XLSX from "xlsx";
import { ProgressBoard } from "@/components/attribution/ProgressBoard";
import { DetailTable } from "@/components/attribution/DetailTable";
import { ReviewPanel } from "@/components/attribution/ReviewPanel";
import { WhitelistPanel } from "@/components/attribution/WhitelistPanel";
import { UploadView, type Viewing } from "@/components/attribution/UploadView";
import { SiteMismatchTable } from "@/components/attribution/SiteMismatchTable";
import { DiagnosePanel } from "@/components/attribution/DiagnosePanel";
import { ReconcilePanel } from "@/components/attribution/ReconcilePanel";
import { DataPrepPanel } from "@/components/attribution/DataPrepPanel";
import { UploadStatusMatrix } from "@/components/attribution/UploadStatusMatrix";
import { AttributionLookupPanel } from "@/components/attribution/AttributionLookupPanel";
import { IdentityPreviewPanel } from "@/components/attribution/IdentityPreviewPanel";
import { TypeMixPanel } from "@/components/attribution/TypeMixPanel";
import {
  type AttributionReport,
  type DetailRow,
  type DrillFilter,
  type RunMeta,
  exportApi,
  feishuAction,
  snapshotApi,
  syncCreators,
  uploadApi,
} from "@/lib/attributionApi";
import { attributionView } from "@/lib/attributionView";
import { exportName } from "@/lib/exportName";
import { type ManualSyncKind, type StateRow, type SyncResult, type SyncTone as DoneTone, newerSync, syncRowStatus } from "@/lib/sync-status";
import { ABOVE_MASK, LoadingText, PageLoading } from "@/components/Loading";


/**
 * 「数据准备」三个按钮的说明文案。写在按钮右侧的「?」里，不占版面。
 * 口径提醒：这三个按钮只更新基础数据；归因结果每次出报表时按当下数据现算，不需要重传广告表。
 */
const SYNC_HELP: Record<"creators" | "targets" | "handovers" | "progress" | "export" | "history", { title: string; lines: string[] }> = {
  history: {
    title: "历史表（只手动）",
    lines: [
      "旧数据不再更新 → 每晚不读，改了才点",
      "旧建联表 = 主表格「达人建联表（旧）」：A 列同事的发样 / 登记 → 参与归属与保护期（D1）",
      "旧建联表 A 列不在人员表的同事（小梁等）跳过，完成后提示人数",
      "离职剪辑 = 剪辑表「其他同事」：B 列同事的 VID → 剪辑 VID 归因",
      "读完后点「重算」才进快照",
    ],
  },
  creators: {
    title: "同步达人登记",
    lines: [
      "读飞书三处登记，重建 creator_registry（登记原始行）与 creator_ownership（达人→BD 归属）两张表。",
      "【一】建联表（主表格，各 BD 一个「建联-姓名」sheet，按「同事表配置」里的 sheet 名找，含离职同事）",
      "读 A2:Z 全部行，取这几列：",
      "· B 列 发样日期 → 发样动作日",
      "· C 列 地区/店铺 → 站点（必须填英文简写 PH / TH / VN / MX-AR…，填汉字永远匹配不上）",
      "· D 列 用户名 → 用户名匹配键",
      "· E 列 昵称 → 昵称匹配键（GMV MAX 导出里的「TikTok账号」对的就是它）",
      "· K 列 SKU → 登记 SKU（仅记录）",
      "· N 列 登记日期 → 回收素材动作日（保护期和归属转移看的就是这一列）",
      "· P 列 VID → VID 强归因（这一列必须设成「文本」格式，设成数字会丢精度、整行作废）",
      "· 「粉丝量/粉丝数/followers」列按表头自动找列位，不写死列号（仅记录，前台暂不展示）",
      "· BD 是谁不看表里的 A 列，按 sheet 名对应的同事算",
      "【二】「授权记录」sheet（同一个主表格，历史归档，读 M3:S）",
      "· M 列 BD（留空记成「原数据」） · N 列 登记日期 · O 列 国家 · P 列 达人名字（当昵称用） · Q 列 VID · S 列 SKU",
      "这张表没有用户名、也没有发样日期，所以归档行只能靠昵称和 VID 归因。",
      "【三】剪辑表（另一个表格 FEISHU_EDITOR_SPREADSHEET_TOKEN，每个剪辑一个 sheet，读 A2:H）",
      "· B 列 同事（必须等于 sheet 对应的姓名，不等的行直接跳过） · C 列 日期 · D 列 国家 · E 列 账号（当昵称用） · F 列 SKU · G 列 VID",
      "剪辑行只用于 VID 强归因，没有 VID 的行直接跳过。",
      "【归属怎么判】每次全量重建（按 sheet 先删后插）。同一个达人被多人登记时：谁最早登记谁拥有；同一个人再登记只刷新「最近有效动作日」；换一个 BD 登记时，距最近有效动作日满 90 自然天归属才转移，未满就是抢注无效、归属不变，并记一条审查项到「审查与回写」。",
      "同一个字符串既是 A 的昵称又是 B 的用户名且归属不同 → 记 KEYTYPE_CONFLICT，匹配时昵称归属优先。",
      "同步完刷新报表即可生效，不用重传广告表。",
      "每晚北京 23:00 自动同步一次（在 23:30 的归因快照之前）；飞书刚改完要马上生效就手动点一次。",
      "圆点：绿 = 最近一次成功（23:00 定时或本页手动）· 红 = 失败 · 黄 = 超过 26 小时没跑 · 灰 = 无记录",
    ],
  },
  targets: {
    title: "同步 GMV 目标",
    lines: [
      "读飞书「绩效配置表」A–F 列（月份 / 姓名 / 角色 / 目标金额 / 备注），覆盖写入月度目标。",
      "只决定进度条的分母，不影响归因结果。",
      "每晚北京 23:00 自动同步一次；飞书刚改完要马上生效就手动点一次。",
      "圆点：绿 = 最近一次成功（23:00 定时或本页手动）· 红 = 失败 · 黄 = 超过 26 小时没跑 · 灰 = 无记录",
    ],
  },
  handovers: {
    title: "同步站点交接",
    lines: [
      "读飞书「绩效配置表」H–L 列（站点 / 原BD / 新BD / 交接日期 / 备注），全量重建交接记录。",
      "交接日只是「允许转移」的起点：真正的转移日是新 BD 在交接日之后，对那个具体达人第一次登记/发样的日期。",
      "发布时间早于转移日的素材仍算原 BD；新 BD 没接手过的达人，这条交接对他不生效。VID 强匹配不受交接影响。",
      "每晚北京 23:00 自动同步一次；飞书刚改完要马上生效就手动点一次。",
      "圆点：绿 = 最近一次成功（23:00 定时或本页手动）· 红 = 失败 · 黄 = 超过 26 小时没跑 · 灰 = 无记录",
    ],
  },
  progress: {
    title: "回写飞书进度",
    lines: [
      "把当前月份快照的结果**追加**写进飞书主表格的「绩效统计记录」sheet（从第一个空行往下加，不覆盖历史）。",
      "一个同事 × 一个站点一行，另外末尾补两行汇总：「商品卡」和「未归因」。",
      "列顺序（A–S）：",
      "A 回写时间 · B 月份 · C 站点 · D 同事 · E 角色（BD/剪辑）",
      "F GMV(USD) · G 消耗(USD) · H 订单 · I 目标 · J 进度%",
      "K VID匹配GMV · L 昵称匹配GMV · M 商品卡GMV · N 未归因GMV",
      "O–R 预留空列 · S 状态（离职的人标「已离职」）",
      "「商品卡」行只填 F/G/H 与 M，「未归因」行只填 F/G/H 与 N，C、I–L 留空。",
      "只写不读，不会改动飞书里已有的行；同一个月点多次会追加多份，注意别重复点。",
      "圆点：绿 = 该月回写过（显示最近一次时间）· 灰 = 该月没回写过",
    ],
  },
  export: {
    title: "导出唯一VID汇总",
    lines: [
      "导出当前月份的 Excel，一行 = 一个「站点 × VID × 商品ID」，跨文件跨天已合并求和。",
      "达人昵称取该 VID 出现次数最多的那个写法；SKU 由商品ID 关联 sku_product_map 得到。",
      "金额已按归并时的汇率折成 USD；ROI / CTR / CVR 用汇总后的分子分母重算，不是平均值。",
      "列顺序：站点 · 月份 · VID · 达人昵称 · 归属人 · 角色 · 归属类别 · 匹配方式 · PID · SKU · GMV · 消耗 · 订单量 · ROI · PV · 点击 · CTR · CVR",
      "归属四列来自该月最新快照：一个 VID 可能有多条判定（视频/直播…），取金额最大的那条。没跑过快照时这四列为空。",
      "这是与本地 Excel 对账用的底表——站点、VID、归属人三列齐全，可以直接和手工结果逐行比。",
      "大月份二十几万行：下载分页进行（每页两万），文件生成是浏览器本地做的，十几秒属正常，期间别关页面。",
      "VID 以文本写入，不会被 Excel 转成科学计数法丢精度。",
    ],
  },
};

type SyncTone = "run" | "ok" | "warn" | "bad";

function SyncHelp({ kind }: { kind: keyof typeof SYNC_HELP }) {
  const help = SYNC_HELP[kind];
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="icon" variant="ghost" className="h-6 w-6 text-muted-foreground" aria-label={`${help.title}说明`}>
          <HelpCircle className="h-4 w-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-96 text-xs space-y-1.5">
        <div className="font-medium text-sm">{help.title}</div>
        {help.lines.map((l, i) => <div key={i} className="text-muted-foreground leading-relaxed">{l}</div>)}
      </PopoverContent>
    </Popover>
  );
}

const VID_SUMMARY_HEADER = [
  "站点", "月份", "VID", "达人昵称",
  "归属人", "角色", "归属类别", "匹配方式",
  "PID", "SKU", "GMV", "消耗", "订单量", "ROI", "PV", "点击", "CTR", "CVR",
];

export const Route = createFileRoute("/gmv-attribution-admin")({
  head: () => ({ meta: [{ title: "AR看板 - 业绩" }] }),
  component: GmvAttributionAdminPage,
});

/** 快照历史：点开才加载，展示这个月跑过哪些快照、谁触发的、各自的口径量级。 */
function RunHistory({ month }: { month: string }) {
  const [runs, setRuns] = React.useState<RunMeta[] | null>(null);
  const [loading, setLoading] = React.useState(false);
  const load = async () => {
    if (runs || loading) return;
    setLoading(true);
    try {
      const r = await snapshotApi.runs(month, 20);
      setRuns(r.runs ?? []);
    } catch (e) {
      toast.error(`加载快照历史失败：${(e as Error).message}`);
    } finally {
      setLoading(false);
    }
  };
  // 换月份时清空，避免看到上一个月的历史
  React.useEffect(() => { setRuns(null); }, [month]);

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={load}>快照历史</Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[30rem] text-xs">
        {loading ? (
          <LoadingText className="text-xs" />
        ) : !runs?.length ? (
          <div className="text-muted-foreground">该月还没有快照记录</div>
        ) : (
          <div className="space-y-1">
            {runs.map((r) => (
              <div key={r.id} className="flex items-center justify-between gap-2 border-b last:border-0 py-1">
                <span className="tabular-nums">{new Date(r.finished_at ?? r.started_at).toLocaleString()}</span>
                <span className="text-muted-foreground">
                  {r.source === "CRON" ? "每晚自动" : r.source === "UPLOAD" ? "上传后" : "手动"}
                  {r.triggered_by ? `·${r.triggered_by}` : ""}
                </span>
                <span className={r.status === "READY" ? "" : "text-destructive"}>
                  {r.status === "READY" ? `${r.staff_count} 人 / $${Math.round(r.total_gmv).toLocaleString()}` : r.status}
                </span>
              </div>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

function MonthlyView() {
  // 视图状态放模块级 store：切标签页/切路由回来不用重查
  const views = React.useSyncExternalStore(
    attributionView.subscribe,
    attributionView.getSnapshot,
    attributionView.getServerSnapshot,
  );
  const view = views["admin-monthly"];
  const { month, report, run, detail, refreshing, refreshSecs, refreshStartedAt, refreshProgress, refreshError } = view;

  // 已等待时间每秒本地走一次。服务端回调是「判完一片」才来一次，间隔可能几十秒，
  // 光靠它刷新会让人以为卡死（之前就一直停在 0:00）。
  const [, tick] = React.useState(0);
  React.useEffect(() => {
    if (!refreshing) return;
    const t = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, [refreshing]);
  const waitedSecs = refreshStartedAt ? Math.max(0, Math.round((Date.now() - refreshStartedAt) / 1000)) : refreshSecs;
  const setMonth = (m: string) => attributionView.patch("admin-monthly", { month: m });
  const [loading, setLoading] = React.useState(false);
  const [loadErr, setLoadErr] = React.useState("");
  const [busy, setBusy] = React.useState<string | null>(null);
  const [detailLoading, setDetailLoading] = React.useState(false);

  /** 默认读该月最新快照（秒开）。 */
  const load = React.useCallback(async (m: string) => {
    if (!/^\d{4}-\d{2}$/.test(m)) return;
    setLoading(true);
    setLoadErr("");
    attributionView.patch("admin-monthly", { detail: null });
    try {
      const r = await snapshotApi.report(m);
      attributionView.patch("admin-monthly", { report: r.summary, run: r.run, loadedAt: Date.now() });
      if (!r.run) toast.info(`${m} 还没有归因快照，点「重新计算」生成一次（之后每晚会自动刷新）`);
    } catch (e) {
      setLoadErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  /** 按当下的飞书登记数据重跑该月全站点全人员归因，生成一条新快照。 */
  const refresh = async () => {
    if (!/^\d{4}-\d{2}$/.test(month)) return;
    attributionView.patch("admin-monthly", { refreshing: true, refreshStartedAt: Date.now(), refreshSecs: 0, refreshProgress: null, refreshError: null });
    try {
      await snapshotApi.refreshAsync(month, "MANUAL", (s, progress) =>
        attributionView.patch("admin-monthly", { refreshSecs: s, refreshProgress: progress ?? null }),
      );
      toast.success(`${month} 归因快照已更新`);
      await load(month);
    } catch (e) {
      toast.error(`重新计算失败：${(e as Error).message}`);
      attributionView.patch("admin-monthly", { refreshError: `${month} · ${(e as Error).message}` });
    } finally {
      attributionView.patch("admin-monthly", { refreshing: false, refreshProgress: null });
      // 不管前面成没成功都再读一次快照：收尾请求可能被网关掐断，但服务端已经把结果写完了，
      // 这时候只是前端拿不到返回值，不该让用户对着空页面。
      await load(month);
    }
  };

  // 自动加载改为「月份变化即读快照」（见下方数据就绪度），月份下拉切换即生效

  /** 下钻：直接查快照明细表，不重算。 */
  const drill = async (f: DrillFilter) => {
    const title = f.bucket ? (f.bucket === "PRODUCT_CARD" ? "商品卡明细" : f.bucket === "OTHER" ? "其他类型明细" : "无建联明细") : `${f.staff} 明细`;
    attributionView.patch("admin-monthly", { detail: { rows: [], title } });
    setDetailLoading(true);
    try {
      const r = await snapshotApi.detail({ run_id: run?.id, month, detail_for: f });
      attributionView.patch("admin-monthly", { detail: { rows: r.detail_rows ?? [], title } });
    } catch (e) {
      toast.error(`加载明细失败：${(e as Error).message}`);
    } finally {
      setDetailLoading(false);
    }
  };

  const exportVidSummary = async () => {
    setBusy("export");
    try {
      // 直接边下边转成表格行，不先攒一份对象数组——25 万行在浏览器里存两份，后半程必卡。
      const aoa: (string | number)[][] = [VID_SUMMARY_HEADER];
      const n = await exportApi.vidSummaryStream(month, (page, got) => {
        for (const r of page) {
          aoa.push([
            r.country, r.month, r.vid, r.account_name,
            r.staff, r.role, r.bucket, r.match_type,
            r.product_id, r.sku,
            r.gmv, r.cost, r.orders, r.roi ?? "", r.pv, r.clicks, r.ctr ?? "", r.cvr ?? "",
          ]);
        }
        toast.loading(`正在下载数据…已取 ${got.toLocaleString()} 行`, { id: "vid-export" });
      });
      if (!n) { toast.dismiss("vid-export"); toast.warning("没有可导出的数据"); return; }

      toast.loading(`正在生成 Excel（${n.toLocaleString()} 行），大文件需要十几秒…`, { id: "vid-export" });
      // 让 toast 先渲染出来，再进同步的表格生成——否则用户看到的是「卡住」
      await new Promise((res) => setTimeout(res, 50));
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "VID汇总");
      XLSX.writeFile(wb, exportName(`VID汇总-${month}.xlsx`));
      toast.dismiss("vid-export");
      toast.success(`导出完成：${n.toLocaleString()} 行`);
    } catch (e) {
      toast.dismiss("vid-export");
      toast.error(`导出失败：${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  const [histRun, setHistRun] = React.useState("");
  const doHistory = async (kind: "old" | "editors") => {
    setBusy(`hist-${kind}`);
    setHistRun(kind === "old" ? "读旧建联表…" : "读离职剪辑…");
    const done = (text: string, tone: DoneTone) => recordManual(`hist-${kind}`, tone, text);
    try {
      if (kind === "old") {
        const r = await syncCreators(({ remaining }) => setHistRun(remaining.length ? "读旧建联表…" : "解析归属中…"), ["达人建联表（旧）"]);
        const skipped = Object.entries((r as { old_sheet_skipped?: Record<string, number> }).old_sheet_skipped ?? {});
        done(`旧建联表完成 · 归属 ${r.ownership_keys} 键${skipped.length ? ` · 跳过不在人员表：${skipped.map(([n, c]) => `${n} ${c}`).join("、")}` : ""}`, "ok");
      } else {
        const r = await invokeFn<{ upserted: number; other_rows: number; missing_sheets: string[] }>("feishu-read-editors", {}, { timeout: 300000 });
        done(`离职剪辑完成 · 其他同事 ${r.other_rows} 条 VID · 剪辑 VID 共写入 ${r.upserted}${r.missing_sheets?.length ? ` · 缺 ${r.missing_sheets.join("、")}` : ""}`, r.missing_sheets?.length ? "warn" : "ok");
      }
    } catch (e) {
      done(`${kind === "old" ? "旧建联表" : "离职剪辑"}失败 · ${(e as Error).message}`, "bad");
    } finally {
      setHistRun("");
      setBusy(null);
    }
  };

  const doSync = async (kind: "creators" | "targets" | "handovers" | "progress") => {
    setBusy(kind);
    const t0 = Date.now();
    // 进度 / 结果显示在该行按钮左侧（1202.462，原右下角弹窗）
    const say = (text: string, tone: SyncTone = "run") => {
      setSyncMsg((m) => ({ ...m, [kind]: { text, tone, t0 } }));
      if (tone !== "run" && kind !== "progress") recordManual(kind, tone, text);
    };
    say("同步中…");
    try {
      if (kind === "creators") {
        // 分片跑：每跑完一批 sheet 更新一次进度
        const r = await syncCreators(({ processed, remaining, round }) => {
          const n = processed.length + remaining.length;
          say(`第 ${round} 批 · 已处理 ${processed.length}/${n} 个表${remaining.length ? "" : " · 解析归属中"}`);
        });
        say(`完成 · 登记 ${r.registry_rows} 行（VID ${r.registry_vid_rows ?? "?"}）· 归属 ${r.ownership_keys} 键 · 待审查 ${r.reviews_open}`, "ok");
        if (r.missing_sheets.length) toast.warning(`缺少 sheet：${r.missing_sheets.join("、")}`);
        // 飞书把 VID 列当数字返回时，19 位 VID 超出 JS 2^53 精度会被静默改写成末尾补 0 的错值，
        // 正则照样通过但永远匹配不上——这类单元格已被丢弃，必须让用户去改列格式。
        if (r.vid_precision_lost) {
          toast.error(
            `有 ${r.vid_precision_lost} 个 VID 单元格被飞书当成数字返回、超出精度已被改写成错值（已丢弃不入库）。请把飞书建联表 P 列 / 授权记录 Q 列 / 剪辑表 G 列设为「文本」格式后重新同步，否则这些 VID 永远归因不上。`,
            { duration: 15000 },
          );
        }
        if (r.follower_rows) {
          toast.info(`顺带读到 ${r.follower_rows} 行达人粉丝量（已入库，前台暂不展示）`);
        }
        if (r.cjk_sites?.length) {
          const sample = r.cjk_sites.slice(0, 6).map((c) => `${c.site}(${c.rows})`).join("、");
          toast.error(
            `建联/剪辑表里有汉字站点写法：${sample}。站点统一用英文简写（PH / TH / VN / MX-AR / US…），含汉字的行永远匹配不上，请到飞书改正后重新同步。`,
            { duration: 15000 },
          );
        }
        if (!r.registry_vid_rows) {
          toast.warning("本次同步没有读到任何有效 VID：VID 强匹配这一层会完全失效，只能靠昵称路径归因。");
        }
      } else if (kind === "targets") {
        const r = await feishuAction<{ upserted: number; skipped: string[] }>("sync-targets");
        say(`完成 · ${r.upserted} 条${r.skipped?.length ? ` · 跳过 ${r.skipped.length}` : ""}`, r.upserted ? "ok" : "warn");
        if (r.skipped?.length) toast.warning(`跳过：${r.skipped.join("；")}`);
      } else if (kind === "handovers") {
        const r = await feishuAction<{ synced: number; permissions?: number; skipped: string[] }>("sync-handovers");
        say(
          `完成 · 交接 ${r.synced} 条${r.permissions != null ? ` · 站点负责 ${r.permissions} 条` : ""}${r.skipped?.length ? ` · 跳过 ${r.skipped.length}` : ""}`,
          "ok",
        );
        if (r.skipped?.length) toast.warning(`跳过：${r.skipped.join("；")}`);
      } else {
        const r = await feishuAction<{ appended: number }>("write-progress", { month });
        say(`完成 · 回写 ${r.appended} 行`, "ok");
      }
    } catch (e) {
      say(`失败 · ${(e as Error).message}`, "bad");
    } finally {
      setBusy(null);
      if (kind === "progress") loadSyncState();
    }
  };

  const [syncMsg, setSyncMsg] = React.useState<Record<string, { text: string; tone: SyncTone; t0: number }>>({});
  // 圆点：定时（每晚 23:00）与手动同步取较新一次（1225.794）+ 该月最近一次回写（1203.539）
  const [syncState, setSyncState] = React.useState<{ nightly: StateRow; progress: StateRow } | null>(null);
  const loadSyncState = React.useCallback(() => {
    feishuAction<{ nightly: StateRow; progress: StateRow }>("sync-status", { month })
      .then(setSyncState)
      .catch(() => setSyncState(null)); // 函数未部署时保持灰点
  }, [month]);
  React.useEffect(() => { loadSyncState(); }, [loadSyncState]);
  // 手动同步结果存库，刷新后仍在；本页刚完成的先直接显示，不等存库
  const [manual, setManual] = React.useState<Partial<Record<ManualSyncKind, SyncResult | null>>>({});
  const mergeManual = (rows: Partial<Record<ManualSyncKind, SyncResult | null>>) =>
    setManual((m) => {
      const out = { ...m };
      for (const k of Object.keys(rows) as ManualSyncKind[]) out[k] = newerSync(m[k], rows[k]);
      return out;
    });
  React.useEffect(() => {
    callSyncStatus().then((r) => mergeManual(r.manual)).catch(() => undefined); // 读不到时按定时结果显示
  }, []);
  const recordManual = (kind: ManualSyncKind, tone: DoneTone, text: string) => {
    mergeManual({ [kind]: { tone, text, at: new Date().toISOString() } });
    callSyncStatus({ kind, tone, text }).catch((e) => toast.warning(`同步结果未存库，刷新后不显示：${(e as Error).message}`));
  };
  const fmtTime = (iso: string) => new Date(iso).toLocaleString("zh-CN", { hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const histLast = [manual["hist-old"], manual["hist-editors"]].filter((x): x is SyncResult => !!x);
  const histTone = histLast.some((x) => x.tone === "bad") ? "bad" : histLast.some((x) => x.tone === "warn") ? "warn" : histLast.length ? "ok" : "idle";
  const [, setTick] = React.useState(0);
  React.useEffect(() => {
    if (!busy) return;
    const h = setInterval(() => setTick((x) => x + 1), 1000);
    return () => clearInterval(h);
  }, [busy]);
  const SyncNote = ({ k }: { k: string }) => {
    const m = syncMsg[k];
    if (!m) return null;
    const secs = Math.floor((Date.now() - m.t0) / 1000);
    const cls = m.tone === "ok" ? "text-emerald-700 dark:text-emerald-400" : m.tone === "bad" ? "text-destructive" : m.tone === "warn" ? "text-amber-600" : "text-muted-foreground";
    return (
      <div role="status" aria-live="polite" className={`truncate text-xs ${cls}`} title={m.text}>
        {m.text}{m.tone === "run" ? ` · ${secs}s` : ""}
      </div>
    );
  };

  // 近 4 个月最近一次快照失败的 → 顶部红条；上传记录 → 右侧矩阵
  const [toolsOpen, setToolsOpen] = React.useState(false);
  const [failed, setFailed] = React.useState<RunMeta[]>([]);
  const [uploads, setUploads] = React.useState<Awaited<ReturnType<typeof uploadApi.list>>["uploads"]>([]);
  React.useEffect(() => {
    const ms = Array.from({ length: 4 }, (_, i) => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - i - 1); return d.toISOString().slice(0, 7); });
    Promise.all(ms.map((m) => snapshotApi.runs(m, 1).then((r) => r.runs?.[0]).catch(() => undefined)))
      .then((rs) => setFailed(rs.filter((r): r is RunMeta => !!r && r.status === "FAILED")));
    uploadApi.list().then((r) => setUploads(r.uploads ?? [])).catch(() => undefined);
  }, [run?.id]);
  React.useEffect(() => { load(month); }, [load, month]);
  // 「同步全部并重算」进度：第 i 步 / 共 n 步：在做什么（重算这一步再叠加分片进度）
  const [allStep, setAllStep] = React.useState<{ i: number; n: number; label: string } | null>(null);
  const syncAll = async () => {
    const steps: Array<[string, () => Promise<unknown>]> = [
      ["同步达人登记（飞书建联表 / 剪辑表）", () => doSync("creators")],
      ["同步 GMV 目标 · 负责站点", () => doSync("targets")],
      ["同步站点交接", () => doSync("handovers")],
      ["同步人工白名单", () => feishuAction("sync-whitelist").catch((e) => toast.error(`白名单同步失败：${(e as Error).message}`))],
      [`重算 ${month} 归因快照`, () => refresh()],
    ];
    try {
      for (const [i, [label, fn]] of steps.entries()) {
        setAllStep({ i: i + 1, n: steps.length, label });
        await fn();
      }
      toast.success(`${month} 全部同步并重算完成`);
    } finally {
      setAllStep(null);
    }
  };

  const monthOpts = Array.from({ length: 14 }, (_, i) => {
    const d = new Date();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() - i);
    return d.toISOString().slice(0, 7);
  });
  // 中间列 w-full + max-w-0：长状态文字在列内截断（悬停看全文），不把右侧按钮挤出面板（1205.556）
  const rowCls = "border-t [&>td]:px-3 [&>td]:py-2 align-top [&>td:nth-child(2)]:w-full [&>td:nth-child(2)]:max-w-0";
  const Dot = ({ tone }: { tone: "ok" | "warn" | "bad" | "idle" }) => (
    <span className={`mt-1.5 inline-block h-2 w-2 rounded-full ${tone === "ok" ? "bg-emerald-500" : tone === "warn" ? "bg-amber-500" : tone === "bad" ? "bg-red-500" : "bg-muted-foreground/40"}`} />
  );
  const snapTone = !run ? "idle" : run.status === "READY" ? "ok" : run.status === "FAILED" ? "bad" : "warn";

  return (
    <div className="space-y-3">
      <PageLoading show={loading} error={loadErr} onRetry={() => void load(month)} />
      {failed.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-red-500/50 bg-red-500/5 px-3 py-2 text-sm text-red-700 dark:text-red-400">
          <Dot tone="bad" />
          {failed.map((f) => `${f.month} 最近一次快照失败（${f.finished_at ? new Date(f.finished_at).toLocaleString("zh-CN", { hour12: false }) : "—"}：${f.error ?? "无原因"}）`).join("；")}
          <Button size="sm" variant="outline" className="ml-auto h-7" onClick={() => { setMonth(failed[0].month); }}>切到 {failed[0].month}</Button>
        </div>
      )}
      <div className="grid gap-3 xl:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
        <div className="rounded-lg border">
          <div className="flex items-center gap-2 border-b bg-muted/40 px-3 py-2 text-sm font-medium">
            数据就绪度
            <select aria-label="月份" className="h-7 rounded-md border bg-background px-2 text-sm font-normal" value={month} onChange={(e) => setMonth(e.target.value)}>
              {monthOpts.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
            <Button size="sm" variant="outline" className="ml-auto h-7" onClick={syncAll} disabled={!!busy || refreshing || !!allStep}>
              <RefreshCw className={`mr-1 h-3.5 w-3.5 ${busy || allStep ? "animate-spin" : ""}`} />同步全部并重算
            </Button>
          </div>
          {allStep && (
            <div className="border-b bg-muted/20 px-3 py-1 text-xs text-muted-foreground" role="status" aria-live="polite">
              {allStep.i}/{allStep.n}：{allStep.label}
              {allStep.i === allStep.n && refreshProgress?.total
                ? ` · ${Math.round(((refreshProgress.total - refreshProgress.remaining) / refreshProgress.total) * 100)}%（剩 ${refreshProgress.remaining.toLocaleString()} / ${refreshProgress.total.toLocaleString()}${refreshProgress.country ? ` · ${refreshProgress.country}` : ""}）`
                : ""}
              {" · 请勿关闭本页"}
            </div>
          )}
          <table className="w-full text-sm">
            <tbody>
              <tr className={rowCls}>
                <td><Dot tone={run?.upload_count ? "ok" : "idle"} /></td>
                <td><div className="font-medium">广告数据</div><div className="text-xs text-muted-foreground">{run ? `${run.upload_count} 个批次 · ${run.raw_rows.toLocaleString()} 行 → ${run.agg_rows.toLocaleString()} 组` : "该月还没有快照"}</div></td>
                <td className="whitespace-nowrap text-right text-xs text-muted-foreground">上传在「Excel 上传」</td>
              </tr>
              {([
                ["creators", "达人登记", "飞书建联表 / 剪辑表 / 授权记录"],
                ["targets", "GMV 目标 · 负责站点", "绩效配置表左侧"],
                ["handovers", "站点交接", "绩效配置表右侧"],
              ] as const).map(([k, label, sub]) => {
                const st = syncRowStatus(k, syncState?.nightly, manual[k], fmtTime);
                return (
                <tr key={k} className={rowCls}>
                  <td><Dot tone={st.tone} /></td>
                  <td>
                    <div className="flex items-center gap-1 font-medium">{label}<SyncHelp kind={k} /></div>
                    <div className="text-xs text-muted-foreground">{sub}</div>
                    <div className={`truncate text-xs ${st.tone === "bad" ? "text-destructive" : st.tone === "warn" ? "text-amber-600" : "text-muted-foreground"}`} title={st.text}>{st.text}</div>
                    {busy === k && <SyncNote k={k} />}
                  </td>
                  <td className="whitespace-nowrap text-right"><Button size="sm" variant="outline" className="h-7" onClick={() => doSync(k)} disabled={!!busy}>{busy === k ? "同步中…" : "同步"}</Button></td>
                </tr>
                );
              })}
              <tr className={rowCls}>
                <td><Dot tone={histTone} /></td>
                <td>
                  <div className="flex items-center gap-1 font-medium">历史表<SyncHelp kind="history" /></div>
                  <div className="text-xs text-muted-foreground">达人建联表（旧） / 剪辑表「其他同事」</div>
                  {histLast.map((x) => (
                    <div key={x.text} className={`truncate text-xs ${x.tone === "bad" ? "text-destructive" : x.tone === "warn" ? "text-amber-600" : "text-muted-foreground"}`} title={x.text}>{fmtTime(x.at)} · {x.text}</div>
                  ))}
                  {histRun && <div className="truncate text-xs text-muted-foreground" role="status">{histRun}</div>}
                </td>
                <td className="whitespace-nowrap text-right space-x-1">
                  <Button size="sm" variant="outline" className="h-7" onClick={() => doHistory("old")} disabled={!!busy}>{busy === "hist-old" ? "同步中…" : "旧建联表"}</Button>
                  <Button size="sm" variant="outline" className="h-7" onClick={() => doHistory("editors")} disabled={!!busy}>{busy === "hist-editors" ? "同步中…" : "离职剪辑"}</Button>
                </td>
              </tr>
              <tr className={rowCls}>
                <td><Dot tone={snapTone} /></td>
                <td>
                  <div className="font-medium">归因快照</div>
                  <div className="text-xs text-muted-foreground">
                    {refreshing
                      ? `重算中 ${Math.floor(waitedSecs / 60)}:${String(waitedSecs % 60).padStart(2, "0")}${refreshProgress?.total ? ` · ${Math.round(((refreshProgress.total - refreshProgress.remaining) / refreshProgress.total) * 100)}%` : ""}`
                      : run
                        ? `${run.status} · ${run.finished_at ? new Date(run.finished_at).toLocaleString("zh-CN", { hour12: false }) : "—"}（${run.source === "CRON" ? "每晚自动" : run.source === "UPLOAD" ? "上传后" : "手动"}）`
                        : "无"}
                  </div>
                  {!refreshing && refreshError?.startsWith(`${month} · `) && (
                    <div className="text-xs text-destructive">重算失败：{refreshError.slice(month.length + 3)}</div>
                  )}
                </td>
                <td className="whitespace-nowrap text-right"><RunHistory month={month} /><Button size="sm" variant="outline" className="h-7" onClick={refresh} disabled={loading || refreshing}>重算</Button></td>
              </tr>
              <tr className={rowCls}>
                <td><Dot tone={syncState?.progress?.last_synced_at ? "ok" : "idle"} /></td>
                <td><div className="flex items-center gap-1 font-medium">回写飞书进度<SyncHelp kind="progress" /></div><div className="truncate text-xs text-muted-foreground" title={syncState?.progress?.note ?? undefined}>绩效统计记录 sheet{syncState?.progress?.last_synced_at ? ` · 最近 ${fmtTime(syncState.progress.last_synced_at)}（${syncState.progress.note ?? ""}）` : " · 本月未回写"}</div><SyncNote k="progress" /></td>
                <td className="whitespace-nowrap text-right"><Button size="sm" variant="outline" className="h-7" onClick={() => doSync("progress")} disabled={!!busy || !report}>回写</Button></td>
              </tr>
              <tr className={rowCls}>
                <td />
                <td><div className="flex items-center gap-1 font-medium">唯一 VID 汇总<SyncHelp kind="export" /></div><div className="text-xs text-muted-foreground">按国家 × VID × 商品导出</div></td>
                <td className="text-right"><Button size="sm" variant="outline" className="h-7" onClick={exportVidSummary} disabled={!!busy || !report}><Download className="mr-1 h-3.5 w-3.5" />导出</Button></td>
              </tr>
            </tbody>
          </table>
        </div>
        <div className="rounded-lg border">
          <div className="border-b bg-muted/40 px-3 py-2 text-sm font-medium">上传状态（站点 × 月）</div>
          <div className="p-2"><UploadStatusMatrix history={uploads} /></div>
        </div>
      </div>

      {/* 工具区展开后才挂载：里面的站点错配、无建联趋势等是重查询，折叠时也自动请求会和同步/重算抢资源、超时报错（1201.432） */}
      <details className="rounded-lg border px-3 py-2 text-sm" onToggle={(e) => setToolsOpen((e.target as HTMLDetailsElement).open)}>
        <summary className="cursor-pointer text-muted-foreground">工具：数据准备明细 · 身份与区间预演 · 归因明细下钻 · 内容类型 · 站点错配 · 诊断 · 对账</summary>
        {toolsOpen && <div className="mt-3 space-y-4">
          <DataPrepPanel month={month} />
          <IdentityPreviewPanel />
          {report ? (
            <>
              <ProgressBoard report={report} mode="admin" onDrill={drill} />
              {detail ? <DetailTable rows={detail.rows} loading={detailLoading} title={detail.title} /> : null}
              {report.by_type?.length ? <TypeMixPanel rows={report.by_type} /> : null}
              <SiteMismatchTable month={month} />
            </>
          ) : null}
          <DiagnosePanel month={month} />
          <ReconcilePanel month={month} />
        </div>}
      </details>
    </div>
  );
}

function UploadResultView() {
  const [result, setResult] = React.useState<{ viewing: Viewing; summary: AttributionReport } | null>(null);
  const [detail, setDetail] = React.useState<{ rows: DetailRow[]; title: string } | null>(null);
  const [detailLoading, setDetailLoading] = React.useState(false);
  const [tab, setTab] = React.useState("monthly");

  // 「Excel 上传」TAB 每次挂载都会把已有结果再推一次；只有新结果（summary 换了）才跳到「归因结果」，否则切回上传 TAB 会被立刻弹走
  const lastSummaryRef = React.useRef<AttributionReport | null>(null);
  const onResult = React.useCallback((r: { viewing: Viewing; summary: AttributionReport } | null) => {
    setResult(r);
    if (!r) return;
    if (r.summary === lastSummaryRef.current) return;
    lastSummaryRef.current = r.summary;
    setDetail(null);
    setTab("result");
  }, []);

  const drill = async (f: DrillFilter) => {
    if (!result) return;
    const title = f.bucket ? (f.bucket === "PRODUCT_CARD" ? "商品卡明细" : f.bucket === "OTHER" ? "其他类型明细" : "无建联明细") : `${f.staff} 明细`;
    setDetail({ rows: [], title });
    setDetailLoading(true);
    try {
      const v = result.viewing;
      const r = v.kind === "upload"
        ? await uploadApi.get({ upload_id: v.id, detail_for: f })
        : await uploadApi.get({ month: v.month, merged: true, detail_for: f });
      setDetail({ rows: r.detail_rows ?? [], title });
    } catch (e) {
      toast.error(`加载明细失败：${(e as Error).message}`);
    } finally {
      setDetailLoading(false);
    }
  };

  return (
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList className={ABOVE_MASK}>
        <TabsTrigger value="monthly">月度进度</TabsTrigger>
        <TabsTrigger value="upload">Excel 上传</TabsTrigger>
        <TabsTrigger value="review">审查与回写</TabsTrigger>
        <TabsTrigger value="result">归因结果</TabsTrigger>
        <TabsTrigger value="whitelist">人工白名单</TabsTrigger>
      </TabsList>
      <TabsContent value="monthly" className="mt-4">
        <MonthlyView />
      </TabsContent>
      <TabsContent value="upload" className="mt-4">
        <UploadView onResult={onResult} />
      </TabsContent>
      <TabsContent value="review" className="mt-4">
        {/* 人员名单从当月报表里取：导出的 Excel 要把合法同事名列进「可选值」页，填错才好当场拦下 */}
        <ReviewPanel staffNames={Array.from(new Set((result?.summary?.staff ?? []).map((s) => s.staff_name)))} />
      </TabsContent>
      <TabsContent value="whitelist" className="mt-4">
        <WhitelistPanel />
      </TabsContent>
      <TabsContent value="result" className="mt-4 space-y-4">
        {/* 先放查询：这个 tab 最常用的问题是「这条 VID / 这个达人到底算给了谁」，
            而不是「再看一遍上传结果」—— 上传结果在没上传时本来就是空的 */}
        <AttributionLookupPanel />
        {result ? (
          <>
            <div className="text-sm font-medium">
              归因结果：{result.viewing.kind === "upload" ? result.viewing.label : `${result.viewing.month} 全站点合并`}
            </div>
            <ProgressBoard report={result.summary} mode="admin" onDrill={drill} />
            {detail ? <DetailTable rows={detail.rows} loading={detailLoading} title={detail.title} /> : null}
          </>
        ) : null}
      </TabsContent>
    </Tabs>
  );
}

function GmvAttributionAdminPage() {
  return (
    <div className="space-y-4">
      <UploadResultView />
    </div>
  );
}

