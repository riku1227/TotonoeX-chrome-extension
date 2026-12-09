(() => {
  'use strict';

  const uiLocale = chrome.i18n.getMessage('uiLocale');
  const copyText = {idle: chrome.i18n.getMessage('copyIdle'), success: chrome.i18n.getMessage('copySuccess'), error: chrome.i18n.getMessage('copyError')};
  const downloadText = {idle: chrome.i18n.getMessage('downloadIdle'), success: chrome.i18n.getMessage('downloadSuccess'), error: chrome.i18n.getMessage('downloadError')};
  const videoDownloadText = {idle: chrome.i18n.getMessage('videoDownloadIdle'), success: chrome.i18n.getMessage('videoDownloadSuccess'), error: chrome.i18n.getMessage('videoDownloadError')};
  const openPostLabel = chrome.i18n.getMessage('openPostIdle');
  const ARTICLE = 'article[data-testid="tweet"]';
  const states = new Set();
  const downloadStates = new Set();
  const videoDownloadStates = new Set();
  const openPostStates = new Set();
  const imageCountStates = new Set();
  const imageBadgeStates = new Set();
  const videoStore = new Map();
  const MAX_VIDEO_TWEETS = 600;
  const byHost = new WeakMap();
  let scheduled = false;
  const defaults = {directCopy: true, batchDownload: true, videoDownload: true, imagesFirst: true, imageCount: true, imageBadge: true, hidePremium: true, hideGrokExplain: true, hideImageEdit: true};
  let settings = {directCopy: false, batchDownload: false, videoDownload: false, imagesFirst: false, imageCount: false, imageBadge: false, hidePremium: false, hideGrokExplain: false, hideImageEdit: false};
  let settingsReady = false;
  // 初期URLの明示指定は、設定読込み中に動画へ戻した場合も尊重する。
  let lastMediaPath = new URL(location.href).searchParams.has('filter') ? location.pathname : null;
  const earlyChanges = {};
  let mediaAttempt = null;

  function mediaPath() {
    const match = /^\/([A-Za-z0-9_]{1,15})\/media\/?$/.exec(location.pathname);
    const reserved = ['i', 'settings', 'home', 'search', 'explore', 'notifications', 'messages', 'compose'];
    return match && !reserved.includes(match[1].toLowerCase()) ? location.pathname : null;
  }

  function activateMediaControl(element) {
    // メニューの処理だけを呼ぶ。未準備のリンクでもブラウザの通常遷移は発生させない。
    const event = new MouseEvent('click', {bubbles: true, cancelable: true, composed: true, view: window});
    event.preventDefault();
    element.dispatchEvent(event);
  }

  function findImageMenuItem(items) {
    const checked = items.filter(item => xTweakDomSignals.icon(item, 'check'));
    const plain = items.filter(item => !item.querySelector('svg'));
    if (checked.length !== 1 || plain.length !== items.length - 1) return null;
    // 2択（動画・画像）: チェックのない項目が画像。
    if (items.length === 2) return plain[0];
    // 3択（動画・画像・ライブストリーミング）: 先頭の動画が選択中で、2番目が画像。
    if (items.length === 3 && checked[0] === items[0]) return items[1];
    return null;
  }

  function finishMediaAttempt(close = false, restoreFocus = true) {
    const attempt = mediaAttempt;
    if (!attempt) return;
    mediaAttempt = null;
    clearTimeout(attempt.timer);
    if (attempt.menu?.isConnected) {
      if (attempt.visibility) attempt.menu.style.setProperty('visibility', attempt.visibility, attempt.priority);
      else attempt.menu.style.removeProperty('visibility');
    }
    const openMenus = [...document.querySelectorAll('[role="menu"]')].filter(menu => !attempt.previousMenus.has(menu));
    if (close && location.pathname === attempt.path) {
      if (attempt.tab.isConnected && attempt.tab.getAttribute('aria-expanded') === 'true') {
        activateMediaControl(attempt.tab);
      }
      for (const menu of openMenus) {
        if (menu.isConnected) {
          menu.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true}));
        }
      }
    }
    const focused = document.activeElement;
    if (restoreFocus && attempt.focus?.isConnected && attempt.focus !== document.body &&
      (focused === document.body || focused === attempt.tab || attempt.menu?.contains(focused))) {
      attempt.focus.focus({preventScroll: true});
    }
  }

  function applyMediaDefault() {
    const path = mediaPath();
    if (mediaAttempt && (!settings.imagesFirst || path !== mediaAttempt.path)) finishMediaAttempt(true);
    if (!path || !settings.imagesFirst) { lastMediaPath = path; return; }
    if (new URL(location.href).searchParams.has('filter')) {
      lastMediaPath = path;
      finishMediaAttempt();
      return;
    }
    if (mediaAttempt) {
      if (mediaAttempt.selecting) return;
      const menus = [...document.querySelectorAll('[role="menu"]')].filter(menu => !mediaAttempt.previousMenus.has(menu));
      const candidates = menus.map(menu => ({menu, target: findImageMenuItem([...menu.querySelectorAll('[role="menuitem"]')])}))
        .filter(({target}) => target);
      if (candidates.length !== 1) return;
      const {menu, target} = candidates[0];
      mediaAttempt.menu = menu;
      mediaAttempt.visibility = menu.style.getPropertyValue('visibility');
      mediaAttempt.priority = menu.style.getPropertyPriority('visibility');
      // 自動で開いたメニューだけ、次の描画前に隠して選ぶ。
      menu.style.setProperty('visibility', 'hidden', 'important');
      mediaAttempt.selecting = true;
      activateMediaControl(target);
      schedule();
      return;
    }
    if (path === lastMediaPath) return;
    const tabs = [...document.querySelectorAll('a[role="tab"][aria-selected="true"][aria-haspopup="menu"]')]
      .filter(tab => new URL(tab.getAttribute('href'), location.origin).pathname === path);
    // タブはXの描画後に現れる。未準備ならMutationObserverから再確認する。
    if (tabs.length !== 1) return;
    const tab = tabs[0];
    lastMediaPath = path;
    if (tab.getAttribute('aria-expanded') === 'true' ||
      document.querySelector('[role="menu"], [role="dialog"]')) return;
    mediaAttempt = {path, tab, previousMenus: new Set(document.querySelectorAll('[role="menu"]')),
      focus: document.activeElement, selecting: false, timer: setTimeout(() => finishMediaAttempt(true), 2000)};
    activateMediaControl(tab);
    schedule();
  }

  function respectMediaInteraction(event) {
    if (!event.isTrusted || !mediaPath()) return;
    if (mediaAttempt) finishMediaAttempt(false, false);
    if (event.composedPath().some(node => node instanceof Element && node.matches('[role="tab"], [role="menuitem"]'))) {
      lastMediaPath = mediaPath();
    }
  }
  window.addEventListener('pointerdown', respectMediaInteraction, true);
  window.addEventListener('keydown', respectMediaInteraction, true);

  function normalizePostUrl(href) {
    try {
      const url = new URL(href, location.origin);
      if (url.origin !== 'https://x.com' || url.username || url.password) return null;
      // 画像・動画ビューアーの /photo/<n>・/video/<n> も投稿URLへ正規化する。
      const match = /^(\/[A-Za-z0-9_]{1,15}\/status\/[0-9]+)(?:\/(?:photo|video)\/[0-9]+)?\/?$/.exec(url.pathname);
      if (!match) return null;
      return `https://x.com${match[1]}`;
    } catch {
      return null;
    }
  }

  function postTimeLink(article) {
    const header = article.querySelector('[data-testid="User-Name"]');
    if (!header) return null;
    const links = [...header.querySelectorAll('a[href]')].filter(a =>
      a.querySelector('time') && a.closest(ARTICLE) === article && !inQuoteCard(a, article) &&
      normalizePostUrl(a.getAttribute('href')));
    if (links.length === 1) return links[0];
    if (links.length > 1) return null;
    // 投稿詳細画面のメイン投稿は日時リンクがUser-Nameの外にある。現在ページの投稿URLと一致する1件だけ採用する。
    const pagePostUrl = normalizePostUrl(location.pathname);
    if (!pagePostUrl) return null;
    const focalLinks = [...article.querySelectorAll('a[href]')].filter(a =>
      a.querySelector('time') && a.closest(ARTICLE) === article && !inQuoteCard(a, article) &&
      !a.closest('[data-testid="User-Name"]') && normalizePostUrl(a.getAttribute('href')) === pagePostUrl);
    return focalLinks.length === 1 ? focalLinks[0] : null;
  }

  function postUrl(article) {
    const link = postTimeLink(article);
    return link ? normalizePostUrl(link.getAttribute('href')) : null;
  }

  function shareButton(article) {
    const groups = [...article.querySelectorAll('[role="group"]')].filter(group =>
      group.closest(ARTICLE) === article && group.querySelector('[data-testid="reply"]') &&
      group.querySelector('[data-testid="retweet"], [data-testid="unretweet"]'));
    if (groups.length !== 1) return null;
    // リポストなど既知のID付き操作を除き、同じ操作欄に1つだけあるメニュー入口。
    const buttons = [...groups[0].querySelectorAll('button[aria-haspopup="menu"]')].filter(button =>
      button.closest(ARTICLE) === article && button.closest('[role="group"]') === groups[0] &&
      !button.hasAttribute('data-testid'));
    return buttons.length === 1 ? buttons[0] : null;
  }

  function supported() {
    return settingsReady && settings.directCopy && location.origin === 'https://x.com';
  }

  function downloadSupported() {
    return settingsReady && settings.batchDownload && location.origin === 'https://x.com';
  }

  function videoDownloadSupported() {
    return settingsReady && settings.videoDownload && location.origin === 'https://x.com';
  }

  function imageCountSupported() {
    return settingsReady && settings.imageCount && location.origin === 'https://x.com';
  }

  function imageBadgeSupported() {
    return settingsReady && settings.imageBadge && location.origin === 'https://x.com';
  }

  function formatImageCount(count) {
    if (count === 1) return chrome.i18n.getMessage('imageCountSingle') || '・1枚';
    return chrome.i18n.getMessage('imageCountLabel', [String(count)]) || `・${count}枚`;
  }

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

  function storeCapturedVideos(rawDetail) {
    if (typeof rawDetail !== 'string') return;
    let entries;
    try {
      entries = JSON.parse(rawDetail);
    } catch {
      return;
    }
    if (!Array.isArray(entries)) return;
    let changed = false;
    for (const entry of entries.slice(0, 100)) {
      if (!entry || typeof entry.statusId !== 'string' || !/^[0-9]+$/.test(entry.statusId) || !Array.isArray(entry.items)) continue;
      const items = [];
      const seen = new Set();
      for (const item of entry.items.slice(0, 16)) {
        const url = validVideoUrl(item?.url);
        if (!url || seen.has(url)) continue;
        seen.add(url);
        const mediaId = typeof item?.mediaId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(item.mediaId) ? item.mediaId : 'video';
        items.push({url, mediaId});
      }
      if (!items.length) continue;
      videoStore.delete(entry.statusId);
      videoStore.set(entry.statusId, items);
      while (videoStore.size > MAX_VIDEO_TWEETS) {
        const oldest = videoStore.keys().next().value;
        videoStore.delete(oldest);
      }
      changed = true;
    }
    if (changed) schedule();
  }

  document.addEventListener('totonoex:videos', event => {
    storeCapturedVideos(event?.detail);
  });
  document.dispatchEvent(new CustomEvent('totonoex:videos-sync'));

  function inQuoteCard(element, article) {
    for (let node = element.parentElement; node && node !== article; node = node.parentElement) {
      if (node.getAttribute('role') === 'link' && node.querySelector('[data-testid="User-Name"]')) return true;
    }
    return false;
  }

  function caretButton(article) {
    const carets = [...article.querySelectorAll('[data-testid="caret"]')].filter(caret =>
      caret.closest(ARTICLE) === article && !inQuoteCard(caret, article));
    return carets.length === 1 ? carets[0] : null;
  }

  function isPostImageElement(img) {
    try {
      const url = new URL(img.getAttribute('src'), location.origin);
      if (url.protocol !== 'https:' || url.hostname !== 'pbs.twimg.com' || url.username || url.password) return false;
      return /^\/media\/([A-Za-z0-9_-]+)(?:\.([A-Za-z0-9]+))?$/.test(url.pathname);
    } catch {
      return false;
    }
  }

  function postPhotoElements(article) {
    const photos = [];
    for (const photo of article.querySelectorAll('[data-testid="tweetPhoto"]')) {
      if (photo.closest(ARTICLE) !== article || inQuoteCard(photo, article)) continue;
      if (photo.closest('[data-testid="videoPlayer"]')) continue;
      const hasPhoto = [...photo.querySelectorAll('img[src]')].some(isPostImageElement);
      const hasVideo = !!photo.querySelector('[data-testid="videoPlayer"], video');
      if (!hasPhoto && !hasVideo) continue;
      photos.push(photo);
    }
    return photos;
  }

  function imageItemFromImg(img) {
    try {
      const url = new URL(img.getAttribute('src'), location.origin);
      if (url.protocol !== 'https:' || url.hostname !== 'pbs.twimg.com' || url.username || url.password) return null;
      const match = /^\/media\/([A-Za-z0-9_-]+)(?:\.([A-Za-z0-9]+))?$/.exec(url.pathname);
      if (!match) return null;
      const rawExt = url.searchParams.get('format') || match[2] || 'jpg';
      const ext = /^[a-z0-9]{2,5}$/i.test(rawExt) ? rawExt.toLowerCase() : 'jpg';
      url.searchParams.set('name', 'orig');
      return {url: url.href, mediaId: match[1], ext};
    } catch {
      return null;
    }
  }

  function imagesFromArticle(article) {
    const raw = [];
    const seen = new Set();
    for (const img of article.querySelectorAll('[data-testid="tweetPhoto"] img[src]')) {
      if (img.closest(ARTICLE) !== article || inQuoteCard(img, article) || img.closest('[data-testid="videoPlayer"]')) continue;
      const item = imageItemFromImg(img);
      if (!item || seen.has(item.url)) continue;
      seen.add(item.url);
      raw.push(item);
    }
    return raw;
  }

  function viewerImages(article) {
    const viewer = article.closest('[role="dialog"]')?.querySelector('[data-testid="swipe-to-dismiss"]');
    if (!viewer) return [];
    const raw = [];
    const seen = new Set();
    for (const img of viewer.querySelectorAll('img[src]')) {
      if (!isPostImageElement(img)) continue;
      const item = imageItemFromImg(img);
      if (!item || seen.has(item.url)) continue;
      seen.add(item.url);
      raw.push(item);
    }
    return raw;
  }

  function postImages(article) {
    let raw = imagesFromArticle(article);
    if (!raw.length) {
      // メディアビューアーの投稿パネルは画像をarticle内に持たない。
      // 同じ投稿URLを持つ背後のarticleから全画像を取得する。
      const dialog = article.closest('[role="dialog"]');
      if (!dialog?.querySelector('[data-testid="swipe-to-dismiss"]')) return [];
      const status = postUrl(article);
      if (status) {
        for (const other of document.querySelectorAll(ARTICLE)) {
          if (other === article || !other.querySelector('[data-testid="tweetPhoto"]') || postUrl(other) !== status) continue;
          raw = imagesFromArticle(other);
          if (raw.length) break;
        }
      }
      if (!raw.length) raw = viewerImages(article);
    }
    if (!raw.length) return [];
    const status = postUrl(article);
    const statusMatch = status ? /^https:\/\/x\.com\/([A-Za-z0-9_]{1,15})\/status\/([0-9]+)$/.exec(status) : null;
    return raw.map((item, index) => ({
      url: item.url,
      filename: statusMatch ? `${statusMatch[1]}_${statusMatch[2]}_${index + 1}.${item.ext}` : `${item.mediaId}.${item.ext}`,
    }));
  }

  function postVideos(article) {
    const status = postUrl(article);
    const statusMatch = status ? /^https:\/\/x\.com\/([A-Za-z0-9_]{1,15})\/status\/([0-9]+)$/.exec(status) : null;
    let raw = statusMatch ? (videoStore.get(statusMatch[2]) || []) : [];
    if (!raw.length) {
      const seen = new Set();
      const domFallback = [];
      for (const video of article.querySelectorAll('video')) {
        if (video.closest(ARTICLE) !== article || inQuoteCard(video, article)) continue;
        const src = video.getAttribute('src') || video.querySelector('source[src]')?.getAttribute('src');
        const url = validVideoUrl(src);
        if (!url || seen.has(url)) continue;
        seen.add(url);
        const match = /\/([A-Za-z0-9_-]+)\.mp4(?:$|\?)/.exec(url);
        domFallback.push({url, mediaId: match ? match[1] : 'video'});
      }
      raw = domFallback;
    }
    if (!raw.length) return [];
    return raw.map((item, index) => ({
      url: item.url,
      filename: statusMatch
        ? (raw.length === 1 ? `${statusMatch[1]}_${statusMatch[2]}.mp4` : `${statusMatch[1]}_${statusMatch[2]}_${index + 1}.mp4`)
        : `${item.mediaId}.mp4`,
    }));
  }

  function showState(state, label, kind) {
    state.button.setAttribute('aria-label', label);
    state.button.title = label;
    state.button.dataset.state = kind;
    state.live.textContent = kind === 'idle' ? '' : label;
  }

  async function copy(state) {
    if (state.busy) return;
    clearTimeout(state.resetTimer);
    // URLは保存せず、DOMが再利用された後も押した時点の投稿を読む。
    const url = supported() && state.host.isConnected && state.original.isConnected &&
      shareButton(state.article) === state.original ? postUrl(state.article) : null;
    if (!url) {
      showState(state, copyText.error, 'error');
      schedule();
      return;
    }
    state.busy = true;
    state.button.disabled = true;
    try {
      await navigator.clipboard.writeText(url);
      showState(state, copyText.success, 'success');
    } catch {
      // 標準共有やexecCommandへのフォールバックは行わない。
      showState(state, copyText.error, 'error');
    } finally {
      state.busy = false;
      state.button.disabled = false;
      state.resetTimer = setTimeout(() => showState(state, copyText.idle, 'idle'), 2000);
    }
  }

  async function downloadAll(state) {
    if (state.busy) return;
    clearTimeout(state.resetTimer);
    const items = downloadSupported() && state.host.isConnected && state.caret.isConnected &&
      caretButton(state.article) === state.caret ? postImages(state.article) : [];
    if (!items.length) {
      showState(state, downloadText.error, 'error');
      schedule();
      return;
    }
    state.busy = true;
    state.button.disabled = true;
    try {
      const result = await chrome.runtime.sendMessage({type: 'downloadImages', items});
      if (result?.ok) showState(state, downloadText.success, 'success');
      else showState(state, downloadText.error, 'error');
    } catch {
      showState(state, downloadText.error, 'error');
    } finally {
      state.busy = false;
      state.button.disabled = false;
      state.resetTimer = setTimeout(() => showState(state, downloadText.idle, 'idle'), 2000);
    }
  }

  async function downloadVideos(state) {
    if (state.busy) return;
    clearTimeout(state.resetTimer);
    const items = videoDownloadSupported() && state.host.isConnected && state.caret.isConnected &&
      caretButton(state.article) === state.caret ? postVideos(state.article) : [];
    if (!items.length) {
      showState(state, videoDownloadText.error, 'error');
      schedule();
      return;
    }
    state.busy = true;
    state.button.disabled = true;
    try {
      const result = await chrome.runtime.sendMessage({type: 'downloadVideos', items});
      if (result?.ok) showState(state, videoDownloadText.success, 'success');
      else showState(state, videoDownloadText.error, 'error');
    } catch {
      showState(state, videoDownloadText.error, 'error');
    } finally {
      state.busy = false;
      state.button.disabled = false;
      state.resetTimer = setTimeout(() => showState(state, videoDownloadText.idle, 'idle'), 2000);
    }
  }

  // Reactのroot captureより手前で、独自ボタンの操作だけを処理する。
  // このリスナーより先に登録されたwindow captureの計測までは保証しない。
  function handleEvent(event) {
    const state = event.composedPath().map(node => byHost.get(node)).find(Boolean);
    if (!state) return;
    event.stopImmediatePropagation();
    // ページJSが生成した操作には拡張機能の書込み権限を使わせない。
    if (!event.isTrusted) {
      event.preventDefault();
      return;
    }
    if (event.type === 'click') {
      event.preventDefault();
      if (event.button === 0) void state.activate(state);
    } else if (event.type === 'keydown' || event.type === 'keyup') {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (event.type === 'keydown' && !event.repeat) void state.activate(state);
      }
    } else if (event.type === 'auxclick' || event.type === 'dblclick' || event.type === 'contextmenu') {
      event.preventDefault();
    }
  }

  for (const type of ['click', 'auxclick', 'dblclick', 'contextmenu', 'pointerdown', 'pointerup',
    'mousedown', 'mouseup', 'touchstart', 'touchend', 'keydown', 'keyup',
    'pointerover', 'pointerout', 'mouseover', 'mouseout']) {
    window.addEventListener(type, handleEvent, {capture: true, passive: false});
  }

  function mount(article, original) {
    const host = document.createElement('span');
    host.setAttribute('data-x-direct-copy', '');
    host.lang = uiLocale;
    host.style.cssText = 'display:inline-flex!important;align-items:center!important;vertical-align:middle!important;';
    host.style.color = getComputedStyle(original).color;
    const shadow = host.attachShadow({mode: 'open'});
    // 固定のUIのみ。投稿本文やURLをHTMLへ展開しない。
    shadow.innerHTML = `<style>
      :host{font:inherit;color:inherit}
      button{display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;
        box-sizing:border-box;padding:7px;border:0;border-radius:50%;background:transparent;
        color:inherit;cursor:pointer;touch-action:manipulation}
      button:hover{color:#1d9bf0;background:rgba(29,155,240,.12)}
      button:focus-visible{outline:2px solid #1d9bf0;outline-offset:2px}
      button:disabled{cursor:wait;opacity:.6}
      svg{width:19px;height:19px;fill:none;stroke:currentColor;stroke-width:1.8;pointer-events:none}
      .success,.error{display:none}
      button[data-state="success"]{color:#00a36c}
      button[data-state="error"]{color:#f45d6e}
      button[data-state="success"] .copy,button[data-state="error"] .copy{display:none}
      button[data-state="success"] .success,button[data-state="error"] .error{display:block}
      .live{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
    </style><button type="button" data-state="idle">
      <svg class="copy" viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/></svg>
      <svg class="success" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>
      <svg class="error" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 6v8m0 3v1"/></svg>
    </button><span class="live" role="status" aria-live="polite"></span>`;
    const state = {article, original, host, button: shadow.querySelector('button'),
      live: shadow.querySelector('.live'), busy: false, resetTimer: null, activate: copy,
      oldDisplay: original.style.getPropertyValue('display'),
      oldPriority: original.style.getPropertyPriority('display')};
    showState(state, copyText.idle, 'idle');
    byHost.set(host, state);
    states.add(state);
    original.after(host);
    original.style.setProperty('display', 'none', 'important');
  }

  function unmount(state) {
    clearTimeout(state.resetTimer);
    state.host.remove();
    byHost.delete(state.host);
    // X自身が後から変更したstyleは上書きしない。
    if (state.original.style.getPropertyValue('display') === 'none' &&
      state.original.style.getPropertyPriority('display') === 'important') {
      if (state.oldDisplay) state.original.style.setProperty('display', state.oldDisplay, state.oldPriority);
      else state.original.style.removeProperty('display');
    }
    states.delete(state);
  }

  function mountDownload(article, caret) {
    const host = document.createElement('span');
    host.setAttribute('data-x-batch-download', '');
    host.lang = uiLocale;
    host.style.cssText = 'display:inline-flex!important;align-items:center!important;vertical-align:middle!important;';
    host.style.color = getComputedStyle(caret.querySelector('svg') || caret).color;
    const shadow = host.attachShadow({mode: 'open'});
    // 固定のUIのみ。投稿本文やURLをHTMLへ展開しない。
    shadow.innerHTML = `<style>
      :host{font:inherit;color:inherit}
      button{display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;
        box-sizing:border-box;padding:7px;border:0;border-radius:50%;background:transparent;
        color:inherit;cursor:pointer;touch-action:manipulation}
      button:hover{color:#1d9bf0;background:rgba(29,155,240,.12)}
      button:focus-visible{outline:2px solid #1d9bf0;outline-offset:2px}
      button:disabled{cursor:wait;opacity:.6}
      svg{width:19px;height:19px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;pointer-events:none}
      .success,.error{display:none}
      button[data-state="success"]{color:#00a36c}
      button[data-state="error"]{color:#f45d6e}
      button[data-state="success"] .download,button[data-state="error"] .download{display:none}
      button[data-state="success"] .success,button[data-state="error"] .error{display:block}
      .live{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
    </style><button type="button" data-state="idle">
      <svg class="download" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m0 0-4-4m4 4 4-4"/><path d="M5 17v2a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-2"/></svg>
      <svg class="success" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>
      <svg class="error" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 6v8m0 3v1"/></svg>
    </button><span class="live" role="status" aria-live="polite"></span>`;
    const state = {article, caret, host, button: shadow.querySelector('button'),
      live: shadow.querySelector('.live'), busy: false, resetTimer: null, activate: downloadAll};
    showState(state, downloadText.idle, 'idle');
    byHost.set(host, state);
    downloadStates.add(state);
    caret.before(host);
  }

  function unmountDownload(state) {
    clearTimeout(state.resetTimer);
    state.host.remove();
    byHost.delete(state.host);
    downloadStates.delete(state);
  }

  function mountVideoDownload(article, caret) {
    const host = document.createElement('span');
    host.setAttribute('data-x-video-download', '');
    host.lang = uiLocale;
    host.style.cssText = 'display:inline-flex!important;align-items:center!important;vertical-align:middle!important;';
    host.style.color = getComputedStyle(caret.querySelector('svg') || caret).color;
    const shadow = host.attachShadow({mode: 'open'});
    // 固定のUIのみ。投稿本文やURLをHTMLへ展開しない。
    shadow.innerHTML = `<style>
      :host{font:inherit;color:inherit}
      button{display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;
        box-sizing:border-box;padding:7px;border:0;border-radius:50%;background:transparent;
        color:inherit;cursor:pointer;touch-action:manipulation}
      button:hover{color:#1d9bf0;background:rgba(29,155,240,.12)}
      button:focus-visible{outline:2px solid #1d9bf0;outline-offset:2px}
      button:disabled{cursor:wait;opacity:.6}
      svg{width:19px;height:19px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;pointer-events:none}
      .success,.error{display:none}
      button[data-state="success"]{color:#00a36c}
      button[data-state="error"]{color:#f45d6e}
      button[data-state="success"] .download,button[data-state="error"] .download{display:none}
      button[data-state="success"] .success,button[data-state="error"] .error{display:block}
      .live{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
    </style><button type="button" data-state="idle">
      <svg class="download" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M7 4v16M17 4v16"/><path d="M12 8v8m0 0-2.5-2.5M12 16l2.5-2.5"/></svg>
      <svg class="success" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>
      <svg class="error" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 6v8m0 3v1"/></svg>
    </button><span class="live" role="status" aria-live="polite"></span>`;
    const state = {article, caret, host, button: shadow.querySelector('button'),
      live: shadow.querySelector('.live'), busy: false, resetTimer: null, activate: downloadVideos};
    showState(state, videoDownloadText.idle, 'idle');
    byHost.set(host, state);
    videoDownloadStates.add(state);
    caret.before(host);
  }

  function unmountVideoDownload(state) {
    clearTimeout(state.resetTimer);
    state.host.remove();
    byHost.delete(state.host);
    videoDownloadStates.delete(state);
  }

  function viewerHideButton() {
    const found = new Set();
    for (const dialog of document.querySelectorAll('[role="dialog"]')) {
      if (!dialog.querySelector('[data-testid="swipe-to-dismiss"]')) continue;
      for (const button of dialog.querySelectorAll('button, [role="button"]')) {
        if (button.closest(ARTICLE)) continue;
        if (!xTweakDomSignals.icon(button, 'collapse') && !xTweakDomSignals.icon(button, 'expand')) continue;
        const rect = button.getBoundingClientRect();
        if (rect.width && rect.height) found.add(button);
      }
    }
    return found.size === 1 ? [...found][0] : null;
  }

  function viewerPostUrl(dialog) {
    for (const article of dialog.querySelectorAll(ARTICLE)) {
      if (article.closest('[role="dialog"]') !== dialog) continue;
      const url = postUrl(article);
      if (url) return url;
    }
    // 投稿パネルを閉じた後でも、現在のメディアURLから投稿URLを組み立てる。
    return normalizePostUrl(location.pathname);
  }

  function positionOpenPost(state) {
    if (!state.host.isConnected || !state.anchor.isConnected || !state.pane.isConnected) return;
    // 挿入先の祖先で実際にabsoluteの基準になる要素から位置を決める（パネル再表示時にもずれない）。
    const paneRect = (state.host.offsetParent || state.pane).getBoundingClientRect();
    const anchorRect = state.anchor.getBoundingClientRect();
    const left = Math.max(8, anchorRect.left - paneRect.left - 36 - 8);
    const top = Math.max(8, anchorRect.top - paneRect.top);
    state.host.style.left = `${left}px`;
    state.host.style.top = `${top}px`;
  }

  function openPost(state) {
    const url = state.host.isConnected && state.dialog.isConnected && state.anchor.isConnected
      ? viewerPostUrl(state.dialog) : null;
    if (url) location.assign(url);
  }

  function mountOpenPost(dialog, anchor) {
    let pane = dialog;
    for (let node = anchor.parentElement; node && node !== dialog; node = node.parentElement) {
      if (node.querySelector('[data-testid="swipe-to-dismiss"]')) {
        pane = node;
        break;
      }
    }
    const host = document.createElement('span');
    host.setAttribute('data-x-open-post', '');
    host.lang = uiLocale;
    host.style.cssText = 'position:absolute!important;display:inline-flex!important;align-items:center!important;justify-content:center!important;z-index:2!important;';
    const shadow = host.attachShadow({mode: 'open'});
    // 固定のUIのみ。投稿本文やURLをHTMLへ展開しない。
    shadow.innerHTML = `<style>
      :host{display:inline-flex}
      button{display:inline-flex;align-items:center;justify-content:center;width:36px;height:36px;
        box-sizing:border-box;padding:8px;border:0;border-radius:50%;background:rgba(0,0,0,.75);
        color:#fff;cursor:pointer;touch-action:manipulation;backdrop-filter:blur(4px)}
      button:hover{background:rgba(39,44,48,.9)}
      button:focus-visible{outline:2px solid #1d9bf0;outline-offset:2px}
      svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;pointer-events:none}
    </style><button type="button">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h3v4l4-4h7a2 2 0 0 0 2-2z"/><path d="M9 10h6m-3-3 3 3-3 3"/></svg>
    </button>`;
    const button = shadow.querySelector('button');
    button.setAttribute('aria-label', openPostLabel);
    button.title = openPostLabel;
    const state = {dialog, anchor, pane, host, button, activate: openPost};
    byHost.set(host, state);
    openPostStates.add(state);
    if (anchor.parentElement) anchor.parentElement.before(host);
    else pane.append(host);
    positionOpenPost(state);
  }

  function unmountOpenPost(state) {
    state.host.remove();
    byHost.delete(state.host);
    openPostStates.delete(state);
  }

  function mountImageCount(article, timeLink, count) {
    const host = document.createElement('span');
    host.setAttribute('data-x-image-count', '');
    host.lang = uiLocale;
    host.style.cssText = 'display:inline-flex!important;align-items:center!important;margin-left:4px!important;white-space:nowrap!important;flex-shrink:0!important;';
    const computed = getComputedStyle(timeLink);
    host.style.color = computed.color;
    host.style.fontSize = computed.fontSize;
    host.style.lineHeight = computed.lineHeight;
    const shadow = host.attachShadow({mode: 'open'});
    shadow.innerHTML = '<style>:host{font:inherit;color:inherit}.count{white-space:nowrap}</style><span class="count"></span>';
    const label = shadow.querySelector('.count');
    label.textContent = formatImageCount(count);
    const state = {article, timeLink, host, label, count};
    imageCountStates.add(state);
    timeLink.after(host);
  }

  function unmountImageCount(state) {
    state.host.remove();
    imageCountStates.delete(state);
  }

  function mountImageBadge(article, photo, text) {
    const host = document.createElement('span');
    host.setAttribute('data-x-image-badge', '');
    host.lang = uiLocale;
    host.style.cssText = 'position:absolute!important;top:8px!important;right:8px!important;z-index:2!important;pointer-events:none!important;';
    const shadow = host.attachShadow({mode: 'open'});
    shadow.innerHTML = `<style>
      :host{display:inline-flex;pointer-events:none}
      .badge{display:inline-flex;align-items:center;justify-content:center;padding:3px 7px;border-radius:9999px;
        background:rgba(15,20,25,.75);color:#fff;font:700 12px/1.2 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
        font-variant-numeric:tabular-nums;backdrop-filter:blur(4px);letter-spacing:.02em;user-select:none}
    </style><span class="badge"></span>`;
    const label = shadow.querySelector('.badge');
    label.textContent = text;
    let adjustedPosition = false;
    let oldPosition = '';
    let oldPriority = '';
    if (getComputedStyle(photo).position === 'static') {
      oldPosition = photo.style.getPropertyValue('position');
      oldPriority = photo.style.getPropertyPriority('position');
      photo.style.setProperty('position', 'relative');
      adjustedPosition = true;
    }
    const state = {article, photo, host, label, text, adjustedPosition, oldPosition, oldPriority};
    imageBadgeStates.add(state);
    photo.append(host);
  }

  function unmountImageBadge(state) {
    state.host.remove();
    if (state.adjustedPosition && state.photo.isConnected && state.photo.style.getPropertyValue('position') === 'relative') {
      if (state.oldPosition) state.photo.style.setProperty('position', state.oldPosition, state.oldPriority);
      else state.photo.style.removeProperty('position');
    }
    imageBadgeStates.delete(state);
  }

  function sync() {
    scheduled = false;
    if (settingsReady) {
      applyMediaDefault();
      xTweakPremiumUI.sync(settings.hidePremium);
      xTweakPostUI.sync(settings);
    }
    const active = supported();
    for (const state of states) {
      if (!active || !state.article.isConnected || !state.original.isConnected || !state.host.isConnected ||
        !postUrl(state.article) || shareButton(state.article) !== state.original) {
        unmount(state);
      }
    }
    if (active) {
      const existing = new Set([...states].map(state => state.original));
      for (const article of document.querySelectorAll(ARTICLE)) {
        if (!postUrl(article)) continue;
        const original = shareButton(article);
        if (original && !existing.has(original)) mount(article, original);
      }
      for (const state of states) {
        if (state.original.style.getPropertyValue('display') !== 'none' ||
          state.original.style.getPropertyPriority('display') !== 'important') {
          state.original.style.setProperty('display', 'none', 'important');
        }
      }
    }
    const dlActive = downloadSupported();
    for (const state of downloadStates) {
      if (!dlActive || !state.article.isConnected || !state.caret.isConnected || !state.host.isConnected ||
        !postImages(state.article).length || caretButton(state.article) !== state.caret) {
        unmountDownload(state);
      }
    }
    if (dlActive) {
      const existingCarets = new Set([...downloadStates].map(state => state.caret));
      for (const article of document.querySelectorAll(ARTICLE)) {
        if (!postImages(article).length) continue;
        const caret = caretButton(article);
        if (caret && !existingCarets.has(caret)) mountDownload(article, caret);
      }
    }
    const videoDlActive = videoDownloadSupported();
    for (const state of videoDownloadStates) {
      if (!videoDlActive || !state.article.isConnected || !state.caret.isConnected || !state.host.isConnected ||
        !postVideos(state.article).length || caretButton(state.article) !== state.caret) {
        unmountVideoDownload(state);
      }
    }
    if (videoDlActive) {
      const existingVideoCarets = new Set([...videoDownloadStates].map(state => state.caret));
      for (const article of document.querySelectorAll(ARTICLE)) {
        if (!postVideos(article).length) continue;
        const caret = caretButton(article);
        if (caret && !existingVideoCarets.has(caret)) mountVideoDownload(article, caret);
      }
    }
    const countActive = imageCountSupported();
    const badgeActive = imageBadgeSupported();
    const articlePhotos = new Map();
    if (countActive || badgeActive) {
      for (const article of document.querySelectorAll(ARTICLE)) {
        const photos = postPhotoElements(article);
        if (photos.length >= 1) articlePhotos.set(article, photos);
      }
    }
    for (const state of imageCountStates) {
      const photos = articlePhotos.get(state.article);
      if (!countActive || !state.article.isConnected || !state.timeLink.isConnected || !state.host.isConnected ||
        !photos || postTimeLink(state.article) !== state.timeLink) {
        unmountImageCount(state);
      } else if (state.count !== photos.length) {
        state.count = photos.length;
        state.label.textContent = formatImageCount(photos.length);
      }
    }
    if (countActive) {
      const existingTimeLinks = new Set([...imageCountStates].map(state => state.timeLink));
      for (const [article, photos] of articlePhotos) {
        const timeLink = postTimeLink(article);
        if (timeLink && !existingTimeLinks.has(timeLink)) mountImageCount(article, timeLink, photos.length);
      }
    }
    const desiredBadges = new Map();
    if (badgeActive) {
      for (const [article, photos] of articlePhotos) {
        if (photos.length < 2) continue;
        const total = photos.length;
        photos.forEach((photo, index) => {
          desiredBadges.set(photo, {article, text: `${index + 1}/${total}`});
        });
      }
    }
    for (const state of imageBadgeStates) {
      const desired = desiredBadges.get(state.photo);
      if (!badgeActive || !state.article.isConnected || !state.photo.isConnected || !state.host.isConnected ||
        !desired || desired.article !== state.article) {
        unmountImageBadge(state);
      } else if (state.text !== desired.text) {
        state.text = desired.text;
        state.label.textContent = desired.text;
      }
    }
    if (badgeActive) {
      const existingPhotos = new Set([...imageBadgeStates].map(state => state.photo));
      for (const [photo, {article, text}] of desiredBadges) {
        if (!existingPhotos.has(photo)) mountImageBadge(article, photo, text);
      }
    }
    const openActive = settingsReady && location.origin === 'https://x.com';
    for (const state of openPostStates) {
      if (!openActive || !state.dialog.isConnected || !state.anchor.isConnected || !state.host.isConnected ||
        !state.pane.isConnected || viewerHideButton() !== state.anchor || !viewerPostUrl(state.dialog)) {
        unmountOpenPost(state);
      } else {
        positionOpenPost(state);
      }
    }
    if (openActive) {
      const anchor = viewerHideButton();
      const dialog = anchor?.closest('[role="dialog"]');
      const existingAnchors = new Set([...openPostStates].map(state => state.anchor));
      if (anchor && dialog && !existingAnchors.has(anchor) && viewerPostUrl(dialog)) mountOpenPost(dialog, anchor);
    }
  }

  function schedule() {
    if (!scheduled) {
      scheduled = true;
      setTimeout(sync, 32);
    }
  }

  new MutationObserver(() => {
    // メニュー追加は32msの描画調整を待たず処理し、開閉が画面に見えるのを避ける。
    if (settingsReady) {
      applyMediaDefault();
      xTweakPremiumUI.sync(settings.hidePremium);
      xTweakPostUI.sync(settings);
    }
    schedule();
  }).observe(document, {subtree: true, childList: true, characterData: true,
    attributes: true, attributeFilter: ['href', 'src', 'role', 'title', 'aria-label', 'aria-haspopup', 'aria-selected', 'aria-expanded', 'data-testid', 'style', 'd', 'viewBox']});
  window.addEventListener('popstate', schedule);
  window.addEventListener('pageshow', schedule);
  window.addEventListener('resize', schedule);
  // pushStateだけで遷移する画面も、DOMの更新を待たず検知する。
  window.navigation?.addEventListener('currententrychange', () => {
    if (lastMediaPath && location.pathname !== lastMediaPath) lastMediaPath = null;
    schedule();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const key of Object.keys(defaults)) {
      if (!(key in changes)) continue;
      const value = typeof changes[key].newValue === 'boolean' ? changes[key].newValue : defaults[key];
      if (!settingsReady) earlyChanges[key] = value;
      if (key === 'imagesFirst' && settings[key] !== value) lastMediaPath = null;
      settings[key] = value;
    }
    schedule();
  });
  chrome.storage.local.get(defaults).then(values => {
    for (const key of Object.keys(defaults)) {
      settings[key] = key in earlyChanges ? earlyChanges[key] :
        typeof values[key] === 'boolean' ? values[key] : defaults[key];
    }
    settingsReady = true;
    schedule();
  }).catch(() => {
    // 設定が読めないときは機能を勝手にオンにしない。
  });
})();
