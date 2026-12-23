"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { trackFunnelEvent } from "@/lib/analytics";
import styles from "./projects.module.css";

interface OrderItemDto {
  id: string;
  morOrderId?: string;
  planCode: "start_999" | "complete_1999" | string;
  amountCents?: number;
  designsTotal: number;
  designsRemaining: number;
  status: string;
  createdAt: string;
  expiresAt: string;
  refundable?: boolean;
}

interface ProjectRenderDto {
  id: string;
  spaceType: string;
  styleSlug: string;
  zipCode: string;
  usdaZone: string;
  status: string;
  isUnlocked?: boolean;
  thumbnailUrl?: string | null;
  createdAt: string;
}

interface ProjectsPayload {
  email?: string;
  orders?: OrderItemDto[];
  renders?: ProjectRenderDto[];
}

const TURNSTILE_SITE_KEY = (
  process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || ""
).trim();
const TURNSTILE_SCRIPT_ID = "trueyard-cf-turnstile-script";

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      theme?: "light" | "dark" | "auto";
      callback?: (token: string) => void;
      "expired-callback"?: () => void;
      "error-callback"?: () => void;
    }
  ) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
}

type WindowWithTurnstile = Window & { turnstile?: TurnstileApi };

function formatLabel(value: string): string {
  return value
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function isOrderRefundEligible(order: OrderItemDto): boolean {
  if (typeof order.refundable === "boolean") return order.refundable;
  if (order.status !== "paid") return false;
  if (order.designsRemaining !== order.designsTotal) return false;
  const createdMs = new Date(order.createdAt).getTime();
  if (!Number.isFinite(createdMs)) return false;
  const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;
  return Date.now() - createdMs <= fourteenDaysMs;
}

export default function ProjectsPage() {
  const [signedInEmail, setSignedInEmail] = useState<string | null>(null);
  const [orders, setOrders] = useState<OrderItemDto[]>([]);
  const [renders, setRenders] = useState<ProjectRenderDto[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(true);

  // OTP 找回状态
  const [emailInput, setEmailInput] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [otpDigits, setOtpDigits] = useState<string[]>(["", "", "", "", "", ""]);
  const [otpBusy, setOtpBusy] = useState(false);
  const [otpMessage, setOtpMessage] = useState<string | null>(null);
  const [otpError, setOtpError] = useState<string | null>(null);
  const otpRefs = useRef<Array<HTMLInputElement | null>>([]);
  const turnstileContainerRef = useRef<HTMLDivElement | null>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);

  // 退款 & 删除状态
  const [refundBusyId, setRefundBusyId] = useState<string | null>(null);
  const [refundNotice, setRefundNotice] = useState<string | null>(null);
  const [refundError, setRefundError] = useState<string | null>(null);

  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteNotice, setDeleteNotice] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const loadProjects = useCallback(async () => {
    setLoadingProjects(true);
    try {
      const res = await fetch("/api/projects", {
        cache: "no-store",
        credentials: "include",
      });
      if (res.status === 401 || res.status === 404) {
        setSignedInEmail(null);
        setOrders([]);
        setRenders([]);
        return;
      }
      if (!res.ok) return;
      const data = (await res.json()) as ProjectsPayload;
      if (data.email) setSignedInEmail(data.email);
      setOrders(Array.isArray(data.orders) ? data.orders : []);
      setRenders(Array.isArray(data.renders) ? data.renders : []);
    } catch {
      // 未配置或离线时静默回退到邮箱 OTP 找回视图
    } finally {
      setLoadingProjects(false);
    }
  }, []);

  useEffect(() => {
    loadProjects();
  }, [loadProjects]);

  // 按需动态加载并渲染 Cloudflare Turnstile 托管校验框
  useEffect(() => {
    if (!TURNSTILE_SITE_KEY || signedInEmail) {
      setTurnstileToken("");
      return;
    }

    let cancelled = false;
    const win = window as WindowWithTurnstile;

    const mountWidget = () => {
      if (cancelled || !turnstileContainerRef.current || !win.turnstile) return;
      if (turnstileWidgetIdRef.current) {
        try {
          win.turnstile.remove(turnstileWidgetIdRef.current);
        } catch {
          // 忽略已移除的 widget
        }
        turnstileWidgetIdRef.current = null;
      }
      turnstileWidgetIdRef.current = win.turnstile.render(
        turnstileContainerRef.current,
        {
          sitekey: TURNSTILE_SITE_KEY,
          theme: "light",
          callback: (token) => {
            if (!cancelled) setTurnstileToken(token);
          },
          "expired-callback": () => {
            if (!cancelled) setTurnstileToken("");
          },
          "error-callback": () => {
            if (!cancelled) setTurnstileToken("");
          },
        }
      );
    };

    if (win.turnstile) {
      mountWidget();
    } else {
      let script = document.getElementById(
        TURNSTILE_SCRIPT_ID
      ) as HTMLScriptElement | null;
      if (!script) {
        script = document.createElement("script");
        script.id = TURNSTILE_SCRIPT_ID;
        script.src =
          "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
        script.async = true;
        script.defer = true;
        document.head.appendChild(script);
      }
      const handleLoad = () => mountWidget();
      script.addEventListener("load", handleLoad);
      return () => {
        cancelled = true;
        script?.removeEventListener("load", handleLoad);
        if (turnstileWidgetIdRef.current && win.turnstile) {
          try {
            win.turnstile.remove(turnstileWidgetIdRef.current);
          } catch {
            // 忽略
          }
          turnstileWidgetIdRef.current = null;
        }
      };
    }

    return () => {
      cancelled = true;
      if (turnstileWidgetIdRef.current && win.turnstile) {
        try {
          win.turnstile.remove(turnstileWidgetIdRef.current);
        } catch {
          // 忽略
        }
        turnstileWidgetIdRef.current = null;
      }
    };
  }, [signedInEmail]);

  async function handleSendOtp(e: React.FormEvent) {
    e.preventDefault();
    const email = emailInput.trim();
    if (!email || otpBusy) return;
    if (TURNSTILE_SITE_KEY && !turnstileToken) {
      setOtpError(
        "Please complete the security check below before requesting a code."
      );
      return;
    }
    setOtpBusy(true);
    setOtpError(null);
    setOtpMessage(null);
    try {
      const res = await fetch("/api/otp/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          ...(turnstileToken ? { turnstileToken } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) {
        setOtpError(data.message || "Unable to send code. Please check your email.");
        return;
      }
      setOtpSent(true);
      setOtpDigits(["", "", "", "", "", ""]);
      setOtpMessage("6-digit verification code sent. Check your inbox.");
      setTimeout(() => otpRefs.current[0]?.focus(), 50);
    } catch {
      setOtpError("Network error sending code. Please try again.");
    } finally {
      setOtpBusy(false);
      if (TURNSTILE_SITE_KEY && turnstileWidgetIdRef.current) {
        const win = window as WindowWithTurnstile;
        try {
          win.turnstile?.reset(turnstileWidgetIdRef.current);
        } catch {
          // 忽略重置异常
        }
        setTurnstileToken("");
      }
    }
  }

  async function handleVerifyOtp(codeOverride?: string) {
    const code = (codeOverride ?? otpDigits.join("")).trim();
    const email = emailInput.trim();
    if (!email || code.length !== 6 || otpBusy) return;
    setOtpBusy(true);
    setOtpError(null);
    setOtpMessage(null);
    try {
      const res = await fetch("/api/otp/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ email, code }),
      });
      const data = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) {
        setOtpError(data.message || "Invalid or expired code. Please try again.");
        return;
      }
      setSignedInEmail(email);
      setOtpSent(false);
      setOtpMessage("Email verified. Loading your orders and designs…");
      await loadProjects();
    } catch {
      setOtpError("Network error verifying code. Please try again.");
    } finally {
      setOtpBusy(false);
    }
  }

  function handleOtpDigitChange(idx: number, raw: string) {
    const cleaned = raw.replace(/\D/g, "");
    if (!cleaned) {
      const next = [...otpDigits];
      next[idx] = "";
      setOtpDigits(next);
      return;
    }

    // 支持整串 6 位粘贴
    if (cleaned.length > 1) {
      const next = ["", "", "", "", "", ""];
      for (let i = 0; i < 6 && i < cleaned.length; i++) {
        next[i] = cleaned[i];
      }
      setOtpDigits(next);
      if (cleaned.length >= 6) {
        handleVerifyOtp(next.join(""));
      } else {
        otpRefs.current[Math.min(5, cleaned.length)]?.focus();
      }
      return;
    }

    const next = [...otpDigits];
    next[idx] = cleaned[0];
    setOtpDigits(next);
    if (idx < 5) {
      otpRefs.current[idx + 1]?.focus();
    } else if (next.every((d) => d.length === 1)) {
      handleVerifyOtp(next.join(""));
    }
  }

  function handleOtpKeyDown(idx: number, e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Backspace" && !otpDigits[idx] && idx > 0) {
      otpRefs.current[idx - 1]?.focus();
    }
  }

  async function handleRefund(orderId?: string) {
    if (refundBusyId) return;
    setRefundBusyId(orderId || "default");
    setRefundError(null);
    setRefundNotice(null);
    try {
      const res = await fetch("/api/projects/refund", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(orderId ? { orderId } : {}),
      });
      const data = (await res.json().catch(() => ({}))) as {
        message?: string;
        refundId?: string;
      };
      if (!res.ok) {
        setRefundError(
          data.message ||
            "Automatic refund is only available within 14 days when 0 HD designs have been used."
        );
        return;
      }
      setRefundNotice(
        data.message || "Full refund issued automatically. A receipt has been emailed to you."
      );
      trackFunnelEvent("refund_requested", { outcome: "succeeded" });
      await loadProjects();
    } catch {
      setRefundError("Network error processing refund. Please try again.");
    } finally {
      setRefundBusyId(null);
    }
  }

  async function handlePermanentDelete() {
    if (deleteConfirmText !== "DELETE" || deleteBusy) return;
    setDeleteBusy(true);
    setDeleteError(null);
    setDeleteNotice(null);
    try {
      const res = await fetch("/api/projects/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ confirmText: "DELETE" }),
      });
      const data = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) {
        setDeleteError(data.message || "Unable to delete photos right now. Please sign in first.");
        return;
      }
      setRenders([]);
      setOrders([]);
      setSignedInEmail(null);
      setOtpSent(false);
      setDeleteConfirmText("");
      setDeleteNotice(
        "All uploaded yard photos and generated designs have been permanently erased from storage."
      );
    } catch {
      setDeleteError("Network error while deleting data. Please try again.");
    } finally {
      setDeleteBusy(false);
    }
  }

  const canDelete = deleteConfirmText === "DELETE" && !deleteBusy;

  return (
    <div className={styles.page}>
      <header className={styles.siteHeader}>
        <div className={`${styles.container} ${styles.headerInner}`}>
          <Link className={styles.brand} href="/">
            <span className={styles.brandMark} />
            TrueYard
          </Link>
          <span className={styles.signedIn}>
            {signedInEmail ? `${signedInEmail} · Verified` : "Order Recovery & Privacy"}
          </span>
        </div>
      </header>

      <main className={`${styles.container} ${styles.pageWrap}`}>
        <h1>Your Yard Projects &amp; Privacy</h1>
        <p className={styles.sub}>
          Access your paid HD downloads, USDA Plant Guide PDFs, request a 14-day unused refund, or
          permanently delete your uploaded house photos anytime.
        </p>

        {!signedInEmail ? (
          <section className={styles.otpCard} aria-label="Find my order by email">
            <h2>Find your orders &amp; designs with your email</h2>
            <p>
              Enter the email you used for your preview or checkout. We&apos;ll send a 6-digit
              one-time code — no password required.
            </p>
            <form onSubmit={handleSendOtp}>
              <div className={styles.inputRow}>
                <input
                  type="email"
                  required
                  className={styles.textInput}
                  placeholder="you@example.com"
                  aria-label="Email address"
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                />
                <button type="submit" className={styles.primaryBtn} disabled={otpBusy}>
                  {otpBusy ? "Sending…" : otpSent ? "Resend Code" : "Send 6-Digit Code"}
                </button>
              </div>
              {TURNSTILE_SITE_KEY ? (
                <div
                  ref={turnstileContainerRef}
                  style={{ marginTop: "var(--space-3)" }}
                />
              ) : null}
            </form>

            {otpSent ? (
              <div>
                <div className={styles.otpGrid} role="group" aria-label="6-digit verification code">
                  {otpDigits.map((digit, idx) => (
                    <input
                      key={idx}
                      ref={(el) => {
                        otpRefs.current[idx] = el;
                      }}
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      aria-label={`Digit ${idx + 1}`}
                      className={styles.otpBox}
                      value={digit}
                      onChange={(e) => handleOtpDigitChange(idx, e.target.value)}
                      onKeyDown={(e) => handleOtpKeyDown(idx, e)}
                    />
                  ))}
                </div>
                <button
                  type="button"
                  className={styles.primaryBtn}
                  disabled={otpBusy || otpDigits.join("").length !== 6}
                  onClick={() => handleVerifyOtp()}
                >
                  {otpBusy ? "Verifying…" : "Verify & Open My Projects"}
                </button>
              </div>
            ) : null}

            {otpMessage ? <div className={styles.statusBanner}>{otpMessage}</div> : null}
            {otpError ? <div className={styles.errorBanner}>{otpError}</div> : null}
          </section>
        ) : null}

        {refundNotice ? <div className={styles.statusBanner}>{refundNotice}</div> : null}
        {refundError ? <div className={styles.errorBanner}>{refundError}</div> : null}

        {signedInEmail && !loadingProjects ? (
          <>
            {orders.length > 0 ? (
              orders.map((order) => {
                const eligible = isOrderRefundEligible(order);
                const planTitle =
                  order.planCode === "complete_1999" ? "Complete Yard Pack" : "Starter Pack";
                const priceText = order.planCode === "complete_1999" ? "$19.99" : "$9.99";
                return (
                  <section className={styles.orderCard} key={order.id}>
                    <div className={styles.orderMeta}>
                      <strong>
                        {planTitle} · {order.designsRemaining} of {order.designsTotal} HD designs
                        remaining
                      </strong>
                      <span>
                        Order #{order.morOrderId || order.id.slice(0, 8)} · One-time {priceText} USD
                        · Status: {formatLabel(order.status)} · Download window ends{" "}
                        {formatDate(order.expiresAt)} (180 days)
                      </span>
                    </div>
                    <div className={styles.orderActions}>
                      <Link className={styles.primaryBtn} href="/studio">
                        + New Yard Design
                      </Link>
                      {eligible ? (
                        <button
                          type="button"
                          className={styles.secondaryBtn}
                          disabled={refundBusyId !== null}
                          onClick={() => handleRefund(order.id)}
                        >
                          {refundBusyId === order.id
                            ? "Processing Refund…"
                            : "1-Click 14-Day Unused Refund"}
                        </button>
                      ) : (
                        <Link className={styles.secondaryBtn} href="/refund">
                          Receipt &amp; Refund Policy
                        </Link>
                      )}
                    </div>
                  </section>
                );
              })
            ) : (
              <section className={styles.orderCard}>
                <div className={styles.orderMeta}>
                  <strong>No paid packs found yet for {signedInEmail}</strong>
                  <span>
                    Start with a free preview on your yard photo, or pick a one-time pack anytime.
                  </span>
                </div>
                <div className={styles.orderActions}>
                  <Link className={styles.primaryBtn} href="/studio">
                    Start Free Preview
                  </Link>
                  <Link className={styles.secondaryBtn} href="/pricing">
                    View One-Time Packs
                  </Link>
                </div>
              </section>
            )}

            <h2 className={styles.secTitle}>Saved Designs (auto-deleted after 180 days)</h2>
            {renders.length > 0 ? (
              <section className={styles.projGrid}>
                {renders.map((item) => (
                  <article className={styles.projCard} key={item.id}>
                    <img
                      className="ph-no-capture"
                      src={item.thumbnailUrl || "/samples/sample-fence-after.jpg"}
                      alt={`${formatLabel(item.spaceType)} ${formatLabel(item.styleSlug)} design`}
                    />
                    <div className={styles.projBody}>
                      <strong>
                        {formatLabel(item.spaceType)} · {formatLabel(item.styleSlug)}
                      </strong>
                      <span>
                        {item.zipCode.startsWith("manual:")
                          ? `USDA Zone ${item.usdaZone}`
                          : `ZIP ${item.zipCode} · USDA Zone ${item.usdaZone}`}{" "}
                        · {formatDate(item.createdAt)}
                      </span>
                      <div className={styles.projLinks}>
                        <Link href={`/result/${item.id}`}>Open HD &amp; Slider</Link>
                        {item.isUnlocked ? (
                          <Link href={`/result/${item.id}`}>Download PDF</Link>
                        ) : null}
                      </div>
                    </div>
                  </article>
                ))}
              </section>
            ) : (
              <div className={styles.emptyProjects}>
                No active yard designs saved under this email. Ready to visualize your space?{" "}
                <Link href="/studio" style={{ textDecoration: "underline", fontWeight: 600 }}>
                  Upload a yard photo →
                </Link>
              </div>
            )}
          </>
        ) : null}

        {deleteNotice ? <div className={styles.statusBanner}>{deleteNotice}</div> : null}
        {deleteError ? <div className={styles.errorBanner}>{deleteError}</div> : null}

        <section className={styles.dangerZone} aria-label="Permanent deletion controls">
          <div>
            <h2>Delete Uploaded Photos &amp; Designs (CCPA / GDPR)</h2>
            <p>
              Removes all uploaded yard photos and generated designs from our storage immediately
              (anonymized payment/tax invoices are retained only as required by law).{" "}
              <strong>Warning:</strong> Deleting your data forfeits any remaining unused HD designs.
            </p>
          </div>
          <div className={styles.dangerControls}>
            <input
              type="text"
              className={styles.deleteInput}
              placeholder="Type DELETE to confirm"
              aria-label="Type DELETE to confirm"
              value={deleteConfirmText}
              onChange={(e) => setDeleteConfirmText(e.target.value)}
            />
            <button
              className={styles.dangerBtn}
              type="button"
              disabled={!canDelete}
              onClick={handlePermanentDelete}
            >
              {deleteBusy ? "Deleting…" : "Delete Photos & Designs"}
            </button>
          </div>
        </section>
      </main>
    </div>
  );
}
