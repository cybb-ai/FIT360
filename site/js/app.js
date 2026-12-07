// 畫面與流程控制：依 PRD 第 15 章步驟 1～17 串起來。
'use strict';

const App = (() => {
  const S = {
    D: localStorage.getItem('fit360-today') || '2026-11-02', // 題目設定的「今天」
    role: localStorage.getItem('fit360-role') || 'staff',
    roleBranch: localStorage.getItem('fit360-role-branch') || '',
    snapshot: null,   // { date, files: {kind: {name, text}} }
    parsed: null, ds: null, warnings: [], colErrors: [], isFake: false,
    day: null, sends: [], lineEvents: [], lineSynced: {},
  };
  const $ = sel => document.querySelector(sel);
  const h = U.h;
  const ROLE_NAMES = { staff: '行銷專員', manager: '行銷主管', shop: '店長' };

  // ---------- 初始化 ----------
  async function init() {
    S.sends = (await U.idbGet('sends')) || [];
    S.lineEvents = (await U.idbGet('lineEvents')) || [];
    S.lineSynced = (await U.idbGet('lineSynced')) || {};
    await loadSnapshotFor(S.D);
    window.addEventListener('hashchange', render);
    document.addEventListener('click', onClick);
    document.addEventListener('change', onChange);
    render();
  }

  // DATA-11：找判斷日（含）以前最近的一份快照
  async function loadSnapshotFor(D) {
    const keys = (await U.idbKeys()).filter(k => String(k).startsWith('snap:')).map(k => k.slice(5)).filter(d => d <= D).sort();
    S.snapshot = keys.length ? await U.idbGet('snap:' + keys[keys.length - 1]) : null;
    S.ds = null; S.parsed = null; S.day = null; S.warnings = []; S.colErrors = [];
    if (S.snapshot) buildFromSnapshot();
    if (S.ds && !S.colErrors.length) S.day = await U.idbGet('day:' + D) || null;
  }

  function buildFromSnapshot() {
    const parsed = {};
    S.colErrors = [];
    for (const [kind, f] of Object.entries(S.snapshot.files)) {
      if (kind === 'org') { parsed.org = f.data; continue; }
      parsed[kind] = U.parseCSV(f.text);
      const miss = R.checkColumns(kind, parsed[kind].header);
      if (miss.length) S.colErrors.push({ kind, name: f.name, miss });
    }
    const missingFiles = Object.entries(R.FILES).filter(([k, f]) => f.daily && !parsed[k]).map(([k, f]) => f.label);
    if (missingFiles.length) S.colErrors.push({ kind: 'missing', name: '缺少檔案', miss: missingFiles });
    S.parsed = parsed;
    S.isFake = Object.values(S.snapshot.files).some(f => /假資料/.test(f.name));
    if (S.colErrors.length) { S.ds = null; return; }
    S.ds = R.buildDataset(parsed);
    // DATA-07：最後日期比昨天舊時只警告
    const yday = U.addDays(S.D, -1);
    S.warnings = [];
    for (const [kind, f] of Object.entries(S.snapshot.files)) {
      if (kind === 'org' || kind === 'line' || !parsed[kind]) continue;
      const last = R.lastDateOf(kind, parsed[kind]);
      if (last && last < yday) S.warnings.push(`${f.name} 的資料只到 ${last}，比昨天（${yday}）舊`);
    }
  }

  function judgeOpts(D) {
    return { sendIndex: R.indexSends(allSends()), lineEvents: S.lineEvents, holidays: Store.config().holidays, snapshotDate: S.snapshot ? S.snapshot.date : D };
  }

  // 七天限制用的發送紀錄：上線前檔案（沒有系統紀錄的日期）＋系統發送紀錄（DATA-13）
  function allSends() {
    const sysDates = new Set(S.sends.map(s => s.date));
    const pre = S.ds ? S.ds.preSends.filter(s => !sysDates.has(s.date)) : [];
    return [...pre, ...S.sends];
  }

  // ---------- 步驟 2～6：產生（或讀取已凍結的）每日判斷表 ----------
  async function ensureDay() {
    if (!S.ds) return null;
    if (S.day) return S.day;
    // DATA-14：漏上傳的日期補產生判斷表，可發的記「當天未上傳資料」
    const dayKeys = (await U.idbKeys()).filter(k => String(k).startsWith('day:')).map(k => k.slice(4)).filter(d => d < S.D).sort();
    if (dayKeys.length) {
      const last = dayKeys[dayKeys.length - 1];
      for (let d = U.addDays(last, 1); d < S.D; d = U.addDays(d, 1)) {
        const rows = R.judgeDay(S.ds, d, judgeOpts(d)).map(r => r.可發 === '是' ? { ...r, 回填沒發原因: '當天未上傳資料' } : r);
        await U.idbSet('day:' + d, { D: d, judgments: rows, backfilled: true, note: '依規則重算（系統補產生）', drafts: {}, actions: {}, results: {}, manual: {}, closed: true });
      }
    }
    const judgments = R.judgeDay(S.ds, S.D, judgeOpts(S.D));
    S.day = { D: S.D, snapshotDate: S.snapshot.date, createdAt: new Date().toISOString(), judgments, drafts: {}, actions: {}, results: {}, manual: {}, cp1: {}, closed: false };
    await saveDay();
    return S.day;
  }
  async function saveDay() { await U.idbSet('day:' + S.day.D, S.day); scheduleSync(); }

  // ---------- 名單資料（確認畫面才帶入姓名，DATA-12） ----------
  function sal(m) { return m.name.slice(0, 1) + (m.gender === 'F' ? '小姐' : m.gender === 'M' ? '先生' : '會員'); }
  function msgInput(row) {
    const m = S.ds.members.get(row.會員編號);
    return { sal: sal(m), branch: m.branch, course: m.course, trigger: row.選定觸發, offer: Store.config().offers[row.選定觸發] };
  }

  // ---------- 畫面 ----------
  const PAGES = [
    ['home', '總覽', 'home', ''], ['upload', '上傳資料', 'upload', '每日作業'], ['daily', '每日名單與發送', 'list', '每日作業'],
    ['records', '發送與沒發紀錄', 'send', '每日作業'], ['line', 'LINE 封鎖通知', 'userx', '每日作業'],
    ['judge', '判斷表查詢', 'search', '查詢與報表'], ['effect', '成效明細', 'trend', '查詢與報表'], ['report', '月報', 'report', '查詢與報表'],
    ['settings', '設定', 'sliders', '系統'],
  ];
  const ALLOWED = { staff: PAGES.map(p => p[0]), manager: ['home', 'report', 'effect', 'judge', 'records', 'settings'], shop: ['home', 'report'] };

  function page() { const p = (location.hash || '#home').slice(1); return ALLOWED[S.role].includes(p) ? p : 'home'; }

  function render() {
    const p = page();
    let lastGroup = null;
    $('#nav').innerHTML = PAGES.filter(([k]) => ALLOWED[S.role].includes(k)).map(([k, t, icon, group]) => {
      const head = group !== lastGroup && group ? `<div class="nav-group">${group}</div>` : '';
      lastGroup = group;
      return `${head}<a href="#${k}" class="${k === p ? 'on' : ''}" ${k === p ? 'aria-current="page"' : ''}><svg class="ic" aria-hidden="true"><use href="#i-${icon}"/></svg><span>${t}</span></a>`;
    }).join('');
    const cur = PAGES.find(x => x[0] === p);
    $('#pageTitle').textContent = cur ? cur[1] : '';
    document.body.classList.remove('nav-open');
    $('#today').value = S.D;
    $('#role').value = S.role;
    const bsel = $('#roleBranch');
    const branches = S.ds ? S.ds.branches : [];
    bsel.innerHTML = branches.map(b => `<option ${b === S.roleBranch ? 'selected' : ''}>${h(b)}</option>`).join('');
    bsel.style.display = S.role === 'shop' ? '' : 'none';
    if (S.role === 'shop' && branches.length && !branches.includes(S.roleBranch)) { S.roleBranch = branches[0]; localStorage.setItem('fit360-role-branch', S.roleBranch); }
    $('#fakeBadge').style.display = S.isFake ? '' : 'none';
    $('#roleBranchWrap').style.display = S.role === 'shop' ? '' : 'none';
    const fn = { home: pHome, upload: pUpload, daily: pDaily, records: pRecords, judge: pJudge, effect: pEffect, report: pReport, line: pLine, settings: pSettings }[p];
    Promise.resolve(fn()).then(html => { $('#main').innerHTML = html; afterRender(p); });
    $('#roleName').textContent = roleLabel();
  }
  function afterRender(p) {
    // 寬表格在小螢幕可以左右捲動，不讓整頁水平捲動
    document.querySelectorAll('#main table.t:not(.list):not(.kv)').forEach(t => {
      if (t.parentElement.classList.contains('tablewrap')) return;
      const w = document.createElement('div'); w.className = 'tablewrap'; t.replaceWith(w); w.appendChild(t);
    });
    if (p === 'report') renderObservations();
    if (p === 'daily' && S.day) pullLine().then(ch => { if (ch) render(); }).catch(e => alertBox('LINE 同步失敗：' + e.message));
  }

  function needData() {
    if (S.colErrors.length) return `<div class="card warn"><b><svg class="ic" aria-hidden="true"><use href="#i-hand"/></svg>確認點① 資料異常：欄位或檔案對不上，系統已停止，不硬算（DATA-07）。</b>請到 <a href="#upload">① 上傳資料</a> 重新上傳正確的檔案。</div>`;
    if (!S.ds) return `<div class="card">尚未上傳 ${h(S.D)}（含）以前的資料。請先到 <a href="#upload">① 上傳資料</a>。</div>`;
    return '';
  }

  // ===== 總覽 =====
  function pHome() {
    return `
    <section class="card">
      <h2>超派健身聚樂館｜會員關懷系統</h2>
      <p>依 PRD v1.0 建置。資料由行銷專員每天上傳 → 系統依規則產生每日判斷表與名單 → AI 只寫建議文案 → 專員確認後才發送（LINE 推播或人工傳送）→ 寫入發送紀錄並回填判斷表。</p>
      <p class="muted">所有公司名、人名、手機、金額皆為虛構（題目「專案背景」）。上傳的資料只在這台電腦的瀏覽器裡計算與保存，不會上傳到任何伺服器。</p>
      <div class="grid3">
        <div class="stat"><div class="k">今天（基準日）</div><div class="v">${h(U.withWd(S.D))}</div></div>
        <div class="stat"><div class="k">使用中的快照</div><div class="v">${S.snapshot ? h(S.snapshot.date) : '尚未上傳'}</div></div>
        <div class="stat"><div class="k">目前身分</div><div class="v">${ROLE_NAMES[S.role]}${S.role === 'shop' ? '（' + h(S.roleBranch) + '）' : ''}</div></div>
      </div>
    </section>
    <section class="card">
      <h3>作業步驟與畫面對照</h3>
      <table class="t">
        <tr><th>步驟</th><th>內容</th><th>人工介入</th><th>畫面</th></tr>
        <tr><td>1～2</td><td>專員上傳資料檔，存成原始快照，檢查欄位與最後日期；漏上傳日期補產生判斷表</td><td><span class="tag mn">人工操作</span> <span class="tag cp"><svg class="ic" aria-hidden="true"><use href="#i-hand"/></svg>確認點①</span></td><td><a href="#upload">① 上傳資料</a></td></tr>
        <tr><td>3～6</td><td>清理資料、產生每日判斷表（會籍、同意、七天限制）、標出觸發、選定觸發與沒發原因</td><td><span class="tag cp"><svg class="ic" aria-hidden="true"><use href="#i-hand"/></svg>確認點①</span>（資料異常、同日多筆）</td><td><a href="#daily">② 每日名單</a>、<a href="#judge">判斷表查詢</a></td></tr>
        <tr><td>7</td><td>列出名單；AI 為可發會員寫建議文案並自動檢查（最多重新產生 2 次，再改用範本）</td><td>否</td><td><a href="#daily">② 每日名單</a></td></tr>
        <tr><td>8</td><td>專員看完整名單與每一則文案：確認、修改、移除</td><td><span class="tag cp"><svg class="ic" aria-hidden="true"><use href="#i-hand"/></svg>確認點②</span></td><td><a href="#daily">② 每日名單</a></td></tr>
        <tr><td>9～11</td><td>發送前用最新資料重新檢查；LINE 推播或記「未綁定」；寫入發送紀錄並回填判斷表</td><td>否</td><td><a href="#daily">② 每日名單</a>、<a href="#records">發送紀錄</a></td></tr>
        <tr><td>12</td><td>未綁定會員人工傳送後勾選「人工發送」（隔天新名單產生前截止）</td><td><span class="tag mn">人工操作</span></td><td><a href="#daily">② 每日名單</a></td></tr>
        <tr><td>15～16</td><td>LINE 封鎖／解除封鎖通知；專員到會員系統登錄</td><td><span class="tag mn">人工操作</span></td><td><a href="#line">LINE 封鎖通知</a></td></tr>
        <tr><td>13</td><td>判定成效（有效／無效／觀察中）並回填</td><td>否</td><td><a href="#effect">成效明細</a></td></tr>
        <tr><td>14</td><td>月報：程式算數字，AI 寫三點觀察，比對數字後直接交付（不設確認點）</td><td>否</td><td><a href="#report">月報</a></td></tr>
        <tr><td>17</td><td>上線前月份（10 月）重算：判斷段依規則重算，回填實際發送，標出錯發與漏發</td><td>否</td><td><a href="#report">月報</a>（選 10 月）</td></tr>
      </table>
    </section>`;
  }

  // ===== ① 上傳資料（步驟 1～2） =====
  function pUpload() {
    const snapFiles = S.snapshot ? Object.entries(S.snapshot.files) : [];
    return `
    <section class="card">
      <h2>① 上傳資料（步驟 1～2｜DATA-06、DATA-07、DATA-11、DATA-14）</h2>
      <p>每天從會員系統匯出並上傳 5 份資料檔：會員名冊、到店紀錄、會籍購買紀錄、私教上課紀錄、同意與退訂紀錄。分館與人員、LINE 綁定對照表有變動才上傳；上線前月份的發送紀錄（例如 發送紀錄_1001-1031.csv）上傳一次即可。沒重新上傳的檔案沿用最近一次版本。</p>
      <p><input type="file" id="files" multiple accept=".csv,.xlsx"> <button data-act="upload" class="primary">存成 ${h(S.D)} 的原始快照</button></p>
      <p class="muted">檔名需包含：會員名冊、到店紀錄、會籍購買、私教上課、同意與退訂、發送紀錄、LINE綁定、分館與人員。支援 UTF-8 與 Big5 編碼。</p>
      <p><button data-act="fake">載入假資料（示範用，TEST-01）</button> <span class="muted">假資料的結果不可當作必交產出。</span></p>
    </section>
    ${S.colErrors.length ? `<section class="card warn"><h3><svg class="ic" aria-hidden="true"><use href="#i-hand"/></svg>確認點① 資料異常：欄位名稱對不上，系統停止，不硬算</h3><ul>${S.colErrors.map(e => `<li>${h(e.name)}：缺少 ${e.miss.map(h).join('、')}</li>`).join('')}</ul><p>請專員確認檔案後重新上傳，流程才會繼續。</p></section>` : ''}
    ${S.warnings.length ? `<section class="card caution"><h3><svg class="ic" aria-hidden="true"><use href="#i-alert"/></svg>畫面警告（不是確認點，流程繼續；名單仍要經過確認點②才會發送）</h3><ul>${S.warnings.map(w => `<li>${h(w)}</li>`).join('')}</ul></section>` : ''}
    <section class="card">
      <h3>目前使用的快照：${S.snapshot ? h(S.snapshot.date) : '（無）'}</h3>
      ${snapFiles.length ? `<table class="t"><tr><th>種類</th><th>檔名</th><th>筆數</th><th>最後日期</th><th>上傳於</th></tr>${snapFiles.map(([k, f]) => {
        const p = S.parsed && S.parsed[k];
        const last = p && k !== 'org' ? R.lastDateOf(k, p) : '';
        return `<tr><td>${h(R.FILES[k].label)}</td><td>${h(f.name)}</td><td>${p && p.records ? p.records.length : (f.data ? '—' : '')}</td><td>${h(last || '')}</td><td>${h(f.uploadedFor || '')}</td></tr>`;
      }).join('')}</table>` : '<p class="muted">尚未上傳。</p>'}
      <p><button data-act="clearAll" class="danger">清除這台電腦上的所有資料</button></p>
    </section>`;
  }

  async function doUpload(fileList, fake) {
    const prev = S.snapshot ? JSON.parse(JSON.stringify(S.snapshot.files)) : {};
    const files = { ...prev };
    const unknown = [];
    for (const f of fileList) {
      const kind = R.detectKind(f.name);
      if (!kind) { unknown.push(f.name); continue; }
      if (kind === 'org') {
        if (/\.xlsx$/i.test(f.name) && window.XLSX) {
          const wb = XLSX.read(await f.arrayBuffer(), { type: 'array' });
          const data = {};
          wb.SheetNames.forEach(n => { data[n] = XLSX.utils.sheet_to_json(wb.Sheets[n], { defval: '' }); });
          files.org = { name: f.name, data, uploadedFor: S.D };
        } else unknown.push(f.name + '（需要 .xlsx）');
        continue;
      }
      const text = fake ? f.text : U.decode(await f.arrayBuffer());
      files[kind] = { name: f.name, text, uploadedFor: S.D };
    }
    if (fake) for (const k of Object.keys(files)) if (!/假資料/.test(files[k].name)) delete files[k];
    if (!fake) for (const k of Object.keys(files)) if (/假資料/.test(files[k].name) && !fileList.some(f => f.name === files[k].name)) delete files[k];
    S.snapshot = { date: S.D, files, savedAt: new Date().toISOString() };
    await U.idbSet('snap:' + S.D, S.snapshot);
    // 換了資料：當天尚未有專員動作時，判斷表重新產生；已有動作則保留（判斷段不改，DATA-12）
    const day = await U.idbGet('day:' + S.D);
    if (day && !Object.keys(day.actions || {}).length && !Object.keys(day.results || {}).length) await U.idbSet('day:' + S.D, undefined);
    await loadSnapshotFor(S.D);
    if (unknown.length) alertBox('已略過不需要的檔案：' + unknown.join('、') + '（其他資料一律用 .csv）');
    render();
  }

  // ===== ② 每日名單與發送（步驟 3～12） =====
  async function pDaily() {
    const nd = needData(); if (nd) return nd;
    const day = await ensureDay();
    const cfg = Store.config();
    const rows = day.judgments.filter(r => r._triggers.length);
    const can = rows.filter(r => r.可發 === '是');
    const unbound = can.filter(r => r.LINE綁定 !== '是');
    const abnormal = day.judgments.filter(r => r.資料異常 !== '否');
    const paused = day.judgments.filter(r => r._paused);
    const sent = Object.keys(day.results).length > 0;
    const pending = can.filter(r => !day.drafts[r.會員編號]).length;
    const isStaff = S.role === 'staff';
    const statusOf = id => day.results[id];
    return `
    ${day.backfilled ? '' : ''}
    ${S.warnings.length ? `<div class="card caution"><svg class="ic" aria-hidden="true"><use href="#i-alert"/></svg>${S.warnings.map(h).join('；')}（畫面警告，不是確認點）</div>` : ''}
    <section class="card">
      <h2>② 每日名單（${h(U.withWd(S.D))}）</h2>
      <div class="grid4">
        <div class="stat"><div class="k">至少符合一種關懷</div><div class="v">${rows.length} 人</div><div class="k">其中 ${rows.filter(r => r._triggers.length > 1).length} 人符合兩種以上</div></div>
        <div class="stat big"><div class="k">今天可發</div><div class="v">${can.length} 人</div><div class="k">其中 ${unbound.length} 人未綁定、需要人工傳送</div></div>
        <div class="stat"><div class="k">沒發</div><div class="v">${rows.length - can.length} 人</div><div class="k">${countReasons(rows.filter(r => r.可發 !== '是'))}</div></div>
        <div class="stat"><div class="k">判斷表</div><div class="v">${day.judgments.length} 列</div><div class="k">快照 ${h(day.snapshotDate)}，判斷段產生後不改</div></div>
      </div>
      <p class="muted">文案引擎：${AI.enabled() ? 'Gemini（' + h(cfg.geminiModel) + '）' : '本機示範產生器（非 AI；到「設定」填入 Gemini API 金鑰即可改用 AI）'}。LINE 推播：${cfg.lineRelayUrl ? '已設定推播中繼' : '未設定推播中繼，有綁定的會員會記「測試（未實際發送）」'}。</p>
    </section>
    ${abnormal.length || paused.length ? `<section class="card warn"><h3><svg class="ic" aria-hidden="true"><use href="#i-hand"/></svg>確認點① 資料異常：專員確認處理後，流程才繼續</h3>
      <p class="muted">這些會員今天不發，列入隔離清單（DATA-07、CON-03）。處理完成後如何接回流程，PRD 未寫（見待確認清單）。隔離清單可顯示原始值（DATA-10）。</p>
      <table class="t"><tr><th>會員編號</th><th>分館</th><th>問題</th><th>專員已處理</th></tr>
      ${abnormal.map(r => `<tr><td>${h(r.會員編號)}</td><td>${h(r.分館)}</td><td>${h(r.資料異常.replace(/^是：/, ''))}</td><td><input type="checkbox" data-cp1="${h(r.會員編號)}" ${day.cp1[r.會員編號] ? 'checked' : ''} ${isStaff ? '' : 'disabled'}></td></tr>`).join('')}
      ${paused.map(r => `<tr><td>${h(r.會員編號)}</td><td>${h(r.分館)}</td><td>同一天有多筆同意或退訂，暫停發送（CON-03【待訪談】）</td><td><input type="checkbox" data-cp1="${h(r.會員編號)}" ${day.cp1[r.會員編號] ? 'checked' : ''} ${isStaff ? '' : 'disabled'}></td></tr>`).join('')}
      </table></section>` : ''}
    <section class="card">
      <div class="bar">
        <h3><svg class="ic" aria-hidden="true"><use href="#i-hand"/></svg>確認點② 每日發送前：看完整名單與每一則文案，按確認才發（任一位專員皆可）</h3>
        <div>
          ${isStaff && !sent && !day.closed ? `<button data-act="gen" ${pending ? '' : 'disabled'}>產生建議文案（${pending} 則待產生）</button>
          <button data-act="confirmAll" ${pending ? 'disabled' : ''}>全部標記確認</button>
          <button data-act="send" class="primary" ${pending ? 'disabled' : ''}>送出：發送已確認的訊息</button>
          <button data-act="closeDay">結束今天（沒確認的記「未確認」）</button>` : ''}
          <button data-act="dlList">下載名單 CSV</button>
          ${relayOn() && isStaff ? '<button data-act="syncLine">同步到 LINE</button>' : ''}
        </div>
      </div>
      ${!isStaff ? '<p class="muted">只有行銷專員可以確認與發送（PERM-04）。</p>' : ''}
      ${relayOn() ? `<p class="muted" id="syncInfo">${S.lastSync ? '已同步到 LINE：' + S.lastSync.toLocaleTimeString() : '名單會自動同步到 LINE 人員選單；LINE 上確認發送的結果會自動帶回這裡。'}</p>` : ''}
      ${day.closed && !sent ? '<p class="warnText">今天已結束，沒有人確認的名單不自動發送、不補發（FLOW-04）。</p>' : ''}
      <table class="t list">
        <tr><th>會員</th><th>符合的關懷</th><th>選定</th><th>可發／原因</th><th style="width:40%">文案與自動檢查</th><th>專員動作／發送結果</th></tr>
        ${rows.map(r => rowHtml(r, day, isStaff, sent)).join('')}
      </table>
    </section>`;
  }

  function countReasons(rows) {
    const m = {};
    rows.forEach(r => { m[r.沒發原因] = (m[r.沒發原因] || 0) + 1; });
    return Object.entries(m).map(([k, v]) => `${h(k)} ${v}`).join('、') || '—';
  }

  function rowHtml(r, day, isStaff, sent) {
    const id = r.會員編號;
    const m = S.ds.members.get(id);
    const d = day.drafts[id];
    const a = day.actions[id];
    const res = day.results[id];
    const lower = r.優先順序較低的觸發 ? `<div class="muted">優先順序較低：${h(r.優先順序較低的觸發)}</div>` : '';
    const flags = r.過期但仍到店 === '是' ? '<div class="tag cp">過期但仍到店</div>' : '';
    let msg = '', act = '';
    if (r.可發 === '是') {
      if (!d) msg = '<span class="muted">尚未產生</span>';
      else {
        const text = a && a.text ? a.text : d.text;
        const issues = AI.check(text, msgInput(r));
        msg = `<div class="msg">${h(text)}</div>
          <div class="muted">${[...text].length} 字　${d.usedTemplate ? '<span class="tag cp">已改用範本</span>' : `<span class="tag ai">${h(d.engine)}</span>`}　${issues.length ? '<span class="bad">✗ ' + issues.map(h).join('、') + '</span>' : '<span class="good">✓ 通過自動檢查</span>'}</div>
          ${d.log && d.log.length > 1 || d.usedTemplate ? `<details><summary>產生紀錄（${d.log.length} 次）</summary>${d.log.map(l => `<div class="muted">第 ${l.attempt + 1} 次：${h(l.text)} ${l.issues.length ? '✗ ' + l.issues.map(h).join('、') : '✓'}</div>`).join('')}</details>` : ''}
          ${r.LINE綁定 !== '是' ? `<div class="note">此會員尚未綁定 LINE，系統無法自動發送，需人工傳送。會員完成綁定後即可自動推播（EXT-04）。 <button data-copy="${h(id)}">複製文案</button></div>` : ''}`;
        if (res) act = resultHtml(id, res, day);
        else if (a && a.action === '移除') act = `<div>已移除：${h(a.reason)}<br><span class="muted">${h(a.by)}</span></div>${isStaff && !day.closed ? `<button data-undo="${h(id)}">復原</button>` : ''}`;
        else if (a && a.action === '未確認') act = '<div class="warnText">未確認，不發</div>';
        else if (isStaff && !day.closed && !sent) act = `
          <label><input type="checkbox" data-confirm="${h(id)}" ${a && (a.action === '確認' || a.action === '修改') ? 'checked' : ''}> 確認${a && a.action === '修改' ? '（已修改）' : ''}</label><br>
          <button data-edit="${h(id)}">修改</button> <button data-remove="${h(id)}">移除</button>`;
        else if (a) act = h(a.action);
      }
    } else {
      msg = '<span class="muted">不能發的會員不產生文案（MSG-11）</span>';
    }
    return `<tr class="${r.可發 === '是' ? '' : 'dim'}">
      <td><b>${h(id)}</b><br>${h(m.name)}<br><span class="muted">${h(r.分館)}${r.LINE綁定 === '是' ? '・已綁定' : '・未綁定'}</span></td>
      <td>${h(r.符合的觸發)}</td><td><b>${h(r.選定觸發)}</b>${lower}</td>
      <td>${r.可發 === '是' ? '<span class="good">可發</span>' : '<span class="bad">' + h(r.沒發原因) + '</span>'}${flags}</td>
      <td>${msg}</td><td>${act}</td></tr>`;
  }

  function resultHtml(id, res, day) {
    if (res.blocked) return `<div class="bad">發送前檢查擋下：${h(res.blocked)}</div>`;
    let s = `<div><b>${h(res.status)}</b></div>`;
    if (res.status === '未綁定' || res.status === '人工發送') {
      const open = !day.closedManual;
      s += `<label><input type="checkbox" data-manual="${h(id)}" ${res.status === '人工發送' ? 'checked' : ''} ${open && S.role === 'staff' ? '' : 'disabled'}> 已人工傳送</label>`;
      if (!open) s += '<div class="muted">已過標記期限（SEND-06）</div>';
    }
    return s;
  }

  async function generateDrafts() {
    const day = S.day;
    const can = day.judgments.filter(r => r.可發 === '是' && !day.drafts[r.會員編號]);
    let i = 0;
    for (const r of can) {
      i++;
      $('#busy').textContent = `產生文案中… ${i}/${can.length}`;
      // MSG-12：產生後就保存，重新整理不重新產生
      day.drafts[r.會員編號] = await AI.produce(msgInput(r));
      if (i % 5 === 0) await saveDay();
    }
    $('#busy').textContent = '';
    await saveDay();
    render();
    if (relayOn()) syncLine(true).catch(e => alertBox('LINE 同步失敗：' + e.message));
  }

  // 步驟 9～11
  async function sendConfirmed() {
    const day = S.day;
    const cfg = Store.config();
    const confirmer = roleLabel();
    const targets = day.judgments.filter(r => r.可發 === '是' && day.actions[r.會員編號] && ['確認', '修改'].includes(day.actions[r.會員編號].action));
    if (!targets.length) { alertBox('沒有已確認的訊息。'); return; }
    // 沒確認的記「未確認」（FLOW-04）
    day.judgments.filter(r => r.可發 === '是' && !day.actions[r.會員編號]).forEach(r => { day.actions[r.會員編號] = { action: '未確認', at: new Date().toISOString() }; });
    let i = 0;
    for (const r of targets) {
      i++; $('#busy').textContent = `發送中… ${i}/${targets.length}`;
      const id = r.會員編號;
      const a = day.actions[id];
      const text = a.text || day.drafts[id].text;
      const issues = AI.check(text, msgInput(r));
      if (issues.length) { day.results[id] = { blocked: '文案未通過檢查：' + issues.join('、') }; continue; }
      const pc = R.precheck(S.ds, id, S.D, judgeOpts(S.D)); // FLOW-05
      if (!pc.ok) { day.results[id] = { blocked: pc.reason, precheck: '擋下（' + pc.reason + '）' }; continue; }
      let status;
      const uid = S.ds.line.get(id);
      if (!uid) status = '未綁定';
      else if (!cfg.lineRelayUrl) status = '測試（未實際發送）';
      else {
        const r = await pushLine(uid, text);
        status = r.ok ? '已發送' : `發送失敗（${r.error}）`;
      }
      day.results[id] = { status, precheck: '通過' };
      S.sends.push({ date: S.D, memberId: id, branch: r.分館, trigger: r.選定觸發, message: text, status, confirmer: a.by || confirmer, source: '系統發送', aiText: day.drafts[id].text, edited: !!a.text && a.text !== day.drafts[id].text });
    }
    day.closed = true;
    $('#busy').textContent = '';
    await U.idbSet('sends', S.sends);
    await saveDay();
    render();
    scheduleSync();
  }

  // ---------- 與 LINE 後台（Google 試算表）同步 ----------
  let syncTimer = null, lastPull = 0;
  function relayOn() { const c = Store.config(); return !!(c.lineRelayUrl && c.lineRelaySecret); }
  async function relayCall(payload) {
    const cfg = Store.config();
    const res = await fetch(cfg.lineRelayUrl, { method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ ...payload, secret: cfg.lineRelaySecret }) });
    const j = await res.json().catch(() => null);
    if (!j) throw new Error('中繼沒有回傳結果（請確認 Apps Script 已部署新版本）');
    if (!j.ok) throw new Error(j.error || '同步失敗');
    return j;
  }
  function scheduleSync() { if (!relayOn()) return; clearTimeout(syncTimer); syncTimer = setTimeout(() => syncLine(false).catch(() => {}), 1500); }

  // 網站 → 試算表：名單只放會員編號、分館、觸發、文案（不放姓名手機），以及人員與月報數字
  async function syncLine(notify) {
    if (!relayOn() || !S.ds || !S.day) return;
    const day = S.day;
    const rows = day.judgments.filter(r => r._triggers.length).map(r => {
      const id = r.會員編號, a = day.actions[id], d = day.drafts[id], res = day.results[id];
      return { id, branch: r.分館, triggers: r.符合的觸發, selected: r.選定觸發, canSend: r.可發 === '是', reason: r.沒發原因,
        bound: r.LINE綁定 === '是', uid: S.ds.line.get(id) || '', text: a && a.text ? a.text : d ? d.text : '', usedTemplate: !!(d && d.usedTemplate),
        action: a ? a.action : '', by: a ? a.by || '' : '', status: res ? (res.blocked ? '發送前檢查擋下（' + res.blocked + '）' : res.status) : '' };
    });
    const su = Store.config().staffUids;
    const staff = S.ds.lineStaff.map(x => ({ id: x.id, name: x.name, role: x.role, branch: x.branch, uid: su[x.id] || x.uid || '' }));
    const members = [...S.ds.line.entries()].map(([id, uid]) => ({ id, uid }));
    const sends = S.sends.filter(x => x.date === S.D).map(x => ({ date: x.date, id: x.memberId, branch: x.branch, trigger: x.trigger, text: x.message, status: x.status, by: x.confirmer, source: '網站' }));
    const ym = U.prevMonth(U.monthOf(S.D));
    const versions = {};
    for (const b of ['', ...S.ds.branches]) {
      const rep = await buildReport(ym, b);
      versions[b || '全館'] = { total: rep.total, byTrigger: rep.byTrigger.map(t => ({ trigger: t.trigger, sent: t.sent, rate: t.rate })), byBranch: rep.byBranch.map(x => ({ branch: x.branch, sent: x.sent, rate: x.rate })),
        noSend: rep.noSend.map(n => ({ reason: n.reason, n: n.n })), obsText: lastObs[ym + '|' + b] || [] };
    }
    await relayCall({ action: 'sync', siteUrl: location.href.replace(/#.*$/, ''), date: S.D, rows, staff, members, sends, report: { ym, versions }, notify: !!notify });
    S.lastSync = new Date();
    const el = $('#syncInfo'); if (el) el.textContent = '已同步到 LINE：' + S.lastSync.toLocaleTimeString();
  }

  // 試算表 → 網站：LINE 上的確認與發送結果、封鎖通知
  async function pullLine() {
    if (!relayOn() || !S.ds || !S.day || Date.now() - lastPull < 20000) return false;
    lastPull = Date.now();
    const j = await relayCall({ action: 'pull', date: S.D });
    let changed = false;
    for (const r of j.rows) {
      if (!r.status || S.day.results[r.id]) continue;
      const blocked = /擋下（(.+)）/.exec(r.status);
      S.day.results[r.id] = blocked ? { blocked: blocked[1] } : { status: r.status, precheck: '通過' };
      S.day.actions[r.id] = { ...(S.day.actions[r.id] || {}), action: r.action || '確認', by: r.by + '（LINE）' };
      changed = true;
    }
    for (const x of j.sends) {
      if (S.sends.some(y => y.date === x.date && y.memberId === x.id)) continue;
      S.sends.push({ date: x.date, memberId: x.id, branch: x.branch, trigger: x.trigger, message: x.text, status: x.status, confirmer: x.by, source: 'LINE 選單' });
      changed = true;
    }
    for (const b of j.blocks) {
      if (S.lineEvents.some(e => e.memberId === b.id && e.date === b.date && e.type === b.type)) continue;
      S.lineEvents.push({ memberId: b.id, date: b.date, type: b.type, at: new Date().toISOString(), source: 'LINE 通知' });
      changed = true;
    }
    if (changed) {
      if (Object.keys(S.day.results).length) S.day.closed = true;
      await saveDay(); await U.idbSet('sends', S.sends); await U.idbSet('lineEvents', S.lineEvents);
    }
    return changed;
  }

  // LINE 推播：經 Google Apps Script 中繼（token 只存在中繼端）。用 text/plain 避免 CORS 預檢。
  async function pushLine(to, text) {
    const cfg = Store.config();
    try {
      const res = await fetch(cfg.lineRelayUrl, { method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'push', secret: cfg.lineRelaySecret, to, text }) });
      const j = await res.json().catch(() => null);
      if (!j) return { ok: false, error: '中繼沒有回傳結果（請確認已部署新版本）' };
      return j.ok ? { ok: true } : { ok: false, error: j.error || 'HTTP ' + res.status };
    } catch (e) { return { ok: false, error: '連不到中繼：' + e.message }; }
  }

  function roleLabel() { return ROLE_NAMES[S.role] + (S.role === 'shop' ? '（' + S.roleBranch + '）' : ''); }

  // ===== 發送與沒發紀錄（16.2、16.3） =====
  async function pRecords() {
    const nd = needData(); if (nd) return nd;
    const sys = S.sends.slice().reverse();
    const day = await ensureDay();
    const nosend = noSendRows(day);
    return `
    <section class="card"><div class="bar"><h2>發送紀錄（16.2｜系統獨立保存，七天限制與成效的依據）</h2><button data-act="dlSends">下載 CSV</button></div>
      <p class="muted">上線前的發送紀錄（上傳的檔案）共 ${S.ds.preSends.length} 則，回填時「已發送」記成「人工發送」（RPT-11）。以下為系統發送紀錄 ${sys.length} 則。</p>
      <table class="t"><tr><th>發送日</th><th>會員編號</th><th>分館</th><th>觸發</th><th>訊息</th><th>狀態</th><th>確認者</th></tr>
      ${sys.map(s => `<tr><td>${h(s.date)}</td><td>${h(s.memberId)}</td><td>${h(s.branch)}</td><td>${h(s.trigger)}</td><td class="msgcell">${h(s.message)}</td><td>${h(s.status)}</td><td>${h(s.confirmer)}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">尚無</td></tr>'}
      </table></section>
    <section class="card"><div class="bar"><h2>沒發紀錄（16.3｜${h(S.D)}）</h2><button data-act="dlNoSend">下載 CSV</button></div>
      <table class="t"><tr><th>日期</th><th>會員編號</th><th>分館</th><th>觸發</th><th>原因</th></tr>
      ${nosend.map(n => `<tr><td>${h(n.日期)}</td><td>${h(n.會員編號)}</td><td>${h(n.分館)}</td><td>${h(n.觸發)}</td><td>${h(n.原因)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">無</td></tr>'}
      </table></section>`;
  }

  function noSendRows(day) {
    const out = [];
    for (const r of day.judgments) {
      if (!r._triggers.length) continue;
      if (r.可發 !== '是') r._triggers.forEach(t => out.push({ 日期: r.判斷日, 會員編號: r.會員編號, 分館: r.分館, 觸發: t, 原因: r.沒發原因 }));
      else {
        r._triggers.slice(1).forEach(t => out.push({ 日期: r.判斷日, 會員編號: r.會員編號, 分館: r.分館, 觸發: t, 原因: '優先順序較低' }));
        const fill = fillFor(day, r);
        if (fill.回填沒發原因) out.push({ 日期: r.判斷日, 會員編號: r.會員編號, 分館: r.分館, 觸發: r.選定觸發, 原因: fill.回填沒發原因 });
      }
    }
    return out;
  }

  // 回填段（由程式補上）
  function fillFor(day, r) {
    const id = r.會員編號, a = day.actions[id], res = day.results[id], d = day.drafts[id];
    const f = {};
    if (r.回填沒發原因) f.回填沒發原因 = r.回填沒發原因;
    if (d) f['AI 原始文案'] = (d.usedTemplate ? '【已改用範本】' : '') + d.text;
    if (a) {
      f.專員動作 = a.action; f.確認者 = a.by || '';
      if (a.action === '移除') f.回填沒發原因 = '人工移除';
      if (a.action === '未確認') f.回填沒發原因 = '未確認';
    }
    if (res) {
      if (res.blocked) { f.發送前檢查結果 = '擋下（' + res.blocked + '）'; f.回填沒發原因 = '發送前檢查擋下'; }
      else {
        f.發送前檢查結果 = '通過'; f.發送狀態 = res.status; f.發送來源 = '系統發送'; f.實際發送觸發 = r.選定觸發;
        f.是否人工修改 = a && a.text && a.text !== d.text ? '是' : '否';
        const s = S.sends.find(x => x.date === r.判斷日 && x.memberId === id);
        if (s) { const e = R.effectOf(S.ds, s, S.D); f.成效判定日 = e.due; f.成效結果 = e.result; f.判定依據 = e.basis; f.發送狀態 = s.status; }
      }
    }
    return f;
  }

  // ===== 判斷表查詢（AC-13：「某會員為什麼沒收到」） =====
  async function pJudge() {
    const nd = needData(); if (nd) return nd;
    const q = (sessionStorage.getItem('fit360-q') || '').trim();
    const qd = sessionStorage.getItem('fit360-qd') || S.D;
    let result = '';
    if (q) {
      let row, src;
      const stored = await U.idbGet('day:' + qd);
      if (stored) { row = stored.judgments.find(r => r.會員編號 === q); src = stored.backfilled ? '系統補產生（依規則重算）' : `已保存的判斷表（快照 ${stored.snapshotDate}）`; if (row) row = { ...row, ...fillFor(stored, row) }; }
      else if (qd < S.D || qd === S.D) {
        const pre = R.recomputeMonth(S.ds, U.monthOf(qd), judgeOpts(qd)).dayRows;
        row = pre.find(r => r.判斷日 === qd && r.會員編號 === q);
        if (!row) row = R.judgeDay({ ...S.ds, members: new Map([[q, S.ds.members.get(q)]].filter(x => x[1])) }, qd, { ...judgeOpts(qd), sendIndex: R.indexSends(S.ds.preSends) })[0];
        src = '沒有保存的判斷表，依規則重算（RPT-11）';
      }
      result = row ? `<p class="muted">來源：${h(src)}</p><table class="t kv">${[...R.JUDGE_COLS, ...R.FILL_COLS].filter(c => row[c] !== undefined && row[c] !== '').map(c => `<tr><th>${h(c)}</th><td>${h(row[c])}</td></tr>`).join('')}</table>` : '<p>查無此會員編號。</p>';
    }
    return `<section class="card"><h2>判斷表查詢（DATA-12｜只用會員編號查，不顯示姓名）</h2>
      <p>會員編號 <input id="q" value="${h(q)}" placeholder="例如 M0410" size="10"> 判斷日 <input type="date" id="qd" value="${h(qd)}"> <button data-act="query" class="primary">查詢</button>
      <button data-act="dlJudge">下載 ${h(S.D)} 判斷表 CSV</button></p>
      ${result}</section>`;
  }

  // ===== 成效明細（16.4） =====
  function sendsForMonth(ym) {
    const sys = S.sends.filter(s => s.date.startsWith(ym));
    if (sys.length) return { sends: sys, preLaunch: false };
    return { sends: S.ds.preSends.filter(s => s.date.startsWith(ym)).map(s => ({ ...s, status: s.status === '已發送' ? '人工發送' : s.status })), preLaunch: true };
  }
  function pEffect() {
    const nd = needData(); if (nd) return nd;
    const ym = sessionStorage.getItem('fit360-ym') || U.prevMonth(U.monthOf(S.D));
    const { sends, preLaunch } = sendsForMonth(ym);
    const list = sends.filter(s => S.role !== 'shop' || s.branch === S.roleBranch).map(s => ({ ...s, e: R.effectOf(S.ds, s, S.D) }));
    const c = k => list.filter(x => x.e.result === k).length;
    const eff = c('有效'), inv = c('無效');
    return `<section class="card"><div class="bar"><h2>成效明細（步驟 13｜EFF）</h2><div>月份 ${monthSelect(ym)} <button data-act="dlEffect">下載 CSV</button></div></div>
      <p>以 ${h(S.D)} 為今天判定。${preLaunch ? '本月為上線前月份，發送依實際發送紀錄（「已發送」記成「人工發送」）。' : ''}</p>
      <div class="grid4">
        <div class="stat"><div class="k">發送數（不含發送失敗）</div><div class="v">${list.length - c('不計')}</div></div>
        <div class="stat"><div class="k">已看得出結果</div><div class="v">${eff + inv}</div></div>
        <div class="stat big"><div class="k">有效／成效率</div><div class="v">${eff}／${U.pct(eff, eff + inv)}</div></div>
        <div class="stat"><div class="k">觀察中</div><div class="v">${c('觀察中')}</div></div>
      </div>
      <table class="t"><tr><th>發送日</th><th>會員編號</th><th>分館</th><th>觸發</th><th>狀態</th><th>判定日</th><th>結果</th><th>判定依據</th></tr>
      ${list.map(x => `<tr><td>${h(x.date)}</td><td>${h(x.memberId)}</td><td>${h(x.branch)}</td><td>${h(x.trigger)}</td><td>${h(x.status)}</td><td>${h(x.e.due)}</td><td>${h(x.e.result)}</td><td>${h(x.e.basis)}</td></tr>`).join('')}
      </table></section>`;
  }

  function monthSelect(ym) {
    const months = [];
    let m = U.monthOf(S.D);
    for (let i = 0; i < 6; i++) { months.push(m); m = U.prevMonth(m); }
    if (!months.includes(ym)) months.push(ym);
    return `<select id="ym">${months.map(x => `<option ${x === ym ? 'selected' : ''}>${x}</option>`).join('')}</select>`;
  }

  // ===== 月報（步驟 14、17） =====
  let lastReport = null;
  const lastObs = {};
  async function buildReport(ym, branch) {
    const days = [];
    for (let d = 1; d <= U.daysInMonth(ym); d++) days.push(`${ym}-${String(d).padStart(2, '0')}`);
    const stored = [];
    for (const d of days) { if (d >= S.D) break; const x = await U.idbGet('day:' + d); if (x) stored.push(x); }
    const preSends = S.ds.preSends.filter(s => s.date.startsWith(ym));
    if (!stored.length) {
      // 上線前月份（RPT-11）
      const rc = R.recomputeMonth(S.ds, ym, judgeOpts(S.D));
      const sends = rc.actualSends.map(s => ({ ...s, status: s.status === '已發送' ? '人工發送' : s.status }));
      const rep = R.monthlyReport(S.ds, { ym, sends, rows: rc.dayRows, asOf: S.D, branch, lower: rc.lower, wrong: rc.wrong, missed: rc.missed, preLaunch: true, snapshotDate: S.snapshot.date });
      rep.recompute = rc;
      rep.hasPreSends = preSends.length > 0;
      return rep;
    }
    const rows = [], lower = [];
    for (const day of stored) for (const r of day.judgments) {
      const f = fillFor(day, r);
      rows.push({ ...r, ...f });
      if (r.可發 === '是' && f.發送狀態) r._triggers.slice(1).forEach(t => lower.push({ branch: r.分館, trigger: t }));
    }
    const sends = S.sends.filter(s => s.date.startsWith(ym)).map(s => ({ ...s, status: s.status === '測試（未實際發送）' ? '已發送' : s.status }));
    const rep = R.monthlyReport(S.ds, { ym, sends, rows, asOf: S.D, branch, lower, preLaunch: false, snapshotDate: S.snapshot.date });
    rep.partial = stored.length < days.filter(d => d < S.D).length;
    return rep;
  }

  async function pReport() {
    const nd = needData(); if (nd) return nd;
    const ym = sessionStorage.getItem('fit360-ym') || U.prevMonth(U.monthOf(S.D));
    let branch = sessionStorage.getItem('fit360-rb') || '';
    if (S.role === 'shop') branch = S.roleBranch; // PERM-02、RPT-05
    const rep = await buildReport(ym, branch);
    lastReport = rep;
    const r1 = v => v === null ? '不適用' : v.toFixed(1) + '%';
    const firstWd = R.firstWorkday(U.monthOf(S.D), Store.config().holidays);
    return `<section class="card report">
      <div class="bar noprint"><div>月份 ${monthSelect(ym)} 版本 ${S.role === 'shop' ? `<b>${h(branch)}</b>` : `<select id="rb"><option value="">全館版</option>${S.ds.branches.map(b => `<option ${b === branch ? 'selected' : ''}>${h(b)}</option>`).join('')}</select>`}</div>
        <div><button data-act="print">下載 PDF（列印）</button> <button data-act="dlReport">下載 CSV</button></div></div>
      <h2>${h(ym.replace('-', ' 年 '))} 月 會員關懷月報｜${branch ? h(branch) + '版' : '全館版'}</h2>
      <p class="muted">產出：${h(S.D)}（本月第一個上班日為 ${h(firstWd || '')}；RPT-01、RPT-12）。不含會員姓名、手機與會員編號（RPT-03、RPT-04）。月報不設確認點，產生後直接交付（RPT-07）。</p>
      ${S.isFake ? '<p class="warnText"><svg class="ic" aria-hidden="true"><use href="#i-alert"/></svg>目前為假資料，結果不可當作必交產出（TEST-01）。</p>' : ''}
      ${rep.preLaunch && !rep.hasPreSends ? '<p class="warnText"><svg class="ic" aria-hidden="true"><use href="#i-alert"/></svg>本月沒有系統發送紀錄，也沒有上傳上線前的發送紀錄，發送數為 0。</p>' : ''}
      <h3>一、整體</h3>
      <div class="grid4">
        <div class="stat"><div class="k">發送數</div><div class="v">${rep.total.sent}</div></div>
        <div class="stat"><div class="k">有效／無效</div><div class="v">${rep.total.eff}／${rep.total.inv}</div></div>
        <div class="stat big"><div class="k">成效率（有效 ÷ 已看得出結果）</div><div class="v">${r1(rep.total.rate)}</div></div>
        <div class="stat"><div class="k">觀察中（不算進成效率）</div><div class="v">${rep.total.obs}</div></div>
      </div>
      <h3>二、各關懷類型 × 分館</h3>
      <table class="t num"><tr><th rowspan="2">關懷類型</th>${rep.branches.map(b => `<th colspan="2">${h(b)}</th>`).join('')}<th colspan="5">合計</th></tr>
        <tr>${rep.branches.map(() => '<th>發送</th><th>成效率</th>').join('')}<th>發送</th><th>有效</th><th>無效</th><th>觀察中</th><th>成效率</th></tr>
        ${rep.matrix.map((m, i) => { const t = rep.byTrigger[i]; return `<tr><td>${h(m.trigger)}</td>${m.cells.map(c => `<td>${c.sent}</td><td>${r1(c.rate)}</td>`).join('')}<td>${t.sent}</td><td>${t.eff}</td><td>${t.inv}</td><td>${t.obs}</td><td><b>${r1(t.rate)}</b></td></tr>`; }).join('')}
        <tr class="sum"><td>合計</td>${rep.byBranch.map(b => `<td>${b.sent}</td><td>${r1(b.rate)}</td>`).join('')}<td>${rep.total.sent}</td><td>${rep.total.eff}</td><td>${rep.total.inv}</td><td>${rep.total.obs}</td><td><b>${r1(rep.total.rate)}</b></td></tr>
      </table>
      <h3>三、依發送狀態拆分（EFF-08）</h3>
      <table class="t num"><tr><th>發送狀態</th><th>發送</th><th>有效</th><th>無效</th><th>觀察中</th><th>成效率</th></tr>
        ${rep.byStatus.map(s => `<tr><td>${h(s.status)}</td><td>${s.sent}</td><td>${s.eff}</td><td>${s.inv}</td><td>${s.obs}</td><td>${r1(s.rate)}</td></tr>`).join('')}
      </table>
      <p class="muted">${rep.preLaunch ? '全部為上線前人工發送，沒有推播與未綁定可比較。' : `發送失敗 ${rep.failed} 則不算發過，不算進發送數與成效（FLOW-06）。已綁定樣本少時，推播組成效率不具參考價值。`}</p>
      <h3>四、沒發原因（一人一天算 1 人次；RPT-10）</h3>
      <table class="t num"><tr><th>原因</th>${rep.branches.map(b => `<th>${h(b)}</th>`).join('')}<th>人次</th><th>不重複人數</th></tr>
        ${rep.noSend.map(n => `<tr><td>${h(n.reason)}</td>${n.perBranch.map(v => `<td>${v}</td>`).join('')}<td><b>${n.n}</b></td><td>${n.people}</td></tr>`).join('') || `<tr><td colspan="${rep.branches.length + 3}" class="muted">無</td></tr>`}
        <tr class="sum"><td>合計</td>${rep.branches.map((b, i) => `<td>${rep.noSend.reduce((s, n) => s + n.perBranch[i], 0)}</td>`).join('')}<td>${rep.noSendTotal}</td><td></td></tr>
      </table>
      <p class="muted">符合至少一種關懷 ${rep.eligible} 人次；另有「優先順序較低」${rep.lowerCount} 筆（當天已發最重要的那種，不算進沒發人次）。</p>
      <h3>五、AI 三點觀察（RPT-06）</h3>
      <div id="obs" class="obs">產生中…</div>
      <h3>附註</h3>
      <ul class="muted">
        <li>使用的快照日期：${h(rep.snapshotDate)}（RPT-08）。成效以 ${h(S.D)} 為今天判定，判定日在昨天之後的記「觀察中」。</li>
        ${rep.preLaunch ? `<li>判斷依規則重算，發送依實際發送紀錄（RPT-11）。</li>
        <li>錯發 ${rep.wrong.length} 則（不該發 ${rep.wrong.filter(w => w.kind === '不該發').length}、觸發不同 ${rep.wrong.filter(w => w.kind === '觸發不同').length}），算進發送數與成效；依規則可發、實際未發 ${rep.missedCount} 人次，記「上線前未發」，請企業自行核對。</li>
        <li>核對：符合 ${rep.eligible} 人次＝發出 ${rep.eligible - rep.noSendTotal}＋沒發 ${rep.noSendTotal}（不符合任何關懷卻被發送的錯發不在符合人次內）。</li>` : ''}
        ${rep.partial ? '<li>本月部分日期沒有系統判斷表（上線前或未執行），那些日期未列入。</li>' : ''}
      </ul>
      ${rep.preLaunch && rep.wrong.length && S.role !== 'shop' ? `<details class="noprint"><summary>錯發明細（內部核對用，${rep.wrong.length} 則）</summary><table class="t"><tr><th>發送日</th><th>分館</th><th>實際觸發</th><th>類型</th><th>說明</th></tr>${rep.wrong.map(w => `<tr><td>${h(w.date)}</td><td>${h(w.branch)}</td><td>${h(w.trigger)}</td><td>${h(w.kind)}</td><td>${h(w.detail)}</td></tr>`).join('')}</table></details>` : ''}
    </section>`;
  }

  // RPT-13【假設】A：重新產生最多 2 次，仍不通過就不放並標示
  async function renderObservations() {
    const rep = lastReport, el = $('#obs');
    if (!rep || !el) return;
    let html = '';
    for (let attempt = 0; attempt <= 2; attempt++) {
      try {
        const { obs, engine } = await AI.observations(rep);
        const bad = AI.checkNumbers(obs, rep);
        if (!bad.length) { lastObs[rep.ym + '|' + (rep.branch || '')] = obs; html = `<ol>${obs.map(o => `<li>${h(o)}</li>`).join('')}</ol><p class="muted">${h(engine)}產生；觀察裡的數字已比對與表上一致（RPT-07）${attempt ? `，重新產生 ${attempt} 次` : ''}。</p>`; break; }
        html = `<p class="warnText">本期 AI 觀察未通過數字檢查</p><p class="muted">表上找不到的數字：${bad.map(h).join('、')}（RPT-13【假設】）</p>`;
      } catch (e) { html = `<p class="warnText">本期 AI 觀察未通過數字檢查</p><p class="muted">AI 呼叫失敗：${h(e.message)}</p>`; }
    }
    if ($('#obs')) $('#obs').innerHTML = html;
  }

  // ===== LINE 封鎖通知（步驟 15～16） =====
  function pLine() {
    const nd = needData(); if (nd) return nd;
    const evs = S.lineEvents.slice().reverse();
    return `<section class="card"><h2>LINE 封鎖／解除封鎖（步驟 15～16｜CON-07～CON-09）</h2>
      <p>正式系統由 LINE 傳通知（webhook）給系統（需要後端，見 TECH-02）。這個靜態網站用下方表單模擬收到通知；記錄後，下一次產生的判斷表（以及發送前檢查）會讀到。</p>
      <p>會員編號 <input id="lineMember" size="10"> 日期 <input type="date" id="lineDate" value="${h(S.D)}">
        <button data-act="lineBlock">收到「封鎖」通知</button> <button data-act="lineUnblock">收到「解除封鎖」通知</button></p>
      <h3>新增的封鎖／解除封鎖名單（請專員到會員系統登錄，讓兩套系統一致）</h3>
      <table class="t"><tr><th>日期</th><th>會員編號</th><th>通知</th><th>系統紀錄</th><th>已到會員系統登錄</th></tr>
      ${evs.map((e, i) => { const k = e.date + e.memberId + e.type; return `<tr><td>${h(e.date)}</td><td>${h(e.memberId)}</td><td>${e.type === 'block' ? '封鎖' : '解除封鎖'}</td><td>${e.type === 'block' ? '記一筆退訂，來源「LINE 封鎖」' : '恢復成封鎖前的同意狀態，來源「LINE 解除封鎖」'}</td><td><input type="checkbox" data-synced="${h(k)}" ${S.lineSynced[k] ? 'checked' : ''}></td></tr>`; }).join('') || '<tr><td colspan="5" class="muted">尚無</td></tr>'}
      </table></section>`;
  }

  // ===== 設定 =====
  function pSettings() {
    const c = Store.config();
    const ro = S.role !== 'staff' && S.role !== 'manager';
    return `<section class="card"><h2>設定（PERM-05：優惠、範本、假日表由行銷自己修改）</h2>
      <h3>優惠（4.1，MSG-01）</h3>
      <table class="t">${R.TRIGGERS.map(t => `<tr><th>${h(t)}</th><td><input class="wide" data-cfg-offer="${h(t)}" value="${h(c.offers[t])}"></td></tr>`).join('')}</table>
      <h3>固定範本（MSG-12；可用 {稱謂} {分館} {課程} {優惠}）</h3>
      <table class="t">${R.TRIGGERS.map(t => `<tr><th>${h(t)}</th><td><input class="wide" data-cfg-tpl="${h(t)}" value="${h(c.templates[t])}"></td></tr>`).join('')}</table>
      <h3>假日表（TRG-09【待訪談】，一行一個日期）</h3>
      <textarea id="cfgHolidays" rows="5">${h(c.holidays.join('\n'))}</textarea>
      <h3>健康／體重相關禁用字詞（MSG-03，用頓號分隔）</h3>
      <textarea id="cfgHealth" rows="2">${h(c.healthWords.join('、'))}</textarea>
      <h3>AI（Gemini）</h3>
      <p>API 金鑰 <input type="password" id="cfgKey" value="${h(c.geminiKey)}" size="40"> 模型 <input id="cfgModel" value="${h(c.geminiModel)}"></p>
      <p class="muted">金鑰只存在這台電腦的瀏覽器。交給 AI 的只有姓氏稱謂、分館、偏好課程、觸發代碼、優惠（MSG-06、MSG-11）；月報只給不含個資的彙總表（RPT-06）。</p>
      <h3>LINE 推播中繼（技術說明）</h3>
      <p>中繼網址 <input id="cfgRelay" value="${h(c.lineRelayUrl)}" size="50"> 共用密語 <input type="password" id="cfgSecret" value="${h(c.lineRelaySecret)}"></p>
      <p class="muted">瀏覽器不能直接呼叫 LINE Messaging API，也不能放 Channel access token。請依 repo 裡的 <code>docs/line-relay.gs</code> 建一個 Google Apps Script 中繼，token 存在中繼端。沒設定時，有綁定的會員記「測試（未實際發送）」。</p>
      <h3>人員的 LINE userId（LINE 人員選單）</h3>
      ${S.ds && S.ds.lineStaff.length ? `<p class="muted">每位人員用自己的 LINE 傳「我的ID」給官方帳號，把回覆的 U 開頭 userId 貼在這裡。一個 LINE 帳號只填一位。只有「行銷專員」能在 LINE 上確認發送（PERM-04）；店長只看自己分館（PERM-02）。這裡有填的優先，沒填就用 LINE綁定對照表.csv 裡的。儲存後會自動同步到 LINE，再到 Apps Script 執行 setupStaffMenu。</p>
      <table class="t"><tr><th>編號</th><th>姓名</th><th>職務</th><th>分館</th><th>LINE userId</th></tr>${S.ds.lineStaff.map(x => `<tr><td>${h(x.id)}</td><td>${h(x.name)}</td><td>${h(x.role)}</td><td>${h(x.branch || '—')}</td><td><input data-cfg-staff="${h(x.id)}" value="${h(c.staffUids[x.id] || x.uid || '')}" placeholder="U 開頭" size="36"></td></tr>`).join('')}</table>`
        : '<p class="muted">請先在「上傳資料」上傳含 LINE綁定對照表.csv 的資料，這裡才會列出人員。</p>'}
      <p>測試推播：LINE userId <input id="testUid" placeholder="U 開頭的 userId" size="36"> <button data-act="testPush">傳一則測試訊息</button></p>
      <p>${ro ? '' : '<button data-act="saveCfg" class="primary">儲存設定</button> <button data-act="resetCfg">恢復預設</button>'}</p>
    </section>`;
  }

  // ---------- 事件 ----------
  function alertBox(msg) { const el = $('#toast'); el.textContent = msg; el.style.display = 'block'; setTimeout(() => { el.style.display = 'none'; }, 5000); }

  async function onClick(e) {
    if (e.target.closest('[data-close-nav]')) { document.body.classList.remove('nav-open'); return; }
    const t = e.target.closest('button');
    if (!t) return;
    const act = t.dataset.act;
    const day = S.day;
    if (t.id === 'menuBtn' || t.closest('#menuBtn')) { document.body.classList.toggle('nav-open'); return; }
    if (t.dataset.copy) {
      const id = t.dataset.copy, a = day.actions[id];
      await navigator.clipboard.writeText(a && a.text ? a.text : day.drafts[id].text).catch(() => {});
      alertBox('已複製文案'); return;
    }
    if (t.dataset.edit) {
      const id = t.dataset.edit, r = day.judgments.find(x => x.會員編號 === id);
      const cur = (day.actions[id] && day.actions[id].text) || day.drafts[id].text;
      const v = prompt('修改文案（送出前會再自動檢查一次，MSG-10）', cur);
      if (v === null) return;
      const issues = AI.check(v.trim(), msgInput(r));
      if (issues.length) { alertBox('擋下，退回專員：' + issues.join('、')); return; }
      day.actions[id] = { action: v.trim() === day.drafts[id].text ? '確認' : '修改', text: v.trim(), by: roleLabel(), at: new Date().toISOString() };
      await saveDay(); render(); return;
    }
    if (t.dataset.remove) {
      const v = prompt('移除原因（PRI-05）');
      if (!v) return;
      day.actions[t.dataset.remove] = { action: '移除', reason: v, by: roleLabel(), at: new Date().toISOString() };
      await saveDay(); render(); return;
    }
    if (t.dataset.undo) { delete day.actions[t.dataset.undo]; await saveDay(); render(); return; }
    switch (act) {
      case 'upload': { const fl = [...$('#files').files]; if (!fl.length) return alertBox('請先選擇檔案'); await doUpload(fl, false); break; }
      case 'fake': {
        const files = Fake.generate();
        await doUpload(Object.entries(files).map(([name, text]) => ({ name, text: text.replace(/^﻿/, '') })), true);
        alertBox('已載入假資料'); break;
      }
      case 'clearAll': if (confirm('確定清除這台電腦上的快照、判斷表與發送紀錄？')) { await U.idbClear(); S.sends = []; S.lineEvents = []; S.lineSynced = {}; await loadSnapshotFor(S.D); render(); } break;
      case 'gen': t.disabled = true; await generateDrafts(); break;
      case 'confirmAll':
        day.judgments.filter(r => r.可發 === '是' && day.drafts[r.會員編號] && !day.actions[r.會員編號]).forEach(r => { day.actions[r.會員編號] = { action: '確認', by: roleLabel(), at: new Date().toISOString() }; });
        await saveDay(); render(); break;
      case 'send': if (confirm('確認發送已勾選確認的訊息？同一筆名單只能送出一次（FLOW-06）。')) { t.disabled = true; await sendConfirmed(); } break;
      case 'closeDay':
        if (!confirm('結束今天？沒有確認的名單不自動發送、不補發（FLOW-04）。')) return;
        day.judgments.filter(r => r.可發 === '是' && !day.actions[r.會員編號]).forEach(r => { day.actions[r.會員編號] = { action: '未確認' }; });
        day.closed = true; await saveDay(); render(); break;
      case 'dlList': dlList(); break;
      case 'dlSends': U.download('發送紀錄.csv', U.toCSV(['發送日', '會員編號', '分館', '觸發', '訊息', '狀態', '確認者'], S.sends.map(s => ({ 發送日: s.date, 會員編號: s.memberId, 分館: s.branch, 觸發: s.trigger, 訊息: s.message, 狀態: s.status, 確認者: s.confirmer })))); break;
      case 'dlNoSend': U.download(`沒發紀錄_${S.D}.csv`, U.toCSV(['日期', '會員編號', '分館', '觸發', '原因'], noSendRows(day || await ensureDay()))); break;
      case 'dlJudge': { const d = await ensureDay(); U.download(`每日判斷表_${S.D}.csv`, U.toCSV([...R.JUDGE_COLS, ...R.FILL_COLS], d.judgments.map(r => ({ ...r, ...fillFor(d, r) })))); break; }
      case 'query': sessionStorage.setItem('fit360-q', $('#q').value.trim()); sessionStorage.setItem('fit360-qd', $('#qd').value); render(); break;
      case 'dlEffect': {
        const ym = sessionStorage.getItem('fit360-ym') || U.prevMonth(U.monthOf(S.D));
        const list = sendsForMonth(ym).sends.filter(s => S.role !== 'shop' || s.branch === S.roleBranch).map(s => { const e = R.effectOf(S.ds, s, S.D); return { 發送日: s.date, 會員編號: s.memberId, 分館: s.branch, 觸發: s.trigger, 狀態: s.status, 判定日: e.due, 結果: e.result, 判定依據: e.basis }; });
        U.download(`成效明細_${ym}.csv`, U.toCSV(['發送日', '會員編號', '分館', '觸發', '狀態', '判定日', '結果', '判定依據'], list)); break;
      }
      case 'dlReport': dlReport(); break;
      case 'print': window.print(); break;
      case 'lineBlock': case 'lineUnblock': {
        const id = $('#lineMember').value.trim();
        if (!S.ds.members.has(id)) return alertBox('查無此會員編號');
        S.lineEvents.push({ memberId: id, date: $('#lineDate').value, type: act === 'lineBlock' ? 'block' : 'unblock', at: new Date().toISOString() });
        await U.idbSet('lineEvents', S.lineEvents); alertBox('已記錄'); render(); break;
      }
      case 'testPush': {
        saveCfg();
        const uid = $('#testUid').value.trim();
        if (!Store.config().lineRelayUrl || !uid) return alertBox('請先填中繼網址與 userId');
        t.disabled = true;
        const r = await pushLine(uid, '【測試】超派健身聚樂館會員關懷系統推播測試。');
        t.disabled = false;
        alertBox(r.ok ? '已送出，請到 LINE 確認' : '失敗：' + r.error); break;
      }
      case 'syncLine': t.disabled = true; try { await syncLine(false); lastPull = 0; await pullLine(); alertBox('已同步到 LINE'); render(); } catch (err) { alertBox('LINE 同步失敗：' + err.message); } t.disabled = false; break;
      case 'saveCfg': saveCfg(); break;
      case 'resetCfg': if (confirm('恢復預設設定？')) { Store.resetConfig(); render(); } break;
    }
  }

  async function onChange(e) {
    const t = e.target;
    if (t.id === 'today') {
      if (!t.value) return;
      S.D = t.value; localStorage.setItem('fit360-today', S.D);
      await loadSnapshotFor(S.D);
      // SEND-06：隔天新名單產生前截止
      render(); return;
    }
    if (t.id === 'role') { S.role = t.value; localStorage.setItem('fit360-role', S.role); render(); return; }
    if (t.id === 'roleBranch') { S.roleBranch = t.value; localStorage.setItem('fit360-role-branch', S.roleBranch); render(); return; }
    if (t.id === 'ym') { sessionStorage.setItem('fit360-ym', t.value); render(); return; }
    if (t.id === 'rb') { sessionStorage.setItem('fit360-rb', t.value); render(); return; }
    if (t.dataset.confirm) {
      const id = t.dataset.confirm;
      if (t.checked) S.day.actions[id] = { ...(S.day.actions[id] || {}), action: S.day.actions[id] && S.day.actions[id].text ? '修改' : '確認', by: roleLabel(), at: new Date().toISOString() };
      else delete S.day.actions[id];
      await saveDay(); return;
    }
    if (t.dataset.cp1) { S.day.cp1[t.dataset.cp1] = t.checked; await saveDay(); return; }
    if (t.dataset.manual) {
      const id = t.dataset.manual;
      const later = (await U.idbKeys()).some(k => String(k).startsWith('day:') && k.slice(4) > S.day.D);
      if (later) { alertBox('隔天的名單已產生，已過標記期限（SEND-06）'); t.checked = !t.checked; return; }
      const st = t.checked ? '人工發送' : '未綁定';
      S.day.results[id].status = st;
      const s = S.sends.find(x => x.date === S.day.D && x.memberId === id);
      if (s) s.status = st;
      await U.idbSet('sends', S.sends); await saveDay(); render(); return;
    }
    if (t.dataset.synced) { S.lineSynced[t.dataset.synced] = t.checked; await U.idbSet('lineSynced', S.lineSynced); }
  }

  function saveCfg() {
    const c = Store.config();
    document.querySelectorAll('[data-cfg-offer]').forEach(i => { c.offers[i.dataset.cfgOffer] = i.value.trim(); });
    document.querySelectorAll('[data-cfg-tpl]').forEach(i => { c.templates[i.dataset.cfgTpl] = i.value.trim(); });
    c.holidays = $('#cfgHolidays').value.split(/\s+/).map(U.parseDate).filter(Boolean);
    c.healthWords = $('#cfgHealth').value.split(/[、,，\s]+/).filter(Boolean);
    c.geminiKey = $('#cfgKey').value.trim(); c.geminiModel = $('#cfgModel').value.trim() || 'gemini-2.5-flash';
    c.lineRelayUrl = $('#cfgRelay').value.trim(); c.lineRelaySecret = $('#cfgSecret').value;
    const bad = [];
    document.querySelectorAll('[data-cfg-staff]').forEach(i => {
      const v = i.value.trim();
      if (v && !/^U[0-9a-f]{32}$/.test(v)) bad.push(i.dataset.cfgStaff);
      if (v) c.staffUids[i.dataset.cfgStaff] = v; else delete c.staffUids[i.dataset.cfgStaff];
    });
    Store.saveConfig(c);
    const warn = bad.length ? '\n注意：這些人員的 userId 格式看起來不對（應為 U 加 32 碼英數）：' + bad.join('、') : '';
    if (relayOn() && S.ds && S.day) syncLine(false).then(() => alertBox('已儲存，並已同步到 LINE' + warn)).catch(err => alertBox('已儲存，但同步到 LINE 失敗：' + err.message + warn));
    else if (relayOn() && S.ds) alertBox('已儲存。請到「每日名單」按「同步到 LINE」' + warn);
    else alertBox('已儲存' + warn);
  }

  function dlList() {
    const day = S.day;
    const rows = day.judgments.filter(r => r._triggers.length).map(r => {
      const a = day.actions[r.會員編號], d = day.drafts[r.會員編號];
      return { 會員編號: r.會員編號, 姓名: S.ds.members.get(r.會員編號).name, 分館: r.分館, 符合的關懷: r.符合的觸發, 選定: r.選定觸發, 可發: r.可發, 原因: r.沒發原因, LINE綁定: r.LINE綁定, 文案: a && a.text ? a.text : d ? d.text : '', 專員動作: a ? a.action : '', 發送狀態: day.results[r.會員編號] ? (day.results[r.會員編號].status || '擋下') : '' };
    });
    U.download(`每日名單_${S.D}.csv`, U.toCSV(Object.keys(rows[0] || { 會員編號: '' }), rows));
  }

  function dlReport() {
    const rep = lastReport; if (!rep) return;
    const out = [];
    rep.byTrigger.forEach((t, i) => rep.branches.forEach((b, j) => { const c = rep.matrix[i].cells[j]; out.push({ 表: '主表', 關懷類型: t.trigger, 分館: b, 發送: c.sent, 有效: c.eff, 無效: c.inv, 觀察中: c.obs, 成效率: c.rate ?? '不適用' }); }));
    rep.byStatus.forEach(s => out.push({ 表: '依發送狀態', 關懷類型: s.status, 分館: rep.branch || '全館', 發送: s.sent, 有效: s.eff, 無效: s.inv, 觀察中: s.obs, 成效率: s.rate ?? '不適用' }));
    rep.noSend.forEach(n => out.push({ 表: '沒發原因', 關懷類型: n.reason, 分館: rep.branch || '全館', 發送: '', 有效: '', 無效: '', 觀察中: '', 成效率: '', 人次: n.n, 不重複人數: n.people }));
    U.download(`月報_${rep.ym}_${rep.branch || '全館'}.csv`, U.toCSV(['表', '關懷類型', '分館', '發送', '有效', '無效', '觀察中', '成效率', '人次', '不重複人數'], out));
  }

  return { init, S };
})();

document.addEventListener('DOMContentLoaded', App.init);
