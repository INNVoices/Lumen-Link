/**
 * Presentation: a compact, Codex-like work log inside the ChatGPT conversation.
 *
 * Reads the transcript through the adapter (DOM) and WMB.protocol (recognition), and the real state from the
 * Operation Store mirror. It hides only confirmed technical parts:
 *   - a call block that is a known operation or is answered by a delivered result;
 *   - result messages written by the extension (marked MCP_RESULT);
 *   - the injected context appended to a user request (the request text stays visible).
 * Hidden nodes stay in the DOM (the parser and diagnostics read them); nothing React owns is moved or rewritten.
 * Unknown structure → original content stays visible.
 */
(() => {
  const WMB = globalThis.WMB;
  const EXPLORE = new Set(['workspace_read_file', 'workspace_list_files', 'workspace_search', 'workspace_info', 'project_snapshot', 'batch_read', 'git_status', 'git_diff', 'git_log', 'git_show', 'git_branches', 'list_tools']);
  const ACTIVE = new Set(['detected', 'approval', 'running']);
  const plural = (n, one, few, many) => { const a = Math.abs(n) % 100, b = a % 10; return a > 10 && a < 20 ? many : b > 1 && b < 5 ? few : b === 1 ? one : many; };
  const count = (n, one, few, many) => `${n} ${plural(n, one, few, many)}`;
  const seconds = (ms) => {
    if (ms < 1000) return `${Math.max(0, Math.round(ms))} мс`;
    const s = ms / 1000;
    if (s < 60) return `${String(Math.round(s * 10) / 10).replace('.', ',')} с`;
    const whole = Math.round(s);
    return `${Math.floor(whole / 60)} мин ${whole % 60} с`;
  };
  const base = (path) => String(path ?? '').split(/[\\/]/).filter(Boolean).pop() || String(path ?? '');
  const short = (text, n = 80) => { const v = String(text ?? '').replace(/\s+/g, ' ').trim(); return v.length > n ? v.slice(0, n - 1) + '…' : v; };
  const kindOf = (name) => /^ssh_/.test(name) ? 'ssh' : /^terminal_/.test(name) ? 'terminal' : name === 'workspace_search' ? 'search' : name === 'workspace_list_files' ? 'list' : /^git_/.test(name) ? 'git' : /^(?:prepare_|apply_changes|workspace_create_directory)/.test(name) ? 'edit' : /^(?:run_job|job_)/.test(name) ? 'terminal' : EXPLORE.has(name) ? 'read' : 'tool';
  const command = (args) => [args?.program, ...(Array.isArray(args?.args) ? args.args : [])].filter(Boolean).join(' ');

  /** Human line for one operation, from facts only (call arguments, state, stored summary). */
  function describe(op) {
    const a = op.args ?? {}, s = op.summary ?? {}, done = op.state === 'done', active = ACTIVE.has(op.state);
    const files = s.files?.length ?? (Array.isArray(a.changes) ? a.changes.length : 0);
    switch (op.name) {
      case 'workspace_read_file': return active ? `Читаю ${base(a.path)}` : `Прочитал ${base(a.path)}`;
      case 'workspace_search': return active ? `Ищу «${short(a.query, 40)}»` : `Искал «${short(a.query, 40)}»`;
      case 'workspace_list_files': return active ? `Смотрю ${a.path || 'структуру проекта'}` : `Посмотрел ${a.path || 'структуру проекта'}`;
      case 'workspace_info': case 'project_snapshot': return active ? 'Изучаю проект' : 'Изучил проект';
      case 'batch_read': { const n = Array.isArray(a.calls) ? a.calls.length : 0; return active ? `Читаю пакетом · ${count(n, 'запрос', 'запроса', 'запросов')}` : `Прочитал пакетом · ${count(n, 'запрос', 'запроса', 'запросов')}`; }
      case 'git_status': return active ? 'Проверяю состояние Git' : 'Проверил состояние Git';
      case 'git_diff': return active ? 'Смотрю изменения Git' : 'Посмотрел изменения Git';
      case 'git_log': return active ? 'Смотрю историю Git' : 'Посмотрел историю Git';
      case 'git_show': return `${active ? 'Смотрю' : 'Посмотрел'} коммит ${String(a.commit ?? '').slice(0, 8)}`;
      case 'git_branches': return active ? 'Смотрю ветки' : 'Посмотрел ветки';
      case 'git_switch': return `${active ? 'Переключаю' : 'Переключил'} ветку ${a.branch ?? ''}`.trim();
      case 'git_fetch': return active ? 'Получаю изменения' : 'Получил изменения';
      case 'git_pull': return active ? 'Обновляю ветку' : 'Обновил ветку';
      case 'git_push': return active ? 'Отправляю коммиты' : 'Отправил коммиты';
      case 'git_commit': return `${active ? 'Создаю' : 'Создал'} коммит «${short(a.message, 50)}»`;
      case 'prepare_changes': case 'prepare_patch': return `${active ? 'Готовлю' : 'Подготовил'} правку${files ? ' · ' + count(files, 'файл', 'файла', 'файлов') : ''}`;
      case 'prepare_file_move': return `${active ? 'Готовлю' : 'Подготовил'} перенос ${base(a.source)} → ${base(a.destination)}`;
      case 'apply_changes': return done ? `Изменил ${files ? count(files, 'файл', 'файла', 'файлов') : 'файлы'}` : 'Изменение файлов';
      case 'workspace_create_directory': return `${active ? 'Создаю' : 'Создал'} папку ${a.path ?? ''}`.trim();
      case 'run_job': {
        const cmd = short(command(a), 60) || 'команду';
        if (active) return `Выполняю ${cmd}`;
        if (done && s.available === false) return `Запустил ${cmd} · выполняется`;
        if (s.exitCode != null && s.exitCode !== 0) return `Команда ${cmd} завершилась с ошибкой`;
        return `${done ? 'Выполнил' : 'Команда'} ${cmd}`;
      }
      case 'job_wait': case 'job_status': case 'job_result': return active ? 'Жду завершения команды' : s.available === false ? 'Команда ещё выполняется' : 'Команда завершилась';
      case 'job_cancel': return active ? 'Останавливаю команду' : 'Остановил команду';
      case 'list_tools': return active ? 'Смотрю каталог инструментов' : 'Посмотрел каталог инструментов';
      case 'terminal_open': return active ? 'Открываю терминал' : 'Открыл терминал';
      case 'terminal_run': return `${active ? 'Выполняю' : 'Выполнил'} в терминале ${short(a.command, 60)}`;
      case 'terminal_wait': return active ? 'Жду команду в терминале' : 'Дождался команды в терминале';
      case 'terminal_input': return 'Ввод в терминал';
      case 'terminal_read': case 'terminal_status': case 'terminal_list': return 'Посмотрел терминал';
      case 'terminal_interrupt': return 'Прервал команду в терминале';
      case 'terminal_close': return 'Закрыл терминал';
      case 'ssh_profiles': return 'Посмотрел SSH-серверы';
      case 'ssh_connect': return `${active ? 'Подключаюсь' : 'Подключился'} к ${a.profile ?? 'серверу'}`;
      case 'ssh_run': return `${active ? 'Выполняю' : 'Выполнил'} на сервере ${short(a.command, 60)}`;
      case 'ssh_wait': return active ? 'Жду команду на сервере' : 'Дождался команды на сервере';
      case 'ssh_input': return 'Ввод на сервере';
      case 'ssh_read': case 'ssh_status': case 'ssh_list': return 'Посмотрел SSH-сессию';
      case 'ssh_interrupt': return 'Прервал команду на сервере';
      case 'ssh_disconnect': return 'Отключился от сервера';
      case 'mcp_call': return 'Вызов не прочитан';
      case '__pending': return 'Готовлю вызов';
      default: return WMB.toolTitle(op.name);
    }
  }
  /** Suffix with the real outcome; errors are never hidden by grouping. */
  function outcome(op) {
    const s = op.summary ?? {};
    if (op.state === 'approval') return 'требуется подтверждение';
    if (op.state === 'rejected') return 'отменено';
    if (op.state === 'cancelled') return 'не выполнено';
    if (op.state === 'unknown') return 'исход неизвестен';
    if (s.exitCode != null && s.exitCode !== 0) return op.name === 'workspace_search' ? null : `exit code ${s.exitCode}`;
    if (op.state === 'error') return 'ошибка';
    const batchErrors = (s.batch ?? []).filter((r) => r.status === 'error').length;
    if (batchErrors) return `ошибок: ${batchErrors} из ${s.batch.length}`;
    if (s.commandState === 'unknown') return 'исход команды неизвестен';
    if (s.commandState === 'running') return 'команда выполняется';
    if (s.success === false) return 'команда завершилась с ошибкой';
    if (op.delivery === 'unknown') return 'доставка не подтверждена';
    return null;
  }
  const failed = (op) => op.state === 'error' || op.state === 'unknown' || (op.summary?.exitCode != null && op.summary.exitCode !== 0 && op.name !== 'workspace_search')
    || (op.summary?.batch ?? []).some((r) => r.status === 'error') || op.summary?.commandState === 'unknown' || op.summary?.success === false;
  const interval = (start, end) => Number.isFinite(start) && Number.isFinite(end) && end >= start ? end - start : null;
  const duration = (op) => interval(op.startedAt, op.finishedAt ?? (op.state === 'running' ? Date.now() : null));
  function executionTime(ops) {
    const times = ops.map(duration);
    return times.length && times.every(Number.isFinite) ? times.reduce((sum, ms) => sum + ms, 0) : null;
  }

  /** Count only gaps after an operation finished and before another was registered. */
  function groupTiming(ops) {
    if (!ops.length || ops.some(op => interval(op.createdAt, op.finishedAt) == null)) return null;
    const sorted = [...ops].sort((a, b) => a.createdAt - b.createdAt);
    let end = sorted[0].finishedAt, between = 0;
    for (const op of sorted.slice(1)) {
      between += Math.max(0, op.createdAt - end);
      end = Math.max(end, op.finishedAt);
    }
    return { elapsed: end - sorted[0].createdAt, between };
  }

  /** Merge consecutive successful explore operations (Codex "Explored"); anything else is its own row. */
  function rows(ops) {
    const out = [];
    for (const op of ops) {
      const explore = EXPLORE.has(op.name) && !failed(op) && !ACTIVE.has(op.state) && op.state !== 'rejected';
      const prev = out.at(-1);
      if (explore && prev?.group) { prev.ops.push(op); continue; }
      out.push(explore ? { group: true, ops: [op] } : { group: false, ops: [op] });
    }
    return out;
  }
  function groupTitle(ops) {
    const active = ops.find((op) => ACTIVE.has(op.state));
    if (active) return describe(active);
    if (ops.length === 1) return describe(ops[0]);
    let reads = 0, searches = 0, lists = 0, git = 0, info = 0;
    for (const op of ops) {
      if (op.name === 'workspace_read_file') reads += 1;
      else if (op.name === 'batch_read') reads += Array.isArray(op.args?.calls) ? op.args.calls.filter((c) => c?.name === 'workspace_read_file').length || 1 : 1;
      else if (op.name === 'workspace_search') searches += 1;
      else if (op.name === 'workspace_list_files') lists += 1;
      else if (/^git_/.test(op.name)) git += 1;
      else info += 1;
    }
    const parts = [];
    if (info || lists) parts.push('изучил структуру проекта');
    if (reads) parts.push(`прочитал ${count(reads, 'файл', 'файла', 'файлов')}`);
    if (searches) parts.push(`выполнил ${count(searches, 'поиск', 'поиска', 'поисков')}`);
    if (git) parts.push('проверил Git');
    const text = parts.join(', ');
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  // Shared Lumen tokens (lumen-ui.js); the log inherits the page's text colour and font.
  const css = `${WMB.ui?.css ?? ''}
:host{all:initial;display:block;margin:4px 0 12px;color:inherit;font:inherit;font-size:var(--l-text);line-height:22px;--l-fg:currentColor;--l-bg:transparent}
*{box-sizing:border-box}button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer}
:is(button,summary):focus-visible{outline:2px solid var(--l-accent);outline-offset:2px;border-radius:6px}
.head{display:inline-flex;align-items:center;gap:6px;max-width:100%;min-height:28px;white-space:nowrap;overflow:hidden;color:var(--l-fg-2);border-radius:var(--l-r-s);padding:0 6px 0 2px;transition:color var(--l-dur)}
.head:hover{color:var(--l-fg)}
.head .chev{transition:transform var(--l-dur) var(--l-ease)}.head[aria-expanded=true] .chev{transform:rotate(90deg)}
.brand{display:inline-flex;align-items:center;gap:6px;font-weight:500;color:var(--l-fg)}
.mark{position:relative;display:grid;place-items:center;color:var(--l-fg)}
.live .mark::after{content:"";position:absolute;inset:-3px;border-radius:50%;background:radial-gradient(closest-side,rgb(var(--l-glow-1)/.45),transparent);animation:breathe 2.4s ease-in-out infinite}
.err{color:var(--l-danger)}ol{list-style:none;margin:2px 0 0;padding:0}li{margin:0;padding:0}
details>summary{list-style:none;display:flex;align-items:center;gap:8px;min-width:0;min-height:26px;cursor:pointer;padding:1px 0 1px 2px;color:var(--l-fg-2);border-radius:var(--l-r-s)}details>summary::-webkit-details-marker{display:none}
details>summary:hover{color:var(--l-fg)}.title{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.meta{flex:none;font-size:var(--l-small);font-variant-numeric:tabular-nums;color:var(--l-fg-3)}
.state{width:18px;height:18px;display:inline-grid;place-items:center;flex:none;color:var(--l-fg-3)}.spin{width:12px;height:12px;border-radius:50%;border:1.5px solid var(--l-line);border-top-color:var(--l-accent);animation:spin .9s linear infinite}
.row.fail>summary,.row.fail>summary .title,.row.fail>summary .state{color:var(--l-danger)}.row.wait>summary,.row.wait>summary .state{color:var(--l-warn)}
.body{margin:2px 0 8px 28px;color:var(--l-fg-2);font-size:var(--l-small);line-height:var(--l-small-leading)}.body p{margin:2px 0;overflow-wrap:anywhere}
.body details>summary{min-height:22px;font-size:var(--l-small)}
pre{margin:4px 0;padding:8px 10px;max-height:260px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;border-radius:var(--l-r-m);background:var(--l-hover);color:var(--l-fg);font:12px/18px var(--l-mono)}
.sub{display:block;padding:1px 0;color:var(--l-fg-2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.sub.fail{color:var(--l-danger)}
.actions{display:flex;gap:6px;margin:6px 0 4px 28px}.actions button{height:30px;padding:0 12px;border-radius:999px;font-size:var(--l-small);border:1px solid var(--l-line)}
.actions button:hover{background:var(--l-hover)}.actions button.primary{background:var(--l-fg);color:var(--l-bg);border-color:transparent}
.actions button.primary:hover{background:color-mix(in srgb,var(--l-fg) 85%,var(--l-bg))}
.preview{margin:2px 0 0 28px}
@keyframes spin{to{transform:rotate(360deg)}}@keyframes breathe{0%,100%{opacity:.45}50%{opacity:1}}
@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}`;

  const ICON = { read: 'file', search: 'search', list: 'folder', git: 'branch', edit: 'edit', terminal: 'terminal', ssh: 'server', tool: 'tool', shield: 'shield', check: 'check', error: 'alert', stop: 'dash', chevron: 'chevronRight' };
  function svg(name, parent, size = 16) { const node = WMB.ui.icon(ICON[name] ?? name, { size }); parent.append(node); return node; }

  function el(tag, parent, attrs = {}, text) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (text != null) node.textContent = text;
    parent?.append(node); return node;
  }

  class WorkLog {
    /**
     * @param {{adapter:object, operations:Map<string,object>, request:(ids:string[])=>void, approve:(id:string,ok:boolean)=>void, isStreaming:()=>boolean}} options
     */
    constructor({ adapter, operations, request, approve }) {
      this.adapter = adapter; this.ops = operations; this.request = request; this.approve = approve;
      this.info = new WeakMap(); this.hidden = new Set(); this.hosts = new Map();
      // Expanded/collapsed choices of the user survive reloads of this tab (keyed by the stable operation ids).
      this.open = new Map(Object.entries((() => { try { return JSON.parse(sessionStorage.getItem('lumen:log-open') || '{}'); } catch { return {}; } })())); this.asked = new Set(); this.details = new Set();
      this.timer = 0; this.ticker = 0; this.destroyed = false; this.refused = new Set(); this.lastRender = 0;
      const style = el('style', document.head ?? document.documentElement, { 'data-lumen-owned': '' }, '[data-lumen-hidden]{display:none!important}');
      this.style = style;
      // Mutation callbacks run before the next paint: a new technical message is folded before it is ever drawn.
      // Theme switches change only classes/attributes on <html>/<body>: refresh colours then.
      this.themeObserver = new MutationObserver(() => this.schedule());
      this.themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });
      if (document.body) this.themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme'] });
      globalThis.matchMedia?.('(prefers-color-scheme: dark)')?.addEventListener?.('change', () => this.schedule());
      this.unwatch = adapter.watch((dirty) => {
        if (dirty) for (const m of dirty) this.info.delete(m);
        this.render();
      });
      this.schedule(0);
    }
    destroy() { this.destroyed = true; this.unwatch(); this.themeObserver?.disconnect(); clearTimeout(this.timer); clearInterval(this.ticker); for (const node of this.hidden) node.removeAttribute('data-lumen-hidden'); for (const { host } of this.hosts.values()) host.remove(); this.style.remove(); }
    /** An operation changed in the store: only the presentation is refreshed, the transcript is not rescanned. */
    update() { this.schedule(); }
    /** The core decided not to run this call (example JSON, unknown server): its block stays visible. */
    refuse(id) { this.refused.add(id); this.schedule(); }
    schedule(delay = 120) { if (this.destroyed || this.timer) return; this.timer = setTimeout(() => { this.timer = 0; this.render(); }, delay); }

    /** Cached per message: recomputed only when the observer reports the message as changed. */
    infoOf(message, ordinal, streaming) {
      let info = this.info.get(message.el);
      if (info && info.ordinal === ordinal && !(streaming && info.last)) return info;
      if (message.role === 'user') {
        const content = this.adapter.userContent?.(message) ?? null;
        const cls = WMB.protocol.classifyUser(this.adapter.extractText(content ?? message.el));
        info = { ordinal, user: true, cls, content };
      } else {
        const blocks = this.adapter.callBlocks(message).map((b) => ({ ...b, ids: b.calls.map((call, i) => this.adapter.operationFor(message, ordinal, i, call)) }));
        const prose = this.adapter.extractText(message.el);
        let rest = prose; for (const b of blocks) rest = rest.replace(b.text, '');
        // While streaming, a code block whose first characters are the start of a call is folded at once.
        const growing = streaming && message === this.lastAssistant
          ? (this.adapter.codeBlocks?.(message) ?? []).filter((el) => !blocks.some((b) => b.block === el || b.block.contains(el)) && WMB.protocol.partialCall(this.adapter.extractText(el))).map((el) => ({ block: el, text: this.adapter.extractText(el), calls: [], exact: false, ids: [], language: this.adapter.blockLanguage?.(el) ?? null }))
          : [];
        for (const b of growing) blocks.push(b);
        const media = [...message.el.querySelectorAll('img, video, audio, canvas, iframe')].some((node) =>
          !node.closest('[data-lumen-owned]') && !blocks.some((block) => block.block.contains(node)));
        info = { ordinal, user: false, blocks, prose: Boolean(rest.trim()) || media };
      }
      this.info.set(message.el, info);
      return info;
    }

    render() {
      if (this.destroyed) return;
      clearTimeout(this.timer); this.timer = 0; this.lastRender = Date.now();
      const streaming = this.adapter.isStreaming();
      const rawMessages = this.adapter.messages();
      // React can briefly leave the old and replacement copy of one message mounted together.
      // Keep one logical message (prefer the later non-empty body) and fold the stale copy and its actions.
      const messages = [], identities = new Map(), duplicates = [];
      for (const message of rawMessages) {
        if (!message.messageId) { messages.push(message); continue; }
        const key = `${message.role}:${message.messageId}`;
        const index = identities.get(key);
        if (index === undefined) {
          identities.set(key, messages.length);
          messages.push(message);
          continue;
        }
        const previous = messages[index];
        const previousText = this.adapter.extractText(previous.el).trim();
        const currentText = this.adapter.extractText(message.el).trim();
        if (currentText || !previousText) {
          duplicates.push({ message: previous, canonical: message });
          messages[index] = message;
        } else duplicates.push({ message, canonical: previous });
      }
      const hide = new Set();
      for (const { message, canonical } of duplicates) {
        const boundary = (item) => item.el.closest('[data-turn-key]') ?? item.el.closest('[data-talvt-turn-state]') ?? item.el.closest(this.adapter.constructor?.SEL?.turn ?? 'article');
        const sameBoundary = boundary(message) && boundary(message) === boundary(canonical);
        if ((message.turn && message.turn === canonical.turn) || sameBoundary) hide.add(message.el);
        else this.hideTurn(message, hide);
      }
      const lastAssistant = messages.findLast?.((m) => m.role === 'assistant') ?? [...messages].reverse().find((m) => m.role === 'assistant');
      this.lastAssistant = lastAssistant;
      let ordinal = -1;
      const timeline = [];
      for (const message of messages) {
        if (message.role === 'assistant') ordinal += 1;
        const info = this.infoOf(message, message.role === 'assistant' ? ordinal : -1, streaming);
        info.last = message === lastAssistant;
        timeline.push({ message, info });
      }
      const segments = [], missing = [];
      const live = streaming || Date.now() - (this.adapter.lastActivity || 0) < 15_000;
      const contexts = [];
      let segment = null, pending = null;
      for (let i = 0; i < timeline.length; i += 1) {
        const { message, info } = timeline[i];
        if (info.user) {
          if (info.cls?.kind === 'result') {
            const target = info.cls.deliveryId && segment?.items.find((it) => it.id === info.cls.deliveryId) || (pending && pending.call.name === info.cls.tool ? pending : null);
            if (target) target.result = info.cls;
            else if (segment) segment.items.push({ id: `result:${message.messageId ?? i}`, call: { name: info.cls.tool }, result: info.cls, synthetic: true });
            this.hideTurn(message, hide);
            pending = null;
            continue;
          }
          segment = null; pending = null;
          if (info.cls?.kind === 'context' && info.content) contexts.push({ message, info });
          else this.dropContext(message);
          continue;
        }
        // Assistant message: confirm its call blocks.
        const answered = (call) => { const next = timeline[i + 1]?.info; return next?.user && next.cls?.kind === 'result' && next.cls.tool === call.name; };
        const confirmed = [];
        for (const block of info.blocks) {
          if (!block.calls.length) {
            // A call still being written: hidden only while it streams in the latest message.
            if (streaming && info.last && block.language === 'lumen' && WMB.protocol.partialCall(block.text) && WMB.protocol.requestTail(this.adapter.trailingText(message, block.block))) confirmed.push({ block, provisional: true });
            continue;
          }
          const id = block.ids[0];
          if (!this.ops.has(id) && !this.asked.has(id)) missing.push(id);
          if (block.exact && (this.ops.has(id) || answered(block.calls[0]))) confirmed.push({ block, id, call: block.calls[0] });
          // Latest message of a live session, not decided yet: keep the JSON folded until the core decides.
          else if (info.last && live && !this.refused.has(id) && WMB.protocol.isRequestBlock(block.language, block.exact, this.adapter.trailingText(message, block.block))) confirmed.push({ block, id, call: block.calls[0], provisional: true });
        }
        if (!confirmed.length) { if (info.prose) { segment = null; pending = null; } continue; }
        const hasVisibleContent = info.prose || confirmed.length < info.blocks.length;
        if (!segment || hasVisibleContent) {
          segment = { key: confirmed[0].id ?? `pending:${message.messageId ?? i}`, anchor: confirmed[0].block.block, items: [] };
          segments.push(segment);
          for (const c of confirmed) hide.add(c.block.block);
        } else {
          this.hideTurn(message, hide);
          for (const c of confirmed) hide.add(c.block.block);
        }
        for (const c of confirmed) {
          const item = c.id ? { id: c.id, call: c.call, provisional: c.provisional } : { id: `pending:${i}`, call: { name: '__pending' }, provisional: true };
          segment.items.push(item);
          if (!c.provisional) pending = item;
        }
      }
      if (missing.length) { for (const id of missing) this.asked.add(id); this.request(missing); }
      this.applyHidden(hide);
      this.renderContexts(contexts);
      this.renderSegments(segments);
    }

    hideTurn(message, hide) {
      const turn = message.turn;
      const shared = turn && turn !== message.el && turn.querySelectorAll('[data-message-author-role]').length > 1;
      hide.add(shared ? message.el : turn ?? message.el);
      if (!shared) for (const actions of this.adapter.adjacentActions?.(message) ?? []) hide.add(actions);
    }
    applyHidden(next) {
      for (const node of this.hidden) if (!next.has(node)) node.removeAttribute('data-lumen-hidden');
      for (const node of next) if (!node.hasAttribute('data-lumen-hidden')) node.setAttribute('data-lumen-hidden', '');
      this.hidden = next;
    }

    /** A message that no longer carries the context (edited) shows its own text again; stale copies go. */
    dropContext(message) {
      for (const clone of message.el.querySelectorAll('[data-lumen-context]')) clone.remove();
      for (const node of message.el.querySelectorAll('[data-lumen-hidden]')) node.removeAttribute('data-lumen-hidden');
    }

    /** The user's own request stays visible; the appended tool context is folded behind a small disclosure. */
    renderContexts(contexts) {
      for (const { message, info } of contexts) {
        const content = info.content;
        // After a remount ChatGPT may render a new content node: only the copy in front of it stays.
        for (const stale of message.el.querySelectorAll('[data-lumen-context]')) if (stale.nextElementSibling !== content) stale.remove();
        for (const old of message.el.querySelectorAll('[data-lumen-hidden]')) if (old !== content) old.removeAttribute('data-lumen-hidden');
        let clone = content.previousElementSibling?.hasAttribute('data-lumen-context') ? content.previousElementSibling : null;
        if (!clone) {
          clone = el('div', null, { 'data-lumen-owned': '', 'data-lumen-context': '' });
          clone.style.whiteSpace = 'pre-wrap';
          const text = el('div', clone); text.dataset.text = '';
          const chip = el('div', clone); const shadow = chip.attachShadow({ mode: 'open' });
          el('style', shadow, {}, `${css}:host{margin:6px 0 0;font-size:12.5px}`);
          const button = el('button', shadow, { type: 'button', class: 'head', 'aria-expanded': 'false' });
          const mark = el('span', button, { class: 'mark' }); mark.append(WMB.ui.icon('lumen', { size: 14 }));
          el('span', button, { class: 'brand' }, 'Lumen Link'); el('span', button, { class: 'title' }, '· инструменты подключены'); svg('chevron', button, 14).classList.add('chev');
          // Disclosure shows the technical context only; the request itself is not repeated.
          const raw = el('pre', shadow); raw.hidden = true;
          button.onclick = () => { const openNow = button.getAttribute('aria-expanded') !== 'true'; button.setAttribute('aria-expanded', String(openNow)); raw.hidden = !openNow; if (openNow) raw.textContent = clone.lumenRaw ?? ''; };
          content.before(clone);
        }
        const text = clone.querySelector('[data-text]');
        const value = info.cls.userText || '';
        if (text.textContent !== value) text.textContent = value;
        clone.lumenRaw = info.cls.raw;
        if (!content.hasAttribute('data-lumen-hidden')) content.setAttribute('data-lumen-hidden', '');
      }
    }

    renderSegments(segments) {
      const keep = new Set();
      let live = false;
      const color = segments[0] ? getComputedStyle(segments[0].anchor.parentElement ?? document.body).color : '';
      const rgb = color.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0];
      const dark = rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722 > 140;
      for (const segment of segments) {
        keep.add(segment.key);
        let entry = this.hosts.get(segment.key);
        if (!entry) {
          const host = document.createElement('div');
          host.setAttribute('data-lumen-owned', ''); host.setAttribute('data-lumen-log', '');
          const shadow = host.attachShadow({ mode: 'open' }); el('style', shadow, {}, css);
          entry = { host, shadow, root: el('div', shadow), sig: '' };
          this.hosts.set(segment.key, entry);
        }
        if (entry.host.nextSibling !== segment.anchor || !entry.host.isConnected) segment.anchor.before(entry.host);
        entry.host.toggleAttribute('data-dark', dark);
        // Real colours (not currentColor) so filled buttons keep their contrast.
        if (color && entry.host.style.getPropertyValue('--l-fg') !== color) entry.host.style.setProperty('--l-fg', color);
        entry.host.style.setProperty('--l-bg', dark ? '#212121' : '#ffffff');
        const ops = segment.items.map((item) => this.toOp(item));
        if (ops.some((op) => op.state === 'running')) live = true;
        const sig = JSON.stringify([ops.map((op) => [op.id, op.state, op.delivery, op.summary?.exitCode, op.job?.state, op.error, op.createdAt, op.startedAt, op.finishedAt, op.deliveredAt]), this.open.get(segment.key)]);
        if (sig !== entry.sig) { entry.sig = sig; this.paint(entry, segment, ops); }
        else this.tick(entry, ops);
      }
      for (const [key, entry] of this.hosts) if (!keep.has(key)) { entry.host.remove(); this.hosts.delete(key); }
      if (live && !this.ticker) this.ticker = setInterval(() => this.render(), 1000);
      if (!live && this.ticker) { clearInterval(this.ticker); this.ticker = 0; }
    }

    /** Store record when known; otherwise only what the transcript proves (a delivered result). */
    toOp(item) {
      const stored = this.ops.get(item.id);
      if (stored) return stored;
      const r = item.result;
      const state = item.provisional ? 'detected' : !r ? 'unknown' : r.status === 'ok' ? 'done' : r.status === 'rejected' ? 'rejected' : 'error';
      let summary = r ? { text: r.body } : null;
      if (r) { try { const json = JSON.parse(r.body); if (json && typeof json === 'object') summary = { ...summary, exitCode: json.exitCode ?? null, stdout: json.stdout, stderr: json.stderr, available: json.available, files: Array.isArray(json.files) ? json.files : undefined, diff: typeof json.diff === 'string' ? json.diff : undefined, batch: Array.isArray(json.results) ? json.results.map((r) => ({ callId: r.callId ?? null, name: r.name ?? null, status: r.status ?? 'ok', error: r.error ?? null })) : undefined, commandState: json.command?.state, success: json.command?.success, ...(json.command ? { exitCode: json.command.exitCode ?? null } : {}) }; } catch { /* plain text */ } }
      return { id: item.id, name: item.call?.name ?? 'mcp_call', args: item.call?.arguments ?? {}, state, delivery: r ? 'delivered' : null, summary, legacy: true, provisional: item.provisional };
    }

    paint(entry, segment, ops) {
      const { root } = entry, key = segment.key;
      const active = ops.some((op) => ACTIVE.has(op.state));
      const waiting = ops.some((op) => op.state === 'approval');
      const errors = ops.filter(failed).length;
      const open = this.open.has(key) ? this.open.get(key) : active || waiting;
      root.replaceChildren();
      const head = el('button', root, { type: 'button', class: 'head' + (active ? ' live' : ''), 'aria-expanded': String(open) });
      const mark = el('span', head, { class: 'mark' }); mark.append(WMB.ui.icon('lumen', { size: 16 })); el('span', head, { class: 'brand' }, 'Lumen Link');
      const real = ops.filter((op) => !op.provisional);
      const execution = executionTime(real);
      const label = el('span', head, { class: 'title' }, ` · ${active ? 'работает' : count(real.length, 'действие', 'действия', 'действий')}${!active && execution != null ? ' · выполнение ' + seconds(execution) : ''}`);
      if (errors && !active) el('span', label, { class: 'err' }, ` · ${count(errors, 'ошибка', 'ошибки', 'ошибок')}`);
      svg('chevron', head).classList.add('chev');
      head.onclick = () => {
        this.open.set(key, !open); entry.sig = '';
        try { sessionStorage.setItem('lumen:log-open', JSON.stringify(Object.fromEntries([...this.open].slice(-200)))); } catch { /* storage blocked */ }
        this.render();
      };
      if (!open) {
        // Collapsed: errors and pending approvals stay visible.
        for (const op of ops) if (op.state === 'approval' || (failed(op) && !active)) this.row(root, { group: false, ops: [op] }, key);
        return;
      }
      const list = el('ol', root);
      for (const row of rows(ops)) this.row(el('li', list), row, key);
      const timing = groupTiming(real);
      if (!active && timing && timing.elapsed !== execution) {
        el('div', root, { class: 'meta' }, `От первого запроса до последнего результата ${seconds(timing.elapsed)}${timing.between ? ' · между вызовами ' + seconds(timing.between) : ''}`);
      }
    }

    row(parent, row, key) {
      const op = row.ops.at(-1), first = row.ops[0];
      const fail = !row.group && failed(op);
      const anyActive = row.ops.some((o) => ACTIVE.has(o.state));
      const id = `${key}:${first.id}`;
      const details = el('details', parent, { class: 'row' + (fail ? ' fail' : '') + (op.state === 'approval' ? ' wait' : '') });
      details.open = this.details.has(id);
      details.addEventListener('toggle', () => {
        if (this.destroyed || !details.isConnected) return;
        if (details.open) { this.details.add(id); this.fill(body, row); } else this.details.delete(id);
      });
      const summary = el('summary', details);
      const mark = el('span', summary, { class: 'state' });
      if (anyActive && op.state === 'running') el('span', mark, { class: 'spin', role: 'img', 'aria-label': 'выполняется' });
      else svg(op.state === 'approval' ? 'shield' : fail ? 'error' : ['rejected', 'cancelled'].includes(op.state) ? 'stop' : row.group ? 'read' : kindOf(op.name), mark);
      const title = row.group ? groupTitle(row.ops) : describe(op);
      const suffix = row.group ? null : outcome(op);
      el('span', summary, { class: 'title' }, title + (suffix ? ` · ${suffix}` : '') + (anyActive && op.state === 'running' ? '…' : ''));
      const time = executionTime(row.ops);
      const meta = el('span', summary, { class: 'meta', 'data-elapsed': first.id }, time == null ? '' : seconds(time));
      meta.dataset.ops = row.ops.map((o) => o.id).join(' ');
      const body = el('div', details, { class: 'body' });
      if (details.open) this.fill(body, row);
      if (op.state === 'approval' && !op.legacy) {
        const preview = el('div', parent, { class: 'preview' });
        el('pre', preview, {}, short(JSON.stringify(op.args ?? {}, null, 2), 1200));
        const actions = el('div', parent, { class: 'actions', role: 'group', 'aria-label': 'Подтверждение действия' });
        const no = el('button', actions, { type: 'button' }); el('span', no, {}, 'Отменить'); no.onclick = () => this.approve(op.id, false);
        const yes = el('button', actions, { type: 'button', class: 'primary' }); el('span', yes, {}, 'Разрешить'); yes.onclick = () => this.approve(op.id, true);
      }
    }

    /** Progressive disclosure: details are built only when a row is opened. */
    fill(body, row) {
      body.replaceChildren();
      if (row.group && row.ops.length > 1) {
        for (const op of row.ops) el('span', body, { class: 'sub' + (failed(op) ? ' fail' : '') }, describe(op) + (outcome(op) ? ` · ${outcome(op)}` : ''));
        return;
      }
      const op = row.ops[0], a = op.args ?? {}, s = op.summary ?? {};
      if (op.name === 'run_job') el('pre', body, {}, '$ ' + command(a));
      else if (a.path) el('p', body, {}, a.path);
      else if (a.query) el('p', body, {}, `«${a.query}»${a.pathPrefix ? ' в ' + a.pathPrefix : ''}`);
      if (op.error) el('p', body, { class: 'err' }, op.error);
      if (s.exitCode != null) el('p', body, {}, `exit code ${s.exitCode}${s.durationMs != null ? ' · ' + seconds(s.durationMs) : ''}${s.timedOut ? ' · превышено время' : ''}`);
      if (s.stdout) el('pre', body, {}, s.stdout);
      if (s.stderr) el('pre', body, {}, s.stderr);
      if (s.batch?.length) for (const r of s.batch) el('span', body, { class: 'sub' + (r.status === 'error' ? ' fail' : '') }, `${r.callId ?? ''} ${r.name ?? ''} · ${r.status}${r.error ? ' · ' + r.error : ''}`.trim());
      if (s.files?.length) for (const f of s.files) el('span', body, { class: 'sub' }, `${f.operation ? f.operation + ' · ' : ''}${f.path}`);
      if (s.diff) el('pre', body, {}, s.diff);
      if (op.delivery === 'unknown') el('p', body, { class: 'err' }, 'Результат сохранён, но его доставка в ChatGPT не подтверждена. Команда повторно не запускается.');
      const tech = el('details', body); el('summary', tech, {}, 'Технические данные');
      tech.addEventListener('toggle', () => {
        if (!tech.open || tech.childElementCount > 1) return;
        const timings = op.createdAt == null ? {} : { timingMs: {
          beforeStart: interval(op.createdAt, op.startedAt), execution: interval(op.startedAt, op.finishedAt),
          untilDeliveryConfirmed: interval(op.finishedAt, op.deliveredAt),
        } };
        el('pre', tech, {}, JSON.stringify({ server: op.server ?? 'gpt_agent', name: op.name, arguments: a, state: op.state, delivery: op.delivery, id: op.id, ...timings }, null, 2));
        if (s.text) el('pre', tech, {}, s.text);
      });
    }

    /** Live elapsed time of running operations without rebuilding the rows. */
    tick(entry, ops) {
      for (const meta of entry.root.querySelectorAll('[data-elapsed]')) {
        const ids = meta.dataset.ops.split(' ');
        const list = ops.filter((op) => ids.includes(op.id));
        if (!list.some((op) => op.state === 'running')) continue;
        const total = list.reduce((sum, op) => sum + (duration(op) ?? 0), 0);
        meta.textContent = seconds(total);
      }
    }
  }
  WMB.WorkLog = WorkLog;
  WMB.workLogText = { describe, outcome, rows, groupTitle };
})();
