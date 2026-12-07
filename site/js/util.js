// 工具：CSV 解析、日期、IndexedDB 儲存（技術說明）
'use strict';

const U = (() => {
  // ---------- 文字編碼：UTF-8（含 BOM）優先，失敗改 Big5 ----------
  function decode(buf) {
    const bytes = new Uint8Array(buf);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, '');
    } catch (e) {
      return new TextDecoder('big5').decode(bytes);
    }
  }

  // ---------- CSV ----------
  function parseCSV(text) {
    const rows = [];
    let row = [], field = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; } else q = false;
        } else field += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field); field = '';
        if (row.length > 1 || row[0] !== '') rows.push(row);
        row = [];
      } else field += c;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    if (!rows.length) return { header: [], records: [] };
    const header = rows[0].map(h => h.trim());
    const records = rows.slice(1).map(r => {
      const o = {};
      header.forEach((h, i) => { o[h] = (r[i] ?? '').trim(); });
      return o;
    });
    return { header, records };
  }

  function toCSV(header, records) {
    const esc = v => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    return '﻿' + [header.map(esc).join(','), ...records.map(r => header.map(h => esc(r[h])).join(','))].join('\r\n');
  }

  function download(name, text, type = 'text/csv;charset=utf-8') {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ---------- 日期（一律用 'YYYY-MM-DD' 字串，UTC 計算避免時區誤差） ----------
  // 支援 1990/3/5、1990-03-05、79/03/05（民國）、2026-10-01 08:12:00、2026/10/01 上午 08:12
  function parseDate(raw) {
    if (raw === null || raw === undefined) return null;
    const s = String(raw).trim();
    if (!s) return null;
    const m = s.match(/^(\d{2,4})[\/\-.年](\d{1,2})[\/\-.月](\d{1,2})/);
    if (!m) return null;
    let y = +m[1];
    if (m[1].length <= 3) y += 1911; // 民國年（DATA-02）
    const mo = +m[2], d = +m[3];
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    const iso = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const dt = new Date(iso + 'T00:00:00Z');
    if (isNaN(dt) || dt.toISOString().slice(0, 10) !== iso) return null;
    return iso;
  }

  function addDays(iso, n) {
    const d = new Date(iso + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  function diffDays(a, b) { return Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86400000); }
  function weekday(iso) { return new Date(iso + 'T00:00:00Z').getUTCDay(); } // 0=日
  function monthOf(iso) { return iso.slice(0, 7); }
  function prevMonth(ym) {
    let [y, m] = ym.split('-').map(Number);
    m -= 1; if (m === 0) { m = 12; y -= 1; }
    return `${y}-${String(m).padStart(2, '0')}`;
  }
  function daysInMonth(ym) {
    const [y, m] = ym.split('-').map(Number);
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
  }
  function isLeap(y) { return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0; }
  function slash(iso) { return iso ? iso.replace(/-/g, '/') : ''; }
  function md(iso) { return iso ? `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}` : ''; }
  const WD = ['日', '一', '二', '三', '四', '五', '六'];
  function withWd(iso) { return `${iso}（${WD[weekday(iso)]}）`; }

  // 手機：去掉空白、橫線，+886 改成 0（DATA-02）
  function normPhone(raw) {
    let s = String(raw || '').replace(/[\s\-()]/g, '');
    if (s.startsWith('+886')) s = '0' + s.slice(4);
    else if (s.startsWith('886')) s = '0' + s.slice(3);
    if (/^9\d{8}$/.test(s)) s = '0' + s;
    return /^09\d{8}$/.test(s) ? s : null;
  }

  // ---------- 可重現的亂數 ----------
  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ---------- IndexedDB（原始快照與判斷表存在瀏覽器） ----------
  const DB_NAME = 'fit360-care', STORE = 'kv';
  let dbp = null;
  function db() {
    if (!dbp) dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return dbp;
  }
  async function idbGet(key) {
    const d = await db();
    return new Promise((res, rej) => {
      const r = d.transaction(STORE).objectStore(STORE).get(key);
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  }
  async function idbSet(key, val) {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction(STORE, 'readwrite');
      t.objectStore(STORE).put(val, key);
      t.oncomplete = () => res(); t.onerror = () => rej(t.error);
    });
  }
  async function idbKeys() {
    const d = await db();
    return new Promise((res, rej) => {
      const r = d.transaction(STORE).objectStore(STORE).getAllKeys();
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  }
  async function idbClear() {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction(STORE, 'readwrite');
      t.objectStore(STORE).clear();
      t.oncomplete = () => res(); t.onerror = () => rej(t.error);
    });
  }

  function h(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function pct(n, d) { return d ? (Math.round(n * 1000 / d) / 10).toFixed(1) + '%' : '不適用'; }

  return {
    decode, parseCSV, toCSV, download, parseDate, addDays, diffDays, weekday, monthOf, prevMonth,
    daysInMonth, isLeap, slash, md, withWd, normPhone, rng, idbGet, idbSet, idbKeys, idbClear, h, pct,
  };
})();
