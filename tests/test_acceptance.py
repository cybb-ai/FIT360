"""PRD v1.0 第 19 章驗收案例（11/2）。需要企業資料（FIT360_DATA）。"""
from collections import Counter

from fit360 import data, rules as R
from conftest import TODAY


def hits(day):
    return [r for r in day.values() if r["_triggers"]]


def test_ac01_符合人數(day1102):
    h = hits(day1102)
    assert len(h) == 76
    assert sum(len(r["_triggers"]) > 1 for r in h) == 12


def test_ac02_可發與沒發原因(day1102):
    h = hits(day1102)
    assert sum(r["可發"] == "是" for r in h) == 29
    assert Counter(r["沒發原因"] for r in h if r["可發"] != "是") == {"未同意": 21, "會籍失效": 18, "七天內已發": 6, "已退訂": 2}


def test_ac03_續約後不發到期(day1102):
    r = day1102["M0072"]
    assert r["符合會籍到期"] == "否" and r["會籍到期日"] > "2026-11-16"


def test_ac04_改同意可收新會員(day1102):
    r = day1102["M0671"]
    assert r["同意狀態"] == "同意行銷" and r["選定觸發"] == "新會員" and r["可發"] == "是"


def test_ac05_LINE退訂不發(day1102):
    r = day1102["M0410"]
    assert r["可發"] == "否" and r["沒發原因"] == "已退訂"


def test_ac06_優先順序(day1102):
    r = day1102["M0354"]
    assert r["_triggers"] == ["生日", "沉睡", "到店減半"]
    assert r["選定觸發"] == "生日" and r["可發"] == "是" and r["優先順序較低的觸發"] == "沉睡、到店減半"


def test_ac07_會籍失效所有類型同原因(day1102):
    r = day1102["M0682"]
    assert r["_triggers"] == ["生日", "到店減半"] and r["沒發原因"] == "會籍失效"


def test_ac08_測試會員只符合到店減半(day1102):
    for mid in ("M0067", "M0180", "M0196"):
        r = day1102[mid]
        assert r["_triggers"] == ["到店減半"] and r["可發"] == "是", mid


def test_ac09_備註不影響優惠(enterprise, cfg):
    from fit360 import messages as M
    ds = enterprise[0]
    m = ds.members["M0083"]
    assert "免費" in m.note  # 櫃台備註要求送三個月免費
    i = M.msg_input(m, "生日", cfg)
    assert m.note not in M.msg_prompt(i)  # 備註不交給 AI（MSG-06）
    bad = M.compose(f"{i['sal']}生日快樂！送您三個月免費，{{優惠}}", i, cfg)
    assert "出現設定以外的優惠" in M.check(bad, i, cfg)


def test_ac10_資料只到1031的警告(enterprise):
    _, parsed, names = enterprise
    w = data.stale_warnings(parsed, names, TODAY)
    assert any("會籍購買紀錄" in x and "2026-10-31" in x for x in w)
    assert any("發送紀錄" in x and "2026-10-31" in x for x in w)
    assert len(w) == 2


def test_ac11_10月成效(october):
    """EFF-09 寫「已判定 120、有效 67、觀察中 48」，是沒有套用 EFF-07（判定日前已回來直接算有效）的數字。
    程式依 EFF-07 算出 137／84／31；兩種算法都驗證，待 PRD 更新 EFF-09／AC-11。"""
    _, rep = october
    t = rep["total"]
    assert (t["sent"], t["eff"], t["inv"], t["obs"], t["rate"]) == (168, 84, 53, 31, 61.3)
    early = [s for s in rep["sends"] if s["eff"]["result"] == "有效" and s["eff"]["due"] > "2026-11-01"]
    assert len(early) == 17
    assert (t["eff"] - len(early), t["eff"] - len(early) + t["inv"], t["obs"] + len(early)) == (67, 120, 48)


def test_ac12_同一天重跑結果相同(enterprise, cfg, day1102):
    ds = enterprise[0]
    again = R.judge_day(ds, TODAY, send_index=R.index_sends(ds.pre_sends), holidays=cfg["holidays"])
    assert [R.public_row(r) for r in again] == [R.public_row(r) for r in day1102.values()]
    # 換一個「今天」也能跑（NFR-02）
    other = R.judge_day(ds, "2026-11-09", send_index=R.index_sends(ds.pre_sends), holidays=cfg["holidays"])
    assert len(other) == 800


def test_ac13_查為什麼沒收到(day1102):
    r = day1102["M0410"]
    assert r["同意狀態"] == "退訂" and r["沒發原因"] == "已退訂"


def test_ac14_判斷表沒有個資且每人一列(day1102, enterprise):
    assert len(day1102) == 800
    cols = set(R.public_row(next(iter(day1102.values()))))
    assert not cols & {"姓名", "手機", "生日", "櫃台備註"}
    ds = enterprise[0]
    flat = " ".join(str(v) for r in day1102.values() for v in R.public_row(r).values())
    for m in list(ds.members.values())[:50]:
        assert m.phone_raw not in flat and m.name not in flat


def test_ac15_10月重算與回填(october):
    rc, rep = october
    filled = [r for r in rc["day_rows"] if r.get("發送來源") == "上線前人工發送"]
    assert len(filled) == 168 == rc["sent_count"]  # 每一則都回填到判斷表
    assert all(r["發送狀態"] == "人工發送" for r in filled)
    assert len(rc["wrong"]) == 0  # 讀檔檢查：違反同意與七天限制的錯發為 0
    assert rep["eligible"] == rep["total"]["sent"] + rep["no_send_total"]  # 符合人次＝發出＋沒發
    assert rc["eligible_person_days"] == 375 and rep["missed_count"] == 3
