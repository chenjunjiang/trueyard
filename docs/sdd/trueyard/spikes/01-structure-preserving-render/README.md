# Spike 01 · 自动保结构庭院图生图实测（30 张真实住宅照盲测）

> source: docs/sdd/trueyard/spec.md (AC-004) · 实验日期：2026-12-23

## 1. 要回答的问题
不靠用户手涂遮罩（Manual Masking），直接用图生图大模型对真实美国独栋房主拍的前后院照片重绘景观，**房屋门窗、屋顶、木栅栏、车道能否保持不变**，且单张成本控制在红线内？

## 2. 实验前定死的合格线
- **保结构通过率** ≥ 60%（30 张真实住宅前后院照片中 ≥ 18 张房屋/门窗/围栏不变形且可直接作灵感）
- **单张成本** ≤ $0.15 / 张
- **平均耗时** < 60 秒 / 张

## 3. 实验做法
- **真实样本**：从 Wikimedia Commons 收集 30 张不同场景的真实住宅前后院照片（涵盖木栅栏后院、红砖独栋、冬季雪地木甲板、柏油车道+汽车、杂乱菜园+铁栅栏、老破水泥后院等，统一压缩长边 ≤ 1600px JPEG）。
- **模型与调用**：`Doubao-Seedream-5.5`（`doubao-seedream-5-5-261028`），通过 `eval_seedream.py` 传入原图 Base64 + 3 套保结构 Prompt（含显式保护房屋/门窗/围栏/车道/大门），输出 `size: "2K"`、`watermark: false`。
- **实际花费**：30 张共花费 ≈ ¥3.9（约 $0.54）。

## 4. 实测结果：**强通过（GO）**
- **API 成功率**：30 / 30（100%），零超时、零报错，自动保持原图宽高比输出 2K 高清图。
- **保结构通过率**：**26 / 30 = 86.7%**（剔除 1 张非院子的派对人像图后为 **89.7%**），远超 60% 合格线。
- **单张成本**：**≈ ¥0.13 / 张（约 $0.018）**（海外 BytePlus ModelArk 约 $0.03–$0.04），远低于 $0.15 红线。
- **平均耗时**：**~23 秒 / 张**。
- **4 张失败原因与工程规避**：
  - `#08`、`#11`：原图是桌面/仰拍墙面特写几乎无地面 → 在上传区加一句构图提示；
  - `#14`：删掉了画面中央的木栅栏门 → Prompt 显式加入 `gates` 不可删除；
  - `#21`：满屏派对人群与充气泳池，非院子照片。

## 5. 证据与复现文件
- 交互式 Before/After 对比页：[eval_report.html](file:///Users/chenjunjiang/workspace/abroad_pro/research/20261223_ai-landscape/eval_30/eval_report.html)
- 原始脚本与结果：[eval_seedream.py](file:///Users/chenjunjiang/workspace/abroad_pro/research/20261223_ai-landscape/eval_30/eval_seedream.py) · [results.json](file:///Users/chenjunjiang/workspace/abroad_pro/research/20261223_ai-landscape/eval_30/results.json)

## 6. 正式上线合规切换说明
本次本地测试使用火山方舟北京节点；面向美国用户正式上线时，通过可插拔生图适配层（`ImageProvider`）切换为 **BytePlus ModelArk 海外节点（新加坡/美国）** 或 **Google Gemini Paid Tier（`gemini-3.1-flash-image`）**，满足 CCPA 与「不拿用户房屋照片训练模型」条款。
