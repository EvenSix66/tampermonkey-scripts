// ==UserScript==
// @name         1000亿分之一 - 商城6格随机卡位漏领补领助手
// @namespace    https://github.com/EvenSix66/tampermonkey-scripts
// @version      1.0.0
// @description  读取最近一次市场货架时间片，计算离线期间漏领的6格随机卡位数量，并在商城底部提供按原版概率一键补领功能
// @author       EvenSix66
// @match        https://100bcards.com/*
// @homepageURL  https://github.com/EvenSix66/tampermonkey-scripts
// @supportURL   https://github.com/EvenSix66/tampermonkey-scripts/issues
// @updateURL    https://cdn.jsdelivr.net/gh/EvenSix66/tampermonkey-scripts@main/scripts/100bcards-catchup/100bcards-catchup.meta.js
// @downloadURL  https://cdn.jsdelivr.net/gh/EvenSix66/tampermonkey-scripts@main/scripts/100bcards-catchup/100bcards-catchup.user.js
// @grant        none
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  const SAVE_KEY = 'human-archive-pixel-2';
  const PENDING_KEY = 'a100-shelf-catchup-pending-v1';
  const SHELF_INTERVAL = 15 * 60 * 1000; // 原版货架 15 分钟一轮
  const MAX_MISSED_ROUNDS = 7 * 96;      // 安全上限：最多累计补领 7 天（672 轮 = 4032 包）

  // ---------- 原版 88 种货架卡包池与权重（100% 复刻源码 rollShelf） ----------
  const SHELF_WEIGHTS = [
    [30, 'normal'],
    [12, 'blue'],
    [6, 'purple'],
    [2, 'gold'],
  ];

  const SHELF_POOLS = {
    gold: ['gold', 'goldFamous'],
    purple: ['past', 'namesake', 'superRare', 'mega', 'europeFamous', 'asiaFamous', 'americasFamous', 'famous'],
    blue: [
      'rare', 'cnRare', 'jpRare', 'krRare', 'inRare', 'pkRare', 'vnRare', 'thRare', 'phRare', 'idRare',
      'trRare', 'irRare', 'arRare', 'egRare', 'ngRare', 'etRare', 'keRare', 'gbRare', 'frRare', 'deRare',
      'itRare', 'esRare', 'grRare', 'ruRare', 'usRare', 'mxRare', 'brRare', 'peRare', 'auRare',
    ],
    normal: [
      'africa', 'asia', 'europe', 'americas', 'oceania',
      'cn', 'jp', 'kr', 'in', 'pk', 'vn', 'th', 'ph', 'id',
      'tr', 'ir', 'ar', 'eg', 'ng', 'et', 'ke', 'gb', 'fr', 'de',
      'it', 'es', 'gr', 'ru', 'us', 'mx', 'br', 'pe', 'au',
      'ancient', 'antiquity', 'medieval', 'earlymodern', 'modern',
      'kid', 'youth', 'elder', 'women', 'men', 'genius', 'beauty', 'lucky', 'strong', 'happy', 'warrior',
    ],
  };

  function weightedPick(items) {
    const total = items.reduce((s, [w]) => s + w, 0);
    let x = Math.random() * total;
    for (const [w, val] of items) {
      if ((x -= w) < 0) return val;
    }
    return items[items.length - 1][1];
  }

  function randomPick(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
  }

  // 原版单轮 6 格货架生成（严格复刻游戏 rollShelf 逻辑）
  function rollOneShelfRound(count = 6) {
    const offers = [];
    const used = new Set();
    for (let i = 0; i < count; i++) {
      const cat = weightedPick(SHELF_WEIGHTS);
      const pool = SHELF_POOLS[cat];
      const unused = pool.filter((k) => !used.has(k));
      const kind = randomPick(unused.length ? unused : pool);
      used.add(kind);
      const cards = cat === 'normal' ? (Math.random() < 0.5 ? 3 : 5) : cat === 'blue' ? 3 : kind === 'mega' ? 10 : 1;
      offers.push({ key: `${kind}:${cards}`, cat });
    }
    return offers;
  }

  function parseSlotNumber(slotStr) {
    if (typeof slotStr !== 'string' || !slotStr.startsWith('15m#')) return null;
    const n = Number(slotStr.slice(4));
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }

  function readJson(key) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  // ---------- 第 0 毫秒捕获离线期间漏领的 6 格随机卡位 ----------
  function captureMissedOnBoot() {
    const nowMs = Date.now();
    const nowSlot = Math.floor(nowMs / SHELF_INTERVAL);
    const save = readJson(SAVE_KEY);
    if (!save || !save.market) return;

    const prevPending = readJson(PENDING_KEY) || {
      missedCount: 0,
      missedRounds: 0,
      lastSeenSlot: null,
      lastActiveAt: null,
    };

    const marketSlot = parseSlotNumber(save.market.slot);
    const baseSlot =
      Number.isSafeInteger(save.market.baseAt) && save.market.baseAt > 0
        ? Math.floor(save.market.baseAt / SHELF_INTERVAL)
        : null;
    const savedSlot = marketSlot ?? baseSlot;
    if (!savedSlot) return;

    // 防止同一次刷新重复累加：只计算比 lastSeenSlot 更新的间隔
    const baseFrom = prevPending.lastSeenSlot ? Math.max(savedSlot, prevPending.lastSeenSlot) : savedSlot;
    let newlyMissed = 0;
    let newlyRounds = 0;

    if (nowSlot > baseFrom) {
      // 如果旧时间片正好是 save.market.slot，顺便补上旧时间片未领完的剩余格数
      const unclaimedInOldSlot =
        marketSlot === baseFrom && Array.isArray(save.market.claimed)
          ? Math.max(0, 6 - save.market.claimed.length)
          : 0;
      const fullSkippedRounds = Math.min(MAX_MISSED_ROUNDS, Math.max(0, nowSlot - baseFrom - 1));
      newlyMissed = unclaimedInOldSlot + fullSkippedRounds * 6;
      newlyRounds = fullSkippedRounds + (unclaimedInOldSlot > 0 ? 1 : 0);
    }

    const totalMissed = Math.min(MAX_MISSED_ROUNDS * 6, (prevPending.missedCount || 0) + newlyMissed);
    const totalRounds = Math.min(MAX_MISSED_ROUNDS, (prevPending.missedRounds || 0) + newlyRounds);

    const updated = {
      missedCount: totalMissed,
      missedRounds: totalRounds,
      lastSeenSlot: nowSlot,
      lastActiveAt: prevPending.lastActiveAt || savedSlot * SHELF_INTERVAL,
    };
    try {
      localStorage.setItem(PENDING_KEY, JSON.stringify(updated));
    } catch {}
  }

  // 在游戏主脚本刷新 market.slot 之前立刻执行捕获
  captureMissedOnBoot();

  function formatTime(ms) {
    if (!ms) return '未知';
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getMonth() + 1}-${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  // ---------- 商城底部 UI 注入与一键补领 ----------
  function claimCatchupPacks() {
    const pending = readJson(PENDING_KEY);
    const count = pending?.missedCount || 0;
    if (count <= 0) return;

    const save = readJson(SAVE_KEY);
    if (!save) {
      alert('未找到本地游戏存档，请先开一包后再使用补领。');
      return;
    }

    save.packs = save.packs || {};
    const tierSummary = { gold: 0, purple: 0, blue: 0, normal: 0 };

    // 按每 6 格一轮，完全复刻原版 rollShelf 概率生成补领卡包
    let left = count;
    while (left > 0) {
      const batch = Math.min(6, left);
      const rolled = rollOneShelfRound(batch);
      for (const { key, cat } of rolled) {
        save.packs[key] = (save.packs[key] || 0) + 1;
        tierSummary[cat]++;
      }
      left -= batch;
    }

    // 同步更新市场累计领包统计
    save.trophy = save.trophy || { seen: {}, n: {}, kinds: [], day: '' };
    save.trophy.n = save.trophy.n || {};
    save.trophy.n.market = (save.trophy.n.market || 0) + count;

    localStorage.setItem(SAVE_KEY, JSON.stringify(save));
    localStorage.setItem(
      PENDING_KEY,
      JSON.stringify({
        missedCount: 0,
        missedRounds: 0,
        lastSeenSlot: Math.floor(Date.now() / SHELF_INTERVAL),
        lastActiveAt: Date.now(),
      })
    );

    alert(
      `补领完成！共发放 ${count} 个随机货架卡包：\n\n` +
      `金色档：${tierSummary.gold} 包\n` +
      `紫色档：${tierSummary.purple} 包\n` +
      `蓝色档：${tierSummary.blue} 包\n` +
      `普通档：${tierSummary.normal} 包\n\n` +
      `点击确定后将刷新页面使背包生效。`
    );
    location.reload();
  }

  function renderCatchupBox() {
    const marketView = document.getElementById('marketView');
    if (!marketView) return;

    if (!document.getElementById('a100-catchup-style')) {
      const style = document.createElement('style');
      style.id = 'a100-catchup-style';
      style.textContent = `
        #a100-catchup-box {
          margin: 18px 0 12px;
          padding: 14px 16px;
          border: 1px solid var(--faint, rgba(255, 255, 255, 0.16));
          border-radius: 18px;
          background: #ffffff08;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          flex-wrap: wrap;
        }
        #a100-catchup-box .a100-cu-info {
          display: flex;
          flex-direction: column;
          gap: 4px;
          min-width: 0;
        }
        #a100-catchup-box .a100-cu-title {
          font-size: 14px;
          font-weight: 700;
        }
        #a100-catchup-box .a100-cu-desc {
          font-size: 12px;
          opacity: 0.72;
        }
        #a100-catchup-box .a100-cu-btn {
          flex: none;
          padding: 9px 16px;
          border: 0;
          border-radius: 12px;
          font: inherit;
          font-size: 13px;
          font-weight: 700;
          cursor: pointer;
          background: linear-gradient(135deg, #ffd86f, #f59e0b);
          color: #2b1800;
          box-shadow: 0 4px 14px rgba(245, 158, 11, 0.28);
        }
        #a100-catchup-box .a100-cu-btn:disabled {
          background: rgba(255, 255, 255, 0.12);
          color: rgba(255, 255, 255, 0.45);
          box-shadow: none;
          cursor: not-allowed;
        }
      `;
      document.head.appendChild(style);
    }

    let box = document.getElementById('a100-catchup-box');
    if (!box) {
      box = document.createElement('div');
      box.id = 'a100-catchup-box';
      marketView.appendChild(box);
    }

    const pending = readJson(PENDING_KEY) || { missedCount: 0, missedRounds: 0, lastActiveAt: null };
    const count = pending.missedCount || 0;
    const rounds = pending.missedRounds || 0;

    box.innerHTML = `
      <div class="a100-cu-info">
        <div class="a100-cu-title">离线6格随机卡位补领</div>
        <div class="a100-cu-desc">
          ${
            count > 0
              ? `上次记录 ${formatTime(pending.lastActiveAt)}，累计漏领 ${rounds} 轮，共 <b>${count}</b> 个随机货架包（按原版 60/24/12/4 概率发放）`
              : `当前无漏领的 6 格随机卡位（上次记录 ${formatTime(pending.lastActiveAt)}）`
          }
        </div>
      </div>
      <button type="button" class="a100-cu-btn" id="a100-cu-claim" ${count > 0 ? '' : 'disabled'}>
        ${count > 0 ? `一键补领 ×${count}` : '暂无漏领'}
      </button>
    `;

    const btn = document.getElementById('a100-cu-claim');
    if (btn) btn.addEventListener('click', claimCatchupPacks);
  }

  function bootUI() {
    renderCatchupBox();
    // 每次切进市场页时同步刷新一次显示
    document.getElementById('marketButton')?.addEventListener('click', () => {
      setTimeout(renderCatchupBox, 40);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootUI, { once: true });
  } else {
    bootUI();
  }
})();
