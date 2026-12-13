// Render the same outlined letters as the title, even on an offline build.
// Usage: npx tsx scripts/make-icons.ts
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const font = readFileSync(new URL(import.meta.resolve('@fontsource/lilita-one/files/lilita-one-latin-400-normal.woff2'))).toString('base64');
const css = readFileSync(new URL('../src/client/style.css', import.meta.url), 'utf8');
const html = `<!doctype html><meta charset="utf-8"><style>
  @font-face { font-family: "Lilita One"; src: url(data:font/woff2;base64,${font}) format("woff2"); }
  ${css.slice(css.indexOf(':root'))}
  body {
    width: 100vw; height: 100vh; display: grid; place-items: center; margin: 0; overflow: hidden;
    background: repeating-conic-gradient(from 6deg, #fff2 0deg 10deg, transparent 10deg 24deg),
      radial-gradient(#adf8ff, #2798ef 75%);
  }
  .logo { font-size: 31vw; margin: 0 0 4vw; }
</style><h1 class="logo"><strong data-word="FU!">FU!</strong></h1>`;

const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage();
  await page.setContent(html);
  await page.evaluate('document.fonts.ready');
  for (const [file, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['apple-touch-icon.png', 180]] as const) {
    await page.setViewportSize({ width: size, height: size });
    await page.screenshot({ path: `public/${file}` });
  }
} finally {
  await browser.close();
}
