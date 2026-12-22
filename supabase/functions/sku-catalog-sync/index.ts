// SKU 主表同步 + 与飞书「SKU匹配表-TK」比对（1215.621，负责人 2026-12-14 批准，平行跑一个月后再切换）。
// 计划：https://claude.ai/artifact/1H63J3MKo7LQqPC6m3uBxr
//
// actions（每晚由 /api/public/hooks/feishu-sync-cron 依次调用 api → compare；也可管理员口令手动调）：
//   api      11 个授权店 Search Products（202502，全部状态，每页 100）→ upsert sku_catalog 的接口列。
//            只读接口；每晚约 30–40 次调用。
//   compare  读源表 A–N + 比对 sheet 的 N「商家SKU修正」/ S「处理」→ 对「新增」商品补取详情（变体文字，每晚最多 DETAIL_MAX 个）
//            → 逐行比对 → 整张重写「SKU匹配表-TK-比对」→ 写回 sku_catalog 的飞书列 → 返回新 PID 清单（路由发飞书群）。
//   status   返回 sku_sync_state（计数历史）。
// 平行期不写源表、不改 sku_product_map（项目内功能照旧读飞书同步的数据）。
import { corsHeaders, getSpreadsheetToken, getTenantAccessToken, readRange, writeValues } from "../_shared/feishu.ts";
import { admin, checkAdminPasscode } from "../_shared/auth.ts";
import { cronAuthed } from "../_shared/cron.ts";
import { ttsCall } from "../_shared/tts.ts";
import {
  type ApiSku, compareAll, COMPARE_HEADER, compareSheetRow, costCoverage, parseSheetRow, type SheetRow, siteCode, stylePrefixesOf,
  summarize, verdictLabel,
} from "../_shared/sku-catalog.ts";

const FEISHU = "https://open.feishu.cn/open-apis";
const SOURCE_SHEETS = ["SKU匹配表-TK", "SKU匹配表"];
const COMPARE_SHEET = "SKU匹配表-TK-比对";
const INFO_SHEET = "商品信息表";
const DETAIL_MAX = 60; // 每晚最多补取多少个新商品的详情
const SOFT_MS = 110_000; // 函数墙钟 150 秒，留余量

type Shop = { shop_id: string; shop_cipher: string; region: string | null; app_code: string | null; access_token: string };
type DbRow = {
  country: string; sku_id: string; shop_id: string | null; product_id: string; product_name: string | null; seller_sku: string;
  variant: string | null; product_status: string | null; first_seen: string | null; detail_at: string | null;
  sku_override: string | null; decision: string | null; api_seen_at: string | null;
  verdict?: string | null; f_row?: number | null;
};

const sgtToday = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
const apiErr = (what: string, r: { code: number | null; message: string; request_id?: string }) =>
  `${what}：${r.code ?? "-"} ${r.message}${r.request_id ? `（${r.request_id}）` : ""}`;

async function loadShops(): Promise<Shop[]> {
  const { data, error } = await admin().from("tts_shops").select("shop_id,shop_cipher,region,app_code,access_token,status").eq("status", "ACTIVE");
  if (error) throw new Error(error.message);
  return (data ?? []) as Shop[];
}

async function loadCatalog(): Promise<DbRow[]> {
  const out: DbRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin().from("sku_catalog")
      .select("country,sku_id,shop_id,product_id,product_name,seller_sku,variant,product_status,first_seen,detail_at,sku_override,decision,api_seen_at,verdict,f_row")
      .order("country").order("sku_id").range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as DbRow[]));
    if ((data ?? []).length < 1000) break;
  }
  return out;
}

async function upsertChunks(rows: Record<string, unknown>[]) {
  for (let i = 0; i < rows.length; i += 1000) {
    const { error } = await admin().from("sku_catalog").upsert(rows.slice(i, i + 1000), { onConflict: "country,sku_id" });
    if (error) throw new Error(`写 sku_catalog 失败：${error.message}`);
  }
}

async function getState(): Promise<Record<string, unknown>> {
  const { data } = await admin().from("sku_sync_state").select("state").eq("id", "main").maybeSingle();
  return (data?.state ?? {}) as Record<string, unknown>;
}
async function setState(patch: Record<string, unknown>) {
  const cur = await getState();
  const { error } = await admin().from("sku_sync_state").upsert({ id: "main", state: { ...cur, ...patch }, updated_at: new Date().toISOString() });
  if (error) throw new Error(error.message);
}

// ── api：列出全部商品 ───────────────────────────────────────────────────────
type SearchResp = {
  products?: Array<{ id?: string; title?: string; status?: string; update_time?: number; skus?: Array<{ id?: string; seller_sku?: string }> }>;
  next_page_token?: string;
};
async function actionApi() {
  const started = Date.now();
  const shops = await loadShops();
  const existing = new Map((await loadCatalog()).map((r) => [`${r.country}|${r.sku_id}`, r]));
  const today = sgtToday();
  const now = new Date().toISOString();
  const rows: Record<string, unknown>[] = [];
  const perShop: Record<string, { products: number; skus: number; calls: number; error?: string }> = {};
  for (const shop of shops) {
    const site = siteCode(shop.region, shop.app_code);
    const st = (perShop[site] = { products: 0, skus: 0, calls: 0 } as { products: number; skus: number; calls: number; error?: string });
    let token = "";
    for (let page = 0; page < 200; page++) {
      if (Date.now() - started > SOFT_MS) { st.error = "超时未列完"; break; }
      const r = await ttsCall<SearchResp>({
        method: "POST", path: "/product/202502/products/search", accessToken: shop.access_token, shopCipher: shop.shop_cipher,
        query: { page_size: 100, page_token: token }, body: {},
      });
      st.calls++;
      if (r.code !== 0) { st.error = apiErr("products/search", r); break; }
      for (const p of r.data?.products ?? []) {
        if (!p.id) continue;
        st.products++;
        (p.skus ?? []).forEach((s, i) => {
          if (!s.id) return;
          st.skus++;
          const prev = existing.get(`${site}|${s.id}`);
          rows.push({
            country: site, sku_id: String(s.id), shop_id: shop.shop_id, product_id: String(p.id), product_name: p.title ?? null,
            // 变体只沿用接口详情取到的值（1218.696：防沿用被飞书值覆盖的变体）
            seller_sku: s.seller_sku ?? "", variant: prev?.detail_at ? prev.variant ?? null : null, product_status: p.status ?? null, sku_order: i,
            product_update_time: p.update_time ?? null, first_seen: prev?.first_seen ?? today, api_seen_at: now, updated_at: now,
          });
        });
      }
      token = r.data?.next_page_token ?? "";
      if (!token) break;
    }
  }
  // 同一 国家+SKU 只留一条（防接口分页重复）
  const dedup = new Map(rows.map((r) => [`${r.country}|${r.sku_id}`, r]));
  await upsertChunks([...dedup.values()]);
  const errors = Object.entries(perShop).filter(([, v]) => v.error).map(([k, v]) => `${k} ${v.error}`);
  await setState({ last_api_at: now, api_failed_sites: Object.entries(perShop).filter(([, v]) => v.error).map(([k]) => k) });
  return { ok: errors.length === 0, skus: dedup.size, shops: perShop, errors, elapsed_ms: Date.now() - started };
}

// ── compare：与飞书比对并重写比对 sheet ─────────────────────────────────────
type SheetMeta = { sheet_id: string; title: string; grid_properties?: { row_count?: number; column_count?: number } };
async function sheetsMeta(tok: string, st: string): Promise<SheetMeta[]> {
  const r = await fetch(`${FEISHU}/sheets/v3/spreadsheets/${st}/sheets/query`, { headers: { Authorization: `Bearer ${tok}` } });
  const j = await r.json();
  if (j.code !== 0) throw new Error(`查询 sheet 列表失败：${j.msg}`);
  return j.data?.sheets ?? [];
}
async function feishuPost(tok: string, path: string, body: unknown) {
  const r = await fetch(`${FEISHU}${path}`, {
    method: "POST", headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const j = await r.json();
  if (j.code !== 0) throw new Error(`${path} 失败：${j.msg ?? j.code}`);
  return j.data;
}
/** 比对 sheet 不存在就从源表复制一份（带格式与行数），再整张覆盖。 */
async function ensureCompareSheet(tok: string, st: string, sourceId: string, needRows: number): Promise<string> {
  let meta = (await sheetsMeta(tok, st)).find((s) => s.title === COMPARE_SHEET);
  if (!meta) {
    await feishuPost(tok, `/sheets/v2/spreadsheets/${st}/sheets_batch_update`, {
      requests: [{ copySheet: { source: { sheetId: sourceId }, destination: { title: COMPARE_SHEET } } }],
    });
    meta = (await sheetsMeta(tok, st)).find((s) => s.title === COMPARE_SHEET);
    if (!meta) throw new Error("复制比对 sheet 失败");
  }
  const rowCount = meta.grid_properties?.row_count ?? 0;
  const colCount = meta.grid_properties?.column_count ?? 0;
  if (rowCount < needRows) {
    for (let left = needRows - rowCount; left > 0; left -= 5000) {
      await feishuPost(tok, `/sheets/v2/spreadsheets/${st}/dimension_range`, {
        dimension: { sheetId: meta.sheet_id, majorDimension: "ROWS", length: Math.min(5000, left) },
      });
    }
  }
  if (colCount < COMPARE_HEADER.length) {
    await feishuPost(tok, `/sheets/v2/spreadsheets/${st}/dimension_range`, {
      dimension: { sheetId: meta.sheet_id, majorDimension: "COLUMNS", length: COMPARE_HEADER.length - colCount },
    });
  }
  return meta.sheet_id;
}

const colLetter = (n: number) => String.fromCharCode(64 + n); // 1..26

type Detail = { title?: string; skus?: Array<{ id?: string; sales_attributes?: Array<{ value_name?: string }> }> };

async function actionCompare() {
  const started = Date.now();
  const db = admin();
  const today = sgtToday();
  const tok = await getTenantAccessToken();
  const st = getSpreadsheetToken("FEISHU_SKU_SPREADSHEET_TOKEN");
  const metas = await sheetsMeta(tok, st);
  const source = SOURCE_SHEETS.map((n) => metas.find((s) => s.title === n)).find(Boolean);
  if (!source) throw new Error(`未找到 sheet：${SOURCE_SHEETS.join(" / ")}`);
  const state = await getState();

  // 1) 源表 A–N（ToString，防 19 位 ID 精度丢失）
  const raw = await readRange(tok, st, `${source.sheet_id}!A2:N`, 350);
  const sheetRows: SheetRow[] = [];
  raw.forEach((cells, i) => {
    const r = parseSheetRow(i + 2, (cells ?? []) as unknown[]);
    if (r) sheetRows.push(r);
  });

  // 2) 比对 sheet 上人工填的 N「商家SKU修正」/ S「处理」（以 国家+SKU ID 对应，回写到库）
  const cmpMeta = metas.find((s) => s.title === COMPARE_SHEET);
  const keep = new Map<string, { override?: string; decision?: string }>();
  if (cmpMeta) {
    const ad = await readRange(tok, st, `${cmpMeta.sheet_id}!A2:D`, 1200);
    const ns = await readRange(tok, st, `${cmpMeta.sheet_id}!N2:S`, 800);
    ad.forEach((cells, i) => {
      const c = (cells ?? []) as unknown[];
      const key = `${String(c[0] ?? "").trim().toUpperCase()}|${String(c[3] ?? "").trim()}`;
      const n = (ns[i] ?? []) as unknown[];
      const override = String(n[0] ?? "").trim();
      const decision = String(n[5] ?? "").trim();
      if (key !== "|" && (override || decision) && !keep.has(key)) keep.set(key, { override, decision });
    });
  }

  // 3) 库里的接口数据
  const catalog = await loadCatalog();
  const catBy = new Map(catalog.map((r) => [`${r.country}|${r.sku_id}`, r]));
  // 只认最近一次 api 步骤列到的行；某站点那次列表失败时，3 天内见过的仍算在（防误报「接口无」）
  // 时间一律转毫秒比：库返回「…+00:00」、JS 写的是「…Z」，按字符串比会全部判成旧（1218.xxx 修：12-17 首晚比对全部「接口无」）
  const lastApi = Date.parse(String(state.last_api_at ?? "")) || 0;
  const failedSites = new Set((state.api_failed_sites as string[] | undefined) ?? []);
  const threeDaysAgo = Date.now() - 3 * 86400_000;
  const apiRows = catalog.filter((r) => {
    const seen = r.api_seen_at ? Date.parse(r.api_seen_at) : NaN;
    if (!Number.isFinite(seen)) return false;
    return seen >= lastApi - 1000 || (failedSites.has(r.country) && seen >= threeDaysAgo);
  });
  const shops = await loadShops();
  const authorized = new Set(shops.map((s) => siteCode(s.region, s.app_code)));

  // 4) 「新增」商品补取详情（变体文字）
  const sheetKeys = new Set(sheetRows.map((r) => `${r.country}|${r.sku_id}`));
  const needDetail = new Map<string, { shop: Shop; country: string }>();
  const shopById = new Map(shops.map((s) => [s.shop_id, s]));
  for (const r of apiRows) {
    if (r.variant != null || r.product_status === "DELETED" || sheetKeys.has(`${r.country}|${r.sku_id}`)) continue;
    const shop = r.shop_id ? shopById.get(r.shop_id) : undefined;
    if (shop && !needDetail.has(r.product_id)) needDetail.set(r.product_id, { shop, country: r.country });
  }
  let detailFetched = 0;
  const detailErrors: string[] = [];
  const variantPatch: Record<string, unknown>[] = [];
  for (const [pid, { shop, country }] of needDetail) {
    if (detailFetched >= DETAIL_MAX || Date.now() - started > 60_000) break;
    const r = await ttsCall<Detail>({ method: "GET", path: `/product/202309/products/${pid}`, accessToken: shop.access_token, shopCipher: shop.shop_cipher });
    detailFetched++;
    if (r.code !== 0 || !r.data) { detailErrors.push(apiErr(`商品 ${pid}`, r)); continue; }
    const now = new Date().toISOString();
    for (const s of r.data.skus ?? []) {
      if (!s.id) continue;
      const variant = (s.sales_attributes ?? []).map((a) => a.value_name ?? "").filter(Boolean).join(", ");
      const row = catBy.get(`${country}|${s.id}`);
      if (row) {
        row.variant = variant;
        variantPatch.push({ country, sku_id: row.sku_id, product_id: row.product_id, variant, detail_at: now });
      }
    }
  }
  if (variantPatch.length) await upsertChunks(variantPatch);

  // 5) 比对
  const apiSkus: ApiSku[] = apiRows.map((r) => ({
    country: r.country, sku_id: r.sku_id, product_id: r.product_id, product_name: r.product_name, seller_sku: r.seller_sku,
    variant: r.variant, product_status: r.product_status, first_seen: r.first_seen,
  }));
  const rows = compareAll(apiSkus, sheetRows, authorized);
  const counts = summarize(rows);

  // 6) 整张重写比对 sheet
  const lastRows = Number(state.compare_rows ?? 0);
  const values = [COMPARE_HEADER, ...rows.map((r) => compareSheetRow(r, today, keep.get(r.key)))];
  const blank = COMPARE_HEADER.map(() => "");
  while (values.length < lastRows + 1) values.push(blank); // 清掉上次多出来的行
  const sid = await ensureCompareSheet(tok, st, source.sheet_id, values.length + 1);
  const lastCol = colLetter(COMPARE_HEADER.length);
  for (let i = 0; i < values.length; i += 1000) {
    const part = values.slice(i, i + 1000);
    await writeValues(tok, st, [{ range: `${sid}!A${i + 1}:${lastCol}${i + part.length}`, values: part }]);
  }

  // 7) 写回库：飞书行号 / 比对结果 / 人工修正与处理；源表独有的行（PHL 等）也存进来
  const now = new Date().toISOString();
  // 两组字段不同，分开写：同一批 upsert 里缺的列会被写成 null（1218.696）
  const patch: Record<string, unknown>[] = []; // 只改飞书侧字段
  const patchSheetOnly: Record<string, unknown>[] = []; // 接口从未见过的飞书行，整行写入
  // 只写有变化的行（1220.709：12-19 整批 1.9 万行回写触发 546 资源超限）
  const changed = (key: string, verdict: string, fRow: number | null, override: string | null, decision: string | null) => {
    const c = catBy.get(key);
    return !c || c.verdict !== verdict || (c.f_row ?? null) !== fRow || (c.sku_override ?? null) !== override || (c.decision ?? null) !== decision;
  };
  for (const r of rows) {
    if (r.verdict.kind === "dup") continue;
    const k = keep.get(r.key);
    const base = { verdict: verdictLabel(r.verdict) };
    if (!changed(r.key, base.verdict, r.sheet?.row ?? null, k?.override || r.sheet?.override || null, k?.decision || null)) continue;
    if (r.api) {
      patch.push({
        country: r.api.country, sku_id: r.api.sku_id, product_id: r.api.product_id, f_row: r.sheet?.row ?? null,
        f_seen_at: r.sheet ? now : null, sku_override: k?.override || r.sheet?.override || null, decision: k?.decision || null, ...base, updated_at: now,
      });
    } else if (r.sheet && r.sheet.sku_id && catBy.get(r.key)?.api_seen_at) {
      // 接口见过的行（如该站点这次列表失败）只更新飞书侧字段，不用飞书值覆盖接口列（1218.696）
      patch.push({
        country: r.sheet.country, sku_id: r.sheet.sku_id, product_id: catBy.get(r.key)!.product_id, f_row: r.sheet.row, f_seen_at: now,
        sku_override: k?.override || r.sheet.override || null, decision: k?.decision || null, ...base, updated_at: now,
      });
    } else if (r.sheet && r.sheet.sku_id) {
      patchSheetOnly.push({
        country: r.sheet.country, sku_id: r.sheet.sku_id, product_id: r.sheet.product_id, product_name: r.sheet.product_name,
        seller_sku: r.sheet.seller_sku, variant: r.sheet.variant, f_row: r.sheet.row, f_seen_at: now,
        sku_override: k?.override || r.sheet.override || null, decision: k?.decision || null, ...base, updated_at: now,
      });
    }
  }
  await upsertChunks(patch);
  await upsertChunks(patchSheetOnly);

  // 8) 新 PID：接口今天第一次出现、源表还没有（首次运行不提示，只报数）
  const firstRun = !state.initialized;
  const newRows = rows.filter((r) => r.verdict.kind === "api_only" && r.api?.first_seen === today);
  const byPid = new Map<string, { country: string; product_id: string; title: string; skus: string[] }>();
  for (const r of newRows) {
    const a = r.api!;
    const g = byPid.get(`${a.country}|${a.product_id}`) ?? { country: a.country, product_id: a.product_id, title: a.product_name ?? "", skus: [] };
    g.skus.push(a.seller_sku || `(SKU ${a.sku_id} 无商家SKU)`);
    byPid.set(`${a.country}|${a.product_id}`, g);
  }
  let infoAppended = 0;
  let infoAppendError = "";
  let infoUrl = "";
  let newProducts: Array<{ country: string; product_id: string; title: string; skus: string[]; no_cost: string[] }> = [];
  if (!firstRun && byPid.size) {
    const info = metas.find((s) => s.title === INFO_SHEET);
    if (info) infoUrl = `https://feishu.cn/sheets/${st}?sheet=${info.sheet_id}`;
    const keys = new Set<string>(); // 有成本的 SKU（B 列非空）
    const listed = new Set<string>(); // A 列已有（含之前追加、成本还空着的）
    let infoRows = 1; // 含表头的已用行数
    if (info) (await readRange(tok, st, `${info.sheet_id}!A2:B`, 2000)).forEach((c, i) => {
      const k = String((c ?? [])[0] ?? "").trim().toUpperCase();
      if (!k) return;
      listed.add(k);
      infoRows = i + 2;
      if (String((c ?? [])[1] ?? "").trim() !== "") keys.add(k);
    });
    const styles = stylePrefixesOf(keys);
    newProducts = [...byPid.values()].map((g) => ({
      ...g, no_cost: info ? [...new Set(g.skus.flatMap((s) => costCoverage(s, keys, styles)))] : [],
    }));
    // 1222.734（负责人 12-22）：缺成本的 SKU 追加到商品信息表最下方 A 列，D 列备注来源，B/C 留给负责人补
    if (info) {
      const add: string[][] = [];
      for (const p of newProducts) for (const sku of p.no_cost) {
        if (listed.has(sku)) continue;
        listed.add(sku);
        add.push([sku, "", "", `待补成本 · ${today} 接口新增 ${p.country} ${p.product_id}`]);
      }
      if (add.length) {
        try {
          const need = infoRows + add.length - Number(info.grid_properties?.row_count ?? 0);
          if (need > 0) {
            await feishuPost(tok, `/sheets/v2/spreadsheets/${st}/dimension_range`, {
              dimension: { sheetId: info.sheet_id, majorDimension: "ROWS", length: need + 50 },
            });
          }
          await writeValues(tok, st, [{ range: `${info.sheet_id}!A${infoRows + 1}:D${infoRows + add.length}`, values: add }]);
          infoAppended = add.length;
        } catch (e) {
          infoAppendError = (e as Error).message.slice(0, 200);
        }
      }
    }
  }

  const history = Array.isArray(state.history) ? (state.history as unknown[]) : [];
  history.push({ date: today, counts, detail_fetched: detailFetched });
  await setState({
    initialized: true, compare_sheet_id: sid, compare_rows: rows.length, last_compare_at: now, last_counts: counts,
    history: history.slice(-60), detail_pending: Math.max(0, needDetail.size - detailFetched),
  });
  return {
    ok: true, counts, compare_rows: rows.length, first_run: firstRun, new_products: newProducts,
    info_appended: infoAppended, info_append_error: infoAppendError || undefined,
    info_url: infoUrl || undefined,
    detail_fetched: detailFetched, detail_pending: Math.max(0, needDetail.size - detailFetched), detail_errors: detailErrors.slice(0, 10),
    sheet_url: `https://feishu.cn/sheets/${st}?sheet=${sid}`, elapsed_ms: Date.now() - started,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    if (!(await cronAuthed(req))) await checkAdminPasscode(req, "settings"); // 1221.712 收紧：会写飞书 SKU 匹配表，原「GMV Max 日报」权限即可调
    const b = (await req.json().catch(() => ({}))) as { action?: string };
    const action = b.action ?? "status";
    if (action === "api") return json(await actionApi());
    if (action === "compare") return json(await actionCompare());
    if (action === "status") return json({ ok: true, state: await getState() });
    return json({ error: `未知 action：${action}` }, 400);
  } catch (e) {
    const err = e as Error & { status?: number };
    return json({ error: err.message }, err.status ?? 500);
  }
});
