// 規則程式：依 PRD v1.0 第 5～14 章實作。所有數字都由這裡依資料計算（PRD 0.2）。
'use strict';

const R = (() => {
  // 4.1 關懷類型代碼（逐字一致，依優先順序）
  const TRIGGERS = ['生日', '會籍到期', '新會員', '私教剩2堂', '沉睡', '到店減半'];
  // PRI-02 沒發原因檢查順序；「資料異常」排最前（DATA-07）
  const NOSEND_ORDER = ['資料異常', '會籍失效', '已退訂', '未同意', '七天內已發'];

  // 5.1 必要欄位（DATA-07：對不上就停止，不硬算）
  const FILES = {
    roster:   { label: '會員名冊.csv', match: /會員名冊/, daily: true, cols: ['會員編號', '姓名', '性別', '生日', '手機', '分館', '入會日', '會籍類型', '會籍到期日', '偏好課程'] },
    visits:   { label: '到店紀錄.csv', match: /到店紀錄/, daily: true, cols: ['會員編號', '打卡時間', '分館'], dateCol: '打卡時間' },
    purchase: { label: '會籍購買紀錄.csv', match: /會籍購買/, daily: true, cols: ['單號', '會員編號', '日期', '類型', '原到期日', '會籍到期日'], dateCol: '日期' },
    pt:       { label: '私教上課紀錄.csv', match: /私教上課/, daily: true, cols: ['會員編號', '上課日', '剩餘堂數'], dateCol: '上課日' },
    consent:  { label: '同意與退訂紀錄.csv', match: /同意與退訂|同意/, daily: true, cols: ['會員編號', '日期', '動作'] }, // 異動才有紀錄，不檢查最後日期（AC-10）
    sends:    { label: '發送紀錄（上線前）.csv', match: /發送紀錄/, daily: false, cols: ['發送日', '會員編號', '分館', '觸發', '狀態'], dateCol: '發送日' },
    line:     { label: 'LINE綁定對照表.csv', match: /LINE|綁定/i, daily: false, cols: ['類型', '編號', 'LINE userId'] },
    org:      { label: '分館與人員.xlsx', match: /分館與人員/, daily: false, cols: [] },
  };

  function detectKind(fileName) {
    const isXlsx = /\.xlsx?$/i.test(fileName);
    if (/分館與人員/.test(fileName)) return isXlsx ? 'org' : null;
    if (!/\.csv$/i.test(fileName)) return null; // 其他資料一律用 CSV（例如 到店紀錄.xlsx 是同一份資料的另存版本）
    for (const [k, f] of Object.entries(FILES)) if (f.match.test(fileName)) return k;
    return null;
  }

  function checkColumns(kind, header) {
    const need = FILES[kind].cols;
    return need.filter(c => !header.includes(c));
  }

  function lastDateOf(kind, parsed) {
    const col = FILES[kind].dateCol;
    if (!col) return null;
    let max = null;
    for (const r of parsed.records) {
      const d = U.parseDate(r[col]);
      if (d && (!max || d > max)) max = d;
    }
    return max;
  }

  // ---------- 建立資料索引（步驟 3：清理資料，用會員編號串接） ----------
  function buildDataset(parsed) {
    const members = new Map();
    for (const r of parsed.roster.records) {
      const id = r['會員編號'];
      if (!id) continue;
      const birthday = U.parseDate(r['生日']);
      const join = U.parseDate(r['入會日']);
      const problems = [];
      if (!birthday) problems.push(`生日無法辨識（原始值：${r['生日'] || '空白'}）`);
      if (!join) problems.push(`入會日無法辨識（原始值：${r['入會日'] || '空白'}）`);
      const g = String(r['性別'] || '').trim();
      members.set(id, {
        id, name: r['姓名'] || '', gender: /^(女|F|f|female)/.test(g) ? 'F' : /^(男|M|m|male)/.test(g) ? 'M' : '',
        birthdayRaw: r['生日'], birthday, phoneRaw: r['手機'], phone: U.normPhone(r['手機']),
        branch: r['分館'] || '', join, type: r['會籍類型'] || '', rosterExpire: U.parseDate(r['會籍到期日']),
        course: r['偏好課程'] || '', note: r['櫃台備註'] || '', problems,
      });
    }
    const group = (records, key, map) => {
      const m = new Map();
      records.forEach((r, i) => {
        const id = r[key];
        if (!id) return;
        const v = map(r, i);
        if (!v) return;
        if (!m.has(id)) m.set(id, []);
        m.get(id).push(v);
      });
      return m;
    };
    // 到店：同一天算 1 天（第 4 章「到店天數」），所有分館都算（DATA-05）
    const visitsRaw = group(parsed.visits.records, '會員編號', r => U.parseDate(r['打卡時間']));
    const visits = new Map();
    for (const [id, arr] of visitsRaw) visits.set(id, [...new Set(arr)].sort());
    const purchases = group(parsed.purchase.records, '會員編號', (r, i) => {
      const date = U.parseDate(r['日期']);
      if (!date) return null;
      return { no: r['單號'], date, type: r['類型'], plan: r['方案'] || '', origExpire: U.parseDate(r['原到期日']), newExpire: U.parseDate(r['會籍到期日']), sessions: r['堂數'] || '', order: i };
    });
    for (const arr of purchases.values()) arr.sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order);
    const pt = group(parsed.pt.records, '會員編號', (r, i) => {
      const date = U.parseDate(r['上課日']);
      return date ? { date, remaining: Number(r['剩餘堂數']), order: i } : null;
    });
    const consent = group(parsed.consent.records, '會員編號', (r, i) => {
      const date = U.parseDate(r['日期']);
      return date ? { date, action: r['動作'], source: r['來源'] || '', order: i } : null;
    });
    for (const arr of consent.values()) arr.sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order);

    const preSends = parsed.sends ? parsed.sends.records.map(r => ({
      date: U.parseDate(r['發送日']), memberId: r['會員編號'], branch: r['分館'], trigger: r['觸發'],
      message: r['訊息'] || '', status: r['狀態'] || '', confirmer: r['確認者'] || '', source: '上線前人工發送',
    })).filter(r => r.date && r.memberId) : [];

    const line = new Map();
    const lineStaff = [];
    if (parsed.line) for (const r of parsed.line.records) {
      const uid = r['LINE userId'];
      if (r['類型'] === '會員' && uid) line.set(r['編號'], uid);
      if (r['類型'] === '人員') {
        const raw = r['職務或分館'] || '';
        const m = raw.match(/^(.+?)[（(](.+?)[）)]$/);
        lineStaff.push({ id: r['編號'], name: r['姓名'] || '', role: m ? m[1] : raw, branch: m ? m[2] : '', uid });
      }
    }

    const branches = [...new Set([...members.values()].map(m => m.branch).filter(Boolean))].sort();
    return { members, visits, purchases, pt, consent, preSends, line, lineStaff, branches, org: parsed.org || null };
  }

  // ---------- 判斷用小工具 ----------
  function isMonthly(m) { return /月繳/.test(m.type); }

  // ELG-02、ELG-03：判斷日 D 的會籍到期日
  function expireAt(ds, m, D) {
    if (isMonthly(m)) return { expire: null, source: '月繳無到期日' };
    const ps = (ds.purchases.get(m.id) || []).filter(p => p.type === '入會' || p.type === '續約');
    const before = ps.filter(p => p.date <= D && p.newExpire);
    if (before.length) return { expire: before[before.length - 1].newExpire, source: '購買紀錄' };
    const renew = ps.filter(p => p.type === '續約' && p.origExpire);
    if (renew.length) return { expire: renew[0].origExpire, source: '續約原到期日' };
    return { expire: m.rosterExpire, source: '名冊' };
  }

  // CON-01、CON-07、CON-08：D（含）以前最新一筆同意狀態
  function consentAt(ds, m, D, lineEvents) {
    const recs = (ds.consent.get(m.id) || []).filter(c => c.date <= D).map(c => ({ ...c, kind: 'file' }));
    const evs = (lineEvents || []).filter(e => e.memberId === m.id && e.date <= D)
      .map((e, i) => ({ date: e.date, kind: e.type, order: 1e9 + i, source: e.type === 'block' ? 'LINE 封鎖' : 'LINE 解除封鎖' }));
    const all = [...recs, ...evs].sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order);
    let state = null, lastNonBlock = null, src = '';
    for (const r of all) {
      if (r.kind === 'file') { state = r.action; lastNonBlock = r.action; src = r.source; }
      else if (r.kind === 'block') { state = '退訂'; src = 'LINE 封鎖'; }
      else if (r.kind === 'unblock') { state = lastNonBlock; src = 'LINE 解除封鎖'; }
    }
    const lastDate = all.length ? all[all.length - 1].date : null;
    const sameDay = lastDate ? all.filter(r => r.date === lastDate && r.kind === 'file').length > 1 : false;
    return { state, source: src, sameDay };
  }

  function firstWorkday(ym, holidays) {
    for (let d = 1; d <= 31; d++) {
      const iso = `${ym}-${String(d).padStart(2, '0')}`;
      const wd = U.weekday(iso);
      if (wd >= 1 && wd <= 5 && !holidays.includes(iso)) return iso;
    }
    return null;
  }

  function countDaysInMonth(sortedDates, ym, beforeD) {
    let n = 0;
    for (const d of sortedDates) if (d.startsWith(ym) && d < beforeD) n++;
    return n;
  }

  function lastBefore(sortedDates, D) {
    let r = null;
    for (const d of sortedDates) { if (d < D) r = d; else break; }
    return r;
  }

  // 七天限制依據：發送紀錄（含未綁定與人工發送，不含發送失敗）（CON-04、CON-05、FLOW-06）
  function indexSends(sends) {
    const m = new Map();
    for (const s of sends) {
      if (/發送失敗/.test(s.status)) continue;
      if (!m.has(s.memberId)) m.set(s.memberId, []);
      m.get(s.memberId).push(s.date);
    }
    for (const arr of m.values()) arr.sort();
    return m;
  }

  // ---------- 步驟 4～6：產生某判斷日 D 的每日判斷表（判斷段） ----------
  // opts: { sendIndex, lineEvents, holidays, snapshotDate }
  function judgeDay(ds, D, opts) {
    const y = U.addDays(D, -1);
    const thisMonth = U.monthOf(D);
    const lastM = U.prevMonth(thisMonth), prevM = U.prevMonth(lastM);
    const isFirstWorkday = firstWorkday(thisMonth, opts.holidays) === D;
    const rows = [];
    for (const m of ds.members.values()) {
      const visits = ds.visits.get(m.id) || [];
      const { expire, source } = expireAt(ds, m, D);
      const valid = isMonthly(m) ? true : (expire ? D <= expire : false); // ELG-04：到期日當天仍有效
      const ptAll = ds.pt.get(m.id) || [];
      let expiredButActive = false;
      if (!valid && expire) {
        expiredButActive = visits.some(v => v > expire && v < D) || ptAll.some(p => p.date > expire && p.date < D);
      }
      const con = consentAt(ds, m, D, opts.lineEvents);
      const sentDates = opts.sendIndex.get(m.id) || [];
      const lastSend = lastBefore(sentDates, D);
      const sentIn7 = !!lastSend && U.diffDays(D, lastSend) <= 7;
      const lastVisit = lastBefore(visits, D);
      const lastMonthDays = countDaysInMonth(visits, lastM, D);
      const prevMonthDays = countDaysInMonth(visits, prevM, D);
      const ptY = ptAll.filter(p => p.date === y);
      const ptYesterday = ptY.length > 0;
      const ptRemaining = ptYesterday ? ptY[ptY.length - 1].remaining : null;

      const dataAbnormal = m.problems.length > 0;
      const hit = {};
      if (!dataAbnormal) {
        // TRG-02、DATA-04
        const bmd = m.birthday.slice(5);
        const dmd = D.slice(5);
        const dy = +D.slice(0, 4);
        hit['生日'] = bmd === dmd || (bmd === '02-29' && dmd === '02-28' && !U.isLeap(dy));
        // TRG-03
        hit['會籍到期'] = !isMonthly(m) && !!expire && expire === U.addDays(D, 14);
        // TRG-04
        hit['新會員'] = m.join === U.addDays(D, -7);
        // TRG-05
        hit['私教剩2堂'] = ptYesterday && ptRemaining === 2;
        // TRG-06、TRG-07
        hit['沉睡'] = lastVisit ? lastVisit === U.addDays(D, -30) : m.join === U.addDays(D, -30);
        // TRG-08、TRG-09
        hit['到店減半'] = isFirstWorkday && prevMonthDays >= 4 && lastMonthDays <= prevMonthDays / 2;
      } else {
        TRIGGERS.forEach(t => { hit[t] = false; });
      }
      const triggers = TRIGGERS.filter(t => hit[t]);
      const selected = triggers[0] || '';
      // PRI-02（資料異常最先，DATA-07）
      let reason = '';
      if (dataAbnormal) reason = '資料異常';
      else if (!valid) reason = '會籍失效';
      else if (con.state === '退訂') reason = '已退訂';
      else if (con.state !== '同意行銷') reason = '未同意';
      else if (sentIn7) reason = '七天內已發';
      let paused = !dataAbnormal && con.sameDay; // CON-03
      const canSend = triggers.length > 0 && !reason && !paused;
      rows.push({
        判斷日: D, 快照日期: opts.snapshotDate || D, 會員編號: m.id, 分館: m.branch, 會籍類型: m.type,
        資料異常: dataAbnormal ? '是：' + m.problems.join('；') : '否',
        會籍到期日: expire || '', 到期日來源: source, 會籍有效: valid ? '是' : '否',
        過期但仍到店: expiredButActive ? '是' : '否',
        同意狀態: con.state || '（無紀錄）', 同日多筆: con.sameDay ? '是' : '否',
        最近一次關懷日: lastSend || '', 七天內已發: sentIn7 ? '是' : '否',
        最後到店日: lastVisit || '', 上個月到店天數: lastMonthDays, 前一個月到店天數: prevMonthDays,
        昨天上私教: ptYesterday ? '是' : '否', 昨天最後剩餘堂數: ptRemaining ?? '',
        符合生日: hit['生日'] ? '是' : '否', 符合會籍到期: hit['會籍到期'] ? '是' : '否', 符合新會員: hit['新會員'] ? '是' : '否',
        符合私教剩2堂: hit['私教剩2堂'] ? '是' : '否', 符合沉睡: hit['沉睡'] ? '是' : '否', 符合到店減半: hit['到店減半'] ? '是' : '否',
        符合的觸發: triggers.join('、'), 選定觸發: selected,
        可發: canSend ? '是' : '否',
        沒發原因: triggers.length ? (paused && !reason ? '同日多筆待確認' : reason) : '',
        優先順序較低的觸發: canSend ? triggers.slice(1).join('、') : '',
        LINE綁定: ds.line.has(m.id) ? '是' : '否',
        // 內部使用（不輸出）
        _triggers: triggers, _paused: paused,
      });
    }
    return rows;
  }

  const JUDGE_COLS = ['判斷日', '快照日期', '會員編號', '分館', '會籍類型', '資料異常', '會籍到期日', '到期日來源', '會籍有效', '過期但仍到店', '同意狀態', '同日多筆', '最近一次關懷日', '七天內已發', '最後到店日', '上個月到店天數', '前一個月到店天數', '昨天上私教', '昨天最後剩餘堂數', '符合生日', '符合會籍到期', '符合新會員', '符合私教剩2堂', '符合沉睡', '符合到店減半', '符合的觸發', '選定觸發', '可發', '沒發原因', '優先順序較低的觸發', 'LINE綁定'];
  const FILL_COLS = ['發送來源', 'AI 原始文案', '是否人工修改', '專員動作', '確認者', '發送前檢查結果', '回填沒發原因', '實際發送觸發', '發送狀態', '成效判定日', '成效結果', '判定依據', '與實際發送不一致'];

  // ---------- 步驟 9（FLOW-05）：發送前用最新資料重新檢查 ----------
  function precheck(ds, memberId, D, opts) {
    const rows = judgeDay({ ...ds, members: new Map([[memberId, ds.members.get(memberId)]]) }, D, opts);
    const r = rows[0];
    let reason = '';
    if (r.資料異常 !== '否') reason = '資料異常';
    else if (r.會籍有效 !== '是') reason = '會籍失效';
    else if (r.同意狀態 === '退訂') reason = '已退訂';
    else if (r.同意狀態 !== '同意行銷') reason = '未同意';
    else if (r.七天內已發 === '是') reason = '七天內已發';
    return reason ? { ok: false, reason } : { ok: true };
  }

  // ---------- 步驟 13：成效判定（EFF） ----------
  function effectOf(ds, send, D) {
    if (/發送失敗/.test(send.status)) return { result: '不計', due: '', basis: '發送失敗不算發過（EFF-08）' };
    const yday = U.addDays(D, -1);
    const s = send.date;
    if (send.trigger === '會籍到期') {
      const m = ds.members.get(send.memberId);
      const due = m ? expireAt(ds, m, s).expire : null;
      if (!due) return { result: '觀察中', due: '', basis: '查無到期日' };
      const p = (ds.purchases.get(send.memberId) || []).find(p => p.type === '續約' && p.date >= s && p.date <= due && p.date <= yday);
      if (p) return { result: '有效', due, basis: `${p.date} 續約（單號 ${p.no}）` };
      return due <= yday ? { result: '無效', due, basis: '到期日前未續約' } : { result: '觀察中', due, basis: '判定日未到' };
    }
    const start = U.addDays(s, 1), due = U.addDays(s, 14); // EFF-04
    if (send.trigger === '私教剩2堂') {
      const p = (ds.purchases.get(send.memberId) || []).find(p => /私教/.test(p.type) && p.date >= start && p.date <= due && p.date <= yday);
      if (p) return { result: '有效', due, basis: `${p.date} 加購私教（單號 ${p.no}）` };
      return due <= yday ? { result: '無效', due, basis: '14 天內未加購私教' } : { result: '觀察中', due, basis: '判定日未到' };
    }
    const v = (ds.visits.get(send.memberId) || []).find(d => d >= start && d <= due && d <= yday);
    if (v) return { result: '有效', due, basis: `${v} 打卡` };
    return due <= yday ? { result: '無效', due, basis: '14 天內未打卡' } : { result: '觀察中', due, basis: '判定日未到' };
  }

  // ---------- 步驟 17（RPT-11）：上線前月份重算 ----------
  function recomputeMonth(ds, ym, opts) {
    const days = U.daysInMonth(ym);
    const actualSends = ds.preSends.filter(s => s.date.startsWith(ym));
    const sendIndex = indexSends(ds.preSends);
    const actualBy = new Map(actualSends.map(s => [s.date + '|' + s.memberId, s]));
    const dayRows = [];
    const wrong = [], missed = [], lower = [];
    let eligiblePersonDays = 0, sentCount = 0;
    for (let d = 1; d <= days; d++) {
      const D = `${ym}-${String(d).padStart(2, '0')}`;
      const rows = judgeDay(ds, D, { ...opts, sendIndex, snapshotDate: opts.snapshotDate });
      for (const r of rows) {
        const a = actualBy.get(D + '|' + r.會員編號);
        const fill = {};
        if (a) {
          fill.發送來源 = '上線前人工發送';
          fill.實際發送觸發 = a.trigger;
          fill.發送狀態 = a.status === '已發送' ? '人工發送' : a.status;
          fill.確認者 = a.confirmer;
          if (r.可發 !== '是') { fill.與實際發送不一致 = '錯發：不該發'; wrong.push({ ...a, kind: '不該發', detail: r.沒發原因 || '當天不符合任何關懷' }); }
          else if (a.trigger !== r.選定觸發) { fill.與實際發送不一致 = '錯發：觸發不同'; wrong.push({ ...a, kind: '觸發不同', detail: `判斷段選定「${r.選定觸發}」` }); }
          else fill.與實際發送不一致 = '否';
        } else if (r.可發 === '是') {
          fill.回填沒發原因 = '上線前未發';
          fill.與實際發送不一致 = '漏發';
          missed.push({ date: D, memberId: r.會員編號, branch: r.分館, trigger: r.選定觸發 });
        }
        if (r._triggers.length) {
          eligiblePersonDays++;
          if (r.可發 === '是' && a) lower.push(...r._triggers.slice(1).map(t => ({ date: D, branch: r.分館, trigger: t })));
        }
        if (r._triggers.length || a) dayRows.push({ ...r, ...fill });
      }
    }
    sentCount = actualSends.length;
    return { ym, actualSends, dayRows, wrong, missed, lower, eligiblePersonDays, sentCount };
  }

  // ---------- 步驟 14（RPT）：月報數字 ----------
  // sends: 當月發送紀錄（已對應發送狀態）；rows: 當月每天判斷表中「符合至少一種」或有發送的列
  function monthlyReport(ds, { ym, sends, rows, asOf, branch, lower, wrong, missed, preLaunch, snapshotDate }) {
    const inB = x => !branch || x.branch === branch || x.分館 === branch;
    const S = sends.filter(inB).map(s => ({ ...s, eff: effectOf(ds, s, asOf) }));
    const counted = S.filter(s => s.eff.result !== '不計');
    const agg = list => {
      const eff = list.filter(s => s.eff.result === '有效').length;
      const inv = list.filter(s => s.eff.result === '無效').length;
      const obs = list.filter(s => s.eff.result === '觀察中').length;
      return { sent: list.length, eff, inv, obs, rate: eff + inv ? Math.round(eff * 1000 / (eff + inv)) / 10 : null };
    };
    const branches = branch ? [branch] : ds.branches;
    const byTrigger = TRIGGERS.map(t => ({ trigger: t, ...agg(counted.filter(s => s.trigger === t)) }));
    const byBranch = branches.map(b => ({ branch: b, ...agg(counted.filter(s => s.branch === b)) }));
    const matrix = TRIGGERS.map(t => ({ trigger: t, cells: branches.map(b => agg(counted.filter(s => s.trigger === t && s.branch === b))) }));
    const total = agg(counted);
    const statuses = preLaunch ? ['人工發送'] : ['已發送', '人工發送', '未綁定'];
    const byStatus = statuses.map(st => ({ status: st, ...agg(counted.filter(s => s.status === st)) }));
    const failed = S.filter(s => s.eff.result === '不計').length;
    // 沒發原因：一人一天算 1 人次（RPT-10）
    const reasonMap = new Map();
    for (const r of rows.filter(inB)) {
      if (!r._triggers || !r._triggers.length) continue;
      let reason = r.可發 === '是' ? (r.回填沒發原因 || '') : r.沒發原因;
      if (r.可發 !== '是' && r.發送狀態) continue; // 錯發：算發送，不算沒發
      if (!reason) continue;
      if (!reasonMap.has(reason)) reasonMap.set(reason, { reason, perBranch: {}, n: 0, people: new Set() });
      const o = reasonMap.get(reason);
      o.n++; o.people.add(r.會員編號);
      o.perBranch[r.分館] = (o.perBranch[r.分館] || 0) + 1;
    }
    const order = [...NOSEND_ORDER, '同日多筆待確認', '人工移除', '未確認', '發送前檢查擋下', '當天未上傳資料', '上線前未發'];
    const noSend = [...reasonMap.values()].sort((a, b) => order.indexOf(a.reason) - order.indexOf(b.reason))
      .map(o => ({ reason: o.reason, n: o.n, people: o.people.size, perBranch: branches.map(b => o.perBranch[b] || 0) }));
    const eligible = rows.filter(inB).filter(r => r._triggers && r._triggers.length).length;
    const noSendTotal = noSend.reduce((s, r) => s + r.n, 0);
    return {
      ym, asOf, branch, branches, byTrigger, byBranch, matrix, total, byStatus, failed, noSend, noSendTotal, eligible,
      lowerCount: (lower || []).filter(inB).length,
      wrong: (wrong || []).filter(inB), missedCount: (missed || []).filter(inB).length,
      preLaunch, snapshotDate, sends: S,
    };
  }

  return {
    TRIGGERS, NOSEND_ORDER, FILES, JUDGE_COLS, FILL_COLS, detectKind, checkColumns, lastDateOf, buildDataset,
    expireAt, consentAt, firstWorkday, indexSends, judgeDay, precheck, effectOf, recomputeMonth, monthlyReport,
  };
})();
