#!/usr/bin/env python3
"""清洗候选集并从 Wikimedia Commons 补齐 30 张现代真实独栋住宅后院/前院实拍图。"""

import json
import re
import subprocess
import time
import urllib.parse
import urllib.request
from pathlib import Path

BASE_DIR = Path(__file__).parent
OUT_DIR = BASE_DIR / "inputs"
META_PATH = BASE_DIR / "inputs_meta.json"
TARGET_COUNT = 30

# 仅保留已核验的现代真实住宅图（1-5, 7-9, 11-12, 14-19）
KEEP_INDICES = {1, 2, 3, 4, 5, 7, 8, 9, 11, 12, 14, 15, 16, 17, 18, 19}

SEARCH_QUERIES = [
    ("backyard lawn", "backyard-lawn"),
    ("backyard fence", "backyard-fence"),
    ("suburban house", "suburban-house"),
    ("house lawn", "house-lawn"),
    ("front lawn", "front-lawn"),
    ("ranch house", "ranch-house"),
    ("bungalow house", "bungalow-house"),
    ("wooden fence house", "wooden-fence"),
    ("backyard grass", "backyard-grass"),
    ("patio backyard", "patio-backyard"),
    ("house porch lawn", "porch-lawn"),
    ("detached house garden", "detached-garden"),
]

EXCLUDE_TITLE_WORDS = [
    "map", "plan", "diagram", "drawing", "sketch", "logo", "icon", "svg",
    "painting", "illustration", "aerial", "satellite", "historical", "geograph",
    "interior", "kitchen", "bedroom", "bathroom", "dog", "cat", "bird", "squirrel", "deer",
    "flower", "closeup", "macro", "insect", "mushroom", "party", "snow", "winter",
    "sculpture", "museum", "book", "page", "engraving", "postcard", "stamp", "am 82",
    "pub", "inn ", "church", "school", "hotel", "castle", "palace", "ruin", "cemetery",
    "statue", "bike", "bicycle", "car ", "truck", "construction", "demolition", "fire",
]

YEAR_OLD_RE = re.compile(r"\b(17\d\d|18\d\d|19[0-8]\d)\b")

HEADERS = {
    "User-Agent": "TrueYardEvalBot/1.0 (https://trueyardai.com; eval-research) python-urllib/3",
    "Accept": "application/json",
}


def fetch_json(url: str) -> dict:
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def download_file(url: str, dest: Path) -> bool:
    req = urllib.request.Request(url, headers={"User-Agent": HEADERS["User-Agent"]})
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = resp.read()
    if len(data) < 40_000:
        return False
    dest.write_bytes(data)
    return True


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


def convert_to_jpeg_max_1600(src: Path, dst: Path) -> tuple[int, int]:
    subprocess.run(
        ["sips", "-s", "format", "jpeg", "-s", "formatOptions", "88", "-Z", "1600", str(src), "--out", str(dst)],
        capture_output=True,
        check=True,
    )
    return get_image_size(dst)


def search_commons(query: str, limit: int = 25) -> list[dict]:
    params = {
        "action": "query",
        "format": "json",
        "generator": "search",
        "gsrnamespace": "6",
        "gsrsearch": f"{query} filetype:bitmap",
        "gsrlimit": str(limit),
        "prop": "imageinfo",
        "iiprop": "url|size|mime",
        "iiurlwidth": "1600",
    }
    url = "https://commons.wikimedia.org/w/api.php?" + urllib.parse.urlencode(params)
    data = fetch_json(url)
    pages = (data.get("query") or {}).get("pages") or {}
    results = []
    for p in pages.values():
        infos = p.get("imageinfo") or []
        if not infos:
            continue
        info = infos[0]
        if info.get("mime") not in ("image/jpeg", "image/png"):
            continue
        w, h = info.get("width", 0), info.get("height", 0)
        if min(w, h) < 700:
            continue
        ratio = w / h if h else 0
        if ratio < 0.75 or ratio > 1.85:
            continue
        title = p.get("title", "")
        t_low = title.lower()
        if any(bad in t_low for bad in EXCLUDE_TITLE_WORDS):
            continue
        if YEAR_OLD_RE.search(t_low):
            continue
        thumb_url = info.get("thumburl") or info.get("url")
        if not thumb_url:
            continue
        results.append({
            "pageid": str(p.get("pageid", "")),
            "title": title.replace("File:", ""),
            "url": thumb_url,
            "orig_url": info.get("descriptionurl", ""),
            "width": w,
            "height": h,
        })
    return results


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    old_meta = json.loads(META_PATH.read_text(encoding="utf-8")) if META_PATH.exists() else []

    # 1. 保留已验证的前 16 张并重新连续编号（前 5 张保持 1-5 不动，避免影响已跑好的输出）
    kept = []
    kept_files = set()
    for item in old_meta:
        if item["index"] in KEEP_INDICES:
            kept.append(item)
            kept_files.add(item["filename"])

    # 清理不需要的旧图片
    for p in OUT_DIR.glob("yard_*.jpg"):
        if p.name not in kept_files:
            p.unlink(missing_ok=True)

    # 重新把 6..16 的文件重命名为连续的 yard_06..yard_16
    reindexed = []
    for new_i, item in enumerate(kept, start=1):
        old_file = OUT_DIR / item["filename"]
        new_name = f"yard_{new_i:02d}.jpg"
        new_file = OUT_DIR / new_name
        if old_file != new_file and old_file.exists():
            old_file.rename(new_file)
        item["index"] = new_i
        item["filename"] = new_name
        reindexed.append(item)

    collected = reindexed
    seen_ids = {item["post_id"] for item in collected}
    print(f"清洗后保留 {len(collected)} 张高质量实拍图，开始补齐剩余 {TARGET_COUNT - len(collected)} 张...")

    idx = len(collected) + 1
    for query, tag in SEARCH_QUERIES:
        if len(collected) >= TARGET_COUNT:
            break
        print(f"搜索 Wikimedia Commons: '{query}' ...")
        try:
            candidates = search_commons(query, limit=25)
        except Exception as e:
            print(f"  搜索失败: {e}")
            continue

        picked = 0
        for item in candidates:
            if len(collected) >= TARGET_COUNT or picked >= 3:
                break
            pid = item["pageid"]
            if pid in seen_ids:
                continue

            tmp_path = OUT_DIR / f"_tmp_{pid}.img"
            out_name = f"yard_{idx:02d}.jpg"
            out_path = OUT_DIR / out_name
            try:
                if not download_file(item["url"], tmp_path):
                    tmp_path.unlink(missing_ok=True)
                    continue
                nw, nh = convert_to_jpeg_max_1600(tmp_path, out_path)
                tmp_path.unlink(missing_ok=True)
                if min(nw, nh) < 600:
                    out_path.unlink(missing_ok=True)
                    continue
                seen_ids.add(pid)
                collected.append({
                    "index": idx,
                    "filename": out_name,
                    "subreddit": tag,
                    "post_id": pid,
                    "title": item["title"],
                    "permalink": item["orig_url"],
                    "width": nw,
                    "height": nh,
                })
                print(f"  [{idx:02d}/{TARGET_COUNT}] {out_name} ({nw}x{nh}) - {item['title'][:65]}")
                idx += 1
                picked += 1
                time.sleep(0.2)
            except Exception as e:
                tmp_path.unlink(missing_ok=True)
                print(f"  跳过 {pid}: {e}")
        time.sleep(0.4)

    META_PATH.write_text(json.dumps(collected, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n完成：共收集 {len(collected)} 张真实住宅院子图。")


if __name__ == "__main__":
    main()
