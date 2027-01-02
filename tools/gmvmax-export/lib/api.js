// 调 Edge Function gmv-max-raw-export（format:"json" 分片续跑），一个广告户拉完整个日期段。
// 接口见 supabase/functions/gmv-max-raw-export：返回 rows / next_cursor / campaign_totals（只有第一片有）/ errors。
// 口令只放在请求头里，不打印、不写文件。

export const RETRY_STATUS = new Set([502, 503, 504, 546]);

export class ApiError extends Error {
  constructor(message, { status = 0, auth = false } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.auth = auth; // 401 / 403：账号、密码或权限问题，后面的站点也会一样失败
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isNetworkError(e) {
  if (e?.name === "AbortError" || e?.name === "TimeoutError") return true;
  const code = e?.cause?.code ?? "";
  return /fetch failed|ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|UND_ERR|socket|network/i.test(`${e?.message} ${code}`);
}

/**
 * @param {object} o
 * @param {{functions_url:string, publishable_key:string, account_name:string, passcode:string}} o.auth
 * @param {number} [o.timeoutMs] 单次请求超时，默认 150 秒
 * @param {number} [o.retries] 网络错误 / 502 503 504 546 的重试次数，默认 3
 * @param {number[]} [o.backoffMs] 每次重试前等待
 * @param {(msg:string)=>void} [o.log]
 */
export function makeClient({ auth, timeoutMs = 150_000, retries = 3, backoffMs = [5_000, 15_000, 30_000], log = () => {} }) {
  // 请求头只能放 Latin-1 字符；review-crawler 也是原样放进请求头，密码含中文时两边都会失败
  if (/[^\x00-\xff]/.test(String(auth.passcode ?? ""))) throw new ApiError("config.json 里的密码含中文等字符，放不进请求头；在 设置 → 账号管理 改成英文、数字或符号");
  const url = `${String(auth.functions_url).replace(/\/+$/, "")}/gmv-max-raw-export`;
  const headers = {
    "Content-Type": "application/json",
    apikey: auth.publishable_key,
    Authorization: `Bearer ${auth.publishable_key}`,
    "x-admin-passcode": auth.passcode,
    "x-admin-name": encodeURIComponent(auth.account_name ?? ""),
  };

  async function once(body) {
    let res;
    try {
      res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      if (e?.name === "TimeoutError" || e?.name === "AbortError") {
        const err = new Error(`请求超时（${Math.round(timeoutMs / 1000)} 秒）`);
        err.name = "TimeoutError";
        throw err;
      }
      const c = e?.cause;
      if (c) e.message = `${e.message}（${c.code ?? c.message ?? c}）`;
      throw e;
    }
    const text = await res.text();
    let j = null;
    try { j = JSON.parse(text); } catch { /* 非 JSON */ }
    if (!res.ok) {
      const msg = `HTTP ${res.status} ${j?.error ?? text.slice(0, 200)}`.trim();
      if (RETRY_STATUS.has(res.status)) { const e = new Error(msg); e.retryable = true; throw e; }
      throw new ApiError(msg, { status: res.status, auth: res.status === 401 || res.status === 403 });
    }
    if (!j || typeof j !== "object") throw new ApiError(`返回不是 JSON：${text.slice(0, 200)}`, { status: res.status });
    if (j.error) throw new ApiError(String(j.error), { status: res.status });
    if (!Array.isArray(j.rows) || !Array.isArray(j.errors) || !("next_cursor" in j)) {
      throw new ApiError("返回缺少 rows / next_cursor / errors 字段", { status: res.status });
    }
    return j;
  }

  async function post(body) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await once(body);
      } catch (e) {
        const retryable = e.retryable || isNetworkError(e);
        if (!retryable || attempt >= retries) throw e;
        const wait = backoffMs[Math.min(attempt, backoffMs.length - 1)];
        log(`    ${e.message}，${Math.round(wait / 1000)} 秒后第 ${attempt + 1} 次重试`);
        await sleep(wait);
      }
    }
  }

  /** 拉完一个广告户的整个日期段（一直续 next_cursor 到 null）。 */
  async function exportAll({ advertiserId, startDate, endDate, onChunk = () => {} }) {
    const rows = [];
    const errors = [];
    let campaignTotals = null;
    let cursor = null;
    for (let n = 1; ; n++) {
      const res = await post({ advertiser_id: advertiserId, start_date: startDate, end_date: endDate, format: "json", cursor });
      if (n === 1 && Array.isArray(res.campaign_totals)) campaignTotals = res.campaign_totals;
      rows.push(...res.rows);
      errors.push(...res.errors.map(String));
      onChunk({ n, rows: rows.length, res });
      const next = res.next_cursor ?? null;
      if (next === null) break;
      if (cursor !== null && JSON.stringify(next) === JSON.stringify(cursor)) {
        throw new ApiError(`next_cursor 连续两次相同（第 ${n} 片），接口没有往前走，已停止`);
      }
      if (n >= 10_000) throw new ApiError("分片超过 10000 次，已停止");
      cursor = next;
    }
    return { rows, errors, campaignTotals };
  }

  return { post, exportAll };
}
