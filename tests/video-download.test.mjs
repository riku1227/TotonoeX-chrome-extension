import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const icons = JSON.parse(await readFile(new URL('./fixtures/x-icons.json', import.meta.url), 'utf8'));
const grokSvg = `<svg viewBox="${icons.grok.viewBox}"><path d="${icons.grok.paths[0]}"/></svg>`;

const tweetHtml = (href = '/alice/status/1001', body = '', extra = '') => `
<article data-testid="tweet">
  <div class="header-right">
    <button aria-label="Grok">${grokSvg}</button>
    <div style="display:flex;flex-direction:row"><button data-testid="caret">more</button></div>
  </div>
  <div data-testid="User-Name"><a href="${href}"><time>1h</time></a></div>
  ${body}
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

test('動画・GIFダウンロードボタン', { timeout: 120000 }, async (t) => {
  const profile = await mkdtemp(path.join(tmpdir(), 'x-video-dl-test-'));
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true,
    args: ['--lang=ja', `--disable-extensions-except=${path.resolve('extension')}`, `--load-extension=${path.resolve('extension')}`],
  });

  let currentBody = tweetHtml();
  let apiPayload = {};

  await context.route('https://x.com/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/i/api/graphql/')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(apiPayload),
      });
    }
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixture(currentBody) });
  });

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
    await t.test('XHR経由のGraphQL応答から最高画質MP4を選択し、allow_download:falseでも保存できる', async () => {
      await clearDownloads();
      currentBody = tweetHtml('/alice/status/1001', '<div data-testid="videoPlayer"><video src="blob:https://x.com/mock"></video></div>');
      apiPayload = {
        data: {
          tweet: {
            rest_id: '1001',
            legacy: {
              extended_entities: {
                media: [{
                  id_str: '9001',
                  type: 'video',
                  allow_download_status: { allow_download: false },
                  video_info: {
                    variants: [
                      { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/amplify_video/9001/pl/master.m3u8?tag=14' },
                      { content_type: 'video/mp4', bitrate: 832000, url: 'https://video.twimg.com/amplify_video/9001/vid/avc1/640x360/low.mp4?tag=14' },
                      { content_type: 'video/mp4', bitrate: 10368000, url: 'https://video.twimg.com/amplify_video/9001/vid/avc1/1920x1080/high.mp4?tag=14' },
                      { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.twimg.com/amplify_video/9001/vid/avc1/1280x720/mid.mp4?tag=14' },
                    ],
                  },
                }],
              },
            },
          },
        },
      };
      await page.goto('https://x.com/home');
      await page.evaluate(() => new Promise(resolve => {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', 'https://x.com/i/api/graphql/mock/HomeTimeline');
        xhr.onload = () => resolve();
        xhr.send();
      }));
      await page.waitForFunction(() => document.querySelectorAll('[data-x-video-download]').length === 1, null, { timeout: 3000 });

      const placement = await page.evaluate(() => {
        const caret = document.querySelector('[data-testid="caret"]');
        const vdl = document.querySelector('[data-x-video-download]');
        const grok = document.querySelector('button[aria-label="Grok"]');
        return {
          beforeCaret: caret?.previousElementSibling === vdl,
          grokHidden: grok ? getComputedStyle(grok).display === 'none' : false,
        };
      });
      assert.equal(placement.beforeCaret, true, '三点リーダーの直前に配置');
      assert.equal(placement.grokHidden, true, 'Grokボタン非表示と干渉しない');

      await page.getByRole('button', { name: '動画をダウンロード', exact: true }).click();
      await page.getByRole('button', { name: 'ダウンロードを開始しました', exact: true }).waitFor({ timeout: 3000 });
      assert.deepEqual(await page.evaluate(() => window.pageEvents), { click: 0, pointerdown: 0, keydown: 0 });

      const calls = await getDownloads();
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, 'https://video.twimg.com/amplify_video/9001/vid/avc1/1920x1080/high.mp4?tag=14');
      assert.equal(calls[0].filename, 'alice_1001.mp4');
    });

    await t.test('fetch経由のGIF・複数動画・画像混在ポストで別々に動作し、引用内動画は除外する', async () => {
      await clearDownloads();
      currentBody =
        tweetHtml('/bob/status/2001',
          '<div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/ImgOne?format=jpg&name=small"></div><div data-testid="videoPlayer"><video src="blob:https://x.com/v1"></video></div>') +
        tweetHtml('/carol/status/2002',
          '<div data-testid="videoPlayer"><video src="https://video.twimg.com/tweet_video/DomFallbackGif1.mp4"></video></div>') +
        tweetHtml('/dave/status/2003', '',
          '<div role="link"><div data-testid="User-Name"><a href="/quoted/status/9999"><time>2h</time></a></div><div data-testid="videoPlayer"><video src="blob:https://x.com/q"></video></div></div>');

      apiPayload = {
        data: {
          items: [
            {
              rest_id: '2001',
              legacy: {
                extended_entities: {
                  media: [
                    { id_str: '11', type: 'photo', media_url_https: 'https://pbs.twimg.com/media/ImgOne.jpg' },
                    {
                      id_str: '22',
                      type: 'video',
                      video_info: {
                        variants: [
                          { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.twimg.com/ext_tw_video/22/pu/vid/1280x720/clip1.mp4?tag=12' },
                        ],
                      },
                    },
                    {
                      id_str: '33',
                      type: 'animated_gif',
                      video_info: {
                        variants: [
                          { content_type: 'video/mp4', bitrate: 0, url: 'https://video.twimg.com/tweet_video/GifClip2.mp4' },
                        ],
                      },
                    },
                  ],
                },
              },
            },
            {
              rest_id: '2003',
              legacy: {
                quoted_status_result: {
                  result: {
                    rest_id: '9999',
                    legacy: {
                      extended_entities: {
                        media: [{
                          id_str: '99',
                          type: 'video',
                          video_info: {
                            variants: [
                              { content_type: 'video/mp4', bitrate: 832000, url: 'https://video.twimg.com/amplify_video/99/vid/avc1/640x360/quoted.mp4?tag=14' },
                            ],
                          },
                        }],
                      },
                    },
                  },
                },
              },
            },
          ],
        },
      };

      await page.goto('https://x.com/home');
      await page.evaluate(() => fetch('https://x.com/i/api/graphql/mock/SearchTimeline').then(r => r.text()));
      await page.waitForFunction(() => document.querySelectorAll('[data-x-video-download]').length === 2, null, { timeout: 3000 });
      assert.equal(await page.locator('[data-x-batch-download]').count(), 1, '画像DLボタンは混在ポストの1件だけ');

      // 混在ポストの動画ボタンをクリック -> 動画+GIFの2本を連番で保存
      await page.locator('article').nth(0).getByRole('button', { name: '動画をダウンロード', exact: true }).click();
      await page.locator('article').nth(0).getByRole('button', { name: 'ダウンロードを開始しました', exact: true }).waitFor({ timeout: 3000 });
      let calls = await getDownloads();
      assert.equal(calls.length, 2);
      assert.equal(calls[0].url, 'https://video.twimg.com/ext_tw_video/22/pu/vid/1280x720/clip1.mp4?tag=12');
      assert.equal(calls[0].filename, 'bob_2001_1.mp4');
      assert.equal(calls[1].url, 'https://video.twimg.com/tweet_video/GifClip2.mp4');
      assert.equal(calls[1].filename, 'bob_2001_2.mp4');

      // DOMフォールバックのGIF投稿も保存できる
      await clearDownloads();
      await page.locator('article').nth(1).getByRole('button', { name: '動画をダウンロード', exact: true }).click();
      await page.locator('article').nth(1).getByRole('button', { name: 'ダウンロードを開始しました', exact: true }).waitFor({ timeout: 3000 });
      calls = await getDownloads();
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, 'https://video.twimg.com/tweet_video/DomFallbackGif1.mp4');
      assert.equal(calls[0].filename, 'carol_2002.mp4');

      // 引用内動画のみの3件目にはボタンを出さない
      assert.equal(await page.locator('article').nth(2).locator('[data-x-video-download]').count(), 0);
    });

    await t.test('不正URLイベント・合成クリックを拒否し、設定オフとDOM再利用に追従する', async () => {
      await clearDownloads();
      currentBody = tweetHtml('/eve/status/3001', '<div data-testid="videoPlayer"><video src="blob:https://x.com/v"></video></div>');
      await page.goto('https://x.com/home');

      // ページJSから不正ドメインのイベントを注入してもボタンが出ない
      await page.evaluate(() => {
        document.dispatchEvent(new CustomEvent('totonoex:videos', {
          detail: JSON.stringify([{
            statusId: '3001',
            items: [{ url: 'https://evil.example/video.mp4', mediaId: 'evil' }],
          }]),
        }));
      });
      await page.waitForTimeout(120);
      assert.equal(await page.locator('[data-x-video-download]').count(), 0);

      // 正規動画データを流す
      apiPayload = {
        data: {
          rest_id: '3001',
          legacy: {
            extended_entities: {
              media: [{
                id_str: '30010',
                type: 'video',
                video_info: {
                  variants: [{ content_type: 'video/mp4', bitrate: 832000, url: 'https://video.twimg.com/amplify_video/30010/vid/avc1/640x360/ok.mp4?tag=14' }],
                },
              }],
            },
          },
        },
      };
      await page.evaluate(() => fetch('https://x.com/i/api/graphql/mock/TweetDetail').then(r => r.text()));
      await page.waitForFunction(() => document.querySelectorAll('[data-x-video-download]').length === 1, null, { timeout: 3000 });

      // 合成クリックでは起動しない
      await page.evaluate(() => {
        const btn = document.querySelector('[data-x-video-download]').shadowRoot.querySelector('button');
        btn.click();
        btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }));
      });
      await page.waitForTimeout(120);
      assert.equal((await getDownloads()).length, 0);

      // 設定オフで非表示、オンで再表示（batchDownloadオフでも独立して動く）
      await prefs({ videoDownload: false, batchDownload: false });
      await page.waitForFunction(() => document.querySelectorAll('[data-x-video-download]').length === 0, null, { timeout: 3000 });
      await prefs({ videoDownload: true });
      await page.waitForFunction(() => document.querySelectorAll('[data-x-video-download]').length === 1, null, { timeout: 3000 });

      // DOM再利用で別投稿（動画なし）に切り替わったら外す
      await page.evaluate(() => {
        document.querySelector('[data-testid="User-Name"] a').setAttribute('href', '/eve/status/999999');
      });
      await page.waitForFunction(() => document.querySelectorAll('[data-x-video-download]').length === 0, null, { timeout: 3000 });
    });
  } finally {
    await cdp.detach();
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});
