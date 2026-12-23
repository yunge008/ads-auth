// TikTok Shop 授权回调（商家自用应用）：Partner Center 重定向地址 = https://ads-auth.lovable.app/oauth/tts/callback/<app>
// <app> = tts_apps.code（如 mx-ar / mx-ne / mx-sj / jp），决定用哪组 app_key/app_secret 换 token。
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { TtsCallback } from "@/components/settings/TtsCallback";
import { VideoPostCallback } from "@/components/video-post/VideoPostCallback";
import { VP_STATE_PREFIX } from "@/lib/video-post";

export const Route = createFileRoute("/oauth/tts/callback_/$app")({
  head: () => ({ meta: [{ title: "AR看板 - 授权回调" }] }),
  component: AppCallback,
});

function AppCallback() {
  const { app } = Route.useParams();
  // 视频发布的达人授权共用同一个重定向地址，靠 state 前缀区分；其余一律按店铺授权（原逻辑不变）
  const [search] = useState(() => (typeof window === "undefined" ? "" : window.location.search));
  if (new URLSearchParams(search).get("state")?.startsWith(VP_STATE_PREFIX)) return <VideoPostCallback app={app.toLowerCase()} search={search} />;
  return <TtsCallback app={app.toLowerCase()} />;
}
