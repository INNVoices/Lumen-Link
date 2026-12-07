// Run the real content scripts and in-page worker on the synthetic preview in Chromium.
// All requests are fulfilled from fixture files. The local component is the existing test double.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = fileURLToPath(new URL('../', import.meta.url));
const adapterSource = process.argv[2];
const staged = process.env.LUMEN_STAGED_EXTENSION;
const vendorPrefix = 'vendor/web-mcp-bridge/';
const origin = 'https://lumen-stand.test';
const sender = { id: 'stand', url: 'https://chatgpt.com/c/stand', tab: { id: 1, windowId: 1 } };
const browser = await chromium.launch({ headless: true, args: ['--disable-background-networking'] });
try {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) throw Error('Unexpected origin: ' + url.origin);
    const relative = url.pathname.slice(1);
    const file = path.resolve(repo, relative);
    assert.ok(file.startsWith(repo.endsWith(path.sep) ? repo : repo + path.sep));
    let asset = staged && relative.startsWith(vendorPrefix)
      ? path.join(staged, relative.slice(vendorPrefix.length)) : file;
    if (adapterSource && relative.endsWith('/content_scripts/adapters/chatgpt.js')) asset = adapterSource;
    if (adapterSource && relative.endsWith('/content_scripts/agent-protocol.js')) {
      asset = path.resolve(path.dirname(adapterSource), '../agent-protocol.js');
    }
    let body = await readFile(asset, 'utf8');
    if (relative === 'tests/acceptance/mock-native-client.js') {
      // Keep the fixture host and record every actual tool call that reaches it.
      body += `
        state.bindings.c_stand = 'fixture/stand';
        TOOLS.push({ name: 'upstream_call_read', description: 'Synthetic upstream read', inputSchema: {type: 'object'} });
        const originalCall = NativeClient.prototype.callTool;
        NativeClient.prototype.callTool = function(name, args, context) {
          globalThis.__calls.push({name, args});
          if (name === 'upstream_call_read') return Promise.resolve(text({ok:true,fixture:'local-bridge-status'}));
          return originalCall.call(this, name, args, context);
        };`;
    }
    await route.fulfill({ contentType: relative.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/javascript; charset=utf-8', body });
  });
  await page.addInitScript(() => { window.__calls = []; });
  // Keep the preview's module URLs valid and give the adapter a stable conversation id.
  await page.route(origin + '/c/stand', async route => {
    const body = (await readFile(path.join(repo, 'tests/panel-preview.html'), 'utf8')).replace('<title>', '<base href="/tests/"><title>');
    await route.fulfill({ contentType: 'text/html; charset=utf-8', body });
  });
  await page.goto(origin + '/c/stand');
  await page.waitForFunction(() => window.__lumenStand && window.__lumenMock && document.querySelector('[data-gpt-agent-panel]'));
  await page.evaluate(async sender => {
    await window.__lumenStand.worker.handleMessage({ type: 'SET_PERMISSION', permission: 'allow' }, sender);
    window.fixture.scripts.probe = [
      { call: { name: 'upstream_call_read', args: { server: 'agent_bridge', tool: 'bridge_status', arguments: {} } } },
      { text: 'Synthetic continuation finished.' },
    ];
  }, sender);
  await page.waitForFunction(() => document.querySelector('[data-gpt-agent-panel]')?.dataset.signal === 'ready', undefined, { timeout: 15000 });
  // The stand's public API posts the fixture user turn and streams the scripted response.
  await page.evaluate(() => {
    window.WMB.findAdapter('chatgpt.com').markActivity();
    window.fixture.ask('#probe');
  });
  try {
    await page.waitForFunction(() => document.querySelector('#thread').textContent.includes('Synthetic continuation finished.') && !window.WMB.findAdapter('chatgpt.com').isStreaming(), undefined, { timeout: 12000 });
  } finally {
    const evidence = await page.evaluate(() => {
      const state = window.__lumenStand.store;
      const results = [...document.querySelectorAll('[data-message-author-role="user"]')]
        .map(el => el.textContent.trim()).filter(text => text.startsWith('[MCP_RESULT '));
      const a = window.WMB.findAdapter('chatgpt.com');
      const message = a.messages().find(m => m.role === 'assistant' && m.el.querySelector('code'));
      const block = message && a.callBlocks(message)[0];
      return { language: block?.language, exact: block?.exact, streaming: a.isStreaming(), calls: window.__calls,
        results, ops: (state.lumen_link_operations_v1 || []).map(({state,delivery}) => ({state,delivery})),
        outbox: (state.gpt_agent_outbox_v1 || []).length };
    });
    console.log(JSON.stringify({ chromium: browser.version(), ...evidence, pageErrors }, null, 2));
    assert.deepEqual(evidence.calls, [{ name: 'upstream_call_read', args: { server: 'agent_bridge', tool: 'bridge_status', arguments: {} } }]);
    assert.equal(evidence.results.length, 1);
    assert.match(evidence.results[0], /^\[MCP_RESULT server="gpt_agent" tool="upstream_call_read" status="ok"\]/);
    assert.match(evidence.results[0], /"ok"\s*:\s*true/);
    assert.match(evidence.results[0], /local-bridge-status/);
    assert.deepEqual(evidence.ops, [{ state: 'done', delivery: 'delivered' }]);
    assert.equal(evidence.outbox, 0);
    assert.deepEqual(pageErrors, []);
  }
} finally { await browser.close(); }
