"""工具：CSV 解析、日期、手機格式（技術說明）。

日期一律用 'YYYY-MM-DD' 字串，與網站版 site/js/util.js 相同，確保同資料同結果（NFR-01）。
"""
from __future__ import annotations

import csv
import io
import re
from datetime import date, timedelta

_DATE_RE = re.compile(r"^(\d{2,4})[/\-.年](\d{1,2})[/\-.月](\d{1,2})")


def decode(data: bytes) -> str:
    """UTF-8（含 BOM）優先，失敗改 Big5（DATA-07：會員系統匯出檔的編碼不一定）。"""
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        text = data.decode("big5", errors="replace")
    return text.lstrip("﻿")


def parse_csv(text: str) -> tuple[list[str], list[dict[str, str]]]:
    rows = [r for r in csv.reader(io.StringIO(text)) if r and not (len(r) == 1 and r[0] == "")]
    if not rows:
        return [], []
    header = [h.strip() for h in rows[0]]
    records = []
    for r in rows[1:]:
        records.append({h: (r[i] if i < len(r) else "").strip() for i, h in enumerate(header)})
    return header, records


def to_csv(header: list[str], records: list[dict]) -> str:
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\r\n")
    w.writerow(header)
    for r in records:
        w.writerow(["" if r.get(h) is None else r.get(h) for h in header])
    return "﻿" + buf.getvalue()


def parse_date(raw) -> str | None:
    """支援 1990/3/5、1990-03-05、79/03/05（民國，DATA-02）、2026-10-01 08:12:00。"""
    if raw is None:
        return None
    s = str(raw).strip()
    if not s:
        return None
    m = _DATE_RE.match(s)
    if not m:
        return None
    y = int(m.group(1))
    if len(m.group(1)) <= 3:
        y += 1911  # 民國年（DATA-02）
    mo, d = int(m.group(2)), int(m.group(3))
    try:
        return date(y, mo, d).isoformat()
    except ValueError:
        return None


def _d(iso: str) -> date:
    return date.fromisoformat(iso)


def add_days(iso: str, n: int) -> str:
    return (_d(iso) + timedelta(days=n)).isoformat()


def diff_days(a: str, b: str) -> int:
    return (_d(a) - _d(b)).days


def weekday(iso: str) -> int:
    """0=日、1=一 … 6=六（與 JS getUTCDay 相同）。"""
    return (_d(iso).weekday() + 1) % 7


def month_of(iso: str) -> str:
    return iso[:7]


def prev_month(ym: str) -> str:
    y, m = map(int, ym.split("-"))
    m -= 1
    if m == 0:
        m, y = 12, y - 1
    return f"{y}-{m:02d}"


def days_in_month(ym: str) -> int:
    y, m = map(int, ym.split("-"))
    nxt = date(y + (m == 12), m % 12 + 1, 1)
    return (nxt - timedelta(days=1)).day


def is_leap(y: int) -> bool:
    return (y % 4 == 0 and y % 100 != 0) or y % 400 == 0


def norm_phone(raw) -> str | None:
    """手機：去掉空白、橫線，+886 改成 0（DATA-02）。"""
    s = re.sub(r"[\s\-()]", "", str(raw or ""))
    if s.startswith("+886"):
        s = "0" + s[4:]
    elif s.startswith("886"):
        s = "0" + s[3:]
    if re.fullmatch(r"9\d{8}", s):
        s = "0" + s
    return s if re.fullmatch(r"09\d{8}", s) else None


def rate(eff: int, inv: int) -> float | None:
    """成效率＝有效／（有效＋無效），四捨五入到小數 1 位（與網站版相同）。"""
    if eff + inv == 0:
        return None
    return _js_round(eff * 1000 / (eff + inv)) / 10


def _js_round(x: float) -> int:
    """JS Math.round（.5 一律進位），避免 Python 銀行家捨入造成結果不同。"""
    import math
    return math.floor(x + 0.5)
