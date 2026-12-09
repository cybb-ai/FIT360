"""系統流程（PRD v1.0 第 15 章步驟 1～17）。網頁（Cloud Run）與測試都透過這裡操作，不直接碰規則或儲存。

每個方法都標出對應的流程步驟與規則編號。
"""
from __future__ import annotations

from datetime import datetime, timezone, timedelta

from . import config, data, line as LINE, messages as M, rules as R, util as U
from .store import Store

TW = timezone(timedelta(hours=8))


class FlowError(Exception):
    """流程不允許的操作（例如隔天才標記人工發送、重複發送）。"""


class System:
    def __init__(self, store: Store, *, pusher=None, generator=None):
        self.store = store
        self.pusher = pusher            # 測試時替換 LINE 推播
        self.generator = generator      # 測試時替換 AI
        self._cache: dict[str, tuple] = {}

    # ---------- 設定（PERM-05） ----------
    @property
    def cfg(self) -> dict:
        return config.load(self.store.get_settings())

    # ---------- 步驟 1～2：上傳、原始快照（DATA-06、DATA-07、DATA-11） ----------
    def upload(self, files: dict[str, bytes], today: str) -> dict:
        """files：今天上傳的檔案。沒重新上傳的檔案沿用最近一次的版本（DATA-06）。
        欄位對不上時丟 DataError，不存快照、不產生名單（DATA-07 確認點）。"""
        prev = self._latest_snapshot_date(today)
        merged: dict[str, bytes] = {}
        if prev:
            for name, b in self.store.snapshot_files(prev).items():
                merged[R.detect_kind(name) or name] = (name, b)
        for name, b in files.items():
            merged[R.detect_kind(name) or name] = (name, b)
        parsed, names = data.parse_files({n: b for n, b in merged.values()})  # 可能丟 DataError
        for name, b in merged.values():
            self.store.put_snapshot_file(today, name, b)
        self._cache.pop(today, None)
        warnings = data.stale_warnings(parsed, names, today)
        backfilled = self.ensure_day(today)
        return {"snapshot_date": today, "files": sorted(n for n, _ in merged.values()),
                "carried_over": sorted(n for k, (n, _) in merged.items() if n not in files),
                "warnings": warnings, "backfilled": backfilled}

    def _latest_snapshot_date(self, D: str) -> str | None:
        ds = [d for d in self.store.snapshot_dates() if d <= D]
        return ds[-1] if ds else None

    def dataset(self, D: str):
        """判斷日 D 用的快照：D 當天或之前最近一份；D 早於第一份快照（上線前）時用第一份，結果註明「依規則重算」（DATA-11）。"""
        snap = self._latest_snapshot_date(D)
        recomputed = False
        if not snap:
            dates = self.store.snapshot_dates()
            if not dates:
                raise FlowError("還沒有上傳任何資料檔")
            snap, recomputed = dates[0], True
        if snap not in self._cache:
            parsed, names = data.parse_files(self.store.snapshot_files(snap))
            self._cache[snap] = (R.build_dataset(parsed), parsed, names)
        ds, parsed, names = self._cache[snap]
        return snap, ds, recomputed

    # ---------- 七天限制用的發送紀錄（DATA-13、CON-04） ----------
    def all_sends(self, ds: R.Dataset) -> list[dict]:
        sys = self.store.sends()
        sys_dates = {s["date"] for s in sys}
        pre = [s for s in ds.pre_sends if s["date"] not in sys_dates]  # 上線前日期用匯入的發送紀錄（RPT-11）
        return pre + sys

    def _line_events(self) -> list[dict]:
        return self.store.line_events()

    def _opts(self, ds, snap):
        return {"send_index": R.index_sends(self.all_sends(ds)), "line_events": self._line_events(),
                "holidays": self.cfg["holidays"], "snapshot_date": snap}

    # ---------- 步驟 4～6：每日判斷表（DATA-12、DATA-14、FLOW-04） ----------
    def ensure_day(self, D: str) -> list[str]:
        """產生 D 的判斷表（已存在就不動）。之前漏上傳的日期補產生，可發的記「當天未上傳資料」（DATA-14）。"""
        backfilled = []
        done = self.store.judgment_dates()
        if D in done:
            return backfilled
        before = [d for d in done if d < D]
        if before:
            self.close_day(before[-1])  # 前一天沒確認的記「未確認」（FLOW-04）
            d = U.add_days(before[-1], 1)
            while d < D:
                snap, ds, _ = self.dataset(d)
                rows = R.judge_day(ds, d, **self._opts(ds, snap))
                self.store.insert_judgments(d, [R.public_row(r) for r in rows],
                                            {"snapshot_date": snap, "note": "依規則重算（當天未上傳資料，系統補產生）", "closed": True})
                for r in rows:
                    if r["可發"] == "是":
                        self.store.update_fill(d, r["會員編號"], {"回填沒發原因": "當天未上傳資料"})
                backfilled.append(d)
                d = U.add_days(d, 1)
        snap, ds, recomputed = self.dataset(D)
        rows = R.judge_day(ds, D, **self._opts(ds, snap))
        note = f"判斷日 {D}，用 {snap} 快照" + ("（依規則重算）" if recomputed else "")
        self.store.insert_judgments(D, [R.public_row(r) for r in rows],
                                    {"snapshot_date": snap, "note": note, "closed": False,
                                     "created_at": datetime.now(TW).isoformat(timespec="seconds")})
        return backfilled

    def close_day(self, D: str) -> None:
        """FLOW-04：當天沒人按確認的不自動發送，記「未確認」，不補發。"""
        for r in self.store.get_judgments(D):
            if r["可發"] == "是" and not r.get("專員動作") and not r.get("發送狀態") and not r.get("回填沒發原因"):
                self.store.update_fill(D, r["會員編號"], {"專員動作": "未確認", "回填沒發原因": "未確認"})

    # ---------- 步驟 7：名單與文案（16.1、MSG-11、MSG-12） ----------
    def daily_list(self, D: str, branch: str | None = None) -> dict:
        self.ensure_day(D)
        snap, ds, _ = self.dataset(D)
        rows = [r for r in self.store.get_judgments(D) if r["符合的觸發"]]
        if branch:
            rows = [r for r in rows if r["分館"] == branch]
        out = []
        for r in rows:
            m = ds.members.get(r["會員編號"])
            out.append({**r, "姓名": m.name if m else ""})  # 姓名只在確認畫面顯示（DATA-12、16.1）
        can = [r for r in out if r["可發"] == "是"]
        return {"date": D, "meta": self.store.get_day_meta(D), "rows": out, "can_send": len(can),
                "unbound": sum(1 for r in can if r["LINE綁定"] != "是")}

    def make_drafts(self, D: str) -> int:
        """可發的會員產生建議文案，自動檢查優惠、禁用字詞、字數（步驟 7）。已產生的不重做。"""
        self.ensure_day(D)
        snap, ds, _ = self.dataset(D)
        cfg = self.cfg
        n = 0
        for r in self.store.get_judgments(D):
            if r["可發"] != "是" or r.get("AI 原始文案"):
                continue
            i = M.msg_input(ds.members[r["會員編號"]], r["選定觸發"], cfg)
            res = M.produce(i, cfg, generator=self.generator)
            self.store.update_fill(D, r["會員編號"], {
                "AI 原始文案": ("【已改用範本】" if res["used_template"] else "") + res["text"],
                "_草稿": res["text"], "_文案來源": res["engine"] + ("（範本）" if res["used_template"] else ""),
                "_文案檢查": M.check(res["text"], i, cfg)})
            n += 1
        return n

    # ---------- 步驟 8～11：確認、發送前檢查、推播、發送紀錄（FLOW-02～06、SEND） ----------
    def confirm_and_send(self, D: str, decisions: dict[str, dict], user: str) -> dict:
        """decisions：{會員編號: {"action": "確認"|"移除", "text": 改過的文案, "reason": 移除原因}}。
        沒在 decisions 裡的可發會員維持待確認，當天結束記「未確認」（FLOW-04）。"""
        meta = self.store.get_day_meta(D)
        if not meta:
            raise FlowError(f"{D} 還沒有名單")
        if meta.get("closed"):
            raise FlowError(f"{D} 的名單已截止")
        cfg = self.cfg
        rows = {r["會員編號"]: r for r in self.store.get_judgments(D)}
        sent_today = {s["member_id"] for s in self.store.sends() if s["date"] == D}
        snap, ds, _ = self.dataset(D)  # 發送當下已讀入的最新資料（FLOW-05）
        opts = self._opts(ds, snap)
        result = {"sent": [], "unbound": [], "failed": [], "blocked": [], "removed": [], "skipped": []}
        for mid, d in decisions.items():
            r = rows.get(mid)
            if not r or r["可發"] != "是" or mid in sent_today or r.get("專員動作"):
                result["skipped"].append(mid)  # 同一筆名單只能送出一次（FLOW-06）
                continue
            if d.get("action") == "移除":  # PRI-05、CON-06：不算發過
                self.store.update_fill(D, mid, {"專員動作": "移除", "確認者": user, "移除原因": d.get("reason", ""),
                                                "回填沒發原因": "人工移除"})
                result["removed"].append(mid)
                continue
            draft = r.get("_草稿") or ""
            text = (d.get("text") or draft).strip()
            i = M.msg_input(ds.members[mid], r["選定觸發"], cfg)
            issues = M.check(text, i, cfg)
            if issues:  # 改過的文案也要通過檢查
                result["blocked"].append({"member_id": mid, "reason": "文案未通過檢查：" + "、".join(issues)})
                continue
            ok, reason = R.precheck(ds, mid, D, **opts)
            if not ok:
                self.store.update_fill(D, mid, {"專員動作": "確認", "確認者": user, "發送前檢查結果": f"擋下（{reason}）",
                                                "回填沒發原因": "發送前檢查擋下"})
                result["blocked"].append({"member_id": mid, "reason": reason})
                continue
            uid = ds.line.get(mid)
            if not uid:
                status = "未綁定"  # SEND-01、SEND-05
            elif self.pusher:
                good, why = self.pusher(uid, text)
                status = "已發送" if good else f"發送失敗（{why}）"
            elif LINE.enabled():
                good, why = LINE.push(uid, text, retry_key=None)
                status = "已發送" if good else f"發送失敗（{why}）"
            else:
                status = "測試（未實際發送）"
            send = {"date": D, "member_id": mid, "branch": r["分館"], "trigger": r["選定觸發"], "message": text,
                    "status": status, "confirmer": user, "source": "系統發送"}
            self.store.add_send(send)  # 同一個步驟寫入發送紀錄並回填判斷表（DATA-12）
            self.store.update_fill(D, mid, {"專員動作": "確認" if text == draft else "修改", "確認者": user,
                                            "是否人工修改": "是" if text != draft else "否", "發送前檢查結果": "通過",
                                            "發送來源": "系統發送", "實際發送觸發": r["選定觸發"], "發送狀態": status})
            key = "unbound" if status == "未綁定" else "failed" if status.startswith("發送失敗") else "sent"
            result[key].append(mid)
        return result

    def mark_manual(self, D: str, member_ids: list[str], user: str) -> int:
        """SEND-05、SEND-06：未綁定的會員人工傳送後標記「人工發送」，只能在當天名單上標記。"""
        if D != max(self.store.judgment_dates(), default=None):
            raise FlowError("「人工發送」只能在當天名單上標記，隔天產生新名單前截止（SEND-06）")
        n = 0
        for s in self.store.sends():
            if s["date"] == D and s["member_id"] in member_ids and s["status"] == "未綁定":
                self.store.update_send(D, s["member_id"], {"status": "人工發送"})
                self.store.update_fill(D, s["member_id"], {"發送狀態": "人工發送", "人工發送標記者": user})
                n += 1
        return n

    # ---------- 步驟 13：成效回填（EFF） ----------
    def backfill_effects(self, today: str) -> int:
        """每天從最新原始快照讀取到店與購買紀錄，判定成效並回填到發送日那一列。"""
        snap, ds, _ = self.dataset(today)
        n = 0
        for s in self.store.sends():
            if s["date"] >= today:
                continue
            e = R.effect_of(ds, s, today)
            row = next((r for r in self.store.get_judgments(s["date"]) if r["會員編號"] == s["member_id"]), None)
            if row is None or row.get("成效結果") in ("有效", "無效"):
                continue  # 從觀察中改成有效或無效時才更新（DATA-12）
            if row.get("成效結果") != e["result"]:
                self.store.update_fill(s["date"], s["member_id"], {"成效判定日": e["due"], "成效結果": e["result"],
                                                                     "判定依據": e["basis"]})
                n += 1
        return n

    # ---------- 步驟 14、17：月報（RPT） ----------
    def month_report(self, ym: str, as_of: str, branch: str | None = None) -> dict:
        snap, ds, _ = self.dataset(as_of)
        sys = [s for s in self.store.sends() if s["date"].startswith(ym)]
        if sys:
            rows = []
            for d in range(1, U.days_in_month(ym) + 1):
                D = f"{ym}-{d:02d}"
                for r in self.store.get_judgments(D):
                    trig = [t for t in r["符合的觸發"].split("、") if t]
                    if trig or r.get("發送狀態"):
                        rows.append({**r, "_triggers": trig})
            lower = [{"date": r["判斷日"], "branch": r["分館"], "trigger": t} for r in rows
                     if r["可發"] == "是" and r.get("發送狀態") for t in r["_triggers"][1:]]
            rep = R.monthly_report(ds, ym=ym, sends=sys, rows=rows, as_of=as_of, branch=branch, lower=lower,
                                   pre_launch=False, snapshot_date=snap)
        else:  # 上線前月份：判斷段依規則重算，發送依實際發送紀錄（RPT-11）
            rc = R.recompute_month(ds, ym, holidays=self.cfg["holidays"], line_events=self._line_events(), snapshot_date=snap)
            rep = R.monthly_report(ds, ym=ym, sends=R.pre_launch_sends(ds, ym), rows=rc["day_rows"], as_of=as_of,
                                   branch=branch, lower=rc["lower"], wrong=rc["wrong"], missed=rc["missed"],
                                   pre_launch=True, snapshot_date=snap)
        rep["observations"] = M.observations(rep, self.cfg, generator=self.generator)
        return rep

    # ---------- 步驟 15：LINE 封鎖／解除封鎖（CON-07、CON-08） ----------
    def line_events_in(self, events: list[dict], today: str | None = None) -> list[dict]:
        snap, ds, _ = self.dataset(today or datetime.now(TW).date().isoformat())
        by_uid = {uid: mid for mid, uid in ds.line.items()}
        saved = []
        for ev in events:
            mid = by_uid.get(ev["uid"])
            if not mid:
                continue  # 人員或不在對照表的帳號
            date = (datetime.fromtimestamp(ev["ts"] / 1000, TW).date().isoformat() if ev.get("ts") else today)
            rec = {"member_id": mid, "date": date, "type": ev["type"], "uid": ev["uid"]}
            self.store.add_line_event(rec)
            saved.append(rec)
        return saved

    # ---------- 查詢：某會員為什麼沒收到（AC-13、逐字稿 [03:38]） ----------
    def why(self, member_id: str, D: str) -> dict | None:
        return next((r for r in self.store.get_judgments(D) if r["會員編號"] == member_id), None)
