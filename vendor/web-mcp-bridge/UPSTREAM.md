Source: https://github.com/AstraxOf/web-mcp-bridge
Version: 1.8.0
Commit: 416ad4e50c0c689601291fd0a27438832bfe22f8
License: MIT OR Apache-2.0; original notices retained.

GPT-Agent adaptations:
- ChatGPT-only manifest and minimal own Russian panel/popup and icons.
- Upstream editor, welcome wizard, author feed, demos, upstream popup and installer removed from the source.
- Exact WebSocket extension Origin plus per-install token; authenticated loopback controls.
- Minimal MCP child environment and read-only generated configuration.
- Vendored supervisor restricted to the exact owned configuration; no foreign process takeover.
- Own pythonw entry point and user-specific Startup shortcut, installed by the GPT-Agent setup.
- Duplicate launcher exits without stopping the existing service; Stop persists across logins.

Authentication state is generated outside the repository in LOCALAPPDATA.
The extension's installed files contain its local pairing token; do not publish them.
