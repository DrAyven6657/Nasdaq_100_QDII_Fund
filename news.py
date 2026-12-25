"""Cache relevant Sina Finance headlines for the static overview."""
import datetime as dt
import html
import json
from pathlib import Path
import re
from urllib.parse import urlsplit
from urllib.request import urlopen

FEED = "https://feed.mix.sina.com.cn/api/roll/get?pageid=153&lid=2516&num=50&page="
OUT = Path(__file__).resolve().parent / "public" / "news.js"
BJ = dt.timezone(dt.timedelta(hours=8))
MARKETS = r"美股|纽交所|纽约证券交易所|纳斯达克|纳指|标普|道指|港股|港交所|A股|沪深|上交所|深交所"
HOURS = r"休市|停市|提前收[盘市]|提前闭市|推迟开[盘市]|延迟开[盘市]|恢复交易|恢复开市|开市安排|正常开市"
BANK = r"美联储|FOMC|央行|人民银行|联储局"
RATES = r"加息|降息|降准|利率决议|议息|点阵图|维持利率|按兵不动|利率.{0,6}不变|[上下]调.{0,8}利率|会议纪要"
OUTLOOK = r"预期|预计|预测|展望|前瞻|可能|或将|概率|押注|有望|或于|或在|猜测|来袭|将公布|[?？]"
CONFIRMED = r"宣布|决定|决议公布|如期降息|如期加息|维持.{0,8}不变"
SECTORS = (
    ("半导体", r"半导体|芯片|集成电路|晶圆|光刻机|存储器|先进制程|英伟达|英特尔|台积电|中芯国际|阿斯麦|美光科技|NVIDIA|ASML|(?<![a-z])(?:GPU|HBM|DRAM|AMD)(?![a-z])"),
    ("AI算力", r"人工智能|算力|数据中心|智算中心|光模块|液冷服务器|大模型|(?<![a-z])AI(?![a-z])"),
    ("机器人", r"人形机器人|工业机器人|具身智能|机器人板块"),
    ("新能源", r"新能源车|新能源汽车|动力电池|锂电池|储能|光伏|电动车板块"),
)
POLICY = (r"出口.{0,6}(管制|限制|禁令|许可|审批|禁运|新规)|限制.{0,15}出口|"
          r"对华.{0,12}(管制|限制|禁令)|禁令|禁止.{0,15}(出口|销售|供应)|禁售|断供|制裁|实体清单|黑名单|关税|芯片法案|补贴政策|出口.{0,6}法案")
PROPOSAL = r"(?<!模)拟|提案|草案|提议|(?:提出|提交).{0,25}法案|审议|酝酿|考虑|呼吁|计划|或将|可能|据称|消息人士|传出|传闻|据报道|[?？]"
ENACTED = r"正式生效|正式实施|正式出台|正式发布|签署|颁布|发布新规|宣布|获批|已通过|列入|纳入|撤销|取消|批准"
INDUSTRY = (r"量产|扩产|减产|停产|停工|复产|产能.{0,6}(翻倍|上调|下调|削减)|"
            r"供不应求|供应短缺|涨价|降价|提价|并购|收购|重大订单|大额订单|订单.{0,5}(翻倍|激增|暴增)|资本开支|"
            r"业绩预告|财报|上调.{0,6}(预期|指引)|下调.{0,6}(预期|指引)|"
            r"(板块|指数|概念股).{0,10}(领涨|领跌|大涨|大跌|暴涨|暴跌|跳水|拉升|涨停潮|创新高)")


def classify(title):
    def has(pattern):
        return bool(re.search(pattern, title, re.I))

    if has("直播预告|研报精选|个股点评|广告|盘点|金市展望|贵金属|黄金|金价|主力资金|龙虎榜|融资净买入|资金流向"):
        return None
    sector = next((name for name, pattern in SECTORS if has(pattern)), None)
    if sector and has(POLICY):
        if has(PROPOSAL) or has(OUTLOOK):
            return 2, "政策预期"
        if has(ENACTED):
            return 3, "产业政策"
        return 2, "政策动态"
    if has(MARKETS) and has(HOURS):
        return 3, "交易安排"
    if has(BANK) and has(RATES):
        if has(OUTLOOK) and not has(CONFIRMED):
            return 1, "政策预期"
        return (2, "政策动态") if has("会议纪要|点阵图|官员|讲话|表示") else (3, "利率政策")
    if has(r"美国.{0,12}(非农|失业率|CPI|PCE|通胀|GDP)|非农就业|核心PCE"):
        return 2, "经济数据"
    if has("QDII|跨境ETF") and has("限购|暂停申购|恢复申购|额度|暂停交易"):
        return 2, "基金公告"
    if sector and has(INDUSTRY):
        return (1 if has(OUTLOOK) or has(PROPOSAL) else 2), sector
    if has(MARKETS) and has("熔断|暴跌|大跌|大涨|暴涨|创.{0,6}新[高低]|重挫|跳水"):
        return 2, "市场异动"
    return None


def event_key(item):
    title = item["title"]
    if item["topic"] == "交易安排":
        holiday = re.search("圣诞|元旦|感恩节|春节|国庆|复活节|独立日|劳动节", title)
        if holiday:
            market = re.search(r"美股|纳斯达克|纽交所|港股|A股|沪深",title)
            if market:
                action = "提前" if "提前" in title else "休市" if "休市" in title else "其他"
                return (holiday.group(),market.group(),action)
    return re.sub(r"\W", "", title)


def refresh():
    now = dt.datetime.now(BJ)
    loaded = False
    items = []
    for page in (1, 2, 3, 4):
        try:
            with urlopen(FEED + str(page), timeout=6) as response:
                rows = json.load(response)["result"]["data"]
        except (OSError, ValueError, KeyError, TypeError) as exc:
            print("Skipping page", page, exc)
            if getattr(exc, "code", None) in (403,429):
                break
            continue
        loaded = True
        for row in rows:
            title = " ".join(html.unescape(row.get("title") or "").split())
            url = row.get("url") or ""
            link = urlsplit(url)
            if not title or link.scheme != "https" or link.netloc != "finance.sina.com.cn":
                continue
            match = classify(title)
            if not match:
                continue
            priority, topic = match
            try:
                stamp = dt.datetime.fromtimestamp(int(row["ctime"]), BJ)
            except (TypeError, ValueError, KeyError, OSError, OverflowError):
                continue
            if not now - dt.timedelta(hours=72) <= stamp <= now:
                continue
            items.append(dict(priority=priority, title=title, url=url, topic=topic, time=stamp.strftime("%Y-%m-%d %H:%M")))
    if not loaded:
        raise ValueError("No news pages available")
    save(items, now.strftime("%Y-%m-%d %H:%M"))


def save(items, updated):
    items.sort(key=lambda item: (item["priority"], item["time"]), reverse=True)
    selected, seen = [], set()
    for item in items:
        key = event_key(item)
        if key not in seen:
            selected.append(item)
            seen.add(key)
        if len(selected) == 5:
            break
    data = dict(updated=updated, items=selected)
    tmp = OUT.with_suffix(".tmp")
    tmp.write_text("window.COMPASS_NEWS = " + json.dumps(data, ensure_ascii=False, indent=2) + ";\n", encoding="utf-8")
    tmp.replace(OUT)


if __name__ == "__main__":
    try:
        refresh()
        print("News updated.")
    except Exception as exc:
        print("News unavailable, keeping previous snapshot:", exc)
