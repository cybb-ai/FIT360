// AI（Gemini）只產生文字：每日文案（MSG-11）與月報三點觀察（RPT-06）。
// 沒設定 API 金鑰時，改用「本機示範產生器」（非 AI），畫面會標示。
'use strict';

const AI = (() => {
  function cfg() { return Store.config(); }

  async function gemini(prompt) {
    const { geminiKey, geminiModel } = cfg();
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.8 } }),
    });
    if (!res.ok) throw new Error(`Gemini 回傳 ${res.status}`);
    const j = await res.json();
    return (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
  }

  function enabled() { return !!cfg().geminiKey; }

  // MSG-06、MSG-11：交給 AI 的只有 姓氏稱謂、分館、偏好課程、觸發代碼、優惠
  function msgPrompt(input) {
    return [
      '你是健身房行銷文案助理。請用繁體中文寫一則 LINE 關懷訊息的「問候與邀請」。',
      `稱謂：${input.sal}`, `分館：${input.branch}`, `偏好課程：${input.course || '（無）'}`,
      `關懷類型：${input.trigger}`,
      '規則：',
      `1. 開頭必須是「${input.sal}」。`,
      '2. 在適當位置放入「{優惠}」這個佔位字一次，不要自己寫任何優惠、折扣、期限或日期。',
      '3. 可以提到分館與偏好課程；不要說「您常上的」，改說「分館的某某課」。',
      '4. 不可提到健康、病史、體重、減重、瘦身、療效等字詞，也不可提到其他人。',
      '5. 不要寫退訂句，系統會自動加上。全文（含優惠）80 字以內，親切自然，像寫給本人。',
      '只輸出訊息本身，不要加引號或說明。',
    ].join('\n');
  }

  // 本機示範產生器（非 AI）：依類型挑句子，attempt 不同句型不同
  const LOCAL = {
    '生日': ['{稱謂}生日快樂！{分館}祝您新的一歲活力滿滿，送您{優惠}，期待在{課程}課看到您！', '{稱謂}，今天是您的生日！{分館}準備了{優惠}，歡迎來上喜歡的{課程}課慶祝一下！'],
    '會籍到期': ['{稱謂}您好，您在{分館}的會籍再兩週就到期了，現在{優惠}，{課程}課的位子幫您留著喔！', '{稱謂}，提醒您{分館}會籍兩週後到期，{優惠}，一起繼續運動吧！'],
    '新會員': ['{稱謂}歡迎加入{分館}！第一週還習慣嗎？送您{優惠}，{課程}課有問題隨時問我們。', '{稱謂}您好，加入{分館}一週了，送您{優惠}，期待在{課程}課見到您！'],
    '私教剩2堂': ['{稱謂}您好，您的私教課剩最後 2 堂了，現在{優惠}，教練會繼續陪您練習！', '{稱謂}，私教課只剩 2 堂囉！{分館}現在{優惠}，歡迎和教練預約下一階段。'],
    '沉睡': ['{稱謂}好久不見！{分館}的{課程}課一直等您回來，{優惠}，有空回來動一動哦！', '{稱謂}最近比較忙嗎？{分館}想念您，{優惠}，歡迎回來上{課程}課！'],
    '到店減半': ['{稱謂}最近比較少在{分館}看到您，送您{優惠}，{課程}課等您回來！', '{稱謂}您好，{分館}的{課程}課還有位子喔，送您{優惠}，有空來動一動！'],
  };
  function localDraft(input, attempt) {
    const arr = LOCAL[input.trigger] || LOCAL['沉睡'];
    return arr[attempt % arr.length]
      .replace(/\{稱謂\}/g, input.sal).replace(/\{分館\}/g, input.branch)
      .replace(/\{課程\}/g, input.course || '團體').replace(/\{優惠\}/g, '{優惠}');
  }

  // 組成完整訊息：系統帶入優惠（MSG-01）與結尾退訂句（MSG-08）
  function compose(body, input) {
    const c = cfg();
    let t = String(body || '').trim().replace(/^["「『]|["」』]$/g, '');
    t = t.replace('{優惠}', input.offer);
    if (!t.endsWith(c.unsubscribe)) t = t.replace(/\s+$/, '') + c.unsubscribe;
    return t;
  }

  // MSG-10／MSG-11 自動檢查
  function check(text, input) {
    const c = cfg();
    const issues = [];
    if (/\{優惠\}/.test(text)) issues.push('優惠佔位字未帶入');
    if (!text.includes(input.offer)) issues.push('優惠與設定不一致');
    // 出現設定以外的優惠字樣（例如自行加碼）
    const rest = text.split(input.offer).join('');
    const otherOffers = Object.values(c.offers).filter(o => o !== input.offer && rest.includes(o));
    if (otherOffers.length) issues.push('出現其他類型的優惠');
    if (/(\d+|[一二三四五六七八九十兩]+)\s*折/.test(rest)) issues.push('出現設定以外的折扣');
    if (/免費.{0,6}(個月|天)/.test(rest)) issues.push('出現設定以外的優惠');
    const hw = c.healthWords.filter(w => w && text.includes(w));
    if (hw.length) issues.push('含健康／體重相關字詞：' + hw.join('、'));
    const len = [...text].length;
    if (len > c.maxLength) issues.push(`超過 ${c.maxLength} 字（${len} 字）`);
    if (!text.startsWith(input.sal)) issues.push(`開頭不是「${input.sal}」`);
    if (!text.endsWith(c.unsubscribe)) issues.push('結尾缺少退訂句');
    return issues;
  }

  function template(input) {
    return compose(cfg().templates[input.trigger].replace(/\{稱謂\}/g, input.sal).replace(/\{分館\}/g, input.branch).replace(/\{課程\}/g, input.course || '團體'), input);
  }

  // MSG-12：不通過時重新產生最多 2 次，仍不通過改用範本
  async function produce(input) {
    const log = [];
    const useAI = enabled();
    for (let attempt = 0; attempt <= 2; attempt++) {
      let body;
      try { body = useAI ? await gemini(msgPrompt(input)) : localDraft(input, attempt); }
      catch (e) { log.push({ attempt, text: '', issues: ['AI 呼叫失敗：' + e.message] }); continue; }
      const text = compose(body, input);
      const issues = check(text, input);
      log.push({ attempt, text, issues });
      if (!issues.length) return { text, log, usedTemplate: false, engine: useAI ? 'Gemini' : '本機示範產生器' };
    }
    return { text: template(input), log, usedTemplate: true, engine: useAI ? 'Gemini' : '本機示範產生器' };
  }

  // ---------- 月報觀察（RPT-06）：只拿不含個資的彙總表 ----------
  function summaryForAI(rep) {
    const lines = [];
    lines.push(`月份：${rep.ym}；範圍：${rep.branch || '全館'}`);
    lines.push(`整體：發送 ${rep.total.sent} 則，有效 ${rep.total.eff}，無效 ${rep.total.inv}，觀察中 ${rep.total.obs}，成效率 ${rep.total.rate ?? '不適用'}${rep.total.rate !== null ? '%' : ''}`);
    rep.byTrigger.forEach(r => lines.push(`${r.trigger}：發送 ${r.sent}，有效 ${r.eff}，無效 ${r.inv}，觀察中 ${r.obs}，成效率 ${r.rate ?? '不適用'}${r.rate !== null ? '%' : ''}`));
    if (!rep.branch) rep.byBranch.forEach(r => lines.push(`${r.branch}：發送 ${r.sent}，有效 ${r.eff}，成效率 ${r.rate ?? '不適用'}${r.rate !== null ? '%' : ''}`));
    rep.noSend.forEach(r => lines.push(`沒發原因 ${r.reason}：${r.n} 人次`));
    return lines.join('\n');
  }

  function localObservations(rep) {
    const decided = rep.byTrigger.filter(r => r.rate !== null).sort((a, b) => b.rate - a.rate);
    const o = [];
    o.push(`本月共發送 ${rep.total.sent} 則，已看得出結果的成效率為 ${rep.total.rate ?? '不適用'}${rep.total.rate !== null ? '%' : ''}，另有 ${rep.total.obs} 則仍在觀察中。`);
    if (decided.length >= 2) o.push(`「${decided[0].trigger}」成效率最高（${decided[0].rate}%），「${decided[decided.length - 1].trigger}」最低（${decided[decided.length - 1].rate}%），可檢討後者的時機與優惠。`);
    else o.push('本月已判定的類型不足兩種，暫不比較各類型成效。');
    const top = rep.noSend.slice().sort((a, b) => b.n - a.n)[0];
    o.push(top ? `沒發原因以「${top.reason}」最多（${top.n} 人次），可評估是否需要與會員重新確認行銷同意。` : '本月沒有沒發紀錄。');
    return o;
  }

  async function observations(rep) {
    if (!enabled()) return { obs: localObservations(rep), engine: '本機示範產生器' };
    const prompt = '你是健身房行銷分析助理。以下是程式算好的月報彙總表（不含個資）。請用繁體中文寫三點觀察，每點一行、以「- 」開頭。觀察中出現的每個數字都必須和表上完全一樣，不要自己計算新數字或百分比。\n\n' + summaryForAI(rep);
    const text = await gemini(prompt);
    const obs = text.split('\n').map(s => s.replace(/^\s*[-•\d.、]+\s*/, '').trim()).filter(Boolean).slice(0, 3);
    return { obs, engine: 'Gemini' };
  }

  // RPT-07：觀察裡的數字都出現在表上？
  function checkNumbers(obs, rep) {
    const allowed = new Set();
    const add = v => { if (v !== null && v !== undefined && v !== '') allowed.add(String(v)); };
    const addAgg = a => [a.sent, a.eff, a.inv, a.obs, a.rate].forEach(add);
    addAgg(rep.total); rep.byTrigger.forEach(addAgg); rep.byBranch.forEach(addAgg); rep.byStatus.forEach(addAgg);
    rep.matrix.forEach(m => m.cells.forEach(addAgg));
    rep.noSend.forEach(r => { add(r.n); add(r.people); r.perBranch.forEach(add); });
    add(rep.noSendTotal); add(rep.eligible); add(rep.lowerCount); add(rep.missedCount); add(rep.wrong.length);
    // 月份與觸發代碼裡的數字（例如 10 月、私教剩2堂）不算
    add(+rep.ym.slice(5)); add(rep.ym.slice(5)); add(rep.ym.slice(0, 4)); add(14);
    const bad = [];
    obs.forEach(o => (o.replace(/私教剩2堂/g, '').match(/\d+(\.\d+)?/g) || []).forEach(n => {
      if (!allowed.has(n) && !allowed.has(String(+n))) bad.push(n);
    }));
    return bad;
  }

  return { enabled, produce, check, compose, template, observations, checkNumbers, summaryForAI };
})();
