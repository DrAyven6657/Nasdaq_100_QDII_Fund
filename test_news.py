"""Synthetic headlines only. No live feed requests or writes to public/."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import news


class TestNews(unittest.TestCase):
    def test_classification(self):
        cases = [
            ("美国宣布收紧对华芯片出口管制", (3, "产业政策")),
            ("美国拟调整对华芯片出口许可", (2, "政策预期")),
            ("议员提出芯片出口管制法案", (2, "政策预期")),
            ("半导体企业被列入实体清单", (3, "产业政策")),
            ("晶圆厂宣布扩产", (2, "半导体")),
            ("半导体板块大跌", (2, "半导体")),
            ("AI算力订单激增", (2, "AI算力")),
            ("人形机器人开始量产", (2, "机器人")),
            ("动力电池厂停产", (2, "新能源")),
            ("美联储宣布降息", (3, "利率政策")),
            ("美股提前收盘", (3, "交易安排")),
            ("半导体板块主力资金流向", None),
            ("芯片个股点评", None),
            ("半导体行业一周观察", None),
        ]
        for title, expected in cases:
            with self.subTest(title=title):
                self.assertEqual(news.classify(title), expected)

    def test_ranking(self):
        titles = ["半导体板块大跌", "芯片出口管制正式生效", "芯片出口管制正式生效",
                  "美股提前收盘", "光伏板块领涨", "算力订单翻倍", "机器人板块大跌"]
        items = []
        for i, title in enumerate(titles):
            priority, topic = news.classify(title)
            items.append(dict(title=title, priority=priority, topic=topic, time=str(i)))
        with tempfile.TemporaryDirectory() as folder, patch.object(news, "OUT", Path(folder)/"news.js"):
            news.save(items, "test")
            saved = json.loads(news.OUT.read_text(encoding="utf8").split(" = ")[1].rstrip(";\n"))
            self.assertEqual([i["title"] for i in saved["items"]], [titles[i] for i in (3,2,6,5,4)])
