/**
 * Lumen Link panel: one compact row above the ChatGPT composer, a contextual popover for this chat, the message
 * queue next to the composer and the Lumen Signal glow around the composer. Everything lives in one Shadow DOM;
 * nothing React owns is restyled or moved. Data comes from the core (Conversation, Queue, Sessions, Operations).
 */
(() => {
  const WMB = globalThis.WMB;
  const ui = WMB.ui;
  const css = `${ui.css}
:host{all:initial;position:relative;display:block;box-sizing:border-box;width:100%;min-width:0;margin:0 auto 6px;flex:none;grid-column:1 / -1;z-index:1;
 font-family:var(--l-font,system-ui,sans-serif);font-size:var(--l-text);line-height:var(--l-leading);color:var(--l-fg);-webkit-font-smoothing:antialiased}
*{box-sizing:border-box}
button,select,input{font:inherit;color:inherit;margin:0}
button{cursor:pointer;background:none;border:0;padding:0;-webkit-tap-highlight-color:transparent}
button:disabled,select:disabled{opacity:.45;cursor:default}
:is(button,select,input,summary,[tabindex]):focus-visible{outline:2px solid var(--l-accent);outline-offset:2px}
.ellipsis{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.muted{color:var(--l-fg-2)}.faint{color:var(--l-fg-3)}

/* Compact row */
.bar{display:flex;align-items:center;gap:2px;min-height:32px;padding:0 2px}
.heading{display:flex;align-items:center;gap:8px;flex:1 1 auto;min-width:0;height:32px;padding:0 8px;border-radius:var(--l-r-m);text-align:left;transition:background var(--l-dur) var(--l-ease)}
.heading:hover,.open .heading{background:var(--l-hover)}
.mark{color:var(--l-fg);display:grid;place-items:center;position:relative}
.mark::after{content:"";position:absolute;inset:-3px;border-radius:50%;background:radial-gradient(closest-side,rgb(var(--l-glow-1)/.35),transparent);opacity:0;transition:opacity 400ms var(--l-ease)}
:host([data-signal=ready]) .mark::after,:host([data-signal=working]) .mark::after,:host([data-signal=waiting]) .mark::after{opacity:1}
.brand{font-weight:500;white-space:nowrap;font-size:var(--l-text)}
.status{display:flex;align-items:center;gap:6px;min-width:0;color:var(--l-fg-2);font-size:var(--l-small);line-height:var(--l-small-leading)}
.status::before{content:"·";color:var(--l-fg-3)}
.status.failed{color:var(--l-danger)}.status.attention{color:var(--l-warn)}
.spin{width:12px;height:12px;flex:none;border-radius:50%;border:1.5px solid var(--l-line);border-top-color:var(--l-accent);animation:spin .9s linear infinite}
.chip{display:inline-flex;align-items:center;gap:6px;max-width:42%;height:32px;padding:0 10px;border-radius:var(--l-r-m);color:var(--l-fg-2);font-size:var(--l-small);transition:background var(--l-dur) var(--l-ease),color var(--l-dur)}
.chip:hover{background:var(--l-hover);color:var(--l-fg)}
.chip.empty{color:var(--l-fg-3)}
.toggle{display:grid;place-items:center;width:32px;height:32px;border-radius:var(--l-r-m);color:var(--l-fg-2)}
.toggle:hover{background:var(--l-hover);color:var(--l-fg)}
.toggle .l-icon{transition:transform var(--l-dur) var(--l-ease)}.open .toggle .l-icon{transform:rotate(180deg)}
.hint{flex:none;font-size:var(--l-small);color:var(--l-accent);padding:0 6px;white-space:nowrap}
.follow{display:inline-flex;align-items:center;justify-content:center;gap:6px;flex:none;height:30px;padding:0 9px;border:1px solid var(--l-line);border-radius:var(--l-r-m);color:var(--l-fg-2);font-size:var(--l-small);white-space:nowrap;transition:background var(--l-dur),color var(--l-dur),border-color var(--l-dur)}
.follow:hover:not(:disabled){background:var(--l-hover);color:var(--l-fg)}
.follow[aria-pressed=true]{color:var(--l-accent);border-color:color-mix(in srgb,var(--l-accent) 32%,var(--l-line))}
.follow:disabled{opacity:.45}

/* Lumen Signal: an outer glow that follows the composer shape. It is a separate layer (no style is added to the
   composer), shadow only outside the box, pointer-events none, opacity-only animation. */
.signal{position:absolute;pointer-events:none;border-radius:28px;opacity:0;transition:opacity 520ms var(--l-ease);z-index:-1;
 box-shadow:0 0 0 1px rgb(var(--l-glow-2)/.16),0 0 14px 0 rgb(var(--l-glow-1)/.16),0 6px 34px 2px rgb(var(--l-glow-2)/.10),0 0 64px 6px rgb(var(--l-glow-3)/.05)}
.signal::after{content:"";position:absolute;inset:0;border-radius:inherit;opacity:0;transition:opacity 700ms var(--l-ease);
 box-shadow:0 0 0 1px rgb(var(--l-glow-2)/.26),0 0 22px 2px rgb(var(--l-glow-1)/.26),0 10px 48px 4px rgb(var(--l-glow-2)/.16),0 0 90px 10px rgb(var(--l-glow-3)/.08)}
:host([data-signal=connecting]) .signal{opacity:.45}
:host([data-signal=connected]) .signal{opacity:.4}
:host([data-signal=ready]) .signal{opacity:1}
:host([data-signal=waiting]) .signal{opacity:1}:host([data-signal=waiting]) .signal::after{opacity:.55}
:host([data-signal=working]) .signal{opacity:1}:host([data-signal=working]) .signal::after{opacity:1;animation:breathe 3.6s ease-in-out infinite}
.signal.hidden{display:none}
@keyframes breathe{0%,100%{opacity:.55}50%{opacity:1}}
@keyframes spin{to{transform:rotate(360deg)}}

/* Queue next to the composer */
.queue{margin:0 0 6px;padding:6px;border:1px solid var(--l-line);border-radius:var(--l-r-l);background:var(--l-surface)}
.queue-head{display:flex;align-items:center;gap:8px;padding:2px 6px 4px;color:var(--l-fg-2);font-size:var(--l-small)}
.queue-head .grow{flex:1;min-width:0}
.queue ol{list-style:none;margin:0;padding:0;max-height:132px;overflow:auto;overscroll-behavior:contain}
.qitem{display:flex;align-items:center;gap:8px;min-height:36px;padding:0 4px 0 8px;border-radius:var(--l-r-m)}
.qitem:hover,.qitem:focus-within{background:var(--l-hover)}
.qitem .text{flex:1;min-width:0}
.qitem .badge{flex:none;font-size:12px;color:var(--l-fg-3)}
.qitem.unknown .badge,.qitem.failed .badge{color:var(--l-warn)}
.qitem textarea{flex:1;min-width:0;min-height:30px;max-height:120px;padding:5px 8px;border:1px solid var(--l-line);border-radius:var(--l-r-s);background:transparent;outline:none;resize:none;font:inherit;line-height:20px;field-sizing:content}
.qitem textarea:focus{border-color:var(--l-accent)}
.notice{margin:4px 10px 0;padding:6px 10px;border-radius:var(--l-r-s);background:color-mix(in srgb,var(--l-warn) 9%,transparent);color:var(--l-fg);font-size:var(--l-small);line-height:var(--l-small-leading)}
.qactions{display:flex;gap:0;flex:none;opacity:.0;transition:opacity var(--l-dur)}
.qitem:hover .qactions,.qitem:focus-within .qactions,.qitem.unknown .qactions,.qitem.failed .qactions{opacity:1}

/* Buttons */
.icon-btn{display:inline-grid;place-items:center;width:30px;height:30px;border-radius:var(--l-r-s);color:var(--l-fg-2)}
.icon-btn:hover:not(:disabled){background:var(--l-hover);color:var(--l-fg)}
.btn{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 12px;border-radius:999px;color:var(--l-fg);border:1px solid var(--l-line);background:var(--l-surface);white-space:nowrap;font-size:var(--l-small)}
.btn:hover:not(:disabled){background:var(--l-hover)}
.btn.primary{background:var(--l-fg);color:var(--l-bg);border-color:transparent}
.btn.primary:hover:not(:disabled){background:color-mix(in srgb,var(--l-fg) 85%,var(--l-bg))}
.btn.quiet{border-color:transparent;background:transparent;color:var(--l-fg-2)}
.btn.quiet:hover:not(:disabled){color:var(--l-fg)}

/* Popover */
.reveal{display:grid;grid-template-rows:1fr;opacity:0;visibility:hidden;width:min(var(--ll-popover-width,420px),100%);border:0;border-radius:var(--l-r-l);background:var(--l-surface);color:var(--l-fg);
 box-shadow:0 8px 12px rgba(0,0,0,.08),0 0 1px rgba(0,0,0,.62);overflow:hidden;transition:opacity 140ms var(--l-ease),visibility 160ms,transform 160ms var(--l-ease);transform:translateY(4px);
 position:absolute;right:0;bottom:calc(100% + 6px);pointer-events:none;font-size:var(--l-text);line-height:var(--l-leading)}
:host([data-dark]) .reveal{box-shadow:0 8px 16px rgba(0,0,0,.4),0 0 0 1px rgba(255,255,255,.1)}
.open .reveal{opacity:1;visibility:visible;transform:none;pointer-events:auto}
.panel.suppressed .reveal{opacity:0;visibility:hidden;pointer-events:none}
.reveal[popover]{position:fixed;margin:0;padding:0;max-width:none;max-height:none;right:auto;inset-block-start:auto}
.reveal[popover]:not(:popover-open){display:none}
.reveal[popover]::backdrop{background:transparent;pointer-events:none}
.clip{overflow:hidden;min-height:0}
.content{max-height:var(--ll-available,420px);overflow:auto;overscroll-behavior:contain;padding:6px;scrollbar-width:thin}
.section{padding:2px 0}
.section+.section{border-top:1px solid var(--l-line);margin-top:4px;padding-top:6px}
.row{display:flex;align-items:center;gap:10px;min-height:44px;padding:6px 10px;border-radius:var(--l-r-m)}
.row>.l-icon{color:var(--l-fg-2)}
.grow{flex:1;min-width:0}
.caption{font-size:var(--l-small);line-height:var(--l-small-leading);color:var(--l-fg-2)}
.value{display:block}
.workspace-name{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.select-wrap{position:relative;flex:none}
.select-wrap select{appearance:none;height:32px;padding:0 28px 0 10px;border:0;border-radius:var(--l-r-s);background:transparent;cursor:pointer;font-size:var(--l-small);color:var(--l-fg)}
.select-wrap:hover select{background:var(--l-hover)}
.select-wrap>.l-icon{position:absolute;right:8px;top:8px;pointer-events:none;color:var(--l-fg-2)}
option{background:var(--l-surface);color:var(--l-fg)}
.note{padding:0 10px 6px 38px;font-size:var(--l-small);line-height:var(--l-small-leading);color:var(--l-fg-3)}
.project-editor{padding:2px 10px 10px 38px}
.project-editor textarea{display:block;width:100%;min-height:112px;max-height:240px;padding:9px 10px;border:1px solid var(--l-line);border-radius:var(--l-r-m);background:var(--l-bg);color:var(--l-fg);font:inherit;font-size:var(--l-small);line-height:1.55;resize:vertical;outline:none}
.project-editor textarea:focus{border-color:var(--l-accent);box-shadow:0 0 0 1px color-mix(in srgb,var(--l-accent) 18%,transparent)}
.project-meta{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:5px 1px 8px;color:var(--l-fg-3);font-size:12px}
.project-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.project-state{margin:0 0 7px;font-size:var(--l-small);color:var(--l-fg-2);overflow-wrap:anywhere}
.project-state.error{padding:0;background:none;color:var(--l-danger)}
details>summary{display:flex;align-items:center;gap:10px;min-height:40px;padding:0 10px;border-radius:var(--l-r-m);cursor:pointer;list-style:none;color:var(--l-fg)}
details>summary::-webkit-details-marker{display:none}
details>summary:hover{background:var(--l-hover)}
details>summary>.l-icon:first-child{color:var(--l-fg-2)}
details>summary>.chev{margin-left:auto;color:var(--l-fg-3);transition:transform var(--l-dur) var(--l-ease)}
details[open]>summary>.chev{transform:rotate(90deg)}
.summary-text{flex:1;min-width:0}
.details-body{padding:2px 10px 8px 38px;color:var(--l-fg-2);font-size:var(--l-small);line-height:var(--l-small-leading)}
.details-body p{margin:4px 0;overflow-wrap:anywhere}
pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:160px;overflow:auto;font:12px/18px var(--l-mono);padding:8px 10px;margin:6px 0;background:var(--l-hover);border-radius:var(--l-r-m);color:var(--l-fg)}
ol.history{list-style:none;margin:4px 0 0;padding:0}
ol.history li{display:flex;align-items:baseline;gap:10px;padding:3px 0;overflow-wrap:anywhere}
time{font-size:12px;color:var(--l-fg-3);flex:none;font-variant-numeric:tabular-nums}
.approval{margin:2px 0 6px;padding:10px;border-radius:var(--l-r-m);background:color-mix(in srgb,var(--l-warn) 8%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--l-warn) 30%,transparent)}
.approval-title{display:flex;align-items:center;gap:8px;font-weight:500;color:var(--l-fg)}
.approval-title .l-icon{color:var(--l-warn)}
.actions{display:flex;gap:6px;justify-content:flex-end;flex-wrap:wrap;margin-top:8px}
.error{margin:2px 0 6px;padding:8px 10px;border-radius:var(--l-r-m);background:color-mix(in srgb,var(--l-danger) 7%,transparent);color:var(--l-danger)}
.error summary{min-height:28px;padding:0;color:var(--l-danger)}.error summary:hover{background:transparent}
.error .details-body{padding:4px 0 0}
.sessions{list-style:none;margin:0;padding:0}
.session{display:flex;align-items:center;gap:10px;width:100%;min-height:44px;padding:6px 10px;border-radius:var(--l-r-m);text-align:left}
.session:hover{background:var(--l-hover)}
.session .kind{flex:none;font-size:12px;color:var(--l-fg-3)}
.state{flex:none;font-size:12px;color:var(--l-fg-2)}
.state.bad{color:var(--l-danger)}.state.live{color:var(--l-accent)}
.session-view .head{display:flex;align-items:center;gap:8px;padding:4px 4px 6px}
.session-view .where{padding:0 10px;font-size:var(--l-small);color:var(--l-fg-2)}
.session-view .where b{font-weight:500;color:var(--l-fg)}
.terminal{margin:6px 4px;height:220px;max-height:min(220px,40vh);overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font:12px/18px var(--l-mono);padding:10px;border-radius:var(--l-r-m);background:var(--l-hover);color:var(--l-fg);user-select:text}
.session-view .meta{display:flex;gap:12px;flex-wrap:wrap;padding:0 10px;font-size:12px;color:var(--l-fg-2)}
.empty{color:var(--l-fg-3);padding:6px 10px;font-size:var(--l-small)}
/* Narrow: the mark stays, the brand word and the project name give way to the status (full name in the chip tooltip and the panel). */
@media(max-width:520px){.brand{display:none}.chip>.ellipsis{display:none}.chip{max-width:none;padding:0 8px}.hint{display:none}.follow{width:30px;padding:0}.follow>span{display:none}.content{padding:4px}.row{padding:6px 8px}.heading{padding:0 6px}.project-editor{padding-left:34px;padding-right:6px}}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}
`;
  function element(tag, text, parent, attrs = {}) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    for (const [key, value] of Object.entries(attrs)) if (value != null) node.setAttribute(key, value);
    parent?.append(node);
    return node;
  }
  const icon = (name, parent, size = 18, className = '') => { const svg = ui.icon(name, { size, className }); parent.append(svg); return svg; };
  const baseName = (p) => String(p ?? '').split(/[\\/]/).filter(Boolean).pop() || '';
  const QUEUE_LABEL = { pending: 'в очереди', sending: 'отправляется', failed: 'не отправлено', unknown: 'исход неизвестен' };
  const SESSION_STATE = { starting: 'запуск', ready: 'готова', busy: 'выполняет', exited: 'завершена', failed: 'ошибка', closed: 'закрыта', host_key_rejected: 'ключ сервера отклонён', auth_required: 'нужна авторизация', disconnected: 'соединение потеряно' };
  const PERMISSION_TITLES = [['ask', 'С подтверждением'], ['allow', 'Автоматически'], ['deny', 'Запрещено']];

  class Widget {
    constructor(handlers) {
      this.handlers = handlers; this.model = {}; this.approvals = []; this.open = false;
      this.projectInstructionsDraft = ''; this.projectInstructionsRoot = null; this.projectInstructionsDirty = false; this.projectInstructionsStatus = 'saved'; this.projectInstructionsError = '';
      this.disclosures = new Set(); this.host = document.createElement('div'); this.host.dataset.gptAgentPanel = '';
      this.shadow = this.host.attachShadow({mode: 'open'});
      element('style', css, this.shadow);
      this.panel = element('section', '', this.shadow, {class: 'panel', 'aria-label': 'Lumen Link — локальный агент'});
      this.queueBox = element('div', null, this.panel, {class: 'queue', hidden: ''});
      this.bar = element('div', '', this.panel, {class: 'bar'});
      this.heading = element('button', '', this.bar, {type: 'button', class: 'heading', 'aria-controls': 'll-body', 'aria-expanded': 'false'});
      this.heading.dataset.focus = 'expand'; this.heading.onclick = () => this.setOpen(!this.open);
      this.hint = element('span', null, this.bar, {class: 'hint', hidden: ''});
      this.followButton = element('button', null, this.bar, {type: 'button', class: 'follow', 'aria-label': 'Следить за новым содержимым', 'aria-pressed': 'false', title: 'Следить за новым содержимым'});
      this.followButton.onclick = () => this.handlers.onToggleFollow?.();
      this.chip = element('button', null, this.bar, {type: 'button', class: 'chip'}); this.chip.dataset.focus = 'project-chip';
      this.chip.onclick = () => this.handlers.onChooseWorkspace?.();
      this.toggleButton = element('button', null, this.bar, {type: 'button', class: 'toggle', tabindex: '-1', 'aria-hidden': 'true'});
      icon('chevronUp', this.toggleButton, 18); this.toggleButton.onclick = () => this.setOpen(!this.open);
      this.reveal = element('div', '', this.panel, {class: 'reveal', id: 'll-body'});
      this.signal = element('div', null, this.panel, {class: 'signal', 'aria-hidden': 'true'});
      // Top-layer popovers escape overflow clipping in ChatGPT's dock, without portalling into or changing any
      // React-owned container.
      this.topLayer = typeof this.reveal.showPopover === 'function';
      if (this.topLayer) this.reveal.setAttribute('popover', 'manual');
      this.content = element('div', '', element('div', '', this.reveal, {class: 'clip'}), {class: 'content'});
      this.session = { id: null, text: '', from: null, follow: true, reading: false };
      this.mount = () => this.mountAtComposer();
      this.scheduleMount = () => { if (!this.destroyed && !this.frame) this.frame = requestAnimationFrame(() => { this.frame = 0; this.mount(); }); };
      const relevant = record => {
        const node = record.target.nodeType === 1 ? record.target : record.target.parentElement;
        return !node?.closest?.('[data-message-author-role], [data-turn-key], [data-lumen-owned]');
      };
      this.observer = new MutationObserver(records => { if (records.some(relevant)) this.scheduleMount(); });
      this.observer.observe(document.body, {childList: true, subtree: true, attributes: true, attributeFilter: ['aria-expanded', 'aria-hidden', 'hidden']});
      this.themeObserver = new MutationObserver(this.scheduleMount);
      this.themeObserver.observe(document.documentElement, {attributes: true, attributeFilter: ['class', 'data-theme', 'style']});
      this.themeObserver.observe(document.body, {attributes: true, attributeFilter: ['class', 'data-theme', 'style']});
      this.resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(this.scheduleMount) : null;
      globalThis.addEventListener('resize', this.scheduleMount);
      globalThis.visualViewport?.addEventListener('resize', this.scheduleMount);
      globalThis.visualViewport?.addEventListener('scroll', this.scheduleMount);
      document.addEventListener('scroll', this.scheduleMount, true);
      this.onOutsidePointer = event => {
        if (this.open && !this.visibleApproval() && !event.composedPath().includes(this.host)) this.setOpen(false);
      };
      document.addEventListener('pointerdown', this.onOutsidePointer, true);
      this.media = globalThis.matchMedia?.('(prefers-color-scheme: dark)'); this.media?.addEventListener('change', this.scheduleMount);
      this.shadow.addEventListener('keydown', event => {
        if (event.key === 'Escape' && this.open) {
          event.stopPropagation();
          if (this.session.id) { this.closeSession(); return; }
          const shown = this.visibleApproval(); if (shown) { this.approvals.splice(this.approvals.indexOf(shown), 1); shown.resolve(false); }
          this.setOpen(false); this.heading.focus({preventScroll: true});
        }
      });
      this.render(); this.mount();
    }

    // ───────────── Placement next to the composer ─────────────
    mountAtComposer() {
      if (this.routePath && this.routePath !== location.pathname && this.open && !this.approvals.length) this.setOpen(false);
      this.routePath = location.pathname;
      const input = [...document.querySelectorAll('#prompt-textarea, #mobile-composer-prompt, textarea[name="prompt-textarea"], .ProseMirror[contenteditable="true"]')]
        .find(node => {
          if (node.closest('[data-message-author-role], [data-turn-key], [hidden], [aria-hidden="true"]')) return false;
          for (let parent = node; parent && parent !== document.body; parent = parent.parentElement) {
            const style = getComputedStyle(parent);
            if (style.display === 'none' || style.visibility === 'hidden') return false;
          }
          return true;
        });
      if (!input) { this.host.remove(); return; }
      let composer = input.closest('form');
      if (!composer) {
        for (let parent = input.parentElement, depth = 0; parent && parent !== document.body && depth < 12; parent = parent.parentElement, depth++) {
          if (parent.querySelector('button') && getComputedStyle(parent).display !== 'contents') { composer = parent; break; }
        }
      }
      if (!composer || composer === document.body) { this.host.remove(); return; }
      let anchor = composer;
      while (anchor.parentElement && getComputedStyle(anchor.parentElement).display === 'contents') anchor = anchor.parentElement;
      // Avoid placing a sibling into the horizontal row used by some composer variants.
      while (anchor.parentElement && anchor.parentElement !== document.body) {
        const parentStyle = getComputedStyle(anchor.parentElement);
        if (parentStyle.display === 'contents' || (parentStyle.display === 'flex' && parentStyle.flexDirection.startsWith('row'))) anchor = anchor.parentElement;
        else break;
      }
      if (this.host.nextElementSibling !== anchor) anchor.before(this.host);
      if (this.composer !== composer) { this.resizeObserver?.disconnect(); this.resizeObserver?.observe(composer); this.composer = composer; }
      const cs = getComputedStyle(composer), text = getComputedStyle(input);
      const opaque = color => color && color !== 'transparent' && color !== 'rgba(0, 0, 0, 0)';
      let surface = composer;
      while (surface.parentElement && !opaque(getComputedStyle(surface).backgroundColor)) surface = surface.parentElement;
      const bg = getComputedStyle(surface).backgroundColor;
      const rgb = bg.match(/[\d.]+/g)?.slice(0, 3).map(Number);
      const dark = opaque(bg) && rgb?.length === 3 ? (rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722) < 128 : document.documentElement.classList.contains('dark') || cs.colorScheme === 'dark' || this.media?.matches;
      const values = {bg: opaque(bg) ? bg : dark ? '#212121' : '#ffffff', fg: text.color || cs.color || (dark ? '#ffffff' : '#0d0d0d'), font: cs.fontFamily || text.fontFamily};
      for (const [key, value] of Object.entries(values)) if (this.host.style.getPropertyValue('--ll-' + key) !== value) this.host.style.setProperty('--ll-' + key, value);
      for (const [key, value] of [['--l-bg', values.bg], ['--l-fg', values.fg], ['--l-font', values.font]]) if (this.host.style.getPropertyValue(key) !== value) this.host.style.setProperty(key, value);
      this.host.toggleAttribute('data-dark', dark);
      const width = composer.getBoundingClientRect().width;
      if (width > 0) this.host.style.maxWidth = `${width}px`;
      this.host.style.colorScheme = dark ? 'dark' : 'light';
      this.layoutAtComposer(composer);
    }
    layoutAtComposer(composer) {
      const viewport = globalThis.visualViewport;
      const vTop = viewport?.offsetTop || 0, vLeft = viewport?.offsetLeft || 0;
      const vWidth = viewport?.width || globalThis.innerWidth;
      const vHeight = viewport?.height || globalThis.innerHeight;
      const rect = composer.getBoundingClientRect(), rail = this.host.getBoundingClientRect();
      // Signal follows the composer box exactly; it never changes the composer itself.
      if (rect.width > 0) {
        const radius = getComputedStyle(composer).borderRadius || '28px';
        const s = this.signal.style;
        const next = { left: rect.left - rail.left + 'px', top: rect.top - rail.top + 'px', width: rect.width + 'px', height: rect.height + 'px', borderRadius: radius };
        for (const [k, v] of Object.entries(next)) if (s[k] !== v) s[k] = v;
      }
      const width = Math.max(0, Math.min(420, rail.width || rect.width || vWidth - 24, vWidth - 24));
      const left = Math.max(vLeft + 12, Math.min(rail.right - width, vLeft + vWidth - width - 12));
      let ceiling = vTop + 12;
      for (const header of document.querySelectorAll('header, [role="banner"]')) {
        const r = header.getBoundingClientRect(), style = getComputedStyle(header);
        if (['fixed', 'sticky'].includes(style.position) && r.bottom > ceiling && r.top <= vTop + 80 && r.right > left && r.left < left + width) ceiling = r.bottom + 8;
      }
      const top = rail.top + (this.queueBox.hidden ? 0 : this.queueBox.getBoundingClientRect().height);
      const available = Math.max(0, Math.min(520, vHeight * .7, rail.top - ceiling - 12));
      this.host.style.setProperty('--ll-popover-width', width + 'px');
      this.host.style.setProperty('--ll-available', Math.max(0, available - 12) + 'px');
      // Composer and chat keep their geometry; only a bounded popover floats above the rail.
      const popupTop = rail.top - available - 8;
      const intersects = r => r.width > 0 && r.height > 0 && r.left < left + width && r.right > left && r.top < rail.top && r.bottom > popupTop;
      const visible = node => {
        const style = getComputedStyle(node);
        return style.display !== 'none' && style.visibility !== 'hidden' && !node.closest('[hidden], [aria-hidden="true"]');
      };
      const nativeMenu = [...composer.querySelectorAll('[aria-expanded="true"]')].some(visible);
      const overlay = [...document.querySelectorAll('[role="dialog"], [role="menu"], [role="listbox"], [role="tooltip"], [popover]:popover-open')]
        .some(node => !this.host.contains(node) && node !== this.reveal && visible(node) && (node.getAttribute('aria-modal') === 'true' || intersects(node.getBoundingClientRect())));
      // ChatGPT menus have priority, except that a pending approval of this chat stays reachable.
      const suppressed = (nativeMenu || overlay || available < 96 || width < 200) && !this.visibleApproval();
      this.panel.classList.toggle('suppressed', suppressed);
      this.reveal.inert = !this.open || suppressed;
      this.reveal.setAttribute('aria-hidden', String(!this.open || suppressed));
      if (this.topLayer) {
        this.reveal.style.left = left + 'px';
        this.reveal.style.width = width + 'px';
        this.reveal.style.top = 'auto';
        this.reveal.style.bottom = Math.max(0, globalThis.innerHeight - top + 6) + 'px';
        const showing = this.reveal.matches(':popover-open');
        if (this.open && !suppressed && !showing) { try { this.reveal.showPopover(); } catch { /* React may replace the composer mid-frame. */ } }
        else if ((!this.open || suppressed) && showing) this.reveal.hidePopover();
      }
    }
    destroy() {
      this.destroyed = true;
      if (this.topLayer && this.reveal.matches(':popover-open')) this.reveal.hidePopover();
      this.observer.disconnect(); this.themeObserver.disconnect(); this.resizeObserver?.disconnect();
      this.media?.removeEventListener('change', this.scheduleMount);
      globalThis.removeEventListener('resize', this.scheduleMount);
      globalThis.visualViewport?.removeEventListener('resize', this.scheduleMount);
      globalThis.visualViewport?.removeEventListener('scroll', this.scheduleMount);
      document.removeEventListener('scroll', this.scheduleMount, true);
      document.removeEventListener('pointerdown', this.onOutsidePointer, true);
      cancelAnimationFrame(this.frame); this.cancelApprovals(); this.host.remove();
    }

    // ───────────── State ─────────────
    setOpen(open) {
      this.open = open;
      if (open && !this.session.id) { const saved = this.savedSession(); if (saved && (this.model.sessions ?? []).some(s => s.sessionId === saved)) { this.session = { id: saved, text: '', from: null, follow: true, reading: false }; this.sessionView = null; void this.readSession(); } }
      this.render(); this.scheduleMount();
    }
    savedSession() { try { return sessionStorage.getItem('lumen:session:' + (this.model.conversation ?? '')); } catch { return null; } }
    saveSession(id) { try { const key = 'lumen:session:' + (this.model.conversation ?? ''); if (id) sessionStorage.setItem(key, id); else sessionStorage.removeItem(key); } catch { /* storage blocked */ } }
    update(model) {
      if ('conversation' in model && model.conversation !== this.model.conversation) { this.session = { id: null, text: '', from: null, follow: true, reading: false }; if (this.open && !this.approvals.length) this.open = false; }
      Object.assign(this.model, model); this.render();
    }
    log(kind, message) { if (kind === 'err') { this.error = String(message); this.render(); } }
    clearDeliveryError() { if (/Очередь результатов заполнена|Не удалось передать результат|Доставка результата не подтверждена|Результат сохранён|Передача результата|Чат сменился/i.test(this.error ?? '')) { this.error = ''; this.render(); } }
    setActivity(name) { this.activity = name ? WMB.toolTitle(name) : null; this.activityStarted = name ? Date.now() : null; this.render(); }
    /** Without an argument: all approvals (Lumen Link stopped). With a conversation: only that chat's approvals. */
    cancelApprovals(conversation) {
      const cancel = conversation ? this.approvals.filter(item => !item.call.conversation || item.call.conversation === conversation) : this.approvals.slice();
      this.approvals = this.approvals.filter(item => !cancel.includes(item));
      for (const approval of cancel) approval.resolve(false); this.render();
    }
    // An approval shown in the conversation work log does not also pop the panel over the chat; the status line
    // still says it is waiting, and the same approval is available in the panel.
    requestApproval(call) { return new Promise(resolve => { this.approvals.push({call, resolve}); if (!this.inlineApprovals || !call.operationId) this.open = true; this.render(); /* Keep the user's typing focus in the composer. */ }); }
    /** Approvals belong to their conversation: another chat in this tab never shows them. */
    visibleApproval() { return this.approvals.find(item => !item.call.conversation || !this.model.conversation || item.call.conversation === this.model.conversation) ?? null; }
    /** The same approval answered from the work log in the conversation. */
    resolveApproval(operationId, value) {
      const index = this.approvals.findIndex(item => item.call.operationId === operationId);
      if (index < 0) return false;
      const [approval] = this.approvals.splice(index, 1); approval.resolve(value);
      if (!this.approvals.length) this.open = false;
      this.render(); return true;
    }

    /** Signal states: off · connecting · connected · ready · waiting · working. Errors and approvals are local. */
    signalState(m, running, ready) {
      if (m.bridgeEnabled === false || (!running && !m.bridgeBusy)) return 'off';
      if (m.bridgeBusy) return 'connecting';
      const op = m.activeOperation;
      if (op && ['running', 'detected'].includes(op.state)) return 'working';
      if (m.task?.state === 'running' || op?.state === 'approval') return 'waiting';
      return ready && m.bridge?.workspaceRoot ? 'ready' : 'connected';
    }

    button(text, fn, parent, key, glyph, kind = '') {
      const button = element('button', null, parent, {type: 'button', class: 'btn' + (kind ? ' ' + kind : '')});
      if (glyph) icon(glyph, button, 16); element('span', text, button);
      button.dataset.focus = key; button.onclick = fn; return button;
    }
    iconButton(glyph, label, fn, parent, key) {
      const button = element('button', null, parent, {type: 'button', class: 'icon-btn', 'aria-label': label, title: label});
      icon(glyph, button, 16); button.dataset.focus = key; button.onclick = fn; return button;
    }
    details(key, label, parent, glyph, meta) {
      const details = element('details', '', parent); details.dataset.disclosure = key; details.open = this.disclosures.has(key);
      details.addEventListener('toggle', () => { if (!details.isConnected) return; details.open ? this.disclosures.add(key) : this.disclosures.delete(key); if (key === 'sessions' && details.open) this.handlers.onSessions?.(); });
      const summary = element('summary', '', details); summary.dataset.focus = 'details-' + key;
      if (glyph) icon(glyph, summary, 18);
      element('span', label, summary, {class: 'summary-text ellipsis'});
      if (meta) element('span', meta, summary, {class: 'caption'});
      icon('chevronRight', summary, 16, 'chev');
      return details;
    }
    permissionSelect(parent, id, label, value, disabled, onchange) {
      const wrap = element('div', '', parent, {class: 'select-wrap'});
      const select = element('select', '', wrap, {id, 'aria-label': label}); select.dataset.focus = id;
      for (const [v, title] of PERMISSION_TITLES) element('option', title, select, {value: v});
      select.value = value; select.disabled = disabled; icon('chevronDown', wrap, 16);
      select.onchange = () => onchange(select.value);
      select.onblur = () => { if (this.renderPending) queueMicrotask(() => this.render()); };
      return select;
    }

    render() {
      this.scheduleMount?.();
      const active = this.shadow.activeElement, focus = active?.dataset.focus, scroll = this.content.scrollTop;
      for (const details of this.content.querySelectorAll('details')) details.open ? this.disclosures.add(details.dataset.disclosure) : this.disclosures.delete(details.dataset.disclosure);
      const m = this.model, running = !!m.bridge?.online && m.bridgeEnabled !== false;
      const projectRoot = m.bridge?.workspaceRoot ?? null;
      if (projectRoot !== this.projectInstructionsRoot) {
        this.projectInstructionsRoot = projectRoot;
        this.projectInstructionsDraft = m.projectInstructions?.text ?? '';
        this.projectInstructionsDirty = false;
        this.projectInstructionsStatus = 'saved';
        this.projectInstructionsError = '';
      } else if (!this.projectInstructionsDirty && m.projectInstructions) {
        this.projectInstructionsDraft = m.projectInstructions.text ?? '';
      }
      // A chat without a project has no tools by design: it is connected, not "connecting".
      const ready = running && m.servers?.some(server => server.status === 'connected') && (m.toolCount > 0 || !m.bridge?.workspaceRoot);
      const activeOp = m.activeOperation;
      const text = WMB.workLogText;
      const opLine = op => (text ? text.describe(op) + (text.outcome(op) ? ' · ' + text.outcome(op) : '') : WMB.toolTitle(op.name));
      const approval = this.visibleApproval();
      const busy = !!(m.bridgeBusy || m.bridge?.activeJob || this.activity || (activeOp && activeOp.state !== 'approval'));
      const status = m.bridgeBusy ? 'Подключение…' : approval || activeOp?.state === 'approval' ? 'Нужно подтверждение'
        : activeOp ? opLine(activeOp) + (activeOp.state === 'running' ? '…' : '')
        : this.activity || (m.bridge?.activeJob ? 'Выполняется команда' : m.task?.state === 'running' ? 'Ожидаю ChatGPT' : ready ? 'Подключён' : running ? 'Подключаю инструменты…' : m.bridge?.launcherOnline ? 'Остановлен' : 'Нет подключения');
      const project = baseName(m.bridge?.workspaceRoot);
      this.host.dataset.signal = this.signalState(m, running, ready);
      this.panel.classList.toggle('open', this.open); this.heading.setAttribute('aria-expanded', String(this.open));
      this.heading.setAttribute('aria-label', `${this.open ? 'Свернуть' : 'Раскрыть'} Lumen Link`);
      this.reveal.inert = !this.open; this.reveal.setAttribute('aria-hidden', String(!this.open));

      // Row: identity · status … project · chevron
      this.heading.replaceChildren();
      const mark = element('span', null, this.heading, {class: 'mark'}); icon('lumen', mark, 18);
      element('span', 'Lumen Link', this.heading, {class: 'brand'});
      const failed = this.error && !busy;
      const indicator = element('span', '', this.heading, {class: 'status' + (failed ? ' failed' : approval ? ' attention' : ''), role: 'status', 'aria-live': 'polite'});
      if (busy && !approval) element('span', null, indicator, {class: 'spin', 'aria-hidden': 'true'});
      element('span', failed ? 'Ошибка' : status, indicator, {class: 'ellipsis'});
      this.chip.replaceChildren(); icon('folder', this.chip, 16);
      element('span', project || 'Выбрать проект', this.chip, {class: 'ellipsis'});
      this.chip.classList.toggle('empty', !project);
      this.chip.title = m.bridge?.workspaceRoot ? `Проект этого чата: ${m.bridge.workspaceRoot}` : 'Выбрать папку проекта для этого чата';
      this.chip.disabled = !!m.bridgeBusy || !m.bridge?.launcherOnline;
      this.chip.hidden = !running; // the chat's project is known only while connected
      this.toggleButton.title = this.open ? 'Свернуть' : 'Раскрыть';
      const queueing = m.task?.state === 'running' && running;
      this.hint.hidden = !queueing; this.hint.textContent = queueing ? 'Enter — в очередь' : '';
      const follow = m.scrollFollow ?? {};
      this.followButton.disabled = !follow.available;
      this.followButton.setAttribute('aria-pressed', String(Boolean(follow.following)));
      this.followButton.setAttribute('aria-label', follow.following ? 'Приостановить автопрокрутку' : 'Следить за новым содержимым');
      this.followButton.title = follow.available ? (follow.following ? 'Автопрокрутка включена · нажмите, чтобы приостановить' : 'Автопрокрутка приостановлена · нажмите, чтобы следить') : 'Контейнер переписки пока не найден';
      this.followButton.replaceChildren();
      icon(follow.following ? 'pause' : 'arrowDown', this.followButton, 15);
      element('span', follow.following ? 'Пауза' : 'Следить', this.followButton);
      this.renderQueue(m);

      // Keep controls alive while a select is being operated; the next change/blur refreshes them.
      if (active?.tagName === 'SELECT' && this.content.childElementCount) { this.renderPending = true; return; }
      if (['INPUT', 'TEXTAREA'].includes(active?.tagName) && this.content.contains(active)) { this.renderPending = true; return; }
      this.renderPending = false;
      if (this.session.id && this.open) { this.renderSession(m); return; }
      this.content.replaceChildren();

      if (approval) {
        const card = element('div', '', this.content, {class: 'approval', role: 'group', 'aria-label': 'Подтверждение действия'});
        const title = element('div', '', card, {class: 'approval-title'}); icon('shield', title, 18); element('span', WMB.toolTitle(approval.call.name) + ' · нужно подтверждение', title);
        element('pre', JSON.stringify(approval.call.arguments ?? {}, null, 2), card);
        const row = element('div', '', card, {class: 'actions'});
        for (const [label, value, key, kind] of [['Отменить', false, 'reject', ''], ['Разрешить', true, 'approve', 'primary']]) this.button(label, () => { this.approvals.splice(this.approvals.indexOf(approval), 1); approval.resolve(value); this.render(); }, row, key, null, kind);
      }
      if (this.error) {
        const box = element('div', '', this.content, {class: 'error', role: 'alert'});
        const error = this.details('error', 'Ошибка · подробности', box, 'alert');
        const body = element('div', '', error, {class: 'details-body'});
        element('p', String(this.error), body);
        this.button('Скрыть', () => { this.error = ''; this.render(); }, body, 'dismiss', null, 'quiet');
      }

      // Project and connection
      const main = element('div', '', this.content, {class: 'section'});
      const workspace = element('div', '', main, {class: 'row'}); icon('folder', workspace, 18);
      const workspaceText = element('div', '', workspace, {class: 'grow'});
      element('div', 'Проект этого чата', workspaceText, {class: 'caption'});
      element('span', project || 'Выберите папку', workspaceText, {class: 'value workspace-name', title: m.bridge?.workspaceRoot || ''});
      const choose = this.button(project ? 'Сменить' : 'Выбрать', () => this.handlers.onChooseWorkspace?.(), workspace, 'project');
      choose.disabled = !!m.bridgeBusy || !!m.projectContextBusy || !m.bridge?.launcherOnline; choose.title = 'Выбрать папку проекта для этого чата. Уже запущенные команды продолжат работу в своей папке.';

      const savedInstructions = m.projectInstructions?.text ?? '';
      const instructionsState = this.projectInstructionsStatus === 'saving' ? 'Сохранение…'
        : this.projectInstructionsStatus === 'error' ? 'Не сохранено'
        : this.projectInstructionsDirty ? 'Есть изменения'
        : savedInstructions.trim() ? 'Активны' : 'Не заданы';
      const instructions = this.details('project-instructions', 'Инструкции проекта', main, 'file', project ? instructionsState : 'нет проекта');
      const instructionsBody = element('div', '', instructions, {class: 'project-editor'});
      if (!project) {
        element('p', 'Сначала выберите папку проекта. Инструкции будут общими для всех чатов, привязанных к этому проекту.', instructionsBody, {class: 'project-state'});
      } else {
        element('p', 'Эти правила добавляются к каждому вашему сообщению в этом проекте, включая сообщения из очереди. Они не меняют разрешения и доступ к инструментам.', instructionsBody, {class: 'project-state'});
        const editor = element('textarea', null, instructionsBody, {rows: '5', maxlength: '8000', 'aria-label': 'Инструкции проекта', placeholder: 'Например:\n• Сначала изучай связанные файлы и тесты\n• Не запускай тяжёлую сборку без отдельного разрешения\n• В отчёте указывай точные проверки и результаты'});
        editor.value = this.projectInstructionsDraft;
        editor.disabled = Boolean(m.projectContextBusy);
        editor.spellcheck = true;
        const meta = element('div', '', instructionsBody, {class: 'project-meta'});
        const count = element('span', `${editor.value.length.toLocaleString('ru-RU')} / 8 000`, meta);
        const status = element('span', this.projectInstructionsError || (this.projectInstructionsStatus === 'saving' ? 'Сохранение…' : this.projectInstructionsStatus === 'error' ? 'Ошибка сохранения' : this.projectInstructionsDirty ? 'Не сохранено' : savedInstructions.trim() ? 'Сохранено' : 'Пока пусто'), meta, {role: 'status', 'aria-live': 'polite'});
        const summaryMeta = instructions.querySelector('summary .caption');
        const actions = element('div', '', instructionsBody, {class: 'project-actions'});
        const save = this.button('Сохранить', async () => {
          if (!this.projectInstructionsDirty || this.projectInstructionsStatus === 'saving') return;
          this.projectInstructionsStatus = 'saving'; this.projectInstructionsError = '';
          save.disabled = true; clear.disabled = true; status.textContent = 'Сохранение…';
          const result = await this.handlers.onSaveProjectInstructions?.(this.projectInstructionsDraft);
          if (result?.ok) {
            this.model.projectInstructions = result.projectInstructions;
            this.projectInstructionsDraft = result.projectInstructions?.text ?? '';
            this.projectInstructionsDirty = false; this.projectInstructionsStatus = 'saved'; this.projectInstructionsError = '';
          } else {
            this.projectInstructionsStatus = 'error'; this.projectInstructionsError = result?.error ?? 'Не удалось сохранить инструкции.';
          }
          this.render();
        }, actions, 'project-instructions-save', 'check', 'primary');
        const clear = this.button('Очистить', async () => {
          if (!this.projectInstructionsDraft && !savedInstructions) return;
          this.projectInstructionsStatus = 'saving'; this.projectInstructionsError = '';
          save.disabled = true; clear.disabled = true; status.textContent = 'Очистка…';
          const result = await this.handlers.onSaveProjectInstructions?.('');
          if (result?.ok) {
            this.model.projectInstructions = result.projectInstructions;
            this.projectInstructionsDraft = ''; this.projectInstructionsDirty = false;
            this.projectInstructionsStatus = 'saved'; this.projectInstructionsError = '';
          } else {
            this.projectInstructionsStatus = 'error'; this.projectInstructionsError = result?.error ?? 'Не удалось очистить инструкции.';
          }
          this.render();
        }, actions, 'project-instructions-clear', null, 'quiet');
        save.disabled = !this.projectInstructionsDirty || this.projectInstructionsStatus === 'saving' || Boolean(m.projectContextBusy);
        clear.disabled = (!this.projectInstructionsDraft && !savedInstructions) || this.projectInstructionsStatus === 'saving' || Boolean(m.projectContextBusy);
        editor.oninput = () => {
          this.projectInstructionsDraft = editor.value;
          this.projectInstructionsDirty = editor.value !== savedInstructions;
          this.projectInstructionsStatus = this.projectInstructionsDirty ? 'dirty' : 'saved';
          this.projectInstructionsError = '';
          if (summaryMeta) summaryMeta.textContent = this.projectInstructionsDirty ? 'Есть изменения' : savedInstructions.trim() ? 'Активны' : 'Не заданы';
          count.textContent = `${editor.value.length.toLocaleString('ru-RU')} / 8 000`;
          status.textContent = this.projectInstructionsDirty ? 'Не сохранено' : savedInstructions.trim() ? 'Сохранено' : 'Пока пусто';
          save.disabled = !this.projectInstructionsDirty;
          clear.disabled = (!editor.value && !savedInstructions);
        };
        editor.onblur = () => { if (this.renderPending) queueMicrotask(() => this.render()); };
      }
      const connection = element('div', '', main, {class: 'row'}); icon('power', connection, 18);
      const connectionText = element('div', '', connection, {class: 'grow'});
      element('div', 'Подключение', connectionText, {class: 'caption'});
      element('span', m.bridgeBusy ? 'Подключение…' : running ? (ready ? 'Подключён' : 'Подключаю инструменты…') : m.bridge?.launcherOnline ? 'Остановлен' : 'Нет подключения', connectionText, {class: 'value ellipsis'});
      const toggle = this.button(running ? 'Остановить' : 'Запустить', () => { this.error = ''; if (running) this.cancelApprovals(); this.handlers.onBridgeAction(running ? 'stop' : 'start'); }, connection, 'toggle', null, running ? '' : 'primary');
      toggle.disabled = !!m.bridgeBusy;
      const restart = this.iconButton('restart', 'Перезапустить', () => { this.cancelApprovals(); this.error = ''; this.handlers.onBridgeAction('restart'); }, connection, 'restart'); restart.disabled = !!m.bridgeBusy || !running;

      // Permissions: ordinary tools, persistent local shell and remote shell are separate decisions.
      const permissions = element('div', '', this.content, {class: 'section'});
      const tools = element('div', '', permissions, {class: 'row'}); icon('shield', tools, 18);
      element('label', 'Инструменты проекта', tools, {for: 'll-permission', class: 'grow'});
      this.permissionSelect(tools, 'll-permission', 'Режим выполнения инструментов', m.servers?.[0]?.permission ?? 'ask', !m.servers?.length, value => this.handlers.onSetPermission(null, value));
      const policy = m.sessionPolicy;
      for (const [kind, label, glyph, setting] of [['terminal', 'Постоянный терминал', 'terminal', 'terminalPermission'], ['ssh', 'SSH-серверы', 'server', 'sshPermission']]) {
        const row = element('div', '', permissions, {class: 'row'}); icon(glyph, row, 18);
        element('label', label, row, {for: 'll-' + kind, class: 'grow'});
        const enabledLocally = policy ? policy[kind] === true : null;
        this.permissionSelect(row, 'll-' + kind, `Разрешение: ${label}`, m.settings?.[setting] ?? 'ask', enabledLocally === false || !running, value => this.handlers.onSetSessionPermission?.(setting, value));
        if (enabledLocally === false) element('div', kind === 'ssh' ? 'Отключено локальной политикой (policy.json). Список серверов задаёт владелец.' : 'Отключено локальной политикой (policy.json).', permissions, {class: 'note'});
        else if (kind === 'ssh' && policy?.profiles?.length) element('div', 'Серверы: ' + policy.profiles.map(p => p.profile + ' (' + p.host + ')').join(', '), permissions, {class: 'note'});
      }

      // Sessions
      const sessions = m.sessions ?? [];
      if (sessions.length || policy?.terminal || policy?.ssh) {
        const section = element('div', '', this.content, {class: 'section'});
        const live = sessions.filter(s => ['starting', 'ready', 'busy'].includes(s.state)).length;
        const box = this.details('sessions', 'Сессии', section, 'terminal', sessions.length ? `${live} активн. · ${sessions.length}` : 'нет');
        const list = element('ul', '', element('div', '', box, {class: 'details-body', style: 'padding-left:0;padding-right:0'}), {class: 'sessions'});
        if (!sessions.length) element('li', 'Сессии открывает агент по вашему запросу.', list, {class: 'empty'});
        for (const s of sessions) {
          const item = element('li', '', list);
          const open = element('button', '', item, {type: 'button', class: 'session'}); open.dataset.focus = 'session-' + s.sessionId;
          icon(s.kind === 'ssh' ? 'server' : 'terminal', open, 18);
          const label = element('span', '', open, {class: 'grow'});
          element('span', s.title || (s.kind === 'ssh' ? 'SSH' : 'PowerShell'), label, {class: 'value ellipsis'});
          element('span', s.kind === 'ssh' ? `${s.target?.host ?? ''} · удалённо` : `${baseName(s.cwd)} · локально`, label, {class: 'caption ellipsis', style: 'display:block'});
          element('span', SESSION_STATE[s.state] ?? s.state, open, {class: 'state' + (['failed', 'host_key_rejected', 'auth_required', 'disconnected'].includes(s.state) ? ' bad' : s.state === 'busy' ? ' live' : '')});
          open.onclick = () => this.openSession(s.sessionId);
        }
      }

      // History and saved results of this chat
      const ops = m.operations ?? [];
      const history = element('div', '', this.content, {class: 'section'});
      const details = this.details('activity', 'Действия в этом чате' + (ops.length ? ` · ${ops.length}` : '') + (m.pendingResults ? ` · ${m.pendingResults} сохранено` : ''), history, 'history');
      const body = element('div', '', details, {class: 'details-body'});
      if (!ops.length) element('p', 'Пока нет действий.', body);
      if (m.pendingResults) this.button('Показать сохранённые результаты', () => this.handlers.onShowSavedResults?.(), body, 'saved', 'history', 'quiet');
      for (const entry of m.savedResults ?? []) {
        const record = this.details('saved-' + entry.id, WMB.toolTitle(entry.payload?.call?.name ?? 'Результат') + ' · ' + entry.state, body);
        const result = entry.payload?.result, full = JSON.stringify(result?.raw ?? result?.text ?? result, null, 2) ?? '';
        element('pre', full.slice(0, 10000) + (full.length > 10000 ? '\n… Полный результат доступен через копирование.' : ''), record);
        this.button('Копировать результат', async () => { try { await navigator.clipboard.writeText(full); } catch (error) { this.error = String(error); this.render(); } }, record, 'copy-' + entry.id, 'copy', 'quiet');
      }
      const list = element('ol', '', body, {class: 'history'});
      for (const op of ops.slice().reverse()) { const li = element('li', '', list); element('time', new Date(op.createdAt).toLocaleTimeString('ru-RU', {hour: '2-digit', minute: '2-digit'}), li); element('span', opLine(op), li); }
      this.content.scrollTop = scroll;
      if (focus && this.open) [...this.shadow.querySelectorAll('[data-focus]')].find(node => node.dataset.focus === focus)?.focus({preventScroll: true});
    }

    // ───────────── Queue (next to the composer, only when there is something to show) ─────────────
    renderQueue(m) {
      const items = (m.queue ?? []).filter(i => i.state !== 'sent');
      const show = items.length > 0;
      if (!show) { if (!this.queueBox.hidden) { this.queueBox.hidden = true; this.queueBox.replaceChildren(); } return; }
      const sig = JSON.stringify([items.map(i => [i.id, i.state, i.text]), m.queuePaused, m.pauseReason, this.editing]);
      if (sig === this.queueSig && !this.queueBox.hidden) return;
      const focusKey = this.shadow.activeElement?.dataset?.focus;
      this.queueSig = sig; this.queueBox.hidden = false; this.queueBox.replaceChildren();
      const head = element('div', '', this.queueBox, {class: 'queue-head'}); icon('queue', head, 16);
      element('span', `Очередь · ${items.length}` + (m.queuePaused ? (m.pauseReason === 'unknown_outcome' ? ' · пауза: проверьте отправку' : m.pauseReason === 'delivery_failed' ? ' · пауза: не отправлено' : ' · пауза') : ''), head, {class: 'grow ellipsis'});
      if (m.queuePaused) this.iconButton('play', 'Продолжить очередь', () => this.handlers.onQueue?.('QUEUE_RESUME'), head, 'queue-resume');
      else this.iconButton('pause', 'Приостановить очередь', () => this.handlers.onQueue?.('QUEUE_PAUSE'), head, 'queue-pause');
      this.iconButton('send', 'Отправить следующее сейчас', () => this.handlers.onQueue?.('QUEUE_NEXT'), head, 'queue-next');
      const list = element('ol', '', this.queueBox);
      items.forEach((item, index) => {
        const li = element('li', '', list, {class: 'qitem ' + item.state});
        if (this.editing === item.id) {
          const input = element('textarea', null, li, {rows: '1', 'aria-label': 'Текст сообщения в очереди'}); input.value = item.text; input.dataset.focus = 'qedit-' + item.id;
          const save = () => { this.editing = null; this.handlers.onQueue?.('QUEUE_UPDATE', {itemId: item.id, text: input.value}); };
          input.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); save(); } if (e.key === 'Escape') { this.editing = null; this.render(); } };
          this.iconButton('check', 'Сохранить', save, li, 'qsave-' + item.id);
          queueMicrotask(() => { if (this.shadow.activeElement !== input) input.focus(); });
          return;
        }
        element('span', item.text, li, {class: 'text ellipsis', title: item.text});
        element('span', QUEUE_LABEL[item.state] ?? item.state, li, {class: 'badge'});
        const actions = element('span', '', li, {class: 'qactions'});
        if (item.state === 'unknown' || item.state === 'failed') {
          if (item.state === 'unknown') this.button('Отправлено', () => this.handlers.onQueue?.('QUEUE_RESOLVE', {itemId: item.id, outcome: 'sent'}), actions, 'qsent-' + item.id, null, 'quiet');
          this.button('Повторить', () => this.handlers.onQueue?.('QUEUE_RESOLVE', {itemId: item.id, outcome: 'retry'}), actions, 'qretry-' + item.id, null, 'quiet');
          this.iconButton('trash', 'Удалить', () => this.handlers.onQueue?.('QUEUE_RESOLVE', {itemId: item.id, outcome: 'drop'}), actions, 'qdrop-' + item.id);
          return;
        }
        if (item.state === 'sending') return;
        this.iconButton('edit', 'Изменить', () => { this.editing = item.id; this.render(); }, actions, 'qedit-btn-' + item.id);
        if (index > 0) this.iconButton('chevronUp', 'Выше', () => this.handlers.onQueue?.('QUEUE_MOVE', {itemId: item.id, index: index - 1}), actions, 'qup-' + item.id);
        if (index < items.length - 1) this.iconButton('chevronDown', 'Ниже', () => this.handlers.onQueue?.('QUEUE_MOVE', {itemId: item.id, index: index + 1}), actions, 'qdown-' + item.id);
        this.iconButton('trash', 'Удалить', () => this.handlers.onQueue?.('QUEUE_REMOVE', {itemId: item.id}), actions, 'qremove-' + item.id);
      });
      if (focusKey) [...this.queueBox.querySelectorAll('[data-focus]')].find(n => n.dataset.focus === focusKey)?.focus({preventScroll: true});
    }

    // ───────────── Session view (incremental output, scroll kept unless following the end) ─────────────
    openSession(id) { this.session = { id, text: '', from: null, follow: true, reading: false }; this.sessionView = null; this.saveSession(id); this.render(); this.readSession(); }
    closeSession() { this.session = { id: null, text: '', from: null, follow: true, reading: false }; this.sessionView = null; this.saveSession(null); this.render(); }
    async readSession() {
      const s = this.session; if (!s.id || s.reading) return;
      s.reading = true;
      try {
        for (let n = 0; n < 8 && s.id; n += 1) {
          const chunk = await this.handlers.onSessionRead?.(s.id, s.from);
          if (!chunk?.ok || this.session !== s) return;
          if (s.from == null || chunk.dropped) s.text += chunk.dropped ? `\n… пропущено ${chunk.dropped} символов\n` : '';
          s.text += chunk.text ?? ''; s.from = chunk.next;
          if (s.text.length > 200_000) s.text = s.text.slice(-200_000);
          this.appendOutput();
          if (this.sessionView && !this.session.follow) { let saved = null; try { saved = sessionStorage.getItem(this.scrollKey()); } catch { /* blocked */ } if (saved && saved !== 'end' && this.sessionView.output.scrollTop === 0) this.sessionView.output.scrollTop = Number(saved); }
          if (chunk.next >= chunk.end) break;
        }
      } finally { s.reading = false; }
    }
    /** Called by the core when this session changed: reads only what is new. */
    sessionChanged(session) {
      if (this.session.id !== session.sessionId) return;
      if (session.buffer && this.session.from != null && session.buffer.end > this.session.from) void this.readSession();
      this.renderSession(this.model, true);
    }
    /** Only new text is appended, so a selection in the output survives updates. */
    appendOutput() {
      const out = this.sessionView?.output; if (!out) return;
      const shown = this.sessionView.shown ?? 0, text = this.session.text;
      if (text.length < shown || !text.startsWith(out.textContent.slice(0, 64))) { out.textContent = text; this.sessionView.shown = text.length; }
      else if (text.length > shown) { out.append(document.createTextNode(text.slice(shown))); this.sessionView.shown = text.length; }
      if (this.session.follow) out.scrollTop = out.scrollHeight;
    }
    scrollKey() { return 'lumen:scroll:' + (this.model.conversation ?? '') + ':' + this.session.id; }
    renderSession(m, metaOnly = false) {
      const s = (m.sessions ?? []).find(x => x.sessionId === this.session.id);
      if (!this.sessionView || !this.sessionView.root.isConnected) {
        this.content.replaceChildren();
        const root = element('div', '', this.content, {class: 'session-view'});
        const head = element('div', '', root, {class: 'head'});
        this.iconButton('back', 'Назад к панели', () => this.closeSession(), head, 'session-back');
        const title = element('span', '', head, {class: 'grow value ellipsis'});
        const where = element('div', '', root, {class: 'where'});
        const meta = element('div', '', root, {class: 'meta'});
        const output = element('div', '', root, {class: 'terminal', tabindex: '0', role: 'log', 'aria-label': 'Вывод сессии'});
        output.addEventListener('scroll', () => {
          this.session.follow = output.scrollTop + output.clientHeight >= output.scrollHeight - 8;
          try { sessionStorage.setItem(this.scrollKey(), this.session.follow ? 'end' : String(Math.round(output.scrollTop))); } catch { /* storage blocked */ }
        });
        const notice = element('div', null, root, {class: 'notice', role: 'status', hidden: ''});
        const actions = element('div', '', root, {class: 'actions'});
        this.sessionView = { root, title, where, meta, output, actions, notice, shown: this.session.text.length };
        output.textContent = this.session.text;
        let saved = null; try { saved = sessionStorage.getItem(this.scrollKey()); } catch { /* storage blocked */ }
        this.session.follow = !saved || saved === 'end';
        output.scrollTop = this.session.follow ? output.scrollHeight : Number(saved);
      }
      const v = this.sessionView;
      if (!s) { v.title.textContent = 'Сессия закрыта'; v.actions.replaceChildren(); return; }
      v.title.textContent = s.title || (s.kind === 'ssh' ? 'SSH' : 'PowerShell');
      v.where.replaceChildren();
      if (s.kind === 'ssh') { element('span', 'Удалённо: ', v.where); element('b', `${s.target?.profile ?? ''} · ${s.target?.host ?? ''}`, v.where); }
      else { element('span', 'Локально: ', v.where); element('b', s.cwd ?? '', v.where); }
      v.meta.replaceChildren();
      element('span', SESSION_STATE[s.state] ?? s.state, v.meta, {class: 'state' + (['failed', 'host_key_rejected', 'auth_required', 'disconnected'].includes(s.state) ? ' bad' : s.state === 'busy' ? ' live' : '')});
      const c = s.command;
      if (c) {
        element('span', c.state === 'running' ? 'команда выполняется' : c.state === 'unknown' ? 'исход команды неизвестен' : c.exitCode != null ? `exit code ${c.exitCode}` : c.success === false ? 'завершилась с ошибкой' : 'команда завершена', v.meta);
        if (c.startedAt) element('span', (((c.endedAt ?? Date.now()) - c.startedAt) / 1000).toFixed(1).replace('.', ',') + ' с', v.meta);
      }
      if (s.error) element('span', s.error, v.meta, {class: 'state bad'});
      if (metaOnly && v.actions.childElementCount) return;
      v.actions.replaceChildren();
      const live = ['starting', 'ready', 'busy'].includes(s.state);
      const act = async type => { const r = await this.handlers.onSessionAction?.(type, s.sessionId); const n = this.sessionView?.notice; if (n) { n.textContent = r?.notice ?? ''; n.hidden = !r?.notice; } };
      if (s.state === 'busy') this.button('Прервать', () => act('SESSION_INTERRUPT'), v.actions, 'session-interrupt', 'stop');
      this.button(live ? (s.kind === 'ssh' ? 'Отключить' : 'Закрыть') : 'Убрать', () => act('SESSION_CLOSE'), v.actions, 'session-close', 'close', 'quiet');
    }
  }
  WMB.Widget = Widget;
})();
