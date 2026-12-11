// Local media fixtures keep recovery tests independent of the podcast host.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const base = process.argv.find(arg => /^https?:/.test(arg)) || 'http://127.0.0.1:8766';

function silentWav(seconds) {
  const rate = 8000, bytes = seconds * rate * 2;
  const wav = Buffer.alloc(44 + bytes);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + bytes, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(bytes, 40);
  return wav;
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome' });
  const wav = silentWav(180);
  try {
    for (const miniRetry of [false, true]) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const page = await context.newPage(), errors = [];
      let attempts = 0;
      page.on('pageerror', error => errors.push(error.message));
      await context.route(/google-analytics\.com|googletagmanager\.com/, route => route.abort());
      await context.route('**/*', route => {
        if (route.request().resourceType() !== 'media') return route.fallback();
        attempts++;
        if (attempts === 1) return route.fulfill({ status: 503, body: 'Temporary audio outage' });
        const range = /bytes=(\d+)-(\d*)/.exec(route.request().headers().range || '');
        const start = range ? Number(range[1]) : 0;
        const end = range && range[2] ? Math.min(Number(range[2]), wav.length - 1) : wav.length - 1;
        return route.fulfill({
          status: range ? 206 : 200, contentType: 'audio/wav', body: wav.subarray(start, end + 1),
          headers: { 'Accept-Ranges': 'bytes', ...(range ? { 'Content-Range': `bytes ${start}-${end}/${wav.length}` } : {}) }
        });
      });
      await context.addInitScript(() => localStorage.setItem('tkpos:128', JSON.stringify({ t: 75, ts: Date.now() })));
      await page.goto(base + '/episodes/128.html');
      await page.locator('.tkp-play').click();
      await page.waitForFunction(() => document.querySelector('audio').error?.code === 4);
      assert.equal(attempts, 1);
      assert.match(await page.locator('.tkp-note').textContent(), /読み込めませんでした/);
      if (miniRetry) {
        await page.locator('.site-header .brand').click();
        await page.locator('.hero').waitFor();
        await page.locator('.tk-mini.show').waitFor();
        assert.match(await page.locator('.tk-mini-message').textContent(), /再試行/);
        await page.locator('.tk-mini-play').click();
      } else {
        await page.locator('.tkp-play').click();
      }
      await page.waitForFunction(() => {
        const audio = document.querySelector('audio');
        return !audio.error && !audio.paused && audio.currentTime >= 75 && audio.readyState >= 3;
      });
      assert(attempts >= 2, 'retry must issue a new media request');
      assert((await page.evaluate(() => document.querySelector('audio').currentTime)) < 85, 'resume position must survive retry');
      assert.equal(await page.locator('.tk-mini-message').textContent(), '');
      if (!miniRetry) assert(await page.locator('.tkp-note').isHidden(), 'successful playback clears its error note');
      await page.evaluate(() => document.querySelector('audio').pause());
      console.log('PASS audio retry, resume position and warning cleanup via ' + (miniRetry ? 'persistent mini player' : 'episode player'));

      if (!miniRetry) {
        // Keep repeated clipboard tests independent of the OS clipboard.
        await page.evaluate(() => {
          Object.defineProperty(navigator, 'clipboard', {value: {writeText: async () => {}}});
        });
        const copy = page.locator('.tkp-copy'), label = await copy.textContent();
        await copy.click();
        await copy.click();
        assert.match(await copy.textContent(), /コピーしました/);
        await page.waitForFunction(text => document.querySelector('.tkp-copy').textContent === text, label, {timeout:5000});
        await page.evaluate(() => {
          navigator.clipboard.writeText = async () => { throw new Error('denied'); };
          document.execCommand = () => false;
        });
        await copy.click();
        assert.match(await copy.textContent(), /コピーできません/);
        console.log('PASS repeated timestamp copy resets the label and denied clipboard reports failure');

        await page.evaluate(() => {
          const marker = document.createElement('div');
          marker.id = 'alreadyInert'; marker.inert = true; document.body.appendChild(marker);
        });
        await page.locator('.art-zoom').click();
        assert.equal(await page.locator('.art-lightbox').getAttribute('aria-label'), 'アートワークの拡大表示');
        for (const key of ['Tab', 'Tab', 'Shift+Tab']) {
          await page.keyboard.press(key);
          assert(await page.locator('.art-lightbox-close').evaluate(el => el === document.activeElement));
        }
        assert(await page.locator('#sitePage').evaluate(el => el.inert));
        assert(await page.locator('.tk-mini').evaluate(el => el.inert));
        await page.keyboard.press('Escape');
        assert(await page.locator('.art-zoom').evaluate(el => el === document.activeElement));
        assert.equal(await page.locator('#sitePage').evaluate(el => el.inert), false);
        assert(await page.locator('#alreadyInert').evaluate(el => el.inert), 'pre-existing inert state must be preserved');
        await page.locator('.art-zoom').click();
        await page.locator('.art-lightbox').click({ position: { x: 2, y: 2 } });
        assert(await page.locator('.art-lightbox').isHidden());
        await page.locator('.art-zoom').click();
        await page.evaluate(() => window.Takitsubo.navigate('../index.html'));
        await page.locator('.hero').waitFor();
        assert.equal(await page.locator('.art-lightbox').count(), 0);
        assert.equal(await page.locator('.tk-mini').evaluate(el => el.inert), false, 'disposing the modal restores persistent controls');
        assert.equal(await page.locator('#sitePage').evaluate(el => el.inert), false);
        assert(await page.locator('#alreadyInert').evaluate(el => el.inert));
        console.log('PASS lightbox keyboard focus, background isolation, Escape/backdrop close and navigation cleanup');
      }
      assert.deepEqual(errors, []);
      await context.close();
    }
    const iconContext = await browser.newContext();
    await iconContext.route(/google-analytics\.com|googletagmanager\.com/, route => route.abort());
    const iconPage = await iconContext.newPage();
    await iconPage.goto(base + '/');
    const icons = () => iconPage.locator('link[rel="icon"], link[rel="apple-touch-icon"]').evaluateAll(links => links.map(link => link.href));
    const originalIcons = await icons();
    assert.equal(originalIcons.length, 2);
    await iconPage.evaluate(() => { window.iconNavigationMarker = true; });
    for (const target of ['/episodes/128.html', '/series/', '/index.html']) {
      await iconPage.evaluate(url => window.Takitsubo.navigate(url), base + target);
      assert(await iconPage.evaluate(() => window.iconNavigationMarker), 'icon fix must preserve soft navigation');
      assert.deepEqual(await icons(), originalIcons, 'persistent icons must not resolve relative to the new page');
    }
    for (const url of await icons()) assert.equal((await iconContext.request.get(url)).status(), 200);
    await iconPage.route('**/data/search.json*', route => route.fulfill({status:503, json:{episodes:[]}}));
    await iconPage.goto(base + '/episodes/');
    await iconPage.locator('#list p').waitFor();
    await iconPage.fill('#q', 'マリオ');
    await iconPage.locator('.filter-btn[data-tag]').nth(1).click();
    assert.match(await iconPage.innerText('#list'), /読み込みに失敗/);
    assert(await iconPage.locator('#empty').isHidden());
    assert.equal(await iconPage.innerText('#count'), '');
    console.log('PASS a search outage stays distinct from zero results after typing and filtering');
    await iconContext.close();
    console.log('PASS favicon and touch-icon URLs stay valid across root and nested-page navigation');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
