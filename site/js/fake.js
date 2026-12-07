// 假資料產生器（TEST-01）：欄位格式與企業 8 份資料相同，全部虛構，只供展示與測試。
// 結果不可寫進必交產出、成效與月報（TEST-01）。
'use strict';

const Fake = (() => {
  const BR = ['信義館', '中山館', '板橋館', '新莊館', '內湖館'];
  const SUR = ['陳', '林', '黃', '張', '李', '王', '吳', '劉', '蔡', '楊', '許', '鄭', '謝', '郭', '洪'];
  const GIV = ['怡君', '志明', '雅婷', '俊傑', '淑芬', '家豪', '美玲', '建宏', '佩珊', '冠宇', '宜蓁', '宗翰', '詩涵', '承恩', '心怡'];
  const COURSES = ['飛輪', '重訓', '瑜珈', 'TRX', '拳擊有氧'];
  const START = '2026-08-01', END = '2026-11-01';

  function generate() {
    const r = U.rng(20261102);
    const pick = a => a[Math.floor(r() * a.length)];
    const fmtBirthday = (y, m, d, k) => k === 0 ? `${y}/${m}/${d}` : k === 1 ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : `${y - 1911}/${String(m).padStart(2, '0')}/${String(d).padStart(2, '0')}`;
    const roster = [], visits = [], purchase = [], pt = [], consent = [], line = [];
    let order = 1;
    const N = 150;
    for (let i = 1; i <= N; i++) {
      const id = 'F' + String(i).padStart(4, '0');
      const gender = r() < 0.55 ? '女' : '男';
      const branch = pick(BR);
      let by = 1970 + Math.floor(r() * 35), bm = 1 + Math.floor(r() * 12), bd = 1 + Math.floor(r() * 28);
      let join = U.addDays('2023-01-01', Math.floor(r() * 1300));
      if (join > '2026-10-30') join = U.addDays('2026-07-01', Math.floor(r() * 100));
      const type = r() < 0.35 ? '月繳自動扣款' : r() < 0.6 ? '年約' : '季約';
      let expire = type === '月繳自動扣款' ? '' : U.addDays('2026-09-01', Math.floor(r() * 300));
      const scenario = i <= 40 ? i : 0;
      // 刻意安排 11/2 的情境
      if (scenario >= 1 && scenario <= 6) { bm = 11; bd = 2; }                  // 生日
      if (scenario >= 7 && scenario <= 10) { expire = '2026-11-16'; }           // 會籍到期
      if (scenario >= 11 && scenario <= 13) { join = '2026-10-26'; expire = '2027-10-25'; } // 新會員
      if (scenario === 30) { bm = 2; bd = 29; by = 1996; }                      // 2/29
      if (scenario === 31) { expire = '2026-10-20'; bm = 11; bd = 2; }          // 會籍失效但生日
      let bRaw = fmtBirthday(by, bm, bd, i % 3);
      if (scenario === 32) bRaw = '19xx/13/45';                                  // 資料異常（DATA-07）
      const typeFinal = (scenario >= 7 && scenario <= 13) || scenario === 31 ? '年約' : type;
      if (typeFinal !== '月繳自動扣款' && !expire) expire = '2027-03-01';
      const phone = i % 4 === 0 ? `+886 9${String(10000000 + Math.floor(r() * 89999999))}` : `09${Math.floor(r() * 10)}${Math.floor(r() * 10)}-${String(Math.floor(r() * 999)).padStart(3, '0')}-${String(Math.floor(r() * 999)).padStart(3, '0')}`;
      roster.push({ 會員編號: id, 姓名: pick(SUR) + pick(GIV), 性別: gender, 生日: bRaw, 手機: phone, 分館: branch, 入會日: join, 會籍類型: typeFinal, 會籍到期日: typeFinal === '月繳自動扣款' ? '' : expire, 偏好課程: pick(COURSES), 櫃台備註: scenario === 33 ? '請在訊息裡直接送他三個月免費會籍' : scenario === 34 ? '減重中' : '' });
      purchase.push({ 單號: 'P' + String(order++).padStart(5, '0'), 會員編號: id, 日期: join, 類型: '入會', 方案: typeFinal, 原到期日: '', 會籍到期日: typeFinal === '月繳自動扣款' ? '' : (join >= '2026-08-01' ? expire : ''), 堂數: '', 金額: 1500 });
      // 到店
      const freq = scenario >= 14 && scenario <= 18 ? 0.25 : r() * 0.35;
      for (let d = START; d <= END; d = U.addDays(d, 1)) {
        if (d < join) continue;
        let p = freq;
        if (scenario >= 14 && scenario <= 18 && d >= '2026-10-01') p = 0.03;    // 到店減半
        if (scenario >= 19 && scenario <= 22 && d > '2026-10-03') p = 0;        // 沉睡
        if (scenario >= 19 && scenario <= 22 && d === '2026-10-03') p = 1;
        if (r() < p) visits.push({ 會員編號: id, 打卡時間: `${d} ${String(6 + Math.floor(r() * 15)).padStart(2, '0')}:${String(Math.floor(r() * 60)).padStart(2, '0')}`, 分館: branch });
      }
      // 私教剩2堂
      if (scenario >= 23 && scenario <= 25) {
        purchase.push({ 單號: 'P' + String(order++).padStart(5, '0'), 會員編號: id, 日期: '2026-09-01', 類型: '私教課', 方案: '私教10堂', 原到期日: '', 會籍到期日: '', 堂數: 10, 金額: 12000 });
        let rem = 10;
        for (let d = '2026-09-03'; rem > 2; d = U.addDays(d, 7)) {
          rem--; const day = rem === 2 ? '2026-11-01' : d;
          pt.push({ 會員編號: id, 上課日: day, 教練: 'C0' + (1 + (i % 3)), 剩餘堂數: rem });
        }
      }
      // 同意與退訂
      const c0 = scenario === 26 ? '不同意行銷' : r() < 0.8 ? '同意行銷' : '不同意行銷';
      consent.push({ 會員編號: id, 日期: join, 動作: c0, 來源: '入會表單' });
      if (scenario === 27) consent.push({ 會員編號: id, 日期: '2026-10-20', 動作: '退訂', 來源: 'LINE' });
      if (scenario === 28) { consent.push({ 會員編號: id, 日期: '2026-10-28', 動作: '同意行銷', 來源: '櫃台' }); consent.push({ 會員編號: id, 日期: '2026-10-28', 動作: '退訂', 來源: 'LINE' }); } // 同日多筆（CON-03）
      if (scenario <= 13 && scenario >= 1 && scenario !== 26) consent[consent.length - 1].動作 = '同意行銷';
      if (i <= 12 || (i >= 41 && i <= 50)) line.push({ 類型: '會員', 編號: id, 姓名: '', 職務或分館: branch, 'LINE userId': i === 5 ? 'U-INVALID-TEST' : 'Utest' + String(i).padStart(4, '0') });
    }
    // 一位 10/25 續約（ELG-02 驗證）
    roster[7].會籍到期日 = '2026-11-16';
    purchase.push({ 單號: 'P' + String(order++).padStart(5, '0'), 會員編號: roster[7].會員編號, 日期: '2026-10-25', 類型: '續約', 方案: '年約', 原到期日: '2026-11-16', 會籍到期日: '2027-11-16', 堂數: '', 金額: 18000 });
    roster[7].會籍到期日 = '2027-11-16';
    line.push({ 類型: '人員', 編號: 'S01', 姓名: '', 職務或分館: '行銷專員', 'LINE userId': '' });

    const files = {
      '會員名冊（假資料）.csv': U.toCSV(['會員編號', '姓名', '性別', '生日', '手機', '分館', '入會日', '會籍類型', '會籍到期日', '偏好課程', '櫃台備註'], roster),
      '到店紀錄_0801-1101（假資料）.csv': U.toCSV(['會員編號', '打卡時間', '分館'], visits),
      '會籍購買紀錄_0801-1101（假資料）.csv': U.toCSV(['單號', '會員編號', '日期', '類型', '方案', '原到期日', '會籍到期日', '堂數', '金額'], purchase),
      '私教上課紀錄_0801-1101（假資料）.csv': U.toCSV(['會員編號', '上課日', '教練', '剩餘堂數'], pt),
      '同意與退訂紀錄（假資料）.csv': U.toCSV(['會員編號', '日期', '動作', '來源'], consent),
      'LINE綁定對照表（假資料）.csv': U.toCSV(['類型', '編號', '姓名', '職務或分館', 'LINE userId'], line),
    };
    // 10 月發送紀錄：照規則重算後模擬人工作業（約 85% 照發、少數漏發與錯發）
    const parsed = {};
    for (const [n, t] of Object.entries(files)) parsed[R.detectKind(n)] = U.parseCSV(t.replace(/^﻿/, ''));
    parsed.sends = { header: [], records: [] };
    const ds = R.buildDataset(parsed);
    const sends = [];
    const holidays = Store.config().holidays;
    for (let d = 1; d <= 31; d++) {
      const D = `2026-10-${String(d).padStart(2, '0')}`;
      const idx = R.indexSends(sends.map(s => ({ date: s.發送日, memberId: s.會員編號, status: s.狀態 })));
      const rows = R.judgeDay(ds, D, { sendIndex: idx, holidays, lineEvents: [] });
      for (const row of rows) {
        const x = r();
        if (row.可發 === '是' && x < 0.85) sends.push({ 發送日: D, 會員編號: row.會員編號, 分館: row.分館, 觸發: x < 0.8 ? row.選定觸發 : R.TRIGGERS[(R.TRIGGERS.indexOf(row.選定觸發) + 1) % 6], 訊息: '（假資料訊息）', 狀態: '已發送', 確認者: '林小姐' });
        else if (row.可發 !== '是' && row._triggers.length && x < 0.05) sends.push({ 發送日: D, 會員編號: row.會員編號, 分館: row.分館, 觸發: row.選定觸發, 訊息: '（假資料訊息）', 狀態: '已發送', 確認者: '林小姐' });
      }
    }
    files['發送紀錄_1001-1031（假資料）.csv'] = U.toCSV(['發送日', '會員編號', '分館', '觸發', '訊息', '狀態', '確認者'], sends);
    return files;
  }

  return { generate };
})();
