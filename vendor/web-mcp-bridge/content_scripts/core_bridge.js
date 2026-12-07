/**
 * core_bridge.js — Controlador principal en cada pestaña de chat.
 *
 * Flujo:
 *   1. Detecta la plataforma (adaptador) y consulta al background los MCP activos.
 *   2. Muestra el widget flotante para inyectar las instrucciones y elegir el permiso de cada MCP.
 *   3. Observa las respuestas de la IA; al detectar un `mcp_call` nuevo:
 *        permiso del MCP (allow / ask / deny) → ejecutar vía background → entregar el resultado COMPLETO al chat
 *        (texto en línea; imágenes, audio y textos largos como archivos adjuntos) → comprobar que el chat lo aceptó.
 *   4. Mantiene a la IA al tanto: una línea de recordatorio en cada mensaje y reenvío periódico de las instrucciones.
 *
 * Robustez con la pestaña en segundo plano: ningún paso depende de setTimeout/setInterval de la página
 * (se usa WMB.sleep, que cuenta el service worker), hay un latido que refresca el estado y un vigilante que
 * impide que una llamada atascada bloquee la cola.
 */
(() => {
  'use strict';
  const WMB = globalThis.WMB;
  if (!WMB || WMB.started) return;
  const adapter = WMB.findAdapter(location.hostname);
  if (!adapter) return;
  WMB.started = true;

  const INJECT_KEY = 'wmb:injected-signature';
  const TURNS_KEY = 'wmb:turns-since-full';
  const HEARTBEAT_MS = 10_000;
  const TOOL_TIMEOUT_MS = 150_000;
  const DELIVER_TIMEOUT_MS = 120_000;
  // La IA dice que no tiene acceso a nada local: señal de que perdió el contexto de las instrucciones.
  const DENIAL = /нет (?:доступа|инструментов)|не могу (?:напрямую )?(?:прочитать|изменить|открыть|получить доступ)|no tengo acceso|no puedo acceder|no tengo (la )?capacidad de (acceder|ejecutar|controlar)|no puedo (ejecutar|controlar|ver tu|abrir)|no dispongo de (acceso|herramientas)|no tengo herramientas|i (don'?t|do not) have (access|tools)|i (can'?t|cannot|am unable to) (access|control|run|execute|see your)/i;

  const slugKey = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const guarded = (promise, ms, message) => Promise.race([promise, WMB.sleep(ms).then(() => { throw Object.assign(new Error(message), { waitTimeout: true }); })]);

  const state = { servers: [], tools: [], toolsSig: null, settings: { autoSend: true, maxResultChars: 12000 }, forceFull: false, projectRoot: null, projectInstructions: { text: '', updatedAt: null, hasInstructions: false } };
  let queue = Promise.resolve();
  let lastRefreshError = '';
  let scrollFollow = null;
  let scrollFollowStateKey = null;

  // Best-effort: un Web Lock abierto reduce que el navegador «congele» la pestaña en segundo plano.
  try { navigator.locks?.request('wmb-alive', () => new Promise(() => {})).catch(() => {}); } catch { /* noop */ }

  /** Mensajería segura: si la extensión se recarga, el contexto queda invalidado. */
  async function send(message) {
    try {
      return await chrome.runtime.sendMessage({ conversation: currentConversation(), ...message });
    } catch (err) {
      // transport: the worker may have received the message and died before answering (outcome unknown to the page).
      return { ok: false, transport: true, error: /context invalidated/i.test(err.message) ? WMB.t('cb.ctxInvalid') : err.message };
    }
  }

  const widget = new WMB.Widget({
    onInject: () => injectInstructions(),
    onShowSavedResults: async () => {
      const response=await send({type:'PENDING_RESULTS'});
      const current=currentConversation(),chat=location.origin+location.pathname;
      if(response.ok)widget.update({savedResults:response.entries.filter(e=>e.context?.conversation?resolveLocal(e.context.conversation)===current:e.context?.chat===chat)});
      else widget.log('err',response.error??'Не удалось прочитать очередь');
    },
    onChooseWorkspace: async () => {
      epoch += 1; callSeq += 1; recentCalls.clear();
      widget.cancelApprovals?.(currentConversation()); widget.update({ bridgeBusy: 'workspace' });
      const result = await send({ type: 'CHOOSE_WORKSPACE' });
      widget.update({ bridgeBusy: null });
      if (!result?.ok) widget.log('err', result?.error ?? 'Не удалось выбрать папку');
      state.forceFull = true; await refresh();
    },
    onRefresh: () => { adapter.rescan(); return refresh(true); },
    onToggleBridge: async (value) => {
      await send({ type: 'UPDATE_SETTINGS', settings: { bridgeEnabled: value } });
      await refresh();
    },
    /** v1.7.0 · Botón GLOBAL: 'start' | 'stop' | 'restart' actúan sobre el PROCESO del puente (no solo sobre el interruptor). */
    onBridgeAction: async (action) => {
      if (action !== 'start') { epoch += 1; callSeq += 1; }
      const known = ['start', 'stop', 'restart'].includes(action) ? action : 'other';
      widget.update({ bridgeBusy: action });
      widget.log('ok', WMB.t(`cb.doing.${known}`));
      const res = await send({ type: 'BRIDGE_GLOBAL', action });
      widget.update({ bridgeBusy: null });
      if (res?.ok) widget.log('ok', WMB.t(`cb.done.${known}`));
      else widget.log('err', res?.error ?? WMB.t('cb.actFail'));
      await refresh();
    },
    /** v1.7.0 · Tiempo de respuesta configurable (ms) antes de entregar cada resultado a la IA. */
    onSetDelay: async (ms) => {
      await send({ type: 'UPDATE_SETTINGS', settings: { responseDelayMs: ms } });
      await refresh();
    },
    /** v1.7.0 · Vuelve a analizar el último mensaje de la IA (pestaña lenta que no tomó la respuesta). */
    onRescan: () => { adapter.forceRescan(); widget.log('ok', WMB.t('cb.rescanning')); },
    /** v1.8 · Idioma y tema desde el panel flotante (se guardan en los ajustes y se reflejan también en el popup). */
    onSetLang: async (value) => {
      WMB.i18n.setLang(value);
      widget.update({ language: value });
      await send({ type: 'UPDATE_SETTINGS', settings: { language: value, languageChosen: true } });
      await refresh();
    },
    onSetTheme: async (value) => {
      widget.update({ theme: value });
      await send({ type: 'UPDATE_SETTINGS', settings: { theme: value } });
      await refresh();
    },
    onToggleFollow: () => scrollFollow?.toggle(),
    onSaveProjectInstructions: async (text) => {
      const response = await send({ type: 'PROJECT_INSTRUCTIONS_SET', text });
      if (response?.ok) {
        state.projectRoot = response.workspaceRoot ?? state.projectRoot;
        state.projectInstructions = response.projectInstructions ?? { text: '', updatedAt: null, hasInstructions: false };
        widget.update({ projectInstructions: state.projectInstructions });
      }
      return response ?? { ok: false, error: 'Не удалось сохранить инструкции проекта.' };
    },
    /** Queue of this chat (QUEUE_* of the worker; the worker owns the state and sends CONVERSATION_CHANGED). */
    onQueue: async (type, payload = {}) => {
      const response = await send({ type, conversation: currentConversation(), ...payload });
      if (!response?.ok) widget.log('err', response?.error ?? 'Очередь не изменилась');
      else if (response.conversation) showConversation(response.conversation);
      void pumpQueue();
    },
    onSessions: () => loadConversationState(),
    onSessionRead: (sessionId, from) => send({ type: 'SESSION_READ', conversation: currentConversation(), sessionId, from: from ?? undefined, maxChars: 16000 }),
    onSessionAction: async (type, sessionId) => {
      const response = await send({ type, conversation: currentConversation(), sessionId });
      void loadConversationState();
      if (!response?.ok) return { notice: response?.error ?? 'Действие с сессией не выполнено' };
      if (response.closed === false) return { notice: response.error ?? 'Сессия не закрылась' };
      if (response.interrupted === false) return { notice: 'Команда не прервана: ' + (response.reason ?? 'причина не сообщена') };
      return { notice: null };
    },
    onSetSessionPermission: async (key, value) => {
      await send({ type: 'UPDATE_SETTINGS', settings: { [key]: value } });
      await refresh();
    },
    /** `id` = un MCP; `null` = todos los MCP a la vez. */
    onSetPermission: async (id, permission) => {
      await send(id ? { type: 'SET_PERMISSION', id, permission } : { type: 'SET_ALL_PERMISSIONS', permission });
      await refresh();
    },
  });

  if (WMB.ScrollFollow) {
    scrollFollow = new WMB.ScrollFollow(adapter, { onChange: scrollState => {
      const key = [Boolean(scrollState.available), Boolean(scrollState.following), Boolean(scrollState.atBottom)].join(':');
      if (key === scrollFollowStateKey) return;
      scrollFollowStateKey = key;
      widget.update({ scrollFollow: scrollState });
    } });
  }

  /** Queue and task state of this chat, from the worker's Conversation Context. */
  function showConversation(c) {
    if (!c || c.id !== currentConversation()) return;
    widget.update({ queue: c.queue, queuePaused: c.paused, pauseReason: c.pauseReason, task: c.task });
  }
  let conversationLoad = null;
  /** Conversation, queue, sessions and policy of the current chat (snapshot; events keep it current). */
  async function loadConversationState() {
    if (conversationLoad) return conversationLoad;
    const asked = currentConversation();
    conversationLoad = (async () => {
      const [snap, policy] = await Promise.all([send({ type: 'LUMEN_SNAPSHOT', conversation: asked }), state.settings.bridgeEnabled ? send({ type: 'SESSION_POLICY' }) : null]);
      if (asked !== currentConversation()) return;
      if (snap?.ok) { showConversation(snap.conversation); widget.update({ sessions: snap.sessions ?? [] }); }
      // A task left "running" by a closed or reloaded page ends here when nothing is generating; the worker keeps it
      // running if operations or deliveries of this chat are still open.
      if (snap?.conversation?.task?.state === 'running' && !adapter.isStreaming() && !adapter.pendingReply) {
        const idle = await send({ type: 'CONVERSATION_TASK', conversation: asked, state: 'idle' });
        if (idle?.conversation) showConversation(idle.conversation);
      }
      if (policy?.ok) widget.update({ sessionPolicy: { terminal: policy.terminal, ssh: policy.ssh, profiles: policy.profiles ?? [] } });
    })().finally(() => { conversationLoad = null; });
    return conversationLoad;
  }

  // Los adaptadores pueden escribir mensajes de depuración en el panel flotante (p. ej. ChatGPT).
  adapter.debug = (kind, message) => widget.log(kind, message);

  // ───────────── Conversation Context ─────────────
  // Saved chat: `c_<ChatGPT id>`. A new chat lives in a temporary `t_<random>` context (per tab) until ChatGPT gives
  // it an id; then the temporary context is renamed once. Two tabs of one chat share `c_<id>`.
  const TMP_KEY = 'lumen:tmp-conversation';
  let conversation = null, tempUsed = false, tempSent = null;
  const normText = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
  /** Remembers what this page sent while the chat was still temporary (to recognise it under its new id). */
  function noteTempSend(text) {
    tempUsed = true;
    if (!currentConversation().startsWith('t_')) return;
    if (!tempSent) tempSent = { first: normText(text).slice(0, 200), count: 0, at: Date.now() };
    tempSent.count += 1;
  }
  /**
   * The new id belongs to this new chat only if the transcript under it is exactly what was sent here: the same
   * first request and no older messages. Opening an existing chat never inherits the temporary project or queue.
   */
  function isSameNewChat() {
    if (!tempUsed || !tempSent || Date.now() - tempSent.at > 30 * 60_000) return false;
    const requests = (adapter.messages?.() ?? []).filter((m) => m.role === 'user' && WMB.protocol.classifyUser(adapter.extractText(m.el))?.kind !== 'result');
    if (!requests.length || requests.length > tempSent.count) return false;
    const first = adapter.userContent?.(requests[0]) ?? requests[0].el;
    return normText(adapter.extractText(first)).startsWith(tempSent.first);
  }
  function currentConversation() {
    const id = adapter.conversationId?.();
    if (id) return 'c_' + String(id).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 100);
    let temp = null;
    try { temp = sessionStorage.getItem(TMP_KEY); } catch { /* storage blocked */ }
    if (!temp) { temp = 't_' + crypto.randomUUID().replace(/-/g, '').slice(0, 24); try { sessionStorage.setItem(TMP_KEY, temp); } catch { /* per page */ } }
    return temp;
  }
  /** Navigation between chats: nothing (activity, errors, approvals, queue) carries over to the next chat. */
  async function checkConversation() {
    const next = currentConversation();
    if (next === conversation) return;
    const previous = conversation;
    conversation = next;
    if (previous?.startsWith('t_') && next.startsWith('c_')) {
      try { sessionStorage.removeItem(TMP_KEY); } catch { /* noop */ }
      if (isSameNewChat()) {
        renamed.set(previous, next);
        for (const approval of widget.approvals ?? []) if (approval.call.conversation === previous) approval.call.conversation = next;
        for (const op of operations.values()) if (op.conversation === previous) op.conversation = next;
        await chrome.runtime.sendMessage({ type: 'CONVERSATION_RENAME', from: previous, to: next, chat: location.origin + location.pathname }).catch(() => {});
      }
    }
    tempUsed = false; tempSent = null;
    state.tools = []; state.projectRoot = null; state.projectInstructions = { text: '', updatedAt: null, hasInstructions: false }; WMB.tools = WMB.catalog ? WMB.catalog.metaTools : [];
    const bridge = widget.model.bridge ? { ...widget.model.bridge, workspaceRoot: null, activeJob: null } : null;
    widget.error = ''; widget.setActivity?.(null);
    widget.update({ conversation: next, bridge, toolCount: 0, savedResults: null, pendingResults: 0, queue: [], queuePaused: false, pauseReason: null, task: null, sessions: [], operations: [], activeOperation: null, projectInstructions: state.projectInstructions });
    scrollFollow?.reconcile();
    showOperations();
    listedChat = null; state.toolsSig = null;
    void refresh().then(loadChatOperations).then(loadConversationState).then(pumpQueue).catch(() => {});
  }

  /** Temporary ids renamed in this page; work started under the old id belongs to the renamed chat. */
  const renamed = new Map();
  const resolveLocal = (id) => renamed.get(id) ?? id;
  /** Messages of work that belongs to another chat never reach this chat's panel. */
  function uiFor(conv) {
    const here = () => !conv || resolveLocal(conv) === currentConversation();
    return { log: (kind, message) => { if (here()) widget.log(kind, message); }, setActivity: (name) => { if (here()) widget.setActivity?.(name); } };
  }

  // ───────────── Operation Store mirror (the store itself lives in the extension worker) ─────────────
  const pageId = crypto.randomUUID().replace(/-/g, '');
  const operations = new Map();
  const ACTIVE_OPS = new Set(['detected', 'approval', 'running']);
  function mirror(op) {
    if (!op?.id) return;
    const known = operations.get(op.id);
    if (known && known.updatedAt > op.updatedAt) return;
    operations.set(op.id, op);
    workLog?.update();
    showOperations();
  }
  function showOperations() {
    const current = currentConversation();
    const recent = [...operations.values()].filter((o) => resolveLocal(o.conversation) === current).sort((a, b) => a.createdAt - b.createdAt).slice(-40);
    widget.update({ operations: recent, activeOperation: recent.findLast?.((o) => ACTIVE_OPS.has(o.state)) ?? null });
  }
  async function requestOperations(ids) {
    const response = await send({ type: 'OPERATION_LIST', ids, pageId });
    for (const op of response?.operations ?? []) mirror(op);
  }
  async function updateOp(id, patch) {
    const response = await send({ type: 'OPERATION_UPDATE', id, patch });
    if (response?.op) mirror(response.op);
    return response;
  }
  const workLog = WMB.WorkLog && typeof adapter.watch === 'function'
    ? new WMB.WorkLog({ adapter, operations, request: (ids) => { void requestOperations(ids); }, approve: (id, value) => widget.resolveApproval?.(id, value) })
    : null;
  widget.inlineApprovals = Boolean(workLog);
  conversation = currentConversation();
  widget.update({ conversation });
  if (typeof adapter.watch === 'function') adapter.watch(() => { void checkConversation(); });

  function injectionStatus() {
    if (WMB.hasAgentContext(state.tools)) return 'ok';
    return sessionStorage.getItem(INJECT_KEY) ? 'stale' : 'none';
  }

  async function refresh(announce = false) {
    // Tools first: it connects the host, so the state snapshot already carries the project used in delivery context.
    const asked = currentConversation();
    const active = await send({ type: 'GET_ACTIVE_TOOLS', conversation: asked, since: state.toolsSig });
    const snapshot = await send({ type: 'GET_STATE', conversation: asked });
    if (asked !== currentConversation()) return;
    if (!snapshot?.ok || !active?.ok) {
      const error = snapshot?.error || active?.error || WMB.t('cb.noContact');
      if (error !== lastRefreshError) widget.log('err', error); // el latido no repite el mismo error
      lastRefreshError = error;
      return;
    }
    lastRefreshError = '';
    if (state.settings.bridgeEnabled && snapshot.settings.bridgeEnabled === false) {
      epoch += 1; callSeq += 1; widget.cancelApprovals?.(); widget.setActivity?.(null);
    }
    state.settings = snapshot.settings;
    state.projectRoot = snapshot.bridge?.workspaceRoot ?? null;
    state.projectInstructions = snapshot.projectInstructions ?? { text: '', updatedAt: null, hasInstructions: false };
    scrollFollow?.reconcile();
    WMB.i18n?.setLang(state.settings.language); // idioma elegido: también cambia lo que recibe la IA
    state.servers = snapshot.servers.filter((s) => s.enabled && s.url);
    WMB.catalog?.configure(state.settings);
    if (!active.unchanged) { // v1.7.2: si nada cambió, el service worker no reenvía cientos de herramientas (ahorra copiar MB cada 10 s)
      state.tools = active.tools ?? [];
      state.toolsSig = active.sig ?? null;
    }
    // El parser tolerante usa los schemas (incluida la herramienta local wmb.list_tools).
    WMB.tools = WMB.catalog ? state.tools.concat(WMB.catalog.metaTools) : state.tools;
    adapter.configure({ focusFallback: false });
    widget.update({
      adapterName: adapter.name,
      servers: state.servers,
      toolCount: state.tools.length,
      bridgeEnabled: state.settings.bridgeEnabled,
      bridge: snapshot.bridge ?? null,
      projectInstructions: state.projectInstructions,
      pendingResults:snapshot.pendingResults??0,
      responseDelayMs: state.settings.responseDelayMs ?? 1500,
      settings: { terminalPermission: state.settings.terminalPermission ?? 'ask', sshPermission: state.settings.sshPermission ?? 'ask' },
      language: state.settings.language ?? 'en',
      theme: state.settings.theme ?? 'dark',
      injection: injectionStatus(),
    });
    if (announce) widget.log('ok', WMB.t('cb.updated', { n: state.tools.length }));
  }

  const resetTurns = () => sessionStorage.setItem(TURNS_KEY, '0');

  async function injectInstructions() {
    await refresh();
    if (!state.settings.bridgeEnabled) {
      widget.log('err', WMB.t('cb.bridgeDisabled'));
      return;
    }
    if (!state.tools.length) {
      widget.log('err', WMB.t('cb.noTools'));
      return;
    }
    const result = await adapter.injectSystemPrompt(state.tools);
    if (result.ok) {
      sessionStorage.setItem(INJECT_KEY, WMB.toolsSignature(state.tools));
      resetTurns();
      state.forceFull = false;
      widget.update({ injection: 'ok' });
      widget.log('ok', WMB.t('cb.injected'));
    } else {
      widget.log('err', result.error);
    }
  }

  /**
   * Entrega el resultado al chat SIN omitir nada: el texto va en línea y las imágenes/audio/blobs
   * (y los textos muy largos) como archivos adjuntos. Si el chat no admite el adjunto, se descarga.
   * Termina con una línea de recordatorio para que la IA no olvide sus herramientas y siga con la tarea.
   */
  // v1.7.0 · Ritmo de respuesta configurable (panel flotante): con preguntas cortas el puente contestaba tan rápido que
  // saturaba a la IA («Too many requests»). Espera `responseDelayMs` y garantiza una separación mínima entre entregas.
  const MIN_GAP_MS = 200;
  let lastDeliveredAt = 0;
  async function paceDelivery() {
    const wanted = Math.min(60_000, Math.max(0, Number(state.settings.responseDelayMs) || 0));
    const gap = Math.max(0, MIN_GAP_MS - (Date.now() - lastDeliveredAt));
    const wait = Math.max(wanted, gap);
    if (wait < 400) return;
    if (wanted >= 800) widget.log('ok', WMB.t('cb.waiting', { s: (wait / 1000).toFixed(1) }));
    await WMB.sleep(wait);
  }

  const deliveryContext = () => {
    const legacyUsers=Array.from(document.querySelectorAll('[data-message-author-role="user"],[data-turn="user"]'));
    const users=legacyUsers.length?legacyUsers:Array.from(document.querySelectorAll('[data-accepted-prompt-id] [data-user-message-bubble]'));
    const last=users.at(-1), content=last?.querySelector('.whitespace-pre-wrap,.markdown') ?? last;
    return {chat:location.origin+location.pathname,workspace:widget.model.bridge?.workspaceRoot??null,turn:WMB.hash(content?.textContent??''),conversation:currentConversation()};
  };
  const sameDeliveryContext = context => {
    const current = deliveryContext();
    if (context?.conversation && resolveLocal(context.conversation) !== current.conversation) return false;
    return context?.chat === current.chat && (context?.workspace ?? null) === (current.workspace ?? null) && context?.turn === current.turn;
  };
  const deliverySeen = id => WMB.deliveryReceipt(id);
  async function reconcileOutbox() {
    const response=await send({type:'PENDING_RESULTS'});
    if(!response?.ok)return;
    const chat=deliveryContext().chat;
    for(const entry of response.entries??[]){
      // Receipt proves delivery even after the project or user turn has changed.
      if(entry.context.chat===chat && deliverySeen(entry.id)){
        await send({type:'ACK_RESULT',id:entry.id});widget.clearDeliveryError?.();
      }
    }
  }
  /**
   * A result Lumen itself wrote into the composer whose submit was not taken (the chat was still finishing the turn,
   * the button was not ready…) stays there and blocks every later delivery and queued message as a «busy field».
   * Only text that starts with Lumen's own result header and carries the delivery marker of a pending result of
   * this chat is submitted; any other text is the user's draft and is never touched.
   */
  const OWN_TRANSPORT = /^\s*\[MCP_RESULT [^\]\n]*\]\s*\[GPT_AGENT_DELIVERY:([A-Za-z0-9_.:-]+)\]/;
  let flushingTransport = false;
  async function flushOwnTransport(entries = null, expectedId = null) {
    if (flushingTransport || injecting || !state.settings.bridgeEnabled || state.settings.autoSend === false) return false;
    const composer = adapter.getComposer();
    const original = composer ? WMB.dom.getText(composer) : '';
    const id = original.match(OWN_TRANSPORT)?.[1];
    if (!id || (expectedId && expectedId !== id) || composer.hasAttribute?.('data-lumen-transport') || adapter.isStreaming()) return false;
    flushingTransport = true;
    try {
      const list = entries ?? (await send({ type: 'PENDING_RESULTS' }))?.entries ?? [];
      const chat = deliveryContext().chat;
      const entry = list.find(entry => entry.id === id && entry.context?.chat === chat);
      if (!entry) return false;
      const received = () => deliveryContext().chat === chat && deliverySeen(id);
      if (!received()) {
        const stillOwn = () => {
          const current = adapter.getComposer();
          return state.settings.bridgeEnabled && state.settings.autoSend !== false && !adapter.isStreaming() &&
            sameDeliveryContext(entry.context) && current && WMB.dom.getText(current) === original && !received();
        };
        if (!stillOwn()) return false;
        const submitted = await adapter.submit(4000, stillOwn);
        if (!received() && (!submitted || !(await WMB.waitFor(received, { timeout: 8000, interval: 200 })))) return false;
      }
      await send({ type: 'ACK_RESULT', id });
      widget.clearDeliveryError?.();
      adapter.awaitingSince = Date.now();
      return true;
    } finally { flushingTransport = false; }
  }
  const OWN_RETRY_MS = [1500, 4000, 8000, 15000];
  async function retryOwnTransport(ui, error, id) {
    for (const wait of OWN_RETRY_MS) {
      await WMB.sleep(wait);
      if (await flushOwnTransport(null, id)) { ui.setActivity?.(null); ui.log('ok', WMB.t('cb.sentTo', { name: adapter.name })); return true; }
      const composer = adapter.getComposer();
      if (!composer || WMB.dom.getText(composer).match(OWN_TRANSPORT)?.[1] !== id) { ui.setActivity?.(null); return false; } // sent or replaced meanwhile
    }
    ui.setActivity?.(null); ui.log('err', error ?? WMB.t('ad.sendFail'));
    return false;
  }
  let drainingOutbox = false;
  async function drainOutbox() {
    if (drainingOutbox || !state.settings.bridgeEnabled) return;
    drainingOutbox = true;
    try {
      const response = await send({ type: 'PENDING_RESULTS' });
      if (await flushOwnTransport(response?.entries ?? [])) return;
      for (const entry of response.entries ?? []) {
        const current=deliveryContext();
        if (current.chat!==entry.context.chat) continue;
        if (deliverySeen(entry.id)) { await send({type:'ACK_RESULT',id:entry.id}); widget.clearDeliveryError?.(); continue; }
        if (current.workspace!==entry.context.workspace) continue;
        if (!sameDeliveryContext(entry.context)) continue;
        if (entry.state !== 'ready') { widget.log('err', 'Доставка результата не подтверждена. Он сохранён и не отправляется повторно автоматически.'); continue; }
        const composer = adapter.getComposer();
        if (!composer || WMB.dom.getText(composer).trim() || adapter.isStreaming()) break;
        const { srv, call, result } = entry.payload;
        const sent = await deliver(srv, call, result, entry);
        if (!sent.ok) break;
      }
    } finally { drainingOutbox = false; }
  }
  async function deliver(srv, call, { status, text, raw, note, originContext }, pending = null, operationId = null) {
    const ui = uiFor((pending?.context ?? originContext)?.conversation);
    const { autoSend, maxResultChars, reminder } = state.settings;
    const entry = pending ?? {id:operationId??crypto.randomUUID(),context:originContext??deliveryContext(),payload:{srv:{slug:srv.slug},call,result:{status,text,raw,note}}};
    if (!pending) {
      const queued = await send({type:'QUEUE_RESULT',entry});
      if (!queued.ok) throw Error(queued.error ?? 'Не удалось сохранить результат');
    }
    const composer = adapter.getComposer();
    if (!sameDeliveryContext(entry.context) || !composer || WMB.dom.getText(composer).trim() || adapter.isStreaming()) {
      ui.log('err', 'Результат сохранён. Доставка ожидает свободного поля ввода и завершения ответа ChatGPT.');
      return {ok:false,deferred:true,message:''};
    }
    const claimed=await send({type:'CLAIM_RESULT',id:entry.id});
    if(!claimed.ok)return {ok:false,deferred:true,message:''};
    // The chat is re-checked after every wait: nothing (text or files) is ever put into another chat's composer.
    const stillHere = () => sameDeliveryContext(entry.context);
    const release = async () => { await send({type:'RESULT_STATE',id:entry.id,state:'ready'}); ui.log('err','Чат сменился до отправки результата. Результат сохранён и будет доставлен в свой чат.'); return {ok:false,deferred:true,message:''}; };
    await paceDelivery();
    if (!stillHere()) return release();
    const plan = WMB.planResult(raw ?? { content: [{ type: 'text', text }] }, { server: srv.slug, name: call.name, status, maxChars: maxResultChars });

    let attached = true;
    if (plan.files.length) {
      ui.log('ok', WMB.t('cb.attaching', { n: plan.files.length }));
      attached = await adapter.attachFiles(plan.files, { isCurrent: stillHere });
      if (!stillHere()) return release();
      if (!attached) {
        for (const file of plan.files.filter((f) => !f.overflow)) {
          try { WMB.dom.download(WMB.dom.fileFrom(file)); } catch { /* noop */ }
        }
        ui.log('err', WMB.t('cb.attachFail'));
      }
    }
    const tail = reminder !== false && state.tools.length ? `\n${WMB.reminderLine(state.tools, 'result')}` : '';
    const body=plan.build(attached).replace('\n', `\n[GPT_AGENT_DELIVERY:${entry.id}]\n`);
    const message = `${body}${note ? `\n${note}` : ''}${tail}`;
    await send({type:'RESULT_STATE',id:entry.id,state:'sending'});
    const sent = await adapter.sendToolResult(message, { autoSend, deliveryId:entry.id, isCurrent:()=>sameDeliveryContext(entry.context), settleMs: attached && plan.files.length ? 1500 : 0 });
    if (sent.ok && autoSend) { await send({type:'ACK_RESULT',id:entry.id}); widget.clearDeliveryError?.(); }
    else await send({type:'RESULT_STATE',id:entry.id,state:sent.deferred?'ready':'unknown'});
    lastDeliveredAt = Date.now();
    if(sent.unconfirmed)ui.setActivity('Проверяю подтверждение доставки');
    else if(!sent.ok && !sent.deferred && autoSend && (() => { const box = adapter.getComposer(); return Boolean(box && OWN_TRANSPORT.test(WMB.dom.getText(box))); })()){
      // ChatGPT did not take the submit yet (it is still finishing the turn): the result is ours and stays in the
      // composer, so it is re-submitted shortly instead of waiting for the heartbeat; an error shows only if that fails.
      ui.setActivity('Чат ещё не принял отправку — повторяю');
      void retryOwnTransport(ui, sent.error, entry.id);
      return { ok: false, message, deferred: true };
    }
    else ui.log(sent.ok ? 'ok' : 'err', sent.ok ? WMB.t('cb.sentTo', { name: adapter.name }) : sent.error);
    return { ok: sent.ok, message, unconfirmed:sent.unconfirmed, deferred:sent.deferred };
  }

  /** Busca el MCP y la herramienta de una llamada; si el estado local pudiera estar viejo, lo refresca una vez. */
  async function resolveCall(call) {
    const find = () => {
      const wanted = slugKey(call.server);
      const srv = call.server
        ? state.servers.find((s) => s.slug === call.server || slugKey(s.slug) === wanted || slugKey(s.name) === wanted)
        : (state.servers.length === 1 ? state.servers[0] : null);
      return { srv, tool: srv ? state.tools.find((t) => t.name === call.name && t.server === srv.slug) : null };
    };
    let found = find();
    if (!found.srv || (!found.tool && found.srv.permission !== 'deny')) {
      await refresh();
      found = find();
    }
    return found;
  }

  // ------------- Llamadas repetidas: la IA vuelve a pedir EXACTAMENTE lo mismo -------------
  // Nunca se ignoran en silencio: se ejecutan de nuevo (el dato puede haber cambiado) y se avisa a la IA en el resultado.
  // Si repite la misma llamada demasiadas veces seguidas se le reenvia el ultimo resultado en vez de ejecutarla otra vez.
  // v1.7.1 · ANTI-COLA: cada llamada detectada recibe un numero; si llega otra (de la IA) o el usuario envia algo, las anteriores\n  // que aun esperan en la cola o se estan ejecutando quedan OBSOLETAS: no se ejecutan y su resultado no se entrega (era el eco).
  let callSeq = 0;
  const REPEAT_WINDOW_MS = 15 * 60 * 1000;
  const recentCalls = new Map(); // clave de llamada -> { count, at, result }

  /**
   * Recognizing a call is not permission to run it. A call runs only when it is the request the protocol asks for:
   * inside a conversation that carries the Lumen Link context (or already received results), and as the last block
   * of the message. JSON followed by an explanation is an example for the user and stays an ordinary message.
   */
  function authorize(detected) {
    if (!detected.request) return 'example';
    const session = adapter.messages?.().some((m) => m.role === 'user' && WMB.protocol.classifyUser(adapter.extractText(m.el)));
    return session === false ? 'no-session' : null;
  }

  /** Procesa una llamada MCP detectada en la respuesta de la IA. */
  async function handleCall(detected) {
    if (detected.malformed) return handleMalformed(detected);
    badStreak = 0;
    const { call } = detected;
    const conv = detected.conversation ?? currentConversation();
    const ui = uiFor(conv);
    await reconcileOutbox();
    const startedContext = detected.context ?? deliveryContext();
    if (/[<>]/.test(String(call.server ?? '') + String(call.name ?? ''))) return;
    if (!state.settings.bridgeEnabled) return; // bridge apagado: se ignoran las llamadas
    const refusal = authorize(detected);
    if (refusal) {
      workLog?.refuse(detected.id);
      ui.log('ok', refusal === 'example' ? 'JSON с mcp_call выглядит как пример в тексте и не выполняется.' : 'В этом чате нет контекста Lumen Link: JSON не выполняется.');
      return;
    }
    const obsolete = () => detected.seq !== undefined && detected.seq !== callSeq;
    if (obsolete()) { ui.log('err', WMB.t('cb.log.obsolete', { name: call.name })); return; }
    const meta = Boolean(WMB.catalog?.isMeta(call, state.tools, state.servers)); // v1.7.2: catálogo paginado (local)
    const { srv, tool } = meta ? { srv: { slug: WMB.catalog.SERVER, permission: 'allow' }, tool: true } : await resolveCall(call);

    // Llamada que no corresponde a ningún MCP activo (p. ej. la IA explicando el formato): se ignora.
    if (!srv) {
      workLog?.refuse(detected.id);
      ui.log('err', WMB.t('cb.log.ignoredSrv', { server: call.server ?? '?' }));
      return;
    }

    // Core-level identity: a known operation never runs again (reload, remount, another tab, regenerated DOM).
    const id = detected.id;
    const begun = await send({ type: 'OPERATION_BEGIN', conversation: conv, op: { id, conversation: conv, chat: startedContext.chat, workspace: startedContext.workspace, messageId: detected.messageId ?? null, index: detected.index ?? 0, server: srv.slug, name: call.name, args: call.arguments ?? {}, pageId } });
    if (!begun?.ok) { ui.log('err', begun?.error ?? 'Операция не зарегистрирована. Команда не запускается.'); return; }
    mirror(begun.op);
    if (!begun.created) return;
    if (meta) return handleMeta(detected);

    const repeatKey = WMB.hash(JSON.stringify([srv.slug, call.name, call.arguments ?? {}]) ?? '');
    const prev = recentCalls.get(repeatKey);
    const repeats = prev && Date.now() - prev.at < REPEAT_WINDOW_MS ? prev.count : 0;

    let result, entry = null;
    const session = /^(terminal|ssh)_/.test(call.name);
    const permission = srv.permission === 'deny' ? 'deny' : /^terminal_/.test(call.name) ? (state.settings.terminalPermission ?? 'ask') : /^ssh_/.test(call.name) ? (state.settings.sshPermission ?? 'ask') : srv.permission;
    if (permission === 'deny') {
      result = { status: 'rejected', text: WMB.t('cb.res.deny') };
      await updateOp(id, { state: 'rejected', outcome: 'rejected' });
      ui.log('err', WMB.t('cb.log.blocked', { srv: srv.slug, name: call.name }));
    } else if (!tool) {
      const available = WMB.catalog
        ? WMB.catalog.unknownToolHint(state.tools, srv.slug, call.name) // con cientos de herramientas no se vuelcan todos los nombres
        : state.tools.filter((t) => t.server === srv.slug).map((t) => t.name).join(', ');
      result = { status: 'error', text: WMB.t('cb.res.noTool', { name: call.name, srv: srv.slug, available: available || WMB.t('ct.none') }) };
      await updateOp(id, { state: 'error', outcome: 'error', error: 'Неизвестный инструмент' });
    } else {
      let approved = true;
      if (permission === 'ask') {
        await updateOp(id, { state: 'approval' });
        const answer = await widget.requestApproval({ server: srv.slug, name: call.name, arguments: call.arguments, operationId: id, conversation: conv });
        approved = Boolean(answer);
        if (answer === 'always' && !session) {
          await send({ type: 'SET_PERMISSION', id: srv.id, permission: 'allow' });
          await refresh();
        }
      } // 'allow': se ejecuta siempre, sin preguntar nunca

      if (obsolete() || !state.settings.bridgeEnabled || state.servers.find(s => s.id === srv.id)?.permission === 'deny') {
        await updateOp(id, { state: 'cancelled', error: 'Запрос устарел или Lumen Link остановлен до запуска' });
        return;
      }
      if (!approved) {
        result = { status: 'rejected', text: WMB.t('cb.res.rejected') };
        await updateOp(id, { state: 'rejected', outcome: 'rejected' });
        ui.log('err', WMB.t('cb.log.rejected', { srv: srv.slug, name: call.name }));
      } else {
        ui.setActivity(call.name);
        let response;
        try {
          response = await callWithRetry(srv, call, WMB.t('cb.res.slow'), id, startedContext);
          if (response?.conflict) ui.log('err', response.error);
        } catch (err) {
          // A thrown error (page timeout, worker restarted and closed the message port) means the page does not know
          // the outcome; the worker's operation store does.
          response = { ok: false, sent: true, error: err.message, waitTimeout: err.waitTimeout === true, outcomeUnknown: true };
        }
        ui.setActivity(null);
        if (response?.duplicate) return; // another page already owns this operation
        // The page stopped waiting, not the command. The worker stores the real result in the outbox under this
        // operation id; it is delivered from there (once) when it is ready. Never deliver a guessed error that
        // would occupy the same id and hide the real outcome.
        if (response?.waitTimeout || response?.outcomeUnknown || response?.transport) {
          const listed = await send({ type: 'OPERATION_LIST', ids: [id] }).catch(() => null);
          const op = listed?.operations?.[0];
          if (op && (op.state === 'running' || op.delivery === 'ready')) {
            ui.log('ok', op.state === 'running' ? `${WMB.toolTitle(call.name)}: команда ещё выполняется, итог придёт автоматически.` : `${WMB.toolTitle(call.name)}: итог сохранён расширением и будет доставлен.`);
            void drainOutbox();
            return;
          }
        }
        if (!response?.ok && response?.sent === false) await updateOp(id, { state: 'error', outcome: 'error', error: response.error ?? '' });
        entry = response?.entry ?? null;
        if (!response?.ok) result = { status: 'error', text: response?.error ?? WMB.t('common.unknownError') };
        else result = { status: response.result?.isError ? 'error' : 'ok', raw: response.result };
        if (result.status !== 'ok') ui.log('err', `${WMB.toolTitle(call.name)}: ${response?.error ?? 'ошибка'}`);
      }
    }
    if (tool && permission !== 'deny' && result.status !== 'rejected') {
      recentCalls.set(repeatKey, { count: repeats + 1, at: Date.now() });
      if (repeats > 0) result.note = WMB.t('cb.note.repeat', { n: repeats + 1 });
    }
    if (detected.rerun) result.note = WMB.t('cb.note.rerun');
    if (detected.extra > 0) result.note = WMB.t('cb.note.extra', { n: detected.extra });
    result.originContext=startedContext;
    if (obsolete()) {
      if (!entry) await send({type:'QUEUE_RESULT',entry:{id,context:startedContext,payload:{srv:{slug:srv.slug},call,result}}});
      ui.log('err','Результат предыдущего запроса сохранён отдельно.');
      return;
    }
    const delivered = await guarded(deliver(srv, call, result, entry, id), DELIVER_TIMEOUT_MS, WMB.t('cb.res.deliverTimeout'));
    await superviseDelivery({ detected, message: delivered.message, sentOk: delivered.ok, unconfirmed:delivered.unconfirmed, deferred:delivered.deferred });
  }

  /**
   * v1.7.2 · `wmb.list_tools`: la IA consulta el catálogo de herramientas por páginas (50 por página), por búsqueda o por detalle.
   * Se resuelve aquí, sin pasar por ningún MCP y sin pedir permiso (solo lectura). Se entrega y se vigila igual que cualquier resultado.
   */
  async function handleMeta(detected) {
    const { call } = detected;
    const obsolete = () => detected.seq !== undefined && detected.seq !== callSeq;
    const ui = uiFor(detected.conversation);
    const a = call.arguments ?? {};
    await updateOp(detected.id, { state: 'running' });
    const out = WMB.catalog.run(a, state.tools);
    const result = { status: out.ok ? 'ok' : 'error', text: out.text };
    await updateOp(detected.id, { state: out.ok ? 'done' : 'error', outcome: result.status, summary: out.text });
    if (detected.rerun) result.note = WMB.t('cb.note.rerun');
    if (detected.extra > 0) result.note = WMB.t('cb.note.extra', { n: detected.extra });
    if (obsolete()) { ui.log('err', WMB.t('cb.log.dropCatalog')); return; }
    const delivered = await guarded(deliver({ slug: WMB.catalog.SERVER }, call, result, null, detected.id), DELIVER_TIMEOUT_MS, WMB.t('cb.res.deliverTimeout'));
    await superviseDelivery({ detected, message: delivered.message, sentOk: delivered.ok, unconfirmed:delivered.unconfirmed, deferred:delivered.deferred });
  }

  // Observe delivery without replaying accepted results or local side effects.
  let epoch = 0; // sube cuando el usuario envía algo o llega otra llamada: la vigilancia anterior se cancela sola

  async function waitForReaction(ms, mine) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (mine !== epoch || !state.settings.bridgeEnabled) return 'cancelled';
      if (adapter.hasReacted()) return 'replied';
      await WMB.sleep(1000);
    }
    if (mine !== epoch) return 'cancelled';
    return adapter.hasReacted() ? 'replied' : 'timeout';
  }

  async function superviseDelivery({ message, sentOk, unconfirmed, deferred }) {
    if (!state.settings.autoSend || !message) return;
    const mine = ++epoch;
    if (!sentOk && (unconfirmed || deferred)) return;
    if (!sentOk) {
      widget.log('err', 'Не удалось передать результат в чат. Действие не запускается повторно. Проверьте поле ввода и продолжите чат после восстановления связи.');
      return;
    }
    // A slow model is not a failed local action. Never resubmit accepted results
    // or repeat a commit/job/write because ChatGPT is still thinking.
    if ((await waitForReaction(90000, mine)) === 'timeout') {
      widget.log('ok', 'Результат передан. Ожидается ответ ChatGPT.');
    }
  }
  // ------------- Formato invalido y reconexion (v1.3.0) -------------

  let badStreak = 0;
  const MAX_BAD_STREAK = 3;
  const CONN_ERR = /no est.{1,2} conectado|desconectado|not connected|disconnected/i;

  /** La IA envio un mcp_call ilegible: se le devuelve el motivo exacto para que lo corrija (maximo 3 avisos seguidos). */
  async function handleMalformed({ text }) {
    if (!state.settings.bridgeEnabled || !state.tools.length) return;
    badStreak += 1;
    if (badStreak > MAX_BAD_STREAK) {
      widget.log('err', WMB.t('cb.log.badFormat'));
      return;
    }
    widget.log('err', WMB.t('cb.log.badBlock', { n: badStreak, max: MAX_BAD_STREAK }));
    await paceDelivery();
    // v1.7.1: tras la espera se vuelve a mirar el chat. Si la IA seguia escribiendo (o el bloque ya se lee), NO se le avisa.
    const again = adapter.getLastText();
    if (adapter.isStreaming() || again !== text || WMB.extractMcpCalls(again).length) {
      badStreak = Math.max(0, badStreak - 1);
      widget.log('ok', WMB.t('cb.log.stillWriting'));
      return;
    }
    widget.log('err', WMB.t('cb.log.badStill'));
    const sent = await adapter.sendToolResult(WMB.formatCallError(text), { autoSend: state.settings.autoSend });
    if (!sent.ok) widget.log('err', sent.error);
  }

  async function waitConnected(srv, timeoutMs) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const snap = await send({ type: 'GET_STATE' });
      if (snap?.servers?.find((s) => s.id === srv.id)?.status === 'connected') return true;
      await WMB.sleep(2000);
    }
    return false;
  }

  /** Ejecuta la herramienta; si el servidor estaba caido ANTES de enviar, espera la reconexion y reintenta (sin duplicar nada). */
  async function callWithRetry(srv, call, timeoutMessage, operationId, context) {
    let response;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      response = await guarded(send({ type: 'CALL_TOOL', operationId, context, ...(context?.conversation ? { conversation: context.conversation } : {}), server: srv.slug, name: call.name, arguments: call.arguments }), TOOL_TIMEOUT_MS, timeoutMessage);
      if (response?.ok || response?.sent !== false || !CONN_ERR.test(response?.error ?? '') || attempt === 2) break;
      widget.log('err', WMB.t('cb.log.reconnect', { slug: srv.slug, n: attempt + 1 }));
      await send({ type: 'RECONNECT', id: srv.id });
      await waitConnected(srv, 40_000);
    }
    return response;
  }

  /** Nunca deja que un fallo o una llamada atascada bloquee las siguientes. */
  async function processCall(detected) {
    try {
      await handleCall(detected);
    } catch (err) {
      widget.log('err', WMB.t('cb.log.error', { msg: err.message }));
    }
  }

  // ───────────── Instrucciones, recordatorio y reenvío periódico ─────────────

  let injecting = false;

  /** ¿Ya están las instrucciones (con las herramientas actuales) en esta conversación? */
  const hasInstructions = () => WMB.hasAgentContext(state.tools);

  /**
   * Intercepta el envío del usuario (Enter o botón) y le añade, según el caso:
   *   · las instrucciones COMPLETAS (primer mensaje, cada N mensajes, o si la IA dijo que no tiene acceso);
   *   · o una línea de recordatorio (~45 tokens) para que la IA no olvide que tiene herramientas locales.
   * Solo actúa con eventos reales del usuario (isTrusted), nunca con los que genera la extensión.
   */
  /**
   * While the Lumen task of this chat is running, Enter puts the draft into this chat's queue instead of sending it
   * now; the row shows "Enter — в очередь". Outside a running Lumen task ChatGPT behaves as usual.
   */
  let queueing = false;
  function queueDraft(event) {
    const task = widget.model.task;
    if ((!state.settings.bridgeEnabled && !state.projectRoot) || (!state.tools.length && !state.projectRoot) || task?.state !== 'running') return false;
    const composer = adapter.getComposer();
    const text = composer ? WMB.dom.getText(composer).trim() : '';
    if (!text) return false;
    event.preventDefault(); event.stopImmediatePropagation();
    if (queueing) return true; // a second Enter while the first add is in flight adds nothing
    queueing = true;
    void (async () => {
      try {
        const response = await send({ type: 'QUEUE_ADD', conversation: currentConversation(), text });
        if (!response?.ok) { widget.log('err', response?.error ?? 'Не удалось добавить в очередь'); return; }
        showConversation(response.conversation);
        // The draft is cleared only if the user has not changed it meanwhile; otherwise it is left as typed.
        const current = adapter.getComposer();
        if (current && WMB.dom.getText(current).trim() === text) await WMB.dom.clear(current);
      } finally { queueing = false; }
    })();
    return true;
  }

  function composeUserMessage(userText, projectInstructions, full, remind) {
    const toolContext = full ? WMB.buildSystemPrompt(state.tools) : remind ? WMB.reminderLine(state.tools) : '';
    return [userText, WMB.buildProjectContext?.(projectInstructions) ?? '', toolContext].filter(value => String(value ?? '').trim()).join('\n\n');
  }
  async function releaseProjectContext(conversationId, leaseId) {
    if (!leaseId) return;
    const response = await send({ type: 'PROJECT_CONTEXT_END', conversation: conversationId, leaseId });
    if (!response?.ok) widget.log('err', response?.error ?? 'Не удалось освободить блокировку контекста проекта; она снимется автоматически через 90 секунд.');
  }
  function interceptSend(event) {
    if (!event.isTrusted || injecting) return;
    if (event.type === 'keydown' && queueDraft(event)) return;
    const composer = adapter.getComposer();
    const userText = composer ? WMB.dom.getText(composer).trim() : '';
    if (!userText) return;
    adapter.markActivity();
    noteTempSend(userText);
    void send({ type: 'CONVERSATION_TASK', state: 'running', source: 'user' });
    widget.setActivity?.('Ожидаю ответ ChatGPT');
    epoch += 1;
    callSeq += 1;
    recentCalls.clear();
    const { bridgeEnabled, autoInject, reminder, reinjectEvery } = state.settings;
    const hasProject = Boolean(state.projectRoot || state.projectInstructions?.text?.trim());
    if (!bridgeEnabled && !hasProject) return;

    const present = state.tools.length > 0 && hasInstructions();
    const turns = Number(sessionStorage.getItem(TURNS_KEY) || 0) + 1;
    const full = Boolean(bridgeEnabled && state.tools.length && autoInject && (!present || state.forceFull || (reinjectEvery > 0 && turns >= reinjectEvery)));
    const remind = Boolean(bridgeEnabled && state.tools.length && !full && present && reminder !== false);
    if (!full && !remind && !hasProject) { sessionStorage.setItem(TURNS_KEY, String(turns)); return; }

    event.preventDefault();
    event.stopImmediatePropagation();
    injecting = true;
    widget.update({ projectContextBusy: true });
    adapter.maskComposer?.(true);
    const conversationAtSend = currentConversation();
    let leaseId = null, submitted = false, submitAttempted = false, injectedMessage = '';
    (async () => {
      try {
        await send({ type: 'CONVERSATION_TASK', conversation: conversationAtSend, state: 'running', source: 'user' });
        const lease = await send({ type: 'PROJECT_CONTEXT_BEGIN', conversation: conversationAtSend });
        if (!lease?.ok) throw new Error(lease?.error ?? 'Не удалось проверить контекст выбранного проекта.');
        leaseId = lease.leaseId ?? null;
        if (conversationAtSend !== currentConversation()) throw new Error('Чат сменился до отправки. Повторите отправку в нужной беседе.');
        const liveComposer = adapter.getComposer();
        if (liveComposer !== composer || WMB.dom.getText(liveComposer).trim() !== userText) throw new Error('Черновик изменился во время подготовки сообщения. Текст оставлен в поле ввода.');
        state.projectRoot = lease.workspaceRoot ?? null;
        state.projectInstructions = lease.projectInstructions ?? { text: '', updatedAt: null, hasInstructions: false };
        widget.update({ projectInstructions: state.projectInstructions });
        const message = composeUserMessage(userText, state.projectInstructions.text, full, remind);
        injectedMessage = message;
        if (!await WMB.dom.setText(composer, message, { append: false })) throw new Error(WMB.t('cb.log.injectFail'));
        if (conversationAtSend !== currentConversation()) {
          await WMB.dom.setText(composer, userText, { append: false });
          throw new Error('Чат сменился во время подготовки сообщения. Исходный текст восстановлен.');
        }
        const before = document.querySelectorAll('[data-message-author-role="user"],[data-accepted-prompt-id] [data-user-message-bubble]').length;
        submitAttempted = true;
        await adapter.submit();
        const norm = value => String(value ?? '').replace(/\s+/g, ' ').trim();
        const appeared = await WMB.waitFor(() => [...document.querySelectorAll('[data-message-author-role="user"],[data-accepted-prompt-id] [data-user-message-bubble]')].slice(before).some(m => norm(m.textContent).startsWith(norm(userText).slice(0, 200))), { timeout: 8000, interval: 200 });
        if (!appeared) throw new Error('Отправка не подтверждена по переписке. Черновик не восстановлен автоматически, чтобы не создать дубликат.');
        if (full) {
          sessionStorage.setItem(INJECT_KEY, WMB.toolsSignature(state.tools));
          resetTurns();
          state.forceFull = false;
          widget.update({ injection: 'ok' });
          widget.log('ok', WMB.t(present ? 'cb.log.renewed' : 'cb.log.autoAdded'));
        } else if (remind) {
          sessionStorage.setItem(TURNS_KEY, String(turns));
        }
        submitted = true;
      } catch (error) {
        const currentComposer = adapter.getComposer();
        if (!submitAttempted && currentComposer === composer && injectedMessage && WMB.dom.getText(currentComposer) === injectedMessage) await WMB.dom.setText(composer, userText, { append: false });
        if (submitAttempted) {
          await send({ type: 'QUEUE_PAUSE', conversation: conversationAtSend });
          widget.log('err', 'Не удалось подтвердить исход отправки. Очередь приостановлена; проверьте переписку перед повтором. ' + (error?.message ?? String(error)));
        } else {
          widget.log('err', 'Сообщение не отправлено: ' + (error?.message ?? String(error)));
        }
      } finally {
        await releaseProjectContext(conversationAtSend, leaseId);
        injecting = false;
        adapter.maskComposer?.(false);
        widget.update({ projectContextBusy: false });
        if (!submitted) {
          await send({ type: 'CONVERSATION_TASK', conversation: conversationAtSend, state: 'idle' });
          widget.setActivity?.(null);
        }
      }
    })();
  }

  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    const composer = adapter.getComposer();
    if (composer && (composer === e.target || composer.contains(e.target))) interceptSend(e);
  }, true);

  window.addEventListener('click', (e) => {
    const button = adapter.getSendButton();
    if (button && e.target instanceof Node && button.contains(e.target)) interceptSend(e);
  }, true);

  /**
   * Message queue of this conversation. The next message is sent only when the whole task is finished: no reply
   * being generated, no active operation or undelivered result (checked by the worker), no draft in the composer.
   * The worker hands each message to exactly one page. A send that cannot be confirmed pauses the queue.
   */
  let pumping = false;
  async function pumpQueue() {
    if (pumping || injecting || (!state.settings.bridgeEnabled && !state.projectRoot)) return;
    const composer = adapter.getComposer();
    if (!composer || WMB.dom.getText(composer).trim() || adapter.isStreaming() || adapter.pendingReply) return;
    pumping = true;
    try {
      const current = currentConversation();
      const claim = await send({ type: 'QUEUE_CLAIM', conversation: current, pageId });
      if (!claim?.ok || !claim.item) return;
      const item = claim.item;
      const outcome = await sendQueued(item, current);
      await send({ type: 'QUEUE_OUTCOME', conversation: current, itemId: item.id, outcome: outcome.state, error: outcome.error ?? null });
      if (outcome.state !== 'sent') widget.log('err', outcome.state === 'unknown' ? 'Не удалось подтвердить отправку сообщения из очереди. Очередь приостановлена.' : 'Сообщение из очереди не отправлено. Оно сохранено, очередь приостановлена.');
    } finally { pumping = false; }
  }
  async function sendQueued(item, current) {
    const userText = item.text;
    const present = state.tools.length > 0 && hasInstructions();
    const full = Boolean(state.settings.bridgeEnabled && state.settings.autoInject && state.tools.length && (!present || state.forceFull));
    const before = document.querySelectorAll('[data-message-author-role="user"],[data-accepted-prompt-id] [data-user-message-bubble]').length;
    injecting = true; widget.update({ projectContextBusy: true }); epoch += 1; callSeq += 1; recentCalls.clear(); noteTempSend(userText);
    let sent, leaseId = null;
    try {
      const lease = await send({ type: 'PROJECT_CONTEXT_BEGIN', conversation: current });
      if (!lease?.ok) return { state: 'failed', error: lease?.error ?? 'Не удалось получить контекст проекта.' };
      leaseId = lease.leaseId ?? null;
      if (current !== currentConversation()) return { state: 'failed', error: 'Чат сменился до отправки сообщения из очереди.' };
      state.projectRoot = lease.workspaceRoot ?? null;
      state.projectInstructions = lease.projectInstructions ?? { text: '', updatedAt: null, hasInstructions: false };
      widget.update({ projectInstructions: state.projectInstructions });
      const message = composeUserMessage(userText, state.projectInstructions.text, full, false);
      adapter.markActivity();
      sent = await adapter.sendToolResult(message, { autoSend: true, isCurrent: () => currentConversation() === current });
    } catch (error) { sent = { ok: false, error: error.message }; }
    finally { await releaseProjectContext(current, leaseId); injecting = false; widget.update({ projectContextBusy: false }); }
    if (!sent?.ok) return { state: 'failed', error: sent?.error ?? null };
    if (full) { sessionStorage.setItem(INJECT_KEY, WMB.toolsSignature(state.tools)); resetTurns(); state.forceFull = false; }
    const norm = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
    const appeared = await WMB.waitFor(() => [...document.querySelectorAll('[data-message-author-role="user"],[data-accepted-prompt-id] [data-user-message-bubble]')].slice(before).some((m) => norm(m.textContent).startsWith(norm(userText).slice(0, 200))), { timeout: 8000, interval: 200 });
    return appeared ? { state: 'sent' } : { state: 'unknown', error: 'Сообщение покинуло поле ввода, но не появилось в переписке.' };
  }

  // Cambios en los MCP activos (conexión, herramientas, permisos, ajustes…)
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'STATE_CHANGED' || msg?.type === 'PROJECT_INSTRUCTIONS_CHANGED') refresh();
    if (msg?.type === 'OPERATION_CHANGED') { mirror(msg.op); if (msg.op?.conversation === currentConversation()) void pumpQueue(); }
    if (msg?.type === 'CONVERSATION_CHANGED' && msg.conversation?.id === currentConversation()) { showConversation(msg.conversation); void pumpQueue(); }
    if (msg?.type === 'SESSION_CHANGED' && msg.session?.conversation === currentConversation()) {
      const list = (widget.model.sessions ?? []).filter((s) => s.sessionId !== msg.session.sessionId);
      if (msg.session.state !== 'closed') list.push(msg.session);
      widget.update({ sessions: list.sort((a, b) => a.createdAt - b.createdAt) });
      widget.sessionChanged?.(msg.session);
    }
  });
  // History of the current chat: restored from the store after reload or SPA navigation, never re-executed.
  let listedChat = null;
  async function loadChatOperations() {
    const current = currentConversation();
    if (current === listedChat) return;
    listedChat = current;
    const response = await send({ type: 'OPERATION_LIST', conversation: current, pageId });
    for (const op of response?.operations ?? []) mirror(op);
  }

  // Al volver a la pestaña o recuperar el foco: estado al día al instante.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  window.addEventListener('focus', () => refresh());

  // Latido: el estado nunca queda viejo ni «pegado» aunque la pestaña lleve horas en segundo plano.
  (async () => {
    while (WMB.extensionAlive()) {
      await WMB.sleep(HEARTBEAT_MS);
      try { await checkConversation(); await refresh(); await loadChatOperations(); await drainOutbox(); await pumpQueue(); } catch { /* el siguiente latido lo reintenta */ }
    }
  })();

  refresh().then(() => {
    void loadChatOperations();
    void loadConversationState();
    void drainOutbox();
    adapter.observeResponses(
      (detected) => {
        // Se procesan en serie para no mezclar resultados.
        epoch += 1; // llegó una llamada nueva de la IA: la vigilancia anterior ya no hace falta
        detected.seq = ++callSeq; // v1.7.1
        detected.conversation = currentConversation();
        detected.context = deliveryContext();
        queue = queue.then(() => processCall(detected));
      },
      {
        onDone: ({ text }) => {
          widget.setActivity?.(null);
          void send({ type: 'CONVERSATION_TASK', state: 'idle' }).then(() => drainOutbox()).then(() => pumpQueue());
          if (state.settings.bridgeEnabled && state.tools.length && text.length < 1500 && DENIAL.test(text)) {
            state.forceFull = true;
            widget.log('err', WMB.t('cb.log.denial'));
          }
        },
      },
    );
  });
})();
