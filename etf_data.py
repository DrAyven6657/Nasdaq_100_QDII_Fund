"""沪深场内纳指系列，目录 + 天天基金净值表 + 腾讯批量报价及收盘分时。"""
import datetime as dt
import html
import json
import re
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import urlopen

from scrape import china_minutes

OUT = Path(__file__).parent / "public" / "etf-data.js"
BJ = dt.timezone(dt.timedelta(hours=8))
CATALOG = "https://fund.eastmoney.com/js/fundcode_search.js"
NAV = "https://fund.eastmoney.com/cnjy_dwjz.html"
QUOTES = "https://qt.gtimg.cn/q="
MINUTE = "https://web.ifzq.gtimg.cn/appstock/app/minute/query?code="


def catalog(raw):
    text = raw.decode("utf-8-sig")
    rows = json.loads(text[text.index("["):text.rindex("]")+1])
    funds = {}
    for code, _, name, *_ in rows:
        if not re.fullmatch(r"(?:15|5\d)\d{4}", code) or not re.search("纳指|纳斯达克", name):
            continue
        if "ETF" not in name or re.search("联接|连接", name):
            continue
        group = "其他纳指" if re.search("生物|医药|互联网|等权", name) else "纳指科技" if "科技" in name else "纳指100"
        funds[code] = dict(code=code, name=name, group=group, symbol=("sh" if code[0]=="5" else "sz")+code)
    if not {"159509","513100","159941"} <= funds.keys():
        raise ValueError("基金目录不完整")
    return funds


def net_values(raw):
    text = raw.decode("gb18030", errors="replace")
    dates = re.findall(r"<nobr>(20\d\d-\d\d-\d\d)</nobr>", text)[:2]
    if len(dates)!=2 or dates[0]<=dates[1]:
        raise ValueError("净值日期表头变化")
    result = {}
    for code, row in re.findall(r'id="tr(\d{6})"[^>]*>(.*?)</tr>', text, re.S):
        cells = [html.unescape(re.sub("<[^>]+>", "", c)).strip() for c in re.findall(r"<td\b[^>]*>(.*?)</td>", row, re.S)]
        if len(cells)<10 or cells[3]!=code:
            continue
        for date, value in zip(dates, (cells[6],cells[8])):
            if re.fullmatch(r"\d+\.\d+", value) and float(value)>0:
                result[code] = {"date":date, "value":float(value)}
                break
    return result


def fetch(url):
    with urlopen(url, timeout=8) as response:
        return response.read()


def refresh(get=fetch, out=OUT):
    now = dt.datetime.now(BJ)
    today = now.date().isoformat()
    old = json.loads(out.read_text(encoding="utf8").split(" = ",1)[1].strip().rstrip(";")) if out.exists() else {}
    items = {f["code"]:f for f in old.get("funds", [])}
    directory = old.get("directory")
    if directory != today:
        try:
            fresh = catalog(get(CATALOG))
            if len(fresh)<len(items)*.85:
                raise ValueError("目录异常缩减")
            items = {k:{**items.get(k,{}),**v} for k,v in fresh.items()}
            directory = today
        except HTTPError as exc:
            if exc.code in (403,429):
                return
            print("ETF 目录获取失败", exc)
        except Exception as exc:
            print("ETF 目录获取失败", exc)
    if not items:
        return
    try:
        navs = net_values(get(NAV))
        for k,v in items.items():
            if k in navs and navs[k]["date"]>=v.get("nav",{}).get("date",""):
                v["nav"]=navs[k]
    except Exception as exc:
        print("沿用已披露净值", exc)
    skip_minutes = False
    try:
        symbols = ",".join(v["symbol"] for v in items.values())
        text = get(QUOTES+symbols).decode("gb18030",errors="replace")
        for symbol,raw in re.findall(r'v_((?:sh|sz)\d{6})="([^"]+)"',text):
            row=raw.split("~")
            item=items.get(symbol[2:])
            if not item or len(row)<35 or row[2]!=item["code"] or not re.fullmatch(r"\d{14}",row[30]):
                continue
            try:
                stamp=dt.datetime.strptime(row[30],"%Y%m%d%H%M%S").strftime("%Y-%m-%d %H:%M:%S")
                price,prev,high,low=map(float,[row[3],row[4],row[33],row[34]])
                if 0<low<=price<=high and prev>0 and stamp>=item.get("quote",{}).get("stamp",""):
                    item["quote"]=dict(price=price,prev=prev,high=high,low=low,stamp=stamp)
            except ValueError:
                continue
    except Exception as exc:
        skip_minutes = getattr(exc,"code",None) in (403,429)
        print("沿用 ETF 行情", exc)
    failures=0
    for item in items.values():
        if skip_minutes:
            break
        day = item.get("quote",{}).get("stamp","")[:10]
        if not day or (day<=item.get("line",{}).get("day","") and item["line"].get("firstTrade")) or (today==day and now.hour<15):
            continue
        try:
            symbol = item["symbol"]
            doc = json.loads(get(MINUTE+symbol))
            line = china_minutes(doc,symbol)
            if not line or line["day"]!=day:
                raise ValueError("未收齐同日分时")
            raw = doc["data"][symbol]["data"]["data"]
            for row in raw.split(";") if isinstance(raw,str) else raw:
                cells = str(row).split()
                if len(cells)>=3 and cells[0].isdigit() and float(cells[2])>0:
                    minute = int(cells[0])//100*60+int(cells[0])%100
                    if minute in line["times"]:
                        line["firstTrade"]=minute
                        break
            if "firstTrade" not in line:
                raise ValueError("没有成交记录")
            item["line"]=line
            failures=0
        except Exception as exc:
            print(item["code"],exc)
            failures+=1
            if failures>=2 or getattr(exc,"code",None) in (403,429):
                break
        time.sleep(1.5)
    payload = dict(directory=directory, funds=list(items.values()))
    tmp=out.with_suffix(".tmp")
    tmp.write_text("window.ETF_DATA = "+json.dumps(payload,ensure_ascii=False,separators=(",",":"))+";\n",encoding="utf8")
    tmp.replace(out)
    print("ETF coverage",len(items),{k:sum(k in v for v in items.values()) for k in ("quote","nav","line")})


if __name__ == "__main__":
    refresh()
