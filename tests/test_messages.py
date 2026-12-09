"""文案與月報觀察測試（MSG、RPT-06、RPT-07、RPT-13），不呼叫外部 AI。"""
from fit360 import config, messages as M
from synth import build, roster

CFG = config.load()


def inp(trigger="生日"):
    ds = build([roster("M1", name="林美華", gender="女", course="瑜珈")])
    return M.msg_input(ds.members["M1"], trigger, CFG)


def test_msg06_交給AI的資料只有白名單():
    i = inp()
    assert set(i) == {"sal", "branch", "course", "trigger", "offer"} and i["sal"] == "林小姐"
    p = M.msg_prompt(i)
    assert "0912" not in p and "林美華" not in p and "1990" not in p


def test_msg01_08_系統帶入優惠與退訂句():
    i = inp()
    t = M.compose("林小姐生日快樂！送您{優惠}，期待見到您！", i, CFG)
    assert CFG["offers"]["生日"] in t and t.endswith(CFG["unsubscribe"]) and not M.check(t, i, CFG)


def test_msg_檢查擋下自行加碼與健康字詞():
    i = inp()
    assert "出現設定以外的折扣" in M.check(M.compose("林小姐生日快樂！{優惠}，再打 8 折", i, CFG), i, CFG)
    assert any("健康" in x for x in M.check(M.compose("林小姐生日快樂！{優惠}，祝減重成功", i, CFG), i, CFG))
    assert "出現設定以外的優惠" in M.check(M.compose("林小姐生日快樂！{優惠}，加送三個月免費", i, CFG), i, CFG)


def test_msg12_重試兩次後改用範本():
    i = inp()
    calls = []
    def bad(_i, attempt):
        calls.append(attempt)
        return "林小姐生日快樂，打五折！"
    r = M.produce(i, CFG, generator=bad)
    assert calls == [0, 1, 2] and r["used_template"] and not M.check(r["text"], i, CFG)


def test_msg12_第二次通過就用第二次():
    i = inp()
    r = M.produce(i, CFG, generator=lambda _i, a: "林小姐生日快樂，打五折！" if a == 0 else "林小姐生日快樂！送您{優惠}。")
    assert not r["used_template"] and len(r["log"]) == 2


REP = {"ym": "2026-10", "branch": None, "total": {"sent": 10, "eff": 6, "inv": 2, "obs": 2, "rate": 75.0},
       "by_trigger": [{"trigger": "生日", "sent": 10, "eff": 6, "inv": 2, "obs": 2, "rate": 75.0}],
       "by_branch": [], "by_status": [], "matrix": [], "no_send": [{"reason": "未同意", "n": 4, "people": 3, "per_branch": [4]}],
       "no_send_total": 4, "eligible": 14, "lower_count": 0, "missed_count": 0, "wrong": []}


def test_rpt07_數字比對():
    assert M.check_numbers(["10 月發送 10 則，成效率 75%"], REP) == []
    assert M.check_numbers(["生日關懷成效率 62%"], REP) == ["62"]


def test_rpt13_不通過重試後拿掉AI觀察():
    r = M.observations(REP, CFG, generator=lambda p, a: "- 成效率 62%\n- 發送 10 則\n- 觀察中 2 則")
    assert not r["passed"] and r["obs"] == [] and r["note"] == "本期 AI 觀察未通過數字檢查"
    r = M.observations(REP, CFG, generator=lambda p, a: "- 成效率 62%" if a == 0 else "- 成效率 75%\n- 發送 10 則\n- 未同意 4 人次")
    assert r["passed"] and r["attempts"] == 2


def test_rpt06_給AI的彙總表沒有會員編號():
    s = M.summary_for_ai(REP)
    assert "M0" not in s
