"""Cloud Run 網頁：確認畫面、月報頁、LINE 通知接收端（PRD v1.0 TECH-02）。

技術說明：
- 規則與流程都在 fit360 套件，這裡只負責畫面與表單。
- 「今天」可以指定（第 4 章「今天（基準日）」，預設 FIT360_TODAY 或 2026-11-02）。
- 登入方式 PRD 尚未定案，正式登入（PERM-02、RPT-12）等 PRD 補上後再做。
  在那之前，部署時設 FIT360_ACCESS_PASSWORD，整個網站先用一組密碼保護，避免含姓名的確認畫面公開（技術說明）。
  LINE 通知接收端（/line/webhook）改用 LINE 簽章驗證，不用密碼。
"""
from __future__ import annotations

import base64
import hmac
import os
import secrets
from pathlib import Path

from fastapi import BackgroundTasks, FastAPI, Request, UploadFile
from fastapi.responses import HTMLResponse, PlainTextResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates

from fit360 import data, line as LINE, rules as R, util as U
from fit360.service import FlowError, System
from fit360.store import from_env

HERE = Path(__file__).parent
app = FastAPI(title="超派健身聚樂館 會員關懷系統")
app.mount("/static", StaticFiles(directory=HERE / "static"), name="static")
tpl = Jinja2Templates(directory=HERE / "templates")
SYSTEM = System(from_env())
DEFAULT_TODAY = os.environ.get("FIT360_TODAY", "2026-11-02")
OPEN_PATHS = ("/line/webhook", "/healthz", "/static/")


@app.middleware("http")
async def access_password(request: Request, call_next):
    pw = os.environ.get("FIT360_ACCESS_PASSWORD")
    if pw and not request.url.path.startswith(OPEN_PATHS):
        auth = request.headers.get("authorization", "")
        ok = False
        if auth.startswith("Basic "):
            try:
                _, _, given = base64.b64decode(auth[6:]).decode().partition(":")
                ok = secrets.compare_digest(given, pw)
            except Exception:  # noqa: BLE001
                ok = False
        if not ok:
            return Response("需要密碼", status_code=401, headers={"WWW-Authenticate": 'Basic realm="fit360"'})
    return await call_next(request)


def today_of(request: Request) -> str:
    d = request.query_params.get("d") or request.cookies.get("fit360_today") or DEFAULT_TODAY
    return U.parse_date(d) or DEFAULT_TODAY


def user_of(request: Request) -> str:
    return request.cookies.get("fit360_user") or "行銷專員"


def page(request: Request, name: str, **ctx):
    D = today_of(request)
    resp = tpl.TemplateResponse(request, name, {"D": D, "user": user_of(request), "path": request.url.path,
                                                "has_data": bool(SYSTEM.store.snapshot_dates()), **ctx})
    resp.set_cookie("fit360_today", D)
    return resp


@app.get("/healthz")
def healthz():
    return {"ok": True}


@app.post("/settings/who")
async def set_who(request: Request):
    f = await request.form()
    resp = RedirectResponse(request.headers.get("referer") or "/", status_code=303)
    resp.set_cookie("fit360_today", U.parse_date(f.get("d")) or DEFAULT_TODAY)
    resp.set_cookie("fit360_user", (f.get("user") or "行銷專員")[:20])
    return resp


# ---------- 總覽 ----------
@app.get("/", response_class=HTMLResponse)
def home(request: Request):
    D = today_of(request)
    info = None
    if SYSTEM.store.snapshot_dates():
        lst = SYSTEM.daily_list(D)
        info = {"rows": len(lst["rows"]), "can": lst["can_send"], "unbound": lst["unbound"], "meta": lst["meta"]}
    return page(request, "home.html", info=info, snaps=SYSTEM.store.snapshot_dates()[-5:])


# ---------- 步驟 1～2：上傳 ----------
@app.get("/upload", response_class=HTMLResponse)
def upload_form(request: Request):
    return page(request, "upload.html", result=None, error=None)


@app.post("/upload", response_class=HTMLResponse)
async def upload(request: Request):
    form = await request.form()
    files: dict[str, bytes] = {}
    for f in form.getlist("files"):
        if isinstance(f, UploadFile) or hasattr(f, "filename"):
            if f.filename:
                files[f.filename] = await f.read()
    try:
        result = SYSTEM.upload(files, today_of(request))
        return page(request, "upload.html", result=result, error=None)
    except data.DataError as e:  # DATA-07 確認點：停止並通知專員
        return page(request, "upload.html", result=None, error=str(e))


# ---------- 步驟 7～12：每日名單 ----------
@app.get("/daily", response_class=HTMLResponse)
def daily(request: Request):
    D = today_of(request)
    try:
        lst = SYSTEM.daily_list(D)
    except FlowError as e:
        return page(request, "message.html", title="每日名單", text=str(e))
    sends = {s["member_id"]: s for s in SYSTEM.store.sends() if s["date"] == D}
    return page(request, "daily.html", lst=lst, sends=sends, flash=request.query_params.get("msg"))


@app.post("/daily/drafts")
def drafts(request: Request):
    n = SYSTEM.make_drafts(today_of(request))
    return RedirectResponse(f"/daily?msg=已產生 {n} 則建議文案", status_code=303)


@app.post("/daily/send")
async def send(request: Request):
    form = await request.form()
    decisions = {}
    for key in form.keys():
        if key.startswith("act_") and form[key] in ("確認", "移除"):
            mid = key[4:]
            decisions[mid] = {"action": form[key], "text": form.get(f"text_{mid}", ""), "reason": form.get(f"reason_{mid}", "")}
    try:
        res = SYSTEM.confirm_and_send(today_of(request), decisions, user_of(request))
    except FlowError as e:
        return RedirectResponse(f"/daily?msg={e}", status_code=303)
    msg = (f"已推播 {len(res['sent'])}、未綁定 {len(res['unbound'])}、發送失敗 {len(res['failed'])}、"
           f"擋下 {len(res['blocked'])}、移除 {len(res['removed'])}")
    if res["blocked"]:
        msg += "（" + "；".join(f"{b['member_id']} {b['reason']}" for b in res["blocked"]) + "）"
    return RedirectResponse(f"/daily?msg={msg}", status_code=303)


@app.post("/daily/manual")
async def manual(request: Request):
    form = await request.form()
    ids = form.getlist("manual")
    try:
        n = SYSTEM.mark_manual(today_of(request), list(ids), user_of(request))
        msg = f"已標記人工發送 {n} 位"
    except FlowError as e:
        msg = str(e)
    return RedirectResponse(f"/daily?msg={msg}", status_code=303)


# ---------- 判斷表查詢（AC-13） ----------
@app.get("/judge", response_class=HTMLResponse)
def judge(request: Request):
    q = (request.query_params.get("q") or "").strip().upper()
    qd = U.parse_date(request.query_params.get("qd")) or today_of(request)
    row = SYSTEM.why(q, qd) if q else None
    cols = [c for c in R.JUDGE_COLS + R.FILL_COLS + ["移除原因", "人工發送標記者"]]
    return page(request, "judge.html", q=q, qd=qd, row=row, cols=cols, meta=SYSTEM.store.get_day_meta(qd))


@app.get("/export/judgments.csv")
def export_judgments(request: Request):
    D = U.parse_date(request.query_params.get("qd")) or today_of(request)
    rows = SYSTEM.store.get_judgments(D)
    cols = R.JUDGE_COLS + R.FILL_COLS
    return Response(U.to_csv(cols, rows).encode("utf-8"), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''judgments_{D}.csv"})


# ---------- 成效與月報（EFF、RPT） ----------
@app.get("/report", response_class=HTMLResponse)
def report(request: Request):
    D = today_of(request)
    ym = request.query_params.get("ym") or U.prev_month(U.month_of(D))
    branch = request.query_params.get("branch") or None
    try:
        rep = SYSTEM.month_report(ym, D, branch)
    except FlowError as e:
        return page(request, "message.html", title="月報", text=str(e))
    snap, ds, _ = SYSTEM.dataset(D)
    return page(request, "report.html", rep=rep, ym=ym, branch=branch, branches=ds.branches, triggers=R.TRIGGERS)


@app.get("/effect", response_class=HTMLResponse)
def effect(request: Request):
    D = today_of(request)
    ym = request.query_params.get("ym") or U.prev_month(U.month_of(D))
    rep = SYSTEM.month_report(ym, D)
    return page(request, "effect.html", rep=rep, ym=ym)


# ---------- 步驟 15：LINE 通知接收端（CON-07、CON-08） ----------
def _handle_line(events):
    try:
        SYSTEM.line_events_in(events)
    except FlowError:
        pass


@app.post("/line/webhook")
async def line_webhook(request: Request, bg: BackgroundTasks):
    body = await request.body()
    if not LINE.verify_signature(body, request.headers.get("x-line-signature", "")):
        return PlainTextResponse("bad signature", status_code=400)
    events = LINE.parse_events(body)
    if events:
        bg.add_task(_handle_line, events)  # 先回 200，LINE 要求 2 秒內回應（TECH-02）
    return PlainTextResponse("ok")
