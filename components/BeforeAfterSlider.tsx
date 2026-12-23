"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./BeforeAfterSlider.module.css";

export interface BeforeAfterSliderProps {
  beforeSrc: string;
  afterSrc: string;
  beforeLabel?: string;
  afterLabel?: string;
  height?: number | string;
  autoSweep?: boolean;
  className?: string;
}

const MIN_SPLIT = 4;
const MAX_SPLIT = 96;

function clampSplit(value: number): number {
  return Math.max(MIN_SPLIT, Math.min(MAX_SPLIT, value));
}

/**
 * 全站标志性 Before/After 实景对比滑块组件：
 * 1. 首次加载自动来回扫一遍（用户手动交互后立即停止）；
 * 2. 点按任意位置即切换 Before/After，拖动滑块平滑响应；
 * 3. 把手热区 46px，图片区域带 ph-no-capture 类名禁止录屏采集房主照片。
 */
export function BeforeAfterSlider({
  beforeSrc,
  afterSrc,
  beforeLabel = "Before · Real Photo",
  afterLabel = "After · House & Fence Intact",
  height,
  autoSweep = true,
  className,
}: BeforeAfterSliderProps) {
  const [split, setSplit] = useState<number>(50);
  const userTouchedRef = useRef<boolean>(false);
  const animFrameRef = useRef<number | null>(null);
  const timeoutRef = useRef<number | null>(null);
  const pointerDownXRef = useRef<number>(0);

  const stopAutoSweep = () => {
    userTouchedRef.current = true;
    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    if (animFrameRef.current !== null) {
      window.cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }
  };

  useEffect(() => {
    if (!autoSweep) return;
    if (typeof window === "undefined") return;

    const prefersReducedMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (prefersReducedMotion) return;

    userTouchedRef.current = false;
    setSplit(50);

    const runSweep = () => {
      const start = performance.now();
      const durationMs = 2400;

      const frame = (now: number) => {
        if (userTouchedRef.current) return;
        const progress = Math.min(1, (now - start) / durationMs);
        // 平滑正弦来回扫描：50 -> 80 -> 20 -> 50
        const nextPct = 50 + Math.sin(progress * Math.PI * 2) * 30;
        setSplit(clampSplit(nextPct));
        if (progress < 1) {
          animFrameRef.current = window.requestAnimationFrame(frame);
        } else {
          setSplit(50);
          animFrameRef.current = null;
        }
      };

      animFrameRef.current = window.requestAnimationFrame(frame);
    };

    timeoutRef.current = window.setTimeout(runSweep, 450);

    return () => {
      if (timeoutRef.current !== null) {
        window.clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
      if (animFrameRef.current !== null) {
        window.cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = null;
      }
    };
  }, [autoSweep, beforeSrc, afterSrc]);

  const resolvedHeight =
    typeof height === "number" ? `${height}px` : height;

  const containerClassName = [styles.compareBox, "ph-no-capture", className]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className={containerClassName}
      style={resolvedHeight ? { height: resolvedHeight } : undefined}
      aria-label="Before and after real yard comparison"
    >
      <img
        className={`${styles.imageLayer} ph-no-capture`}
        src={afterSrc}
        alt={afterLabel}
      />
      <div
        className={`${styles.beforeClip} ph-no-capture`}
        style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
      >
        <img
          className={`${styles.imageLayer} ph-no-capture`}
          src={beforeSrc}
          alt={beforeLabel}
        />
      </div>

      <div
        className={styles.dividerLine}
        style={{ left: `${split}%` }}
        aria-hidden="true"
      />

      <div
        className={styles.sliderKnob}
        style={{ left: `${split}%` }}
        aria-hidden="true"
      >
        <svg
          className={styles.knobIcon}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M8 7l-5 5 5 5" />
          <path d="M16 7l5 5-5 5" />
          <path d="M3 12h18" />
        </svg>
      </div>

      <input
        className={styles.compareRange}
        type="range"
        min={MIN_SPLIT}
        max={MAX_SPLIT}
        step={0.5}
        value={split}
        aria-label="Drag or tap to compare before and after"
        onPointerDown={(e) => {
          stopAutoSweep();
          pointerDownXRef.current = e.clientX;
        }}
        onChange={(e) => {
          stopAutoSweep();
          setSplit(clampSplit(Number(e.target.value)));
        }}
        onClick={(e) => {
          // 轻点（位移 < 6px）直接切换 Before / After
          if (Math.abs(e.clientX - pointerDownXRef.current) < 6) {
            stopAutoSweep();
            setSplit((prev) => (prev > 50 ? 18 : 82));
          }
        }}
      />

      <div className={styles.stageTop}>
        <span className={styles.pill}>{beforeLabel}</span>
        <span className={`${styles.pill} ${styles.pillAccent}`}>{afterLabel}</span>
      </div>
    </div>
  );
}
