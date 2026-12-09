"""讀入資料檔（步驟 1～2，DATA-06、DATA-07）。技術說明：本機資料夾與 Supabase 快照共用這段。"""
from __future__ import annotations

from pathlib import Path

from . import rules as R
from . import util as U


class DataError(Exception):
    """欄位名稱對不上或缺檔：停止並通知專員，不硬算（DATA-07，確認點）。"""


def parse_files(files: dict[str, bytes]) -> tuple[dict[str, list[dict]], dict[str, str]]:
    """files：{檔名: 內容}。回傳 (parsed, 檔名對照)。"""
    parsed: dict[str, list[dict]] = {}
    names: dict[str, str] = {}
    errors = []
    for name, data in files.items():
        kind = R.detect_kind(name)
        if not kind or kind == "org":
            continue
        header, records = U.parse_csv(U.decode(data))
        missing = R.check_columns(kind, header)
        if missing:
            errors.append(f"{name} 缺少欄位：{'、'.join(missing)}")
            continue
        parsed[kind] = records
        names[kind] = name
    missing_files = [f["label"] for k, f in R.FILES.items() if f["daily"] and k not in parsed]
    if missing_files:
        errors.append("缺少資料檔：" + "、".join(missing_files))
    if errors:
        raise DataError("；".join(errors))
    return parsed, names


def stale_warnings(parsed: dict[str, list[dict]], names: dict[str, str], today: str) -> list[str]:
    """DATA-07 第 2 點：最後日期比昨天舊時畫面警告，不是確認點（AC-10）。"""
    yday = U.add_days(today, -1)
    out = []
    for kind, recs in parsed.items():
        last = R.last_date_of(kind, recs)
        if last and last < yday:
            out.append(f"{names[kind]} 的資料只到 {last}，比昨天（{yday}）舊")
    return out


def load_dir(path: str | Path) -> tuple[R.Dataset, dict, dict]:
    p = Path(path)
    files = {f.name: f.read_bytes() for f in p.iterdir() if f.is_file()}
    parsed, names = parse_files(files)
    return R.build_dataset(parsed), parsed, names
