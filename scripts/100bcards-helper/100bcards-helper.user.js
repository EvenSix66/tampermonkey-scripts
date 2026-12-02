// ==UserScript==
// @name         1000亿分之一 - 自动开卡助手（内存优化 + 数据层图鉴搜索 + 存档导入导出）
// @namespace    https://github.com/EvenSix66/tampermonkey-scripts
// @version      1.6.1
// @description  纯模拟UI点击自动领包/开宝箱/极速开卡，统计SR/SSR/UR数量，支持存档导入导出、数据层图鉴跨页搜索（零模拟翻页），并内置空闲引擎回收与定时安全刷新防内存增长
// @author       EvenSix66
// @match        https://100bcards.com/*
// @homepageURL  https://github.com/EvenSix66/tampermonkey-scripts
// @supportURL   https://github.com/EvenSix66/tampermonkey-scripts/issues
// @updateURL    https://cdn.jsdelivr.net/gh/EvenSix66/tampermonkey-scripts@main/scripts/100bcards-helper/100bcards-helper.meta.js
// @downloadURL  https://cdn.jsdelivr.net/gh/EvenSix66/tampermonkey-scripts@main/scripts/100bcards-helper/100bcards-helper.user.js
// @grant        none
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  const SAVE_KEY = 'human-archive-pixel-2';

  // ========== 默认配置区（所有界面初始状态均严格同步此处） ==========
  const CONFIG = {
    running: true,         // 打开页面是否自动开始运行（false = 默认暂停）
    fastMode: true,        // 是否开启极速动画（原生 prefers-reduced-motion 通道）
    autoMarket: true,      // 是否自动去市场领包
    autoChest: true,       // 是否自动开升级宝箱
    autoOpen: true,        // 是否自动拆包并翻卡
    autoReload: true,      // 长期挂机定时安全刷新，释放原游戏内部缓存与显存
    reloadEveryCards: 500, // 每开满多少张卡后在主页空闲时自动刷新
    engineIdleMs: 60000,   // 离开图鉴页满多少毫秒后自动销毁搜索数据引擎释放内存
    defaultName: '路人',   // 前世回忆包 / 同名之缘包默认填入的名字
    collapsed: false,      // 面板是否默认折叠
  };
  // ==============================================================

  const state = {
    ...CONFIG,
    sessionOpened: 0,      // 仅用于控制 autoReload 刷新阈值，不用于面板展示
    claimedCount: 0,       // 累计总领包数
    openedCount: 0,        // 累计总开卡数
    chestCount: 0,         // 累计已开宝箱数
    highCounts: { SR: 0, SSR: 0, UR: 0 }, // 图鉴中各高等级卡片总数
    totalsInitialized: false,
    lastCardSig: '',
    cooldownUntil: 0,
    leftBinderAt: 0,
    status: CONFIG.running ? '准备就绪' : '已暂停',
  };

  // ---------- 利用游戏原生 prefers-reduced-motion 通道加速动画 ----------
  const origMatchMedia = window.matchMedia.bind(window);
  window.matchMedia = function (query) {
    const mql = origMatchMedia(query);
    if (typeof query === 'string' && query.includes('prefers-reduced-motion')) {
      return new Proxy(mql, {
        get(target, prop) {
          if (prop === 'matches') return state.fastMode ? true : target.matches;
          const val = Reflect.get(target, prop, target);
          return typeof val === 'function' ? val.bind(target) : val;
        },
      });
    }
    return mql;
  };

  const byId = (id) => document.getElementById(id);
  const now = () => Date.now();
  const wait = (ms) => {
    state.cooldownUntil = Math.max(state.cooldownUntil, now() + ms);
  };

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function timestampStr() {
    const d = new Date();
    return (
      `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}_` +
      `${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`
    );
  }

  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[c]));
  }

  // ---------- 后端数据层引擎（懒加载 + 轻量索引 + 空闲自动销毁回收） ----------
  let dataEngine = null;
  // 仅存轻量索引字段（不存完整 person 大对象），显著降低内存占用
  const personIndexCache = new Map();

  function getDataEngine() {
    if (dataEngine) return dataEngine;
    const mainScript = [...document.scripts].find(
      (s) => !s.src && s.textContent && s.textContent.length > 500000 && s.textContent.includes('const STORE=')
    );
    if (!mainScript) throw new Error('未找到游戏主脚本');

    const text = mainScript.textContent;
    const s = text.indexOf('(()=>{');
    const e = text.indexOf('const STORE=');
    if (s < 0 || e < 0 || e <= s) throw new Error('无法定位数据层边界');

    const noop = () => {};
    const fakeDoc = {
      addEventListener: noop,
      getElementById: () => null,
      querySelector: () => null,
      createElement: () => ({ getContext: () => null }),
    };
    const body =
      text.slice(s + 6, e) +
      '\nreturn { loadPerson, pxBuild, pxPaint, RARITIES, historicalById };';
    dataEngine = new Function('document', 'addEventListener', body)(fakeDoc, noop);
    return dataEngine;
  }

  function releaseDataEngine() {
    if (dataEngine || personIndexCache.size) {
      dataEngine = null;
      personIndexCache.clear();
    }
  }

  function readSaveSnapshot() {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      return raw ? JSON.parse(raw) : { keys: [], favorites: [], nameOverrides: {} };
    } catch {
      return { keys: [], favorites: [], nameOverrides: {} };
    }
  }

  function resolvePersonIndex(eng, key, nameOverrides) {
    const customName = nameOverrides?.[key] || '';
    const cached = personIndexCache.get(key);
    if (cached && cached.customName === customName) return cached;

    const p = eng.loadPerson(key);
    const displayName = customName || p.name;
    const histRow = p.historical ? eng.historicalById.get(p.id) : null;
    const enName = histRow?.[16] || '';
    const grade = eng.RARITIES[p.tier]?.key || 'N';
    const ageText = p.age >= 12 ? `${Math.floor(p.age / 12)}岁` : `${p.age}个月`;
    const searchText = [
      displayName,
      enName,
      p.place,
      p.nation,
      p.era,
      p.role,
      grade,
      ageText,
      String(p.id),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    const entry = {
      key,
      id: p.id,
      tier: p.tier,
      displayName,
      place: p.place,
      grade,
      ageText,
      customName,
      searchText,
    };
    personIndexCache.set(key, entry);
    return entry;
  }

  // ---------- 图鉴原生风格数据层搜索 ----------
  const HEART_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.4 4.7 13.4a4.9 4.9 0 0 1 6.9-7l.4.4.4-.4a4.9 4.9 0 0 1 6.9 7Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';

  const binderSearch = {
    mounted: false,
    query: '',
    active: false,
    savedNodes: null,
    savedPagerHidden: false,
    debounceTimer: 0,
  };

  function clearSavedBinderNodes() {
    binderSearch.savedNodes = null;
    binderSearch.active = false;
  }

  function restoreNativeBinderDOM() {
    if (!binderSearch.active) return;
    const list = byId('binderList');
    const pager = byId('binderPager');
    if (list && binderSearch.savedNodes) {
      list.replaceChildren(...binderSearch.savedNodes);
      const favSet = new Set(readSaveSnapshot().favorites || []);
      for (const btn of list.querySelectorAll('[data-favorite]')) {
        const isFav = favSet.has(btn.dataset.favorite);
        btn.setAttribute('aria-pressed', String(isFav));
      }
    }
    if (pager) pager.hidden = binderSearch.savedPagerHidden;
    clearSavedBinderNodes();
  }

  function applyBinderSearch() {
    const input = byId('a100-binder-search');
    const clearBtn = byId('a100-binder-clear');
    const metaEl = byId('a100-binder-meta');
    const list = byId('binderList');
    const pager = byId('binderPager');
    if (!input || !list) return;

    const q = input.value.trim().toLowerCase();
    binderSearch.query = q;
    if (clearBtn) clearBtn.hidden = !q;

    if (!q) {
      if (metaEl) metaEl.textContent = '';
      restoreNativeBinderDOM();
      return;
    }

    let eng;
    try {
      eng = getDataEngine();
    } catch (err) {
      if (metaEl) metaEl.textContent = '引擎加载失败';
      console.warn('[Auto100B] 数据层引擎加载失败:', err);
      return;
    }

    if (!binderSearch.active) {
      binderSearch.savedNodes = [...list.childNodes];
      binderSearch.savedPagerHidden = Boolean(pager?.hidden);
      binderSearch.active = true;
    }

    const saveData = readSaveSnapshot();
    const favSet = new Set(saveData.favorites || []);
    const onlyFav = byId('favoritesTab')?.getAttribute('aria-pressed') === 'true';
    const activeTierBtn = document.querySelector('#tierFilter button[aria-pressed="true"]');
    const wantTier = activeTierBtn ? Number(activeTierBtn.dataset.tier) : null;

    let keys = Array.isArray(saveData.keys) ? saveData.keys : [];
    if (onlyFav) keys = keys.filter((k) => favSet.has(k));

    const tokens = q.split(/\s+/).filter(Boolean);
    const matched = [];
    for (let i = keys.length - 1; i >= 0; i--) {
      const entry = resolvePersonIndex(eng, keys[i], saveData.nameOverrides);
      if (wantTier !== null && entry.tier !== wantTier) continue;
      if (tokens.every((t) => entry.searchText.includes(t))) {
        matched.push(entry);
      }
    }

    if (pager) pager.hidden = true;
    const MAX_RENDER = 80;
    const shown = matched.slice(0, MAX_RENDER);
    if (metaEl) {
      metaEl.textContent =
        matched.length > MAX_RENDER ? `${matched.length} 张 (显示前${MAX_RENDER})` : `${matched.length} 张`;
    }

    if (shown.length === 0) {
      list.innerHTML = `<p class="empty">未找到包含「${escapeHtml(q)}」的卡片</p>`;
      return;
    }

    list.innerHTML = shown
      .map((entry, idx) => {
        const active = favSet.has(entry.key);
        const label = active ? '取消收藏' : '收藏档案';
        const badgeHtml = entry.tier ? `<span class="rarity ${entry.grade}">${entry.grade}</span>` : '';
        return `<article class="binder-card rarity-frame ${entry.grade}" style="--i:${Math.min(idx, 12)}">
          <button type="button" class="binder-open" data-person="${entry.key}">
            <span class="thumb"><canvas width="84" height="44" aria-hidden="true"></canvas></span>
            <span class="binder-meta"><strong>${escapeHtml(entry.displayName)}</strong><small>${escapeHtml(entry.place)} / ${entry.ageText}</small></span>
          </button>
          <div class="portrait-meta binder-portrait-meta">No. ${entry.id.toLocaleString('en-US')}${badgeHtml}</div>
          <button type="button" class="binder-favorite favorite" data-favorite="${entry.key}" aria-pressed="${active}" aria-label="${label}" title="${label}">${HEART_SVG}</button>
        </article>`;
      })
      .join('');

    // 按需生成当前可见命中卡片的像素立绘，绘制完即释放临时对象
    const canvases = list.querySelectorAll('.thumb canvas');
    shown.forEach((entry, idx) => {
      const c = canvases[idx];
      if (!c) return;
      try {
        const p = eng.loadPerson(entry.key);
        eng.pxPaint(c, eng.pxBuild(p), 0);
      } catch {}
    });
  }

  function mountBinderSearch() {
    if (binderSearch.mounted) return;
    const tierFilter = byId('tierFilter');
    const binderView = byId('binderView');
    if (!tierFilter || !binderView) return;
    binderSearch.mounted = true;

    const wrap = document.createElement('div');
    wrap.className = 'a100-search-bar';
    wrap.innerHTML = `
      <svg class="a100-search-icon" viewBox="0 0 20 20" aria-hidden="true">
        <circle cx="8.8" cy="8.8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.7"/>
        <path d="M13.1 13.1 17 17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>
      </svg>
      <input type="search" id="a100-binder-search" placeholder="搜索姓名、国家、朝代、职业或年龄..." autocomplete="off" spellcheck="false">
      <span class="a100-search-meta" id="a100-binder-meta"></span>
      <button type="button" class="a100-search-clear" id="a100-binder-clear" aria-label="清空搜索" hidden>×</button>
    `;
    tierFilter.after(wrap);

    const input = byId('a100-binder-search');
    const clearBtn = byId('a100-binder-clear');

    input.addEventListener('input', () => {
      clearTimeout(binderSearch.debounceTimer);
      binderSearch.debounceTimer = setTimeout(applyBinderSearch, 100);
    });
    clearBtn.addEventListener('click', () => {
      input.value = '';
      applyBinderSearch();
      input.focus();
    });

    const onNativeFilterClick = () => {
      clearSavedBinderNodes();
      if (binderSearch.query) setTimeout(applyBinderSearch, 20);
    };
    byId('allTab')?.addEventListener('click', onNativeFilterClick);
    byId('favoritesTab')?.addEventListener('click', onNativeFilterClick);
    tierFilter.addEventListener('click', (e) => {
      if (e.target.closest('button')) onNativeFilterClick();
    });
    byId('binderButton')?.addEventListener('click', () => {
      clearSavedBinderNodes();
      if (binderSearch.query) setTimeout(applyBinderSearch, 30);
    });
  }

  // ---------- 存档导出 / 导入 ----------
  function exportSaveData() {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) {
        alert('当前浏览器中还没有游戏存档，请先开一包后再导出。');
        return;
      }
      const parsed = JSON.parse(raw);
      const payload = {
        app: '100bcards.com',
        storeKey: SAVE_KEY,
        exportedAt: new Date().toISOString(),
        summary: {
          level: parsed?.level?.lv ?? 1,
          cards: Array.isArray(parsed?.keys) ? parsed.keys.length : 0,
          draws: parsed?.draws ?? 0,
        },
        save: parsed,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `100bcards_save_lv${payload.summary.level}_${timestampStr()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      updateUI(`已导出存档 (${payload.summary.cards}张卡)`);
    } catch (err) {
      alert('导出存档失败：' + (err?.message || err));
    }
  }

  function importSaveFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const json = JSON.parse(String(reader.result || ''));
        const saveObj = json && typeof json === 'object' && json.save && typeof json.save === 'object'
          ? json.save
          : json;

        if (!saveObj || typeof saveObj !== 'object' || (!Array.isArray(saveObj.keys) && typeof saveObj.packs !== 'object')) {
          alert('文件格式无效：不是有效的《1000亿分之一》存档 JSON 文件。');
          return;
        }

        const lv = saveObj?.level?.lv ?? 1;
        const cardCount = Array.isArray(saveObj.keys) ? saveObj.keys.length : 0;
        const packCount = Object.values(saveObj.packs || {}).reduce((s, n) => s + (Number(n) || 0), 0);

        const ok = confirm(
          `确认导入该存档并覆盖当前进度？\n\n` +
          `目标等级：${lv} 级\n` +
          `已收录卡片：${cardCount} 张\n` +
          `待开卡包：${packCount} 包\n\n` +
          `（建议导入前先点一次“导出存档”备份当前进度）`
        );
        if (!ok) return;

        state.running = false;
        localStorage.setItem(SAVE_KEY, JSON.stringify(saveObj));
        updateUI('导入成功，正在刷新...');
        location.reload();
      } catch (err) {
        alert('解析存档文件失败：' + (err?.message || err));
      }
    };
    reader.onerror = () => alert('读取文件失败，请重试。');
    reader.readAsText(file, 'utf-8');
  }

  // ---------- 总统计同步（从存档只读计算真实总数字） ----------
  function syncBasicTotalsFromSave() {
    const saveData = readSaveSnapshot();
    const keysLen = Array.isArray(saveData.keys) ? saveData.keys.length : 0;
    const lv = Number(saveData?.level?.lv) || 1;
    const chestsLeft = Number(saveData?.chests) || 0;
    state.claimedCount = Number(saveData?.trophy?.n?.market) || 0;
    state.chestCount = Math.max(0, lv - 1 - chestsLeft);
    state.openedCount = Math.max(Number(saveData?.draws) || 0, keysLen);
  }

  function initHighCountsFromSave() {
    if (state.totalsInitialized) return;
    try {
      const saveData = readSaveSnapshot();
      const keys = Array.isArray(saveData.keys) ? saveData.keys : [];
      const counts = { SR: 0, SSR: 0, UR: 0 };
      if (keys.length > 0) {
        const hadEngine = Boolean(dataEngine);
        const eng = getDataEngine();
        for (let i = 0; i < keys.length; i++) {
          const entry = resolvePersonIndex(eng, keys[i], saveData.nameOverrides);
          if (entry.tier === 4) counts.UR++;
          else if (entry.tier === 3) counts.SSR++;
          else if (entry.tier === 2) counts.SR++;
        }
        // 初始化基线完成后，若不在图鉴页立即释放引擎，不增加常驻内存
        if (!hadEngine && (document.body?.dataset?.screen || 'home') !== 'binder') {
          releaseDataEngine();
        }
      }
      state.highCounts = counts;
      state.totalsInitialized = true;
      updateUI();
    } catch {
      // 主脚本尚未就绪时延后到下一拍重试
    }
  }

  // ---------- 纯 DOM 读取当前展示卡片的稀有度并增量更新总数 ----------
  function recordCurrentCardRarity() {
    const card = byId('personCard');
    if (!card) return;
    const gradeEl = card.querySelector('.rarity.name-grade, .rarity');
    const nameText = card.querySelector('.name-row')?.textContent?.trim() || '';
    const metaText = card.querySelector('.portrait-meta')?.textContent?.trim() || '';
    const sig = `${nameText}|${metaText}`;
    if (!sig || sig === '|' || sig === state.lastCardSig) return;

    state.lastCardSig = sig;
    if (!gradeEl || !state.totalsInitialized) return;
    if (gradeEl.classList.contains('UR')) state.highCounts.UR++;
    else if (gradeEl.classList.contains('SSR')) state.highCounts.SSR++;
    else if (gradeEl.classList.contains('SR')) state.highCounts.SR++;
  }

  // ---------- 悬浮控制面板 & 图鉴搜索栏样式 ----------
  function mountPanel() {
    if (!document.body || byId('auto100b-panel')) return;

    const style = document.createElement('style');
    style.textContent = `
      .a100-search-bar {
        display: flex;
        align-items: center;
        gap: 8px;
        width: 100%;
        box-sizing: border-box;
        margin: 0 0 16px;
        padding: 8px 14px;
        border: 1px solid var(--faint, rgba(255, 255, 255, 0.16));
        border-radius: 18px;
        background: #ffffff08;
        color: inherit;
        transition: border-color 0.2s ease, background-color 0.2s ease, box-shadow 0.2s ease;
      }
      .a100-search-bar:focus-within {
        border-color: rgba(255, 255, 255, 0.36);
        background: #ffffff10;
        box-shadow: 0 0 0 3px rgba(255, 255, 255, 0.06);
      }
      .a100-search-icon {
        width: 16px;
        height: 16px;
        flex: none;
        opacity: 0.62;
      }
      #a100-binder-search {
        flex: 1;
        min-width: 0;
        border: 0;
        outline: 0;
        background: transparent;
        color: inherit;
        font: inherit;
        font-size: 14px;
        line-height: 1.4;
      }
      #a100-binder-search::placeholder {
        color: currentColor;
        opacity: 0.45;
      }
      #a100-binder-search::-webkit-search-cancel-button {
        -webkit-appearance: none;
      }
      .a100-search-meta {
        flex: none;
        font-size: 12px;
        opacity: 0.65;
        white-space: nowrap;
      }
      .a100-search-clear {
        flex: none;
        width: 22px;
        height: 22px;
        border: 0;
        border-radius: 50%;
        background: rgba(255, 255, 255, 0.12);
        color: inherit;
        font-size: 15px;
        line-height: 1;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
      .a100-search-clear:hover {
        background: rgba(255, 255, 255, 0.22);
      }

      #auto100b-panel {
        position: fixed;
        top: 12px;
        left: 12px;
        z-index: 99999;
        width: 228px;
        background: rgba(20, 22, 34, 0.9);
        color: #f3f5fb;
        border: 1px solid rgba(255, 255, 255, 0.16);
        border-radius: 12px;
        padding: 10px 12px;
        font: 12px/1.45 system-ui, -apple-system, "PingFang SC", sans-serif;
        backdrop-filter: blur(8px);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
        user-select: none;
      }
      #auto100b-panel.collapsed {
        width: auto;
        min-width: 132px;
        padding: 8px 10px;
      }
      #auto100b-panel.collapsed .a100-body { display: none; }
      #auto100b-panel .a100-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-weight: 600;
        cursor: grab;
        touch-action: none;
      }
      #auto100b-panel.dragging .a100-head { cursor: grabbing; }
      #auto100b-panel .a100-dot {
        display: inline-block;
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #3ddc97;
        margin-right: 5px;
      }
      #auto100b-panel.paused .a100-dot { background: #9aa3b2; }
      #auto100b-panel .a100-body { margin-top: 8px; }
      #auto100b-panel .a100-status {
        color: #b7c4e0;
        font-size: 11px;
        margin-bottom: 6px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      #auto100b-panel .a100-stats {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        text-align: center;
        background: rgba(255, 255, 255, 0.06);
        border-radius: 8px;
        padding: 5px 6px;
        margin-bottom: 6px;
        font-size: 11px;
      }
      #auto100b-panel .a100-high {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        text-align: center;
        background: rgba(255, 255, 255, 0.06);
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 8px;
        padding: 5px 6px;
        margin-bottom: 8px;
        font-size: 11px;
      }
      #auto100b-panel .a100-sr { color: #c79bff; }
      #auto100b-panel .a100-ssr { color: #ffcf5c; }
      #auto100b-panel .a100-ur { color: #ff7ac6; }
      #auto100b-panel label {
        display: flex;
        align-items: center;
        gap: 6px;
        margin: 4px 0;
        cursor: pointer;
      }
      #auto100b-panel .a100-name-row {
        display: flex;
        align-items: center;
        gap: 6px;
        margin-top: 6px;
      }
      #auto100b-panel input[type="text"] {
        flex: 1;
        min-width: 0;
        background: rgba(255, 255, 255, 0.1);
        color: #fff;
        border: 1px solid rgba(255, 255, 255, 0.18);
        border-radius: 6px;
        padding: 3px 6px;
        font-size: 11px;
      }
      #auto100b-panel button {
        border: 0;
        border-radius: 7px;
        cursor: pointer;
        font-size: 11px;
        font-weight: 600;
      }
      #auto100b-panel .a100-io-row {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 6px;
        margin-top: 8px;
      }
      #auto100b-panel .a100-io-btn {
        padding: 5px 0;
        background: rgba(255, 255, 255, 0.12);
        color: #e6eeff;
      }
      #auto100b-panel .a100-io-btn:hover {
        background: rgba(255, 255, 255, 0.2);
      }
      #auto100b-panel .a100-toggle {
        width: 100%;
        margin-top: 7px;
        padding: 6px 0;
        background: #3ddc97;
        color: #0e1a14;
      }
      #auto100b-panel.paused .a100-toggle {
        background: #4e5870;
        color: #f3f5fb;
      }
      #auto100b-panel .a100-min {
        background: transparent;
        color: #b7c4e0;
        padding: 0 4px;
        font-size: 13px;
      }
      body.a100-fast #resultView *,
      body.a100-fast #marketView *,
      body.a100-fast #levelDialog {
        transition-duration: 0.05s !important;
        animation-duration: 0.05s !important;
      }
    `;
    document.head.appendChild(style);

    const panel = document.createElement('div');
    panel.id = 'auto100b-panel';
    panel.innerHTML = `
      <div class="a100-head">
        <span><i class="a100-dot"></i>自动开卡助手</span>
        <button type="button" class="a100-min" title="折叠/展开">–</button>
      </div>
      <div class="a100-body">
        <div class="a100-status" id="a100-status"></div>
        <div class="a100-stats">
          <span>领包 <b id="a100-claimed">0</b></span>
          <span>宝箱 <b id="a100-chest">0</b></span>
          <span>开卡 <b id="a100-opened">0</b></span>
        </div>
        <div class="a100-high" title="图鉴中各高等级卡片总数">
          <span class="a100-sr">SR <b id="a100-sr">0</b></span>
          <span class="a100-ssr">SSR <b id="a100-ssr">0</b></span>
          <span class="a100-ur">UR <b id="a100-ur">0</b></span>
        </div>
        <label><input type="checkbox" id="a100-fast"> 极速动画（推荐）</label>
        <label><input type="checkbox" id="a100-market"> 自动去市场领包</label>
        <label><input type="checkbox" id="a100-auto-chest"> 自动开升级宝箱</label>
        <label><input type="checkbox" id="a100-open"> 自动拆包并翻卡</label>
        <label><input type="checkbox" id="a100-reload"> 每${CONFIG.reloadEveryCards}卡自动刷新清内存</label>
        <div class="a100-name-row">
          <span>默认名</span>
          <input type="text" id="a100-name" maxlength="20">
        </div>
        <div class="a100-io-row">
          <button type="button" class="a100-io-btn" id="a100-export">导出存档</button>
          <button type="button" class="a100-io-btn" id="a100-import">导入存档</button>
          <input type="file" id="a100-import-file" accept=".json,application/json" hidden>
        </div>
        <button type="button" class="a100-toggle" id="a100-toggle"></button>
      </div>
    `;
    document.body.appendChild(panel);

    // 严格从 state 同步所有控件初始值
    const minBtn = panel.querySelector('.a100-min');
    const clampPanelPos = () => {
      const rect = panel.getBoundingClientRect();
      const maxX = Math.max(0, window.innerWidth - rect.width);
      const maxY = Math.max(0, window.innerHeight - rect.height);
      const x = Math.min(Math.max(0, rect.left), maxX);
      const y = Math.min(Math.max(0, rect.top), maxY);
      panel.style.left = `${x}px`;
      panel.style.top = `${y}px`;
    };

    panel.classList.toggle('collapsed', Boolean(state.collapsed));
    minBtn.textContent = state.collapsed ? '+' : '–';
    byId('a100-fast').checked = Boolean(state.fastMode);
    byId('a100-market').checked = Boolean(state.autoMarket);
    byId('a100-auto-chest').checked = Boolean(state.autoChest);
    byId('a100-open').checked = Boolean(state.autoOpen);
    byId('a100-reload').checked = Boolean(state.autoReload);
    byId('a100-name').value = state.defaultName;
    document.body.classList.toggle('a100-fast', Boolean(state.fastMode));
    updateUI();

    minBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.collapsed = !state.collapsed;
      panel.classList.toggle('collapsed', state.collapsed);
      minBtn.textContent = state.collapsed ? '+' : '–';
      clampPanelPos();
    });

    // 标题栏拖动（展开态与缩小折叠态均可自由拖动）
    const head = panel.querySelector('.a100-head');
    let dragState = null;
    head.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('.a100-min')) return;
      const rect = panel.getBoundingClientRect();
      dragState = {
        id: e.pointerId,
        offsetX: e.clientX - rect.left,
        offsetY: e.clientY - rect.top,
      };
      panel.classList.add('dragging');
      try { head.setPointerCapture(e.pointerId); } catch {}
    });
    head.addEventListener('pointermove', (e) => {
      if (!dragState || e.pointerId !== dragState.id) return;
      const rect = panel.getBoundingClientRect();
      const maxX = Math.max(0, window.innerWidth - rect.width);
      const maxY = Math.max(0, window.innerHeight - rect.height);
      const x = Math.min(Math.max(0, e.clientX - dragState.offsetX), maxX);
      const y = Math.min(Math.max(0, e.clientY - dragState.offsetY), maxY);
      panel.style.left = `${x}px`;
      panel.style.top = `${y}px`;
    });
    const endDrag = (e) => {
      if (!dragState || e.pointerId !== dragState.id) return;
      dragState = null;
      panel.classList.remove('dragging');
    };
    head.addEventListener('pointerup', endDrag);
    head.addEventListener('pointercancel', endDrag);
    window.addEventListener('resize', clampPanelPos);
    byId('a100-fast').addEventListener('change', (e) => {
      state.fastMode = e.target.checked;
      document.body.classList.toggle('a100-fast', state.fastMode);
    });
    byId('a100-market').addEventListener('change', (e) => (state.autoMarket = e.target.checked));
    byId('a100-auto-chest').addEventListener('change', (e) => (state.autoChest = e.target.checked));
    byId('a100-open').addEventListener('change', (e) => (state.autoOpen = e.target.checked));
    byId('a100-reload').addEventListener('change', (e) => (state.autoReload = e.target.checked));
    byId('a100-name').addEventListener('input', (e) => {
      state.defaultName = e.target.value.trim() || CONFIG.defaultName || '路人';
    });

    byId('a100-export').addEventListener('click', exportSaveData);
    byId('a100-import').addEventListener('click', () => {
      const input = byId('a100-import-file');
      if (input) {
        input.value = '';
        input.click();
      }
    });
    byId('a100-import-file').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) importSaveFile(file);
    });

    byId('a100-toggle').addEventListener('click', () => {
      state.running = !state.running;
      updateUI(state.running ? '已恢复运行' : '已暂停');
    });
  }

  function updateUI(statusText) {
    if (statusText) state.status = statusText;
    syncBasicTotalsFromSave();
    const panel = byId('auto100b-panel');
    if (!panel) return;
    panel.classList.toggle('paused', !state.running);
    byId('a100-status').textContent = state.running ? state.status : '已暂停';
    byId('a100-claimed').textContent = state.claimedCount;
    byId('a100-chest').textContent = state.chestCount;
    byId('a100-opened').textContent = state.openedCount;
    byId('a100-sr').textContent = state.highCounts.SR;
    byId('a100-ssr').textContent = state.highCounts.SSR;
    byId('a100-ur').textContent = state.highCounts.UR;
    byId('a100-toggle').textContent = state.running ? '暂停运行' : '开始运行';
  }

  // ---------- 核心自动流程（纯 DOM 交互 + 内存生命周期管理） ----------
  function hasMarketRewards() {
    const badge = document.querySelector('#marketButton .entry-badge');
    return Boolean(badge && !badge.hidden && Number(badge.textContent) > 0);
  }

  function maintainMemory(screen) {
    if (screen === 'binder') {
      state.leftBinderAt = 0;
      return;
    }
    // 离开图鉴页立即释放离屏 DOM 引用，防止 detached canvas 滞留
    if (binderSearch.savedNodes) clearSavedBinderNodes();

    // 离开图鉴超过 engineIdleMs 后释放只读数据引擎与索引缓存
    if (dataEngine || personIndexCache.size) {
      if (!state.leftBinderAt) {
        state.leftBinderAt = now();
      } else if (now() - state.leftBinderAt >= CONFIG.engineIdleMs) {
        releaseDataEngine();
      }
    }
  }

  function step() {
    if (!document.body) return;
    mountPanel();
    mountBinderSearch();
    initHighCountsFromSave();

    const screen = document.body.dataset.screen || 'home';
    maintainMemory(screen);

    if (!state.running) return;
    if (now() < state.cooldownUntil) return;

    const fast = state.fastMode;

    // 1. 自动关闭升级弹窗
    const levelDialog = byId('levelDialog');
    if (levelDialog && !levelDialog.hidden) {
      const ok = byId('levelDialogOk') || levelDialog;
      ok.click();
      updateUI('关闭升级弹窗');
      wait(fast ? 120 : 450);
      return;
    }

    // 2. 处理前世回忆包 / 同名之缘包输入弹窗，其余弹窗避让
    const dialog = byId('dialog');
    if (dialog && dialog.open) {
      const pastInput = byId('pastInput');
      const pastBtn = dialog.querySelector('button[data-past]');
      if (pastInput && pastBtn) {
        pastInput.value = state.defaultName;
        pastInput.dispatchEvent(new Event('input', { bubbles: true }));
        pastBtn.click();
        updateUI(`填入「${state.defaultName}」并拆包`);
        wait(fast ? 180 : 600);
      } else {
        updateUI('检测到弹窗，暂时避让');
      }
      return;
    }

    // 3. 浏览图鉴或奖杯时避让
    if (screen === 'binder' || screen === 'trophy') {
      updateUI('你在浏览页面，暂停接管');
      return;
    }

    // 4. 抽卡结果页：统计高等级卡片并点击「下一张 / 下一包」
    if (screen === 'result') {
      recordCurrentCardRarity();
      if (!state.autoOpen) {
        updateUI('结果页等待手动操作');
        return;
      }
      const ctaRow = document.querySelector('#resultView .cta-row');
      const cardStage = byId('cardStage');
      const againBtn = byId('againButton');
      const ready =
        againBtn &&
        !againBtn.disabled &&
        againBtn.offsetParent !== null &&
        (!ctaRow || !ctaRow.classList.contains('waiting')) &&
        (!cardStage || !cardStage.classList.contains('advancing'));

      if (ready) {
        againBtn.click();
        state.sessionOpened++;
        updateUI('翻看下一张 / 返回开包');
        wait(fast ? 110 : 600);
      }
      return;
    }

    state.lastCardSig = '';

    // 5. 市场页：依次领完所有免费包和货架包，领完回主页
    if (screen === 'market') {
      if (!state.autoMarket) {
        updateUI('市场自动领取已关闭');
        return;
      }
      const claimBtn =
        document.querySelector('#marketFree button[data-free]:not(:disabled)') ||
        document.querySelector('#baseOffer button[data-base]:not(:disabled)') ||
        document.querySelector('#marketGrid button[data-claim]:not(:disabled)');

      if (claimBtn) {
        claimBtn.click();
        updateUI('正在市场领取卡包...');
        wait(fast ? 160 : 450);
        return;
      }

      const homeBtn = byId('homeButton');
      if (homeBtn) {
        homeBtn.click();
        updateUI('市场已领完，返回主页');
        wait(fast ? 180 : 550);
      }
      return;
    }

    // 6. 主页逻辑
    if (screen === 'home') {
      const pouch = byId('pouch');
      const stage = byId('stage');

      if (
        (pouch && pouch.getAttribute('aria-busy') === 'true') ||
        (stage && stage.classList.contains('swapping'))
      ) {
        updateUI('开包动画中...');
        return;
      }

      // 6.0 长期挂机定时安全刷新：仅在主页空闲时触发，彻底清零原游戏累积内存与显存
      if (state.autoReload && CONFIG.reloadEveryCards > 0 && state.sessionOpened >= CONFIG.reloadEveryCards) {
        updateUI('达到阈值，安全刷新释放内存...');
        state.running = false;
        releaseDataEngine();
        location.reload();
        return;
      }

      // 6a. 优先去市场领卡
      if (state.autoMarket && hasMarketRewards()) {
        const marketBtn = byId('marketButton');
        if (marketBtn) {
          marketBtn.click();
          updateUI('发现市场可领卡包，前往市场');
          wait(fast ? 180 : 550);
          return;
        }
      }

      // 6b. 有升级宝箱就先开宝箱
      const chest = byId('levelChest');
      const chestBadge = byId('chestBadge');
      if (
        state.autoChest &&
        chest &&
        chest.classList.contains('has') &&
        chestBadge &&
        !chestBadge.hidden &&
        Number(chestBadge.textContent) > 0
      ) {
        chest.click();
        updateUI('开启升级宝箱...');
        wait(fast ? 260 : 1800);
        return;
      }

      // 6c. 有卡包就自动点击拆包
      if (state.autoOpen && pouch && stage && !stage.classList.contains('no-packs')) {
        pouch.click();
        updateUI('正在拆开卡包...');
        wait(fast ? 310 : 1100);
        return;
      }

      updateUI('暂无卡包，等待市场刷新...');
    }
  }

  setInterval(step, 120);
})();
