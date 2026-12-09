"""測試設定（技術說明）。

企業資料（8 份匯出檔）不放進公開 repo。設定環境變數 FIT360_DATA 指向資料夾才會跑驗收案例 AC-01～AC-16；
沒有設定時（例如 GitHub Actions）只跑不含會員資料的合成資料測試。
"""
import os
import pytest

from fit360 import config, data, rules as R

TODAY = "2026-11-02"


@pytest.fixture(scope="session")
def cfg():
    return config.load()


@pytest.fixture(scope="session")
def enterprise():
    path = os.environ.get("FIT360_DATA")
    if not path or not os.path.isdir(path):
        pytest.skip("沒有設定 FIT360_DATA（企業資料不放進公開 repo）")
    ds, parsed, names = data.load_dir(path)
    return ds, parsed, names


@pytest.fixture(scope="session")
def day1102(enterprise, cfg):
    ds = enterprise[0]
    rows = R.judge_day(ds, TODAY, send_index=R.index_sends(ds.pre_sends), holidays=cfg["holidays"])
    return {r["會員編號"]: r for r in rows}


@pytest.fixture(scope="session")
def october(enterprise, cfg):
    ds = enterprise[0]
    rc = R.recompute_month(ds, "2026-10", holidays=cfg["holidays"])
    rep = R.monthly_report(ds, ym="2026-10", sends=R.pre_launch_sends(ds, "2026-10"), rows=rc["day_rows"],
                           as_of=TODAY, lower=rc["lower"], wrong=rc["wrong"], missed=rc["missed"], pre_launch=True)
    return rc, rep
