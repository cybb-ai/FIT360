"""LINE OA Messaging API：推播（SEND-01、FLOW-06）與封鎖通知（CON-07、CON-08）。

Channel access token 與 channel secret 只放在 Cloud Run 環境變數（GitHub Secrets 帶入），不放在網頁或 repo（技術說明）。
沒有設定 token 時，推播改成模擬，狀態記「測試（未實際發送）」（TEST-01）。
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import urllib.error
import urllib.request

PUSH_URL = "https://api.line.me/v2/bot/message/push"

# FLOW-06：LINE 回傳的失敗原因，記在發送紀錄「狀態」
_FAIL = {400: "使用者 ID 不存在", 401: "系統設定錯誤（權杖無效）", 403: "系統設定錯誤（權限不足）",
         429: "當月額度不足"}


def enabled() -> bool:
    return bool(os.environ.get("LINE_CHANNEL_ACCESS_TOKEN"))


def push(user_id: str, text: str, *, retry_key: str | None = None) -> tuple[bool, str]:
    """回傳 (成功, 失敗原因)。不自動重發（FLOW-06）；retry_key 讓 LINE 擋掉重複送出。"""
    token = os.environ.get("LINE_CHANNEL_ACCESS_TOKEN", "")
    body = json.dumps({"to": user_id, "messages": [{"type": "text", "text": text}]}).encode()
    headers = {"Content-Type": "application/json", "Authorization": f"Bearer {token}"}
    if retry_key:
        headers["X-Line-Retry-Key"] = retry_key
    req = urllib.request.Request(PUSH_URL, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=15):
            return True, ""
    except urllib.error.HTTPError as e:
        detail = ""
        try:
            detail = json.loads(e.read() or b"{}").get("message", "")
        except Exception:  # noqa: BLE001
            pass
        if e.code == 429 and "monthly" not in detail.lower():
            return False, "LINE 伺服器忙碌"
        return False, _FAIL.get(e.code, "LINE 伺服器錯誤") if e.code < 500 else "LINE 伺服器錯誤"
    except Exception:  # noqa: BLE001
        return False, "LINE 伺服器錯誤"


def verify_signature(body: bytes, signature: str) -> bool:
    secret = os.environ.get("LINE_CHANNEL_SECRET", "").encode()
    if not secret:
        return False
    mac = base64.b64encode(hmac.new(secret, body, hashlib.sha256).digest()).decode()
    return hmac.compare_digest(mac, signature or "")


def parse_events(body: bytes) -> list[dict]:
    """把 webhook 轉成 {uid, type: block|unblock}。第一次加好友不算同意（CON-08），所以不回傳。"""
    out = []
    for ev in json.loads(body or b"{}").get("events", []):
        uid = (ev.get("source") or {}).get("userId", "")
        ts = ev.get("timestamp")
        if ev.get("type") == "unfollow":
            out.append({"uid": uid, "type": "block", "ts": ts})
        elif ev.get("type") == "follow" and (ev.get("follow") or {}).get("isUnblocked"):
            out.append({"uid": uid, "type": "unblock", "ts": ts})
    return out
