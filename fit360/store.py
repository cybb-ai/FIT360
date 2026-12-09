"""儲存層（技術說明）：同一組介面，兩種實作。

- SupabaseStore：正式環境。原始快照存 Supabase Storage，判斷表、發送紀錄、LINE 封鎖紀錄、設定存 Postgres（TECH-02）。
  資料不在任何一台個人電腦上，專員不在時其他有權限的人也能操作（NFR-04、逐字稿 [08:38]）。
- LocalStore：本機開發與自動測試用，存在一個資料夾裡。

規則對照：
- 原始快照只存不改（DATA-11）：每天一個資料夾，過去日期的快照不再寫入。
- 判斷表判斷段產生後不改（DATA-12）：insert_judgments 只在當天還沒有判斷表時寫入；之後只能 update_fill 改回填段。
- 發送紀錄由系統獨立保存（DATA-13）。
"""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Protocol


class Store(Protocol):
    def put_snapshot_file(self, date: str, name: str, data: bytes) -> None: ...
    def snapshot_dates(self) -> list[str]: ...
    def snapshot_files(self, date: str) -> dict[str, bytes]: ...
    def judgment_dates(self) -> list[str]: ...
    def get_judgments(self, date: str) -> list[dict]: ...
    def insert_judgments(self, date: str, rows: list[dict], meta: dict) -> bool: ...
    def get_day_meta(self, date: str) -> dict | None: ...
    def update_fill(self, date: str, member_id: str, patch: dict) -> None: ...
    def add_send(self, rec: dict) -> None: ...
    def update_send(self, date: str, member_id: str, patch: dict) -> None: ...
    def sends(self) -> list[dict]: ...
    def add_line_event(self, ev: dict) -> None: ...
    def line_events(self) -> list[dict]: ...
    def get_settings(self) -> dict: ...
    def save_settings(self, s: dict) -> None: ...


# 判斷表一列存成：{"judge": 判斷段, "fill": 回填段}
JUDGE_KEY, FILL_KEY = "judge", "fill"


class LocalStore:
    def __init__(self, root: str | Path):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)

    # ---- 快照（DATA-11） ----
    def _snap(self, date):
        return self.root / "snapshots" / date

    def put_snapshot_file(self, date, name, data):
        d = self._snap(date)
        d.mkdir(parents=True, exist_ok=True)
        (d / name).write_bytes(data)

    def snapshot_dates(self):
        p = self.root / "snapshots"
        return sorted(x.name for x in p.iterdir()) if p.exists() else []

    def snapshot_files(self, date):
        d = self._snap(date)
        return {f.name: f.read_bytes() for f in sorted(d.iterdir())} if d.exists() else {}

    # ---- 每日判斷表（DATA-12） ----
    def _jfile(self, date):
        return self.root / "judgments" / f"{date}.json"

    def _jload(self, date):
        f = self._jfile(date)
        return json.loads(f.read_text("utf-8")) if f.exists() else None

    def _jsave(self, date, obj):
        f = self._jfile(date)
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(json.dumps(obj, ensure_ascii=False), "utf-8")

    def judgment_dates(self):
        p = self.root / "judgments"
        return sorted(x.stem for x in p.glob("*.json")) if p.exists() else []

    def get_judgments(self, date):
        o = self._jload(date)
        return [{**r[JUDGE_KEY], **r[FILL_KEY]} for r in o["rows"]] if o else []

    def get_day_meta(self, date):
        o = self._jload(date)
        return o["meta"] if o else None

    def insert_judgments(self, date, rows, meta):
        if self._jfile(date).exists():
            return False  # 判斷段產生後不改
        self._jsave(date, {"meta": meta, "rows": [{JUDGE_KEY: r, FILL_KEY: {}} for r in rows]})
        return True

    def update_fill(self, date, member_id, patch):
        o = self._jload(date)
        for r in o["rows"]:
            if r[JUDGE_KEY]["會員編號"] == member_id:
                r[FILL_KEY].update(patch)
                break
        self._jsave(date, o)

    # ---- 發送紀錄（DATA-13） ----
    def _list(self, name):
        f = self.root / f"{name}.json"
        return json.loads(f.read_text("utf-8")) if f.exists() else []

    def _save_list(self, name, items):
        (self.root / f"{name}.json").write_text(json.dumps(items, ensure_ascii=False), "utf-8")

    def add_send(self, rec):
        self._save_list("sends", self._list("sends") + [rec])

    def update_send(self, date, member_id, patch):
        items = self._list("sends")
        for s in items:
            if s["date"] == date and s["member_id"] == member_id:
                s.update(patch)
        self._save_list("sends", items)

    def sends(self):
        return self._list("sends")

    # ---- LINE 封鎖／解除封鎖（CON-07、CON-08） ----
    def add_line_event(self, ev):
        self._save_list("line_events", self._list("line_events") + [ev])

    def line_events(self):
        return self._list("line_events")

    # ---- 設定（PERM-05） ----
    def get_settings(self):
        f = self.root / "settings.json"
        return json.loads(f.read_text("utf-8")) if f.exists() else {}

    def save_settings(self, s):
        (self.root / "settings.json").write_text(json.dumps(s, ensure_ascii=False), "utf-8")


class SupabaseStore:
    """Supabase：Postgres（PostgREST）＋ Storage。資料表見 supabase/migrations。只在伺服器端用 secret key。"""

    BUCKET = "snapshots"

    def __init__(self, url: str | None = None, key: str | None = None):
        import httpx
        self.url = (url or os.environ["SUPABASE_URL"]).rstrip("/")
        key = key or os.environ["SUPABASE_SECRET_KEY"]
        self.h = {"apikey": key, "Authorization": f"Bearer {key}"}
        self.c = httpx.Client(timeout=60)

    def _rest(self, method, table, *, params=None, json_body=None, prefer=None):
        h = dict(self.h)
        if prefer:
            h["Prefer"] = prefer
        r = self.c.request(method, f"{self.url}/rest/v1/{table}", params=params, json=json_body, headers=h)
        r.raise_for_status()
        return r.json() if r.content else None

    def _all(self, table, params):
        out, start = [], 0
        while True:
            h = {**self.h, "Range": f"{start}-{start + 999}"}
            r = self.c.get(f"{self.url}/rest/v1/{table}", params=params, headers=h)
            r.raise_for_status()
            page = r.json()
            out += page
            if len(page) < 1000:
                return out
            start += 1000

    # ---- 快照 ----
    def put_snapshot_file(self, date, name, data):
        from urllib.parse import quote
        path = f"{date}/{quote(name)}"
        r = self.c.post(f"{self.url}/storage/v1/object/{self.BUCKET}/{path}", content=data,
                        headers={**self.h, "Content-Type": "application/octet-stream", "x-upsert": "true"})
        r.raise_for_status()
        self._rest("POST", "snapshot_files", json_body={"snapshot_date": date, "file_name": name, "size": len(data)},
                   prefer="resolution=merge-duplicates")

    def snapshot_dates(self):
        rows = self._all("snapshot_files", {"select": "snapshot_date"})
        return sorted({r["snapshot_date"] for r in rows})

    def snapshot_files(self, date):
        from urllib.parse import quote
        rows = self._all("snapshot_files", {"select": "file_name", "snapshot_date": f"eq.{date}"})
        out = {}
        for r in sorted(rows, key=lambda r: r["file_name"]):
            g = self.c.get(f"{self.url}/storage/v1/object/{self.BUCKET}/{date}/{quote(r['file_name'])}", headers=self.h)
            g.raise_for_status()
            out[r["file_name"]] = g.content
        return out

    # ---- 判斷表 ----
    def judgment_dates(self):
        return sorted(r["judge_date"] for r in self._all("judgment_days", {"select": "judge_date"}))

    def get_judgments(self, date):
        rows = self._all("judgments", {"select": "judge,fill", "judge_date": f"eq.{date}", "order": "row_no"})
        return [{**r["judge"], **(r["fill"] or {})} for r in rows]

    def get_day_meta(self, date):
        r = self._rest("GET", "judgment_days", params={"select": "meta", "judge_date": f"eq.{date}"})
        return r[0]["meta"] if r else None

    def insert_judgments(self, date, rows, meta):
        if self.get_day_meta(date) is not None:
            return False
        self._rest("POST", "judgment_days", json_body={"judge_date": date, "meta": meta})
        body = [{"judge_date": date, "member_id": r["會員編號"], "branch": r["分館"], "row_no": i, "judge": r, "fill": {}}
                for i, r in enumerate(rows)]
        for i in range(0, len(body), 500):
            self._rest("POST", "judgments", json_body=body[i:i + 500])
        return True

    def update_fill(self, date, member_id, patch):
        # 回填段只由程式寫入（DATA-12）；用資料庫函式合併 jsonb，判斷段沒有更新權限
        self._rest("POST", "rpc/merge_fill", json_body={"p_date": date, "p_member": member_id, "p_patch": patch})

    # ---- 發送紀錄 ----
    def add_send(self, rec):
        self._rest("POST", "send_log", json_body=_send_to_db(rec))

    def update_send(self, date, member_id, patch):
        self._rest("PATCH", "send_log", params={"send_date": f"eq.{date}", "member_id": f"eq.{member_id}"},
                   json_body=_send_to_db(patch))

    def sends(self):
        return [_send_from_db(r) for r in self._all("send_log", {"select": "*", "order": "id"})]

    # ---- LINE ----
    def add_line_event(self, ev):
        self._rest("POST", "line_events", json_body={"member_id": ev["member_id"], "event_date": ev["date"],
                                                     "type": ev["type"], "line_user_id": ev.get("uid", "")})

    def line_events(self):
        return [{"member_id": r["member_id"], "date": r["event_date"], "type": r["type"], "uid": r["line_user_id"]}
                for r in self._all("line_events", {"select": "*", "order": "id"})]

    # ---- 設定 ----
    def get_settings(self):
        r = self._rest("GET", "settings", params={"select": "value", "key": "eq.config"})
        return r[0]["value"] if r else {}

    def save_settings(self, s):
        self._rest("POST", "settings", json_body={"key": "config", "value": s}, prefer="resolution=merge-duplicates")


_SEND_MAP = {"date": "send_date", "member_id": "member_id", "branch": "branch", "trigger": "trigger",
             "message": "message", "status": "status", "confirmer": "confirmer", "source": "source",
             "fail_reason": "fail_reason"}


def _send_to_db(rec):
    return {_SEND_MAP[k]: v for k, v in rec.items() if k in _SEND_MAP}


def _send_from_db(r):
    inv = {v: k for k, v in _SEND_MAP.items()}
    return {inv[k]: v for k, v in r.items() if k in inv}


def from_env() -> Store:
    if os.environ.get("SUPABASE_URL") and os.environ.get("SUPABASE_SECRET_KEY"):
        return SupabaseStore()
    return LocalStore(os.environ.get("FIT360_LOCAL_STORE", ".fit360-store"))
