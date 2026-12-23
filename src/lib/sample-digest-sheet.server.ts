// 申样快过期明细写飞书表（1218.691；1218.692 改一行一个达人，SKU 格「已通过：…\n待审批：…」）：每轮整表覆盖（表头保留），最急在上；只写 SHEET_TOKEN 里的 SHEET_ID 这一个 sheet。
// 表头：表为空 → 写 DEFAULT_HEADER；已有表头 → 按列名对齐（planColumns），对不上的列本轮留空。
import { planColumns, sheetRows, SHEET_ID, SHEET_TOKEN, type CreatorRow } from "./sample-digest";

const FS = "https://open.feishu.cn/open-apis";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function feishuToken(): Promise<string> {
  const app_id = process.env.FEISHU_APP_ID, app_secret = process.env.FEISHU_APP_SECRET;
  if (!app_id || !app_secret) throw new Error("服务端未读到 FEISHU_APP_ID / FEISHU_APP_SECRET");
  const r = await fetch(`${FS}/auth/v3/tenant_access_token/internal`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ app_id, app_secret }),
  });
  const j = (await r.json()) as { code: number; msg: string; tenant_access_token?: string };
  if (j.code !== 0 || !j.tenant_access_token) throw new Error(`飞书 token：${j.code} ${j.msg}`);
  return j.tenant_access_token;
}

export async function fs<T>(tok: string, method: string, path: string, body?: unknown): Promise<T> {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(FS + path, {
      method, headers: { "Content-Type": "application/json; charset=utf-8", Authorization: `Bearer ${tok}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const j = (await r.json().catch(() => ({ code: -1, msg: `HTTP ${r.status}` }))) as { code: number; msg: string; data?: T };
    if (j.code === 90235 || r.status === 429) { await sleep(2000 * (i + 1)); continue; }
    if (j.code !== 0) throw new Error(`飞书 ${path.split("?")[0]}：${j.code} ${j.msg}`);
    return j.data as T;
  }
  throw new Error(`飞书 ${path}：限流重试用完`);
}

const colName = (i: number): string => (i < 26 ? String.fromCharCode(65 + i) : colName(Math.floor(i / 26) - 1) + String.fromCharCode(65 + (i % 26)));

export async function writeDigestSheet(items: CreatorRow[], now: number): Promise<{ rows: number; cleared: number; header: "written" | "kept" }> {
  const tok = await feishuToken();
  const ss = SHEET_TOKEN, sid = SHEET_ID;
  const q = await fs<{ sheets: { sheet_id: string; grid_properties?: { row_count?: number; column_count?: number } }[] }>(
    tok, "GET", `/sheets/v3/spreadsheets/${ss}/sheets/query`,
  );
  const meta = q.sheets.find((x) => x.sheet_id === sid);
  if (!meta) throw new Error(`飞书表里没有 sheet ${sid}`);
  const gridRows = Math.max(meta.grid_properties?.row_count ?? 1, 1);
  const gridCols = Math.max(meta.grid_properties?.column_count ?? 1, 1);

  // 读现有内容：表头 + 最后一行非空数据的位置（本轮行数变少时把多出来的旧行清空）
  const readCols = Math.min(Math.max(gridCols, 12), 60);
  const d = await fs<{ valueRange: { values: unknown[][] | null } }>(
    tok, "GET", `/sheets/v2/spreadsheets/${ss}/values/${encodeURIComponent(`${sid}!A1:${colName(readCols - 1)}${gridRows}`)}?valueRenderOption=ToString`,
  );
  const old = d.valueRange.values ?? [];
  let oldLast = 1;
  old.forEach((r, i) => { if (i > 0 && (r ?? []).some((c) => c !== null && String(c).trim() !== "")) oldLast = i + 1; });

  const plan = planColumns(old[0] ?? []);
  const rows = sheetRows(items, plan.cols, now);
  const width = plan.header.length;
  const lastRow = rows.length + 1;
  const endRow = Math.max(lastRow, oldLast);

  if (endRow > gridRows) await fs(tok, "POST", `/sheets/v2/spreadsheets/${ss}/dimension_range`, { dimension: { sheetId: sid, majorDimension: "ROWS", length: endRow - gridRows } });
  if (width > gridCols) await fs(tok, "POST", `/sheets/v2/spreadsheets/${ss}/dimension_range`, { dimension: { sheetId: sid, majorDimension: "COLUMNS", length: width - gridCols } });

  const L = colName(width - 1);
  if (plan.writeHeader) {
    await fs(tok, "POST", `/sheets/v2/spreadsheets/${ss}/values_batch_update`, { valueRanges: [{ range: `${sid}!A1:${L}1`, values: [plan.header] }] });
  }
  const blank = Array.from({ length: width }, () => "");
  const all = [...rows, ...Array.from({ length: endRow - lastRow }, () => blank)];
  for (let i = 0; i < all.length; i += 1000) {
    const part = all.slice(i, i + 1000);
    await fs(tok, "POST", `/sheets/v2/spreadsheets/${ss}/values_batch_update`, {
      valueRanges: [{ range: `${sid}!A${i + 2}:${L}${i + 1 + part.length}`, values: part }],
    });
  }
  return { rows: rows.length, cleared: endRow - lastRow, header: plan.writeHeader ? "written" : "kept" };
}
