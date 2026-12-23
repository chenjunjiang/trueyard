"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";

const GA_ID = (process.env.NEXT_PUBLIC_GA_ID || "").trim();
const PH_KEY = (process.env.NEXT_PUBLIC_POSTHOG_KEY || "").trim();
const PH_HOST = (process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://us.i.posthog.com").replace(/\/+$/, "");

/**
 * 全站分析初始化组件（GA4 管获客 + PostHog 管漏斗，严禁双埋）：
 * - 本地开发跳过上报
 * - PostHog 强制开启 maskAllInputs 与 blockClass: "ph-no-capture"，确保房主庭院照片与表单严禁录屏
 */
export function AnalyticsScripts() {
  const pathname = usePathname();
  const initializedRef = useRef(false);

  useEffect(() => {
    const isLocal =
      window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1" ||
      window.location.hostname.endsWith(".local");
    if (isLocal) return;

    if (!initializedRef.current) {
      initializedRef.current = true;

      if (GA_ID && !document.querySelector('script[data-ty-ga="true"]')) {
        const script = document.createElement("script");
        script.async = true;
        script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(GA_ID)}`;
        script.dataset.tyGa = "true";
        document.head.appendChild(script);

        const win = window as unknown as {
          dataLayer?: unknown[];
          gtag?: (...args: unknown[]) => void;
        };
        win.dataLayer = win.dataLayer || [];
        win.gtag = function gtag(...args: unknown[]) {
          win.dataLayer?.push(args);
        };
        win.gtag("js", new Date());
        win.gtag("config", GA_ID, { send_page_view: false });
      }

      if (PH_KEY && !document.querySelector('script[data-ty-ph="true"]')) {
        const script = document.createElement("script");
        script.async = true;
        script.dataset.tyPh = "true";
        script.src = `${PH_HOST.replace(".i.posthog.com", "-assets.i.posthog.com")}/static/array.js`;
        script.onload = () => {
          const ph = (window as unknown as {
            posthog?: {
              init?: (key: string, opts: Record<string, unknown>) => void;
            };
          }).posthog;
          ph?.init?.(PH_KEY, {
            api_host: PH_HOST,
            person_profiles: "identified_only",
            capture_pageview: false,
            capture_pageleave: true,
            session_recording: {
              maskAllInputs: true,
              blockClass: "ph-no-capture",
            },
          });
        };
        document.head.appendChild(script);
      }
    }

    if (GA_ID) {
      const win = window as unknown as { gtag?: (...args: unknown[]) => void };
      win.gtag?.("event", "page_view", {
        page_path: pathname,
        page_location: window.location.href,
      });
    }
  }, [pathname]);

  return null;
}
