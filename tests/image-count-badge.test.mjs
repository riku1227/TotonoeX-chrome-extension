import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright';

const imgSrc = i => `https://pbs.twimg.com/media/TestPhoto${i}?format=jpg&name=small`;
const photoCard = i => `<a href="/alice/status/100/photo/${i}"><div data-testid="tweetPhoto" style="position:relative;width:120px;height:120px"><img src="${imgSrc(i)}" alt="画像"></div></a>`;

const timelineFixture = `<!doctype html><meta charset="utf-8">
<article id="multi-8" data-testid="tweet">
  <div data-testid="User-Name"><a href="/alice/status/100"><time>1時間</time></a></div>
  <div data-testid="ScrollSnap-List">${Array.from({length: 8}, (_, i) => photoCard(i + 1)).join('')}</div>
</article>
<article id="single-1" data-testid="tweet">
  <div data-testid="User-Name"><a href="/alice/status/101"><time>2時間</time></a></div>
  ${photoCard(9)}
</article>
<article id="quote-only" data-testid="tweet">
  <div data-testid="User-Name"><a href="/alice/status/102"><time>3時間</time></a></div>
  <div role="link">
    <div data-testid="User-Name"><a href="/bob/status/103"><time>4時間</time></a></div>
    ${photoCard(10)}${photoCard(11)}
  </div>
</article>
<article id="video-and-one-photo" data-testid="tweet">
  <div data-testid="User-Name"><a href="/alice/status/104"><time>5時間</time></a></div>
  ${photoCard(12)}
  <div data-testid="videoPlayer"><div data-testid="tweetPhoto"><img src="${imgSrc(13)}"></div></div>
  <div data-testid="tweetPhoto"><div data-testid="videoPlayer"><img src="https://pbs.twimg.com/ext_tw_video_thumb/999/pu/img/thumb.jpg"></div></div>
</article>`;

const detailFixture = `<!doctype html><meta charset="utf-8">
<article id="focal-4" data-testid="tweet">
  <div data-testid="User-Name"><span>Alice</span><span>@alice</span></div>
  <div data-testid="ScrollSnap-List">${Array.from({length: 4}, (_, i) => photoCard(i + 1)).join('')}</div>
  <div><a href="/alice/status/200"><time>午後5:15 · 2026年12月4日</time></a></div>
</article>`;

test('画像枚数表示と各画像の連番バッジ', {timeout: 60000}, async t => {
  const profile = await mkdtemp(path.join(tmpdir(), 'x-image-count-badge-'));
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    args: ['--lang=ja', `--disable-extensions-except=${path.resolve('extension')}`, `--load-extension=${path.resolve('extension')}`],
  });
  await context.route('https://x.com/home', r => r.fulfill({contentType: 'text/html; charset=utf-8', body: timelineFixture}));
  await context.route('https://x.com/alice/status/200', r => r.fulfill({contentType: 'text/html; charset=utf-8', body: detailFixture}));
  await context.route('https://pbs.twimg.com/**', r => r.fulfill({status: 200, contentType: 'image/png', body: Buffer.alloc(0)}));
  const page = await context.newPage();
  await page.goto('https://x.com/home');
  const cdp = await context.newCDPSession(page);
  const contexts = [];
  cdp.on('Runtime.executionContextCreated', ({context: c}) => contexts.push(c));
  await cdp.send('Runtime.enable');
  const origin = contexts.find(c => c.origin.startsWith('chrome-extension://')).origin;
  const popup = await context.newPage();
  await popup.goto(origin + '/popup.html');
  const prefs = values => popup.evaluate(v => chrome.storage.local.set(v), values);

  try {
    await t.test('8枚ポストに「・8枚」と1/8〜8/8バッジを表示し、1枚は「・1枚」のみ、動画＋画像混在は2枚として安定表示、引用は対象外にする', async () => {
      await page.waitForFunction(() => document.querySelectorAll('#multi-8 [data-x-image-count]').length === 1 &&
        document.querySelectorAll('#multi-8 [data-x-image-badge]').length === 8, {timeout: 3000});
      const result = await page.evaluate(() => {
        const countHost = document.querySelector('#multi-8 [data-x-image-count]');
        const timeLink = document.querySelector('#multi-8 a[href="/alice/status/100"]');
        const badges = [...document.querySelectorAll('#multi-8 [data-x-image-badge]')].map(h => h.shadowRoot.querySelector('.badge')?.textContent);
        const videoBadges = [...document.querySelectorAll('#video-and-one-photo [data-x-image-badge]')].map(h => h.shadowRoot.querySelector('.badge')?.textContent);
        return {
          countText: countHost?.shadowRoot?.querySelector('.count')?.textContent,
          rightAfterTime: timeLink?.nextElementSibling === countHost,
          badges,
          singleCountText: document.querySelector('#single-1 [data-x-image-count]')?.shadowRoot?.querySelector('.count')?.textContent,
          singleBadges: document.querySelectorAll('#single-1 [data-x-image-badge]').length,
          quoteCounts: document.querySelectorAll('#quote-only [data-x-image-count], #quote-only [data-x-image-badge]').length,
          videoCountText: document.querySelector('#video-and-one-photo [data-x-image-count]')?.shadowRoot?.querySelector('.count')?.textContent,
          videoBadges,
        };
      });
      assert.equal(result.countText, '・8枚');
      assert.equal(result.rightAfterTime, true);
      assert.deepEqual(result.badges, ['1/8', '2/8', '3/8', '4/8', '5/8', '6/8', '7/8', '8/8']);
      assert.equal(result.singleCountText, '・1枚');
      assert.equal(result.singleBadges, 0);
      assert.equal(result.quoteCounts, 0);
      assert.equal(result.videoCountText, '・2枚');
      assert.deepEqual(result.videoBadges, ['1/2', '2/2']);
    });

    await t.test('imageCount と imageBadge を個別にオン・オフできる', async () => {
      await prefs({imageCount: false, imageBadge: true});
      await page.waitForFunction(() => document.querySelectorAll('[data-x-image-count]').length === 0 &&
        document.querySelectorAll('#multi-8 [data-x-image-badge]').length === 8, {timeout: 3000});

      await prefs({imageCount: true, imageBadge: false});
      await page.waitForFunction(() => document.querySelectorAll('#multi-8 [data-x-image-count]').length === 1 &&
        document.querySelectorAll('[data-x-image-badge]').length === 0, {timeout: 3000});

      await prefs({imageCount: true, imageBadge: true});
      await page.waitForFunction(() => document.querySelectorAll('#multi-8 [data-x-image-count]').length === 1 &&
        document.querySelectorAll('#multi-8 [data-x-image-badge]').length === 8, {timeout: 3000});
    });

    await t.test('投稿詳細画面のメイン投稿でも日時の右側に枚数と各画像バッジを表示する', async () => {
      await page.goto('https://x.com/alice/status/200');
      await page.waitForFunction(() => document.querySelectorAll('#focal-4 [data-x-image-count]').length === 1 &&
        document.querySelectorAll('#focal-4 [data-x-image-badge]').length === 4, {timeout: 3000});
      const result = await page.evaluate(() => {
        const countHost = document.querySelector('#focal-4 [data-x-image-count]');
        const timeLink = document.querySelector('#focal-4 a[href="/alice/status/200"]');
        const badges = [...document.querySelectorAll('#focal-4 [data-x-image-badge]')].map(h => h.shadowRoot.querySelector('.badge')?.textContent);
        return {
          countText: countHost?.shadowRoot?.querySelector('.count')?.textContent,
          rightAfterTime: timeLink?.nextElementSibling === countHost,
          badges,
        };
      });
      assert.equal(result.countText, '・4枚');
      assert.equal(result.rightAfterTime, true);
      assert.deepEqual(result.badges, ['1/4', '2/4', '3/4', '4/4']);
    });
  } finally {
    await cdp.detach();
    await context.close();
    await rm(profile, {recursive: true, force: true});
  }
});
