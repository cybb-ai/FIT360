"""文案（MSG）與月報觀察（RPT-06、RPT-07、RPT-13）。

AI（Gemini 付費方案，TECH-02）只產生文字；優惠由系統帶入（MSG-01），數字由程式計算（PRD 0.2）。
沒有設定 GEMINI_API_KEY 時改用「本機示範產生器」（非 AI），結果會標示。由 site/js/ai.js 移植。
"""
from __future__ import annotations

import json
import os
import re
import urllib.request

from . import rules as R

# ---------- 交給 AI 的資料（MSG-06、MSG-11）：只有姓氏稱謂、分館、偏好課程、觸發代碼、優惠 ----------


def salutation(m: R.Member) -> str:
    return m.name[:1] + ("小姐" if m.gender == "F" else "先生" if m.gender == "M" else "會員")


def msg_input(m: R.Member, trigger: str, cfg: dict) -> dict:
    return {"sal": salutation(m), "branch": m.branch, "course": m.course, "trigger": trigger,
            "offer": cfg["offers"][trigger]}


def gemini(prompt: str, cfg: dict, temperature: float = 0.8) -> str:
    key = os.environ.get("GEMINI_API_KEY", "")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{cfg['gemini_model']}:generateContent"
    body = json.dumps({"contents": [{"parts": [{"text": prompt}]}],
                       "generationConfig": {"temperature": temperature}}).encode()
    req = urllib.request.Request(url, data=body, method="POST",
                                 headers={"Content-Type": "application/json", "x-goog-api-key": key})
    with urllib.request.urlopen(req, timeout=30) as res:
        j = json.load(res)
    parts = (j.get("candidates") or [{}])[0].get("content", {}).get("parts", [])
    return "".join(p.get("text", "") for p in parts).strip()


def ai_enabled() -> bool:
    return bool(os.environ.get("GEMINI_API_KEY"))


def msg_prompt(i: dict) -> str:
    return "\n".join([
        "你是健身房行銷文案助理。請用繁體中文寫一則 LINE 關懷訊息的「問候與邀請」。",
        f"稱謂：{i['sal']}", f"分館：{i['branch']}", f"偏好課程：{i['course'] or '（無）'}",
        f"關懷類型：{i['trigger']}",
        "規則：",
        f"1. 開頭必須是「{i['sal']}」。",
        "2. 在適當位置放入「{優惠}」這個佔位字一次，不要自己寫任何優惠、折扣、期限或日期。",
        "3. 可以提到分館與偏好課程；不要說「您常上的」，改說「分館的某某課」。",
        "4. 不可提到健康、病史、體重、減重、瘦身、療效等字詞，也不可提到其他人。",
        "5. 不要寫退訂句，系統會自動加上。全文（含優惠）80 字以內，親切自然，像寫給本人。",
        "只輸出訊息本身，不要加引號或說明。",
    ])


LOCAL = {
    "生日": ["{稱謂}生日快樂！{分館}祝您新的一歲活力滿滿，送您{優惠}，期待在{課程}課看到您！",
           "{稱謂}，今天是您的生日！{分館}準備了{優惠}，歡迎來上喜歡的{課程}課慶祝一下！"],
    "會籍到期": ["{稱謂}您好，您在{分館}的會籍再兩週就到期了，現在{優惠}，{課程}課的位子幫您留著喔！",
             "{稱謂}，提醒您{分館}會籍兩週後到期，{優惠}，一起繼續運動吧！"],
    "新會員": ["{稱謂}歡迎加入{分館}！第一週還習慣嗎？送您{優惠}，{課程}課有問題隨時問我們。",
            "{稱謂}您好，加入{分館}一週了，送您{優惠}，期待在{課程}課見到您！"],
    "私教剩2堂": ["{稱謂}您好，您的私教課剩最後 2 堂了，現在{優惠}，教練會繼續陪您練習！",
              "{稱謂}，私教課只剩 2 堂囉！{分館}現在{優惠}，歡迎和教練預約下一階段。"],
    "沉睡": ["{稱謂}好久不見！{分館}的{課程}課一直等您回來，{優惠}，有空回來動一動哦！",
           "{稱謂}最近比較忙嗎？{分館}想念您，{優惠}，歡迎回來上{課程}課！"],
    "到店減半": ["{稱謂}最近比較少在{分館}看到您，送您{優惠}，{課程}課等您回來！",
             "{稱謂}您好，{分館}的{課程}課還有位子喔，送您{優惠}，有空來動一動！"],
}


def _fill(t: str, i: dict) -> str:
    return t.replace("{稱謂}", i["sal"]).replace("{分館}", i["branch"]).replace("{課程}", i["course"] or "團體")


def local_draft(i: dict, attempt: int) -> str:
    arr = LOCAL.get(i["trigger"], LOCAL["沉睡"])
    return _fill(arr[attempt % len(arr)], i)


def compose(body: str, i: dict, cfg: dict) -> str:
    """系統帶入優惠（MSG-01）與結尾退訂句（MSG-08）。"""
    t = re.sub(r'^["「『]|["」』]$', "", (body or "").strip())
    t = t.replace("{優惠}", i["offer"], 1)
    if not t.endswith(cfg["unsubscribe"]):
        t = t.rstrip() + cfg["unsubscribe"]
    return t


def check(text: str, i: dict, cfg: dict) -> list[str]:
    """MSG-10／MSG-11 自動檢查：優惠、禁用字詞、字數、開頭、退訂句。"""
    issues = []
    if "{優惠}" in text:
        issues.append("優惠佔位字未帶入")
    if i["offer"] not in text:
        issues.append("優惠與設定不一致")
    rest = "".join(text.split(i["offer"]))
    if any(o != i["offer"] and o in rest for o in cfg["offers"].values()):
        issues.append("出現其他類型的優惠")
    if re.search(r"(\d+|[一二三四五六七八九十兩]+)\s*折", rest):
        issues.append("出現設定以外的折扣")
    # MSG-04、AC-09：「免費三個月」「三個月免費」都擋（網站版只擋前者，這裡補上後者）
    if re.search(r"免費.{0,6}(個月|天)", rest) or re.search(r"(個月|天|週|周).{0,4}免費", rest):
        issues.append("出現設定以外的優惠")
    hw = [w for w in cfg["health_words"] if w and w in text]
    if hw:
        issues.append("含健康／體重相關字詞：" + "、".join(hw))
    if len(text) > cfg["max_length"]:
        issues.append(f"超過 {cfg['max_length']} 字（{len(text)} 字）")
    if not text.startswith(i["sal"]):
        issues.append(f"開頭不是「{i['sal']}」")
    if not text.endswith(cfg["unsubscribe"]):
        issues.append("結尾缺少退訂句")
    return issues


def template(i: dict, cfg: dict) -> str:
    return compose(_fill(cfg["templates"][i["trigger"]], i), i, cfg)


def produce(i: dict, cfg: dict, generator=None) -> dict:
    """MSG-12：不通過時重新產生最多 2 次，仍不通過改用範本。generator 供測試替換。"""
    use_ai = generator is None and ai_enabled()
    engine = "Gemini" if use_ai else ("測試產生器" if generator else "本機示範產生器")
    log = []
    for attempt in range(3):
        try:
            if generator:
                body = generator(i, attempt)
            elif use_ai:
                body = gemini(msg_prompt(i), cfg)
            else:
                body = local_draft(i, attempt)
        except Exception as e:  # noqa: BLE001  AI 呼叫失敗也要能交付（改用範本）
            log.append({"attempt": attempt, "text": "", "issues": [f"AI 呼叫失敗：{e}"]})
            continue
        text = compose(body, i, cfg)
        issues = check(text, i, cfg)
        log.append({"attempt": attempt, "text": text, "issues": issues})
        if not issues:
            return {"text": text, "log": log, "used_template": False, "engine": engine}
    return {"text": template(i, cfg), "log": log, "used_template": True, "engine": engine}


# ---------- 月報觀察（RPT-06）：只拿不含個資的彙總表 ----------
def _pct(r):
    return "不適用" if r is None else f"{r}%"


def summary_for_ai(rep: dict) -> str:
    t = rep["total"]
    lines = [f"月份：{rep['ym']}；範圍：{rep['branch'] or '全館'}",
             f"整體：發送 {t['sent']} 則，有效 {t['eff']}，無效 {t['inv']}，觀察中 {t['obs']}，成效率 {_pct(t['rate'])}"]
    for r in rep["by_trigger"]:
        lines.append(f"{r['trigger']}：發送 {r['sent']}，有效 {r['eff']}，無效 {r['inv']}，觀察中 {r['obs']}，成效率 {_pct(r['rate'])}")
    if not rep["branch"]:
        for r in rep["by_branch"]:
            lines.append(f"{r['branch']}：發送 {r['sent']}，有效 {r['eff']}，成效率 {_pct(r['rate'])}")
    for r in rep["no_send"]:
        lines.append(f"沒發原因 {r['reason']}：{r['n']} 人次")
    return "\n".join(lines)


def local_observations(rep: dict) -> list[str]:
    decided = sorted([r for r in rep["by_trigger"] if r["rate"] is not None], key=lambda r: -r["rate"])
    t = rep["total"]
    o = [f"本月共發送 {t['sent']} 則，已看得出結果的成效率為 {_pct(t['rate'])}，另有 {t['obs']} 則仍在觀察中。"]
    if len(decided) >= 2:
        o.append(f"「{decided[0]['trigger']}」成效率最高（{decided[0]['rate']}%），「{decided[-1]['trigger']}」最低（{decided[-1]['rate']}%），可檢討後者的時機與優惠。")
    else:
        o.append("本月已判定的類型不足兩種，暫不比較各類型成效。")
    top = max(rep["no_send"], key=lambda r: r["n"], default=None)
    o.append(f"沒發原因以「{top['reason']}」最多（{top['n']} 人次），可評估是否需要與會員重新確認行銷同意。" if top else "本月沒有沒發紀錄。")
    return o


def check_numbers(obs: list[str], rep: dict) -> list[str]:
    """RPT-07：觀察裡的數字都要出現在彙總表上。回傳不在表上的數字。"""
    allowed: set[str] = set()

    def add(v):
        if v is not None and v != "":
            allowed.add(str(v))
            if isinstance(v, float) and v.is_integer():
                allowed.add(str(int(v)))

    def add_agg(a):
        for k in ("sent", "eff", "inv", "obs", "rate"):
            add(a[k])
    add_agg(rep["total"])
    for x in rep["by_trigger"] + rep["by_branch"] + rep["by_status"]:
        add_agg(x)
    for m in rep["matrix"]:
        for c in m["cells"]:
            add_agg(c)
    for r in rep["no_send"]:
        add(r["n"]); add(r["people"])
        for v in r["per_branch"]:
            add(v)
    for v in (rep["no_send_total"], rep["eligible"], rep["lower_count"], rep["missed_count"], len(rep["wrong"])):
        add(v)
    ym = rep["ym"]
    add(int(ym[5:])); add(ym[5:]); add(ym[:4]); add(14)  # 月份、年份、14 天不算
    bad = []
    for o in obs:
        for n in re.findall(r"\d+(?:\.\d+)?", o.replace("私教剩2堂", "")):
            if n not in allowed and str(float(n)) not in allowed and (not float(n).is_integer() or str(int(float(n))) not in allowed):
                bad.append(n)
    return bad


def observations(rep: dict, cfg: dict, generator=None) -> dict:
    """RPT-13【假設】A：數字比對不通過時重新產生最多 2 次；仍不通過就不放 AI 觀察，月報照常交付。"""
    if generator is None and not ai_enabled():
        obs = local_observations(rep)
        return {"obs": obs, "engine": "本機示範產生器", "passed": not check_numbers(obs, rep), "attempts": 1}
    prompt = ("你是健身房行銷分析助理。以下是程式算好的月報彙總表（不含個資）。請用繁體中文寫三點觀察，"
              "每點一行、以「- 」開頭。觀察中出現的每個數字都必須和表上完全一樣，不要自己計算新數字或百分比。\n\n"
              + summary_for_ai(rep))
    for attempt in range(3):
        try:
            text = generator(prompt, attempt) if generator else gemini(prompt, cfg, temperature=0.4)
        except Exception:  # noqa: BLE001
            continue
        obs = [re.sub(r"^\s*[-•\d.、]+\s*", "", s).strip() for s in text.split("\n")]
        obs = [s for s in obs if s][:3]
        if obs and not check_numbers(obs, rep):
            return {"obs": obs, "engine": "Gemini" if not generator else "測試產生器", "passed": True, "attempts": attempt + 1}
    return {"obs": [], "engine": "Gemini" if not generator else "測試產生器", "passed": False, "attempts": 3,
            "note": "本期 AI 觀察未通過數字檢查"}
