// Usage: node dom-matrix.mjs [path-to-staged-extension-or-vendor/web-mcp-bridge]
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const repo = fileURLToPath(new URL('../', import.meta.url));
const ext = path.resolve(process.argv[2] || path.join(repo, 'vendor/web-mcp-bridge'));
const { markupCases, observeMarkup } = await import(pathToFileURL(path.join(repo,'tests/chatgpt-dom-cases.mjs')));
const manifest = JSON.parse(await readFile(path.join(ext,'manifest.json'),'utf8'));
const dependencies = manifest.content_scripts[0].js;
const adapterIndex = dependencies.indexOf('content_scripts/adapters/chatgpt.js');
if (adapterIndex < 0) throw Error('Missing ChatGPT adapter');
const sources = await Promise.all(dependencies.slice(0,adapterIndex + 1).map(file => readFile(path.join(ext,file),'utf8')));
const browser = await chromium.launch({headless:true,args:['--disable-background-networking']});
let passed = 0;
try {
  const context = await browser.newContext({serviceWorkers:'block'});
  await context.route('**/*', route => {
    if (route.request().url() !== 'https://lumen-stand.test/c/fixture') return route.abort();
    return route.fulfill({contentType:'text/html',body:'<main></main><form><textarea id="prompt-textarea"></textarea></form>'});
  });
  const page = await context.newPage();
  for (const specimen of markupCases) {
    await page.goto('https://lumen-stand.test/c/fixture');
    for (const content of sources) await page.addScriptTag({content});
    await page.addScriptTag({content:'globalThis.runMarkup = ' + observeMarkup.toString()});
    const actual = await page.evaluate(spec => window.runMarkup(window,spec),specimen);
    const ok = actual.streaming === !!specimen.generating && actual.idle === true && actual.outcome === specimen.outcome;
    console.log(ok ? 'PASS' : 'FAIL', specimen.name, ok ? '' : JSON.stringify(actual));
    if (ok) passed++;
  }
  console.log('Chromium',browser.version(),passed + '/' + markupCases.length);
} finally { await browser.close(); }
if (passed !== markupCases.length) process.exitCode = 1;
