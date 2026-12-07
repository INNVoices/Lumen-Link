/**
 * Lumen Link visual system: one small source of tokens and icons for the panel, the work log and the popup.
 *
 * Measured on ChatGPT Web (light): page #fcfcfc, text #0d0d0d, composer #fff with a 1px rgba(0,0,0,.1) border and
 * radius 28, menus radius 16 with 6px padding, menu rows 10px radius, icons 20×20, base font 16/24 and 14/20.
 * Colours are not hard-coded per component: every host derives them from the page (currentColor / composer).
 */
(() => {
  const WMB = (globalThis.WMB = globalThis.WMB || {});

  // 20×20 grid, 1.5px round strokes (ChatGPT draws ~1.33px outlines at 20px). `fill` paths are solid.
  const ICONS = {
    lumen: [{ d: 'M10 3.25a6.75 6.75 0 1 0 0 13.5 6.75 6.75 0 0 0 0-13.5Z' }, { d: 'M3.25 10a6.75 6.75 0 0 0 13.5 0Z', fill: true }],
    chevronDown: ['M6 8l4 4 4-4'], chevronRight: ['M8 6l4 4-4 4'], chevronUp: ['M6 12l4-4 4 4'],
    back: ['M15.25 10H4.75', 'M8.75 6l-4 4 4 4'],
    folder: ['M2.75 6A1.75 1.75 0 0 1 4.5 4.25h3.1l1.6 1.75h6.3a1.75 1.75 0 0 1 1.75 1.75v6.75a1.75 1.75 0 0 1-1.75 1.75h-11a1.75 1.75 0 0 1-1.75-1.75Z'],
    power: ['M10 3.25v6', 'M6.1 5.6a5.75 5.75 0 1 0 7.8 0'],
    restart: ['M15.75 10a5.75 5.75 0 1 1-1.68-4.07', 'M15.75 3.75v3.5h-3.5'],
    shield: ['M10 2.75l5.75 2.1v4.4c0 3.6-2.5 6.3-5.75 7.5-3.25-1.2-5.75-3.9-5.75-7.5v-4.4Z'],
    check: ['M4.75 10.25l3.25 3.25 7.25-7.5'],
    alert: ['M10 2.75a7.25 7.25 0 1 0 0 14.5 7.25 7.25 0 0 0 0-14.5Z', 'M10 6.5v4', 'M10 13.5v.1'],
    close: ['M5.75 5.75l8.5 8.5', 'M14.25 5.75l-8.5 8.5'],
    copy: ['M8.75 7.25h5.5a1.5 1.5 0 0 1 1.5 1.5v5.5a1.5 1.5 0 0 1-1.5 1.5h-5.5a1.5 1.5 0 0 1-1.5-1.5v-5.5a1.5 1.5 0 0 1 1.5-1.5Z', 'M12.75 4.75v-.5a1.5 1.5 0 0 0-1.5-1.5h-5.5a1.5 1.5 0 0 0-1.5 1.5v5.5a1.5 1.5 0 0 0 1.5 1.5h.5'],
    terminal: ['M4.25 3.75h11.5a1.5 1.5 0 0 1 1.5 1.5v9.5a1.5 1.5 0 0 1-1.5 1.5H4.25a1.5 1.5 0 0 1-1.5-1.5v-9.5a1.5 1.5 0 0 1 1.5-1.5Z', 'M6.25 8l2.25 2-2.25 2', 'M10.5 12.25h3.25'],
    server: ['M4.25 3.75h11.5A1.25 1.25 0 0 1 17 5v2.75A1.25 1.25 0 0 1 15.75 9H4.25A1.25 1.25 0 0 1 3 7.75V5a1.25 1.25 0 0 1 1.25-1.25Z', 'M4.25 11h11.5A1.25 1.25 0 0 1 17 12.25V15a1.25 1.25 0 0 1-1.25 1.25H4.25A1.25 1.25 0 0 1 3 15v-2.75A1.25 1.25 0 0 1 4.25 11Z', 'M6.25 6.35v.05', 'M6.25 13.6v.05'],
    queue: ['M3.75 5.75h12.5', 'M3.75 10h12.5', 'M3.75 14.25h7.5'],
    pause: ['M7.25 5v10', 'M12.75 5v10'],
    play: ['M6.75 4.9v10.2a.6.6 0 0 0 .92.5l7.7-5.1a.6.6 0 0 0 0-1L7.67 4.4a.6.6 0 0 0-.92.5Z'],
    send: ['M10 15.5V4.75', 'M5.5 9.25L10 4.75l4.5 4.5'],
    arrowDown: ['M10 4.5v10.75', 'M5.5 10.75l4.5 4.5 4.5-4.5'],
    edit: ['M12.6 4.15l3.25 3.25-8.6 8.6H4v-3.25Z', 'M11.1 5.65l3.25 3.25'],
    trash: ['M4.25 5.75h11.5', 'M8 5.75V4.25h4v1.5', 'M5.75 5.75l.7 9.6a1.25 1.25 0 0 0 1.25 1.15h4.6a1.25 1.25 0 0 0 1.25-1.15l.7-9.6'],
    file: ['M5.75 2.75h5.5l3.5 3.5v9.5a1.5 1.5 0 0 1-1.5 1.5h-7.5a1.5 1.5 0 0 1-1.5-1.5v-11.5a1.5 1.5 0 0 1 1.5-1.5Z', 'M11.25 2.75v3.5h3.5'],
    search: ['M9 3.75a5.25 5.25 0 1 0 0 10.5 5.25 5.25 0 0 0 0-10.5Z', 'M13 13l3.25 3.25'],
    branch: ['M6.25 3.75v12.5', 'M13.75 4.25a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z', 'M13.75 8.25c0 3-2.5 4-7.5 4.75'],
    clock: ['M10 2.75a7.25 7.25 0 1 0 0 14.5 7.25 7.25 0 0 0 0-14.5Z', 'M10 6.25V10l2.5 1.5'],
    stop: ['M6.5 5.75h7a.75.75 0 0 1 .75.75v7a.75.75 0 0 1-.75.75h-7a.75.75 0 0 1-.75-.75v-7a.75.75 0 0 1 .75-.75Z'],
    dash: ['M5.75 10h8.5'],
    tool: ['M12.9 3.3a3.75 3.75 0 0 0-4.7 4.7L3.6 12.6a1.6 1.6 0 0 0 2.3 2.3l4.6-4.6a3.75 3.75 0 0 0 4.7-4.7l-2.1 2.1-2.3-.3-.3-2.3Z'],
    history: ['M3.75 10a6.25 6.25 0 1 0 1.83-4.42', 'M3.75 3.75v2.5h2.5', 'M10 6.75V10l2.25 1.4'],
  };
  const NS = 'http://www.w3.org/2000/svg';
  /** One icon as an <svg> element: 20 grid, currentColor, decorative unless a label is given. */
  function icon(name, { size = 18, label = null, className = '' } = {}) {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 20 20'); svg.setAttribute('width', size); svg.setAttribute('height', size);
    svg.setAttribute('class', ('l-icon ' + className).trim());
    if (label) { svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', label); } else svg.setAttribute('aria-hidden', 'true');
    for (const part of ICONS[name] ?? ICONS.tool) {
      const spec = typeof part === 'string' ? { d: part } : part;
      const path = document.createElementNS(NS, 'path'); path.setAttribute('d', spec.d);
      if (spec.fill) { path.setAttribute('fill', 'currentColor'); path.setAttribute('stroke', 'none'); }
      svg.append(path);
    }
    return svg;
  }

  /**
   * Tokens. Hosts set --l-fg/--l-bg (and --l-font) from the page; everything else is derived. One accent:
   * Lumen blue, a cool cyan → blue → faint violet light used only for the Signal glow.
   */
  const css = `
:host{--l-fg:currentColor;--l-bg:#fff;--l-font:inherit;
 --l-fg-2:color-mix(in srgb,var(--l-fg) 66%,var(--l-bg));--l-fg-3:color-mix(in srgb,var(--l-fg) 48%,var(--l-bg));
 --l-hover:color-mix(in srgb,var(--l-fg) 6%,transparent);--l-press:color-mix(in srgb,var(--l-fg) 10%,transparent);
 --l-line:color-mix(in srgb,var(--l-fg) 10%,transparent);--l-surface:var(--l-bg);
 --l-accent:#2f6af6;--l-accent-soft:color-mix(in srgb,var(--l-accent) 12%,transparent);--l-danger:#cf3a2f;--l-warn:#b06a0b;
 --l-glow-1:77 150 255;--l-glow-2:56 108 255;--l-glow-3:128 112 255;
 --l-r-s:8px;--l-r-m:10px;--l-r-l:16px;--l-pad:12px;--l-dur:180ms;--l-ease:cubic-bezier(.2,0,0,1);
 --l-text:14px;--l-leading:20px;--l-small:13px;--l-small-leading:18px;--l-mono:ui-monospace,SFMono-Regular,"Cascadia Mono",Consolas,monospace}
:host([data-dark]){--l-accent:#8ab4ff;--l-danger:#ff8a80;--l-warn:#f1b45c;--l-glow-1:96 165 255;--l-glow-2:84 132 255;--l-glow-3:150 132 255}
.l-icon{flex:none;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round;pointer-events:none}
`;
  WMB.ui = { icon, css, ICONS };
})();
