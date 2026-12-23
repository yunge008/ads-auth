import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  useRouterState,
  HeadContent,
  Scripts,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";

import appCss from "../styles.css?url";
import { reportLovableError } from "../lib/lovable-error-reporting";
import { AppShell } from "../components/AppShell";
import { Toaster } from "../components/ui/sonner";
import { PasscodeGate } from "../components/PasscodeGate";
import { VP_STATE_PREFIX } from "../lib/video-post";

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  console.error(error);
  const router = useRouter();
  useEffect(() => {
    reportLovableError(error, { boundary: "tanstack_root_error_component" });
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          This page didn't load
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Something went wrong on our end. You can try refreshing or head back home.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Try again
          </button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go home
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "AR看板" },
      { name: "description", content: "TikTok Feishu Hub is a tool for managing TikTok Business Center API access and Feishu document authorization." },
      { name: "author", content: "Lovable" },
      { property: "og:title", content: "AR看板" },
      { property: "og:description", content: "TikTok Feishu Hub is a tool for managing TikTok Business Center API access and Feishu document authorization." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "twitter:site", content: "@Lovable" },
      { name: "twitter:title", content: "AR看板" },
      { name: "twitter:description", content: "TikTok Feishu Hub is a tool for managing TikTok Business Center API access and Feishu document authorization." },
      { property: "og:image", content: "https://pub-bb2e103a32db4e198524a2e9ed8f35b4.r2.dev/88a2413a-414d-47ae-ac7a-16ff24c310a7/id-preview-30d3fc6a--1cc99db7-f223-464e-9d06-be2aad0bd229.lovable.app-1780572293793.png" },
      { name: "twitter:image", content: "https://pub-bb2e103a32db4e198524a2e9ed8f35b4.r2.dev/88a2413a-414d-47ae-ac7a-16ff24c310a7/id-preview-30d3fc6a--1cc99db7-f223-464e-9d06-be2aad0bd229.lovable.app-1780572293793.png" },
    ],
    links: [
      {
        rel: "stylesheet",
        href: appCss,
      },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

/** 视频发布的扫码授权回调（state 以 vp_ 开头）：手机上没登录本系统，不走登录页和左侧导航。店铺授权照旧要登录。 */
function useScanCallback() {
  const loc = useRouterState({ select: (s) => s.location });
  const isCallback = loc.pathname.startsWith("/oauth/tts/callback/");
  const [scan] = useState(() => isCallback && String((loc.search as { state?: unknown }).state ?? "").startsWith(VP_STATE_PREFIX));
  return scan && isCallback;
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const scanCallback = useScanCallback();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  return (
    <QueryClientProvider client={queryClient}>
      {scanCallback ? (
        mounted && <Outlet />
      ) : (
        <PasscodeGate>
          <AppShell>
            <Outlet />
          </AppShell>
        </PasscodeGate>
      )}
      <Toaster />
    </QueryClientProvider>
  );
}
