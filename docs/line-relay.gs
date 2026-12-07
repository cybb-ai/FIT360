/**
 * LINE 推播中繼（Google Apps Script）— 技術說明
 * 為什麼需要：GitHub Pages 是靜態網站，瀏覽器不能直接呼叫 LINE Messaging API，
 * 也不能把 Channel access token 放在網頁裡。這個中繼保管 token，只接受帶正確密語的請求。
 *
 * 設定步驟：
 * 1. 到 script.google.com 新增專案，貼上本檔。
 * 2. 專案設定 → 指令碼屬性，新增：
 *      LINE_TOKEN = LINE Developers 後台的 Channel access token（測試官方帳號）
 *      RELAY_SECRET = 自訂一組密語
 * 3. 部署 → 新增部署作業 → 類型「網頁應用程式」，執行身分「我」，存取權「所有人」。
 * 4. 把部署網址與密語填進網站「設定 → LINE 推播中繼」。
 */
function doPost(e) {
  var props = PropertiesService.getScriptProperties();
  var out = function (o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); };
  try {
    var body = JSON.parse(e.postData.contents);
    if (!body.secret || body.secret !== props.getProperty('RELAY_SECRET')) return out({ ok: false, error: '密語錯誤' });
    if (!body.to || !body.text) return out({ ok: false, error: '缺少 to 或 text' });
    var res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + props.getProperty('LINE_TOKEN') },
      payload: JSON.stringify({ to: body.to, messages: [{ type: 'text', text: body.text }] }),
      muteHttpExceptions: true,
    });
    var code = res.getResponseCode();
    if (code === 200) return out({ ok: true });
    // FLOW-06：記錄 LINE 回傳的失敗原因
    var msg = '';
    try { msg = JSON.parse(res.getContentText()).message || ''; } catch (x) {}
    var reason = code === 429 ? '當月額度不足' : code === 401 ? '權杖無效' : code === 400 ? '使用者 ID 不存在或格式錯誤' : code >= 500 ? 'LINE 伺服器錯誤' : 'HTTP ' + code;
    return out({ ok: false, error: reason + (msg ? '：' + msg : '') });
  } catch (err) {
    return out({ ok: false, error: String(err) });
  }
}
