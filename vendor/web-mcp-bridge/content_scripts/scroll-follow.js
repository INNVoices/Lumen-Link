/**
 * ChatGPT conversation auto-follow.
 *
 * The controller is page-local: every ChatGPT tab has its own sessionStorage and its own scroll intent.
 * It never activates a tab, focuses a window or moves the user's focus. Background-page throttling is
 * respected; visibility/pageshow reconciliation catches up when Chrome resumes a suspended document.
 */
(() => {
  'use strict';
  const WMB = globalThis.WMB;
  if (!WMB) return;

  const PREFIX = 'lumen:scroll-follow:v1:';
  const BOTTOM_TOLERANCE = 88;
  const MIN_SCROLL_RANGE = 48;
  const MIN_CONTAINER_HEIGHT = 140;
  const INTENT_MS = 1400;
  const OWNED = '[data-gpt-agent-panel], [data-lumen-owned], [data-lumen-log]';
  const EXCLUDED = 'PRE, CODE, TEXTAREA, INPUT, BUTTON, ASIDE, NAV, SELECT';
  const SELECTORS = [
    '[data-testid="conversation-turn-list"]',
    '[data-testid="conversation-container"]',
    '[data-scroll-root]',
    '[role="log"]',
    '#thread',
    'main',
  ];

  const now = () => Date.now();
  const isElement = value => value?.nodeType === 1;
  const isOwned = node => {
    const element = isElement(node) ? node : node?.parentElement;
    return Boolean(element?.closest?.(OWNED));
  };
  const pathKey = adapter => {
    try {
      const id = adapter?.conversationId?.();
      if (id) {
        const value = String(id);
        if (value.startsWith('t_') || value.startsWith('c_')) return value;
        return 'c_' + value;
      }
    } catch { /* use route below */ }
    const match = location.pathname.match(/\/c\/([^/?#]+)/);
    return match ? 'c_' + decodeURIComponent(match[1]) : 'new';
  };
  const nearBottom = element => {
    if (!element) return true;
    return element.scrollHeight - element.clientHeight - element.scrollTop <= BOTTOM_TOLERANCE;
  };

  class ScrollFollow {
    constructor(adapter, { onChange = () => {} } = {}) {
      this.adapter = adapter;
      this.onChange = onChange;
      this.container = null;
      this.content = null;
      this.key = pathKey(adapter);
      this.following = null;
      this.available = false;
      this.atBottom = true;
      this.lastScrollTop = 0;
      this.userIntentUntil = 0;
      this.touchY = null;
      this.programmaticUntil = 0;
      this.frame = 0;
      this.destroyed = false;
      this.resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => this.schedule()) : null;
      this.mutations = new MutationObserver(records => {
        if (records.some(record => {
          if (isOwned(record.target)) return false;
          const nodes = [...record.addedNodes, ...record.removedNodes];
          return record.type !== 'childList' || !nodes.length || !nodes.every(isOwned);
        })) this.schedule();
      });
      this.mutations.observe(document.body, { childList: true, subtree: true, characterData: true });
      this.unwatch = adapter?.watch?.(() => this.schedule()) ?? null;

      this.onScroll = event => this.handleScroll(event);
      this.onWheel = event => {
        if (event.deltaY < 0 && this.inContainer(event.target)) this.userIntentUntil = now() + INTENT_MS;
      };
      this.onTouchStart = event => {
        if (this.inContainer(event.target)) this.touchY = event.touches?.[0]?.clientY ?? null;
      };
      this.onTouchMove = event => {
        if (!this.inContainer(event.target)) return;
        const y = event.touches?.[0]?.clientY;
        if (Number.isFinite(y) && Number.isFinite(this.touchY) && y > this.touchY + 2) this.userIntentUntil = now() + INTENT_MS;
        this.touchY = Number.isFinite(y) ? y : this.touchY;
      };
      this.onTouchEnd = () => { this.touchY = null; };
      this.onKeyDown = event => {
        if (!this.inContainer(event.target)) return;
        if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) this.userIntentUntil = now() + INTENT_MS;
      };
      this.onPointerDown = event => {
        if (!this.container || !this.container.contains(event.target)) return;
        const rect = this.container.getBoundingClientRect();
        // Native scrollbar dragging does not produce wheel/touch events.
        if (event.clientX >= rect.right - 18 && event.clientY >= rect.top && event.clientY <= rect.bottom) {
          this.userIntentUntil = now() + INTENT_MS * 2;
        }
      };
      this.onResume = () => {
        if (!document.hidden) this.reconcile();
      };
      document.addEventListener('scroll', this.onScroll, true);
      document.addEventListener('wheel', this.onWheel, { capture: true, passive: true });
      document.addEventListener('touchstart', this.onTouchStart, { capture: true, passive: true });
      document.addEventListener('touchmove', this.onTouchMove, { capture: true, passive: true });
      document.addEventListener('touchend', this.onTouchEnd, { capture: true, passive: true });
      document.addEventListener('keydown', this.onKeyDown, true);
      document.addEventListener('pointerdown', this.onPointerDown, true);
      document.addEventListener('visibilitychange', this.onResume);
      window.addEventListener('pageshow', this.onResume);
      window.addEventListener('focus', this.onResume);
      window.addEventListener('resize', this.onResume);
      window.addEventListener('popstate', this.onResume);
      this.reconcile();
    }

    inContainer(target) {
      return Boolean(this.container && (target === this.container || this.container.contains?.(target) ||
        target === document || target === document.documentElement || target === document.body));
    }

    scrollable(element, message, explicit = false) {
      if (!isElement(element) || element.matches(EXCLUDED) || isOwned(element) || element.closest?.(OWNED)) return false;
      const rect = element.getBoundingClientRect();
      if (element.clientHeight < MIN_CONTAINER_HEIGHT || rect.height < MIN_CONTAINER_HEIGHT) return false;
      const range = element.scrollHeight - element.clientHeight;
      if (range < MIN_SCROLL_RANGE && element.scrollTop <= 0) return false;
      const overflow = getComputedStyle(element).overflowY;
      if (!explicit && element !== document.scrollingElement && !/(auto|scroll|overlay)/.test(overflow)) return false;
      if (message && !element.contains(message)) return false;
      return true;
    }

    findContainer() {
      const messages = this.adapter?.messages?.() ?? [];
      const last = [...messages].reverse().find(message => message.role === 'assistant')?.el ??
        [...messages].reverse().find(message => message.role === 'user')?.el ?? null;
      const candidates = new Map();
      let depth = 0;
      for (let node = last ?? document.querySelector('main'); node && node !== document.body && depth < 18; node = node.parentElement, depth += 1) {
        if (this.scrollable(node, last)) candidates.set(node, 1200 - depth * 24);
      }
      for (const selector of SELECTORS) {
        for (const node of document.querySelectorAll(selector)) {
          if (this.scrollable(node, last, true)) candidates.set(node, Math.max(candidates.get(node) ?? 0, 700));
        }
      }
      const root = document.scrollingElement;
      if (this.scrollable(root, last, true)) candidates.set(root, Math.max(candidates.get(root) ?? 0, 300));
      if (!candidates.size) return null;
      return [...candidates.entries()].sort((a, b) => b[1] - a[1])[0][0];
    }

    readSaved(key, fallback) {
      try {
        const value = sessionStorage.getItem(PREFIX + key);
        if (value === '1') return true;
        if (value === '0') return false;
      } catch { /* storage can be disabled */ }
      return fallback;
    }

    save() {
      try { sessionStorage.setItem(PREFIX + this.key, this.following ? '1' : '0'); } catch { /* storage can be disabled */ }
    }

    emit() {
      this.atBottom = nearBottom(this.container);
      try {
        this.onChange({ available: this.available, following: this.following === true, atBottom: this.atBottom, conversation: this.key });
      } catch { /* UI listener */ }
    }

    bind(container, content) {
      if (container === this.container && content === this.content) return;
      this.resize?.disconnect();
      this.container = container;
      this.content = content;
      this.available = Boolean(container);
      if (container) this.resize?.observe(container);
      if (content && content !== container) this.resize?.observe(content);
      this.lastScrollTop = container?.scrollTop ?? 0;
    }

    migrateTemporary(nextKey) {
      if (!['new'].includes(this.key) && !this.key.startsWith('t_')) return;
      if (!nextKey.startsWith('c_')) return;
      try {
        const oldValue = sessionStorage.getItem(PREFIX + 'new');
        const newValue = sessionStorage.getItem(PREFIX + nextKey);
        if (oldValue !== null && newValue === null) sessionStorage.setItem(PREFIX + nextKey, oldValue);
      } catch { /* storage can be disabled */ }
    }

    reconcile() {
      if (this.destroyed) return;
      const nextKey = pathKey(this.adapter);
      const changedConversation = nextKey !== this.key;
      const previousKey = this.key;
      if (changedConversation) {
        this.migrateTemporary(nextKey);
        this.key = nextKey;
        this.following = null;
      }
      const message = [...(this.adapter?.messages?.() ?? [])].reverse().find(item => item.role === 'assistant')?.el ?? null;
      const container = this.findContainer();
      this.bind(container, message);
      this.available = Boolean(container);
      const atBottom = nearBottom(container);
      if (this.following === null && (container || this.adapter.messages?.().length)) this.following = this.readSaved(this.key, container ? atBottom : true);
      if (this.following === true && container) this.scrollToBottom();
      else this.emit();
      if (changedConversation && (previousKey === 'new' || previousKey.startsWith('t_'))) {
        try { sessionStorage.removeItem(PREFIX + previousKey); } catch { /* storage can be disabled */ }
      }
    }

    schedule() {
      if (this.destroyed || this.frame) return;
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.reconcile();
      });
    }

    handleScroll(event) {
      if (!this.container || !(event.target === this.container || this.container.contains?.(event.target) ||
        event.target === document || event.target === document.documentElement || event.target === document.body)) return;
      const top = this.container.scrollTop;
      if (now() < this.programmaticUntil) { this.lastScrollTop = top; return; }
      const atBottom = nearBottom(this.container);
      if (atBottom) {
        if (this.following !== true) { this.following = true; this.save(); }
      } else if (top < this.lastScrollTop - 1 && now() < this.userIntentUntil) {
        if (this.following !== false) { this.following = false; this.save(); }
      }
      this.lastScrollTop = top;
      this.emit();
    }

    scrollToBottom() {
      if (!this.container) return;
      const top = Math.max(0, this.container.scrollHeight - this.container.clientHeight);
      if (Math.abs(this.container.scrollTop - top) <= 2) { this.emit(); return; }
      this.programmaticUntil = now() + 900;
      this.container.scrollTop = top;
      this.lastScrollTop = top;
      this.emit();
    }

    setFollowing(value) {
      this.following = Boolean(value);
      this.save();
      if (this.following) this.scrollToBottom();
      else this.emit();
    }

    toggle() { this.setFollowing(!this.following); }

    destroy() {
      this.destroyed = true;
      if (this.frame) cancelAnimationFrame(this.frame);
      this.resize?.disconnect();
      this.mutations.disconnect();
      this.unwatch?.();
      document.removeEventListener('scroll', this.onScroll, true);
      document.removeEventListener('wheel', this.onWheel, true);
      document.removeEventListener('touchstart', this.onTouchStart, true);
      document.removeEventListener('touchmove', this.onTouchMove, true);
      document.removeEventListener('touchend', this.onTouchEnd, true);
      document.removeEventListener('keydown', this.onKeyDown, true);
      document.removeEventListener('pointerdown', this.onPointerDown, true);
      document.removeEventListener('visibilitychange', this.onResume);
      window.removeEventListener('pageshow', this.onResume);
      window.removeEventListener('focus', this.onResume);
      window.removeEventListener('resize', this.onResume);
      window.removeEventListener('popstate', this.onResume);
    }
  }

  WMB.ScrollFollow = ScrollFollow;
})();