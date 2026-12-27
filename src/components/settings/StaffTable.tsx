import { useState } from "react";
import { PadRows, PagerBar, usePagedRows } from "@/components/PagedTable";
import { Plus, Trash2, Save, Pencil, Check, X, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { toast } from "sonner";
import type { StaffSheet } from "@/lib/types";
import { refreshStaff, useStaff } from "@/lib/store";
import { HelpTip, Bullets } from "@/components/gmv-max/HelpTip";
import { sgToday } from "@/lib/date-range";
import { PageLoading } from "@/components/Loading";

export function StaffTable() {
  const { staff, save, loading, error } = useStaff();
  // 首次没读到名单：保存是整表替换，此时新增会清掉其他人
  const noList = loading || (!!error && !staff.length);
  const [drafts, setDrafts] = useState<StaffSheet[] | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  // 离职（停用）排最后，只影响显示、不改保存顺序；按已保存的状态排，拨开关时该行不会马上跳走，保存后才归位
  const left = new Set(staff.filter((r) => !r.active).map((r) => r.id));
  const all = drafts ?? staff;
  const rows = [...all.filter((r) => !left.has(r.id)), ...all.filter((r) => left.has(r.id))];
  const dirty = drafts !== null;

  const startEdit = () => setDrafts([...staff]);

  const handleAdd = () => {
    const next: StaffSheet = {
      id: crypto.randomUUID(),
      name: "",
      sheet_name: "",
      active: true,
      role: "BD",
    };
    setDrafts([...(drafts ?? staff), next]);
    pg.setPage(Math.floor(rows.filter((r) => !left.has(r.id)).length / pg.pageSize)); // 新行在启用人员的最后一个
    setEditingId(next.id);
  };


  const updateRow = (id: string, patch: Partial<StaffSheet>) => {
    const base = drafts ?? staff;
    setDrafts(base.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const removeRow = (id: string) => {
    const base = drafts ?? staff;
    setDrafts(base.filter((r) => r.id !== id));
    if (editingId === id) setEditingId(null);
  };

  const handleSave = async () => {
    if (!drafts) return;
    // sheet_name 允许留空（留空 = 用配置表的模板按姓名生成），所以这里只要求姓名非空。
    // 以前连 sheet_name 一起要求，会把「想用模板」的行在保存时悄悄丢掉。
    const submitted = drafts;
    const cleaned = drafts.filter((r) => r.name.trim());
    // 立刻收起「取消」、行归位，写库在后台进行
    setDrafts(null);
    setEditingId(null);
    try {
      await save(cleaned);
      toast.success(`已保存 ${cleaned.length} 位人员`);
    } catch (e) {
      // 没存上：把这次的改动放回来，可直接重试；期间又改过的以新改动为准
      setDrafts((cur) => cur ?? submitted);
      toast.error(`保存失败：${(e as Error).message}`);
    }
  };

  // 分页（全站规范 12-19 / 12-24）
  const pg = usePagedRows(rows, { fallbackRow: 49 });
  return (
    <Card className="h-full">
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base">人员表</CardTitle>
        <Button size="sm" variant="outline" onClick={handleAdd} disabled={noList}>
          <Plus className="h-4 w-4 mr-1" />
          新增
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        <PageLoading show={loading} error={error} onRetry={() => void refreshStaff().catch(() => {})} />
        <div ref={pg.wrapRef} className="border rounded-md">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>姓名</TableHead>
                <TableHead>sheet名</TableHead>
                <TableHead className="w-24">角色</TableHead>
                <TableHead className="w-40">飞书表格</TableHead>
                <TableHead className="w-16">启用</TableHead>
                <TableHead className="w-40">
                  <span className="inline-flex items-center gap-1">离职日
                    <HelpTip label="离职日"><Bullets items={["= 最后工作日", "当月有一天在职 → 当月照常显示", "离职次月起 → 灰色、收进折叠栏", "没填 → 所有月份按离职显示"]} /></HelpTip>
                  </span>
                </TableHead>
                <TableHead className="w-20 text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="h-20 text-center text-sm text-muted-foreground">
                    {loading ? "" : error ? "读取失败" : "暂无人员，点击「新增」添加"}
                  </TableCell>
                </TableRow>
              ) : (

                pg.rows.map((row) => {
                  const isEditing = editingId === row.id;
                  return (
                    <TableRow key={row.id} className={row.active ? undefined : "bg-muted/50 text-muted-foreground"}>
                      <TableCell>
                        {isEditing ? (
                          <Input
                            value={row.name}
                            onChange={(e) => updateRow(row.id, { name: e.target.value })}
                            placeholder="张三"
                            className="h-8"
                          />
                        ) : (
                          row.name || <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell>
                        {isEditing ? (
                          <Input
                            value={row.sheet_name}
                            onChange={(e) => updateRow(row.id, { sheet_name: e.target.value })}
                            placeholder="留空 = 按模板生成"
                            className="h-8"
                          />
                        ) : row.sheet_name ? (
                          row.sheet_name
                        ) : row.resolved_sheet_name ? (
                          // 留空的人，把模板算出来的真实名字显示出来 —— 否则这一格是个「—」，
                          // 没人知道系统到底去读了哪张 sheet
                          <span className="text-muted-foreground">
                            {row.resolved_sheet_name}
                            <span className="ml-1 text-[10px]">（模板）</span>
                          </span>
                        ) : (
                          <span className="text-destructive text-xs">未配置（模板也生成不出）</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <select
                          value={row.role ?? "BD"}
                          onChange={(e) => {
                            if (!dirty) startEdit();
                            updateRow(row.id, { role: e.target.value as "BD" | "EDITOR" });
                          }}
                          className="h-8 rounded-md border bg-background px-2 text-xs"
                        >
                          <option value="BD">BD</option>
                          <option value="EDITOR">剪辑</option>
                        </select>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {(row.role ?? "BD") === "BD"
                          ? "主表格（执行授权+归因）"
                          : "剪辑表格（仅归因）"}
                      </TableCell>
                      <TableCell>
                        <Switch
                          checked={row.active}
                          onCheckedChange={(v) => {
                            if (!dirty) startEdit();
                            // 停用时离职日先填今天，可改；重新启用清空
                            updateRow(row.id, { active: v, left_date: v ? null : row.left_date ?? sgToday() });
                          }}
                        />
                      </TableCell>
                      <TableCell>
                        {!row.active && (
                          <Input
                            type="date"
                            aria-label={`${row.name} 离职日`}
                            value={row.left_date ?? ""}
                            onChange={(e) => {
                              if (!dirty) startEdit();
                              updateRow(row.id, { left_date: e.target.value || null });
                            }}
                            className="h-8"
                          />
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="inline-flex gap-1">
                          {isEditing ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 w-7 p-0"
                              onClick={() => setEditingId(null)}
                            >
                              <Check className="h-4 w-4" />
                            </Button>
                          ) : (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 w-7 p-0"
                              onClick={() => {
                                if (!dirty) startEdit();
                                setEditingId(row.id);
                              }}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 w-7 p-0 text-destructive hover:text-destructive"
                            onClick={() => {
                              if (!dirty) startEdit();
                              removeRow(row.id);
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
              <PadRows n={pg.pad} cols={7} h={pg.padH} />
            </TableBody>
          </Table>
        </div>
        <PagerBar {...pg.nav} className="pt-0" info={`共 ${rows.length} 人`} />

        <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <Info className="h-3.5 w-3.5 mt-0.5 shrink-0" />
          <span>
            提示：sheet名必须与对应飞书表格（见「飞书表格」列）中的 Tab 名称完全一致，否则无法读取对应人员的数据。
            <b>留空则按「设置 → 飞书表名称」里的模板 + 姓名自动生成</b>（建联-{"{"}同事姓名{"}"} → 建联-阿南），
            飞书整批改名时改那一行模板即可，不用在这里一个个改；名字不规范的人在这里单独填。
            改了 sheet名 保存后，库里原有的数据会<b>自动跟着改名</b>，不会丢也不会留下重复。
            「执行授权」只读取 BD 角色的主表格，剪辑角色仅用于归因。
          </span>
        </div>

        <div className="flex justify-end gap-2">
          {dirty && (
            <Button variant="outline" size="sm" onClick={() => { setDrafts(null); setEditingId(null); }}>
              <X className="h-4 w-4 mr-1" />
              取消
            </Button>
          )}
          <Button size="sm" onClick={handleSave} disabled={!dirty}>
            <Save className="h-4 w-4 mr-1" />
            保存
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
