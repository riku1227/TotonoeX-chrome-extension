// MAIN worldでXのAPI応答から動画・GIFのMP4候補だけを抽出し、content scriptへ渡す。
(() => {
  'use strict';

  const EVENT_VIDEOS = 'totonoex:videos';
  const EVENT_SYNC = 'totonoex:videos-sync';
  const MAX_TWEETS = 400;
  const cache = new Map();

  function validVideoUrl(raw) {
    if (typeof raw !== 'string') return null;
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

  function resolutionArea(url) {
    const match = /\/([0-9]{2,5})x([0-9]{2,5})\//.exec(url);
    return match ? Number(match[1]) * Number(match[2]) : 0;
  }

  function bestMp4(variants) {
    if (!Array.isArray(variants)) return null;
    const candidates = [];
    for (const variant of variants) {
      if (!variant || variant.content_type !== 'video/mp4') continue;
      const url = validVideoUrl(variant.url);
      if (!url) continue;
      const bitrate = typeof variant.bitrate === 'number' && Number.isFinite(variant.bitrate) ? variant.bitrate : 0;
      const isAvc1 = url.includes('/avc1/') ? 1 : 0;
      candidates.push({url, bitrate, area: resolutionArea(url), isAvc1});
    }
    if (!candidates.length) return null;
    candidates.sort((a, b) => (b.bitrate - a.bitrate) || (b.area - a.area) || (b.isAvc1 - a.isAvc1));
    return candidates[0].url;
  }

  function mediaIdFrom(media, url) {
    if (typeof media.id_str === 'string' && /^[0-9]+$/.test(media.id_str)) return media.id_str;
    const match = /\/([A-Za-z0-9_-]+)\.mp4(?:$|\?)/.exec(url);
    return match ? match[1] : 'video';
  }

  function extractFromJson(text) {
    if (typeof text !== 'string' || !text.includes('"video_info"')) return;
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    const found = [];
    const walk = (node) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const item of node) walk(item);
        return;
      }
      if (typeof node.rest_id === 'string' && /^[0-9]+$/.test(node.rest_id) &&
        Array.isArray(node.legacy?.extended_entities?.media)) {
        const items = [];
        const seen = new Set();
        for (const media of node.legacy.extended_entities.media) {
          if (!media || (media.type !== 'video' && media.type !== 'animated_gif')) continue;
          const url = bestMp4(media.video_info?.variants);
          if (!url || seen.has(url)) continue;
          seen.add(url);
          items.push({url, mediaId: mediaIdFrom(media, url), kind: media.type === 'animated_gif' ? 'gif' : 'video'});
        }
        if (items.length) {
          cache.delete(node.rest_id);
          cache.set(node.rest_id, items);
          while (cache.size > MAX_TWEETS) {
            const oldest = cache.keys().next().value;
            cache.delete(oldest);
          }
          found.push({statusId: node.rest_id, items});
        }
      }
      for (const key of Object.keys(node)) walk(node[key]);
    };
    walk(parsed);
    if (found.length) {
      document.dispatchEvent(new CustomEvent(EVENT_VIDEOS, {detail: JSON.stringify(found)}));
    }
  }

  function isXApiUrl(raw) {
    if (typeof raw !== 'string') return false;
    try {
      const url = new URL(raw, location.origin);
      return url.origin === 'https://x.com' && url.pathname.startsWith('/i/api/');
    } catch {
      return false;
    }
  }

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  const xhrUrls = new WeakMap();

  XMLHttpRequest.prototype.open = function(method, url) {
    try {
      xhrUrls.set(this, typeof url === 'string' ? url : String(url || ''));
    } catch {}
    return origOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function() {
    const url = xhrUrls.get(this);
    if (url && isXApiUrl(url)) {
      this.addEventListener('load', () => {
        try {
          if (this.status === 200 && (this.responseType === '' || this.responseType === 'text')) {
            extractFromJson(this.responseText);
          }
        } catch {}
      });
    }
    return origSend.apply(this, arguments);
  };

  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function(input) {
      const url = typeof input === 'string' ? input : (input && typeof input.url === 'string' ? input.url : '');
      const promise = origFetch.apply(this, arguments);
      if (url && isXApiUrl(url)) {
        promise.then(response => {
          if (!response || !response.ok) return;
          const ct = response.headers?.get?.('content-type') || '';
          if (!ct.includes('json')) return;
          return response.clone().text().then(extractFromJson).catch(() => {});
        }).catch(() => {});
      }
      return promise;
    };
  }

  document.addEventListener(EVENT_SYNC, () => {
    if (!cache.size) return;
    const entries = [...cache.entries()].map(([statusId, items]) => ({statusId, items}));
    document.dispatchEvent(new CustomEvent(EVENT_VIDEOS, {detail: JSON.stringify(entries)}));
  });
})();
