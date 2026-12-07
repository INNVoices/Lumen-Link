/**
 * chatgpt.js — ChatGPT (chatgpt.com) transport adapter.
 *
 * All knowledge of ChatGPT's DOM lives here: messages, their ids, call blocks, streaming state and the one shared
 * MutationObserver. Protocol recognition comes from WMB.protocol (agent-protocol.js); whether a call may run is
 * decided by core_bridge and the Operation Store, never by the DOM alone.
 *
 * Identity: an operation id is derived from the assistant message id (`data-message-id`) + call position + call
 * content. Remounting, reloading or opening the chat in a second tab produce the same id, and the Operation Store
 * refuses to run a known id twice. Without a message id the conversation + message ordinal is used.
 *
 * If OpenAI changes its markup, the selector lists below are the place to adjust.
 */
(() => {
  'use strict';
  const WMB = globalThis.WMB;

  const SEL = Object.freeze({
    message: '[data-message-author-role]',
    // Current markup: the role sits on an sr-only H4; the reply body and the user bubble carry their own markers.
    // Only bubbles inside a turn: the thread navigation keeps a hidden copy of the first request outside any turn.
    current: '[data-chatgpt-assistant-response] [data-response-body], [data-accepted-prompt-id] [data-user-message-bubble]',
    legacyTurn: '[data-turn], div.agent-turn',
    turn: 'article, [data-testid^="conversation-turn"]',
    owned: '[data-lumen-owned]',
    block: 'pre, .cm-editor, [data-code-block], p',
    code: 'pre, .cm-editor, [data-code-block]',
  });
  const ANY_MESSAGE = `${SEL.message}, ${SEL.current}`;
  // data-talvt-turn-state is "complete" on a finished turn; any other value means the turn is still being produced.
  const FINISHED_TURN = /^(?:complete|completed|done|finished|error|failed|stopped|cancell?ed|aborted|interrupted)$/i;
  const CONVERSATION = /^\/(?:g\/[^/]+\/)?c\/([^/?#]+)/;
  const READ_ONLY_TOOLS = new Set(['workspace_info','workspace_read_file','workspace_list_files','workspace_search','git_status','git_branches','git_log','git_show','git_diff','batch_read','project_snapshot','job_status','job_result','job_wait']);
  const STABLE_MS = 1200;     // a call block must stay unchanged this long
  const POLL_MS = 700;
  const RESPONSE_WINDOW_MS = 30 * 60_000;
  const ACTIVE_MS = 180_000;  // a call is only "new" if there was activity less than this ago

  const BLOCK_TAGS = new Set(['P', 'DIV', 'LI', 'UL', 'OL', 'PRE', 'TR', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'SECTION', 'ARTICLE']);
  const SKIP_TAGS = new Set(['BUTTON', 'SVG', 'STYLE', 'SCRIPT', 'NOSCRIPT']);

  /** Visible text of a node with block / code-line breaks. Extension-owned nodes are never part of it. */
  function extractText(root) {
    let out = '';
    const newline = () => { if (out && !out.endsWith('\n')) out += '\n'; };
    const walk = (node) => {
      if (node.nodeType === Node.TEXT_NODE) { out += node.nodeValue; return; }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const tag = node.tagName.toUpperCase();
      if (SKIP_TAGS.has(tag) || node.hasAttribute('data-lumen-owned')) return;
      if (node.classList.contains('cm-gutters') && node.closest('.cm-editor')) return;
      if (tag === 'BR') { out += '\n'; return; }
      const isBlock = BLOCK_TAGS.has(tag) || node.classList.contains('cm-line');
      if (isBlock) newline();
      for (const child of node.childNodes) walk(child);
      if (isBlock) newline();
    };
    walk(root);
    return out;
  }

  /** Message text; if Markdown broke the call JSON, the repaired call is appended (deterministic). */
  function messageText(element) {
    const text = extractText(element);
    if (!text.includes('mcp_call')) return text;
    try { if (WMB.extractMcpCalls(text).length) return text; } catch { /* repair below */ }
    const calls = WMB.protocol.callsIn(text);
    if (!calls.length) return text;
    return `${text}\n${calls.map((call) => '```json\n' + JSON.stringify({ mcp_call: call }) + '\n```').join('\n')}`;
  }

  /** `textContent` of the wrapped element returns the reconstructed text; everything else is delegated. */
  function wrap(element) {
    return new Proxy(element, {
      get(target, prop) {
        if (prop === 'textContent') return messageText(target);
        if (prop === '__raw') return target;
        const value = target[prop];
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }

  const inDocumentOrder = (a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  const owned = (node) => {
    const el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    return Boolean(el?.closest?.(SEL.owned));
  };

  const LANGUAGE = /^[A-Za-z][\w-]{0,20}$/;

  // Some renderers place the toolbar directly beside the pre, inside the same code card.
  // Do not take a language label from a preceding paragraph or a neighboring code card.
  function codeFrame(block) {
    const frame = block.parentElement;
    if (frame?.tagName !== 'DIV' || frame.matches('.markdown, [data-message-author-role], [data-turn], [data-response-body], [data-dil-response]')) return block;
    // The work log can insert a provisional host immediately before the streaming PRE.
    const children = Array.from(frame.children).filter((node) => !node.hasAttribute('data-lumen-owned'));
    const [header, code] = children;
    if (children.length === 2 && code === block && header.tagName === 'DIV' && header.querySelector('button') &&
        LANGUAGE.test(extractText(header).trim())) return frame;
    return block;
  }

  function readBlock(block) {
    if (!block.matches(SEL.code)) {
      const text = extractText(block);
      return { block, text, payload: text, language: null, clean: true };
    }
    const frame = codeFrame(block);
    const text = extractText(frame);
    const whole = text.trim();
    const body = block.querySelector('code, .cm-content') ??
      (block.matches('.cm-editor') ? block : block.querySelector('.cm-editor'));
    const languages = new Set();
    const declared = body?.getAttribute('data-language')?.trim();
    if (declared && LANGUAGE.test(declared)) languages.add(declared.toLowerCase());
    for (let node = body ?? block; node; node = node.parentElement) {
      for (const cls of node.classList) {
        const match = /^language-([\w-]+)$/i.exec(cls);
        if (match) languages.add(match[1].toLowerCase());
      }
      if (node === block) break;
    }

    let payload = whole;
    let clean = true;
    if (body) {
      payload = extractText(body).trim();
      // Metadata lives outside the code payload. Keep all other text in scope for the exactness check.
      clean = Boolean(payload) && whole.endsWith(payload);
      const prefix = clean ? whole.slice(0, whole.length - payload.length).trim() : '';
      if (LANGUAGE.test(prefix)) languages.add(prefix.toLowerCase());
      else if (prefix) clean = false;
    } else {
      // Older plain-text PRE renderers expose the original fence or a language line followed by JSON.
      const marker = whole.match(/^(?:```[ \t]*)?([A-Za-z][\w-]{0,20})[ \t]*\n(?=\s*[{`])/);
      if (marker) {
        languages.add(marker[1].toLowerCase());
        payload = whole.slice(marker[0].length).trim();
        if (whole.startsWith('```')) payload = payload.replace(/\n```$/, '').trim();
      }
    }
    const language = languages.size === 1 ? [...languages][0] : null;
    return { block: frame, text, payload, language, clean };
  }

  class ChatGPTAdapter extends WMB.BaseAdapter {
    #watchers = new Set();
    #observer = null;

    constructor() {
      super({
        id: 'chatgpt',
        name: 'ChatGPT',
        selectors: {
          composer: ['#prompt-textarea', 'div.ProseMirror[contenteditable="true"]', 'form div[contenteditable="true"]', 'textarea[name="prompt-textarea"]', 'textarea[data-id="root"]', 'form textarea'],
          sendButton: ['button[data-testid="send-button"]', 'button[aria-label*="Send" i]', 'button[aria-label*="Enviar" i]', 'form button[type="submit"]'],
          assistantMessages: ['[data-message-author-role="assistant"]', 'article[data-turn="assistant"]', '[data-turn="assistant"]', 'div.agent-turn'],
          stopButton: [
            'button[data-testid="stop-button"]',
            'button[aria-label="Stop generating" i]', 'button[aria-label="Stop streaming" i]',
            'button[aria-label="Detener la transmisión" i]', 'button[aria-label="Detener generación" i]',
            'button[aria-label="Остановить генерацию"]', 'button[aria-label="Остановить потоковую передачу"]',
            'button[aria-label="Остановить"]', 'button[aria-label="Stop" i]',
          ],
          fileInput: ['input[type="file"]'],
        },
      });
      this.extractText = extractText;
    }

    /** Only an active generation control in the current composer counts as streaming. */
    isStreaming() {
      const composer = this.getComposer();
      const scope = composer?.closest('form, [data-type="unified-composer"]') ?? composer?.parentElement;
      if (scope && this.#stopVisible(scope)) return true;
      // Current markup also states the turn's progress on the turn itself; only a finished state counts as idle.
      // The newest turn decides, even before its reply body exists (the model is still "thinking").
      const turns = Array.from(document.querySelectorAll('[data-talvt-turn-state]')).filter((el) => !owned(el));
      const state = turns.at(-1)?.getAttribute('data-talvt-turn-state')?.trim();
      return Boolean(state) && !FINISHED_TURN.test(state);
    }

    #stopVisible(scope) {
      for (const button of scope.querySelectorAll(this.selectors.stopButton.join(','))) {
        if (button.closest('[hidden], [inert], [aria-hidden="true" i], [aria-disabled="true" i], :disabled, [data-lumen-owned], [data-message-author-role]')) continue;
        // Some composer variants reuse a control while switching between generation and audio.
        const label = [button.getAttribute('aria-label'), button.title, button.dataset.testid].join(' ');
        if (/voice|dictat|microphone|recording|audio|dictad|grabaci|micrófono|voz|голос|диктов|микрофон|запись|записи/i.test(label)) continue;
        if (typeof button.checkVisibility === 'function') {
          if (button.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })) return true;
        } else {
          // Older engines and layout-free DOM tests can still report computed display/visibility.
          const style = getComputedStyle(button);
          if (style.visibility === 'hidden' || style.visibility === 'collapse') continue;
          let node = button;
          while (node && getComputedStyle(node).display !== 'none' && getComputedStyle(node).opacity !== '0') node = node.parentElement;
          if (!node) return true;
        }
      }
      return false;
    }

    markActivity() {
      this.lastUserSendPath = location.pathname;
      this.lastUserSendAt = Date.now();
      super.markActivity();
    }

    matches(hostname) {
      return hostname === 'chatgpt.com' || hostname.endsWith('.chatgpt.com') || hostname === 'chat.openai.com';
    }

    /**
     * A new chat first gets a client-side id (/c/local-chatgpt:<uuid>) and only then its server id. The local one is
     * still the temporary chat: treating it as saved would rename the project twice and lose it on the second step.
     */
    conversationId() {
      const id = location.pathname.match(CONVERSATION)?.[1] ?? null;
      if (!id) return null;
      let decoded = id;
      try { decoded = decodeURIComponent(id); } catch { /* keep raw */ }
      return /^local-/i.test(decoded) ? null : id;
    }

    /**
     * Chat messages in document order: {el, role, messageId, turn}. `turn` is the outer row used for hiding a whole
     * technical message; `el` is the element that carries the role.
     */
    messages() {
      const current = Array.from(document.querySelectorAll(SEL.current)).filter((el) => !owned(el));
      let nodes = Array.from(document.querySelectorAll(SEL.message)).filter((el) => !owned(el));
      if (current.length) {
        // During remount old and new rows can coexist. Prefer the current body where the same row has both markers.
        const units = '[data-chatgpt-assistant-response], [data-accepted-prompt-id]';
        nodes = nodes.filter((el) => !el.querySelector(SEL.current) && !el.closest(units)?.querySelector(SEL.current));
        nodes.push(...current.filter((el) => !el.parentElement?.closest(SEL.current)));
        nodes.sort(inDocumentOrder);
      }
      if (!nodes.length) {
        const legacy = Array.from(document.querySelectorAll(SEL.legacyTurn)).filter((el) => !owned(el));
        nodes = legacy.filter((el) => !legacy.some((other) => other !== el && other.contains(el)));
      }
      return nodes.map((el) => {
        if (el.matches(SEL.current)) {
          const assistant = el.hasAttribute('data-response-body');
          const ids = el.closest('[data-chatgpt-search-message-ids]')?.getAttribute('data-chatgpt-search-message-ids')?.trim().split(/\s+/)[0];
          const unit = assistant ? el.closest('[data-chatgpt-assistant-response]') : el.closest('[data-accepted-prompt-id], [data-chatgpt-search-unit-key]');
          const role = assistant ? 'assistant' : 'user';
          const parent = unit?.parentElement;
          const row = parent?.querySelector(`:scope > [data-conversation-role="${role}"]`) && parent.querySelectorAll(SEL.current).length === 1 ? parent : unit;
          return { el, role, messageId: (assistant ? el.getAttribute('data-response-body') : null) || ids || null, turn: row ?? el };
        }
        const role = el.getAttribute('data-message-author-role') || el.getAttribute('data-turn') || 'assistant';
        const holder = el.closest('[data-message-id]') ?? el.querySelector('[data-message-id]');
        const turn = el.closest(SEL.turn) ?? el;
        return { el, role, messageId: holder?.getAttribute('data-message-id') || el.getAttribute('data-turn-id') || null, turn: turn.contains(el) ? turn : el };
      });
    }

    /** Native message actions can mount beside the response or beside its wrapper, outside the folded row. */
    adjacentActions(message) {
      const boundary = message.el.closest('[data-turn-key]') ?? message.el.closest('[data-talvt-turn-state]') ?? message.el.closest(SEL.turn);
      const actions = new Set();
      if (!boundary?.contains(message.turn)) return [];

      const isActionBar = (node) => {
        // Some builds expose stable test ids; others expose only accessible names.
        const selector = 'button[data-testid$="-turn-action-button"]';
        let bar = node.matches(selector) || Boolean(node.querySelector(selector));
        if (!bar) {
          const labels = Array.from(node.querySelectorAll('button[aria-label]'), (button) => button.getAttribute('aria-label').trim());
          bar = labels.some((label) => /^(?:copy(?: response)?|(?:с)?копировать(?: ответ)?)$/i.test(label)) &&
            labels.some((label) => /^(?:(?:good|bad) response|(?:хороший|плохой) ответ|(?:не )?нравится)$/i.test(label));
        }
        return bar && !extractText(node).trim() && !node.querySelector('img, video, audio, canvas, iframe');
      };

      // First inspect action rows mounted beside the message, but still inside its turn.
      for (let row = message.turn; row && row !== boundary; row = row.parentElement) {
        for (let next = row.nextElementSibling; next; next = next.nextElementSibling) {
          if (next.matches(ANY_MESSAGE) || next.querySelector(ANY_MESSAGE)) break;
          if (isActionBar(next)) actions.add(next);
        }
      }

      // ChatGPT also mounts response actions as siblings of the complete turn wrapper.
      // Only assistant responses own this outer toolbar: a user result may share its turn with a visible final answer.
      if (message.role === 'assistant') {
        for (let next = boundary.nextElementSibling; next; next = next.nextElementSibling) {
          if (next.matches(ANY_MESSAGE) || next.querySelector(ANY_MESSAGE) ||
              next.matches('[data-turn-key], [data-talvt-turn-state]')) break;
          if (isActionBar(next)) actions.add(next);
        }
      }
      return [...actions];
    }
    /**
     * Element that holds the text of a user message. Known markup first; otherwise the deepest element that alone
     * carries the whole message text (no dependency on one class name). null = unknown structure → nothing is folded.
     */
    userContent(message) {
      for (const selector of ['.whitespace-pre-wrap', '[data-message-content]']) {
        const node = message.el.querySelector(selector);
        if (node && !owned(node)) return node;
      }
      const full = extractText(message.el).trim();
      if (!full) return null;
      let node = message.el;
      for (;;) {
        const children = [...node.children].filter((child) => !owned(child) && extractText(child).trim());
        if (children.length !== 1 || extractText(children[0]).trim() !== full) break;
        node = children[0];
      }
      return node === message.el ? null : node;
    }

    /** Assistant messages for the base adapter (reconstructed text, outermost containers only). */
    getAssistantMessages() {
      return this.messages().filter((m) => m.role === 'assistant').map((m) => wrap(m.el));
    }

    /** Call blocks of one assistant message: code blocks / paragraphs whose text contains a recognized call. */
    callBlocks(message) {
      const candidates = Array.from(message.el.querySelectorAll(SEL.block)).filter((el) => !owned(el) && (el.textContent ?? '').includes('mcp_call'));
      const outer = candidates.filter((el) => !candidates.some((other) => other !== el && other.contains(el)));
      const blocks = [];
      for (const block of outer) {
        const { block: frame, text, payload, language, clean } = readBlock(block);
        const calls = WMB.protocol.callsIn(payload);
        const exact = calls.length > 0 && clean && WMB.protocol.onlyCalls(payload, { allowFence: block.matches('p') });
        blocks.push({ block: frame, text, calls, language, exact });
      }
      return blocks;
    }

    blockLanguage(block) { return readBlock(block).language; }

    /** Outer code blocks of a message (used only to fold a call while it is being streamed). */
    codeBlocks(message) {
      const all = Array.from(message.el.querySelectorAll(SEL.code)).filter((el) => !owned(el));
      return all.filter((el) => !all.some((other) => other !== el && other.contains(el)));
    }

    /** Text after the last call block inside the message: a call followed by prose is an example, not a request. */
    trailingText(message, block) {
      try {
        const range = document.createRange();
        range.setStartAfter(block);
        range.setEnd(message.el, message.el.childNodes.length);
        const rest = range.cloneContents();
        rest.querySelectorAll?.('button, svg, [data-lumen-owned]').forEach((n) => n.remove());
        return (rest.textContent ?? '').trim();
      } catch { return ''; }
    }

    operationFor(message, ordinal, index, call) {
      return WMB.protocol.operationId({ messageId: message.messageId, chat: this.conversationId() ?? location.pathname, ordinal, index, call });
    }

    /**
     * The single DOM observer of the page. Subscribers receive changed messages, including in a batch with structural edits,
     * or `null` for a structural change alone. Mutations made by the extension itself never wake anybody.
     */
    watch(fn) {
      this.#watchers.add(fn);
      if (!this.#observer) {
        this.#observer = new MutationObserver((records) => {
          const dirty = new Set();
          let structural = false;
          for (const record of records) {
            if (owned(record.target)) continue;
            const nodes = [...record.addedNodes, ...record.removedNodes];
            if (record.type === 'childList' && nodes.length && nodes.every(owned)) continue;
            const el = record.target.nodeType === Node.ELEMENT_NODE ? record.target : record.target.parentElement;
            const message = el?.closest?.(SEL.current) ?? el?.closest?.(SEL.message) ?? el?.closest?.(SEL.legacyTurn);
            if (message) dirty.add(message);
            else if (record.type === 'childList' && nodes.some((n) => n.nodeType === Node.ELEMENT_NODE)) structural = true;
          }
          if (!dirty.size && !structural) return;
          for (const watcher of this.#watchers) { try { watcher(dirty.size ? dirty : null); } catch { /* one subscriber must not stop others */ } }
        });
        this.#observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      }
      return () => { this.#watchers.delete(fn); if (!this.#watchers.size) { this.#observer?.disconnect(); this.#observer = null; } };
    }

    /**
     * Observes responses. Same interface as the base adapter:
     * `callback(detected)` once per new call in the latest assistant message; `onDone({text, element})` per finished
     * response without a call. A call is handed over at most once per page; the Operation Store guards across pages.
     * @returns {() => void}
     */
    observeResponses(callback, { onDone } = {}) {
      let alive = true;
      let scheduled = false;
      let lastDone = '';
      const fired = new Set();
      const seen = new WeakMap();   // element → {text, since}
      const say = (message) => { try { this.debug?.('ok', `ChatGPT · ${message}`); } catch { /* no panel */ } };
      const convOf = () => this.conversationId();
      let conv = convOf();

      const scan = () => {
        const now = Date.now();
        // Another conversation (or New chat): previous activity no longer counts. A new chat that gets its URL
        // (/ → /c/<id>) is not a change.
        const nowConv = convOf();
        if (nowConv !== conv) {
          const freshNewChatSend = this.lastUserSendAt > 0 && now - this.lastUserSendAt < RESPONSE_WINDOW_MS && !/\/c\//.test(this.lastUserSendPath ?? '/c/unknown');
          if (conv !== null) {
            if (!freshNewChatSend) { this.lastActivity = 0; this.pendingReply = false; }
            lastDone = '';
          }
          this.lastUserSendAt = 0;
          conv = nowConv;
        }

        const streaming = this.isStreaming();
        if (streaming) this.lastActivity = now;
        if (streaming && this.lastDeliveryAt) this.genSinceDelivery = true;
        const expectingReply = this.pendingReply && now - this.lastSendAt < RESPONSE_WINDOW_MS && (location.pathname === this.pathAtSend || this.freshChat);
        const baseline = now - this.lastActivity >= ACTIVE_MS && !expectingReply;

        const assistants = this.messages().filter((m) => m.role === 'assistant');
        let lastIndex = assistants.length - 1;
        while (lastIndex >= 0 && !extractText(assistants[lastIndex].el).trim()) lastIndex -= 1;
        if (lastIndex < 0) return;
        const last = assistants[lastIndex];
        const text = extractText(last.el);
        let state = seen.get(last.el);
        if (!state || state.text !== text) { state = { text, since: now }; seen.set(last.el, state); }
        const stableFor = now - state.since;

        const blocks = this.callBlocks(last).filter((b) => b.calls.length);
        const calls = blocks.flatMap((b) => b.calls);
        // Only a ```lumen request ends the reply in a tool call. JSON shown to the user (even with "mcp_call")
        // is an ordinary reply and finishes the task through onDone below.
        const trailing = calls.length ? this.trailingText(last, blocks[0].block) : '';
        const request = calls.length > 0 && WMB.protocol.isRequestBlock(blocks[0].language, blocks[0].exact, trailing);
        if (request) {
          const readsOnly = calls.every((call) => READ_ONLY_TOOLS.has(call.name));
          const ready = baseline || (!streaming && stableFor >= (readsOnly ? 250 : STABLE_MS));
          if (!ready) return;
          calls.forEach((call, n) => {
            const id = this.operationFor(last, lastIndex, n, call);
            if (fired.has(id)) return;
            fired.add(id);
            // One call per message: only the first one runs; history (baseline) is only remembered.
            if (!baseline && n === 0) {
              this.pendingReply = false;
              say(WMB.t?.('ad.cg.detected') ?? 'call detected, running…');
              callback({ id, call, element: wrap(last.el), messageId: last.messageId, index: n, extra: calls.length - 1, trailing, exact: blocks[0].exact, language: blocks[0].language, request, chat: conv });
            }
          });
          return;
        }

        // Finished response WITHOUT a protocol request.
        if (!baseline && !streaming && onDone && stableFor >= STABLE_MS) {
          const key = `${conv}:${last.messageId ?? lastIndex}:${text.length}`;
          if (key !== lastDone) { lastDone = key; this.pendingReply = false; onDone({ text, element: wrap(last.el) }); }
        }
      };
      this.rescan = () => { lastDone = ''; scan(); };

      const schedule = (delay = 400) => {
        if (scheduled) return;
        scheduled = true;
        WMB.sleep(delay).then(() => { scheduled = false; if (alive) scan(); });
      };
      const unwatch = this.watch(() => schedule());
      const wake = () => { if (!document.hidden) this.rescan(); };
      document.addEventListener('visibilitychange', wake);
      window.addEventListener('focus', wake);

      // Safety net for hidden tabs: one cheap pass over the latest message only.
      (async () => {
        while (alive) {
          await WMB.sleep(POLL_MS);
          if (!WMB.extensionAlive()) alive = false;
          if (!alive) break;
          scan();
        }
      })();

      return () => {
        alive = false;
        unwatch();
        document.removeEventListener('visibilitychange', wake);
        window.removeEventListener('focus', wake);
      };
    }
  }

  WMB.registerAdapter(new ChatGPTAdapter());
})();
