# Lumen Link × ChatGPT Web — UI/UX audit

23 November 2026. Evidence: five supplied ChatGPT Web screenshots, current `main` UI source and browser DOM fixture. This is a code-and-screenshot audit; a live installed-extension acceptance run has **not** been performed.

## Findings and targeted repairs

| Priority | Evidence / problem | Change |
| --- | --- | --- |
| P0 | Expanded panel fills almost the full composer width and masks the conversation (screens 2–4). | Details are a bounded, right-aligned popover (max 420 px); compact status and composer do not change height on disclosure. |
| P0 | When a ChatGPT-native menu opens, the old implementation hides the entire Lumen rail while leaving a blank slot. | Native dialogs, menus, listboxes, tooltips and popovers suppress only Lumen details; the status line stays visible. |
| P1 | The popup stayed open during unrelated chat interactions and navigation. | Outside pointer and conversation change close details; Escape closes locally. |
| P1 | The expanded panel had heavy joined borders and broad shadows, unlike the compact host UI. | Neutral contextual surface, compact 30px controls, inherited composer font/background/text/border. |
| P1 | No recognizable Lumen-specific interaction cue. | **Signal**: 2px blue light trace and status dot, with dark-mode adaptation; reduced-motion supported. |
| P1 | Popup can collide with browser viewport and ChatGPT sticky header. | Popover geometry is clamped to visual viewport, header and host width; native overlays take precedence. |

No new agent commands or permissions were introduced. Existing startup, stop/restart, project selection, permission modes, approvals, error details, results and clipboard actions remain in the same module.

## Design basis

Use native ChatGPT patterns (small contextual disclosure, quiet neutrals, compact typography, reversible interaction) without copying logos or misrepresenting a third-party extension as an OpenAI product. Source references:

- [OpenAI — brand typography / visual guidelines](https://openai.com/brand/)
- [OpenAI — Introducing the Codex app](https://openai.com/index/introducing-the-codex-app/)
- [Lumen Link panel preview](../tests/panel-preview.html)
- [UI regression tests](../tests/browser-dom.test.mjs)

OpenAI does not publish a stable internal ChatGPT Web component library to third-party extensions; literal pixel parity cannot be guaranteed across web deployments.

## Acceptance to run with the installed extension

Test on `chatgpt.com` after Codex builds the extension: new chat + long conversation, light/dark, 340–480px viewport and desktop, 100/125/150% zoom, ChatGPT attachment/model menus and link previews, composer replacement after navigation, error, active job, project selection, approval, keyboard focus and Escape. Confirm that the composer always stays usable, no ChatGPT menu is obscured and no unreadable clipped text appears. A screenshot-only/source-only audit is **not** a production UI pass.
