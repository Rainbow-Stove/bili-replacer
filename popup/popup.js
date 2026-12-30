(() => {
  'use strict';

  const core = globalThis.BERCore;
  if (!core) return;

  const $ = (id) => document.getElementById(id);
  const els = {
    masterToggle: $('masterToggle'),
    statusCard: $('statusCard'),
    ruleCount: $('ruleCount'),
    addRuleBtn: $('addRuleBtn'),
    rulesWrap: $('rulesWrap'),
    rulesList: $('rulesList'),
    emptyState: $('emptyState'),
    libraryInfo: $('libraryInfo'),
    picker: $('picker'),
    pickerBack: $('pickerBack'),
    pickerClose: $('pickerClose'),
    pickerTitle: $('pickerTitle'),
    pickArrow: $('pickArrow'),
    fromSlot: $('fromSlot'),
    toSlot: $('toSlot'),
    fromThumb: $('fromThumb'),
    fromName: $('fromName'),
    toThumb: $('toThumb'),
    toName: $('toName'),
    searchInput: $('searchInput'),
    searchClear: $('searchClear'),
    refreshLibraryBtn: $('refreshLibraryBtn'),
    groupChips: $('groupChips'),
    gridWrap: $('gridWrap'),
    emoteGrid: $('emoteGrid'),
    gridEmpty: $('gridEmpty'),
    gridEmptyText: $('gridEmptyText'),
    resetFilterBtn: $('resetFilterBtn'),
    selectAllBtn: $('selectAllBtn'),
    cancelPickBtn: $('cancelPickBtn'),
    saveRuleBtn: $('saveRuleBtn'),
    toast: $('toast'),
  };

  const SUPPORTED_URL_RE = /^https:\/\/www\.bilibili\.com\/(video\/|bangumi\/play\/|list\/|festival\/)/;
  const ICONS = {
    arrow: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
    edit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
    trash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>',
    plus: '<svg class="slot-plus" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  };

  const textEmotes = (core.TEXT_EMOTES || []).map((emote) => Object.assign({}, emote, { isCore: false }));

  const state = {
    enabled: true,
    rules: [],
    emotes: [],
    textEmotes: textEmotes,
    emoteByHash: new Map(textEmotes.map((emote) => [emote.hash, emote])),
    emoteByAlt: new Map(),
    libraryLoaded: false,
    libraryLoading: false,
    librarySource: '',
    librarySnapshotAt: '',
    libraryFetchedAt: 0,
    libraryError: '',
    page: { kind: 'loading', tabId: null, tabUrl: '', stats: null, reloading: false },
  };

  const picker = {
    open: false,
    mode: 'create',
    ruleId: null,
    froms: [],
    to: null,
    activeSlot: 'from',
    group: 'all',
    query: '',
  };

  let toastTimer = 0;
  let writeChain = Promise.resolve();
  let pendingWrites = 0;
  let statsRefreshing = false;

  // ---------- generic helpers ----------

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function showToast(text) {
    if (!text) return;
    els.toast.textContent = text;
    els.toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('is-visible'), 2200);
  }

  function emoteThumb(emote, suffix) {
    if (!emote) return '';
    const direct = core.emoteImgUrl(emote.url, suffix);
    if (direct) return direct;
    if (emote.hash) {
      return 'https://i0.hdslb.com/bfs/emote/' + emote.hash + '.png' + (suffix ? '@' + suffix : '');
    }
    return '';
  }

  function makeImg(src, alt) {
    const img = document.createElement('img');
    img.src = src;
    img.alt = alt || '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    img.draggable = false;
    return img;
  }

  function emoteSelection(emote) {
    const key = String(emote.hash || '').toLowerCase();
    const selection = {
      id: emote.id,
      hash: key,
      text: emote.text,
      alias: emote.alias || core.cleanText(emote.text),
      url: emote.url || '',
    };
    if (core.isTextEmote(emote) || core.isTextEmote({ hash: key })) selection.kind = 'text';
    return selection;
  }

  function formatDateTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, '0');
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  // ---------- messaging ----------

  function sendRuntimeMessage(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          if (chrome.runtime.lastError) {
            resolve(null);
            return;
          }
          resolve(response || null);
        });
      } catch (_) {
        resolve(null);
      }
    });
  }

  function queryActiveTab() {
    return new Promise((resolve) => {
      try {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
          if (chrome.runtime.lastError) {
            resolve(null);
            return;
          }
          resolve(tabs && tabs[0] ? tabs[0] : null);
        });
      } catch (_) {
        resolve(null);
      }
    });
  }

  function requestStats(tabId) {
    return new Promise((resolve) => {
      try {
        chrome.tabs.sendMessage(tabId, { type: 'BER_GET_STATS' }, (response) => {
          const err = chrome.runtime.lastError;
          if (err || !response || !response.ok) {
            resolve(null);
            return;
          }
          resolve(response);
        });
      } catch (_) {
        resolve(null);
      }
    });
  }

  function injectContentScript(tabId) {
    return new Promise((resolve) => {
      try {
        if (!chrome.scripting || !chrome.scripting.executeScript) {
          resolve(false);
          return;
        }
        chrome.scripting.executeScript(
          { target: { tabId: tabId }, files: ['lib/emote-core.js', 'content.js'] },
          () => {
            const err = chrome.runtime.lastError;
            resolve(!err);
          }
        );
      } catch (_) {
        resolve(false);
      }
    });
  }

  function applyToTab(tabId, payload) {
    return new Promise((resolve) => {
      try {
        chrome.tabs.sendMessage(tabId, { type: 'BER_APPLY_STATE', state: payload }, (response) => {
          const err = chrome.runtime.lastError;
          if (err || !response || !response.ok) {
            resolve(null);
            return;
          }
          resolve(response);
        });
      } catch (_) {
        resolve(null);
      }
    });
  }

  // ---------- state persistence ----------

  async function loadState() {
    let normalized = core.normalizeState(null);
    try {
      const stored = await chrome.storage.local.get(core.STORAGE_KEY);
      normalized = core.normalizeState(stored[core.STORAGE_KEY]);
    } catch (_) {
      // 读取失败时使用默认状态
    }
    state.enabled = normalized.enabled;
    state.rules = normalized.rules;
    els.masterToggle.checked = state.enabled;
  }

  async function doPersistAndApply() {
    const payload = { enabled: state.enabled, rules: state.rules };
    try {
      await chrome.storage.local.set({ [core.STORAGE_KEY]: payload });
    } catch (_) {
      showToast('保存失败，请重试');
      return false;
    }

    if (state.page.kind === 'connected' && state.page.tabId != null) {
      const tabId = state.page.tabId;
      const stats = await applyToTab(tabId, payload);
      if (state.page.kind === 'connected' && state.page.tabId === tabId) {
        if (stats) {
          state.page.stats = stats;
        } else {
          state.page.kind = 'needs-reload';
          state.page.stats = null;
          state.page.reloading = false;
        }
        renderStatus();
        updateRuleHits();
        if (picker.open) renderPickerGrid({ preserveScroll: true });
      }
    }
    return true;
  }

  function queuePersist() {
    pendingWrites += 1;
    writeChain = writeChain
      .then(doPersistAndApply, doPersistAndApply)
      .finally(() => {
        pendingWrites -= 1;
      });
    return writeChain;
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes[core.STORAGE_KEY]) return;
    const incoming = core.normalizeState(changes[core.STORAGE_KEY].newValue);
    if (incoming.enabled === state.enabled && JSON.stringify(incoming.rules) === JSON.stringify(state.rules)) {
      return;
    }
    state.enabled = incoming.enabled;
    state.rules = incoming.rules;
    els.masterToggle.checked = state.enabled;
    renderRules();
    renderStatus();
    if (picker.open) {
      updateTileSelections();
      updatePickControls();
    }
  });

  // ---------- library ----------

  function applyLibrary(response) {
    const flat = [];
    const seen = new Set();
    for (const pkg of response.packages || []) {
      for (const emote of pkg.emotes || []) {
        if (!emote || !emote.hash || seen.has(emote.hash)) continue;
        seen.add(emote.hash);
        flat.push({
          id: emote.id,
          hash: String(emote.hash).toLowerCase(),
          text: emote.text,
          alias: emote.alias || core.cleanText(emote.text),
          url: emote.url,
          isCore: core.isCoreEmote(emote),
        });
      }
    }
    state.emotes = flat;
    state.emoteByHash = new Map(flat.concat(state.textEmotes).map((emote) => [emote.hash, emote]));
    state.emoteByAlt = new Map();
    for (const emote of flat) {
      const key = core.altKey(emote.text);
      if (key && !state.emoteByAlt.has(key)) state.emoteByAlt.set(key, emote);
    }
    state.libraryLoaded = true;
    state.librarySource = response.source || '';
    state.libraryFetchedAt = response.fetchedAt || 0;
    state.librarySnapshotAt = response.snapshotAt || '';
  }

  async function loadLibrary(force) {
    if (state.libraryLoading) return null;
    state.libraryLoading = true;
    updateLibraryInfo();

    let response = null;
    try {
      response = await sendRuntimeMessage({ type: 'BER_GET_EMOTES', force: !!force });
      if (response && Array.isArray(response.packages) && response.packages.length) {
        applyLibrary(response);
        state.libraryError = '';
      } else {
        state.libraryError = (response && response.error) || 'empty';
      }
    } catch (error) {
      state.libraryError = String(error);
    }

    state.libraryLoading = false;
    updateLibraryInfo();
    renderStatus();
    if (!state.rules.length) renderEmptyArt();
    if (picker.open) renderPickerAll();
    return response;
  }

  function updateLibraryInfo() {
    if (state.libraryLoading) {
      els.libraryInfo.textContent = state.libraryLoaded ? '表情库更新中…' : '表情库加载中…';
      els.libraryInfo.title = '正在获取 B 站评论区自带表情';
      return;
    }
    if (!state.libraryLoaded) {
      els.libraryInfo.textContent = state.libraryError ? '表情库加载失败' : '表情库未加载';
      els.libraryInfo.title = state.libraryError ? '请检查网络后重新打开插件' : '';
      return;
    }
    const count = state.emotes.length + state.textEmotes.length;
    let text = '表情库 · ' + count + ' 个';
    let tip =
      '来源：B 站评论区自带表情 ' + state.emotes.length + ' 个 + 括号文字 ' + state.textEmotes.length + ' 个';
    if (state.librarySource === 'live') {
      tip += '（刚刚从 B 站更新）';
    } else if (state.librarySource === 'cache') {
      text = '表情库缓存 · ' + count + ' 个';
      tip += '（本地缓存，' + formatDateTime(state.libraryFetchedAt) + ' 更新）';
    } else if (state.librarySource === 'fallback') {
      text = '离线表情库 · ' + count + ' 个';
      tip += '（离线快照 ' + (state.librarySnapshotAt || '随插件内置') + '，联网后自动更新）';
    }
    els.libraryInfo.textContent = text;
    els.libraryInfo.title = tip;
  }

  function findLibraryByText(name) {
    const key = String(name || '').toLowerCase();
    return state.emotes.find((emote) => core.cleanText(emote.text).toLowerCase() === key) || null;
  }

  function knownEmoteByHash(hash) {
    if (!hash) return null;
    if (state.emoteByHash.has(hash)) return state.emoteByHash.get(hash);
    for (const rule of state.rules) {
      for (const from of rule.froms || []) {
        if (from.hash === hash) return from;
      }
      if (rule.to.hash === hash) return rule.to;
    }
    return null;
  }

  function emoteFromStatKey(key) {
    if (!key) return null;
    if (key.startsWith('alt:')) {
      return state.emoteByAlt.get(key.slice(4)) || null;
    }
    return knownEmoteByHash(key) || { hash: key, text: '其他表情', alias: '其他表情', url: '' };
  }

  function countForEmote(emote) {
    if (!emote || core.isTextEmote(emote)) return 0;
    const stats = state.page.kind === 'connected' ? state.page.stats : null;
    if (!stats || !stats.counts) return 0;
    const hash = String(emote.hash || '').toLowerCase();
    if (hash && stats.counts[hash]) return stats.counts[hash];
    const alt = stats.counts['alt:' + core.altKey(emote.text)];
    return alt || 0;
  }

  function hitsForRule(rule) {
    if (!state.enabled || !rule || !rule.enabled) return 0;
    let hits = 0;
    for (const from of rule.froms || []) {
      hits += countForEmote(from);
    }
    return hits;
  }

  function sortedDetected(counts) {
    return Object.keys(counts || {})
      .map((key) => ({ key, count: counts[key] || 0 }))
      .filter((item) => item.count > 0)
      .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
  }

  // ---------- active tab ----------

  async function refreshActiveTab() {
    const tab = await queryActiveTab();
    if (!tab || tab.id == null) {
      state.page = { kind: 'unsupported', tabId: null, tabUrl: '', stats: null, reloading: false };
      renderStatus();
      updateRuleHits();
      return;
    }
    const url = tab.url || '';
    if (url && !SUPPORTED_URL_RE.test(url)) {
      state.page = { kind: 'unsupported', tabId: tab.id, tabUrl: url, stats: null, reloading: false };
      renderStatus();
      updateRuleHits();
      return;
    }
    let stats = await requestStats(tab.id);
    if (!stats && url && SUPPORTED_URL_RE.test(url)) {
      const injected = await injectContentScript(tab.id);
      if (injected) stats = await requestStats(tab.id);
    }
    if (stats) {
      state.page = { kind: 'connected', tabId: tab.id, tabUrl: stats.url || url, stats: stats, reloading: false };
    } else if (url) {
      state.page = { kind: 'needs-reload', tabId: tab.id, tabUrl: url, stats: null, reloading: false };
    } else {
      state.page = { kind: 'unsupported', tabId: tab.id, tabUrl: '', stats: null, reloading: false };
    }
    renderStatus();
    updateRuleHits();
  }

  function handleReloadClick() {
    if (state.page.kind !== 'needs-reload' || state.page.tabId == null || state.page.reloading) return;
    const tabId = state.page.tabId;
    state.page.reloading = true;
    renderStatus();
    try {
      chrome.tabs.reload(tabId, {}, () => {
        void chrome.runtime.lastError;
      });
    } catch (_) {
      // 刷新失败时由轮询超时恢复按钮
    }
    pollAfterReload(tabId);
  }

  async function pollAfterReload(tabId) {
    for (let i = 0; i < 15; i += 1) {
      await sleep(700);
      if (state.page.tabId !== tabId || state.page.kind !== 'needs-reload') return;
      const stats = await requestStats(tabId);
      if (stats && state.page.tabId === tabId) {
        state.page.kind = 'connected';
        state.page.stats = stats;
        state.page.reloading = false;
        renderStatus();
        updateRuleHits();
        return;
      }
    }
    if (state.page.tabId === tabId && state.page.kind === 'needs-reload') {
      state.page.reloading = false;
      renderStatus();
    }
  }

  async function pollStats() {
    if (statsRefreshing || pendingWrites > 0) return;
    if (document.hidden) return;
    if (state.page.kind !== 'connected' || state.page.tabId == null) return;
    const tabId = state.page.tabId;
    statsRefreshing = true;
    const stats = await requestStats(tabId);
    statsRefreshing = false;
    if (!stats) return;
    if (state.page.kind !== 'connected' || state.page.tabId !== tabId) return;
    const prev = state.page.stats;
    const changed =
      !prev ||
      prev.total !== stats.total ||
      prev.replaced !== stats.replaced ||
      prev.hasCommentHost !== stats.hasCommentHost ||
      JSON.stringify(prev.counts) !== JSON.stringify(stats.counts);
    state.page.stats = stats;
    if (changed) {
      renderStatus();
      updateRuleHits();
      if (picker.open) renderPickerGrid({ preserveScroll: true });
    }
  }

  // ---------- status card ----------

  function buildStatusMain(opts) {
    const main = el('div', 'status-main');
    main.appendChild(el('span', 'status-dot'));
    const copy = el('div', 'status-copy');
    const titleRow = el('div', 'status-title-row');
    titleRow.appendChild(el('span', 'status-title', opts.title));
    if (opts.pill) titleRow.appendChild(el('span', 'status-pill', opts.pill));
    copy.appendChild(titleRow);
    main.appendChild(copy);
    return main;
  }

  function buildStatusChip(emote, count) {
    const chip = el('span', 'status-emote-chip');
    const url = emoteThumb(emote, core.INLINE_SUFFIX);
    if (url) chip.appendChild(makeImg(url, ''));
    const name = core.cleanText(emote.text || emote.alias || '表情');
    chip.appendChild(el('span', '', name));
    chip.appendChild(el('b', '', '×' + count));
    chip.title = name + ' ×' + count;
    return chip;
  }

  function renderStatus() {
    const card = els.statusCard;
    const page = state.page;

    if (page.kind === 'loading') {
      card.className = 'status-card status--loading';
      card.textContent = '';
      const row = el('div', 'status-loading-row');
      row.appendChild(el('span', 'spinner'));
      row.appendChild(el('span', '', '正在检测当前页面…'));
      card.appendChild(row);
      return;
    }

    if (page.kind === 'unsupported') {
      card.className = 'status-card status--idle';
      card.textContent = '';
      card.appendChild(buildStatusMain({ title: '等待打开 B 站视频' }));
      return;
    }

    if (page.kind === 'needs-reload') {
      card.className = 'status-card status--warn';
      card.textContent = '';
      const main = buildStatusMain({
        title: page.reloading ? '正在刷新页面…' : '尚未连接到当前页面',
      });
      if (page.reloading) {
        main.appendChild(el('span', 'spinner'));
      } else {
        const btn = el('button', 'status-action', '刷新页面');
        btn.type = 'button';
        btn.addEventListener('click', handleReloadClick);
        main.appendChild(btn);
      }
      card.appendChild(main);
      return;
    }

    const stats = page.stats || { total: 0, replaced: 0, counts: {}, hasCommentHost: false };
    const total = stats.total || 0;
    const replaced = stats.replaced || 0;
    const detected = sortedDetected(stats.counts);

    let variant;
    let title;
    let pill = '';

    if (!state.enabled) {
      variant = 'off';
      title = '替换已暂停';
    } else if (total === 0) {
      variant = 'idle';
      title = stats.hasCommentHost ? '评论区暂无自带表情' : '已连接当前页面';
    } else if (replaced === 0) {
      variant = 'detect';
      title = '检测到 ' + total + ' 个自带表情';
    } else {
      variant = 'ok';
      title = '检测到 ' + total + ' 个自带表情';
      pill = '已替换 ' + replaced + ' 处';
    }

    card.className = 'status-card status--' + variant;
    card.textContent = '';
    card.appendChild(buildStatusMain({ title: title, pill: pill }));

    if (detected.length) {
      const row = el('div', 'status-emotes');
      const limit = 10;
      for (const item of detected.slice(0, limit)) {
        const emote = emoteFromStatKey(item.key);
        if (emote) row.appendChild(buildStatusChip(emote, item.count));
      }
      if (detected.length > limit) {
        row.appendChild(el('span', 'status-emote-chip', '还有 ' + (detected.length - limit) + ' 种…'));
      }
      card.appendChild(row);
    }
  }

  // ---------- rules list ----------

  function renderRules() {
    const list = els.rulesList;
    const wrap = els.rulesWrap;
    const scrollTop = wrap.scrollTop;
    list.textContent = '';
    els.ruleCount.textContent = String(state.rules.length);

    if (!state.rules.length) {
      list.hidden = true;
      els.emptyState.hidden = false;
      renderEmptyArt();
      wrap.scrollTop = 0;
      return;
    }

    list.hidden = false;
    els.emptyState.hidden = true;
    for (const rule of state.rules) {
      list.appendChild(buildRuleCard(rule));
    }
    wrap.scrollTop = scrollTop;
    updateRuleHits();
  }

  function renderEmptyArt() {
    const box = els.emptyState;
    box.textContent = '';

    const fromEmote = findLibraryByText('doge') || state.emotes[0] || null;
    const toEmote = findLibraryByText('微笑') || state.emotes[1] || state.emotes[0] || null;

    const art = el('div', 'empty-art');
    const fromFace = el('div', 'empty-face');
    if (fromEmote) fromFace.appendChild(makeImg(emoteThumb(fromEmote, core.GRID_SUFFIX), ''));
    const arrow = el('span', 'empty-arrow');
    arrow.innerHTML = ICONS.arrow;
    const toFace = el('div', 'empty-face to');
    if (toEmote) toFace.appendChild(makeImg(emoteThumb(toEmote, core.GRID_SUFFIX), ''));
    art.appendChild(fromFace);
    art.appendChild(arrow);
    art.appendChild(toFace);

    const title = el('h3', '', '还没有替换规则');
    const btn = el('button', 'btn btn-primary', '新建第一条规则');
    btn.type = 'button';
    btn.addEventListener('click', () => openPicker({ mode: 'create' }));

    box.appendChild(art);
    box.appendChild(title);
    box.appendChild(btn);
  }

  function fromNames(froms) {
    return (froms || []).map((from) => core.cleanText(from.text)).filter(Boolean);
  }

  function fromShortLabel(froms) {
    const names = fromNames(froms);
    if (!names.length) return '';
    if (names.length === 1) return names[0];
    if (names.length === 2) return names[0] + '、' + names[1];
    return names[0] + ' 等 ' + names.length + ' 个';
  }

  function buildRuleEmote(emote, kind, roleLabel) {
    const wrap = el('div', 'rule-emote rule-emote--' + kind);
    const thumb = el('span', 'rule-thumb');
    if (core.isTextEmote(emote)) {
      thumb.appendChild(el('span', 'rule-text-glyph', '（）'));
    } else {
      const src = emoteThumb(emote, core.GRID_SUFFIX);
      if (src) thumb.appendChild(makeImg(src, ''));
    }
    wrap.appendChild(thumb);

    const info = el('span', 'rule-emote-info');
    const text = core.cleanText(emote.text);
    const name = el('span', 'rule-emote-name', text);
    name.title = text;
    info.appendChild(name);
    info.appendChild(el('span', 'rule-emote-role', roleLabel));
    wrap.appendChild(info);
    return wrap;
  }

  function buildRuleFromEmote(rule) {
    const froms = Array.isArray(rule.froms) ? rule.froms : [];
    const wrap = el('div', 'rule-emote rule-emote--from');
    const thumb = el('span', 'rule-thumb');
    const first = froms[0];
    if (first) {
      const src = emoteThumb(first, core.GRID_SUFFIX);
      if (src) thumb.appendChild(makeImg(src, ''));
    }
    if (froms.length > 1) {
      const more = el('span', 'rule-thumb-more', String(froms.length));
      more.title = '共 ' + froms.length + ' 个被替换表情';
      thumb.appendChild(more);
    }
    wrap.appendChild(thumb);

    const fullNames = fromNames(froms);
    const info = el('span', 'rule-emote-info');
    const name = el('span', 'rule-emote-name', fromShortLabel(froms));
    name.title = fullNames.join('、');
    info.appendChild(name);
    info.appendChild(el('span', 'rule-emote-role', '被替换'));
    wrap.appendChild(info);
    wrap.title = fullNames.join('、');
    return wrap;
  }

  function buildIconButton(className, svg, label) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = className;
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.innerHTML = svg;
    return btn;
  }

  function buildRuleCard(rule) {
    const card = el('div', 'rule-card' + (rule.enabled ? '' : ' is-disabled'));
    card.dataset.id = rule.id;

    const emotes = el('div', 'rule-emotes');
    emotes.appendChild(buildRuleFromEmote(rule));
    const arrow = el('span', 'rule-arrow');
    arrow.innerHTML = ICONS.arrow;
    emotes.appendChild(arrow);
    emotes.appendChild(buildRuleEmote(rule.to, 'to', '替换为'));
    card.appendChild(emotes);

    const actions = el('div', 'rule-actions');
    const hits = el('span', 'rule-hits');
    hits.hidden = true;
    actions.appendChild(hits);

    const switchLabel = el('label', 'mini-switch');
    switchLabel.title = rule.enabled ? '停用这条规则' : '启用这条规则';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = rule.enabled;
    checkbox.setAttribute('aria-label', '启用规则：' + fromShortLabel(rule.froms) + ' 替换为 ' + core.cleanText(rule.to.text));
    switchLabel.appendChild(checkbox);
    switchLabel.appendChild(document.createElement('span'));
    switchLabel.addEventListener('click', (event) => event.stopPropagation());
    checkbox.addEventListener('change', () => setRuleEnabled(rule.id, checkbox.checked));
    actions.appendChild(switchLabel);

    const editBtn = buildIconButton('rule-btn rule-btn-edit', ICONS.edit, '编辑规则');
    editBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      openPicker({ mode: 'edit', ruleId: rule.id });
    });
    actions.appendChild(editBtn);

    const deleteBtn = buildIconButton('rule-btn rule-btn-delete', ICONS.trash, '删除规则');
    deleteBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      deleteRule(rule.id);
    });
    actions.appendChild(deleteBtn);

    card.appendChild(actions);
    card.addEventListener('click', () => openPicker({ mode: 'edit', ruleId: rule.id }));
    return card;
  }

  function updateRuleHits() {
    const cards = els.rulesList.querySelectorAll('.rule-card');
    const connected = state.page.kind === 'connected';
    for (const card of cards) {
      const rule = state.rules.find((item) => item.id === card.dataset.id);
      const badge = card.querySelector('.rule-hits');
      if (!badge) continue;
      const hits = hitsForRule(rule);
      if (hits > 0) {
        badge.textContent = '本页 ×' + hits;
        badge.title = '当前页面命中 ' + hits + ' 处';
        badge.classList.remove('is-zero');
        badge.hidden = false;
      } else if (connected && state.enabled && rule && rule.enabled) {
        badge.textContent = '本页 ×0';
        badge.title = '当前页面已加载的评论里还没有出现这个表情';
        badge.classList.add('is-zero');
        badge.hidden = false;
      } else {
        badge.textContent = '';
        badge.title = '';
        badge.classList.remove('is-zero');
        badge.hidden = true;
      }
    }
  }

  function setRuleEnabled(ruleId, enabled) {
    const rule = state.rules.find((item) => item.id === ruleId);
    if (!rule) return;
    rule.enabled = !!enabled;
    renderRules();
    renderStatus();
    queuePersist();
  }

  function deleteRule(ruleId) {
    const index = state.rules.findIndex((item) => item.id === ruleId);
    if (index === -1) return;
    const removed = state.rules.splice(index, 1)[0];
    if (picker.open && picker.mode === 'edit' && picker.ruleId === ruleId) closePicker();
    renderRules();
    renderStatus();
    if (picker.open) updateTileSelections();
    queuePersist();
    showToast('已删除「' + fromShortLabel(removed.froms) + '」的替换规则');
  }

  function onMasterChange() {
    state.enabled = els.masterToggle.checked;
    updateRuleHits();
    renderStatus();
    if (picker.open) updateTileSelections();
    queuePersist();
  }

  // ---------- picker ----------

  function openPicker(options) {
    const wantEdit = options && options.mode === 'edit' && options.ruleId;
    picker.mode = wantEdit ? 'edit' : 'create';
    picker.ruleId = wantEdit ? options.ruleId : null;
    picker.query = '';
    picker.group = 'all';
    picker.activeSlot = 'from';
    picker.froms = [];
    picker.to = null;

    if (wantEdit) {
      const rule = state.rules.find((item) => item.id === picker.ruleId);
      if (rule) {
        picker.froms = rule.froms.map(emoteSelection);
        picker.to = emoteSelection(rule.to);
      } else {
        picker.mode = 'create';
        picker.ruleId = null;
      }
    }

    picker.open = true;
    els.searchInput.value = '';
    els.searchClear.hidden = true;
    els.gridWrap.scrollTop = 0;
    els.pickerTitle.textContent = picker.mode === 'edit' ? '编辑替换规则' : '新建替换规则';
    els.picker.hidden = false;
    renderPickerAll();
    try {
      els.searchInput.focus({ preventScroll: true });
    } catch (_) {
      // 忽略聚焦失败
    }
  }

  function closePicker() {
    picker.open = false;
    els.picker.hidden = true;
  }

  function renderPickerAll() {
    renderChips();
    updateSlotUI();
    renderPickerGrid();
  }

  function renderChips() {
    const box = els.groupChips;
    box.textContent = '';
    const counts = {
      all: state.emotes.length + state.textEmotes.length,
      core: 0,
      collab: 0,
      text: state.textEmotes.length,
    };
    for (const emote of state.emotes) {
      if (emote.isCore) counts.core += 1;
      else counts.collab += 1;
    }
    const defs = [
      { key: 'all', label: '全部' },
      { key: 'core', label: '小黄脸' },
      { key: 'collab', label: '联动' },
      { key: 'text', label: '文字' },
    ];
    for (const def of defs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip' + (picker.group === def.key ? ' is-active' : '');
      btn.dataset.group = def.key;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', picker.group === def.key ? 'true' : 'false');
      btn.appendChild(el('span', '', def.label));
      btn.appendChild(el('span', 'chip-count', String(counts[def.key])));
      box.appendChild(btn);
    }
    if (picker.froms.length > 0) {
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.className = 'chip chip-clear';
      clear.title = '取消所有已选的被替换表情';
      clear.appendChild(el('span', '', '清空已选'));
      clear.appendChild(el('span', 'chip-count', String(picker.froms.length)));
      box.appendChild(clear);
    }
  }

  function filteredEmotes() {
    const tokens = picker.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    let source;
    if (picker.group === 'text') source = state.textEmotes;
    else if (picker.group === 'all') source = state.emotes.concat(state.textEmotes);
    else source = state.emotes;
    const matched = source.filter((emote) => {
      if (picker.group === 'core' && !emote.isCore) return false;
      if (picker.group === 'collab' && (emote.isCore || core.isTextEmote(emote))) return false;
      if (!tokens.length) return true;
      const haystack = (core.cleanText(emote.text) + ' ' + emote.text + ' ' + emote.alias).toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
    return matched
      .map((emote, index) => ({ emote, index, count: countForEmote(emote) }))
      .sort((a, b) => b.count - a.count || a.index - b.index)
      .map((item) => item.emote);
  }

  function tileTitle(emote) {
    if (core.isTextEmote(emote)) return emote.text;
    const clean = core.cleanText(emote.text);
    if (emote.alias && emote.alias.toLowerCase() !== clean.toLowerCase()) {
      return emote.text + '（' + emote.alias + '）';
    }
    return emote.text;
  }

  function updateTileBadges(tile, emote) {
    const isFrom = picker.froms.some((item) => item.hash === emote.hash);
    const isTo = !!(picker.to && picker.to.hash === emote.hash);
    const locked = core.isTextEmote(emote) && picker.activeSlot === 'from' && !isTo;
    tile.classList.toggle('is-from', isFrom);
    tile.classList.toggle('is-to', isTo);
    tile.classList.toggle('is-locked', locked);
    if (locked) tile.setAttribute('aria-disabled', 'true');
    else tile.removeAttribute('aria-disabled');
    tile.setAttribute('aria-selected', isFrom || isTo ? 'true' : 'false');

    const role = tile.querySelector('.tile-role');
    if (role) {
      if (isFrom && isTo) {
        role.hidden = false;
        role.textContent = '原·新';
      } else if (isFrom) {
        role.hidden = false;
        role.textContent = '原';
      } else if (isTo) {
        role.hidden = false;
        role.textContent = '新';
      } else {
        role.hidden = true;
        role.textContent = '';
      }
    }

    const hit = tile.querySelector('.tile-hit');
    if (hit) {
      const count = countForEmote(emote);
      if (count > 0) {
        hit.hidden = false;
        hit.textContent = '×' + count;
        hit.title = '当前页面出现 ' + count + ' 次';
      } else {
        hit.hidden = true;
        hit.textContent = '';
        hit.removeAttribute('title');
      }
    }
  }

  function buildEmoteTile(emote) {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'emote-tile';
    tile.dataset.hash = emote.hash;
    tile.setAttribute('role', 'option');
    tile.setAttribute('aria-selected', 'false');
    tile.title = tileTitle(emote);

    if (core.isTextEmote(emote)) {
      tile.classList.add('is-text');
      tile.appendChild(el('span', 'tile-text', emote.text));
    } else {
      const src = emoteThumb(emote, core.GRID_SUFFIX);
      if (src) tile.appendChild(makeImg(src, ''));
    }

    tile.appendChild(el('span', 'tile-label', core.cleanText(emote.text)));
    const role = el('span', 'tile-role');
    role.hidden = true;
    tile.appendChild(role);
    const hit = el('span', 'tile-hit');
    hit.hidden = true;
    tile.appendChild(hit);

    updateTileBadges(tile, emote);
    return tile;
  }

  function updateTileSelections() {
    for (const tile of els.emoteGrid.children) {
      const emote = state.emoteByHash.get(tile.dataset.hash);
      if (emote) updateTileBadges(tile, emote);
    }
  }

  function renderPickerGrid(options) {
    const preserveScroll = !!(options && options.preserveScroll);
    const prevScroll = preserveScroll ? els.gridWrap.scrollTop : 0;
    const grid = els.emoteGrid;
    const wrap = els.gridWrap;
    grid.textContent = '';

    if (!state.libraryLoaded) {
      grid.hidden = true;
      els.gridEmpty.hidden = false;
      els.resetFilterBtn.hidden = true;
      els.gridEmptyText.textContent = state.libraryLoading ? '表情库加载中…' : '表情库加载失败，请点击上方刷新按钮重试';
      wrap.scrollTop = 0;
      updatePickControls();
      return;
    }

    const list = filteredEmotes();
    if (!list.length) {
      grid.hidden = true;
      els.gridEmpty.hidden = false;
      els.resetFilterBtn.hidden = false;
      const query = picker.query.trim();
      els.gridEmptyText.textContent = query
        ? '没有找到与“' + query + '”相关的表情'
        : '这个分类下暂时没有表情';
      wrap.scrollTop = 0;
      updatePickControls();
      return;
    }

    grid.hidden = false;
    els.gridEmpty.hidden = true;
    const frag = document.createDocumentFragment();
    for (const emote of list) frag.appendChild(buildEmoteTile(emote));
    grid.appendChild(frag);
    wrap.scrollTop = preserveScroll ? prevScroll : 0;
    updatePickControls();
  }

  function renderSlot(slotEl, thumbEl, nameEl, emote, placeholder) {
    thumbEl.textContent = '';
    if (emote) {
      if (core.isTextEmote(emote)) {
        thumbEl.appendChild(el('span', 'slot-text-glyph', '（）'));
      } else {
        const src = emoteThumb(emote, core.GRID_SUFFIX);
        if (src) thumbEl.appendChild(makeImg(src, ''));
      }
      nameEl.textContent = core.cleanText(emote.text);
      slotEl.classList.add('is-filled');
      slotEl.title = emote.text;
    } else {
      const holder = document.createElement('span');
      holder.innerHTML = ICONS.plus;
      if (holder.firstElementChild) thumbEl.appendChild(holder.firstElementChild);
      nameEl.textContent = placeholder;
      slotEl.classList.remove('is-filled');
      slotEl.removeAttribute('title');
    }
  }

  function renderFromSlot() {
    const slotEl = els.fromSlot;
    const thumbEl = els.fromThumb;
    const nameEl = els.fromName;
    thumbEl.textContent = '';
    const froms = picker.froms;
    if (froms.length) {
      const src = emoteThumb(froms[0], core.GRID_SUFFIX);
      if (src) thumbEl.appendChild(makeImg(src, ''));
      if (froms.length > 1) thumbEl.appendChild(el('span', 'slot-more', String(froms.length)));
      nameEl.textContent = fromShortLabel(froms);
      slotEl.classList.add('is-filled');
      slotEl.title = fromNames(froms).join('、');
    } else {
      const holder = document.createElement('span');
      holder.innerHTML = ICONS.plus;
      if (holder.firstElementChild) thumbEl.appendChild(holder.firstElementChild);
      nameEl.textContent = '选择表情';
      slotEl.classList.remove('is-filled');
      slotEl.removeAttribute('title');
    }
  }

  function updateSlotUI() {
    renderFromSlot();
    renderSlot(els.toSlot, els.toThumb, els.toName, picker.to, '选择表情');
    const fromActive = picker.activeSlot === 'from';
    els.fromSlot.classList.toggle('is-active', fromActive);
    els.toSlot.classList.toggle('is-active', !fromActive);
    if (els.pickArrow) {
      const isNext = fromActive && picker.froms.length > 0 && !picker.to;
      els.pickArrow.classList.toggle('is-next', isNext);
      const label = fromActive ? '切换到「替换为」' : '切换到「被替换」';
      els.pickArrow.title = label;
      els.pickArrow.setAttribute('aria-label', label);
    }
  }

  function setActiveSlot(slot) {
    picker.activeSlot = slot === 'to' ? 'to' : 'from';
    updateSlotUI();
    updateTileSelections();
    updatePickControls();
  }

  function ruleFromHashSet(rule) {
    const set = new Set();
    for (const from of (rule && rule.froms) || []) {
      const hash = String(from.hash || '').toLowerCase();
      if (hash) set.add(hash);
    }
    return set;
  }

  function sameHashSet(a, b) {
    if (a.size !== b.size) return false;
    for (const hash of a) {
      if (!b.has(hash)) return false;
    }
    return true;
  }

  function findExactRuleByFroms(hashes, excludeId) {
    return (
      state.rules.find(
        (rule) => rule.id !== excludeId && sameHashSet(ruleFromHashSet(rule), hashes)
      ) || null
    );
  }

  function removeFromsFromOtherRules(hashes, excludeId) {
    let moved = 0;
    const remainingRules = [];
    for (const rule of state.rules) {
      if (rule.id === excludeId) {
        remainingRules.push(rule);
        continue;
      }
      const remaining = (rule.froms || []).filter(
        (from) => !hashes.has(String(from.hash || '').toLowerCase())
      );
      moved += (rule.froms || []).length - remaining.length;
      if (!remaining.length) continue;
      rule.froms = remaining;
      remainingRules.push(rule);
    }
    state.rules = remainingRules;
    return moved;
  }

  function computePickInfo() {
    const froms = picker.froms;
    const to = picker.to;
    const saveLabel = picker.mode === 'edit' ? '保存修改' : '保存规则';

    if (!froms.length || !to) {
      return { canSave: false, saveLabel: saveLabel };
    }
    const hashes = new Set(froms.map((item) => String(item.hash || '').toLowerCase()));
    if (hashes.has(String(to.hash || '').toLowerCase())) {
      return { canSave: false, saveLabel: saveLabel };
    }
    if (picker.mode === 'create' && findExactRuleByFroms(hashes, null)) {
      return { canSave: true, saveLabel: '更新规则' };
    }
    return { canSave: true, saveLabel: saveLabel };
  }

  function selectableFilteredEmotes() {
    if (!state.libraryLoaded) return [];
    const toHash = picker.to ? picker.to.hash : '';
    return filteredEmotes().filter(
      (emote) => !core.isTextEmote(emote) && emote.hash !== toHash
    );
  }

  function updateSelectAllButton() {
    const btn = els.selectAllBtn;
    const list = picker.activeSlot === 'from' ? selectableFilteredEmotes() : [];
    if (!list.length) {
      btn.hidden = true;
      return;
    }
    const selected = new Set(picker.froms.map((item) => item.hash));
    const allSelected = list.every((emote) => selected.has(emote.hash));
    btn.hidden = false;
    btn.textContent = allSelected ? '取消全选' : '全选';
  }

  function updatePickControls() {
    const info = computePickInfo();
    els.saveRuleBtn.textContent = info.saveLabel;
    els.saveRuleBtn.disabled = !info.canSave;
    updateSelectAllButton();
  }

  function toggleSelectAll() {
    const list = selectableFilteredEmotes();
    if (!list.length) return;
    const selected = new Set(picker.froms.map((item) => item.hash));
    const allSelected = list.every((emote) => selected.has(emote.hash));
    if (allSelected) {
      const drop = new Set(list.map((emote) => emote.hash));
      picker.froms = picker.froms.filter((item) => !drop.has(item.hash));
    } else {
      for (const emote of list) {
        if (!selected.has(emote.hash)) {
          picker.froms.push(emoteSelection(emote));
          selected.add(emote.hash);
        }
      }
    }
    renderChips();
    updateSlotUI();
    updateTileSelections();
    updatePickControls();
  }

  function selectEmote(emote) {
    const selected = emoteSelection(emote);
    if (picker.activeSlot === 'from') {
      if (core.isTextEmote(emote)) {
        showToast('「' + emote.text + '」只能作为替换为');
        return;
      }
      if (picker.to && picker.to.hash === selected.hash) {
        showToast('「' + core.cleanText(selected.text) + '」已设为替换为');
        return;
      }
      const index = picker.froms.findIndex((item) => item.hash === selected.hash);
      if (index >= 0) picker.froms.splice(index, 1);
      else picker.froms.push(selected);
    } else {
      picker.froms = picker.froms.filter((item) => item.hash !== selected.hash);
      picker.to = selected;
    }
    renderChips();
    updateSlotUI();
    updateTileSelections();
    updatePickControls();
  }

  function savePicker() {
    const info = computePickInfo();
    if (!info.canSave || !picker.froms.length || !picker.to) return;
    const froms = picker.froms.map(emoteSelection);
    const to = emoteSelection(picker.to);
    const hashes = new Set(froms.map((item) => item.hash));
    const newRule = core.makeRule(froms, to);
    if (!newRule) {
      showToast('规则无效，请重新选择');
      return;
    }

    if (picker.mode === 'edit') {
      const rule = state.rules.find((item) => item.id === picker.ruleId);
      if (!rule) {
        showToast('这条规则已不存在');
        closePicker();
        renderRules();
        renderStatus();
        return;
      }
      removeFromsFromOtherRules(hashes, rule.id);
      rule.froms = froms;
      rule.to = to;
      closePicker();
      renderRules();
      renderStatus();
      queuePersist();
      showToast('规则已更新');
      return;
    }

    const exact = findExactRuleByFroms(hashes, null);
    if (exact) {
      removeFromsFromOtherRules(hashes, exact.id);
      exact.froms = froms;
      exact.to = to;
      exact.enabled = true;
      closePicker();
      renderRules();
      renderStatus();
      queuePersist();
      showToast(
        froms.length > 1
          ? '已更新 ' + froms.length + ' 个表情的替换规则'
          : '已更新「' + core.cleanText(froms[0].text) + '」的替换表情'
      );
      return;
    }

    const moved = removeFromsFromOtherRules(hashes, null);
    state.rules.push(newRule);
    closePicker();
    renderRules();
    renderStatus();
    queuePersist();
    if (froms.length > 1) {
      showToast(
        '已添加规则：' + froms.length + ' 个表情 → ' + core.cleanText(to.text) +
          (moved > 0 ? '（含 ' + moved + ' 个已移入）' : '')
      );
    } else {
      showToast(
        '已添加规则：' + core.cleanText(froms[0].text) + ' → ' + core.cleanText(to.text) +
          (moved > 0 ? '（已移入）' : '')
      );
    }
  }

  function resetFilters() {
    picker.query = '';
    picker.group = 'all';
    els.searchInput.value = '';
    els.searchClear.hidden = true;
    renderChips();
    renderPickerGrid();
  }

  // ---------- events ----------

  function bindEvents() {
    els.masterToggle.addEventListener('change', onMasterChange);
    els.addRuleBtn.addEventListener('click', () => openPicker({ mode: 'create' }));

    els.pickerBack.addEventListener('click', closePicker);
    els.pickerClose.addEventListener('click', closePicker);
    els.cancelPickBtn.addEventListener('click', closePicker);
    els.saveRuleBtn.addEventListener('click', savePicker);
    els.selectAllBtn.addEventListener('click', toggleSelectAll);

    els.fromSlot.addEventListener('click', () => setActiveSlot('from'));
    els.toSlot.addEventListener('click', () => setActiveSlot('to'));
    if (els.pickArrow) {
      els.pickArrow.addEventListener('click', () => {
        setActiveSlot(picker.activeSlot === 'from' ? 'to' : 'from');
      });
    }

    els.searchInput.addEventListener('input', () => {
      picker.query = els.searchInput.value;
      els.searchClear.hidden = !picker.query;
      renderPickerGrid();
    });
    els.searchClear.addEventListener('click', () => {
      picker.query = '';
      els.searchInput.value = '';
      els.searchClear.hidden = true;
      renderPickerGrid();
      try {
        els.searchInput.focus({ preventScroll: true });
      } catch (_) {
        // 忽略聚焦失败
      }
    });

    els.refreshLibraryBtn.addEventListener('click', onRefreshClick);
    els.groupChips.addEventListener('click', (event) => {
      if (event.target.closest('.chip-clear')) {
        picker.froms = [];
        renderChips();
        updateSlotUI();
        updateTileSelections();
        updatePickControls();
        return;
      }
      const chip = event.target.closest('.chip');
      if (!chip) return;
      const group = chip.dataset.group;
      if (!group || group === picker.group) return;
      picker.group = group;
      renderChips();
      renderPickerGrid();
    });

    els.emoteGrid.addEventListener('click', (event) => {
      const tile = event.target.closest('.emote-tile');
      if (!tile) return;
      const emote = state.emoteByHash.get(tile.dataset.hash);
      if (emote) selectEmote(emote);
    });

    els.resetFilterBtn.addEventListener('click', resetFilters);

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && picker.open) {
        event.preventDefault();
        closePicker();
      }
    });
  }

  async function onRefreshClick() {
    if (state.libraryLoading) return;
    els.refreshLibraryBtn.classList.add('is-spinning');
    const response = await loadLibrary(true);
    els.refreshLibraryBtn.classList.remove('is-spinning');
    if (response && Array.isArray(response.packages) && response.packages.length) {
      if (response.source === 'live') showToast('表情库已从 B 站更新');
      else if (response.source === 'cache') showToast('网络请求失败，已保留缓存表情库');
      else showToast('网络不可用，已使用离线表情库');
    } else {
      showToast('刷新失败，请稍后重试');
    }
  }

  async function init() {
    bindEvents();
    renderStatus();
    await loadState();
    renderRules();
    updateLibraryInfo();
    await Promise.all([refreshActiveTab(), loadLibrary(false)]);
    setInterval(pollStats, 1500);
  }

  init().catch(() => {
    els.statusCard.className = 'status-card status--warn';
    els.statusCard.textContent = '';
    els.statusCard.appendChild(
      buildStatusMain({
        title: '插件初始化失败',
      })
    );
  });
})();
