"""規則程式：依 PRD v1.0 第 5～14 章實作。

所有數字都由這裡依資料計算，不交給 AI 估算（PRD 0.2、逐字稿 [07:57]）。
同一份資料、同一個「今天」，每次結果完全一樣（NFR-01、逐字稿 [04:03]）。
由網站版 site/js/rules.js 逐行移植，函式名稱對照註明在各函式上。
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

from . import util as U

# 4.1 關懷類型代碼（依優先順序，PRI-01）
TRIGGERS = ["生日", "會籍到期", "新會員", "私教剩2堂", "沉睡", "到店減半"]
# PRI-02 沒發原因檢查順序；「資料異常」排最前（DATA-07）
NOSEND_ORDER = ["資料異常", "會籍失效", "已退訂", "未同意", "七天內已發"]

# 5.1 必要欄位（DATA-07：對不上就停止，不硬算）
FILES = {
    "roster": {"label": "會員名冊.csv", "match": r"會員名冊", "daily": True,
               "cols": ["會員編號", "姓名", "性別", "生日", "手機", "分館", "入會日", "會籍類型", "會籍到期日", "偏好課程"]},
    "visits": {"label": "到店紀錄.csv", "match": r"到店紀錄", "daily": True,
               "cols": ["會員編號", "打卡時間", "分館"], "date_col": "打卡時間"},
    "purchase": {"label": "會籍購買紀錄.csv", "match": r"會籍購買", "daily": True,
                 "cols": ["單號", "會員編號", "日期", "類型", "原到期日", "會籍到期日"], "date_col": "日期"},
    "pt": {"label": "私教上課紀錄.csv", "match": r"私教上課", "daily": True,
           "cols": ["會員編號", "上課日", "剩餘堂數"], "date_col": "上課日"},
    # 同意紀錄只在異動時才有，不檢查最後日期（AC-10）
    "consent": {"label": "同意與退訂紀錄.csv", "match": r"同意與退訂|同意", "daily": True,
                "cols": ["會員編號", "日期", "動作"]},
    "sends": {"label": "發送紀錄（上線前）.csv", "match": r"發送紀錄", "daily": False,
              "cols": ["發送日", "會員編號", "分館", "觸發", "狀態"], "date_col": "發送日"},
    "line": {"label": "LINE綁定對照表.csv", "match": r"LINE|綁定", "daily": False,
             "cols": ["類型", "編號", "LINE userId"]},
    "org": {"label": "分館與人員.xlsx", "match": r"分館與人員", "daily": False, "cols": []},
}

JUDGE_COLS = ["判斷日", "快照日期", "會員編號", "分館", "會籍類型", "資料異常", "會籍到期日", "到期日來源", "會籍有效",
              "過期但仍到店", "同意狀態", "同日多筆", "最近一次關懷日", "七天內已發", "最後到店日", "上個月到店天數",
              "前一個月到店天數", "昨天上私教", "昨天最後剩餘堂數", "符合生日", "符合會籍到期", "符合新會員",
              "符合私教剩2堂", "符合沉睡", "符合到店減半", "符合的觸發", "選定觸發", "可發", "沒發原因",
              "優先順序較低的觸發", "LINE綁定"]
FILL_COLS = ["發送來源", "AI 原始文案", "是否人工修改", "專員動作", "確認者", "發送前檢查結果", "回填沒發原因",
             "實際發送觸發", "發送狀態", "成效判定日", "成效結果", "判定依據", "與實際發送不一致"]


def detect_kind(file_name: str) -> str | None:
    is_xlsx = bool(re.search(r"\.xlsx?$", file_name, re.I))
    if "分館與人員" in file_name:
        return "org" if is_xlsx else None
    if not re.search(r"\.csv$", file_name, re.I):
        return None  # 其他資料一律用 CSV
    for k, f in FILES.items():
        if re.search(f["match"], file_name, re.I):
            return k
    return None


def check_columns(kind: str, header: list[str]) -> list[str]:
    return [c for c in FILES[kind]["cols"] if c not in header]


def last_date_of(kind: str, records: list[dict]) -> str | None:
    col = FILES[kind].get("date_col")
    if not col:
        return None
    ds = [d for d in (U.parse_date(r.get(col)) for r in records) if d]
    return max(ds) if ds else None


# ---------- 資料集（步驟 3：清理資料，用會員編號串接，DATA-01～05） ----------
@dataclass
class Member:
    id: str
    name: str
    gender: str
    birthday_raw: str
    birthday: str | None
    phone_raw: str
    phone: str | None
    branch: str
    join: str | None
    type: str
    roster_expire: str | None
    course: str
    note: str
    problems: list[str]


@dataclass
class Dataset:
    members: dict[str, Member]
    visits: dict[str, list[str]]
    purchases: dict[str, list[dict]]
    pt: dict[str, list[dict]]
    consent: dict[str, list[dict]]
    pre_sends: list[dict]
    line: dict[str, str]
    line_staff: list[dict]
    branches: list[str]
    org: dict | None = None


def _gender(g: str) -> str:
    g = (g or "").strip()
    if re.match(r"^(女|F|f|female)", g):
        return "F"
    if re.match(r"^(男|M|m|male)", g):
        return "M"
    return ""


def build_dataset(parsed: dict[str, list[dict]], org: dict | None = None) -> Dataset:
    """parsed：{kind: records}。對應 rules.js buildDataset。"""
    members: dict[str, Member] = {}
    for r in parsed["roster"]:
        mid = r.get("會員編號")
        if not mid:
            continue
        bday = U.parse_date(r.get("生日"))
        join = U.parse_date(r.get("入會日"))
        problems = []
        if not bday:
            problems.append(f"生日無法辨識（原始值：{r.get('生日') or '空白'}）")
        if not join:
            problems.append(f"入會日無法辨識（原始值：{r.get('入會日') or '空白'}）")
        members[mid] = Member(
            id=mid, name=r.get("姓名", ""), gender=_gender(r.get("性別", "")),
            birthday_raw=r.get("生日", ""), birthday=bday, phone_raw=r.get("手機", ""),
            phone=U.norm_phone(r.get("手機")), branch=r.get("分館", ""), join=join,
            type=r.get("會籍類型", ""), roster_expire=U.parse_date(r.get("會籍到期日")),
            course=r.get("偏好課程", ""), note=r.get("櫃台備註", ""), problems=problems)

    def group(records, fn):
        out: dict[str, list] = {}
        for i, r in enumerate(records):
            mid = r.get("會員編號")
            if not mid:
                continue
            v = fn(r, i)
            if v is None:
                continue
            out.setdefault(mid, []).append(v)
        return out

    # 到店：同一天算 1 天，所有分館都算（第 4 章「到店天數」、DATA-05）
    visits_raw = group(parsed["visits"], lambda r, i: U.parse_date(r.get("打卡時間")))
    visits = {k: sorted(set(v)) for k, v in visits_raw.items()}

    def purchase(r, i):
        d = U.parse_date(r.get("日期"))
        if not d:
            return None
        return {"no": r.get("單號", ""), "date": d, "type": r.get("類型", ""), "plan": r.get("方案", ""),
                "orig_expire": U.parse_date(r.get("原到期日")), "new_expire": U.parse_date(r.get("會籍到期日")),
                "sessions": r.get("堂數", ""), "order": i}
    purchases = group(parsed["purchase"], purchase)
    for arr in purchases.values():
        arr.sort(key=lambda p: (p["date"], p["order"]))

    def pt_row(r, i):
        d = U.parse_date(r.get("上課日"))
        if not d:
            return None
        try:
            rem = float(r.get("剩餘堂數"))
            rem = int(rem) if rem.is_integer() else rem
        except (TypeError, ValueError):
            rem = None
        return {"date": d, "remaining": rem, "order": i}
    pt = group(parsed["pt"], pt_row)

    def consent_row(r, i):
        d = U.parse_date(r.get("日期"))
        return {"date": d, "action": r.get("動作", ""), "source": r.get("來源", ""), "order": i} if d else None
    consent = group(parsed["consent"], consent_row)
    for arr in consent.values():
        arr.sort(key=lambda c: (c["date"], c["order"]))

    pre_sends = []
    for r in parsed.get("sends") or []:
        d = U.parse_date(r.get("發送日"))
        if d and r.get("會員編號"):
            pre_sends.append({"date": d, "member_id": r["會員編號"], "branch": r.get("分館", ""),
                              "trigger": r.get("觸發", ""), "message": r.get("訊息", ""),
                              "status": r.get("狀態", ""), "confirmer": r.get("確認者", ""),
                              "source": "上線前人工發送"})

    line: dict[str, str] = {}
    line_staff: list[dict] = []
    for r in parsed.get("line") or []:
        uid = r.get("LINE userId", "")
        if r.get("類型") == "會員" and uid:
            line[r.get("編號", "")] = uid
        if r.get("類型") == "人員":
            raw = r.get("職務或分館", "")
            m = re.match(r"^(.+?)[（(](.+?)[）)]$", raw)
            line_staff.append({"id": r.get("編號", ""), "name": r.get("姓名", ""),
                               "role": m.group(1) if m else raw, "branch": m.group(2) if m else "", "uid": uid})

    branches = sorted({m.branch for m in members.values() if m.branch})
    return Dataset(members, visits, purchases, pt, consent, pre_sends, line, line_staff, branches, org)


# ---------- 判斷用小工具 ----------
def is_monthly(m: Member) -> bool:
    return "月繳" in m.type


def expire_at(ds: Dataset, m: Member, D: str) -> tuple[str | None, str]:
    """ELG-02、ELG-03：判斷日 D 的會籍到期日與來源。"""
    if is_monthly(m):
        return None, "月繳無到期日"
    ps = [p for p in ds.purchases.get(m.id, []) if p["type"] in ("入會", "續約")]
    before = [p for p in ps if p["date"] <= D and p["new_expire"]]
    if before:
        return before[-1]["new_expire"], "購買紀錄"
    renew = [p for p in ps if p["type"] == "續約" and p["orig_expire"]]
    if renew:
        return renew[0]["orig_expire"], "續約原到期日"
    return m.roster_expire, "名冊"


def consent_at(ds: Dataset, m: Member, D: str, line_events: list[dict] | None):
    """CON-01、CON-07、CON-08：D（含）以前最新一筆同意狀態。回傳 (state, source, same_day)。"""
    recs = [{**c, "kind": "file"} for c in ds.consent.get(m.id, []) if c["date"] <= D]
    evs = [{"date": e["date"], "kind": e["type"], "order": 10**9 + i,
            "source": "LINE 封鎖" if e["type"] == "block" else "LINE 解除封鎖"}
           for i, e in enumerate([e for e in (line_events or []) if e["member_id"] == m.id and e["date"] <= D])]
    allr = sorted(recs + evs, key=lambda r: (r["date"], r["order"]))
    state = last_non_block = None
    src = ""
    for r in allr:
        if r["kind"] == "file":
            state = last_non_block = r["action"]
            src = r["source"]
        elif r["kind"] == "block":
            state, src = "退訂", "LINE 封鎖"
        elif r["kind"] == "unblock":
            state, src = last_non_block, "LINE 解除封鎖"
    last_date = allr[-1]["date"] if allr else None
    same_day = bool(last_date) and len([r for r in allr if r["date"] == last_date and r["kind"] == "file"]) > 1
    return state, src, same_day


def first_workday(ym: str, holidays: list[str]) -> str | None:
    """TRG-09【待訪談】：週一到週五，扣掉假日表。"""
    for d in range(1, 32):
        iso = f"{ym}-{d:02d}"
        if U.parse_date(iso) is None:
            break
        if 1 <= U.weekday(iso) <= 5 and iso not in holidays:
            return iso
    return None


def _count_days_in_month(dates: list[str], ym: str, before: str) -> int:
    return sum(1 for d in dates if d.startswith(ym) and d < before)


def _last_before(dates: list[str], D: str) -> str | None:
    r = None
    for d in dates:
        if d < D:
            r = d
        else:
            break
    return r


def index_sends(sends: list[dict]) -> dict[str, list[str]]:
    """七天限制依據：發送紀錄，含未綁定與人工發送，不含發送失敗（CON-04、CON-05、FLOW-06）。"""
    out: dict[str, list[str]] = {}
    for s in sends:
        if "發送失敗" in (s.get("status") or ""):
            continue
        out.setdefault(s["member_id"], []).append(s["date"])
    for v in out.values():
        v.sort()
    return out


def _yn(b: bool) -> str:
    return "是" if b else "否"


# ---------- 步驟 4～6：產生某判斷日 D 的每日判斷表（判斷段，DATA-12） ----------
def judge_day(ds: Dataset, D: str, *, send_index: dict, line_events: list | None = None,
              holidays: list[str] = (), snapshot_date: str | None = None, members=None) -> list[dict]:
    """對應 rules.js judgeDay。members 可只傳部分會員（發送前檢查用）。"""
    y = U.add_days(D, -1)
    this_m = U.month_of(D)
    last_m = U.prev_month(this_m)
    prev_m = U.prev_month(last_m)
    is_first_wd = first_workday(this_m, list(holidays)) == D
    rows = []
    for m in (members if members is not None else ds.members.values()):
        visits = ds.visits.get(m.id, [])
        expire, source = expire_at(ds, m, D)
        valid = True if is_monthly(m) else (D <= expire if expire else False)  # ELG-04：到期日當天仍有效
        pt_all = ds.pt.get(m.id, [])
        expired_but_active = False
        if not valid and expire:
            expired_but_active = any(expire < v < D for v in visits) or any(expire < p["date"] < D for p in pt_all)
        con_state, _, same_day = consent_at(ds, m, D, line_events)
        last_send = _last_before(send_index.get(m.id, []), D)
        sent_in_7 = bool(last_send) and U.diff_days(D, last_send) <= 7  # CON-04
        last_visit = _last_before(visits, D)
        last_month_days = _count_days_in_month(visits, last_m, D)
        prev_month_days = _count_days_in_month(visits, prev_m, D)
        pt_y = [p for p in pt_all if p["date"] == y]
        pt_yesterday = bool(pt_y)
        pt_remaining = pt_y[-1]["remaining"] if pt_yesterday else None

        abnormal = bool(m.problems)
        hit = {t: False for t in TRIGGERS}
        if not abnormal:
            bmd, dmd = m.birthday[5:], D[5:]
            dy = int(D[:4])
            hit["生日"] = bmd == dmd or (bmd == "02-29" and dmd == "02-28" and not U.is_leap(dy))  # TRG-02、DATA-04
            hit["會籍到期"] = (not is_monthly(m)) and bool(expire) and expire == U.add_days(D, 14)  # TRG-03
            hit["新會員"] = m.join == U.add_days(D, -7)  # TRG-04
            hit["私教剩2堂"] = pt_yesterday and pt_remaining == 2  # TRG-05
            hit["沉睡"] = (last_visit == U.add_days(D, -30)) if last_visit else (m.join == U.add_days(D, -30))  # TRG-06、07
            hit["到店減半"] = is_first_wd and prev_month_days >= 4 and last_month_days <= prev_month_days / 2  # TRG-08、09
        triggers = [t for t in TRIGGERS if hit[t]]
        selected = triggers[0] if triggers else ""
        # PRI-02（資料異常最先，DATA-07）
        if abnormal:
            reason = "資料異常"
        elif not valid:
            reason = "會籍失效"
        elif con_state == "退訂":
            reason = "已退訂"
        elif con_state != "同意行銷":
            reason = "未同意"
        elif sent_in_7:
            reason = "七天內已發"
        else:
            reason = ""
        paused = (not abnormal) and same_day  # CON-03
        can_send = bool(triggers) and not reason and not paused
        rows.append({
            "判斷日": D, "快照日期": snapshot_date or D, "會員編號": m.id, "分館": m.branch, "會籍類型": m.type,
            "資料異常": ("是：" + "；".join(m.problems)) if abnormal else "否",
            "會籍到期日": expire or "", "到期日來源": source, "會籍有效": _yn(valid),
            "過期但仍到店": _yn(expired_but_active),
            "同意狀態": con_state or "（無紀錄）", "同日多筆": _yn(same_day),
            "最近一次關懷日": last_send or "", "七天內已發": _yn(sent_in_7),
            "最後到店日": last_visit or "", "上個月到店天數": last_month_days, "前一個月到店天數": prev_month_days,
            "昨天上私教": _yn(pt_yesterday), "昨天最後剩餘堂數": "" if pt_remaining is None else pt_remaining,
            **{f"符合{t}": _yn(hit[t]) for t in TRIGGERS},
            "符合的觸發": "、".join(triggers), "選定觸發": selected,
            "可發": _yn(can_send),
            "沒發原因": ("同日多筆待確認" if paused and not reason else reason) if triggers else "",
            "優先順序較低的觸發": "、".join(triggers[1:]) if can_send else "",
            "LINE綁定": _yn(m.id in ds.line),
            "_triggers": triggers, "_paused": paused,
        })
    return rows


def public_row(row: dict) -> dict:
    """去掉內部欄位（_ 開頭），用於輸出與存進資料庫。"""
    return {k: v for k, v in row.items() if not k.startswith("_")}


# ---------- 步驟 9（FLOW-05）：發送前用最新資料重新檢查 ----------
def precheck(ds: Dataset, member_id: str, D: str, **opts) -> tuple[bool, str]:
    r = judge_day(ds, D, members=[ds.members[member_id]], **opts)[0]
    if r["資料異常"] != "否":
        return False, "資料異常"
    if r["會籍有效"] != "是":
        return False, "會籍失效"
    if r["同意狀態"] == "退訂":
        return False, "已退訂"
    if r["同意狀態"] != "同意行銷":
        return False, "未同意"
    if r["七天內已發"] == "是":
        return False, "七天內已發"
    return True, ""


# ---------- 步驟 13：成效判定（EFF） ----------
def effect_of(ds: Dataset, send: dict, D: str) -> dict:
    """D＝今天；只看到昨天為止的資料。回傳 {result, due, basis}。"""
    if "發送失敗" in (send.get("status") or ""):
        return {"result": "不計", "due": "", "basis": "發送失敗不算發過（EFF-08）"}
    yday = U.add_days(D, -1)
    s = send["date"]
    mid = send["member_id"]
    if send["trigger"] == "會籍到期":
        m = ds.members.get(mid)
        due = expire_at(ds, m, s)[0] if m else None
        if not due:
            return {"result": "觀察中", "due": "", "basis": "查無到期日"}
        p = next((p for p in ds.purchases.get(mid, [])
                  if p["type"] == "續約" and s <= p["date"] <= due and p["date"] <= yday), None)
        if p:
            return {"result": "有效", "due": due, "basis": f"{p['date']} 續約（單號 {p['no']}）"}
        return ({"result": "無效", "due": due, "basis": "到期日前未續約"} if due <= yday
                else {"result": "觀察中", "due": due, "basis": "判定日未到"})
    start, due = U.add_days(s, 1), U.add_days(s, 14)  # EFF-04
    if send["trigger"] == "私教剩2堂":
        p = next((p for p in ds.purchases.get(mid, [])
                  if "私教" in p["type"] and start <= p["date"] <= due and p["date"] <= yday), None)
        if p:
            return {"result": "有效", "due": due, "basis": f"{p['date']} 加購私教（單號 {p['no']}）"}
        return ({"result": "無效", "due": due, "basis": "14 天內未加購私教"} if due <= yday
                else {"result": "觀察中", "due": due, "basis": "判定日未到"})
    v = next((d for d in ds.visits.get(mid, []) if start <= d <= due and d <= yday), None)
    if v:
        return {"result": "有效", "due": due, "basis": f"{v} 打卡"}
    return ({"result": "無效", "due": due, "basis": "14 天內未打卡"} if due <= yday
            else {"result": "觀察中", "due": due, "basis": "判定日未到"})


# ---------- 步驟 17（RPT-11）：上線前月份重算 ----------
def recompute_month(ds: Dataset, ym: str, *, holidays=(), line_events=None, snapshot_date=None) -> dict:
    actual = [s for s in ds.pre_sends if s["date"].startswith(ym)]
    send_index = index_sends(ds.pre_sends)
    actual_by = {f"{s['date']}|{s['member_id']}": s for s in actual}
    day_rows, wrong, missed, lower = [], [], [], []
    eligible = 0
    for d in range(1, U.days_in_month(ym) + 1):
        D = f"{ym}-{d:02d}"
        rows = judge_day(ds, D, send_index=send_index, line_events=line_events, holidays=holidays,
                         snapshot_date=snapshot_date)
        for r in rows:
            a = actual_by.get(f"{D}|{r['會員編號']}")
            fill = {}
            if a:
                fill["發送來源"] = "上線前人工發送"
                fill["實際發送觸發"] = a["trigger"]
                fill["發送狀態"] = "人工發送" if a["status"] == "已發送" else a["status"]
                fill["確認者"] = a["confirmer"]
                if r["可發"] != "是":
                    fill["與實際發送不一致"] = "錯發：不該發"
                    wrong.append({**a, "kind": "不該發", "detail": r["沒發原因"] or "當天不符合任何關懷"})
                elif a["trigger"] != r["選定觸發"]:
                    fill["與實際發送不一致"] = "錯發：觸發不同"
                    wrong.append({**a, "kind": "觸發不同", "detail": f"判斷段選定「{r['選定觸發']}」"})
                else:
                    fill["與實際發送不一致"] = "否"
            elif r["可發"] == "是":
                fill["回填沒發原因"] = "上線前未發"
                fill["與實際發送不一致"] = "漏發"
                missed.append({"date": D, "member_id": r["會員編號"], "branch": r["分館"], "trigger": r["選定觸發"]})
            if r["_triggers"]:
                eligible += 1
                if r["可發"] == "是" and a:
                    lower.extend({"date": D, "branch": r["分館"], "trigger": t} for t in r["_triggers"][1:])
            if r["_triggers"] or a:
                day_rows.append({**r, **fill})
    return {"ym": ym, "actual_sends": actual, "day_rows": day_rows, "wrong": wrong, "missed": missed,
            "lower": lower, "eligible_person_days": eligible, "sent_count": len(actual)}


def pre_launch_sends(ds: Dataset, ym: str) -> list[dict]:
    """上線前月份：發送紀錄的「已發送」記成「人工發送」（RPT-11）。"""
    return [{**s, "status": "人工發送" if s["status"] == "已發送" else s["status"]}
            for s in ds.pre_sends if s["date"].startswith(ym)]


# ---------- 步驟 14（RPT）：月報數字 ----------
def _agg(lst):
    eff = sum(1 for s in lst if s["eff"]["result"] == "有效")
    inv = sum(1 for s in lst if s["eff"]["result"] == "無效")
    obs = sum(1 for s in lst if s["eff"]["result"] == "觀察中")
    return {"sent": len(lst), "eff": eff, "inv": inv, "obs": obs, "rate": U.rate(eff, inv)}


NOSEND_REPORT_ORDER = NOSEND_ORDER + ["同日多筆待確認", "人工移除", "未確認", "發送前檢查擋下", "當天未上傳資料", "上線前未發"]


def monthly_report(ds: Dataset, *, ym: str, sends: list[dict], rows: list[dict], as_of: str,
                   branch: str | None = None, lower=None, wrong=None, missed=None,
                   pre_launch: bool = False, snapshot_date: str | None = None) -> dict:
    def in_b(x):
        return not branch or x.get("branch") == branch or x.get("分館") == branch

    S = [{**s, "eff": effect_of(ds, s, as_of)} for s in sends if in_b(s)]
    counted = [s for s in S if s["eff"]["result"] != "不計"]
    branches = [branch] if branch else ds.branches
    by_trigger = [{"trigger": t, **_agg([s for s in counted if s["trigger"] == t])} for t in TRIGGERS]
    by_branch = [{"branch": b, **_agg([s for s in counted if s["branch"] == b])} for b in branches]
    matrix = [{"trigger": t, "cells": [_agg([s for s in counted if s["trigger"] == t and s["branch"] == b])
                                       for b in branches]} for t in TRIGGERS]
    statuses = ["人工發送"] if pre_launch else ["已發送", "人工發送", "未綁定"]
    by_status = [{"status": st, **_agg([s for s in counted if s["status"] == st])} for st in statuses]
    failed = sum(1 for s in S if s["eff"]["result"] == "不計")
    # 沒發原因：一人一天算 1 人次（RPT-10）
    reason_map: dict[str, dict] = {}
    for r in (r for r in rows if in_b(r)):
        if not r.get("_triggers"):
            continue
        reason = (r.get("回填沒發原因") or "") if r["可發"] == "是" else r["沒發原因"]
        if r["可發"] != "是" and r.get("發送狀態"):
            continue  # 錯發：算發送，不算沒發
        if not reason:
            continue
        o = reason_map.setdefault(reason, {"reason": reason, "per_branch": {}, "n": 0, "people": set()})
        o["n"] += 1
        o["people"].add(r["會員編號"])
        o["per_branch"][r["分館"]] = o["per_branch"].get(r["分館"], 0) + 1

    def order(reason):
        return NOSEND_REPORT_ORDER.index(reason) if reason in NOSEND_REPORT_ORDER else -1
    no_send = [{"reason": o["reason"], "n": o["n"], "people": len(o["people"]),
                "per_branch": [o["per_branch"].get(b, 0) for b in branches]}
               for o in sorted(reason_map.values(), key=lambda o: order(o["reason"]))]
    eligible = sum(1 for r in rows if in_b(r) and r.get("_triggers"))
    return {
        "ym": ym, "as_of": as_of, "branch": branch, "branches": branches, "by_trigger": by_trigger,
        "by_branch": by_branch, "matrix": matrix, "total": _agg(counted), "by_status": by_status,
        "failed": failed, "no_send": no_send, "no_send_total": sum(r["n"] for r in no_send),
        "eligible": eligible, "lower_count": len([x for x in (lower or []) if in_b(x)]),
        "wrong": [x for x in (wrong or []) if in_b(x)], "missed_count": len([x for x in (missed or []) if in_b(x)]),
        "pre_launch": pre_launch, "snapshot_date": snapshot_date, "sends": S,
    }
