#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
纳斯达克100 QDII 基金监控 —— 每日抓取脚本
================================================

数据源（均免费、无需登录）：
  1. 净值/名称/申购费 天天基金 pingzhongdata（Data_netWorthTrend 末条为最新净值）
  2. 申购状态/限购金额/跟踪误差  天天基金基金详情页 HTML
  3. 管理费/托管费/销售服务费   天天基金基金概况页（f10 jbgk）
  4. QQQ 基金持仓              Invesco 官方 dng-api（T-1 口径，失败回落 stockanalysis
                                转载）；北京时间 05:00 起每日首个班次抓一次

输出：data.json / data.js（供 index.html 渲染，另附 QQQ 基金持仓块 qqq_holdings）、
     kline_data.js（指数日K，含纳指100 历史拼接）

用法：python scrape.py
"""

import urllib.request
import json
import math
import re
import time
import datetime
import os

# 基金清单：(代码, 市场, 类型, 指数, 基金公司)
#   市场：'sh' 沪市 / 'sz' 深市 / None 场外（无场内交易）
#   类型：'ETF' / 'LOF' / '场外'
#   指数：'纳指100' / '标普500' / '纳指科技'
#   仅保留 A 类份额（C/D/E/F/I 类份额已去掉）
FUNDS = [
    # ================= 纳斯达克100（场外 A 类） =================
    ("270042", None, "场外", "纳指100", "广发基金"),
    ("040046", None, "场外", "纳指100", "华安基金"),
    ("000834", None, "场外", "纳指100", "大成基金"),
    ("539001", None, "场外", "纳指100", "建信基金"),
    ("016452", None, "场外", "纳指100", "南方基金"),
    ("018043", None, "场外", "纳指100", "天弘基金"),
    ("019172", None, "场外", "纳指100", "摩根基金"),
    ("018966", None, "场外", "纳指100", "汇添富基金"),
    ("019524", None, "场外", "纳指100", "华泰柏瑞基金"),
    ("019547", None, "场外", "纳指100", "招商基金"),
    ("019441", None, "场外", "纳指100", "万家基金"),
    ("019736", None, "场外", "纳指100", "宝盈基金"),
    ("160213", "sz", "LOF", "纳指100", "国泰基金"),
    ("161130", "sz", "LOF", "纳指100", "易方达基金"),
    ("015299", None, "场外", "纳指100", "华夏基金"),
    ("016532", None, "场外", "纳指100", "嘉实基金"),
    ("016055", None, "场外", "纳指100", "博时基金"),
    # ================= 纳指科技（场外 A 类） =================
    ("017091", None, "场外", "纳指科技", "景顺长城基金"),
    # ================= 标普500（场外 A 类） =================
    ("050025", None, "场外", "标普500", "博时基金"),
    ("018064", None, "场外", "标普500", "华夏基金"),
    ("096001", None, "场外", "标普500", "大成基金"),
    ("017641", None, "场外", "标普500", "摩根基金"),
]

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36"
_OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "public")
os.makedirs(_OUT_DIR, exist_ok=True)   # public/ 目录随用随建
OUT_FILE = os.path.join(_OUT_DIR, "data.json")
JS_FILE = os.path.join(_OUT_DIR, "data.js")
KLINE_JS = os.path.join(_OUT_DIR, "kline_data.js")


def fetch(url, referer="https://fund.eastmoney.com/", retry=3, raw=False):
    """GET 请求，返回 bytes（raw=True）或解码后的 str。"""
    last_err = None
    for i in range(retry):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": referer})
            with urllib.request.urlopen(req, timeout=20) as resp:
                data = resp.read()
                return data if raw else data.decode("utf-8", errors="replace")
        except Exception as e:  # noqa
            last_err = e
            time.sleep(1.0 * (i + 1))
    raise RuntimeError(f"请求失败 {url}: {last_err}")


# ---------------------------------------------------------------- VIX 小数据块
def extract_vix_closes(limit=252):
    """从烤库产物 kline_data.js 提炼 VIX 近一年收盘序列。

    kline_data.js（2.9MB 全量日K）只有 K 线与定投板块才懒加载，监控页的恐慌
    温度计永远等不到它——烤库时把近 252 个交易日收盘（约 3KB）捎进 data.js 的
    vix_hist 块，监控页首屏即可画「近 1 年分位 + 52 周高低 + 温度计」。
    解析失败返回 None（调用方沿用 data.json 里的旧值，兜底口径同全文件）。"""
    try:
        with open(KLINE_JS, encoding="utf-8") as f:
            src = f.read()
        line = next((l for l in src.splitlines()
                     if l.lstrip().startswith("window.KLINE_DATA")), None)
        if not line:
            return None
        data = json.loads(line.split("=", 1)[1].rstrip().rstrip(";"))
        rows = data.get("VIX") or []
        closes = []
        for r in rows:
            if isinstance(r, dict):
                c = r.get("c")
            elif isinstance(r, (list, tuple)) and len(r) > 2:
                c = r[2]
            else:
                c = None
            if isinstance(c, (int, float)) and c > 0:
                closes.append(round(float(c), 2))
        return closes[-limit:] or None
    except Exception:
        return None


# ---------------------------------------------------------------- 净值/名称/申购费
def _ret_1y_from_series(points):
    """points: [(时间戳ms, 数值), ...] 按时间升序。返回「最新 vs 约365天前」的涨跌幅 %。"""
    if not points:
        return None
    last_ts, last_v = points[-1]
    if not last_v:
        return None
    target = last_ts - 365 * 24 * 3600 * 1000
    prev = None
    for ts, v in points:  # 顺序遍历，找第一个 >= target 的值
        if ts >= target:
            prev = v
            break
    if not prev:
        return None
    return round((last_v - prev) / prev * 100, 2)


def fetch_nav(code):
    """从 pingzhongdata 拿最新单位净值 + 净值日期 + 名称 + 申购费率。返回 dict 或 None。"""
    url = f"https://fund.eastmoney.com/pingzhongdata/{code}.js"
    js = fetch(url)
    name = None
    nav = None
    nav_date = None
    ret_1y = None
    fee_buy = None
    fee_buy_orig = None
    m = re.search(r'var fS_name = "([^"]+)"', js)
    if m:
        name = m.group(1)
    m = re.search(r'var fS_code = "([^"]+)"', js)
    if m and m.group(1) != code:
        return None  # 代码与接口返回不符，跳过
    # 申购费率：fund_sourceRate 原费率，fund_Rate 天天基金优惠费率
    m = re.search(r'var fund_sourceRate\s*=\s*"([^"]+)"', js)
    if m and m.group(1):
        try:
            fee_buy_orig = float(m.group(1))
        except ValueError:
            pass
    m = re.search(r'var fund_Rate\s*=\s*"([^"]+)"', js)
    if m and m.group(1):
        try:
            fee_buy = float(m.group(1))
        except ValueError:
            pass
    # Data_netWorthTrend = [{"x":...,"y":净值,...}, ...]
    nav_points = []
    m = re.search(r"Data_netWorthTrend = (\[.*?\]);", js)
    if m:
        try:
            arr = json.loads(m.group(1))
            if arr:
                last = arr[-1]
                nav = last.get("y")
                ts = last.get("x")
                if ts:
                    # x 是「净值日 0 点（北京时间）」的毫秒戳，须显式按东八区截日期；
                    # 不带时区会按运行机器的本地时区截断，Actions(UTC) 烤库即据此整体早一天
                    nav_date = datetime.datetime.fromtimestamp(
                        ts / 1000,
                        datetime.timezone(datetime.timedelta(hours=8)),
                    ).strftime("%Y-%m-%d")
                nav_points = [(it["x"], it["y"]) for it in arr if it.get("x") and it.get("y")]
        except Exception:
            nav = None
    if nav is None:
        return None

    # 近一年收益率优先取天天基金官方字段 syl_1n（已复权，含分红再投）。
    # 不能用单位净值算：分红/份额折算会除权，把收益算成大幅亏损
    # （如 160213 于 2025-08-20 每份分红 2.8 元、2025-11-25 每份分红 0.9 元）。
    m = re.search(r'var syl_1n\s*=\s*"([^"]*)"', js)
    if m and m.group(1).strip() not in ("", "-", "--"):
        try:
            ret_1y = round(float(m.group(1)), 2)
        except ValueError:
            ret_1y = None
    # 退路1：累计净值走势（同样已含分红）
    if ret_1y is None:
        m = re.search(r"Data_ACWorthTrend = (\[.*?\]);", js)
        if m:
            try:
                arr = json.loads(m.group(1))
                ret_1y = _ret_1y_from_series(
                    [(p[0], p[1]) for p in arr if isinstance(p, list) and len(p) >= 2]
                )
            except Exception:
                ret_1y = None
    # 退路2：单位净值走势
    if ret_1y is None:
        ret_1y = _ret_1y_from_series(nav_points)
    return {
        "code": code, "name": name, "nav": float(nav), "nav_date": nav_date,
        "fee_buy": fee_buy, "fee_buy_orig": fee_buy_orig, "ret_1y": ret_1y,
    }


# ---------------------------------------------------------------- 申购状态/限购/跟踪误差
def fetch_detail(code, is_otc=True):
    """从详情页拿 场外申购状态(代销视角) + 限购金额 + 年化跟踪误差。返回 dict。

    is_otc=True 表示场外基金，此时「暂不开放购买」判定为代销不销售；
    场内 ETF/LOF 的详情页也常有该提示（仅场外申购通道关闭），故不适用。
    """
    url = f"https://fund.eastmoney.com/{code}.html"
    try:
        html = fetch(url)
    except Exception as e:  # noqa
        print(f"  [警告] 详情页获取失败 {code}: {e}")
        return {"otc_status": None, "otc_limit": None, "tracking_error": None}
    status = None
    # 第一个 staticCell 为场外申购状态（限大额/暂停申购/场内交易/开放申购）
    m = re.search(r"交易状态：</span><span class=\"staticCell\">\s*([^<(]+)", html)
    if m:
        status = m.group(1).strip()
    # 代销渠道不销售该基金（I/D/F 等直销/专属份额在天天基金不上架）
    if is_otc and ("暂不开放购买" in html or "暂不销售" in html):
        status = "暂不销售"
    limit_text = None
    # 仅「限大额」才显示限额金额；「暂停申购」时括号内的上限无实际意义（不抓取）
    if status and ('限大额' in status or '限额' in status):
        m = re.search(r"单日[^<]{0,20}上限([0-9.,]+)\s*(元|万元|万)", html)
        if m:
            num = m.group(1).replace(",", "")
            unit = m.group(2)
            try:
                v = float(num)
                if v == int(v):
                    num = str(int(v))  # 5.00 -> 5
            except ValueError:
                pass
            limit_text = f"单日{num}{unit}"
    # 年化跟踪误差（仅指数基金有）
    tracking_error = None
    m = re.search(r"年化跟踪误差[^0-9]*([0-9.]+)%", html)
    if m:
        try:
            tracking_error = float(m.group(1))
        except ValueError:
            pass
    return {"otc_status": status, "otc_limit": limit_text, "tracking_error": tracking_error}


# ---------------------------------------------------------------- 管理费/托管费/销售服务费
def fetch_fees(code):
    """从基金概况页拿 管理费/托管费/销售服务费（%）。返回 dict。"""
    url = f"https://fundf10.eastmoney.com/jbgk_{code}.html"
    try:
        html = fetch(url, referer="https://fundf10.eastmoney.com/")
    except Exception as e:  # noqa
        print(f"  [警告] 费率页获取失败 {code}: {e}")
        return {"fee_mgmt": None, "fee_custodian": None, "fee_sales": None}
    def _pct(label):
        m = re.search(re.escape(label) + r"</th><td>([0-9.]+)%", html)
        return float(m.group(1)) if m else None
    return {
        "fee_mgmt": _pct("管理费率"),
        "fee_custodian": _pct("托管费率"),
        "fee_sales": _pct("销售服务费率"),
    }


# ---------------------------------------------------------------- 指数实时点位
# 数据源：腾讯行情 qt.gtimg.cn（us.NDX=纳斯达克100，us.INX=标普500，sh000001=上证指数，sz399006=创业板指，
# 与场内 ETF 同一接口，字段位次统一：f3=点位 f31=涨跌 f32=涨跌%）。
INDEX_QUOTES = {
    "纳指100": "us.NDX",
    "标普500": "us.INX",
    "上证指数": "sh000001",
    "创业板指": "sz399006",
    "恒生科技": "hkHSTECH",
    # 南方红利低波50卡片取南方标普中国A股大盘红利低波50ETF（515450，沪市）的场内点位：
    # 页脚定投联接基金 008163 的场内前身，当日走势同标，腾讯码 sh515450 与 A 股指数
    # 同构（实测 2026-12-03：f3 点位、f31 涨跌、f32 涨跌%）。原「红利低波」
    # 中证 H30269 指数卡 2026-12-03 改换（该指数腾讯要 cs 前缀、新浪无码）
    "南方红利低波50": "sh515450",
}


def fetch_index_quotes():
    """抓取六项指数卡片的实时点位与今日涨跌（点数、百分比）。

    返回 {"纳指100": {"name":..., "price":..., "change":..., "pct":...}, ...}
    取数原则：有腾讯/新浪的先用腾讯/新浪，东财只当兜底或唯一源：
    纳指100/标普500/上证/创业板/恒生科技/南方红利低波50 → 腾讯（f[3]=点位, f[31]=涨跌点数,
    f[32]=涨跌百分比）。
    """
    result = {}
    symbols = ",".join(INDEX_QUOTES.values())
    try:
        raw = fetch(f"https://qt.gtimg.cn/q={symbols}", referer="https://gu.qq.com/", raw=True)
        text = raw.decode("gbk", errors="replace")
    except Exception as e:  # noqa
        print(f"  [警告] 指数行情获取失败: {e}")
        return result
    for line in text.strip().split(";"):
        line = line.strip()
        if "=" not in line:
            continue
        var, val = line.split("=", 1)
        f = val.strip('"').split("~")
        sym = var.replace("v_", "")
        idx = next((k for k, v in INDEX_QUOTES.items() if v == sym), None)
        if idx is None or len(f) < 33:
            continue
        try:
            price = float(f[3])
        except ValueError:
            continue
        if not 0 < price < math.inf:
            continue
        def _fnum(i):
            try:
                return float(f[i]) if f[i] not in ("", "-") else None
            except (ValueError, IndexError):
                return None
        if not all(v is not None and math.isfinite(v) for v in (_fnum(31), _fnum(32))):
            continue
        result[idx] = {
            "name": f[1],
            "source": "腾讯", "asof": quote_time(f[30]),
            "price": price,
            "change": _fnum(31),
            "pct": _fnum(32),
        }
    return result


# ---------------------------------------------------------------- 美股烤库行情（QQQ/VOO/DIA/道琼斯，2026-12-08）
# 四组键的烤库兜底行情走新浪 gb_ 批量快照——与页面 5 秒通道同源同字段。
# QQQ/VOO/DIA 供自家 ETF 卡的「昨日收盘」数字点亮；道琼斯键供指数卡数字
#（price/change 与曲线无关、只进 __BAKED_QUOTE，画线与基准全用 DIA 口径的
# index_minutes，量纲两不相干）。延长时段（盘前/盘后/夜盘）新浪的涨跌额/涨跌幅
# 自带基线=最近一次正式收盘（16:00 拍卖价，快照里另带收盘价与收盘时间戳字段），
# 与页面价格卡「延长时段与盘中收盘价比」的口径天然一致，烤库值直接可用。
US_ETF_QUOTES = {"QQQ": "gb_qqq", "VOO": "gb_voo", "DIA": "gb_dia", "道琼斯": "gb_dji"}


def fetch_us_etf_quotes():
    """美股四组键的烤库兜底行情（新浪 gb_ 批量快照）：QQQ/VOO/DIA/道琼斯。

    返回 {"QQQ": {"name","price","change","pct"}, ...}；取不到的键不进结果
    （main() 里由旧 data.json 逐键兜底）。字段位次：0名称 1最新价 2涨跌幅% 4涨跌额。
    """
    result = {}
    try:
        codes = ",".join(US_ETF_QUOTES.values())
        raw = fetch(f"https://hq.sinajs.cn/list={codes}",
                    referer="https://finance.sina.com.cn/", raw=True)
        text = raw.decode("gbk", errors="replace")
    except Exception as e:  # noqa
        print(f"  [警告] 美股ETF行情获取失败: {e}")
        return result
    for m in re.finditer(r'hq_str_(gb_\w+)="([^"]*)"', text):
        name = next((k for k, v in US_ETF_QUOTES.items() if v == m.group(1)), None)
        f = m.group(2).split(",")
        if name is None or len(f) < 5 or not f[1]:
            continue
        try:
            if not all(math.isfinite(float(f[i])) for i in (1, 2, 4)) or float(f[1]) <= 0:
                continue
            result[name] = {"name": f[0], "source": "新浪", "asof": quote_time(f[3], ny=True),
                            "price": float(f[1]), "pct": float(f[2]),
                            "change": float(f[4])}
        except ValueError:
            continue
    return result


# ---------------------------------------------------------------- 指数当日分时（卡片迷你走势线）
def _ny_utc_offset(dt=None):
    """纽约当前 UTC 偏移（含夏时制）：不依赖 tzdata、跨平台一致——按美国 2007+ 规则
    现算（3 月第 2 个周日 02:00 起夏令 -4，11 月第 1 个周日 02:00 退回冬令 -5）。
    日期级近似即可：分时整窗在同一个偏移日内，切换时刻 ±1 小时不影响柱筛选。"""
    d = (dt or datetime.datetime.now(datetime.timezone.utc)).date()
    def _nth_sunday(y, mth, n):
        w = datetime.date(y, mth, 1).weekday()          # Mon=0 … Sun=6
        return datetime.date(y, mth, 1 + (6 - w) % 7 + (n - 1) * 7)
    dst_on = _nth_sunday(d.year, 3, 2) <= d < _nth_sunday(d.year, 11, 1)
    return -4 if dst_on else -5


def quote_time(raw, ny=False):
    """来源当地时间；新浪美股的北京时间转纽约时间。"""
    try:
        stamp = datetime.datetime.strptime(re.sub(r'[^0-9]', '', raw)[:14], '%Y%m%d%H%M%S')
        if ny:
            stamp -= datetime.timedelta(hours=8)
            stamp += datetime.timedelta(hours=_ny_utc_offset(stamp))
        return stamp.isoformat(timespec='minutes')
    except (TypeError, ValueError):
        return ''


US_FUNDS = ('QQQ', 'VOO', 'DIA')
AP_CODES = {'.TWII': '台湾加权', '.KS11': '韩国综合', '.N225': '日经225'}


def minute_line(name, rows, source, pre=None):
    """只保存单个交易日的完整常规时段，times 为交易所当地零点起分钟数。"""
    if name in US_FUNDS:
        blocks = [(570, 960)]
    elif name == '恒生科技':
        blocks = [(570, 720), (780, 960)]
    elif name == '台湾加权':
        blocks = [(540, 810)]
    elif name == '韩国综合':
        blocks = [(540, 930)]
    elif name == '日经225':
        blocks = [(540, 690), (750, 930)]
    else:
        blocks = [(570, 690), (780, 900)]
    by_day = {}
    for day, minute, price in rows:
        if not day or not (0 < price < math.inf) or not any(a <= minute <= b for a, b in blocks):
            continue
        by_day.setdefault(day, {})[minute] = price
    if not by_day:
        return None
    day = max(by_day)
    values = by_day[day]
    times = sorted(values)
    if (times[0] > blocks[0][0] + 1 or times[-1] != blocks[-1][1]
            or len(times) < sum(b - a for a, b in blocks) * 0.95):
        return None
    return dict(day=day, source=source, times=times, pts=[values[t] for t in times],
                pre=pre if pre and 0 < pre < math.inf else None)


def _cnbc_minutes(symbol):
    t1 = int(time.time())
    t0 = t1 - 36 * 3600
    import urllib.parse
    url = (f"https://ts-api.cnbc.com/harmony/app/charts/unix/{t0}/{t1}.json"
           f"?symbol={urllib.parse.quote(symbol)}")
    # 2026-12-21：CNBC 会出现 200 空应答/坏 JSON；fetch 只重试 HTTP 异常，
    # 这里对空应答与解析失败同样退避重试 3 次，仍失败返回 None（绝不炸掉整班烤库）
    j = None
    last_err = None
    for attempt in range(3):
        try:
            txt = fetch(url, referer="https://www.cnbc.com/", retry=1)
            if not txt or not txt.strip():
                raise ValueError("空应答")
            j = json.loads(txt)
            if not isinstance(j, dict):
                raise ValueError(f"非对象 JSON: {type(j).__name__}")
            break
        except Exception as e:  # noqa
            last_err = e
            j = None
            time.sleep(1.0 * (attempt + 1))
    if j is None:
        print(f"  [警告] CNBC 分时 {symbol} 解析失败（3 次尝试）: {last_err}")
        return None
    bars = ((j.get("barData") or {}).get("priceBars")) or []
    rows = []
    for bar in bars:
        try:
            utc = datetime.datetime.fromtimestamp(int(bar['tradeTimeinMills']) / 1000, datetime.timezone.utc)
            local = utc + datetime.timedelta(hours=_ny_utc_offset(utc))
            rows.append((local.date().isoformat(), local.hour * 60 + local.minute, float(bar['close'])))
        except (KeyError, TypeError, ValueError, OverflowError, OSError):
            continue
    line = minute_line(symbol, rows, 'CNBC')
    if not line:
        return None
    # CNBC 的 16:00 分钟柱可含盘后交易；仅用对应日期的日线确认收盘和昨收。
    try:
        import kline_data
        url = kline_data.CNBC_TS_CHART.format(t0=t1 - 360 * 86400, t1=t1, symbol=symbol)
        daily = json.loads(fetch(url, referer='https://www.cnbc.com/', retry=1))['barData']['priceBars']
        closes = {}
        for bar in daily:
            stamp = str(bar.get('tradeTime', ''))
            if re.fullmatch(r'\d{8}000000', stamp) and 0 < float(bar['close']) < math.inf:
                closes[stamp[:8]] = float(bar['close'])
        day = line['day'].replace('-', '')
        if day in closes:
            line['pts'][-1] = closes[day]
            line['official'] = True
            prev = max((d for d in closes if d < day), default=None)
            line['pre'] = closes.get(prev)
    except Exception as e:
        print(f'  [提示] {symbol} 日线收盘未确认: {e}')
    return line


def _cn_minutes(name, code, secid, worker, expected=''):
    try:
        data = json.loads(fetch('https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=' + code,
                                referer='https://gu.qq.com/', retry=1))['data'][code]
        node = data['data']
        day = datetime.datetime.strptime(str(node['date']), '%Y%m%d').date().isoformat()
        raw = node['data']
        rows = []
        for text in raw.split(';') if isinstance(raw, str) else raw:
            parts = text.split()
            if len(parts) >= 2 and re.fullmatch(r'\d{3,4}', parts[0]) and int(parts[0][-2:]) < 60:
                rows.append((day, int(parts[0][:-2]) * 60 + int(parts[0][-2:]), float(parts[1])))
        quote = (data.get('qt') or {}).get(code) or []
        pre = float(quote[4]) if len(quote) > 4 and quote[4] not in ('', '-') else None
        line = minute_line(name, rows, '腾讯', pre)
        if line and day >= expected:
            return line
    except Exception as e:
        print(f'  [提示] {code} 腾讯分时不可用: {e}')
    data = json.loads(fetch(f'{worker}/trends?secid={secid}', retry=2))['data']
    rows = []
    for text in data.get('trends') or []:
        stamp, price, *_ = text.split(',')
        dt = datetime.datetime.strptime(stamp[:16], '%Y-%m-%d %H:%M')
        rows.append((dt.date().isoformat(), dt.hour * 60 + dt.minute, float(price)))
    return minute_line(name, rows, '东财', float(data.get('preClose') or data.get('prePrice') or 0))


def _ap_cache(worker, quotes, lines):
    def number(raw):
        return float(str(raw).replace(',', '').rstrip('%'))

    data = json.loads(fetch(worker + '/apquote', retry=2))
    for item in data['FormattedQuoteResult']['FormattedQuote']:
        code = item.get('symbol')
        if code not in AP_CODES:
            continue
        name = AP_CODES[code]
        try:
            asof = quote_time(item['last_time'])
            price, change, pct = (number(item[k]) for k in ('last', 'change', 'change_pct'))
            if not asof or price <= 0 or not all(map(math.isfinite, (price, change, pct))):
                continue
            quotes[name] = dict(name=name, asof=asof, source='CNBC', price=price, change=change, pct=pct)
            day = asof[:10]
            end = 810 if code == '.TWII' else 930
            if int(asof[11:13]) * 60 + int(asof[14:16]) < end:
                continue
            data = json.loads(fetch(worker + '/apchart?symbol=' + code, retry=2))
            tz = datetime.timezone(datetime.timedelta(hours=8 if code == '.TWII' else 9))
            bars = []
            for bar in data['barData']['priceBars']:
                dt = datetime.datetime.fromtimestamp(int(bar['tradeTimeinMills']) / 1000, tz)
                if dt.date().isoformat() == day and dt.hour >= 9:
                    bars.append((dt.hour * 60 + dt.minute, bar))
            bars.sort(key=lambda row: row[0])
            if not bars:
                continue
            # 只在首柱时间和开盘价都支持时校正台韩发布时间。
            shift = 0
            if (code in ('.TWII', '.KS11') and bars[0][0] == 560
                    and number(bars[0][1]['open']) == number(item['open']) > 0):
                shift = 20
            rows = [(day, t - shift, number(bar['close'])) for t, bar in bars]
            rows.append((day, end, price))
            line = minute_line(name, rows, 'CNBC', round(price - change, 6))
            if line:
                lines[name] = line
        except Exception as e:
            print(f'  [警告] {name} 行情不完整: {e}')


def fetch_index_minutes(index_quotes=None):
    """抓取收盘分时和亚太快照。各标的独立失败，不影响其他市场。"""
    import kline_data
    worker = kline_data.WORKER_HOST
    quotes = index_quotes if index_quotes is not None else {}
    result = {}
    secids = {'上证指数': '1.000001', '创业板指': '0.399006',
              '恒生科技': '124.HSTECH', '南方红利低波50': '1.515450'}
    for name in (*US_FUNDS, *secids):
        try:
            quote = quotes.get(name, {})
            stamp = quote.get('asof', '')
            if name in US_FUNDS:
                line = _cnbc_minutes(name)
            else:
                line = _cn_minutes(name, INDEX_QUOTES[name], secids[name], worker, stamp[:10])
            if not line:
                continue
            # 盘前、盘后、夜盘的涨跌基准不是常规交易日昨收。
            regular = name not in US_FUNDS or '09:30' <= stamp[11:] < '16:00'
            if (not line['pre'] and regular and stamp[:10] == line['day']
                    and quote.get('change') is not None):
                pre = quote['price'] - quote['change']
                if 0 < pre < math.inf:
                    line['pre'] = round(pre, 6)
            result[name] = line
        except Exception as e:
            print(f'  [警告] {name} 分时获取失败: {e}')
    try:
        _ap_cache(worker, quotes, result)
    except Exception as e:
        print(f'  [警告] 亚太快照获取失败: {e}')
    return result


def merge_market_cache(quotes, lines, old):
    for name, saved in (old.get('index_quotes') or {}).items():
        fresh = quotes.get(name)
        if not fresh or saved.get('asof', '') > fresh.get('asof', ''):
            quotes[name] = saved
    for name, saved in (old.get('index_minutes') or {}).items():
        if not saved.get('day') or not saved.get('times'):
            continue
        fresh = lines.get(name)
        if not fresh or saved['day'] > fresh['day']:
            lines[name] = saved
        elif saved['day'] == fresh['day'] and not fresh.get('pre'):
            fresh['pre'] = saved.get('pre')
        if fresh and fresh['day'] == saved['day'] and saved.get('official') and not fresh.get('official'):
            lines[name] = saved
    for mapping in (quotes, lines):
        for dead in ('黄金9999', '红利低波'):
            mapping.pop(dead, None)


def write_kline_data():
    """更新指数日K数据文件 kline_data.js（含纳指100 历史拼接）。"""
    try:
        import kline_data
        kline_data.main()
    except Exception as e:  # noqa
        print(f"  [警告] 指数日K更新失败（保留旧的 kline_data.js）: {e}")


# ---------------------------------------------------------------- QQQ 基金持仓（Invesco 官方主源 + stockanalysis 回落，2026-12-16）
# 教育卡「买入之前，先看清篮子」（2026-12-16 改版：独立「持仓」板块+树图）的
# 数据底座：QQQ（Invesco 纳指100 ETF，用户拍板口径=基金实仓而非指数官方权重）。
# 主源=Invesco 官方数据 API（2026-12-16 实测）：dng-api.invesco.com 的 JSON，
# 免鉴权、T-1 口径（响应自带 effectiveDate）、结构化字段、正好返回前 10 大
# （totalNumberOfHoldings 只报 107 总数，持仓明细拿不到全量，loadType=full 无效）。
#   历史记录：旧下载接口 holdings-json.hml 一族 2026-12-09 实测已死（一律返回
#   SPA 壳 HTML），当时被迫转 stockanalysis 转载；2026-12-01 发现官方 dng-api
#   重新可用遂升级为主源——dng-api 若再改版，自动回落 stockanalysis.com 转载
#   （前 25 大、T-1，页面只取前 10，返回行数够用）。
# 频率闸（2026-12-21 改）：只避开北京 00:00-04:59（美股收盘前，抓到的是盘中旧表），
# 05:00 起每日首个班次抓一次——Worker 美股班 05:10 发令、GitHub 22:00 UTC 兜底班
# 常延迟到 08:00-10:00 才跑，改后都落在窗内；用 fetched_at 记录成功抓取的北京日期
# 去重（失败不写，下一班可重试），其余班次只沿用旧表、不再发请求。旧闸写死 06:00
# 这一小时，Worker 05:10 与延迟班两头都落不进去，持仓表自 2026-12-09 起再没刷新。
# 安检（同全站「半截数据不入库」的脾气，两个源共用同一套）：行数 10~60、权重
# 合计 40~100、首名权重 4~30、首行明显大于末行；哪条不过整表算失败，沿用上次
# 烤库值。「rest」字段=100 减去该源行合计，涵盖其余持仓与现金缓冲，页面直接用。
def fetch_qqq_holdings():
    """抓 QQQ 持仓前 25 大。行结构（2026-12-09 实测）：格0=名次 格1=代码
    格2=公司名 格3=权重%（后两格是持股数/最新价，烤库不收）。失败抛异常。"""
    html = fetch("https://stockanalysis.com/etf/qqq/holdings/",
                 referer="https://stockanalysis.com/")
    rows = []
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", html, re.S):
        c = [re.sub(r"<[^>]+>", "", x).strip()
             for x in re.findall(r"<t[dh][^>]*>(.*?)</t[dh]>", tr, re.S)]
        if len(c) < 4 or not re.match(r"^\d+$", c[0]):
            continue
        m = re.match(r"^([\d.]+)%$", (c[3] or "").replace(",", ""))
        if not c[1] or not m:
            continue
        w = float(m.group(1))
        if not (0 < w <= 100):
            continue
        rows.append({"tk": c[1], "nm": c[2], "w": w})
    total = sum(r["w"] for r in rows)
    _qqq_holdings_gate(rows, total, "stockanalysis")
    # 页面自带的持仓截止日（形如 "Dec 8, 2026"）；取不到按烤库日算
    months = {"Jan": "01", "Feb": "02", "Mar": "03", "Apr": "04", "May": "05",
              "Jun": "06", "Jul": "07", "Aug": "08", "Sep": "09", "Oct": "10",
              "Nov": "11", "Dec": "12"}
    md = re.search(r"([A-Z][a-z]{2}) (\d{1,2}), (20\d\d)", html)
    if md and md.group(1) in months:
        asof = f"{md.group(3)}-{months[md.group(1)]}-{int(md.group(2)):02d}"
    else:
        asof = (datetime.datetime.utcnow() + datetime.timedelta(hours=8)).strftime("%Y-%m-%d")
    return {
        "updated": asof,
        "source": "stockanalysis",
        "sum": round(total, 2),
        "rest": round(100 - total, 2),
        "rows": rows,
    }


INVESCO_HLDG_API = ("https://dng-api.invesco.com/cache/v1/accounts/en_US/"
                  "shareclasses/QQQ/holdings/fund?idType=ticker"
                  "&interval=monthly&productType=ETF&loadType=initial")


def fetch_qqq_holdings_official():
    """Invesco 官方数据 API（2026-12-16 实测可用）：干净 JSON、免鉴权，返回
    前 10 大 + effectiveDate。失败抛异常，由 pick_qqq_holdings 回落转载源。"""
    txt = fetch(INVESCO_HLDG_API, referer="https://www.invesco.com/qqq-etf/en/about.html")
    d = json.loads(txt)
    rows = []
    for h in d.get("holdings") or []:
        w = h.get("percentageOfTotalNetAssets")
        if h.get("ticker") and isinstance(w, (int, float)) and 0 < w <= 100:
            rows.append({"tk": h["ticker"], "nm": h.get("issuerName") or h["ticker"], "w": float(w)})
    rows.sort(key=lambda r: r["w"], reverse=True)
    total = sum(r["w"] for r in rows)
    _qqq_holdings_gate(rows, total, "官方接口")
    asof = d.get("effectiveBusinessDate") or d.get("effectiveDate") or ""
    if not re.match(r"^\d{4}-\d{2}-\d{2}", str(asof)):
        raise RuntimeError(f"官方接口日期异常: {asof!r}")
    return {
        "updated": str(asof)[:10],
        "source": "invesco",
        "sum": round(total, 2),
        "rest": round(100 - total, 2),
        "rows": rows,
    }


def _qqq_holdings_gate(rows, total, whence):
    """两源共用的安检：哪条不过整表算失败（半截数据不入库）。"""
    if not (rows and 10 <= len(rows) <= 60 and 40 <= total <= 100
            and 4 <= rows[0]["w"] <= 30 and rows[0]["w"] > rows[-1]["w"] * 2):
        raise RuntimeError(f"{whence}安检不过：{len(rows)} 行，权重合计 {total:.1f}%")


def pick_qqq_holdings():
    """按频率闸取当班持仓表：北京 05:00 起且今天未抓过才发新请求，其余一律
    沿用旧表；任何失败都降级为沿用上一张，绝不阻断主流程。"""
    bj = datetime.datetime.utcnow() + datetime.timedelta(hours=8)
    today = bj.strftime("%Y-%m-%d")
    old = {}
    if os.path.exists(OUT_FILE):
        try:
            old = json.load(open(OUT_FILE, encoding="utf-8")).get("qqq_holdings") or {}
        except Exception:  # noqa
            old = {}
    if bj.hour < 5:
        print(f"  QQQ 持仓: 本班不抓（仅北京时间 05:00 起抓），沿用 {old.get('updated') or '旧'}表")
        return old or None
    if str(old.get("fetched_at") or "").startswith(today):
        print("  QQQ 持仓: 今日已抓过，沿用")
        return old
    try:
        try:
            fresh = fetch_qqq_holdings_official()
            print(f"  QQQ 持仓: {len(fresh['rows'])} 行，合计 {fresh['sum']:.1f}%"
                  f"（持仓截至 {fresh['updated']}，Invesco 官方口径）")
        except Exception as e:  # noqa
            print(f"  [提示] 官方接口失败，回落 stockanalysis 转载: {e}")
            fresh = fetch_qqq_holdings()
            print(f"  QQQ 持仓: {len(fresh['rows'])} 行，合计 {fresh['sum']:.1f}%"
                  f"（持仓截至 {fresh['updated']}，Invesco 经 stockanalysis）")
        fresh["fetched_at"] = bj.strftime("%Y-%m-%d %H:%M:%S")
        return fresh
    except Exception as e:  # noqa
        print(f"  [警告] QQQ 持仓抓取失败（沿用 {old.get('updated') or '旧表'}）: {e}")
        return old or None


def _content_signature(doc):
    """实质内容签名：剔除每班必变的 updated / fetched_at 字段，用于判断本班
    是否有真实数据变化（无变化就不推进 updated，也不产生空提交）。"""
    d = dict(doc or {})
    d.pop("updated", None)
    q = d.get("qqq_holdings")
    if isinstance(q, dict):
        q = dict(q)
        q.pop("fetched_at", None)
        d["qqq_holdings"] = q
    return json.dumps(d, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def _load_old_doc():
    try:
        if os.path.exists(OUT_FILE):
            return json.load(open(OUT_FILE, encoding="utf-8"))
    except Exception:  # noqa
        pass
    return None


def _settle_timestamps(out, old_doc):
    """实质内容没变（仅 updated/fetched_at 变了）就沿用旧时间戳——
    ① update.yml 的「数据无变化，跳过提交」才真正生效；
    ② 上游全挂沿用旧值时 updated 不会跳到当前时间，页面/Worker 不被伪新鲜蒙蔽。
    返回 True 表示已判定为无实质变化。"""
    if isinstance(old_doc, dict) and old_doc.get("updated") \
            and _content_signature(old_doc) == _content_signature(out):
        out["updated"] = old_doc["updated"]
        old_q = old_doc.get("qqq_holdings") or {}
        if isinstance(out.get("qqq_holdings"), dict) and old_q.get("fetched_at"):
            out["qqq_holdings"]["fetched_at"] = old_q["fetched_at"]
        return True
    return False


# ---------------------------------------------------------------- 主流程
def main():
    start = time.time()
    print(f"[{datetime.datetime.now():%Y-%m-%d %H:%M:%S}] 开始抓取 {len(FUNDS)} 只场外基金...")

    # QQQ 基金持仓（优先抓：06:00 班的时间窗宝贵，赶在长耗时的基金循环之前；
    # 其余班次这里只读旧表，零请求）
    qqq_holdings = pick_qqq_holdings()

    funds = []
    for code, market, ftype, index, company in FUNDS:
        item = {
            "code": code,
            "market": market,
            "type": ftype,
            "index": index,
            "company": company,
            "name": None,
            "nav": None,
            "nav_date": None,
            "ret_1y": None,          # 近一年收益率 %
            "otc_status": None,      # 代销状态（天天基金）
            "otc_limit": None,       # 代销限额
            "tracking_error": None,  # 年化跟踪误差 %
            "fee_mgmt": None,        # 管理费 %
            "fee_custodian": None,   # 托管费 %
            "fee_sales": None,       # 销售服务费 %
            "fee_buy": None,         # 申购费(优惠) %
            "fee_buy_orig": None,    # 申购费(原) %
        }
        # 净值 + 名称 + 申购费 + 近一年收益率
        try:
            nav_info = fetch_nav(code)
            if nav_info:
                item["name"] = nav_info["name"]
                item["nav"] = nav_info["nav"]
                item["nav_date"] = nav_info["nav_date"]
                item["ret_1y"] = nav_info["ret_1y"]
                item["fee_buy"] = nav_info["fee_buy"]
                item["fee_buy_orig"] = nav_info["fee_buy_orig"]
            else:
                print(f"  [跳过] {code}: 净值数据缺失")
        except Exception as e:  # noqa
            print(f"  [错误] {code} 净值: {e}")

        # 场外申购状态/限购（代销）+ 跟踪误差
        detail = fetch_detail(code, is_otc=True)
        item["otc_status"] = detail["otc_status"]
        item["otc_limit"] = detail["otc_limit"]
        item["tracking_error"] = detail["tracking_error"]

        # 管理费/托管费/销售服务费
        fees = fetch_fees(code)
        item["fee_mgmt"] = fees["fee_mgmt"]
        item["fee_custodian"] = fees["fee_custodian"]
        item["fee_sales"] = fees["fee_sales"]

        # 直销额度已移除

        funds.append(item)
        time.sleep(0.3)  # 温和限速，避免触发风控

    # 兜底：缺失字段用上一次 data.json 的数据补（若存在）
    # 覆盖全部字段，避免某一接口临时失败导致该字段整列空白
    if os.path.exists(OUT_FILE):
        try:
            old = json.load(open(OUT_FILE, encoding="utf-8"))
            old_map = {f["code"]: f for f in old.get("funds", [])}
            fields = ("name", "nav", "nav_date", "ret_1y",
                      "otc_status", "otc_limit",
                      "tracking_error", "fee_mgmt", "fee_custodian", "fee_sales",
                      "fee_buy", "fee_buy_orig")
            for item in funds:
                o = old_map.get(item["code"])
                if not o:
                    continue
                for k in fields:
                    if item.get(k) is None:
                        item[k] = o.get(k)
        except Exception:
            pass

    # 清理规则：暂停申购 / 暂不销售 的基金，不应残留「限购金额」
    # （旧数据兜底可能把上一次「限大额」时的金额带过来，导致状态与金额矛盾）
    for item in funds:
        for status_key, limit_key in (("otc_status", "otc_limit"),):
            st = item.get(status_key) or ""
            if ("暂停" in st) or ("暂不销售" in st):
                item[limit_key] = None

    # 指数实时点位与今日涨跌（纳指100 / 标普500）
    index_quotes = fetch_index_quotes()
    # 美股烤库兜底行情（QQQ/VOO/DIA/道琼斯，2026-12-08 前两组已存在）：新浪 gb_ 快照
    # 并入同一 dict；失败的键不覆盖，由随后的旧 data.json 逐键兜底；死键清理是
    # 点名制，美股组不受影响
    index_quotes.update(fetch_us_etf_quotes())
    index_minutes = fetch_index_minutes(index_quotes)
    merge_market_cache(index_quotes, index_minutes, _load_old_doc() or {})
    for name, line in index_minutes.items():
        print(f"  {name} 分时 {line['day']} {line.get('source')} {len(line['times'])} 点")

    # VIX 近一年收盘 → data.js：烤库全量只在 K线板块懒加载，监控页温度计拿不到
    # 历史；提炼 ~3KB 随 data.js 急切下发（失败沿用 data.json 旧值，兜底同口径）
    vix_hist = extract_vix_closes()
    if vix_hist is None and os.path.exists(OUT_FILE):
        try:
            vix_hist = json.load(open(OUT_FILE, encoding="utf-8")).get("vix_hist")
        except Exception:
            vix_hist = None
    if vix_hist:
        print(f"  VIX 近一年收盘 {len(vix_hist)} 天 → data.js（监控页温度计用）")

    updated = (datetime.datetime.utcnow() + datetime.timedelta(hours=8)).strftime("%Y-%m-%d %H:%M:%S")
    out = {
        # 显示统一用北京时间：Actions 的机器时区是 UTC，不 +8 会显示成"昨天"，易被误判为没更新
        "updated": updated,
        "note": "QDII 净值为滞后净值（T+1/T+2）。代销额度=天天基金渠道（单日限购金额）。",
        "funds": funds,
        "index_quotes": index_quotes,
        "index_minutes": index_minutes,
        "qqq_holdings": qqq_holdings,
        "vix_hist": vix_hist,
    }
    # 2026-12-21：实质内容没变（仅 updated/fetched_at 变了）就沿用旧时间戳，
    # 并且不重写 data.json/data.js——保证 update.yml 的「无变化跳过提交」真正生效
    unchanged = _settle_timestamps(out, _load_old_doc())
    if unchanged and os.path.exists(OUT_FILE) and os.path.exists(JS_FILE):
        print("  数据无实质变化，沿用旧 data.json/data.js（不重写）")
    else:
        payload = json.dumps(out, ensure_ascii=False, indent=2)
        with open(OUT_FILE, "w", encoding="utf-8") as f:
            f.write(payload)
        # 额外输出 data.js：供 index.html 用 <script> 加载，
        # 这样浏览器直接双击 index.html（file:// 协议）也能显示，无需本地 HTTP 服务。
        with open(JS_FILE, "w", encoding="utf-8") as f:
            f.write("window.FUND_DATA = " + payload + ";\n")

    # 指数日K（供 K线图加载）
    write_kline_data()

    # 简要汇总
    ok = sum(1 for x in funds if x["nav"])
    print(f"  完成：{ok}/{len(funds)} 只基金有净值数据，用时 {time.time()-start:.1f}s")
    print(f"  沿用 {OUT_FILE}（无实质变化）" if unchanged else f"  已写入 {OUT_FILE}")


if __name__ == "__main__":
    main()
