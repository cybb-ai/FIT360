/**
 * 超派健身聚樂館｜會員關懷系統 — LINE 中繼與人員選單（Google Apps Script）
 *
 * 用途（技術說明）：
 *   1. 網站推播（action: push）：網站送來文案，這裡用 LINE token 推播。token 只存在這裡。
 *   2. 同步（action: sync / pull）：網站把每日名單、人員、月報數字存到這份試算表；
 *      LINE 上的確認與發送結果，網站再拉回去。試算表是網站與 LINE 共用的資料。
 *   3. 人員選單（postback）：行銷專員、主管、店長在 LINE 上按選單查名單、確認發送、看成效與月報。
 *   4. 封鎖通知（unfollow / follow）：會員封鎖或解除封鎖時記錄下來，網站下次同步會讀到（CON-07、CON-08）。
 *
 * 安裝步驟（只要做一次，詳細圖文見 docs/LINE選單設定步驟.md）：
 *   1. 把原本的 function doPost(e) 改名為 function handleLineWebhook_(e)（內容不用改）。
 *      如果你之前已經貼過 line-relay.gs，先把那一份整個刪掉，再貼這一份。
 *   2. 專案設定 → 指令碼屬性：LINE_TOKEN（已有）、RELAY_SECRET（自訂密語）。
 *   3. 部署 → 管理部署作業 → 編輯 → 新版本 → 部署。
 *   4. 在網站按「同步到 LINE」，人員名單就會寫進試算表。
 *   5. 回到這裡，上方函式選單選 setupStaffMenu，按「執行」，人員的 LINE 就會出現選單。
 *
 * 試算表分頁（自動建立）：每日名單、發送紀錄、人員、會員LINE、LINE封鎖紀錄、月報、設定、推播紀錄
 * 名單與紀錄不存姓名和手機，只存會員編號（推論：LINE 對話可能被轉傳，PAIN-09、RPT-03）。
 */

var SHEETS = {
  list: ['日期', '會員編號', '分館', '符合的觸發', '選定觸發', '可發', '沒發原因', 'LINE綁定', 'LINE userId', '文案', '已改用範本', '專員動作', '確認者', '發送狀態', '更新時間'],
  sends: ['發送日', '會員編號', '分館', '觸發', '訊息', '狀態', '確認者', '來源', '時間'],
  staff: ['編號', '姓名', '職務', '分館', 'LINE userId'],
  members: ['會員編號', 'LINE userId'],
  blocks: ['日期', '會員編號', 'LINE userId', '通知', '時間'],
  report: ['月份', '版本', '內容JSON', '更新時間'],
  config: ['項目', '值'],
};
var NAMES = { list: '每日名單', sends: '發送紀錄', staff: '人員', members: '會員LINE', blocks: 'LINE封鎖紀錄', report: '月報', config: '設定' };

// ================= 入口 =================
function doPost(e) {
  var raw = (e && e.postData && e.postData.contents) || '{}';
  var body = {};
  try { body = JSON.parse(raw); } catch (err) { body = {}; }
  if (body.action) return api_(body);
  if (body.events) {
    var rest = [];
    body.events.forEach(function (ev) {
      try { if (!handleCareEvent_(ev)) rest.push(ev); } catch (err) { console.error(err); rest.push(ev); }
    });
    if (rest.length && typeof handleLineWebhook_ === 'function') {
      var copy = JSON.parse(raw); copy.events = rest;
      return handleLineWebhook_({ postData: { contents: JSON.stringify(copy), type: 'application/json' }, parameter: (e && e.parameter) || {} });
    }
    return json_({ ok: true });
  }
  if (typeof handleLineWebhook_ === 'function') return handleLineWebhook_(e);
  return json_({ ok: true });
}

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k); }
function now_() { return Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd HH:mm:ss'); }
function today_() { return Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd'); }

// ================= 網站 API =================
function api_(body) {
  if (!prop_('RELAY_SECRET') || body.secret !== prop_('RELAY_SECRET')) return json_({ ok: false, error: '密語錯誤' });
  if (body.action === 'push') {
    if (!body.to || !body.text) return json_({ ok: false, error: '缺少 to 或 text' });
    var r = push_(body.to, [{ type: 'text', text: String(body.text).slice(0, 5000) }]);
    return json_(r.ok ? { ok: true } : { ok: false, error: r.error });
  }
  if (body.action === 'sync') return json_(sync_(body));
  if (body.action === 'pull') return json_(pull_(body));
  return json_({ ok: false, error: '不認得的動作' });
}

// 網站 → 試算表
function sync_(b) {
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    if (b.siteUrl) setConfig_('網站網址', b.siteUrl);
    if (b.staff) replaceAll_('staff', b.staff.map(function (s) { return [s.id, s.name, s.role, s.branch || '', s.uid || '']; }));
    if (b.members) replaceAll_('members', b.members.map(function (m) { return [m.id, m.uid]; }));
    if (b.report) {
      var sh = sheet_('report'); var data = sh.getDataRange().getValues();
      for (var i = data.length - 1; i >= 1; i--) if (String(data[i][0]) === b.report.ym) sh.deleteRow(i + 1);
      Object.keys(b.report.versions).forEach(function (v) { sh.appendRow([b.report.ym, v, JSON.stringify(b.report.versions[v]), now_()]); });
    }
    var isNewDay = false;
    if (b.date && b.rows) {
      var sh2 = sheet_('list'); var vals = sh2.getDataRange().getValues();
      // 保留 LINE 上已做的動作與發送結果（不被網站舊資料蓋掉）
      var keep = {};
      for (var j = 1; j < vals.length; j++) if (String(vals[j][0]) === b.date) keep[vals[j][1]] = { action: vals[j][11], by: vals[j][12], status: vals[j][13] };
      isNewDay = Object.keys(keep).length === 0;
      for (var k = vals.length - 1; k >= 1; k--) if (String(vals[k][0]) === b.date) sh2.deleteRow(k + 1);
      var rows = b.rows.map(function (r) {
        var kp = keep[r.id] || {};
        return [b.date, r.id, r.branch, r.triggers, r.selected, r.canSend ? '是' : '否', r.reason || '', r.bound ? '是' : '否', r.uid || '', r.text || '',
          r.usedTemplate ? '是' : '', kp.status ? kp.action : (r.action || kp.action || ''), kp.status ? kp.by : (r.by || kp.by || ''), kp.status || r.status || '', now_()];
      });
      if (rows.length) sh2.getRange(sh2.getLastRow() + 1, 1, rows.length, SHEETS.list.length).setValues(rows);
      if (b.sends) b.sends.forEach(function (s) { addSendIfMissing_(s); });
    }
    if (b.notify && isNewDay && b.rows) notifyStaff_(b.date, b.rows);
    return { ok: true, date: b.date || '' };
  } finally { lock.releaseLock(); }
}

// 試算表 → 網站
function pull_(b) {
  var rows = values_('list').filter(function (r) { return String(r[0]) === b.date; })
    .map(function (r) { return { id: r[1], action: r[11], by: r[12], status: r[13] }; });
  var sends = values_('sends').filter(function (r) { return String(r[0]) === b.date; })
    .map(function (r) { return { date: String(r[0]), id: r[1], branch: r[2], trigger: r[3], text: r[4], status: r[5], by: r[6], source: r[7] }; });
  var blocks = values_('blocks').map(function (r) { return { date: String(r[0]), id: r[1], type: r[3] }; });
  return { ok: true, rows: rows, sends: sends, blocks: blocks };
}

// ================= LINE 事件 =================
// 回傳 true 表示已處理，不再交給原本的 webhook 函式
function handleCareEvent_(ev) {
  var uid = ev.source && ev.source.userId;
  if (ev.type === 'unfollow' || ev.type === 'follow') {
    var mid = memberIdByUid_(uid);
    if (mid) {
      // CON-07：封鎖當作退訂；CON-08：解除封鎖恢復封鎖前狀態（判斷在網站做）
      if (ev.type === 'unfollow' || (ev.follow && ev.follow.isUnblocked)) {
        sheet_('blocks').appendRow([today_(), mid, uid, ev.type === 'unfollow' ? 'block' : 'unblock', now_()]);
      }
    }
    return false; // 仍交給原本的函式（例如歡迎訊息）
  }
  if (ev.type === 'postback' && /^fit360:/.test(ev.postback.data)) {
    var staff = staffByUid_(uid);
    if (!staff) { reply_(ev.replyToken, [text_('這個 LINE 帳號還沒設定為系統人員。請在 LINE綁定對照表的「人員」填入 LINE userId，並在網站按「同步到 LINE」。')]); return true; }
    var p = parseQuery_(ev.postback.data.replace(/^fit360:/, ''));
    var msgs = menuAction_(p, staff);
    reply_(ev.replyToken, msgs);
    return true;
  }
  return false;
}

function menuAction_(p, staff) {
  var isStaff = staff.role === '行銷專員';
  var D = latestDate_();
  switch (p.act) {
    case 'today': {
      if (!D) return [text_('還沒有名單。請專員先在網站上傳資料並同步。')];
      var rows = rowsOf_(D, staff);
      var hit = rows.length, can = rows.filter(isCan_), unb = can.filter(function (r) { return r[7] !== '是'; });
      var done = can.filter(function (r) { return r[13]; }).length;
      var reasons = {};
      rows.filter(function (r) { return r[5] !== '是'; }).forEach(function (r) { reasons[r[6]] = (reasons[r[6]] || 0) + 1; });
      var t = '【' + D + ' 每日名單' + (staff.role === '店長' ? '｜' + staff.branch : '') + '】\n'
        + '符合關懷 ' + hit + ' 人\n今天可發 ' + can.length + ' 人，其中 ' + unb.length + ' 人未綁定、需人工傳送\n'
        + '已處理 ' + done + ' 人、待確認 ' + (can.length - done) + ' 人\n'
        + '沒發：' + (Object.keys(reasons).map(function (k) { return k + ' ' + reasons[k]; }).join('、') || '無');
      return [text_(t, isStaff ? quick_([['看文案並確認', 'fit360:act=review'], ['未綁定待傳', 'fit360:act=unbound']]) : null)];
    }
    case 'review': {
      if (!isStaff) return [text_('只有行銷專員可以確認與發送（PERM-04）。')];
      if (!D) return [text_('還沒有名單。')];
      var pend = rowsOf_(D, staff).filter(function (r) { return isCan_(r) && !r[13] && !closed_(r); });
      if (!pend.length) return [text_(D + ' 沒有待確認的訊息。')];
      // FLOW-02：專員要看過每一則文案才能確認
      var chunks = [], cur = '【' + D + ' 待確認 ' + pend.length + ' 則】';
      pend.forEach(function (r, i) {
        var line = '\n\n' + (i + 1) + '. ' + r[1] + '｜' + r[2] + '｜' + r[4] + (r[7] === '是' ? '' : '（未綁定）') + (r[10] ? '（範本）' : '') + '\n' + r[9];
        if ((cur + line).length > 4800) { chunks.push(cur); cur = ''; }
        cur += line;
      });
      chunks.push(cur);
      var msgs = chunks.slice(0, 4).map(function (c) { return text_(c.trim()); });
      var site = getConfig_('網站網址');
      msgs.push(text_('看完以上 ' + pend.length + ' 則後，按「全部確認並發送」。要修改或移除某一則，請到網站處理。',
        quick_([['全部確認並發送', 'fit360:act=sendall&date=' + D]], site ? [['到網站修改', site + '#daily']] : [])));
      return msgs;
    }
    case 'sendall': {
      if (!isStaff) return [text_('只有行銷專員可以確認與發送（PERM-04）。')];
      return [text_(sendAll_(p.date, staff))];
    }
    case 'unbound': {
      if (!isStaff) return [text_('只有行銷專員可以查看。')];
      if (!D) return [text_('還沒有名單。')];
      var un = rowsOf_(D, staff).filter(function (r) { return isCan_(r) && r[7] !== '是' && !closed_(r); });
      if (!un.length) return [text_('沒有未綁定的會員。')];
      var out = '【未綁定會員 ' + un.length + ' 人，需人工傳送（SEND-05）】\n傳送後請到網站勾選「已人工傳送」（當天截止，SEND-06）。';
      un.forEach(function (r) { out += '\n\n' + r[1] + '｜' + r[2] + '\n' + r[9]; });
      return [text_(out.slice(0, 4900))];
    }
    case 'effect':
    case 'report': {
      var rep = reportFor_(staff);
      if (!rep) return [text_('還沒有月報資料。請專員在網站開啟月報頁並同步。')];
      var v = rep.data;
      var pct = function (x) { return x === null || x === undefined ? '不適用' : x + '%'; };
      var s = '【' + rep.ym + ' 月報｜' + rep.version + '】\n'
        + '發送 ' + v.total.sent + ' 則｜有效 ' + v.total.eff + '｜無效 ' + v.total.inv + '｜觀察中 ' + v.total.obs + '\n成效率 ' + pct(v.total.rate);
      if (p.act === 'report') {
        s += '\n\n各關懷類型：';
        v.byTrigger.forEach(function (t) { s += '\n・' + t.trigger + '：發送 ' + t.sent + '，成效率 ' + pct(t.rate); });
        if (v.noSend && v.noSend.length) { s += '\n\n沒發原因（人次）：'; v.noSend.forEach(function (n) { s += '\n・' + n.reason + ' ' + n.n; }); }
        if (v.obsText && v.obsText.length) { s += '\n\n觀察：'; v.obsText.forEach(function (o, i) { s += '\n' + (i + 1) + '. ' + o; }); }
      } else {
        s += '\n\n依分館：';
        (v.byBranch || []).forEach(function (b) { s += '\n・' + b.branch + '：發送 ' + b.sent + '，成效率 ' + pct(b.rate); });
      }
      var site2 = getConfig_('網站網址');
      if (site2) s += '\n\n完整月報（可下載 PDF）：' + site2 + '#report';
      return [text_(s.slice(0, 4900))];
    }
  }
  return [text_('不認得的選項。')];
}

// 確認並發送（FLOW-03～06、SEND-01～03、CON-04、CON-07）
function sendAll_(D, staff) {
  var lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    var sh = sheet_('list'); var vals = sh.getDataRange().getValues();
    var sendsSoFar = values_('sends');
    var blocked = latestBlockState_();
    var n = { sent: 0, unbound: 0, failed: 0, blocked: 0 };
    for (var i = 1; i < vals.length; i++) {
      var r = vals[i];
      if (String(r[0]) !== D || r[5] !== '是' || r[13] || closed_(r)) continue;
      var id = r[1];
      // FLOW-05：發送前用系統目前的資料再檢查一次
      var reason = '';
      if (blocked[id] === 'block') reason = '已退訂';
      else if (sendsSoFar.some(function (s) { return s[1] === id && !/發送失敗/.test(s[5]) && daysBetween_(String(s[0]), D) >= 1 && daysBetween_(String(s[0]), D) <= 7; })) reason = '七天內已發';
      var status;
      if (reason) { status = '發送前檢查擋下（' + reason + '）'; n.blocked++; }
      else if (r[7] !== '是' || !r[8]) { status = '未綁定'; n.unbound++; }
      else {
        var res = push_(r[8], [{ type: 'text', text: String(r[9]) }]);
        status = res.ok ? '已發送' : '發送失敗（' + res.error + '）';
        res.ok ? n.sent++ : n.failed++;
      }
      sh.getRange(i + 1, 12, 1, 4).setValues([['確認', staff.name || staff.id, status, now_()]]);
      if (!reason) addSendIfMissing_({ date: D, id: id, branch: r[2], trigger: r[4], text: r[9], status: status, by: staff.name || staff.id, source: 'LINE 選單' });
    }
    var total = n.sent + n.unbound + n.failed + n.blocked;
    if (!total) return D + ' 沒有待發送的訊息（可能已經有人送出）。';
    return '【' + D + ' 已送出】\nLINE 推播 ' + n.sent + ' 則\n未綁定（需人工傳送）' + n.unbound + ' 則\n發送失敗 ' + n.failed + ' 則（不自動重發）\n發送前檢查擋下 ' + n.blocked + ' 則\n確認者：' + (staff.name || staff.id);
  } finally { lock.releaseLock(); }
}

function notifyStaff_(D, rows) {
  var can = rows.filter(function (r) { return r.canSend; });
  var unb = can.filter(function (r) { return !r.bound; });
  var msg = text_('【' + D + ' 待確認名單】今天可發 ' + can.length + ' 人，其中 ' + unb.length + ' 人未綁定。請看過文案後確認發送。',
    quick_([['看文案並確認', 'fit360:act=review']]));
  values_('staff').forEach(function (s) { if (s[2] === '行銷專員' && s[4]) push_(s[4], [msg]); });
}

// ================= 選單設定（在編輯器執行一次） =================
function setupStaffMenu() {
  var site = getConfig_('網站網址');
  if (!site) throw new Error('請先在網站按「同步到 LINE」，讓試算表記下網站網址');
  var menu = {
    size: { width: 2500, height: 1686 }, selected: true, name: 'FIT360 人員選單', chatBarText: '關懷系統',
    areas: [
      area_(0, 0, 'postback', '今日名單', 'fit360:act=today'),
      area_(1, 0, 'postback', '確認發送', 'fit360:act=review'),
      area_(2, 0, 'postback', '未綁定待傳', 'fit360:act=unbound'),
      area_(0, 1, 'postback', '成效', 'fit360:act=effect'),
      area_(1, 1, 'postback', '月報', 'fit360:act=report'),
      area_(2, 1, 'uri', '開啟系統', site),
    ],
  };
  var token = prop_('LINE_TOKEN');
  var res = UrlFetchApp.fetch('https://api.line.me/v2/bot/richmenu', { method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + token }, payload: JSON.stringify(menu), muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('建立選單失敗：' + res.getContentText());
  var id = JSON.parse(res.getContentText()).richMenuId;
  var img = UrlFetchApp.fetch(site.replace(/#.*$/, '').replace(/[^/]*$/, '') + 'line/staff-menu.png').getBlob();
  var up = UrlFetchApp.fetch('https://api-data.line.me/v2/bot/richmenu/' + id + '/content', { method: 'post', contentType: 'image/png', headers: { Authorization: 'Bearer ' + token }, payload: img.getBytes(), muteHttpExceptions: true });
  if (up.getResponseCode() !== 200) throw new Error('上傳圖片失敗：' + up.getContentText());
  // 只連到人員的 LINE，會員看不到這個選單
  var linked = [];
  values_('staff').forEach(function (s) {
    if (!s[4]) return;
    var l = UrlFetchApp.fetch('https://api.line.me/v2/bot/user/' + s[4] + '/richmenu/' + id, { method: 'post', headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true });
    if (l.getResponseCode() === 200) linked.push(s[0] + ' ' + s[1]);
  });
  setConfig_('人員選單ID', id);
  console.log('選單已建立：' + id + '，已連結：' + (linked.join('、') || '（沒有人員填了 LINE userId）'));
}

function area_(col, row, type, label, value) {
  var w = Math.floor(2500 / 3), hgt = 843;
  var b = { x: col * w, y: row * hgt, width: col === 2 ? 2500 - 2 * w : w, height: hgt };
  return { bounds: b, action: type === 'uri' ? { type: 'uri', label: label, uri: value } : { type: 'postback', label: label, data: value, displayText: label } };
}

// ================= 小工具 =================
function sheet_(key) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(NAMES[key]);
  if (!sh) { sh = ss.insertSheet(NAMES[key]); sh.getRange(1, 1, 1, SHEETS[key].length).setValues([SHEETS[key]]); sh.setFrozenRows(1); sh.getRange('A:A').setNumberFormat('@'); }
  return sh;
}
function values_(key) { var v = sheet_(key).getDataRange().getValues(); v.shift(); return v; }
function replaceAll_(key, rows) {
  var sh = sheet_(key);
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, SHEETS[key].length).clearContent();
  if (rows.length) sh.getRange(2, 1, rows.length, SHEETS[key].length).setValues(rows);
}
function getConfig_(k) { var r = values_('config').filter(function (x) { return x[0] === k; })[0]; return r ? String(r[1]) : ''; }
function setConfig_(k, v) {
  var sh = sheet_('config'); var vals = sh.getDataRange().getValues();
  for (var i = 1; i < vals.length; i++) if (vals[i][0] === k) { sh.getRange(i + 1, 2).setValue(v); return; }
  sh.appendRow([k, v]);
}
function addSendIfMissing_(s) {
  var exists = values_('sends').some(function (r) { return String(r[0]) === s.date && r[1] === s.id; });
  if (!exists) sheet_('sends').appendRow([s.date, s.id, s.branch, s.trigger, s.text, s.status, s.by, s.source || '系統發送', now_()]);
}
function staffByUid_(uid) {
  var r = values_('staff').filter(function (s) { return s[4] && s[4] === uid; })[0];
  return r ? { id: r[0], name: r[1], role: r[2], branch: r[3] } : null;
}
function memberIdByUid_(uid) { var r = values_('members').filter(function (m) { return m[1] === uid; })[0]; return r ? r[0] : ''; }
function latestDate_() { var d = values_('list').map(function (r) { return String(r[0]); }).sort(); return d.length ? d[d.length - 1] : ''; }
// 店長只看自己分館（PERM-02）
function rowsOf_(D, staff) { return values_('list').filter(function (r) { return String(r[0]) === D && (staff.role !== '店長' || r[2] === staff.branch); }); }
function isCan_(r) { return r[5] === '是'; }
// 人工移除，或當天已結束而記「未確認」的，都不能再發（FLOW-04）
function closed_(r) { return r[11] === '移除' || r[11] === '未確認'; }
function latestBlockState_() { var m = {}; values_('blocks').forEach(function (b) { m[b[1]] = b[3]; }); return m; }
function reportFor_(staff) {
  var rows = values_('report'); if (!rows.length) return null;
  var yms = rows.map(function (r) { return String(r[0]); }).sort(); var ym = yms[yms.length - 1];
  var version = staff.role === '店長' ? staff.branch : '全館'; // RPT-05
  var r = rows.filter(function (x) { return String(x[0]) === ym && x[1] === version; })[0];
  return r ? { ym: ym, version: version, data: JSON.parse(r[2]) } : null;
}
function daysBetween_(a, b) { return Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 86400000); }
function parseQuery_(q) { var o = {}; q.split('&').forEach(function (kv) { var p = kv.split('='); o[p[0]] = decodeURIComponent(p[1] || ''); }); return o; }
function text_(t, quickReply) { var m = { type: 'text', text: t }; if (quickReply) m.quickReply = quickReply; return m; }
function quick_(postbacks, uris) {
  var items = (postbacks || []).map(function (p) { return { type: 'action', action: { type: 'postback', label: p[0], data: p[1], displayText: p[0] } }; });
  (uris || []).forEach(function (u) { items.push({ type: 'action', action: { type: 'uri', label: u[0], uri: u[1] } }); });
  return { items: items };
}
function reply_(token, messages) {
  UrlFetchApp.fetch('https://api.line.me/v2/bot/message/reply', { method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + prop_('LINE_TOKEN') }, payload: JSON.stringify({ replyToken: token, messages: messages.slice(0, 5) }), muteHttpExceptions: true });
}
function push_(to, messages) {
  var res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', { method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + prop_('LINE_TOKEN') }, payload: JSON.stringify({ to: to, messages: messages }), muteHttpExceptions: true });
  var code = res.getResponseCode();
  logPush_(to, messages.map(function (m) { return m.text || ''; }).join('\n'), code);
  if (code === 200) return { ok: true };
  var msg = ''; try { msg = JSON.parse(res.getContentText()).message || ''; } catch (x) {}
  // FLOW-06：失敗原因
  var reason = code === 429 ? '當月額度不足' : code === 401 ? '權杖無效' : code === 400 ? '使用者 ID 不存在或格式錯誤' : code >= 500 ? 'LINE 伺服器錯誤' : 'HTTP ' + code;
  return { ok: false, error: reason + (msg ? '：' + msg : '') };
}

// 推播紀錄：沿用舊版的「推播紀錄」分頁（沒有就自動建立）；只記 userId，不記姓名手機
function logPush_(to, text, code) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) return;
    var sh = ss.getSheetByName('推播紀錄') || ss.insertSheet('推播紀錄');
    if (sh.getLastRow() === 0) sh.appendRow(['時間', 'LINE userId', '訊息', 'LINE 回應碼']);
    sh.appendRow([new Date(), to, text, code]);
  } catch (err) {}
}
