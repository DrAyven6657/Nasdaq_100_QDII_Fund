"""离线核对缓存结构、过滤规则与节流。"""
import json
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

import etf_data
import scrape
import kline_data


class MarketTests(unittest.TestCase):
    def test_snapshot(self):
        data=json.loads(etf_data.OUT.read_text(encoding="utf8").split(" = ",1)[1].strip().rstrip(";"))
        rows=data["funds"]
        self.assertEqual(len(rows),len({x["code"] for x in rows}))
        self.assertIn("159509",{x["code"] for x in rows if x["group"]=="纳指科技"})
        for item in rows:
            line=item.get("line")
            if not line:
                continue
            self.assertEqual(len(line["times"]),len(line["pts"]))
            self.assertEqual(sorted(set(line["times"])),line["times"])
            self.assertEqual(line["times"][-1],900)
            self.assertIn(line["firstTrade"],line["times"])
            self.assertTrue(all(p>0 for p in line["pts"]))

    def test_ignore_feeder(self):
        raw=[["159941","","纳指ETF广发"],["513100","","纳指ETF国泰"],
             ["159509","","纳指科技ETF景顺"],["159999","","纳指ETF联接"],
             ["513290","","纳指生物科技ETF汇添富"]]
        result=etf_data.catalog(json.dumps(raw).encode())
        self.assertNotIn("159999",result)
        self.assertEqual(result["513290"]["group"],"其他纳指")

    def test_minutes(self):
        rows=[("2026-12-25",m,1.5) for m in range(570,931)]
        line=scrape.complete_minutes(rows,"test",[(570,690),(780,900)])
        self.assertEqual(len(line["times"]),242)
        self.assertEqual(line["times"][-1],900)
        self.assertNotIn(720,line["times"])
        self.assertIsNone(scrape.complete_minutes(rows[:240],"test",[(570,690),(780,900)]))

    def test_block(self):
        url="https://example.invalid/data"
        with patch("urllib.request.urlopen",side_effect=HTTPError(url,429,"busy",{},None)) as op:
            for _ in range(2):
                with self.assertRaises(RuntimeError):
                    scrape.fetch(url)
            self.assertEqual(op.call_count,1)
            for _ in range(2):
                with self.assertRaises(HTTPError):
                    kline_data._get(kline_data.urllib.request.Request(url),2)
            self.assertEqual(op.call_count,2)
