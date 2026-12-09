"""流程測試（第 15 章步驟 1～17）：用 LocalStore，不連外部服務。"""
import os
from pathlib import Path

import pytest

from fit360 import data, rules as R, util as U
from fit360.service import FlowError, System
from fit360.store import LocalStore
from synth import roster, consent


def csv_bytes(rows, header=None):
    header = header or list(rows[0].keys())
    return U.to_csv(header, rows).encode("utf-8")


def synth_files(extra_consent=()):
    ros = [roster("M1", birthday="1990/11/02", name="林美華", gender="女"), roster("M2", birthday="1990/11/02"),
           roster("M3", birthday="1990/11/02"), roster("M4", birthday="1990/11/03")]
    return {
        "會員名冊.csv": csv_bytes(ros),
        "到店紀錄_0801-1101.csv": csv_bytes([{"會員編號": "M1", "打卡時間": "2026-11-01 08:00", "分館": "信義館"}]),
        "會籍購買紀錄_0801-1101.csv": csv_bytes([{"單號": "P1", "會員編號": "M9", "日期": "2026-11-01", "類型": "入會", "方案": "", "原到期日": "", "會籍到期日": "2027-11-01", "堂數": "", "金額": ""}]),
        "私教上課紀錄_0801-1101.csv": csv_bytes([{"會員編號": "M9", "上課日": "2026-11-01", "教練": "A", "剩餘堂數": "5"}]),
        "同意與退訂紀錄.csv": csv_bytes([consent(m, "2025-01-01") for m in ("M1", "M2", "M3", "M4")] + list(extra_consent)),
        "LINE綁定對照表.csv": csv_bytes([{"類型": "會員", "編號": "M1", "姓名": "林美華", "職務或分館": "信義館", "LINE userId": "Uaaa"},
                                      {"類型": "會員", "編號": "M2", "姓名": "王小明", "職務或分館": "信義館", "LINE userId": "Ubbb"}]),
    }


@pytest.fixture
def system(tmp_path):
    pushed = []
    def pusher(uid, text):
        pushed.append((uid, text))
        return (False, "使用者 ID 不存在") if uid == "Ubbb" else (True, "")
    s = System(LocalStore(tmp_path), pusher=pusher)
    s.pushed = pushed
    return s


def test_步驟1到11_上傳確認發送(system):
    up = system.upload(synth_files(), "2026-11-02")
    assert up["snapshot_date"] == "2026-11-02"
    lst = system.daily_list("2026-11-02")
    assert lst["can_send"] == 3 and lst["unbound"] == 1
    assert system.make_drafts("2026-11-02") == 3
    res = system.confirm_and_send("2026-11-02", {"M1": {"action": "確認"}, "M2": {"action": "確認"}, "M3": {"action": "確認"}}, "許靜雯")
    assert res["sent"] == ["M1"] and res["failed"] == ["M2"] and res["unbound"] == ["M3"]
    sends = {s["member_id"]: s for s in system.store.sends()}
    assert sends["M2"]["status"] == "發送失敗（使用者 ID 不存在）"  # FLOW-06
    assert sends["M1"]["confirmer"] == "許靜雯"
    # 同一筆名單只能送出一次（FLOW-06）
    again = system.confirm_and_send("2026-11-02", {"M1": {"action": "確認"}}, "賴冠廷")
    assert again["skipped"] == ["M1"] and len(system.pushed) == 2
    # SEND-05：人工發送標記
    assert system.mark_manual("2026-11-02", ["M3"], "許靜雯") == 1
    assert {s["member_id"]: s["status"] for s in system.store.sends()}["M3"] == "人工發送"


def test_flow02_改字與移除(system):
    system.upload(synth_files(), "2026-11-02")
    system.make_drafts("2026-11-02")
    res = system.confirm_and_send("2026-11-02", {"M1": {"action": "確認", "text": "林小姐生日快樂！送您生日當月免費團課 1 堂，期待見到您！回覆「退訂」可停止接收。"},
                                                 "M2": {"action": "移除", "reason": "櫃台說已口頭退訂"}}, "許靜雯")
    assert res["sent"] == ["M1"] and res["removed"] == ["M2"]
    row = system.why("M1", "2026-11-02")
    assert row["是否人工修改"] == "是" and row["專員動作"] == "修改"
    assert system.why("M2", "2026-11-02")["回填沒發原因"] == "人工移除"
    # 改過的文案自行加碼會被擋
    res = system.confirm_and_send("2026-11-02", {"M3": {"action": "確認", "text": "李先生生日快樂！打五折！回覆「退訂」可停止接收。"}}, "許靜雯")
    assert res["blocked"] and "文案未通過檢查" in res["blocked"][0]["reason"]


def test_flow05_發送前用最新資料檢查(system):
    system.upload(synth_files(), "2026-11-02")
    system.make_drafts("2026-11-02")
    # 中午重新上傳同意紀錄，M1 已退訂
    system.upload({"同意與退訂紀錄.csv": synth_files(extra_consent=[consent("M1", "2026-11-02", "退訂", "櫃台")])["同意與退訂紀錄.csv"]}, "2026-11-02")
    res = system.confirm_and_send("2026-11-02", {"M1": {"action": "確認"}}, "許靜雯")
    assert res["blocked"] == [{"member_id": "M1", "reason": "已退訂"}] and system.pushed == []
    # 判斷段不變，只寫回填段（DATA-12）
    assert system.why("M1", "2026-11-02")["可發"] == "是"
    assert system.why("M1", "2026-11-02")["發送前檢查結果"] == "擋下（已退訂）"


def test_data14_flow04_漏上傳與未確認(system):
    system.upload(synth_files(), "2026-11-02")
    system.make_drafts("2026-11-02")
    up = system.upload({}, "2026-11-04")  # 11/3 沒上傳
    assert up["backfilled"] == ["2026-11-03"]
    assert system.why("M1", "2026-11-02")["回填沒發原因"] == "未確認"
    assert system.why("M4", "2026-11-03")["回填沒發原因"] == "當天未上傳資料"
    assert system.store.get_day_meta("2026-11-03")["note"].startswith("依規則重算")
    with pytest.raises(FlowError):
        system.mark_manual("2026-11-02", ["M3"], "許靜雯")  # SEND-06


def test_con04_系統發送紀錄算進七天限制(system):
    system.upload(synth_files(), "2026-11-02")
    system.make_drafts("2026-11-02")
    system.confirm_and_send("2026-11-02", {"M3": {"action": "確認"}}, "許靜雯")  # 未綁定也算發過（CON-05）
    files = synth_files()
    ros = U.parse_csv(files["會員名冊.csv"].decode("utf-8-sig"))[1]
    for r in ros:
        if r["會員編號"] == "M3":
            r["生日"] = "1990/11/05"
    system.upload({"會員名冊.csv": csv_bytes(ros)}, "2026-11-05")
    assert system.why("M3", "2026-11-05")["沒發原因"] == "七天內已發"


def test_con07_line封鎖通知(system, monkeypatch):
    system.upload(synth_files(), "2026-11-02")
    saved = system.line_events_in([{"uid": "Uaaa", "type": "block", "ts": None}, {"uid": "Uzzz", "type": "block", "ts": None}], "2026-11-02")
    assert saved == [{"member_id": "M1", "date": "2026-11-02", "type": "block", "uid": "Uaaa"}]
    system.upload({}, "2026-11-03")
    files = synth_files()
    # 11/2 封鎖 → 之後判斷為已退訂
    from fit360 import line as L
    body = b'{"events":[{"type":"unfollow","source":{"userId":"Uaaa"},"timestamp":0},{"type":"follow","follow":{"isUnblocked":false},"source":{"userId":"Ubbb"}}]}'
    assert L.parse_events(body) == [{"uid": "Uaaa", "type": "block", "ts": 0}]  # 第一次加好友不算同意（CON-08）
    monkeypatch.setenv("LINE_CHANNEL_SECRET", "s")
    import base64, hashlib, hmac
    sig = base64.b64encode(hmac.new(b"s", body, hashlib.sha256).digest()).decode()
    assert L.verify_signature(body, sig) and not L.verify_signature(body, "x")


def test_data07_欄位對不上不存快照(system):
    files = synth_files()
    files["會員名冊.csv"] = csv_bytes([{"編號": "M1", "名字": "x"}])
    with pytest.raises(data.DataError):
        system.upload(files, "2026-11-02")
    assert system.store.snapshot_dates() == []


# ---------- 企業資料：AC-08、AC-16 ----------
@pytest.fixture
def ent_system(tmp_path):
    path = os.environ.get("FIT360_DATA")
    if not path:
        pytest.skip("沒有設定 FIT360_DATA")
    files = {f.name: f.read_bytes() for f in Path(path).iterdir() if f.is_file()}
    # 3 位測試會員填入測試 userId（SEND-04）
    hdr, recs = U.parse_csv(U.decode(files["LINE綁定對照表.csv"]))
    for r in recs:
        if r["類型"] == "會員":
            r["LINE userId"] = "Utest" + r["編號"]
    files["LINE綁定對照表.csv"] = U.to_csv(hdr, recs).encode("utf-8")
    pushed = []
    s = System(LocalStore(tmp_path), pusher=lambda uid, t: (pushed.append(uid) or True, ""))
    s.pushed = pushed
    s.upload(files, "2026-11-02")
    return s


def test_ac08_只推播3位測試會員其他記未綁定(ent_system):
    s = ent_system
    lst = s.daily_list("2026-11-02")
    assert lst["can_send"] == 29 and lst["unbound"] == 26  # TEST-02
    s.make_drafts("2026-11-02")
    can = [r["會員編號"] for r in lst["rows"] if r["可發"] == "是"]
    res = s.confirm_and_send("2026-11-02", {m: {"action": "確認"} for m in can}, "許靜雯")
    assert sorted(res["sent"]) == ["M0067", "M0180", "M0196"] and len(res["unbound"]) == 26
    assert sorted(s.pushed) == ["UtestM0067", "UtestM0180", "UtestM0196"]


def test_ac16_判斷段不被修改(ent_system):
    s = ent_system
    before = [{k: r[k] for k in R.JUDGE_COLS} for r in s.store.get_judgments("2026-11-02")]
    s.make_drafts("2026-11-02")
    can = [r["會員編號"] for r in before if r["可發"] == "是"]
    s.confirm_and_send("2026-11-02", {m: {"action": "確認"} for m in can}, "許靜雯")
    s.upload({}, "2026-11-20")
    s.backfill_effects("2026-11-20")
    after = [{k: r[k] for k in R.JUDGE_COLS} for r in s.store.get_judgments("2026-11-02")]
    assert before == after
    filled = [r for r in s.store.get_judgments("2026-11-02") if r.get("發送狀態")]
    assert len(filled) == 29 and all(r.get("成效結果") for r in filled)


def test_ac11_15_系統產生10月月報(ent_system):
    rep = ent_system.month_report("2026-10", "2026-11-02")
    assert rep["pre_launch"] and rep["total"]["sent"] == 168
    assert rep["observations"]["passed"]
    assert all("M0" not in o for o in rep["observations"]["obs"])  # RPT-04
