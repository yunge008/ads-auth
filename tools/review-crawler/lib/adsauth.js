// 调本系统 Edge Function `reviews`（与网页「数据 → 上传抓取表」同一组 action，后端无需改动）。
const DAILY_CHUNK = 4000;
const TEXT_CHUNK = 1000;

export function client({ functions_url, publishable_key, account_name, passcode }) {
  // 网络错误（fetch failed / 连接重置 / 超时中断）重试 3 次（1203：12-03 MY、JP 入库第一步 fetch failed 整站失败）；
  // 每个 action 都可重复执行：upload_begin 整段删后重插，其余都是 upsert
  const call = async (body, timeoutMs = 120000) => {
    for (let a = 1; ; a++) {
      try { return await call1(body, timeoutMs); }
      catch (e) {
        const net = e?.name === "AbortError" || /fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket|network|HTTP 50[234]|HTTP 546/i.test(`${e?.message} ${e?.cause?.code ?? ""}`);
        if (!net || a >= 4) {
          // Node 的 fetch failed 不带原因，补上底层错误码（如 ECONNRESET / UND_ERR_CONNECT_TIMEOUT / ENOTFOUND）便于排查
          const c = e?.cause; if (c && !String(e.message).includes("（")) e.message = `${e.message}（${c.code ?? c.message ?? c}）`;
          throw e;
        }
        await new Promise((r) => setTimeout(r, 3000 * a));
      }
    }
  };
  const call1 = async (body, timeoutMs) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(`${functions_url.replace(/\/$/, "")}/reviews`, {
        method: "POST", signal: ctl.signal,
        headers: {
          "Content-Type": "application/json", apikey: publishable_key, Authorization: `Bearer ${publishable_key}`,
          "x-admin-passcode": passcode, "x-admin-name": encodeURIComponent(account_name || ""),
        },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      let j = null;
      try { j = JSON.parse(text); } catch { /* 非 JSON */ }
      if (!res.ok || j?.error) throw new Error(`reviews ${body.action}：HTTP ${res.status} ${j?.error ?? text.slice(0, 200)}`);
      return j;
    } finally { clearTimeout(timer); }
  };
  return {
    meta: () => call({ action: "meta" }),
    /** 记一个站点今天的结果（数据 →「紫鸟爬取记录」）；失败不影响主流程 */
    log: (r) => call({ action: "crawl_log", ...r }, 30000).catch((e) => console.error(`记录爬取结果失败：${e.message}`)),
    async upload(p) {
      const { upload_id } = await call({
        action: "upload_begin", shop_key: p.shop_key, file_name: p.file, range_from: p.range_from, range_to: p.range_to,
        rows_total: p.rows_total, rows_in_range: p.rows_in_range, rows_text: p.texts.length, products: p.products,
      });
      for (let i = 0; i < p.daily.length; i += DAILY_CHUNK) await call({ action: "upload_daily", shop_key: p.shop_key, rows: p.daily.slice(i, i + DAILY_CHUNK) });
      for (let i = 0; i < p.titles.length; i += DAILY_CHUNK) await call({ action: "upload_titles", shop_key: p.shop_key, rows: p.titles.slice(i, i + DAILY_CHUNK) });
      for (let i = 0; i < Math.max(p.skuDaily.length, p.skuSpecs.length); i += DAILY_CHUNK) {
        await call({ action: "upload_sku", shop_key: p.shop_key, rows: p.skuDaily.slice(i, i + DAILY_CHUNK), specs: p.skuSpecs.slice(i, i + DAILY_CHUNK) });
      }
      for (let i = 0; i < p.texts.length; i += TEXT_CHUNK) await call({ action: "upload_texts", shop_key: p.shop_key, rows: p.texts.slice(i, i + TEXT_CHUNK) });
      return call({ action: "upload_end", shop_key: p.shop_key, upload_id });
    },
  };
}

/** 发采集提醒：先发卡片，被拒 / 出错改发文字；返回是否发成功（没填 webhook 算成功，不用留着重发）。 */
export async function sendAlert(webhook, { card, text }) {
  if (!webhook) return true;
  const post = async (body) => {
    try {
      const res = await fetch(webhook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
      const j = await res.json().catch(() => null);
      return res.ok && (j?.code ?? j?.StatusCode) === 0; // 飞书机器人拒收时也是 HTTP 200，要看 code
    } catch { return false; }
  };
  return (await post({ msg_type: "interactive", card })) || (await post({ msg_type: "text", content: { text } }));
}
