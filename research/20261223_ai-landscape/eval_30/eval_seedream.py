#!/usr/bin/env python3
"""使用火山方舟 Doubao-Seedream-5.5 对真实北美后院图进行保结构图生图盲测，并生成 Before/After 对比页。"""

import argparse
import base64
import html
import json
import os
import subprocess
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

BASE_DIR = Path(__file__).parent
ENV_PATH = BASE_DIR / ".env.eval"
INPUT_DIR = BASE_DIR / "inputs"
OUTPUT_DIR = BASE_DIR / "outputs"
META_PATH = BASE_DIR / "inputs_meta.json"
RESULTS_PATH = BASE_DIR / "results.json"
REPORT_PATH = BASE_DIR / "eval_report.html"

API_URL = "https://ark.cn-beijing.volces.com/api/v3/images/generations"

# 保结构北美庭院改造 Prompt（针对不同案例轮换 3 种主流真实风格）
STYLE_PROMPTS = [
    (
        "Modern Low-Maintenance American Backyard",
        "Redesign ONLY the yard, lawn, planting beds, soil, and groundcover in this real residential photo into a polished, low-maintenance modern American landscape. "
        "STRICTLY PRESERVE the exact existing house exterior, roof, siding, brick, windows, doors, porch, fence, property boundaries, neighboring houses, driveway, camera angle, and daylight direction without altering or moving any architectural structures. "
        "Replace patchy grass or bare dirt with lush healthy turf, clean dark mulch garden beds with ornamental grasses, lavender, boxwood, and native perennials, and natural flagstone stepping stones where appropriate. "
        "Photorealistic real-estate photography, natural sunlight matching the original photo, realistic shadows, no fantasy elements, no text, no watermark."
    ),
    (
        "Cottage Garden & Native Perennials",
        "Redesign ONLY the landscaping, lawn, flower beds, and ground areas in this real homeowner yard photo into a charming American cottage garden with layered native perennials. "
        "STRICTLY KEEP the exact house architecture, siding, roof, windows, doors, deck, patio structure, wooden or vinyl fences, large mature trees, and camera perspective completely unchanged. "
        "Add curved stone-edged planting beds filled with hydrangeas, coneflowers, salvia, hostas, and evergreen shrubs, plus healthy green grass and tidy walkways. "
        "Photorealistic natural daylight photograph matching original lighting and shadows, realistic buildable landscaping, no CGI look, no text."
    ),
    (
        "Warm Entertaining Patio & Drought-Tolerant Yard",
        "Redesign ONLY the lawn, soil, and planting beds in this real residential yard photo into a welcoming American landscape with warm dark mulch borders, neat flagstone stepping paths in the grass, and drought-tolerant native shrubs, ornamental grasses, and flowering perennials. "
        "DO NOT change, move, or distort the house, windows, doors, roofline, siding, fences, retaining walls, concrete or asphalt driveways, sidewalks, or camera angle. Keep all existing buildings, fences, and driveways 100% identical to the input photo. "
        "Photorealistic natural daylight, consistent shadows with the original scene, realistic homeowner-budget landscaping, no exaggerated luxury mansions, no text."
    ),
]


def load_env(path: Path) -> dict[str, str]:
    env = {}
    if not path.exists():
        raise FileNotFoundError(f"未找到配置文件: {path}")
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        env[k.strip()] = v.strip().strip('"').strip("'")
    return env


def get_image_size(path: Path) -> tuple[int, int]:
    res = subprocess.run(
        ["sips", "-g", "pixelWidth", "-g", "pixelHeight", str(path)],
        capture_output=True,
        text=True,
        check=False,
    )
    w = h = 0
    for line in res.stdout.splitlines():
        if "pixelWidth:" in line:
            w = int(line.split(":")[-1].strip())
        elif "pixelHeight:" in line:
            h = int(line.split(":")[-1].strip())
    return w, h


def encode_jpeg_data_uri(path: Path) -> str:
    b64 = base64.b64encode(path.read_bytes()).decode("ascii")
    return f"data:image/jpeg;base64,{b64}"


def call_seedream(api_key: str, model: str, image_path: Path, prompt: str, size: str) -> tuple[bytes, dict]:
    payload = {
        "model": model,
        "prompt": prompt,
        "image": encode_jpeg_data_uri(image_path),
        "size": size,
        "response_format": "b64_json",
        "watermark": False,
    }
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        API_URL,
        data=body,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            raw = resp.read().decode("utf-8")
            latency = round(time.time() - t0, 2)
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {e.code}: {err_body}") from e

    data = json.loads(raw)
    item = (data.get("data") or [{}])[0]
    if "b64_json" in item and item["b64_json"]:
        img_bytes = base64.b64decode(item["b64_json"])
    elif "url" in item and item["url"]:
        with urllib.request.urlopen(item["url"], timeout=60) as r2:
            img_bytes = r2.read()
    else:
        raise RuntimeError(f"响应中未包含图片数据: {raw[:400]}")

    usage = data.get("usage") or {}
    meta = {
        "latency_s": latency,
        "output_size_str": item.get("size", ""),
        "usage": usage,
    }
    return img_bytes, meta


def render_html_report(records: list[dict], model: str) -> None:
    cards_html = []
    for rec in records:
        idx = rec["index"]
        in_rel = f"inputs/{rec['input_file']}"
        out_rel = f"outputs/{rec['output_file']}" if rec.get("output_file") else ""
        status = rec.get("status", "unknown")
        title = html.escape(rec.get("title", "")[:90])
        sub = html.escape(rec.get("subreddit", ""))
        style = html.escape(rec.get("style", ""))
        latency = rec.get("latency_s", "-")
        err = html.escape(rec.get("error", ""))

        if status == "ok":
            visual_block = f"""
            <div class="compare-wrap" data-idx="{idx}">
              <img class="img-after" src="{out_rel}" alt="After {idx}" loading="lazy">
              <div class="img-before-wrap" style="width:50%">
                <img class="img-before" src="{in_rel}" alt="Before {idx}" loading="lazy">
              </div>
              <input class="slider" type="range" min="0" max="100" value="50" oninput="updateSlider(this)">
              <span class="badge badge-before">原图 Before</span>
              <span class="badge badge-after">改造 After</span>
            </div>
            <div class="side-by-side">
              <a href="{in_rel}" target="_blank"><img src="{in_rel}" loading="lazy"></a>
              <a href="{out_rel}" target="_blank"><img src="{out_rel}" loading="lazy"></a>
            </div>
            """
        else:
            visual_block = f"""
            <div class="error-box">生成失败：{err}</div>
            <div class="side-by-side"><img src="{in_rel}" loading="lazy"></div>
            """

        cards_html.append(f"""
        <div class="card" id="card-{idx}" data-idx="{idx}">
          <div class="card-head">
            <div>
              <strong>#{idx:02d}</strong> · <span class="tag">r/{sub}</span> · <span class="tag">{style}</span>
              <div class="post-title">{title}</div>
            </div>
            <div class="meta-right">{latency}s · {rec.get('in_dims','')} → {rec.get('out_dims','')}</div>
          </div>
          {visual_block}
          <div class="grade-bar">
            <span>结构保持打分（房子/门窗/围栏未变形）：</span>
            <button class="btn-pass" onclick="setGrade({idx}, 'pass')">✅ 通过</button>
            <button class="btn-fail" onclick="setGrade({idx}, 'fail')">❌ 变形/失败</button>
            <button class="btn-clear" onclick="setGrade({idx}, '')">重置</button>
            <span class="grade-label" id="grade-label-{idx}">未评分</span>
          </div>
        </div>
        """)

    ok_count = sum(1 for r in records if r.get("status") == "ok")
    avg_lat = round(
        sum(r.get("latency_s", 0) for r in records if r.get("status") == "ok") / max(ok_count, 1),
        2,
    )

    page = f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>TrueYard 30张真图盲测报告 — {html.escape(model)}</title>
<style>
  body {{ font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background:#0f172a; color:#e2e8f0; margin:0; padding:24px; }}
  .topbar {{ position:sticky; top:0; z-index:20; background:#1e293b; border:1px solid #334155; border-radius:12px; padding:16px 20px; margin-bottom:24px; display:flex; flex-wrap:wrap; gap:16px; align-items:center; justify-content:space-between; }}
  .stat {{ font-size:14px; color:#cbd5e1; }}
  .stat strong {{ color:#38bdf8; font-size:18px; }}
  .pass-rate {{ font-size:18px; font-weight:700; padding:6px 12px; border-radius:8px; background:#0f172a; }}
  .grid {{ display:grid; grid-template-columns: repeat(auto-fill, minmax(560px, 1fr)); gap:20px; }}
  .card {{ background:#1e293b; border:1px solid #334155; border-radius:12px; padding:14px; }}
  .card.graded-pass {{ border-color:#22c55e; }}
  .card.graded-fail {{ border-color:#ef4444; }}
  .card-head {{ display:flex; justify-content:space-between; gap:12px; margin-bottom:10px; font-size:13px; }}
  .tag {{ background:#334155; padding:2px 7px; border-radius:6px; font-size:12px; }}
  .post-title {{ color:#94a3b8; margin-top:4px; font-size:12px; }}
  .meta-right {{ color:#94a3b8; white-space:nowrap; font-size:12px; }}
  .compare-wrap {{ position:relative; width:100%; aspect-ratio:4/3; overflow:hidden; border-radius:8px; background:#020617; user-select:none; }}
  .compare-wrap img {{ position:absolute; inset:0; width:100%; height:100%; object-fit:contain; pointer-events:none; }}
  .img-before-wrap {{ position:absolute; inset:0; overflow:hidden; border-right:2px solid #38bdf8; }}
  .img-before-wrap img {{ width:100%; max-width:none; }}
  .slider {{ position:absolute; inset:0; width:100%; height:100%; opacity:0; cursor:ew-resize; z-index:10; margin:0; }}
  .badge {{ position:absolute; top:10px; padding:3px 8px; border-radius:6px; font-size:11px; font-weight:600; background:rgba(15,23,42,.75); z-index:5; }}
  .badge-before {{ left:10px; }}
  .badge-after {{ right:10px; }}
  .side-by-side {{ display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-top:8px; }}
  .side-by-side img {{ width:100%; height:150px; object-fit:cover; border-radius:6px; border:1px solid #334155; }}
  .grade-bar {{ display:flex; align-items:center; gap:8px; margin-top:10px; font-size:13px; flex-wrap:wrap; }}
  button {{ border:none; border-radius:6px; padding:6px 12px; cursor:pointer; font-weight:600; }}
  .btn-pass {{ background:#16a34a; color:#fff; }}
  .btn-fail {{ background:#dc2626; color:#fff; }}
  .btn-clear {{ background:#475569; color:#fff; }}
  .btn-export {{ background:#0284c7; color:#fff; }}
  .grade-label {{ margin-left:auto; font-weight:700; }}
  .error-box {{ background:#450a0a; color:#fecaca; padding:12px; border-radius:8px; font-size:13px; }}
</style>
</head>
<body>
<div class="topbar">
  <div>
    <h2 style="margin:0 0 4px 0;">TrueYard 真图保结构盲测（{html.escape(model)}）</h2>
    <div class="stat">成功生成 <strong>{ok_count}/{len(records)}</strong> 张 · 平均耗时 <strong>{avg_lat}s</strong> · 估算费用 <strong>≈ ¥{round(ok_count*0.13, 2)}</strong>（约 ${round(ok_count*0.018, 2)}）</div>
  </div>
  <div style="display:flex; gap:12px; align-items:center;">
    <div class="pass-rate" id="summary">已评分 0 / {len(records)} · 通过率 --%</div>
    <button class="btn-export" onclick="exportGrades()">导出评分 JSON</button>
  </div>
</div>
<div class="grid">
  {"".join(cards_html)}
</div>
<script>
const STORAGE_KEY = "trueyard_eval_grades_v1";
let grades = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{{}}");

function updateSlider(input) {{
  const wrap = input.closest('.compare-wrap');
  const beforeWrap = wrap.querySelector('.img-before-wrap');
  const beforeImg = beforeWrap.querySelector('img');
  const pct = input.value;
  beforeWrap.style.width = pct + '%';
  beforeImg.style.width = (10000 / Math.max(pct, 0.1)) + '%';
}}

function syncAllSliders() {{
  document.querySelectorAll('.compare-wrap .slider').forEach(s => updateSlider(s));
}}

function setGrade(idx, val) {{
  if (!val) delete grades[idx]; else grades[idx] = val;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(grades));
  renderGrades();
}}

function renderGrades() {{
  let pass = 0, fail = 0;
  document.querySelectorAll('.card').forEach(card => {{
    const idx = card.dataset.idx;
    const g = grades[idx];
    const lbl = document.getElementById('grade-label-' + idx);
    card.classList.remove('graded-pass', 'graded-fail');
    if (g === 'pass') {{
      pass++; card.classList.add('graded-pass'); lbl.textContent = '✅ 通过'; lbl.style.color = '#4ade80';
    }} else if (g === 'fail') {{
      fail++; card.classList.add('graded-fail'); lbl.textContent = '❌ 未通过'; lbl.style.color = '#f87171';
    }} else {{
      lbl.textContent = '未评分'; lbl.style.color = '#94a3b8';
    }}
  }});
  const graded = pass + fail;
  const pct = graded ? ((pass / graded) * 100).toFixed(1) : '--';
  const sum = document.getElementById('summary');
  sum.textContent = `已评分 ${{graded}} / {len(records)} · 通过 ${{pass}} · 失败 ${{fail}} · 通过率 ${{pct}}%（生死线 ≥60%）`;
  sum.style.color = graded && (pass / graded) >= 0.6 ? '#4ade80' : '#fbbf24';
}}

function exportGrades() {{
  const blob = new Blob([JSON.stringify(grades, null, 2)], {{type: 'application/json'}});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'trueyard_eval_grades.json';
  a.click();
}}

window.addEventListener('load', () => {{ syncAllSliders(); renderGrades(); }});
</script>
</body>
</html>
"""
    REPORT_PATH.write_text(page, encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int, default=5, help="本次最多测试张数（先导建议 5，全量 30）")
    parser.add_argument("--size", type=str, default="2K", help="Seedream size 参数，默认 2K")
    parser.add_argument("--force", action="store_true", help="强制重跑已有结果")
    parser.add_argument("--workers", type=int, default=3, help="并发线程数，默认 3")
    args = parser.parse_args()

    env = load_env(ENV_PATH)
    api_key = env.get("ARK_API_KEY", "")
    model = env.get("ARK_SEEDREAM_MODEL", "doubao-seedream-5-5-261028")
    if not api_key:
        raise RuntimeError(".env.eval 中缺少 ARK_API_KEY")

    if not META_PATH.exists():
        raise RuntimeError("请先运行 fetch_backyards.py 收集输入图片")

    metas = json.loads(META_PATH.read_text(encoding="utf-8"))[: args.limit]
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

    existing = {}
    if RESULTS_PATH.exists() and not args.force:
        for r in json.loads(RESULTS_PATH.read_text(encoding="utf-8")):
            if r.get("status") == "ok":
                existing[r["index"]] = r

    merged = {r["index"]: r for r in existing.values()}
    todo = []
    for meta in metas:
        idx = meta["index"]
        if idx in existing and (OUTPUT_DIR / existing[idx]["output_file"]).exists():
            print(f"[{idx:02d}] 已有结果，跳过 ({existing[idx]['output_file']})")
        else:
            todo.append(meta)

    def run_one(meta: dict) -> dict:
        idx = meta["index"]
        in_file = meta["filename"]
        in_path = INPUT_DIR / in_file
        out_file = f"yard_{idx:02d}_after.jpg"
        out_path = OUTPUT_DIR / out_file
        style_name, prompt = STYLE_PROMPTS[(idx - 1) % len(STYLE_PROMPTS)]
        print(f"[{idx:02d}/{len(metas)}] 调用 {model} 生成 {in_file} ({style_name}) ...", flush=True)
        rec = {
            "index": idx,
            "input_file": in_file,
            "output_file": out_file,
            "subreddit": meta.get("subreddit", ""),
            "title": meta.get("title", ""),
            "style": style_name,
            "in_dims": f"{meta.get('width',0)}x{meta.get('height',0)}",
        }
        try:
            img_bytes, api_meta = call_seedream(api_key, model, in_path, prompt, args.size)
            out_path.write_bytes(img_bytes)
            ow, oh = get_image_size(out_path)
            rec.update({
                "status": "ok",
                "latency_s": api_meta["latency_s"],
                "out_dims": f"{ow}x{oh}",
                "api_size": api_meta["output_size_str"],
                "usage": api_meta["usage"],
            })
            print(f"  -> [{idx:02d}] 成功 ({api_meta['latency_s']}s, {ow}x{oh})", flush=True)
        except Exception as e:
            rec.update({"status": "error", "error": str(e), "latency_s": 0, "out_dims": ""})
            print(f"  -> [{idx:02d}] 失败: {e}", flush=True)
        return rec

    if todo:
        with ThreadPoolExecutor(max_workers=max(1, args.workers)) as ex:
            futs = [ex.submit(run_one, m) for m in todo]
            for fut in as_completed(futs):
                rec = fut.result()
                merged[rec["index"]] = rec
                ordered = [merged[k] for k in sorted(merged.keys())]
                RESULTS_PATH.write_text(json.dumps(ordered, ensure_ascii=False, indent=2), encoding="utf-8")
                render_html_report(ordered, model)
    else:
        ordered = [merged[k] for k in sorted(merged.keys())]
        render_html_report(ordered, model)

    print(f"\n完成！对比报告已生成：{REPORT_PATH}")


if __name__ == "__main__":
    main()
