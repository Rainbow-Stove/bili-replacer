importScripts('lib/emote-core.js');

const core = self.BERCore;
let fallbackPromise = null;

async function loadFallback() {
  if (!fallbackPromise) {
    fallbackPromise = (async () => {
      try {
        const response = await fetch(chrome.runtime.getURL('data/emotes-fallback.json'));
        const json = await response.json();
        return {
          packages: core.normalizePackages(json.packages),
          snapshotAt: json.snapshotAt || '',
        };
      } catch (error) {
        return { packages: [], snapshotAt: '' };
      }
    })();
  }
  return fallbackPromise;
}

async function fetchLivePackages() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(core.EMOTE_API_URL, {
      credentials: 'omit',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const json = await response.json();
    if (!json || json.code !== 0 || !json.data || !Array.isArray(json.data.packages)) {
      throw new Error('表情接口返回异常');
    }
    const packages = core.normalizePackages(json.data.packages);
    if (!packages.length) throw new Error('表情接口没有返回可用表情');
    return packages;
  } finally {
    clearTimeout(timer);
  }
}

async function readCache() {
  try {
    const stored = await chrome.storage.local.get(core.CACHE_KEY);
    const cache = stored[core.CACHE_KEY];
    if (cache && typeof cache.fetchedAt === 'number' && Array.isArray(cache.packages) && cache.packages.length) {
      return cache;
    }
  } catch (error) {
    // 缓存损坏时按无缓存处理
  }
  return null;
}

async function getEmotes(force) {
  const cache = await readCache();
  const now = Date.now();
  if (!force && cache && now - cache.fetchedAt < core.CACHE_TTL_MS) {
    return { packages: cache.packages, source: 'cache', fetchedAt: cache.fetchedAt };
  }

  try {
    const packages = await fetchLivePackages();
    const fetchedAt = Date.now();
    await chrome.storage.local.set({
      [core.CACHE_KEY]: { fetchedAt: fetchedAt, packages: packages },
    });
    return { packages: packages, source: 'live', fetchedAt: fetchedAt };
  } catch (error) {
    if (cache) {
      return {
        packages: cache.packages,
        source: 'cache',
        fetchedAt: cache.fetchedAt,
        error: String((error && error.message) || error),
      };
    }
    const fallback = await loadFallback();
    if (fallback.packages.length) {
      return {
        packages: fallback.packages,
        source: 'fallback',
        fetchedAt: 0,
        snapshotAt: fallback.snapshotAt,
        error: String((error && error.message) || error),
      };
    }
    return {
      packages: [],
      source: 'none',
      fetchedAt: 0,
      error: String((error && error.message) || error),
    };
  }
}

const SUPPORTED_PAGE_RE = /^https:\/\/www\.bilibili\.com\/(video\/|bangumi\/play\/|list\/|festival\/)/;

async function injectIntoOpenBilibiliTabs() {
  try {
    const tabs = await chrome.tabs.query({ url: 'https://www.bilibili.com/*' });
    for (const tab of tabs) {
      if (!tab || tab.id == null || !SUPPORTED_PAGE_RE.test(tab.url || '')) continue;
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['lib/emote-core.js', 'content.js'],
        });
      } catch (_) {
        // 页面不可注入或仍在加载时忽略，下次打开弹窗会再尝试
      }
    }
  } catch (_) {
    // 查询标签页失败时忽略
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void injectIntoOpenBilibiliTabs();
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return undefined;
  if (message.type === 'BER_GET_EMOTES') {
    getEmotes(message.force === true)
      .then(sendResponse)
      .catch((error) => {
        sendResponse({
          packages: [],
          source: 'none',
          error: String((error && error.message) || error),
        });
      });
    return true;
  }
  return undefined;
});
