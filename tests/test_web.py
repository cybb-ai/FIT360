"""網頁測試（技術說明）：用合成資料跑一次上傳、名單、文案、發送、月報，不連外部服務。"""
import base64
import importlib
import re

import pytest
from fastapi.testclient import TestClient

from test_flow import synth_files


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("FIT360_LOCAL_STORE", str(tmp_path))
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("LINE_CHANNEL_ACCESS_TOKEN", raising=False)
    import web.app as m
    importlib.reload(m)
    return TestClient(m.app)


def test_流程(client):
    r = client.post("/upload", files=[("files", (n, b)) for n, b in synth_files().items()])
    assert r.status_code == 200 and "快照" in r.text
    r = client.post("/daily/drafts", follow_redirects=True)
    ids = re.findall(r'name="act_(M\d+)" value="確認"', r.text)
    assert ids == ["M1", "M2", "M3"]
    r = client.post("/daily/send", data={"act_M1": "確認", "act_M2": "移除", "reason_M2": "x"}, follow_redirects=True)
    assert "移除 1" in r.text
    assert client.get("/report?ym=2026-11").status_code == 200
    assert client.post("/line/webhook", content=b"{}").status_code == 400  # 沒有簽章


def test_密碼保護(client, monkeypatch):
    monkeypatch.setenv("FIT360_ACCESS_PASSWORD", "pw")
    assert client.get("/").status_code == 401
    ok = base64.b64encode(b"x:pw").decode()
    assert client.get("/", headers={"Authorization": f"Basic {ok}"}).status_code == 200
    assert client.get("/healthz").status_code == 200
