(() => {
  'use strict';
  const previous = globalThis.__berEmoteReplacer;
  if (previous && typeof previous.dispose === 'function') {
    try {
      previous.dispose();
    } catch (_) {
      // 旧脚本已失效时忽略清理异常
    }
  }

  const core = globalThis.BERCore;
  if (!core) return;

  const ROOT_TAG = 'bili-comments';
  const RICH_TAG = 'bili-rich-text';
  const COMMENT_HOST_RE = /^bili-(comment|rich-text)/;
  const EMOTE_SRC_RE = /\/bfs\/emote\/[0-9a-zA-Z]+\.(?:png|jpe?g|webp|gif)/i;
  const LEGACY_SELECTOR = [
    '#commentapp .reply-item .reply-content img[src*="/bfs/emote/"]',
    '#commentapp .reply-item .sub-reply-content img[src*="/bfs/emote/"]',
    '#comment .reply-item .reply-content img[src*="/bfs/emote/"]',
    '#comment .reply-item .sub-reply-content img[src*="/bfs/emote/"]',
  ].join(', ');

  const ATTR = {
    origSrc: 'data-ber-orig-src',
    origAlt: 'data-ber-orig-alt',
    origTitle: 'data-ber-orig-title',
    origHash: 'data-ber-orig-hash',
    origStyle: 'data-ber-orig-style',
    replaced: 'data-ber-replaced',
    targetHash: 'data-ber-target-hash',
    textSpan: 'data-ber-text-span',
  };
  const ORIG_ATTRS = [
    ATTR.origSrc,
    ATTR.origAlt,
    ATTR.origTitle,
    ATTR.origHash,
    ATTR.origStyle,
    ATTR.replaced,
    ATTR.targetHash,
    ATTR.textSpan,
  ];
  const TEXT_SPAN_CLASS = 'ber-text-emote';

  let state = core.normalizeState(null);
  let ruleIndex = core.buildRuleIndex(state.rules);
  let ready = false;
  let disposed = false;
  let scanTimer = 0;
  let tickTimer = 0;
  let textSpanSeq = 0;
  let lastImgs = new Set();

  const observedTargets = new WeakSet();
  const observer = new MutationObserver(() => {
    if (!disposed && ready) scheduleScan(35);
  });
  if (document) observeTarget(document, true);

  function observeTarget(target, isDocument) {
    if (disposed || !target || observedTargets.has(target)) return;
    observedTargets.add(target);
    try {
      observer.observe(
        target,
        isDocument
          ? { childList: true, subtree: true }
          : { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'alt'] }
      );
    } catch (_) {
      observedTargets.delete(target);
    }
  }

  function isEmoteImg(img) {
    if (!img || img.tagName !== 'IMG') return false;
    if (img.hasAttribute(ATTR.origSrc)) return true;
    return EMOTE_SRC_RE.test(img.getAttribute('src') || '');
  }

  function discover(root, depth, out, seenRoots) {
    if (!root || depth > 20 || seenRoots.has(root)) return;
    seenRoots.add(root);
    observeTarget(root, false);

    let elements;
    try {
      elements = root.querySelectorAll('*');
    } catch (_) {
      return;
    }

    for (const el of elements) {
      const shadow = el.shadowRoot;
      if (!shadow || seenRoots.has(shadow)) continue;
      const tag = el.tagName.toLowerCase();
      if (tag === RICH_TAG) {
        seenRoots.add(shadow);
        observeTarget(shadow, false);
        for (const img of shadow.querySelectorAll('#contents img')) {
          if (isEmoteImg(img)) out.add(img);
        }
      } else if (COMMENT_HOST_RE.test(tag)) {
        discover(shadow, depth + 1, out, seenRoots);
      }
    }
  }

  function collectEmoteImgs() {
    const out = new Set();
    const seenRoots = new WeakSet();
    for (const host of document.querySelectorAll(ROOT_TAG)) {
      if (host.shadowRoot) discover(host.shadowRoot, 0, out, seenRoots);
    }
    for (const img of document.querySelectorAll(LEGACY_SELECTOR)) {
      if (isEmoteImg(img)) out.add(img);
    }
    return out;
  }

  function setAttrIfChanged(el, name, value) {
    if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  }

  function rememberOriginal(img) {
    const origSrc = img.getAttribute('src') || '';
    const origAlt = img.getAttribute('alt');
    const origTitle = img.getAttribute('title');
    img.setAttribute(ATTR.origSrc, origSrc);
    if (origAlt !== null) img.setAttribute(ATTR.origAlt, origAlt);
    if (origTitle !== null) img.setAttribute(ATTR.origTitle, origTitle);
    img.setAttribute(ATTR.origHash, core.extractHashFromUrl(origSrc));
  }

  function targetSrcFor(emote) {
    return (
      core.emoteImgUrl(emote.url, core.INLINE_SUFFIX) ||
      'https://i0.hdslb.com/bfs/emote/' + emote.hash + '.png'
    );
  }

  function fromSummary(rule) {
    const froms = Array.isArray(rule.froms) ? rule.froms : [];
    if (!froms.length) return '';
    if (froms.length === 1) return froms[0].text;
    return froms[0].text + ' 等 ' + froms.length + ' 个';
  }

  function nextTextToken() {
    textSpanSeq += 1;
    return 't' + textSpanSeq.toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  }

  function findTextSpan(img, token) {
    if (!token) return null;
    const parent = img.parentNode;
    if (!parent || typeof parent.querySelector !== 'function') return null;
    try {
      return parent.querySelector('span.' + TEXT_SPAN_CLASS + '[' + ATTR.textSpan + '="' + token + '"]');
    } catch (_) {
      return null;
    }
  }

  function deactivateTextSpan(img) {
    const token = img.getAttribute(ATTR.textSpan);
    if (!token) return;
    const span = findTextSpan(img, token);
    if (span) span.remove();
    if (img.hasAttribute(ATTR.origStyle)) {
      img.setAttribute('style', img.getAttribute(ATTR.origStyle) || '');
    } else if (img.hasAttribute('style')) {
      img.removeAttribute('style');
    }
    img.removeAttribute(ATTR.origStyle);
    img.removeAttribute(ATTR.textSpan);
  }

  function ensureTextSpan(img, rule, title) {
    let token = img.getAttribute(ATTR.textSpan);
    if (!token) {
      if (!img.parentNode) return null;
      token = nextTextToken();
      img.setAttribute(ATTR.textSpan, token);
      if (img.hasAttribute('style')) img.setAttribute(ATTR.origStyle, img.getAttribute('style') || '');
      else img.removeAttribute(ATTR.origStyle);
      img.style.display = 'none';
    }
    let span = findTextSpan(img, token);
    if (!span) {
      if (!img.parentNode) return null;
      span = document.createElement('span');
      span.className = TEXT_SPAN_CLASS;
      span.setAttribute(ATTR.textSpan, token);
      img.parentNode.insertBefore(span, img.nextSibling);
    }
    if (span.textContent !== rule.to.text) span.textContent = rule.to.text;
    if (span.getAttribute('title') !== title) span.setAttribute('title', title);
    return span;
  }

  function setReplacement(img, rule) {
    const title = '已替换：' + fromSummary(rule) + ' → ' + rule.to.text;
    if (core.isTextEmote(rule.to)) {
      const span = ensureTextSpan(img, rule, title);
      if (!span) return;
      setAttrIfChanged(img, 'alt', rule.to.text);
      setAttrIfChanged(img, 'title', title);
      setAttrIfChanged(img, ATTR.replaced, String(rule.id));
      setAttrIfChanged(img, ATTR.targetHash, rule.to.hash);
      return;
    }
    deactivateTextSpan(img);
    setAttrIfChanged(img, 'src', targetSrcFor(rule.to));
    setAttrIfChanged(img, 'alt', rule.to.text);
    setAttrIfChanged(img, 'title', title);
    setAttrIfChanged(img, ATTR.replaced, String(rule.id));
    setAttrIfChanged(img, ATTR.targetHash, rule.to.hash);
  }

  function restoreImage(img) {
    deactivateTextSpan(img);
    const origSrc = img.getAttribute(ATTR.origSrc);
    if (origSrc) setAttrIfChanged(img, 'src', origSrc);

    if (img.hasAttribute(ATTR.origAlt)) {
      setAttrIfChanged(img, 'alt', img.getAttribute(ATTR.origAlt) || '');
    } else if (img.hasAttribute('alt')) {
      img.removeAttribute('alt');
    }

    if (img.hasAttribute(ATTR.origTitle)) {
      setAttrIfChanged(img, 'title', img.getAttribute(ATTR.origTitle) || '');
    } else if (img.hasAttribute('title')) {
      img.removeAttribute('title');
    }

    for (const name of ORIG_ATTRS) {
      if (img.hasAttribute(name)) img.removeAttribute(name);
    }
  }

  function applyToImage(img, index) {
    if (img.hasAttribute(ATTR.origSrc)) {
      const origSrc = img.getAttribute(ATTR.origSrc) || '';
      const origHash = img.getAttribute(ATTR.origHash) || core.extractHashFromUrl(origSrc);
      const origAlt = img.getAttribute(ATTR.origAlt) || '';
      const rule = state.enabled ? core.findRule(index, origHash, origAlt) : null;
      if (!rule) {
        restoreImage(img);
        return;
      }
      setReplacement(img, rule);
      return;
    }

    if (!state.enabled) return;
    const src = img.getAttribute('src') || '';
    const hash = core.extractHashFromUrl(src);
    if (!hash) return;
    const rule = core.findRule(index, hash, img.getAttribute('alt') || '');
    if (!rule) return;
    rememberOriginal(img);
    setReplacement(img, rule);
  }

  function scanNow() {
    if (disposed || !ready) return;
    let imgs;
    try {
      imgs = collectEmoteImgs();
    } catch (_) {
      return;
    }
    lastImgs = imgs;
    ruleIndex = core.buildRuleIndex(state.rules);
    for (const img of imgs) {
      try {
        applyToImage(img, ruleIndex);
      } catch (_) {
        // 单张图片异常不影响其余表情
      }
    }
  }

  function scheduleScan(delay) {
    if (disposed || scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = 0;
      if (disposed) return;
      if (!ready) {
        scheduleScan(50);
        return;
      }
      scanNow();
    }, typeof delay === 'number' ? delay : 35);
  }

  function buildStats() {
    const counts = {};
    let total = 0;
    let replaced = 0;

    for (const img of lastImgs) {
      if (!img.isConnected) continue;
      let hash;
      let alt;
      let isReplaced = false;
      if (img.hasAttribute(ATTR.origSrc)) {
        hash = (img.getAttribute(ATTR.origHash) || '').toLowerCase();
        alt = img.getAttribute(ATTR.origAlt) || '';
        isReplaced = img.hasAttribute(ATTR.replaced);
      } else {
        hash = core.extractHashFromUrl(img.getAttribute('src') || '');
        alt = img.getAttribute('alt') || '';
      }
      if (!hash && !alt) continue;
      const key = hash || 'alt:' + core.altKey(alt);
      counts[key] = (counts[key] || 0) + 1;
      total += 1;
      if (isReplaced) replaced += 1;
    }

    return {
      ok: true,
      url: location.href,
      title: document.title,
      enabled: state.enabled,
      total: total,
      replaced: replaced,
      counts: counts,
      ruleCount: state.rules.length,
      hasCommentHost: !!document.querySelector(ROOT_TAG),
    };
  }

  const initPromise = (async () => {
    let stored = null;
    try {
      stored = await chrome.storage.local.get(core.STORAGE_KEY);
    } catch (_) {
      stored = null;
    }
    if (disposed) return;
    state = core.normalizeState(stored ? stored[core.STORAGE_KEY] : null);
    ruleIndex = core.buildRuleIndex(state.rules);
    ready = true;
    scanNow();
  })();

  function onStorageChanged(changes, areaName) {
    if (disposed || areaName !== 'local' || !changes[core.STORAGE_KEY]) return;
    state = core.normalizeState(changes[core.STORAGE_KEY].newValue);
    ruleIndex = core.buildRuleIndex(state.rules);
    if (ready) scheduleScan(0);
  }

  function onRuntimeMessage(message, _sender, sendResponse) {
    if (disposed || !message || typeof message !== 'object') return undefined;
    if (message.type === 'BER_GET_STATS' || message.type === 'BER_APPLY_STATE') {
      initPromise
        .then(() => {
          if (disposed) {
            sendResponse({ ok: false, error: 'disposed' });
            return;
          }
          if (message.type === 'BER_APPLY_STATE' && message.state) {
            state = core.normalizeState(message.state);
            ruleIndex = core.buildRuleIndex(state.rules);
          }
          scanNow();
          sendResponse(buildStats());
        })
        .catch(() => sendResponse({ ok: false, error: 'init_failed' }));
      return true;
    }
    return undefined;
  }

  chrome.storage.onChanged.addListener(onStorageChanged);
  chrome.runtime.onMessage.addListener(onRuntimeMessage);
  tickTimer = setInterval(() => {
    if (!disposed && ready && !document.hidden) scheduleScan(0);
  }, 2000);

  function dispose() {
    if (disposed) return;
    disposed = true;
    try {
      observer.disconnect();
    } catch (_) {
      // 忽略
    }
    if (scanTimer) {
      clearTimeout(scanTimer);
      scanTimer = 0;
    }
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = 0;
    }
    try {
      chrome.storage.onChanged.removeListener(onStorageChanged);
    } catch (_) {
      // 旧扩展上下文失效时忽略
    }
    try {
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    } catch (_) {
      // 旧扩展上下文失效时忽略
    }
  }

  globalThis.__berEmoteReplacer = { dispose: dispose };
})();
