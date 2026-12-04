(() => {
  'use strict';

  function validMediaUrl(raw) {
    try {
      const url = new URL(raw);
      if (url.protocol !== 'https:' || url.hostname !== 'pbs.twimg.com' || url.username || url.password) return null;
      if (!/^\/media\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9]+)?$/.test(url.pathname)) return null;
      return url.href;
    } catch {
      return null;
    }
  }

  function validVideoUrl(raw) {
    try {
      const url = new URL(raw);
      if (url.protocol !== 'https:' || url.hostname !== 'video.twimg.com' || url.username || url.password) return null;
      if (/^\/(?:amplify_video|ext_tw_video)\/[0-9]+\/(?:pu\/)?vid\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.mp4$/.test(url.pathname)) {
        return url.href;
      }
      if (/^\/tweet_video\/[A-Za-z0-9_-]+\.mp4$/.test(url.pathname)) return url.href;
      return null;
    } catch {
      return null;
    }
  }

  function safeFilename(raw) {
    if (typeof raw !== 'string') return undefined;
    const cleaned = raw.replace(/[^A-Za-z0-9_.-]/g, '');
    if (!cleaned || cleaned.startsWith('.') || cleaned.includes('..') || cleaned.length > 120) return undefined;
    return cleaned;
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const validator = message?.type === 'downloadImages' ? validMediaUrl :
      message?.type === 'downloadVideos' ? validVideoUrl : null;
    if (!validator || !Array.isArray(message.items)) return;
    if (!sender.tab?.url) { sendResponse({ok: false}); return; }
    try {
      if (new URL(sender.tab.url).origin !== 'https://x.com') { sendResponse({ok: false}); return; }
    } catch {
      sendResponse({ok: false});
      return;
    }
    const items = [];
    const seen = new Set();
    for (const item of message.items.slice(0, 16)) {
      const url = validator(item?.url);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      items.push({url, filename: safeFilename(item?.filename)});
    }
    if (!items.length) { sendResponse({ok: false}); return; }
    Promise.allSettled(items.map(({url, filename}) =>
      chrome.downloads.download(filename ? {url, filename, saveAs: false, conflictAction: 'uniquify'} : {url, saveAs: false, conflictAction: 'uniquify'})))
      .then(results => {
        const count = results.filter(r => r.status === 'fulfilled' && typeof r.value === 'number').length;
        sendResponse({ok: count > 0, count});
      })
      .catch(() => sendResponse({ok: false}));
    return true;
  });
})();
