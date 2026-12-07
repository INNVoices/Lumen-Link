// These fixtures describe alternative rendered DOMs. A live page capture can pin the markup for a particular build.
const json = JSON.stringify({
  mcp_call: {server: 'gpt_agent', name: 'upstream_call_read',
    arguments: {server: 'agent_bridge', tool: 'bridge_status', arguments: {}}},
});
const code = '<pre><code>' + json + '</code></pre>';
const header = (language) => '<div><span>' + language + '</span><button type="button">Копировать</button></div>';
const wrapped = (language, body = code) => '<div>' + header(language) + body + '</div>';
const internal = '<pre>' + header('lumen') + '<code>' + json + '</code></pre>';
const stop = '<button type="button" data-testid="stop-button" aria-label="Stop generating">■</button>';
const voice = '<button type="button" data-testid="stop-button" aria-label="Stop dictation">◦</button>';
const hidden = '<div hidden>' + stop + '</div>';

// Anonymized structure captured from a completed chatgpt.com reply (2026-12-07). There is no PRE and no
// data-message-author-role: the role is on an sr-only H4, the reply body is [data-response-body] and a code card is
// [data-code-block] with its language in the header and in code[data-language].
const liveCode = (language, body = json) => '<div data-code-block="true" data-markdown-copy="code-block" data-theme="light">' +
  '<div class="sticky" data-markdown-copy="exclude" contenteditable="false"><svg aria-hidden="true"></svg><div>' + language + '</div>' +
  '<div><div data-code-block-controls="true" role="presentation"><button type="button" aria-label="Включить перенос строк" aria-pressed="false"></button>' +
  '<button type="button" aria-label="Копировать код"></button></div></div></div>' +
  '<div class="overflow-auto" data-code-block-source="true" dir="ltr"><code data-language="' + language + '"><span><span>' + body +
  '</span></span></code></div></div>';
export const liveTurn = (content, state = 'complete') => '<div data-turn-key="t1"><div data-content-search-turn-key="t1">' +
  '<div data-talvt-turn-state="' + state + '"><div data-spacing="activity">' +
  '<div><h4 class="sr-only" data-conversation-role="user"><span>Вы сказали:</span></h4>' +
  '<div data-chatgpt-search-unit-key="t1" data-chatgpt-search-message-ids="u1" data-accepted-prompt-id="u1"><div><div>' +
  '<div data-user-message-bubble="true" data-user-message-has-prompt="true"><div data-search-result-target="">Проверь мост.</div></div>' +
  '<div data-markdown-copy="contents"><div data-markdown-copy="exclude"><button type="button" aria-label="Копировать"></button></div></div>' +
  '</div></div></div></div>' +
  '<div><span data-chatgpt-agent-turn-start=""></span><div data-final-response="" data-chatgpt-assistant-response="" data-chatgpt-search-message-ids="a1">' +
  '<h4 class="sr-only" data-conversation-role="assistant"><span>ChatGPT сказал:</span></h4>' +
  '<div data-response-body="a1"><div data-chatgpt-selection-message-id="a1"><div data-markdown-text-style="assistant">' +
  '<div data-dil-source-message-id="a1" data-markdown-copy="contents"><div dir="auto" data-dil-response="" data-dil-message-id="a1">' +
  content + '</div></div></div></div></div></div></div></div></div></div></div>';
const widget = (card) => '<div data-client-defined-widget="code_block"><div>' + card + '</div></div>';

export const markupCases = [
  {name: 'header inside pre; bare code and copy button', markup: internal, outcome: 'call'},
  {name: 'header outside pre; bare code and copy button', markup: wrapped('lumen'), outcome: 'call'},
  {name: 'work log inserted between the language header and the payload',
    markup: '<div>' + header('lumen') + '<div data-lumen-owned data-lumen-log></div>' + code + '</div>', outcome: 'call'},
  {name: 'recognized block and idle voice control sharing stop testid', markup: internal, controls: voice, outcome: 'call'},
  {name: 'external header and hidden retained stop button', markup: wrapped('lumen'), controls: hidden, outcome: 'call'},
  {name: 'visible real stop after hidden and dictation controls', markup: wrapped('lumen'), controls: hidden + voice, generating: true, outcome: 'call'},
  {name: 'unrelated stop control outside composer', markup: wrapped('lumen'), outside: stop, outcome: 'call'},
  {name: 'true stop identified by Russian generation label', markup: wrapped('lumen'), generating: true,
    generationControl: '<button type="button" aria-label="Остановить генерацию">■</button>', outcome: 'call'},
  {name: 'read-only call paused in an unfinished answer acquires trailing prose',
    markup: internal.replace('upstream_call_read','git_status'), generating: true, laterProse: 'Это пример.', outcome: 'ordinary'},
  {name: 'CodeMirror payload with its own external header', markup: wrapped('lumen',
    '<div class="cm-editor"><div class="cm-content"><div class="cm-line">' + json + '</div></div></div>'), outcome: 'call'},
  {name: 'explicit JSON header', markup: wrapped('json'), outcome: 'ordinary'},
  {name: 'trailing prose after the wrapper', markup: wrapped('lumen') + '<p>Это пример.</p>', outcome: 'ordinary'},
  {name: 'trailing prose inside wrapper after pre', markup: '<div>' + header('lumen') + code + '<p>Это пример.</p></div>', outcome: 'ordinary'},
  {name: 'prose inside code payload', markup: wrapped('lumen', '<pre><code>' + json + '\nЭто пример.</code></pre>'), outcome: 'ordinary'},
  {name: 'two JSON calls with intervening payload text',
    markup: '<pre><code class="language-lumen">' + json + '\ntext\n' + json + '</code></pre>', outcome: 'ordinary'},
  {name: 'two JSON calls separated by a newline run just the first',
    markup: '<pre><code class="language-lumen">' + json + '\n' + json + '</code></pre>', outcome: 'call', extra: 1},
  {name: 'word lumen belongs to unlabelled code payload', markup: '<pre><code>lumen\n' + json + '</code></pre>', outcome: 'ordinary'},
  {name: 'lumen in a prior paragraph', markup: '<p>lumen</p>' + code, outcome: 'ordinary'},
  {name: 'lumen with following explanation and second JSON call', markup: internal + '<p>Это пример.</p>' + wrapped('json'), outcome: 'ordinary'},
  {name: 'language class retained by earlier renderer', markup: '<pre><code class="language-lumen">' + json + '</code></pre>', outcome: 'call'},
  {name: 'live markup: data-code-block card in a reply without author-role', page: liveTurn(widget(liveCode('lumen'))), outcome: 'call'},
  {name: 'live markup: json card is shown, not run', page: liveTurn(widget(liveCode('json'))), outcome: 'ordinary'},
  {name: 'live markup: prose after the card', page: liveTurn(widget(liveCode('lumen')) + '<p>Это пример.</p>'), outcome: 'ordinary'},
  {name: 'live markup: unfinished turn state waits for complete', page: liveTurn(widget(liveCode('lumen')), 'streaming'),
    generating: true, turnState: true, outcome: 'call'},
];

// Run against an initialized ChatGPT adapter. No tools execute: the callback only records the detected name.
export function observeMarkup(w, spec) {
  const adapter = w.WMB.findAdapter('chatgpt.com');
  const doc = w.document, form = doc.querySelector('form');
  const originalNow = w.Date.now, originalSleep = w.WMB.sleep;
  let clock = 1_000_000;
  w.Date.now = () => clock;
  w.WMB.sleep = () => new Promise(() => {});
  let unsubscribe;
  try {
    const calls = [], ordinary = [];
    unsubscribe = adapter.observeResponses(event => calls.push(event), {
      onDone: event => ordinary.push(event.text),
    });
    adapter.markActivity();
    form.insertAdjacentHTML('beforeend', spec.controls || '');
    form.insertAdjacentHTML('afterend', spec.outside || '');
    if (spec.generating && !spec.turnState) form.insertAdjacentHTML('beforeend',
      spec.generationControl || '<button type="button" aria-label="Stop generating" data-testid="stop-button">■</button>');
    const turn = doc.createElement('div');
    if (spec.page) turn.innerHTML = spec.page;  // Whole rendered turn, exactly as the page has it.
    else {
      turn.dataset.messageAuthorRole = 'assistant';
      turn.dataset.messageId = 'fixture';
      turn.innerHTML = '<div class="markdown">' + spec.markup + '</div>';
    }
    doc.querySelector('main').append(turn);
    const streaming = adapter.isStreaming();
    adapter.rescan();
    clock += 3500;
    if (spec.generating) {
      adapter.rescan();
      if (calls.length || ordinary.length) return {streaming, outcome: 'early dispatch or completion'};
      if (spec.laterProse) {
        const paragraph = doc.createElement('p');
        paragraph.textContent = spec.laterProse;
        turn.querySelector('.markdown, [data-dil-response]').append(paragraph);
        adapter.rescan(); // The additional text starts a new stability interval.
        clock += 3500;
      }
      if (spec.turnState) turn.querySelector('[data-talvt-turn-state]').setAttribute('data-talvt-turn-state', 'complete');
      else form.lastElementChild.remove();
    }
    const idle = !adapter.isStreaming();
    adapter.rescan();
    if (calls.length) adapter.rescan();  // A remount/rescan must not trigger the same operation twice.
    const outcome = calls.length === 1 && calls[0].call.name === 'upstream_call_read' &&
      calls[0].extra === (spec.extra ?? 0) && !ordinary.length ? 'call'
      : !calls.length && ordinary.length === 1 ? 'ordinary'
      : 'calls=' + calls.length + ', done=' + ordinary.length;
    return {streaming, idle, outcome};
  } finally {
    unsubscribe?.();
    w.Date.now = originalNow;
    w.WMB.sleep = originalSleep;
  }
}
