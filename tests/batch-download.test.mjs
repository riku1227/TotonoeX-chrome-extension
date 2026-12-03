import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const icons = JSON.parse(await readFile(new URL('./fixtures/x-icons.json', import.meta.url), 'utf8'));
const grokSvg = `<svg viewBox="${icons.grok.viewBox}"><path d="${icons.grok.paths[0]}"/></svg>`;

const photoTweet = (href = '/alice/status/123', imgs = [
  'https://pbs.twimg.com/media/AbCdEf1?format=jpg&name=medium',
  'https://pbs.twimg.com/media/GhIjKl2?format=png&name=small',
], extra = '') => `
<article data-testid="tweet">
  <div class="header-right">
    <button aria-label="Grok">${grokSvg}</button>
    <div style="display:flex;flex-direction:row"><button data-testid="caret">more</button></div>
  </div>
  <div data-testid="User-Name"><a href="${href}"><time>1h</time></a></div>
  ${imgs.map(src => `<div data-testid="tweetPhoto"><img src="${src}"></div>`).join('')}
  ${extra}
  <div role="group">
    <button data-testid="reply">reply</button>
    <button data-testid="retweet" aria-haspopup="menu">repost</button>
    <button aria-label="ポストを共有" aria-haspopup="menu">share</button>
  </div>
</article>`;

const fixture = (body) => `<!doctype html><html lang="ja"><head><meta charset="utf-8"></head>
<body><div id="react-root">${body}</div>
<script>
window.pageEvents = {click:0,pointerdown:0,keydown:0};
for (const type of ['click','pointerdown','keydown']) {
  document.querySelector('#react-root').addEventListener(type,()=>window.pageEvents[type]++,true);
}
</script></body></html>`;

test('画像一括ダウンロードボタン', { timeout: 120000 }, async (t) => {
  const profile = await mkdtemp(path.join(tmpdir(), 'x-dl-test-'));
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true,
    args: ['--lang=ja', `--disable-extensions-except=${path.resolve('extension')}`, `--load-extension=${path.resolve('extension')}`],
  });
  await context.route('https://x.com/**', route =>
    route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixture(currentBody) }));
  let currentBody = photoTweet();

  const page = await context.newPage();
  await page.goto('https://x.com/home');
  const cdp = await context.newCDPSession(page);
  const contexts = [];
  cdp.on('Runtime.executionContextCreated', ({ context: c }) => contexts.push(c));
  await cdp.send('Runtime.enable');
  await page.waitForTimeout(300);
  const origin = contexts.find(c => c.origin.startsWith('chrome-extension://')).origin;
  const popup = await context.newPage();
  await popup.goto(origin + '/popup.html');
  const prefs = values => popup.evaluate(v => chrome.storage.local.set(v), values);

  // Stub chrome.downloads.download in the background service worker so we don't write files to disk
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker');
  await sw.evaluate(() => {
    globalThis.__recordedDownloads = [];
    chrome.downloads.download = async (opts) => {
      globalThis.__recordedDownloads.push(opts);
      return globalThis.__recordedDownloads.length;
    };
  });
  const getDownloads = () => sw.evaluate(() => globalThis.__recordedDownloads);
  const clearDownloads = () => sw.evaluate(() => { globalThis.__recordedDownloads = []; });

  try {
    await t.test('複数画像ポストの三点リーダー左側に配置され、原寸で一括ダウンロードしGrok非表示と干渉しない', async () => {
      await clearDownloads();
      currentBody = photoTweet('/alice/status/123', [
        'https://pbs.twimg.com/media/AbCdEf1?format=jpg&name=medium',
        'https://pbs.twimg.com/media/GhIjKl2?format=png&name=small',
      ], '<div role="link"><div data-testid="User-Name"><a href="/quoted/status/999"><time>2h</time></a></div><div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/QuotedImg?format=jpg&name=small"></div></div>');
      await page.goto('https://x.com/home');
      await page.waitForFunction(() => document.querySelectorAll('[data-x-batch-download]').length === 1, null, { timeout: 3000 });

      const placement = await page.evaluate(() => {
        const caret = document.querySelector('[data-testid="caret"]');
        const dl = document.querySelector('[data-x-batch-download]');
        const grok = document.querySelector('button[aria-label="Grok"]');
        return {
          isImmediatelyBeforeCaret: caret?.previousElementSibling === dl,
          grokHidden: grok ? getComputedStyle(grok).display === 'none' : false,
        };
      });
      assert.equal(placement.isImmediatelyBeforeCaret, true, '三点リーダーの直前に配置');
      assert.equal(placement.grokHidden, true, 'Grokボタン非表示と干渉しない');

      await page.getByRole('button', { name: '画像をすべてダウンロード', exact: true }).click();
      await page.getByRole('button', { name: 'ダウンロードを開始しました', exact: true }).waitFor({ timeout: 3000 });
      assert.deepEqual(await page.evaluate(() => window.pageEvents), { click: 0, pointerdown: 0, keydown: 0 });

      const calls = await getDownloads();
      assert.equal(calls.length, 2, '引用内画像を除き外側の2枚だけダウンロード');
      assert.equal(calls[0].url, 'https://pbs.twimg.com/media/AbCdEf1?format=jpg&name=orig');
      assert.equal(calls[0].filename, 'alice_123_1.jpg');
      assert.equal(calls[1].url, 'https://pbs.twimg.com/media/GhIjKl2?format=png&name=orig');
      assert.equal(calls[1].filename, 'alice_123_2.png');
    });

    await t.test('テキストのみ・動画サムネイル・引用内画像のみのポストには表示しない', async () => {
      currentBody =
        photoTweet('/bob/status/1', []) +
        photoTweet('/bob/status/2', ['https://pbs.twimg.com/amplify_video_thumb/123/img/abc.jpg']) +
        photoTweet('/bob/status/3', [], '<div role="link"><div data-testid="User-Name"><a href="/q/status/9"><time>2h</time></a></div><div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/OnlyQuoted?format=jpg&name=small"></div></div>');
      await page.goto('https://x.com/home');
      await page.waitForTimeout(150);
      assert.equal(await page.locator('[data-x-batch-download]').count(), 0);
    });

    await t.test('ページJSの合成クリックではダウンロードを起動しない', async () => {
      await clearDownloads();
      currentBody = photoTweet();
      await page.goto('https://x.com/home');
      await page.waitForFunction(() => document.querySelectorAll('[data-x-batch-download]').length === 1, null, { timeout: 3000 });
      await page.evaluate(() => {
        const btn = document.querySelector('[data-x-batch-download]').shadowRoot.querySelector('button');
        btn.click();
        btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }));
      });
      await page.waitForTimeout(120);
      assert.equal((await getDownloads()).length, 0);
    });

    await t.test('設定オフで即非表示にし、オンで再表示。画像が消えたDOM再利用でも外す', async () => {
      currentBody = photoTweet();
      await page.goto('https://x.com/home');
      await page.waitForFunction(() => document.querySelectorAll('[data-x-batch-download]').length === 1, null, { timeout: 3000 });
      await prefs({ batchDownload: false });
      await page.waitForFunction(() => document.querySelectorAll('[data-x-batch-download]').length === 0, null, { timeout: 3000 });
      await prefs({ batchDownload: true });
      await page.waitForFunction(() => document.querySelectorAll('[data-x-batch-download]').length === 1, null, { timeout: 3000 });
      await page.evaluate(() => {
        document.querySelectorAll('[data-testid="tweetPhoto"]').forEach(el => el.remove());
      });
      await page.waitForFunction(() => document.querySelectorAll('[data-x-batch-download]').length === 0, null, { timeout: 3000 });
    });
  } finally {
    await cdp.detach();
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});
