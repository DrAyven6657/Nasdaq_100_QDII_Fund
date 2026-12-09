#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
generate_summary.py —— 每日 AI 摘要（AI 应用课·阶段 1）
调用链：scrape.py main() 收尾 → main(old_snapshot, new_data)：
  diff 出值得播报的变化 → DeepSeek 生成固定结构 JSON → 手工校验 → 写入
  public/ai_summary.json + ai_summary.js（file:// 兼容副本，同 data.js 哲学）。
铁律：AI 失败只降级、绝不阻断抓数——本模块吞掉一切异常只打警告；
无 key / 无变化时直接跳过。LLM 失败时磁盘上残留的上一份摘要自动成为"最新值"。
离线自检：python generate_summary.py（假数据走 diff 与校验，不发网、不花钱、不写文件）
"""

import json
import os
import time
import urllib.error
import urllib.request

_BASE = os.path.dirname(os.path.abspath(__file__))
OUT_JSON = os.path.join(_BASE, "public", "ai_summary.json")
OUT_JS = os.path.join(_BASE, "public", "ai_summary.js")

API_URL = "https://api.deepseek.com/chat/completions"
MODEL = "deepseek-chat"
TEMPERATURE = 0.2     # 播报任务求稳；低温口径已在 test_llm.py 实证
RETRY = 2             # 429/5xx 退避重试次数（间隔递增，同 fetch 哲学）
NAV_PCT_MIN = 0.5     # 基金净值日变化超过该百分点才值得播（日常水波动进清单会淹没重点）
IDX_PCT_MIN = 0.3     # 指数当日涨跌超过该百分点才播

# system 说明书三要素：角色 + 输出 schema + 红线。刻意写足长度（KV 缓存 64 token 块
# 的教训）且置于请求开头——天天不变的前缀是缓存命中主粮；diff 垫在 user 尾部。
SYSTEM_PROMPT = (
    "你是基金数据播报员，为基金监控网站撰写每日一瞥。你会收到一份「今日变化清单」（JSON）。\n"
    "只输出 JSON，结构：{\"headline\": \"一句话总结今日变化\", \"highlights\": [\"要点，最多五条\"], "
    "\"caution\": \"风险提示一句\"}\n"
    "规则：只允许陈述清单里出现的事实与数字；不做任何预测、不推荐买卖、不编造清单之外的信息；"
    "caution 必须包含「不构成投资建议」。"
)


def call_llm(system, user, api_key, timeout=60):
    """裸调 DeepSeek（纯标准库，同 scrape.py 风格）：返回 content 文本。
    429/5xx 退避重试；其余 4xx 是配置类错误（key/参数），重试无义，直接抛。"""
    body = {
        "model": MODEL,
        "temperature": TEMPERATURE,
        "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},   # 变化清单垫最后：变的部分只吃 miss
        ],
    }
    last_err = None
    for i in range(RETRY + 1):
        try:
            req = urllib.request.Request(
                API_URL,
                data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
                headers={"Content-Type": "application/json",
                         "Authorization": "Bearer " + api_key})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read())["choices"][0]["message"]["content"]
        except urllib.error.HTTPError as e:
            if e.code == 429 or e.code >= 500:
                last_err = e
            else:
                raise
        except Exception as e:  # noqa 网络超时类一并退避重试
            last_err = e
        time.sleep(2.0 * (i + 1))
    raise RuntimeError(f"LLM 调用失败: {last_err}")


def _num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def get_diff(old, new):
    """对比两份 data.json，输出「人话版」变化清单（list[str]，每个元素一句）。
    只挑值得播报的：申购状态/限购变化必报；净值日变化超阈值才报；
    指数播「本次抓数时点的当日涨跌快照」（它是时点数据，不是两次抓数的对比，措辞已注明）。"""
    lines = []
    old_funds = {f.get("code"): f for f in (old or {}).get("funds", []) or []}
    for f in (new or {}).get("funds", []) or []:
        o = old_funds.get(f.get("code")) or {}
        label = f"{f.get('name') or '?'}（{f.get('code')}）"
        if f.get("otc_status") and o.get("otc_status") != f["otc_status"]:
            lines.append(f"{label}申购状态变化：{o.get('otc_status') or '未知'} → {f['otc_status']}")
        if (f.get("otc_limit") or None) != (o.get("otc_limit") or None):
            lines.append(f"{label}单日限购：{o.get('otc_limit') or '无'} → {f.get('otc_limit') or '已解除'}")
        ov, nv = _num(o.get("nav")), _num(f.get("nav"))
        if ov and nv and nv != ov:
            pct = (nv - ov) / ov * 100
            if abs(pct) >= NAV_PCT_MIN:
                lines.append(f"{label}单位净值 {ov} → {nv}（{pct:+.2f}%）")
    for k, v in ((new or {}).get("index_quotes", {}) or {}).items():
        pct = _num(v.get("pct"))
        if pct is not None and abs(pct) >= IDX_PCT_MIN:
            lines.append(f"行情快照 {k}：{v.get('price')}（当日 {pct:+.2f}%）")
    return lines


def validate_summary(d):
    """防线②下半段——手工 schema 校验：JSON 模式只保证「能解析」，
    不保证「字段对」，这里把结构不合的一律拦下（失败则整体沿用旧摘要）。"""
    if not isinstance(d, dict):
        raise ValueError("模型输出不是 JSON 对象")
    if not isinstance(d.get("headline"), str) or not d["headline"].strip():
        raise ValueError("headline 缺失或非字符串")
    hl = d.get("highlights")
    if (not isinstance(hl, list) or not hl
            or not all(isinstance(x, str) and x.strip() for x in hl)):
        raise ValueError("highlights 必须为非空的字符串数组")
    if not isinstance(d.get("caution"), str) or not d["caution"].strip():
        raise ValueError("caution 缺失")
    return d


def build(old, new, llm_fn=None):
    """完整管线：diff → LLM → 校验 → 落盘。返回 {status, ...} 供日志。
    llm_fn 可注入（自检用假模型）；成功才写盘——写失败/解析失败时旧文件自然保留为兜底。"""
    lines = get_diff(old, new)
    if not lines:
        return {"status": "skip", "reason": "无值得播报的变化（不花钱请模型）"}
    api_key = os.environ.get("LLM_API_KEY", "")
    if not api_key:
        return {"status": "skip", "reason": "未配置 LLM_API_KEY（本地无 key 跳过，不影响抓数）"}
    user_prompt = json.dumps({"今日变化清单": lines}, ensure_ascii=False)
    content = (llm_fn(SYSTEM_PROMPT, user_prompt) if llm_fn is not None
               else call_llm(SYSTEM_PROMPT, user_prompt, api_key))
    summary = validate_summary(json.loads(content))
    payload = {"updated": new.get("updated"), **summary}
    with open(OUT_JSON, "w", encoding="utf-8") as f:
        f.write(json.dumps(payload, ensure_ascii=False, indent=2))
    # .js 副本：照抄 data.js 的 file:// 兼容设计（<script> 全局变量，双击 index.html 直开）
    with open(OUT_JS, "w", encoding="utf-8") as f:
        f.write("window.AI_SUMMARY = " + json.dumps(payload, ensure_ascii=False) + ";\n")
    return {"status": "ok", "headline": summary["headline"],
            "n_highlights": len(summary["highlights"]), "n_changes": len(lines)}


def main(old, new):
    """scrape.py 收尾入口：吞掉一切异常，AI 出任何事只打警告——上一份摘要文件自然沿用。"""
    try:
        r = build(old, new)
        if r["status"] == "ok":
            print(f"  [AI摘要] 已生成：{r['headline']}"
                  f"（{r['n_highlights']} 条要点 / {r['n_changes']} 项变化）")
        else:
            print(f"  [AI摘要] 跳过：{r['reason']}")
    except Exception as e:  # noqa
        print(f"  [AI摘要] 失败（沿用上一次摘要）：{e}")


if __name__ == "__main__":
    # ---- 离线自检：假数据 + 假模型只走 diff 与校验两段，不发网、不花钱、不写文件 ----
    fake_old = {"funds": [
        {"code": "270042", "name": "广发纳指100", "otc_status": "开放申购", "otc_limit": None, "nav": 2.0},
        {"code": "040046", "name": "华安纳斯达克100", "otc_status": "开放申购", "otc_limit": "单日100元", "nav": 2.0},
    ]}
    fake_new = {"updated": "2026-12-07 16:00:00", "funds": [
        {"code": "270042", "name": "广发纳指100", "otc_status": "限大额", "otc_limit": "单日1000元", "nav": 2.05},
        {"code": "040046", "name": "华安纳斯达克100", "otc_status": "开放申购", "otc_limit": "单日100元", "nav": 2.0},
    ], "index_quotes": {"纳指100": {"price": 20000, "pct": 1.23}}}

    diff = get_diff(fake_old, fake_new)
    print(f"自检① diff：应为 4 条（状态/限额/净值/指数快照）→ 实际 {len(diff)} 条")
    for x in diff:
        print("   -", x)
    assert len(diff) == 4, "diff 条数不符"
    assert any("申购状态变化" in x for x in diff), "状态变化该报未报"
    assert any("已解除" not in x and "单日限购" in x for x in diff), "限额变化该报未报"

    fake_llm_out = json.dumps({"headline": "广发纳指100 转为限大额",
                               "highlights": ["广发纳指100 申购状态由开放申购调整为限大额",
                                              "行情快照：纳指100 当日上涨"],
                               "caution": "以上为自动生成摘要，不构成投资建议"}, ensure_ascii=False)
    summary = validate_summary(json.loads(fake_llm_out))
    assert summary["headline"] and summary["highlights"] and summary["caution"]
    print("自检② schema 校验：通过")
    try:
        validate_summary(json.loads('{"headline": "", "highlights": ["x"], "caution": "y"}'))
        raise SystemExit("自检失败：空 headline 竟然通过校验")
    except ValueError:
        print("自检③ 脏数据拦截：通过（空 headline 被拒）")
    print("自检完成：diff / 校验逻辑正常（未触碰 public/ 下任何文件）")
