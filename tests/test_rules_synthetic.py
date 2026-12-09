"""合成資料測試：GitHub Actions 每次 push 都跑（不需要企業資料）。規則編號依 PRD v1.0。"""
from fit360 import rules as R, util as U
from synth import build, roster, consent, judge


def test_data02_生日格式與民國年():
    assert U.parse_date("66/10/07") == "1977-10-07"
    assert U.parse_date("1990/3/5") == "1990-03-05"
    assert U.parse_date("1990-03-05") == "1990-03-05"
    assert U.parse_date("2026-10-01 08:12:00") == "2026-10-01"
    assert U.parse_date("1990/02/30") is None
    assert U.norm_phone("+886995976646") == "0995976646"
    assert U.norm_phone("0906-461-127") == "0906461127"


def test_data04_229生日在平年228發():
    ds = build([roster("M1", birthday="2000/02/29")], consents=[consent("M1", "2025-01-01")])
    assert judge(ds, "2027-02-28")["M1"]["選定觸發"] == "生日"
    assert judge(ds, "2028-02-28")["M1"]["選定觸發"] == ""  # 閏年等 2/29
    assert judge(ds, "2028-02-29")["M1"]["選定觸發"] == "生日"


def test_data07_資料異常排最前且不發():
    ds = build([roster("M1", birthday="不詳")], consents=[consent("M1", "2025-01-01")])
    r = judge(ds, "2026-11-02")["M1"]
    assert r["資料異常"].startswith("是") and r["可發"] == "否"


def test_elg02_續約後用購買紀錄到期日():
    ds = build([roster("M1", expire="2026-11-16")], consents=[consent("M1", "2025-01-01")],
               purchases=[{"單號": "P1", "會員編號": "M1", "日期": "2026-10-25", "類型": "續約", "原到期日": "2026-11-16", "會籍到期日": "2027-11-16"}])
    r = judge(ds, "2026-11-02")["M1"]
    assert r["會籍到期日"] == "2027-11-16" and r["符合會籍到期"] == "否"
    # 續約前的日子：用續約單上的原到期日（ELG-03）
    r = judge(ds, "2026-10-20")["M1"]
    assert r["會籍到期日"] == "2026-11-16" and r["到期日來源"] == "購買紀錄" or r["到期日來源"] == "續約原到期日"


def test_elg04_到期日當天仍有效():
    ds = build([roster("M1", expire="2026-11-02")], consents=[consent("M1", "2025-01-01")])
    assert judge(ds, "2026-11-02")["M1"]["會籍有效"] == "是"
    assert judge(ds, "2026-11-03")["M1"]["會籍有效"] == "否"


def test_con03_同一天多筆暫停():
    ds = build([roster("M1", birthday="1990/11/02")],
               consents=[consent("M1", "2026-10-01"), consent("M1", "2026-10-01", "退訂", "LINE"), consent("M1", "2026-10-01")])
    r = judge(ds, "2026-11-02")["M1"]
    assert r["同日多筆"] == "是" and r["可發"] == "否" and r["沒發原因"] == "同日多筆待確認"


def test_con04_七天限制不含今天():
    ds = build([roster("M1", birthday="1990/11/02")], consents=[consent("M1", "2025-01-01")])
    s = lambda d, st="已發送": [{"date": d, "member_id": "M1", "status": st}]
    assert judge(ds, "2026-11-02", s("2026-10-26"))["M1"]["沒發原因"] == "七天內已發"
    assert judge(ds, "2026-11-02", s("2026-10-25"))["M1"]["可發"] == "是"
    assert judge(ds, "2026-11-02", s("2026-10-30", "未綁定"))["M1"]["沒發原因"] == "七天內已發"  # CON-05
    assert judge(ds, "2026-11-02", s("2026-10-30", "發送失敗（當月額度不足）"))["M1"]["可發"] == "是"  # FLOW-06


def test_con07_08_封鎖與解除封鎖():
    ds = build([roster("M1", birthday="1990/11/02"), roster("M2", birthday="1990/11/02")],
               consents=[consent("M1", "2025-01-01"), consent("M2", "2025-01-01", "不同意行銷")])
    block = [{"member_id": "M1", "date": "2026-10-10", "type": "block"}, {"member_id": "M2", "date": "2026-10-10", "type": "block"}]
    r = judge(ds, "2026-11-02", line_events=block)
    assert r["M1"]["沒發原因"] == "已退訂"
    unblock = block + [{"member_id": "M1", "date": "2026-10-20", "type": "unblock"}, {"member_id": "M2", "date": "2026-10-20", "type": "unblock"}]
    r = judge(ds, "2026-11-02", line_events=unblock)
    assert r["M1"]["可發"] == "是"  # 恢復同意
    assert r["M2"]["沒發原因"] == "未同意"  # 從沒同意過，解除封鎖也不能發


def test_trg_觸發條件():
    ds = build([roster("NEW", join="2026-10-26"), roster("SLEEP", join="2025-01-01"), roster("PT")],
               consents=[consent(m, "2025-01-01") for m in ("NEW", "SLEEP", "PT")],
               visits=[{"會員編號": "SLEEP", "打卡時間": "2026-10-03 08:00", "分館": "信義館"}],
               pt=[{"會員編號": "PT", "上課日": "2026-11-01", "教練": "A", "剩餘堂數": "2"}])
    r = judge(ds, "2026-11-02")
    assert r["NEW"]["選定觸發"] == "新會員"
    assert r["SLEEP"]["選定觸發"] == "沉睡"
    assert r["PT"]["選定觸發"] == "私教剩2堂"


def test_trg08_09_到店減半只在第一個上班日():
    visits = [{"會員編號": "M1", "打卡時間": f"2026-09-{d:02d}", "分館": "信義館"} for d in (1, 2, 3, 4, 5, 6)]
    visits += [{"會員編號": "M1", "打卡時間": f"2026-10-{d:02d}", "分館": "中山館"} for d in (1, 2, 3)]
    visits += [{"會員編號": "M1", "打卡時間": "2026-11-01", "分館": "信義館"}]
    ds = build([roster("M1")], consents=[consent("M1", "2025-01-01")], visits=visits)
    assert R.first_workday("2026-11", []) == "2026-11-02"
    assert judge(ds, "2026-11-02")["M1"]["選定觸發"] == "到店減半"
    assert judge(ds, "2026-11-03")["M1"]["選定觸發"] == ""


def test_eff_成效判定():
    ds = build([roster("M1")], visits=[{"會員編號": "M1", "打卡時間": "2026-10-05", "分館": "信義館"}])
    send = {"date": "2026-10-01", "member_id": "M1", "trigger": "沉睡", "status": "人工發送"}
    assert R.effect_of(ds, send, "2026-10-03")["result"] == "觀察中"
    assert R.effect_of(ds, send, "2026-10-06")["result"] == "有效"  # EFF-07 提前回店算有效
    send2 = {**send, "date": "2026-10-05"}
    assert R.effect_of(ds, send2, "2026-10-20")["result"] == "無效"  # 發送當天不算（EFF-04）
    assert R.effect_of(ds, {**send, "status": "發送失敗（使用者 ID 不存在）"}, "2026-11-02")["result"] == "不計"  # EFF-08


def test_pri03_最重要的不能發其他同原因():
    ds = build([roster("M1", birthday="1990/11/02", expire="2026-10-01")], consents=[consent("M1", "2025-01-01")],
               visits=[{"會員編號": "M1", "打卡時間": "2026-10-03", "分館": "信義館"}])
    r = judge(ds, "2026-11-02")["M1"]
    assert r["_triggers"][0] == "生日" and r["沒發原因"] == "會籍失效" and r["優先順序較低的觸發"] == ""


def test_nfr01_同資料同結果():
    ds = build([roster(f"M{i}", birthday=f"1990/11/{i % 28 + 1:02d}") for i in range(30)],
               consents=[consent(f"M{i}", "2025-01-01") for i in range(30)])
    a = judge(ds, "2026-11-02")
    b = judge(ds, "2026-11-02")
    assert [R.public_row(x) for x in a.values()] == [R.public_row(x) for x in b.values()]
