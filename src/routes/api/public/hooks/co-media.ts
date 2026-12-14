import { createFileRoute } from "@tanstack/react-router";
import { mediaSig } from "@/lib/creator-orders.server";

// 达人出单页封面 / 头像 / 视频中转（1214.613）：浏览器直连 TikTok CDN 失败时（如网络屏蔽 tiktokcdn），
// 页面改走这里，由服务器去取再转给浏览器。只转 TikTok CDN 域名，且必须带 media 动作签发的签名（防被当开放代理）。
const HOST_OK =
  /(^|\.)(tiktokcdn\.com|tiktokcdn-us\.com|tiktokcdn-eu\.com|ibyteimg\.com|byteimg\.com)$/i;

export const Route = createFileRoute("/api/public/hooks/co-media")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const q = new URL(request.url).searchParams;
        const u = q.get("u") ?? "";
        let host = "";
        try {
          const p = new URL(u);
          if (p.protocol !== "https:") throw new Error();
          host = p.hostname;
        } catch {
          return new Response("bad url", { status: 400 });
        }
        if (!HOST_OK.test(host) || q.get("s") !== mediaSig(u))
          return new Response("forbidden", { status: 403 });
        const range = request.headers.get("range");
        const up = await fetch(u, {
          headers: range ? { range } : {},
          signal: AbortSignal.timeout(30_000),
        }).catch(() => null);
        if (!up || (!up.ok && up.status !== 206))
          return new Response("upstream failed", { status: 502 });
        const h = new Headers({ "Cache-Control": "private, max-age=3600" });
        for (const k of ["content-type", "content-length", "content-range", "accept-ranges"]) {
          const v = up.headers.get(k);
          if (v) h.set(k, v);
        }
        return new Response(up.body, { status: up.status, headers: h });
      },
    },
  },
});
