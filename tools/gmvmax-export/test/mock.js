// 本地模拟 gmv-max-raw-export：按 advertiser_id 返回不同场景。
import http from "node:http";

export const PASS = "test-secret-9f3a!";

const row = (adv, cid, gid, iid, day, cost, gmv, orders) => ({
  advertiser_id: adv, advertiser_name: "ECO9B-有只鲸-SG", country: "SG",
  campaign_name: `Camp ${cid.slice(-3)}`, campaign_operation_status: "ENABLE",
  campaign_id: cid, item_group_id: gid, item_id: iid, stat_time_day: `${day} 00:00:00`,
  cost: String(cost), gross_revenue: String(gmv), orders: String(orders), currency: "SGD",
  product_impressions: "1200", ad_video_view_rate_2s: "0.2531", tt_account_name: "12345",
});
const C1 = "1800000000000000001", C2 = "1800000000000000002";

export function startMock() {
  const calls = [];
  const state = { flaky: 0 };
  const server = http.createServer(async (req, res) => {
    let raw = ""; for await (const ch of req) raw += ch;
    const body = JSON.parse(raw || "{}");
    calls.push({ headers: req.headers, body });
    const send = (status, obj) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
    if (req.headers["x-admin-passcode"] !== PASS || decodeURIComponent(req.headers["x-admin-name"] ?? "") !== "评论自动采集") return send(401, { error: "用户名或密码错误" });
    const adv = body.advertiser_id;
    const cur = body.cursor;
    switch (adv) {
      case "7707158768131473429": { // 正常：3 片
        const step = cur ? cur.window_index : 0;
        if (step === 0) return send(200, {
          rows: [row(adv, C1, "1700000000000000011", "1729384756102938475", "2026-12-01", "10.50", "100.25", 2)],
          next_cursor: { campaign_ids: [C1, C2], window_index: 1 }, campaigns_total: 2, campaigns_remaining: 2,
          campaign_totals: [{ campaign_id: C1, cost: 30.5, gross_revenue: 300.25, orders: 5 }, { campaign_id: C2, cost: 5, gross_revenue: 0, orders: 0 }],
          errors: [],
        });
        if (step === 1) return send(200, { rows: [row(adv, C1, "1700000000000000011", "1729384756102938476", "2026-12-02", "20", "200", 3)], next_cursor: { campaign_ids: [C2], window_index: 2 }, campaigns_remaining: 1, errors: [] });
        return send(200, { rows: [row(adv, C2, "1700000000000000012", "1729384756102938477", "2026-12-03", "5", "0", 0)], next_cursor: null, campaigns_remaining: 0, errors: [] });
      }
      case "2000000000000000002": // 对账差异
        return send(200, { rows: [row(adv, C1, "17", "18", "2026-12-01", "10", "50", 1)], next_cursor: null, campaign_totals: [{ campaign_id: C1, cost: 12, gross_revenue: 50 }, { campaign_id: C2, cost: 1, gross_revenue: 2 }], errors: [] });
      case "3000000000000000003": // errors 不为空
        return send(200, { rows: [row(adv, C1, "17", "18", "2026-12-01", "10", "50", 1)], next_cursor: null, campaign_totals: [], errors: ["campaign 1800000000000000001 2026-12-01~2026-12-30：TikTok 40100 Too many requests"] });
      case "4000000000000000004": // 0 行
        return send(200, { rows: [], next_cursor: null, campaign_totals: [], errors: [] });
      case "5000000000000000005": // 没有 campaign_totals
        return send(200, { rows: [row(adv, C1, "17", "18", "2026-12-01", "1", "2", 1)], next_cursor: null, errors: [] });
      case "6000000000000000006": // cursor 连续相同
        return send(200, { rows: [], next_cursor: { campaign_ids: [C1], window_index: 0 }, campaign_totals: [], errors: [] });
      case "7000000000000000007": // 先 503 一次再成功
        if (state.flaky++ === 0) return send(503, { error: "upstream" });
        return send(200, { rows: [], next_cursor: null, campaign_totals: [], errors: [] });
      case "8000000000000000008": // 权限
        return send(403, { error: "无权限访问 material-performance" });
      case "9000000000000000009": // 业务错误 400，不重试
        return send(400, { error: "该广告户没有可用的 TikTok 授权" });
      case "9100000000000000009": // 超时
        setTimeout(() => send(200, { rows: [], next_cursor: null, campaign_totals: [], errors: [] }), 2000);
        return;
      default:
        return send(400, { error: `unknown ${adv}` });
    }
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}`, calls, state })));
}
