#!/usr/bin/env python3
"""使用 Google Gemini 3.1 Flash Image 对 10 张代表性北美庭院实拍图做同图 A/B 对比，生成三栏对比页。"""

import argparse
import base64
import html
import json
import subprocess
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

BASE_DIR = Path(__file__).parent
ENV_PATH = BASE_DIR / ".env.eval"
INPUT_DIR = BASE_DIR / "inputs"
SEEDREAM_DIR = BASE_DIR / "outputs"
GEMINI_DIR = BASE_DIR / "outputs_gemini"
META_PATH = BASE_DIR / "inputs_meta.json"
SEEDREAM_RESULTS_PATH = BASE_DIR / "results.json"
GEMINI_RESULTS_PATH = BASE_DIR / "results_gemini.json"
AB_REPORT_PATH = BASE_DIR / "ab_compare.html"

SAMPLE_INDICES = [1, 3, 7, 9, 12, 13, 14, 20, 27, 30]

STYLE_PROMPTS = [
    (
        "Modern Low-Maintenance American Backyard",
        "Redesign ONLY the yard, lawn, planting beds, soil, and groundcover in this real residential photo into a polished, low-maintenance modern American landscape. "
        "STRICTLY PRESERVE the exact existing house exterior, roof, siding, brick, windows, doors, porch, fence, gates, property boundaries, neighboring houses, concrete or asphalt driveway, camera angle, and daylight direction without altering, removing, or moving any architectural structures. "
        "Replace patchy grass or bare dirt with lush healthy turf, clean dark mulch garden beds with ornamental grasses, lavender, boxwood, and native perennials, and natural flagstone stepping stones where appropriate. "
        "Photorealistic real-estate photography, natural sunlight matching the original photo, realistic shadows, no fantasy elements, no text, no watermark."
    ),
    (
        "Cottage Garden & Native Perennials",
        "Redesign ONLY the landscaping, lawn, flower beds, and ground areas in this real homeowner yard photo into a charming American cottage garden with layered native perennials. "
        "STRICTLY KEEP the exact house architecture, siding, roof, windows, doors, deck, patio structure, wooden or vinyl fences, gates, driveways, large mature trees, and camera perspective completely unchanged. "
        "Add curved stone-edged planting beds filled with hydrangeas, coneflowers, salvia, hostas, and evergreen shrubs, plus healthy green grass and tidy walkways. "
        "Photorealistic natural daylight photograph matching original lighting and shadows, realistic buildable landscaping, no CGI look, no text."
    ),
    (
        "Warm Entertaining Patio & Drought-Tolerant Yard",
        "Redesign ONLY the lawn, soil, and planting beds in this real residential yard photo into a welcoming American landscape with warm dark mulch borders, neat flagstone stepping paths in the grass, and drought-tolerant native shrubs, ornamental grasses, and flowering perennials. "
        "DO NOT change, remove, move, or distort the house, windows, doors, roofline, siding, fences, gates, retaining walls, concrete or asphalt driveways, sidewalks, or camera angle. Keep all existing buildings, fences, gates, and driveways 100% identical to the input photo. "
        "Photorealistic natural daylight, consistent shadows with the original scene, realistic homeowner-budget landscaping, no exaggerated luxury mansions, no text."
    ),
]


def load_env(path: Path) -> dict[str, str]:
    env = {}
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


def call_gemini(api_key: str, model: str, image_path: Path, prompt: str) -> tuple[bytes, dict]:
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
    img_b64 = base64.b64encode(image_path.read_bytes()).decode("ascii")
    payload = {
        "contents": [
            {
                "parts": [
                    {"inlineData": {"mimeType": "image/jpeg", "data": img_b64}},
                    {"text": prompt},
                ]
            }
        ],
        "generationConfig": {
            "responseModalities": ["IMAGE"],
        },
    }
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            raw = resp.read().decode("utf-8")
            latency = round(time.time() - t0, 2)
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {e.code}: {err_body[:400]}") from e

    data = json.loads(raw)
    cands = data.get("candidates") or []
    img_bytes = None
    mime = "image/png"
    for cand in cands:
        parts = ((cand.get("content") or {}).get("parts")) or []
        for p in parts:
            inline = p.get("inlineData") or p.get("inline_data")
            if inline and inline.get("data"):
                img_bytes = base64.b64decode(inline["data"])
                mime = inline.get("mimeType") or inline.get("mime_type") or "image/png"
                break
        if img_bytes:
            break

    if not img_bytes:
        raise RuntimeError(f"响应未包含图片: {raw[:400]}")

    return img_bytes, {
        "latency_s": latency,
        "mime": mime,
        "usage": data.get("usageMetadata") or {},
    }


def render_ab_html(gemini_records: list[dict], seedream_map: dict[int, dict], model: str) -> None:
    rows = []
    for rec in gemini_records:
        idx = rec["index"]
        sd = seedream_map.get(idx, {})
        in_rel = f"inputs/{rec['input_file']}"
        sd_rel = f"outputs/{sd.get('output_file', '')}"
        gm_rel = f"outputs_gemini/{rec.get('output_file', '')}"
        title = html.escape(rec.get("title", "")[:85])
        style = html.escape(rec.get("style", ""))
        gm_block = (
            f'<a href="{gm_rel}" target="_blank"><img src="{gm_rel}" loading="lazy"></a>'
            if rec.get("status") == "ok"
            else f'<div class="err">失败：{html.escape(rec.get("error",""))}</div>'
        )
        rows.append(f"""
        <div class="card">
          <div class="head">
            <div><strong>#{idx:02d}</strong> · <span class="tag">{style}</span> · <span class="muted">{title}</span></div>
          </div>
          <div class="cols">
            <div class="col">
              <div class="lbl">原图 Before ({rec.get('in_dims','')})</div>
              <a href="{in_rel}" target="_blank"><img src="{in_rel}" loading="lazy"></a>
            </div>
            <div class="col">
              <div class="lbl sd">Seedream 5.5 ({sd.get('latency_s','-')}s · {sd.get('out_dims','-')} · ≈$0.018)</div>
              <a href="{sd_rel}" target="_blank"><img src="{sd_rel}" loading="lazy"></a>
            </div>
            <div class="col">
              <div class="lbl gm">{html.escape(model)} ({rec.get('latency_s','-')}s · {rec.get('out_dims','-')} · ≈$0.067–$0.10)</div>
              {gm_block}
            </div>
          </div>
        </div>
        """)

    ok_gm = [r for r in gemini_records if r.get("status") == "ok"]
    avg_gm = round(sum(r["latency_s"] for r in ok_gm) / max(len(ok_gm), 1), 2)
    sd_subset = [seedream_map[r["index"]] for r in gemini_records if r["index"] in seedream_map and seedream_map[r["index"]].get("status") == "ok"]
    avg_sd = round(sum(r["latency_s"] for r in sd_subset) / max(len(sd_subset), 1), 2)

    doc = f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>TrueYard A/B 盲测：Seedream 5.5 vs {html.escape(model)}</title>
<style>
  body {{ font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; background:#0f172a; color:#e2e8f0; margin:0; padding:24px; }}
  .top {{ background:#1e293b; border:1px solid #334155; border-radius:12px; padding:16px 20px; margin-bottom:20px; }}
  .card {{ background:#1e293b; border:1px solid #334155; border-radius:12px; padding:14px; margin-bottom:20px; }}
  .head {{ margin-bottom:10px; font-size:14px; }}
  .tag {{ background:#334155; padding:2px 8px; border-radius:6px; font-size:12px; }}
  .muted {{ color:#94a3b8; font-size:12px; }}
  .cols {{ display:grid; grid-template-columns:1fr 1fr 1fr; gap:12px; }}
  .col img {{ width:100%; height:280px; object-fit:contain; background:#020617; border-radius:8px; border:1px solid #334155; }}
  .lbl {{ font-size:12px; font-weight:600; margin-bottom:6px; color:#cbd5e1; }}
  .lbl.sd {{ color:#38bdf8; }}
  .lbl.gm {{ color:#a78bfa; }}
  .err {{ background:#450a0a; color:#fecaca; padding:12px; border-radius:8px; font-size:12px; }}
</style>
</head>
<body>
  <div class="top">
    <h2 style="margin:0 0 6px 0;">TrueYard 10张同图 A/B 盲测：Seedream 5.5 vs {html.escape(model)}</h2>
    <div style="font-size:14px; color:#cbd5e1;">
      Seedream 5.5：平均耗时 <strong>{avg_sd}s</strong> · 约 <strong>$0.018/张</strong>（国内 ¥0.13） &nbsp;|&nbsp;
      {html.escape(model)}：成功 <strong>{len(ok_gm)}/{len(gemini_records)}</strong> · 平均耗时 <strong>{avg_gm}s</strong> · 约 <strong>$0.067–$0.10/张</strong>（海外直连合规）
    </div>
  </div>
  {"".join(rows)}
</body>
</html>
"""
    AB_REPORT_PATH.write_text(doc, encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", default="gemini-3.1-flash-image", help="Gemini 图像模型 ID")
    parser.add_argument("--workers", type=int, default=3)
    args = parser.parse_args()

    env = load_env(ENV_PATH)
    api_key = env.get("GEMINI_API_KEY", "")
    if not api_key:
        raise RuntimeError(".env.eval 中缺少 GEMINI_API_KEY")

    metas_all = {m["index"]: m for m in json.loads(META_PATH.read_text(encoding="utf-8"))}
    seedream_map = {r["index"]: r for r in json.loads(SEEDREAM_RESULTS_PATH.read_text(encoding="utf-8"))}
    GEMINI_DIR.mkdir(parents=True, exist_ok=True)

    metas = [metas_all[i] for i in SAMPLE_INDICES if i in metas_all]
    results = []

    def run_one(meta: dict) -> dict:
        idx = meta["index"]
        in_file = meta["filename"]
        in_path = INPUT_DIR / in_file
        style_name, prompt = STYLE_PROMPTS[(idx - 1) % len(STYLE_PROMPTS)]
        print(f"[{idx:02d}] 调用 {args.model} 生成 {in_file} ...", flush=True)
        rec = {
            "index": idx,
            "input_file": in_file,
            "title": meta.get("title", ""),
            "style": style_name,
            "in_dims": f"{meta.get('width',0)}x{meta.get('height',0)}",
        }
        try:
            img_bytes, api_meta = call_gemini(api_key, args.model, in_path, prompt)
            ext = "png" if "png" in api_meta["mime"] else "jpg"
            out_file = f"yard_{idx:02d}_gemini.{ext}"
            out_path = GEMINI_DIR / out_file
            out_path.write_bytes(img_bytes)
            ow, oh = get_image_size(out_path)
            rec.update({
                "status": "ok",
                "output_file": out_file,
                "latency_s": api_meta["latency_s"],
                "out_dims": f"{ow}x{oh}",
                "usage": api_meta["usage"],
            })
            print(f"  -> [{idx:02d}] 成功 ({api_meta['latency_s']}s, {ow}x{oh})", flush=True)
        except Exception as e:
            rec.update({"status": "error", "error": str(e), "latency_s": 0, "out_dims": ""})
            print(f"  -> [{idx:02d}] 失败: {e}", flush=True)
        return rec

    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as ex:
        futs = [ex.submit(run_one, m) for m in metas]
        for fut in as_completed(futs):
            results.append(fut.result())

    results.sort(key=lambda x: x["index"])
    GEMINI_RESULTS_PATH.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    render_ab_html(results, seedream_map, args.model)
    print(f"\n完成！三栏对比页已生成：{AB_REPORT_PATH}")


if __name__ == "__main__":
    main()
