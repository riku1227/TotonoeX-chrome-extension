import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright';

// 画像ビューアー（/photo/<n>）の投稿パネル再現。
// パネルarticleはtweetPhotoを持たず、日時リンクがUser-Nameの外にあり、
// 背後のタイムラインarticleが同じ投稿の画像を持つ。ダイアログ内には返信欄もある。
const icons = JSON.parse(await readFile(new URL('./fixtures/x-icons.json', import.meta.url), 'utf8'));
const icon = kind => `<svg viewBox="${icons[kind].viewBox}">${icons[kind].paths.map(d => `<path d="${d}"/>`).join('')}</svg>`;
const media = (id, format = 'jpg') => `https://pbs.twimg.com/media/${id}?format=${format}&name=medium`;

const viewerFixture = (underlyingPhotos = true) => `<!doctype html><html lang="ja"><head><meta charset="utf-8"></head>
<body><div id="react-root">
<article data-testid="tweet" id="underlying">
  <div class="header-right"><button id="underlying-grok" aria-label="Grok">${icon('grok')}</button><div><button data-testid="caret" id="underlying-caret">more</button></div></div>
  <div data-testid="User-Name"><a href="/alice/status/123"><time>1h</time></a></div>
  ${underlyingPhotos ? `<div data-testid="tweetPhoto"><img src="${media('AbCdEf1')}"></div><div data-testid="tweetPhoto"><img src="${media('GhIjKl2', 'png')}"></div>` : ''}
  <div role="group">
    <button data-testid="reply">reply</button>
    <button data-testid="retweet" aria-haspopup="menu">repost</button>
    <button aria-label="ポストを共有" aria-haspopup="menu">share</button>
  </div>
</article>
<div role="dialog" id="viewer-dialog">
  <div id="image-pane" style="position:relative;width:800px;height:600px">
    <div data-testid="swipe-to-dismiss" style="width:800px;height:600px">
      <img src="${media('AbCdEf1')}" alt="画像">
      <div style="position:absolute;top:0;right:0;width:60px;height:60px">
        <button id="hide-post" aria-label="ポストを表示しない" style="width:36px;height:36px;margin:12px;padding:0;background:rgba(0,0,0,.75);border:0;border-radius:50%">${icon('collapse')}</button>
      </div>
    </div>
  </div>
  <article data-testid="tweet" id="panel">
    <div class="header-right"><button id="panel-grok" aria-label="Grok">${icon('grok')}</button><div><button data-testid="caret" id="panel-caret">more</button></div></div>
    <div data-testid="User-Name"><span>Alice</span><span>@alice</span></div>
    <div><a href="/alice/status/123/photo/1"><time>10:00 AM</time></a></div>
    <div data-testid="tweetText">本文<button id="body-grok">${icon('grok')}</button></div>
    <div role="group">
      <button data-testid="reply">reply</button>
      <button data-testid="retweet" aria-haspopup="menu">repost</button>
      <button data-testid="like">like</button>
      <button aria-label="ポストを共有" aria-haspopup="menu" id="panel-share">share</button>
    </div>
  </article>
  <div data-testid="inline_reply_offscreen"><div data-testid="tweetTextarea_0" contenteditable="true"></div></div>
</div>
</div>
<script>
window.pageEvents = {click:0};
document.querySelector('#react-root').addEventListener('click',()=>window.pageEvents.click++,true);
</script></body></html>`;

test('画像ビューアーの投稿パネルにコピー・ダウンロード・ポストを開くボタンを付け、Grokを隠す', {timeout: 120000}, async t => {
  const profile = await mkdtemp(path.join(tmpdir(), 'x-photo-viewer-test-'));
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true,
    args: ['--lang=ja', `--disable-extensions-except=${path.resolve('extension')}`, `--load-extension=${path.resolve('extension')}`],
  });
  await context.grantPermissions(['clipboard-read'], {origin: 'https://x.com'});
  let currentBody = viewerFixture(true);
  await context.route('https://x.com/**', route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/alice/status/123') {
      return route.fulfill({contentType: 'text/html; charset=utf-8', body: '<!doctype html><title>post</title>post'});
    }
    return route.fulfill({contentType: 'text/html; charset=utf-8', body: currentBody});
  });
  await context.route('https://pbs.twimg.com/**', route =>
    route.fulfill({status: 200, contentType: 'image/png', body: Buffer.alloc(0)}));
  const page = await context.newPage();

  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker');
  await sw.evaluate(() => {
    globalThis.__recordedDownloads = [];
    chrome.downloads.download = async opts => {
      globalThis.__recordedDownloads.push(opts);
      return globalThis.__recordedDownloads.length;
    };
  });
  const getDownloads = () => sw.evaluate(() => globalThis.__recordedDownloads);
  const clearDownloads = () => sw.evaluate(() => { globalThis.__recordedDownloads = []; });
  const panel = page.locator('#panel');
  const panelReady = () => page.waitForFunction(() =>
    document.querySelectorAll('#panel [data-x-direct-copy]').length === 1 &&
    document.querySelectorAll('#panel [data-x-batch-download]').length === 1 &&
    document.querySelectorAll('[data-x-open-post]').length === 1, null, {timeout: 3000});

  try {
    await t.test('パネルのコピーで /photo/1 を除いた投稿URLをコピーし、ダウンロードは背後の全画像を原寸で取得、Grokは隠れる', async () => {
      await clearDownloads();
      currentBody = viewerFixture(true);
      await page.goto('https://x.com/alice/status/123/photo/1');
      await panelReady();

      const placement = await page.evaluate(() => {
        const caret = document.querySelector('#panel-caret');
        const dl = document.querySelector('#panel [data-x-batch-download]');
        const grok = document.querySelector('#panel-grok');
        const share = document.querySelector('#panel-share');
        const openHost = document.querySelector('[data-x-open-post]');
        const hide = document.querySelector('#hide-post');
        const open = openHost?.getBoundingClientRect();
        const hideRect = hide?.getBoundingClientRect();
        return {
          downloadImmediatelyBeforeCaret: caret?.previousElementSibling === dl,
          grokHidden: grok ? getComputedStyle(grok).display === 'none' : false,
          bodyGrokVisible: getComputedStyle(document.querySelector('#body-grok')).display !== 'none',
          shareHidden: share ? getComputedStyle(share).display === 'none' : false,
          openLabel: openHost?.shadowRoot?.querySelector('button')?.getAttribute('aria-label'),
          openLeftOfHide: open && hideRect ? open.right <= hideRect.left : false,
          openSameTop: open && hideRect ? Math.abs(open.top - hideRect.top) <= 1 : false,
        };
      });
      assert.equal(placement.downloadImmediatelyBeforeCaret, true, '三点リーダーの直前にダウンロード');
      assert.equal(placement.grokHidden, true, 'ビューアー内の返信欄があってもパネルのGrokを隠す');
      assert.equal(placement.bodyGrokVisible, true, '本文中のGrok図柄は隠さない');
      assert.equal(placement.shareHidden, true, '共有ボタンはコピーに置換');
      assert.equal(placement.openLabel, 'ポストを開く');
      assert.equal(placement.openLeftOfHide, true, 'ポストを開くは非表示ボタンの左');
      assert.equal(placement.openSameTop, true, 'ポストを開くは非表示ボタンと同じ高さ');

      await panel.locator('[data-x-direct-copy]').getByRole('button', {name: '投稿URLをコピー', exact: true}).click();
      await panel.getByRole('button', {name: 'コピーしました', exact: true}).waitFor({timeout: 3000});
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'https://x.com/alice/status/123');
      assert.equal(await page.evaluate(() => window.pageEvents.click), 0, 'X側へ操作が伝播しない');

      await panel.locator('[data-x-batch-download]').getByRole('button', {name: '画像をすべてダウンロード', exact: true}).click();
      await panel.getByRole('button', {name: 'ダウンロードを開始しました', exact: true}).waitFor({timeout: 3000});
      const calls = await getDownloads();
      assert.equal(calls.length, 2, 'パネルは画像を持たなくても背後の2枚を対象にする');
      assert.equal(calls[0].url, 'https://pbs.twimg.com/media/AbCdEf1?format=jpg&name=orig');
      assert.equal(calls[0].filename, 'alice_123_1.jpg');
      assert.equal(calls[1].url, 'https://pbs.twimg.com/media/GhIjKl2?format=png&name=orig');
      assert.equal(calls[1].filename, 'alice_123_2.png');
    });

    await t.test('非表示ボタンが再表示（expand）図柄になってもポストを開くボタンが左に残る', async () => {
      await page.evaluate(pathData => {
        document.querySelector('#hide-post path')?.setAttribute('d', pathData);
      }, icons.expand.paths[0]);
      await page.waitForTimeout(200);
      const placement = await page.evaluate(() => {
        const open = document.querySelector('[data-x-open-post]')?.getBoundingClientRect();
        const hideRect = document.querySelector('#hide-post')?.getBoundingClientRect();
        return {
          count: document.querySelectorAll('[data-x-open-post]').length,
          openLeftOfHide: open && hideRect ? open.right <= hideRect.left : false,
        };
      });
      assert.equal(placement.count, 1);
      assert.equal(placement.openLeftOfHide, true);
    });

    await t.test('ポストを開くボタンで投稿URL（/photo/1なし）へ移動する', async () => {
      await page.locator('[data-x-open-post]').getByRole('button', {name: 'ポストを開く', exact: true}).click();
      await page.waitForURL('https://x.com/alice/status/123', {timeout: 3000});
      assert.equal(new URL(page.url()).pathname, '/alice/status/123');
    });

    await t.test('背後に画像がない場合はビューアー表示中の画像だけをダウンロードする', async () => {
      await clearDownloads();
      currentBody = viewerFixture(false);
      await page.goto('https://x.com/alice/status/123/photo/1');
      await panelReady();
      assert.equal(await page.locator('#underlying [data-x-batch-download]').count(), 0, '背後の画像なし投稿には付けない');
      await panel.locator('[data-x-batch-download]').getByRole('button', {name: '画像をすべてダウンロード', exact: true}).click();
      await panel.getByRole('button', {name: 'ダウンロードを開始しました', exact: true}).waitFor({timeout: 3000});
      const calls = await getDownloads();
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, 'https://pbs.twimg.com/media/AbCdEf1?format=jpg&name=orig');
      assert.equal(calls[0].filename, 'alice_123_1.jpg');
    });
  } finally {
    await context.close();
    await rm(profile, {recursive: true, force: true});
  }
});
