(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.BERCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const STORAGE_KEY = 'berState';
  const CACHE_KEY = 'berEmoteCache';
  const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
  const EMOTE_API_URL = 'https://api.bilibili.com/x/emote/package?business=reply&ids=1';
  const INLINE_SUFFIX = '40w_40h.webp';
  const GRID_SUFFIX = '80w_80h.webp';
  const HASH_RE = /\/bfs\/emote\/([0-9a-zA-Z]+)\.(?:png|jpe?g|webp|gif)/i;
  const TEXT_KEY_PREFIX = 'text:';
  const TEXT_EMOTE_TEXTS = [
    '（悲）',
    '（喜）',
    '（恼）',
    '（大悲）',
    '（半恼）',
    '（全恼）',
    '（大嘘）',
    '（难视）',
    '（确信）',
    '（绝望）',
    '（便乘）',
    '（心虚）',
    '（迫真）',
    '（指正）',
    '（赞赏）',
    '（激寒）',
    '（畏怖）',
    '（即答）',
    '（智将）',
    '（意味深）',
    '（无慈悲）',
  ];
  const TEXT_EMOTES = TEXT_EMOTE_TEXTS.map(function (text) {
    const alias = text.replace(/^[（(]/, '').replace(/[）)]$/, '');
    return {
      id: 'text_' + alias,
      kind: 'text',
      hash: TEXT_KEY_PREFIX + text,
      text: text,
      alias: alias,
      url: '',
    };
  });
  const TEXT_EMOTE_BY_TEXT = new Map(TEXT_EMOTES.map(function (emote) {
    return [emote.text, emote];
  }));

  // 特殊换装表情属于自带小黄脸，不归入联动系列
  const CORE_SERIES = new Set(['doge', '黑眼圈', '生气']);

  function extractHashFromUrl(url) {
    const match = HASH_RE.exec(String(url || ''));
    return match ? match[1].toLowerCase() : '';
  }

  function normalizeEmoteUrl(url) {
    let value = String(url || '').trim();
    if (!value) return '';
    if (value.startsWith('//')) value = 'https:' + value;
    else if (/^http:\/\//i.test(value)) value = 'https://' + value.slice(7);
    return value.replace(/@[^/]*$/, '');
  }

  function emoteImgUrl(emoteOrUrl, suffix) {
    const base = normalizeEmoteUrl(typeof emoteOrUrl === 'string' ? emoteOrUrl : emoteOrUrl && emoteOrUrl.url);
    if (!base) return '';
    return suffix ? base + '@' + suffix : base;
  }

  function cleanText(text) {
    return String(text || '').trim().replace(/^\[([\s\S]*)\]$/, '$1');
  }

  function parseSeries(text) {
    const match = /^\[([^_\]]+)_[^\]]+\]$/.exec(String(text || '').trim());
    return match ? match[1] : '';
  }

  function isCoreEmote(emote) {
    const series = parseSeries(emote && emote.text);
    return !series || CORE_SERIES.has(series);
  }

  function isTextEmote(emote) {
    if (!emote || typeof emote !== 'object') return false;
    if (emote.kind === 'text') return true;
    return String(emote.hash || '').indexOf(TEXT_KEY_PREFIX) === 0;
  }

  function altKey(alt) {
    return String(alt || '').trim().toLowerCase();
  }

  function normalizeEmote(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.kind === 'text' || String(raw.hash || '').indexOf(TEXT_KEY_PREFIX) === 0) {
      const known = TEXT_EMOTE_BY_TEXT.get(String(raw.text || '').trim());
      if (!known) return null;
      return {
        id: known.id,
        kind: 'text',
        hash: known.hash,
        text: known.text,
        alias: known.alias,
        url: '',
      };
    }
    const url = normalizeEmoteUrl(raw.url);
    const hash = String(raw.hash || extractHashFromUrl(url)).toLowerCase();
    const text = String(raw.text || '').trim();
    if (!hash || !text) return null;
    return {
      id: raw.id,
      hash,
      text,
      alias: String(raw.alias || cleanText(text)),
      url,
    };
  }

  function emoteRef(raw) {
    const emote = normalizeEmote(raw);
    if (!emote) return null;
    if (emote.kind === 'text') {
      return { kind: 'text', hash: emote.hash, text: emote.text, alias: emote.alias, url: '' };
    }
    const ref = { hash: emote.hash, text: emote.text, alias: emote.alias, url: emote.url };
    if (emote.id !== undefined && emote.id !== null) ref.id = emote.id;
    return ref;
  }

  function normalizePackages(packages) {
    if (!Array.isArray(packages)) return [];
    const result = [];
    for (const pkg of packages) {
      if (!pkg || typeof pkg !== 'object') continue;
      const rawEmotes = Array.isArray(pkg.emotes) ? pkg.emotes : Array.isArray(pkg.emote) ? pkg.emote : [];
      const emotes = rawEmotes.map(function (item) {
        return normalizeEmote({
          id: item && item.id,
          hash: item && item.hash,
          text: item && item.text,
          alias: item && (item.alias || (item.meta && item.meta.alias)),
          url: item && item.url,
        });
      }).filter(Boolean);
      if (emotes.length) {
        result.push({
          id: pkg.id,
          name: String(pkg.name || pkg.text || '小黄脸'),
          emotes: emotes,
        });
      }
    }
    return result;
  }

  function makeId() {
    return 'r_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  function normalizeFroms(raw) {
    let list = [];
    if (Array.isArray(raw.froms) && raw.froms.length) list = raw.froms;
    else if (Array.isArray(raw.from)) list = raw.from;
    else if (raw.from) list = [raw.from];
    const result = [];
    const seen = new Set();
    for (const item of list) {
      const ref = emoteRef(item);
      if (!ref || isTextEmote(ref) || seen.has(ref.hash)) continue;
      seen.add(ref.hash);
      result.push(ref);
    }
    return result;
  }

  function normalizeRule(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const froms = normalizeFroms(raw);
    const to = emoteRef(raw.to);
    if (!froms.length || !to) return null;
    return {
      id: String(raw.id || makeId()),
      froms: froms,
      to: to,
      enabled: raw.enabled !== false,
    };
  }

  function normalizeState(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const rules = [];
    if (Array.isArray(source.rules)) {
      for (const item of source.rules) {
        const rule = normalizeRule(item);
        if (rule) rules.push(rule);
      }
    }
    return {
      enabled: source.enabled !== false,
      rules: rules,
    };
  }

  function makeRule(from, to, id) {
    const froms = Array.isArray(from) ? from : [from];
    return normalizeRule({ id: id || makeId(), froms: froms, to: to, enabled: true });
  }

  function buildRuleIndex(rules) {
    const byHash = new Map();
    const byAlt = new Map();
    if (!Array.isArray(rules)) return { byHash: byHash, byAlt: byAlt };
    for (const rule of rules) {
      if (!rule || !rule.enabled || !rule.to) continue;
      const froms = Array.isArray(rule.froms) ? rule.froms : rule.from ? [rule.from] : [];
      for (const from of froms) {
        if (!from || isTextEmote(from)) continue;
        const hash = String(from.hash || '').toLowerCase();
        const alt = altKey(from.text);
        if (hash && !byHash.has(hash)) byHash.set(hash, rule);
        if (alt && !byAlt.has(alt)) byAlt.set(alt, rule);
      }
    }
    return { byHash: byHash, byAlt: byAlt };
  }

  function findRule(index, hash, alt) {
    if (!index) return null;
    const normalizedHash = String(hash || '').toLowerCase();
    if (normalizedHash && index.byHash.has(normalizedHash)) return index.byHash.get(normalizedHash);
    const key = altKey(alt);
    if (key && index.byAlt.has(key)) return index.byAlt.get(key);
    return null;
  }

  return {
    STORAGE_KEY: STORAGE_KEY,
    CACHE_KEY: CACHE_KEY,
    CACHE_TTL_MS: CACHE_TTL_MS,
    EMOTE_API_URL: EMOTE_API_URL,
    INLINE_SUFFIX: INLINE_SUFFIX,
    GRID_SUFFIX: GRID_SUFFIX,
    TEXT_KEY_PREFIX: TEXT_KEY_PREFIX,
    TEXT_EMOTES: TEXT_EMOTES,
    extractHashFromUrl: extractHashFromUrl,
    normalizeEmoteUrl: normalizeEmoteUrl,
    emoteImgUrl: emoteImgUrl,
    cleanText: cleanText,
    parseSeries: parseSeries,
    isCoreEmote: isCoreEmote,
    isTextEmote: isTextEmote,
    altKey: altKey,
    normalizeEmote: normalizeEmote,
    emoteRef: emoteRef,
    normalizePackages: normalizePackages,
    makeId: makeId,
    normalizeRule: normalizeRule,
    normalizeState: normalizeState,
    makeRule: makeRule,
    buildRuleIndex: buildRuleIndex,
    findRule: findRule,
  };
});
