# Security model

## Threat model

ChatGPT may receive malicious instructions from repository files, issue text, logs, generated code or upstream MCP responses. Those inputs are data, not authority. The operator controls the configured workspace, executable aliases, upstream endpoints and profile.

GPT-Agent is a local developer tool, not a hardened OS sandbox. It reduces accidental and prompt-injection-driven damage, but it cannot protect a machine from a malicious executable that the operator explicitly allows and runs.

## Workspace boundary

- The workspace root is explicit and fixed when the process starts.
- Tool arguments accept relative paths only.
- Path traversal, drive-qualified paths, UNC paths, alternate data streams, reserved Windows device names and control characters are rejected.
- Symlinks that escape the workspace are rejected; final-file symlinks and hard-linked files are not read or replaced.
- Sensitive paths such as .env, .ssh, credential files, private keys and common secret extensions are blocked.
- Generated/cache/build directories are excluded from recursive listing.
- Binary files and oversized files are not returned to the model.

## File modification

- The Pro profile has no write tools.
- Business writes require a separate prepare/apply flow.
- Existing files must first be read; their SHA-256 is passed into the prepare call.
- The server checks the hash again when preparing and immediately before applying.
- Patch deletion and rename operations are refused.
- Each file is replaced atomically. If a later file fails, GPT-Agent attempts to roll back already-applied files, but a power loss or process crash during a multi-file operation can still leave a partial result.
- No file delete tool exists.

## Command execution

- Commands are selected by an operator-configured alias. The model cannot supply an executable path.
- Arguments are passed as an array; no arbitrary shell string or command chaining is accepted.
- Jobs have time, output, queue and concurrency limits.
- Cancellation attempts to stop the process tree.
- The MCP runtime receives a minimal inherited environment. The launcher does not pass CONTROL_PLANE_API_KEY, OPENAI_API_KEY, OPENAI_ADMIN_KEY, package registry credentials or arbitrary user environment variables to the Tunnel Client/MCP process tree.
- Output is redacted for common token/key formats.
- Package managers and build tools may execute project-controlled scripts. Do not allow commands you would not trust to run locally.
- No generic shell, arbitrary PowerShell, cmd.exe, bash, Git push, deployment or release tool is exposed.

## Git

- Read-only Git tools use explicit subcommands and disable external diff/textconv helpers.
- git_diff enumerates changed paths first and omits sensitive paths (including .env, credential files and private-key paths) before collecting diff hunks; it never runs one repository-wide diff over secret files.
- git_commit is opt-in, stages only explicitly selected paths and does not push.
- Git hooks may execute local code. Keep commit permission disabled unless required.

## Runtime Key and process isolation

- The Runtime Key is stored by @napi-rs/keyring in the Windows operating-system credential store.
- It is not written to GPT-Agent config, the repository, command-line arguments or logs.
- At startup, GPT-Agent reads the key from Credential Manager into a short-lived file beneath %LOCALAPPDATA%\INNVoices\GPT-Agent\secrets.
- The secret directory and file have an explicit current-user-only Windows ACL.
- The official Tunnel Client profile references the temporary file using api_key: file:<path>. The file is removed after the Tunnel Client reports ready; it is also removed in the launcher's cleanup path and stale files are cleaned on the next launch.
- The Tunnel Client is started with a curated environment block. Its MCP stdio child inherits that sanitized environment, not the launcher's full environment. The Runtime Key is resolved by Tunnel Client configuration and is not placed in the process environment.
- The launcher starts Tunnel Client suspended, assigns it to a Windows Job Object configured with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, and only then resumes it. The MCP child belongs to the same job. Stop sends CTRL+BREAK, waits for graceful shutdown and terminates the job as a fallback. Closing the launcher closes the job handle and kills remaining descendants.
- The generated GPT-Agent config contains workspace/profile settings only. It does not contain the Runtime Key.

The Tunnel Client file: reference is supported by the official OpenAI tunnel-client configuration contract. The local launcher must not revert to CONTROL_PLANE_API_KEY environment injection: the official stdio child uses the parent process environment unless the launcher explicitly constrains it.

## Human confirmation

Set write-capable ChatGPT app actions to **Ask every time**. ChatGPT's confirmation is a host-side UI control; the local MCP server does not receive a cryptographically verifiable proof of each individual approval. The local profile gates are therefore still enforced independently.

## Operator checklist

- Do not run GPT-Agent elevated as Administrator.
- Use a dedicated workspace or worktree for risky experiments.
- Keep the executable allowlist small.
- Keep allowUpstreamWrites=false and allowGitCommit=false.
- Keep destructive ChatGPT actions on Ask every time.
- Do not put secrets in config, project files, patches or tool arguments.
- Inspect git_diff after each write batch.
