"use client";

export type FunnelEventName =
  | "photo_uploaded"
  | "free_preview_generated"
  | "checkout_started"
  | "payment_completed"
  | "refund_requested";

/**
 * PostHog 核心商业漏斗上报工具：
 * - 严格仅上报至 PostHog（GA4 仅负责 page_view 获客归因，严禁双埋）
 * - 仅传脱敏业务维度（如 usda_zone / space_type / plan_code），严禁传邮箱或照片 URL
 */
export function trackFunnelEvent(
  event: FunnelEventName,
  properties?: Record<string, string | number | boolean>
): void {
  if (typeof window === "undefined") return;
  const ph = (window as unknown as {
    posthog?: {
      capture?: (name: string, props?: Record<string, unknown>) => void;
    };
  }).posthog;
  try {
    ph?.capture?.(event, properties);
  } catch {
    // 埋点异常绝不阻断主业务交互
  }
}
