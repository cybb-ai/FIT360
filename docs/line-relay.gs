/**
 * LINE 推播中繼（加進現有的 Google Apps Script 專案）— 技術說明
 *
 * 現有的 doPost 負責接 LINE webhook（回覆「我的ID」「查堂數」、寫入「訊息紀錄」）。
 * 這段程式讓同一個網址也能接「網站的推播請求」：
 *   - LINE webhook 的內容有 events 欄位 → 照舊交給原本的處理函式
 *   - 網站送來的內容是 { action: 'push', secret, to, text } → 檢查密語後推播
 * Channel access token 只存在指令碼屬性 LINE_TOKEN，不會出現在網站上。
 *
 * 設定步驟：
 * 1. 把原本的 function doPost(e) 改名為 function handleLineWebhook_(e)，內容不用改。
 * 2. 把本檔全部貼在專案裡（新增一個 .gs 檔或貼在原檔最後）。
 * 3. 專案設定 → 指令碼屬性，新增 RELAY_SECRET＝自訂一組密語（例如 20 個英數字）。
 * 4. 部署 → 管理部署作業 → 編輯（鉛筆）→ 版本選「新版本」→ 部署。網址維持不變。
 * 5. 在網站「設定 → LINE 推播中繼」填入網址與同一組密語，按「傳一則測試訊息」。
 */
function doPost(e) {
  var body = {};
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) { body = {}; }
  if (body.action === 'push') return relayPush_(body);
  return handleLineWebhook_(e); // LINE webhook：交給原本的處理
}

function relayPush_(body) {
  var props = PropertiesService.getScriptProperties();
  var out = function (o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); };
  if (!props.getProperty('RELAY_SECRET') || body.secret !== props.getProperty('RELAY_SECRET')) return out({ ok: false, error: '密語錯誤' });
  if (!body.to || !body.text) return out({ ok: false, error: '缺少 to 或 text' });
  var res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + props.getProperty('LINE_TOKEN') },
    payload: JSON.stringify({ to: body.to, messages: [{ type: 'text', text: String(body.text).slice(0, 5000) }] }),
    muteHttpExceptions: true,
  });
  var code = res.getResponseCode();
  logPush_(body.to, body.text, code);
  if (code === 200) return out({ ok: true });
  // FLOW-06：記錄 LINE 回傳的失敗原因，不自動重發
  var msg = '';
  try { msg = JSON.parse(res.getContentText()).message || ''; } catch (x) {}
  var reason = code === 429 ? '當月額度不足' : code === 401 ? '權杖無效' : code === 400 ? '使用者 ID 不存在或格式錯誤' : code >= 500 ? 'LINE 伺服器錯誤' : 'HTTP ' + code;
  return out({ ok: false, error: reason + (msg ? '：' + msg : '') });
}

// 推播紀錄寫在試算表「推播紀錄」分頁（沒有就自動建立）；只記 userId，不記姓名手機
function logPush_(to, text, code) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) return;
    var sh = ss.getSheetByName('推播紀錄') || ss.insertSheet('推播紀錄');
    if (sh.getLastRow() === 0) sh.appendRow(['時間', 'LINE userId', '訊息', 'LINE 回應碼']);
    sh.appendRow([new Date(), to, text, code]);
  } catch (err) {}
}
