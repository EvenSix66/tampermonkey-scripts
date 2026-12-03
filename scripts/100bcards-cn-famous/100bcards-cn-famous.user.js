// ==UserScript==
// @name         1000亿分之一 - 中国历史名人全时期一键收录（自开卡）
// @namespace    https://github.com/EvenSix66/tampermonkey-scripts
// @version      1.0.0
// @description  在图鉴页提供一键收录全部中国历史名人所有人生时期的功能，作为自己开卡获得写入图鉴（支持分享），动态适配游戏数据层
// @author       EvenSix66
// @match        https://100bcards.com/*
// @homepageURL  https://github.com/EvenSix66/tampermonkey-scripts
// @supportURL   https://github.com/EvenSix66/tampermonkey-scripts/issues
// @updateURL    https://cdn.jsdelivr.net/gh/EvenSix66/tampermonkey-scripts@main/scripts/100bcards-cn-famous/100bcards-cn-famous.meta.js
// @downloadURL  https://cdn.jsdelivr.net/gh/EvenSix66/tampermonkey-scripts@main/scripts/100bcards-cn-famous/100bcards-cn-famous.user.js
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const SAVE_KEY = 'human-archive-pixel-2';
  const CN_CODES = new Set(['CN', 'TW', 'HK', 'MO']);

  function loadDataEngine() {
    const mainScript = [...document.scripts].find(
      (s) => !s.src && s.textContent && s.textContent.length > 500000 && s.textContent.includes('const STORE=')
    );
    if (!mainScript) throw new Error('未找到游戏主脚本');

    const text = mainScript.textContent;
    const s = text.indexOf('(()=>{');
    const e = text.indexOf('const STORE=');
    if (s < 0 || e < 0 || e <= s) throw new Error('无法定位游戏数据层');

    const noop = () => {};
    const fakeDoc = {
      addEventListener: noop,
      getElementById: () => null,
      querySelector: () => null,
      createElement: () => ({ getContext: () => null }),
    };
    const body =
      text.slice(s + 6, e) +
      '\nreturn { HISTORICAL_ROWS, retiredHistoricalIds, identityOf, historicalAgeBoundaries };';
    return new Function('document', 'addEventListener', body)(fakeDoc, noop);
  }

  function collectAllChineseFamousStageKeys() {
    const eng = loadDataEngine();
    const cnRows = eng.HISTORICAL_ROWS.filter(
      (r) => !eng.retiredHistoricalIds.has(r[0]) && (CN_CODES.has(r[11]) || r[9] === '中国')
    );

    const stageKeys = [];
    const seen = new Set();
    for (const row of cnRows) {
      const id = row[0];
      const identity = eng.identityOf(id);
      const bounds = eng.historicalAgeBoundaries(identity);
      const maxValidAge = Math.min(identity.maxAge, 122 * 12 - 1);

      if (bounds.length >= 2) {
        for (let i = 1; i < bounds.length; i++) {
          const age = Math.min(Math.max(0, bounds[i - 1]), maxValidAge);
          const key = `${id}:${age}`;
          if (!seen.has(key)) {
            seen.add(key);
            stageKeys.push(key);
          }
        }
      } else {
        const key = `${id}:${Math.min(0, maxValidAge)}`;
        if (!seen.has(key)) {
          seen.add(key);
          stageKeys.push(key);
        }
      }
    }

    return { peopleCount: cnRows.length, stageKeys };
  }

  function grantAllChineseFamous() {
    let info;
    try {
      info = collectAllChineseFamousStageKeys();
    } catch (err) {
      alert('读取游戏中国名人数据失败：' + (err?.message || err));
      return;
    }

    const raw = localStorage.getItem(SAVE_KEY);
    const save = raw ? JSON.parse(raw) : { keys: [], draws: 0, gifted: [] };
    if (!Array.isArray(save.keys)) save.keys = [];
    if (!Array.isArray(save.gifted)) save.gifted = [];

    const existing = new Set(save.keys);
    const toAdd = info.stageKeys.filter((k) => !existing.has(k));
    const stageSet = new Set(info.stageKeys);
    const convertedGifted = save.gifted.filter((k) => stageSet.has(k)).length;

    if (toAdd.length === 0 && convertedGifted === 0) {
      alert(`你的图鉴已经完整收录全部 ${info.peopleCount} 位中国历史名人的 ${info.stageKeys.length} 个时期（且均为自开卡），无需重复写入！`);
      return;
    }

    const ok = confirm(
      `确认将全部中国历史名人的所有时期写入图鉴（作为自己开卡获得）？\n\n` +
      `中国历史名人总数：${info.peopleCount} 位\n` +
      `全部人生时期卡片：${info.stageKeys.length} 张\n` +
      `本次新增收录：${toAdd.length} 张\n` +
      (convertedGifted > 0 ? `礼物卡转为自开卡：${convertedGifted} 张\n` : '') +
      `\n确认后将写入存档并自动刷新页面。`
    );
    if (!ok) return;

    save.keys.push(...toAdd);
    // 确保不标记在 gifted 中，使其完整具备“自己开卡获得”属性（支持分享）
    save.gifted = save.gifted.filter((k) => !stageSet.has(k));
    save.draws = (Number(save.draws) || 0) + toAdd.length;

    localStorage.setItem(SAVE_KEY, JSON.stringify(save));
    location.reload();
  }

  function mountButton() {
    const binderView = document.getElementById('binderView');
    const binderCount = document.getElementById('binderCount');
    if (!binderView || !binderCount || document.getElementById('a100-cn-famous-btn')) return;

    if (!document.getElementById('a100-cn-famous-style')) {
      const style = document.createElement('style');
      style.id = 'a100-cn-famous-style';
      style.textContent = `
        #a100-cn-famous-wrap {
          margin: 10px 0 4px;
        }
        #a100-cn-famous-btn {
          padding: 7px 14px;
          border: 1px solid var(--faint, rgba(255, 255, 255, 0.2));
          border-radius: 16px;
          background: #ffffff0c;
          color: inherit;
          font: inherit;
          font-size: 13px;
          font-weight: 600;
          cursor: pointer;
          transition: background-color 0.18s ease, border-color 0.18s ease;
        }
        #a100-cn-famous-btn:hover {
          background: #ffffff1c;
          border-color: rgba(255, 214, 102, 0.55);
        }
      `;
      document.head.appendChild(style);
    }

    const wrap = document.createElement('div');
    wrap.id = 'a100-cn-famous-wrap';
    wrap.innerHTML = `<button type="button" id="a100-cn-famous-btn">一键收录中国名人全时期（自开卡）</button>`;
    binderCount.after(wrap);

    document.getElementById('a100-cn-famous-btn').addEventListener('click', grantAllChineseFamous);
  }

  mountButton();
})();
