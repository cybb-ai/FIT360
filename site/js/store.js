// 設定與儲存（技術說明）：設定放 localStorage；快照、判斷表、發送紀錄放 IndexedDB，只存在這台電腦的瀏覽器。
'use strict';

const Store = (() => {
  const DEFAULT = {
    // 4.1 優惠（MSG-01）；行銷可在設定頁修改（PERM-05 目前做法）
    offers: {
      '生日': '生日當月免費團課 1 堂',
      '會籍到期': '續約打 95 折',
      '新會員': '一次免費體態檢測',
      '私教剩2堂': '加購十堂送一堂',
      '沉睡': '回來可以免費帶一個朋友體驗',
      '到店減半': '免費團課 1 堂',
    },
    // MSG-12 固定範本（依白名單資料套入）
    templates: {
      '生日': '{稱謂}生日快樂！{分館}送您{優惠}，期待在{課程}課見到您！',
      '會籍到期': '{稱謂}您好，您在{分館}的會籍兩週後到期，{優惠}，歡迎到櫃台洽詢。',
      '新會員': '{稱謂}歡迎加入{分館}！送您{優惠}，有任何問題都可以問我們。',
      '私教剩2堂': '{稱謂}您好，您的私教課剩最後 2 堂，現在{優惠}，歡迎和教練預約。',
      '沉睡': '{稱謂}好久不見！{分館}的{課程}課等您回來，{優惠}。',
      '到店減半': '{稱謂}最近比較少在{分館}看到您，送您{優惠}，有空回來動一動哦！',
    },
    unsubscribe: '回覆「退訂」可停止接收。', // MSG-08
    maxLength: 150, // MSG-02
    healthWords: ['病', '開刀', '手術', '受傷', '膝蓋', '體重', '減重', '瘦身', '減肥', '體脂', '血壓', '血糖', '糖尿', '療效', '治療', '復健', '懷孕', '健康檢查'],
    // TRG-09 假日表【待訪談】：週一到週五扣掉國定假日與補假；可編輯
    holidays: ['2026-09-25', '2026-09-28', '2026-10-09', '2026-10-26', '2026-12-25', '2027-01-01'],
    geminiKey: '', geminiModel: 'gemini-2.5-flash',
    lineRelayUrl: '', lineRelaySecret: '',
    // 人員 LINE userId（在設定頁填；有填的優先於 LINE綁定對照表）
    staffUids: {},
  };

  function config() {
    try {
      const c = JSON.parse(localStorage.getItem('fit360-config') || '{}');
      return { ...DEFAULT, ...c, offers: { ...DEFAULT.offers, ...(c.offers || {}) }, templates: { ...DEFAULT.templates, ...(c.templates || {}) }, staffUids: { ...(c.staffUids || {}) } };
    } catch (e) { return { ...DEFAULT }; }
  }
  function saveConfig(c) { localStorage.setItem('fit360-config', JSON.stringify(c)); }
  function resetConfig() { localStorage.removeItem('fit360-config'); }

  return { DEFAULT, config, saveConfig, resetConfig };
})();
