"""合成資料（不含企業會員資料，可放進公開 repo）：測企業資料裡沒有或很少出現的情況（TEST-01）。"""
from fit360 import rules as R

HOLIDAYS = ["2026-10-26"]


def roster(mid, *, birthday="1990/01/15", join="2025-01-01", type_="年約", expire="2027-12-31",
           branch="信義館", name="王小明", gender="男", course="重訓"):
    return {"會員編號": mid, "姓名": name, "性別": gender, "生日": birthday, "手機": "0912-345-678",
            "分館": branch, "入會日": join, "會籍類型": type_, "會籍到期日": expire, "偏好課程": course, "櫃台備註": ""}


def consent(mid, d, action="同意行銷", src="入會表單"):
    return {"會員編號": mid, "日期": d, "動作": action, "來源": src}


def build(roster_rows, visits=(), purchases=(), pt=(), consents=(), sends=(), line=()):
    return R.build_dataset({
        "roster": list(roster_rows), "visits": list(visits), "purchase": list(purchases), "pt": list(pt),
        "consent": list(consents), "sends": list(sends), "line": list(line)})


def judge(ds, D, sends=None, line_events=None):
    si = R.index_sends(sends if sends is not None else ds.pre_sends)
    return {r["會員編號"]: r for r in R.judge_day(ds, D, send_index=si, holidays=HOLIDAYS, line_events=line_events)}
