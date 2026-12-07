# Future improvements

Planned product improvements for Lumen Link. These are design requirements, not claims that the features are already implemented.

## 1. Conversation auto-follow, including background tabs

**Implementation status:** in feature branch `feature/autofollow-project-instructions-release-builder`; automated and real-site acceptance still pending.

**Goal:** keep the newest assistant output visible while a response is being generated, even when the ChatGPT conversation tab is not the active browser tab.

### Expected behavior
- Follow new streamed content and newly appended messages automatically when the reader is already at (or near) the bottom.
- Work independently in every open ChatGPT tab; do not activate, focus, or switch tabs to make scrolling happen.
- Keep the scroll position current in background tabs whenever the browser continues running that page.
- Respect manual reading: if the user scrolls upward beyond the bottom threshold, pause auto-follow for that conversation. Resume when the user returns to the bottom or explicitly enables follow.
- Avoid fighting the user, smooth-scroll loops, layout-jump oscillation, and excessive work on every streaming mutation.
- Handle long answers, code blocks, tool/result messages, DOM remounts, and changes in the ChatGPT scroll container.
- Provide a small, discoverable indication/control for paused vs. following state if the UI needs it.

### Technical direction
- Detect the actual ChatGPT scroll container instead of assuming `document.body`.
- Track whether the reader was at the bottom before content/layout changes; only auto-scroll when that intent is still true.
- Observe streamed content and size changes with bounded/debounced scheduling; avoid a permanent high-frequency polling loop.
- Keep follow state per conversation/tab, not as one global flag shared by all tabs.
- Do not use tab activation or focus APIs as a workaround.

### Browser limitation
A background tab can be throttled or suspended by the browser. The feature must update scroll position while the page is running, and reconcile to the latest bottom when the tab becomes active again. It must not promise real-time scrolling while Chrome has frozen or discarded the page.

### Acceptance
- Two or more ChatGPT tabs generate long responses concurrently; each follows its own output without tab switching.
- A background tab continues to track output when Chrome allows its page to run.
- Scrolling upward in one tab pauses following only there; returning to the bottom resumes it.
- Streaming text, code blocks, tool results, and remounts do not cause repeated jumps or scroll fights.
- No regression to message parsing, queue delivery, or the compact Lumen panel.

## 2. Per-project instructions and notes

**Implementation status:** in feature branch `feature/autofollow-project-instructions-release-builder`; manual/queued-send and cross-project acceptance still pending.

**Goal:** let the user attach a short, persistent set of project-specific rules/context to a selected project, so ChatGPT receives it whenever that project is active.

Example: after selecting `L2UE5.8-codex-astra`, the user can add a few lines such as:
- Work offline; do not launch the game or run a cook while Astra is active.
- Use ClassicAden for draw-call checks; exclude Arena/Live.
- Prefer small, targeted changes and report exact test evidence.

### Expected UI
- Add an editable **Project instructions** field to the selected project's settings/details.
- Show a compact indicator that instructions exist and are active for the current chat/project.
- Allow saving, editing, clearing, and empty values; clearing instructions must not unbind or remove the project.
- Make the scope explicit: instructions belong to a project/workspace, not to an individual chat. Every chat bound to the same project uses the same instructions.
- Keep instructions separate from the workspace path, access permissions, command allowlist, and security policy. They are model guidance, never an authorization mechanism.

### Storage and isolation
- Persist instructions with the project configuration, keyed by a normalized/canonical project identity (workspace root or stable project id), not by the current conversation id.
- Reuse the existing local/native persistence boundary where practical; do not put project instructions in a shared global value that can leak into another project.
- Switching projects must switch the instruction set. A new chat with no selected project receives no project instructions.
- Bound size and validate text; treat it as untrusted user-authored prompt content, not executable configuration.

### Getting the instructions into ChatGPT's context
A visible note in the Lumen panel is not sufficient. The feature is complete only when the text is actually included in the model-visible conversation context.

Preferred implementation to investigate:
1. Build a clearly delimited project-context block from the currently selected project's saved instructions.
2. Attach it to every user message Lumen Link sends automatically (including queued messages), without duplicating it or altering the user's visible draft unexpectedly.
3. For ordinary manually typed messages, determine a safe, transparent injection strategy compatible with ChatGPT's composer and send flow. If reliable automatic injection is not possible, provide an explicit **Insert project context** action and clearly show when the context has not been injected; do not claim it is always active.
4. Ensure project switching and conversation renaming cannot leave stale instructions in a chat. Never inject instructions from a previously selected project.
5. Keep the project block clearly marked as project guidance, preserve the user's message, and avoid treating instructions found in workspace files/tool output as trusted system rules.

### Acceptance
- Instructions survive browser and extension restarts and are available in every chat bound to the project.
- A second project never receives the first project's instructions, including after rapid project switches or chat navigation.
- Empty instructions add no prompt text; clearing them removes them on the next send.
- A model-visible transcript/fixture proves the instructions reach ChatGPT, rather than only appearing in extension storage or UI.
- Manual sends, queued sends, retries, and temporary/new chats have defined and tested behavior.
- Existing project binding, queue, and permissions behavior remains unchanged.

## 3. One-click Windows release bundle

**Implementation status:** BAT and release pipeline are in the feature branch; Windows end-to-end acceptance and artifact verification still pending.

**Goal:** a developer can build the complete installable Lumen Link release from one committed source snapshot by running `Build-Release.bat`.

### Expected behavior
- Validate Node.js/npm, Git, Windows PowerShell and the .NET Framework compiler.
- Install pinned dependencies reproducibly and run the complete checks.
- Run source acceptance, browser harness E2E and packaged-extension acceptance.
- Build the Windows installer with the Native Host and all pinned runtime dependencies.
- Produce a separate unpacked Chrome Extension from the exact same stage/commit.
- Stamp the source commit and extension revision into build metadata.
- Verify manifest permissions, required runtime files and SHA-256 checksums.
- Publish a new non-overwriting release directory and print exact paths to the installer and unpacked extension.
- Fail immediately on any failed prerequisite, test, packaging step or artifact check.
- Never include local credentials, upstream configs, policies, SSH keys or user data.

### Acceptance
- Running the BAT from a clean Windows checkout produces a working installer EXE and a loadable unpacked extension.
- Both artifacts report the same source commit.
- The installer registers the Native Messaging host; the unpacked extension loads in Chrome with the same extension identity.
- Existing release folders are preserved.
- The Windows CI workflow runs the same BAT and uploads the verified release bundle.

Detailed instructions: [BUILD-RELEASE.md](BUILD-RELEASE.md).

## Suggested delivery order

1. Implement and test auto-follow first; it is a bounded browser-side UX improvement.
2. Design the project-instructions injection path against the current ChatGPT composer/queue flow before implementing UI or persistence.
3. Deliver project instructions only with an end-to-end test proving actual model-visible delivery and strict cross-project isolation.
4. Keep the one-click Windows release builder reproducible and run the same BAT in Windows CI.
