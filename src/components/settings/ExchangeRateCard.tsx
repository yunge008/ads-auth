// 汇率设置（全局）：usd_rate 语义 = 1 美元兑多少本币（如 THB 填 33）。
// 用于 GMV 归因折美元、申样审核达人 GMV 折美元等所有本币→美元换算；改了直接生效。
import * as React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Plus, RotateCw } from "lucide-react";
import { toast } from "sonner";
import { type ExchangeRateRec, exchangeRateApi } from "@/lib/attributionApi";
import { PageLoading } from "@/components/Loading";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Help } from "@/components/reviews/shared";

// 站点 → 币种清单。汇率按币种存，同币种的站点共用一行
const CURRENCY_SITES: Array<[currency: string, sites: string[]]> = [
  ["PHP", ["PH", "PH2", "PHL"]], ["THB", ["TH"]], ["VND", ["VN"]], ["MYR", ["MY"]], ["SGD", ["SG"]],
  ["MXN", ["MX-AR", "MX-NE", "MX-SJ"]], ["JPY", ["JP"]], ["USD", ["US"]],
  ["IDR", ["ID"]], ["BRL", ["BR"]], ["GBP", ["GB"]], ["EUR", ["DE", "ES", "FR", "IE", "IT"]],
];
// 固定显示的币种（负责人 2026-11-17 指定），即使表里还没有也显示一行，填了即创建；其余站点新增后才出现
const FIXED = new Set(["PHP", "THB", "VND", "MYR", "SGD", "MXN", "JPY", "USD"]);
const OTHER = "other"; // 非站点币种（如 CNY）

export function ExchangeRateCard() {
  const [rates, setRates] = React.useState<ExchangeRateRec[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [err, setErr] = React.useState("");
  const [saving, setSaving] = React.useState<string | null>(null);
  const [newSite, setNewSite] = React.useState("");
  const [newCurrency, setNewCurrency] = React.useState("");
  const [newRate, setNewRate] = React.useState("");

  const reload = React.useCallback(async () => {
    setLoading(true);
    setErr("");
    try {
      const { rates } = await exchangeRateApi.list();
      setRates(rates ?? []);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);
  React.useEffect(() => { reload(); }, [reload]);

  const save = async (currency: string, usd_rate: number, enabled: boolean) => {
    setSaving(currency);
    try {
      await exchangeRateApi.save({ currency, usd_rate, enabled });
      toast.success(`${currency} 已保存`);
      await reload();
    } catch (e) {
      toast.error(`保存失败：${(e as Error).message}`);
    } finally {
      setSaving(null);
    }
  };

  const pickSite = (site: string) => {
    const cur = CURRENCY_SITES.find(([, sites]) => sites.includes(site))?.[0] ?? "";
    setNewSite(site);
    setNewCurrency(cur);
    // 同币种已有汇率 → 带出现值，避免以为要另填一份
    const old = rates.find((r) => r.currency === cur)?.usd_rate;
    setNewRate(old ? String(old) : "");
  };
  const exists = rates.some((r) => r.currency === newCurrency.trim().toUpperCase());

  const addNew = async () => {
    const currency = newCurrency.trim().toUpperCase();
    const rate = Number(newRate);
    if (!currency) { toast.error("先选站点或填币种"); return; }
    if (currency === "USD") { toast.error("USD 固定为 1"); return; }
    if (!isFinite(rate) || rate <= 0) { toast.error("汇率必须为正数"); return; }
    await save(currency, rate, true);
    setNewSite("");
    setNewCurrency("");
    setNewRate("");
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-1.5 text-base">
          汇率设置
          <TooltipProvider delayDuration={100}><Help label="汇率口径" text={["美元 = 本币金额 ÷ 汇率（GMV 归因、申样审核等共用）", "同币种的站点共用一个汇率", "直接生效，不保留历史版本"]} /></TooltipProvider>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <PageLoading show={loading} error={err} onRetry={reload} />
        <div className="flex flex-wrap items-end gap-2">
          <Button size="sm" variant="outline" onClick={reload} disabled={loading}>
            <RotateCw className={`h-4 w-4 mr-1.5 ${loading ? "animate-spin" : ""}`} />刷新
          </Button>
          <div className="flex items-end gap-1.5">
            <Select value={newSite} onValueChange={pickSite}>
              <SelectTrigger aria-label="站点" className="h-8 w-36"><SelectValue placeholder="站点" /></SelectTrigger>
              <SelectContent>
                {CURRENCY_SITES.filter(([c]) => c !== "USD").flatMap(([c, sites]) => sites.map((x) => (
                  <SelectItem key={x} value={x}>{x} · {c}</SelectItem>
                )))}
                <SelectItem value={OTHER}>非站点币种</SelectItem>
              </SelectContent>
            </Select>
            {newSite === OTHER && (
              <Input aria-label="币种代码" value={newCurrency} onChange={(e) => setNewCurrency(e.target.value)} placeholder="CNY" className="h-8 w-20" />
            )}
            <Input aria-label="1 美元 = 多少本币" value={newRate} onChange={(e) => setNewRate(e.target.value)} placeholder="1 美元 = ?" className="h-8 w-28" />
            <Button size="sm" onClick={addNew} disabled={!!saving || !newSite}>
              <Plus className="h-4 w-4 mr-1.5" />{exists ? "更新" : "新增"}
            </Button>
          </div>
        </div>
        <div className="border rounded-md overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>站点</TableHead>
                <TableHead>币种</TableHead>
                <TableHead className="text-right">1 美元 = ? 本币</TableHead>
                <TableHead>启用</TableHead>
                <TableHead>更新人/时间</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {[
                ...CURRENCY_SITES.filter(([c]) => FIXED.has(c) || rates.some((r) => r.currency === c)).map(([cur, sites]) => ({
                  site: sites.join(" · "),
                  rate: rates.find((r) => r.currency === cur) ?? { currency: cur, usd_rate: cur === "USD" ? 1 : 0, enabled: false, updated_at: "", updated_by: null },
                })),
                ...rates.filter((r) => !CURRENCY_SITES.some(([c]) => c === r.currency)).map((r) => ({ site: "—", rate: r })),
              ].map(({ site, rate }) => (
                <RateRow key={rate.currency} site={site} rate={rate} onSave={save} saving={saving === rate.currency} />
              ))}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}

function RateRow({
  site, rate, onSave, saving,
}: {
  site: string;
  rate: ExchangeRateRec;
  onSave: (currency: string, usd_rate: number, enabled: boolean) => Promise<void>;
  saving: boolean;
}) {
  const isNew = !rate.updated_at; // 表里还没有：填了汇率即创建并启用
  const [val, setVal] = React.useState(rate.usd_rate ? String(rate.usd_rate) : "");
  React.useEffect(() => setVal(rate.usd_rate ? String(rate.usd_rate) : ""), [rate.usd_rate]);
  const isUsd = rate.currency === "USD" && !isNew;
  return (
    <TableRow>
      <TableCell>{site}</TableCell>
      <TableCell className="font-medium">{rate.currency}</TableCell>
      <TableCell className="text-right">
        <Input
          value={val}
          onChange={(e) => setVal(e.target.value)}
          onBlur={() => {
            const n = Number(val);
            if (isFinite(n) && n > 0 && (n !== rate.usd_rate || isNew)) onSave(rate.currency, n, isNew ? true : rate.enabled);
          }}
          disabled={isUsd || saving}
          placeholder={isNew ? "未设置" : ""}
          className="h-7 w-24 ml-auto text-right"
        />
      </TableCell>
      <TableCell>
        <Switch
          checked={rate.enabled}
          disabled={isUsd || isNew || saving}
          onCheckedChange={(v) => onSave(rate.currency, rate.usd_rate, v)}
        />
      </TableCell>
      <TableCell className="text-xs text-muted-foreground">
        {isNew ? "未设置" : `${rate.updated_by || "—"} · ${new Date(rate.updated_at).toLocaleString()}`}
      </TableCell>
    </TableRow>
  );
}
