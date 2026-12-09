# FIT360｜超派健身聚樂館 會員關懷系統

> **重建中（PRD v1.0 TECH-02）**：Python 規則程式＋Supabase＋Google Cloud Run（asia-east1）＋GitHub Actions＋LINE Messaging API＋Gemini 付費方案。
> 新系統在 `fit360/`（規則與流程）、`web/`（Cloud Run 網頁與 LINE 通知接收端）、`supabase/`（資料表）、`tests/`（自動測試）。
> 下方「展示版」是舊的 GitHub Pages 網站，作為移植對照，新系統上線後停用。

## 新系統（Python）

| 部分 | 位置 | 對應 PRD |
|---|---|---|
| 規則程式（判斷表、成效、月報數字） | `fit360/rules.py` | DATA、ELG、CON、TRG、PRI、EFF、RPT |
| 系統流程（上傳、確認發送、人工發送、成效回填、LINE 封鎖） | `fit360/service.py` | 第 15 章步驟 1～17 |
| 文案與月報觀察（Gemini） | `fit360/messages.py` | MSG、RPT-06、RPT-07、RPT-13 |
| 儲存（Supabase／本機） | `fit360/store.py`、`supabase/migrations/` | DATA-11～13、CON-07 |
| 網頁與 LINE webhook | `web/app.py` | 16.1、16.5、CON-07 |

技術說明：

- 本機執行：`pip install -e ".[web,test]"`，再 `uvicorn web.app:app --reload`；沒設定 `SUPABASE_URL` 時資料存在 `.fit360-store/`。
- 測試：`python -m pytest -q`。企業資料不放進公開 repo；設定 `FIT360_DATA=<8 份資料檔資料夾>` 才會跑驗收案例 AC-01～AC-16。
- 與舊網站版比對：同一份企業資料 8/1～12/31 每天的判斷表（800 人 × 31 欄）完全相同（NFR-01）。
- 部署：push 到 main 時 `.github/workflows/deploy-cloudrun.yml` 先跑測試，通過才部署到 Cloud Run；金鑰都在 GitHub Secrets。
- 設計系統：把「超派健身聚樂館_DesignSystem」的 `care-grid.css`、`tokens.resolved.json` 原封不動放進 `web/static/`。

# 展示版（舊 GitHub Pages 網站）

臺北大學 AI 實戰班企業專題。所有公司名、人名、手機、金額皆為虛構。

依 PRD 工作版 v1.0 建置的靜態網站，部署在 GitHub Pages：
https://cybb-ai.github.io/FIT360/

## 功能對照

| 步驟 | 畫面 |
|---|---|
| 1～2 上傳資料、原始快照、欄位與最後日期檢查、漏上傳日期補產生 | ① 上傳資料 |
| 3～6 清理資料、每日判斷表（ELG／CON／TRG／PRI） | ② 每日名單、判斷表查詢 |
| 7 AI 建議文案＋自動檢查（MSG-11、MSG-12） | ② 每日名單 |
| 8 ✋確認點②：確認、修改、移除 | ② 每日名單 |
| 9～12 發送前檢查、LINE 推播／未綁定、發送紀錄、人工發送 | ② 每日名單、發送與沒發紀錄 |
| 15～16 LINE 封鎖／解除封鎖 | LINE 封鎖通知 |
| 13 成效判定 | 成效明細 |
| 14 月報（全館版、分館版、AI 三點觀察＋數字比對） | 月報 |
| 17 上線前月份（10 月）重算、錯發與漏發 | 月報（選 10 月） |

## 使用方式

1. 開啟網站，右上角選「今天」（預設 2026-11-02）與身分。
2. 到「① 上傳資料」上傳 8 份資料檔（或按「載入假資料」看示範）。資料只存在這台電腦的瀏覽器（IndexedDB），不會上傳到伺服器，所以 repo 裡不放任何會員資料。
3. 「② 每日名單」產生文案、確認、發送。
4. 「月報」選 2026-10 看 10 月成效與月報。

## 介面設計

用 [ui-ux-pro-max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) 產生設計系統（查詢「fitness gym membership CRM dashboard」）：App Shell（側欄＋資料表）、Minimalism & Swiss 風格、健身橘＋綠色狀態色、Barlow＋Noto Sans TC 字體、SVG 圖示（不用 emoji）、鍵盤焦點框、44px 觸控目標、支援 375～1440px 與減少動態效果。

## 技術說明

- 純 HTML／CSS／JavaScript，沒有建置步驟。規則程式在 `site/js/rules.js`，每條規則都標 PRD 規則編號。
- AI：在「設定」填入 Gemini API 金鑰即用 Gemini；沒填時用本機示範產生器（非 AI），畫面會標示。
- LINE 推播：靜態網站不能保管 Channel access token，推播經 Google Apps Script 中繼（`docs/line-relay.gs`，可與既有的 LINE webhook 共用同一個網址）。在「設定」填入網址與密語，可先按「傳一則測試訊息」。沒設定時，有綁定的會員記「測試（未實際發送）」。
- LINE 人員選單：專員與店長可在 LINE 官方帳號的選單看今日名單、確認發送、看未綁定待傳、成效與月報。網站按「同步到 LINE」把當天名單寫進 Google 試算表，LINE 上的確認結果會再拉回網站。只連結給人員的 LINE 帳號，會員看不到。設定步驟見 `docs/LINE選單設定步驟.md`。
- 身分切換只供展示；正式版需登入與分館權限（PERM-02、TECH-02）。
- 部署：`.github/workflows/pages.yml`，push 到 main 時自動部署 `site/`。第一次需在 repo Settings → Pages → Source 選「GitHub Actions」。
