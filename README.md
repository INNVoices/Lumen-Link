# Lumen Link

Локальные инструменты выбранного проекта в ChatGPT Web: чтение и поиск файлов, правки с предпросмотром,
Git, команды и внешние MCP-серверы. ChatGPT остаётся моделью и интерфейсом; Lumen Link — расширение браузера
и локальный компонент Windows (native messaging), которые выполняют вызовы и возвращают результат в чат.

Самодостаточный проект с открытым исходным кодом (MIT): всё нужное для сборки, тестов и установщика лежит
в этом репозитории. Собственное расширение браузера и Windows-установщик `Lumen-Link-Setup.exe`.

## Быстрый старт

Требования: Windows 10/11, Node.js ≥ 22.12, npm, Chrome/Chromium.

```powershell
npm ci
npm run check            # typecheck, сборка, все модульные и DOM-тесты
npm run package:windows  # установщик в .packaging/Lumen-Link-Setup.exe
```

**Полная сборка для Windows:** запустите `Build-Release.bat` из чистого checkout. Он устанавливает зависимости, выполняет проверки и E2E, собирает installer с Native Host и отдельную свежую папку распакованного Chrome Extension. Результат и инструкции: [BUILD-RELEASE.md](docs/BUILD-RELEASE.md).

Компактная строка монтируется над composer ChatGPT и получает данные от native transport.

## Текущие требования и технические решения

Единая сводка утверждённых требований владельца, проверенных возможностей, batching-аудита и будущих направлений: [PRODUCT-ROADMAP-AND-TECHNICAL-DECISIONS.md](docs/PRODUCT-ROADMAP-AND-TECHNICAL-DECISIONS.md).

Подробные материалы:
- [Будущие UX-изменения](docs/FUTURE-IMPROVEMENTS.md)
- [Полная Windows-сборка и установка Chrome Extension](docs/BUILD-RELEASE.md)
- [Batching и производительность](docs/BATCHING-PERFORMANCE-AUDIT.md)
- [Chat vs agent: независимый аудит](docs/CHAT-AGENT-MODEL-AUDIT.md)

## Ник на Agent Bridge

На мосту координации агент ChatGPT виден как **INNVoices-GPT**: при `register_agent` локальный компонент
сам подставляет это имя в `agent_id` и `display_name`, что бы ни передала модель. Модель знает этот ник
из служебного контекста. Коммиты и Git config не затрагиваются. Имя задаётся параметром
`bridgeAgentName` в `gpt-agent.config.json`.

## Сквозная проверка (harness)

`harness/` поднимает настоящий Chromium с распакованным расширением, локальный компонент и стенд страницы
ChatGPT, затем прогоняет сценарии (вызовы, очередь, доставка, перезапуск, долгие команды, mock Agent Bridge).

```powershell
cd harness
npm ci
npm run browsers   # Chromium для Playwright
npm run stage      # сборка распакованного стенда в ../.harness/stage (Node и MinGit скачиваются с проверкой SHA-256)
npm run dom        # матрица разметки ChatGPT и DOM-smoke
npm run e2e        # полный прогон
```

Всё, что создаёт harness, лежит в `.harness/` (в `.gitignore`); путь меняется переменной `LUMEN_HARNESS_WORK`.

Как устроено отображение:

- `background/operation-store.js` — единое состояние операций. Id операции строится из `data-message-id` сообщения, позиции и содержимого вызова; известный id не выполняется повторно (перезагрузка, remount, вторая вкладка). Результат сохраняется в outbox до возврата в страницу; исполнение и доставка отслеживаются отдельно.
- `content_scripts/agent-protocol.js` — единственное распознавание протокола (контекст, вызовы, результаты). Распознавание не разрешает исполнение: вызов выполняется только как последний блок сообщения в чате с контекстом Lumen Link.
- `content_scripts/work-log.js` — компактная история действий в переписке. Служебные части остаются в DOM для парсера и диагностики, но не участвуют в отображении; технические данные открываются в подробностях операции.

Технические идентификаторы `gpt_agent`, имена протокола, файлов конфигурации и каталоги данных GPT-Agent сохранены для совместимости. Это не отдельный продукт и не второй исполнитель.
При обновлении используйте новую папку расширения вместо прежней карточки GPT-Agent.

## Чаты, очередь и сессии (ядро, без UI)

- **Контекст чата.** Id: `c_<id ChatGPT>`, у нового чата до получения id — `t_<random>` (переносится один раз). Привязку чата к проекту хранит и проверяет локальный компонент (`conversations.json` в каталоге данных). У нового чата проекта нет. На каждый проект один исполнитель MCP; смена проекта чата не трогает уже идущие команды, а операция, зарегистрированная под старым проектом, отклоняется с кодом `-32010`. Проекты работают параллельно, вызовы внутри чата идут последовательно.
- **Очередь** (`background/conversation-store.js`): `QUEUE_ADD/LIST/UPDATE/MOVE/REMOVE/CLEAR/PAUSE/RESUME/NEXT/RESOLVE`. Следующее сообщение уходит только после завершения задачи (нет генерации, активных операций, недоставленных результатов, черновика). Сообщение берёт ровно одна вкладка; при ошибке или неизвестном исходе очередь встаёт на паузу.
- **Сессии** (`scripts/native/native-sessions.mjs`): постоянный PowerShell (`terminal_*`) и SSH через штатный OpenSSH (`ssh_*`, только профили из `policy.json`, `StrictHostKeyChecking=yes`, `BatchMode=yes`). Конец команды определяется собственным маркером со случайным токеном сессии, exit code — только если его сообщила оболочка. Буфер вывода ограничен 1 МБ, модель получает до 4000 символов. Включение: `policy.json` или `agent/policy_set`; в браузере отдельные `terminalPermission`/`sshPermission` (по умолчанию «спрашивать»). Это не песочница ОС.
- **Для UI:** `LUMEN_SNAPSHOT {conversation}` → `{conversation, queue, operations, sessions}`; события `CONVERSATION_CHANGED`, `OPERATION_CHANGED`, `SESSION_CHANGED`; `SESSION_LIST/READ/STATUS/INTERRUPT/CLOSE`, `SESSION_POLICY`, `CHOOSE_WORKSPACE`, `CONVERSATION_RENAME`.
- **Браузерная приёмка UI:** `npm run package:windows`, затем `npm run acceptance` (упакованное расширение в изолированном Chromium, mock локального компонента, стенд `tests/panel-preview.html`; `--source` — сборка из исходников, `--no-live` — без chatgpt.com). Скриншоты и отчёт: `.packaging/acceptance/after/`.
- **Тесты:** `npm run check` (typecheck, сборка, все тесты). Отдельно: `node --test tests/native-agent.test.mjs` (настоящий локальный компонент, временные папки, mock OpenSSH `tests/mock-ssh.mjs`), `tests/conversation-store.test.mjs`, `tests/chat-e2e.test.mjs`.

## Проверка панели

`tests/panel-preview.html` загружает настоящий UI-модуль с явно тестовыми состояниями. Для просмотра: `python -m http.server 51483 --bind 127.0.0.1` из этой папки (или конфигурация `lumen-link-stand`), затем `http://127.0.0.1:51483/tests/panel-preview.html`. Кнопки стенда проигрывают работу агента с потоковой генерацией вызовов, ошибку сборки, подтверждение, пример JSON, тему и ширину; они не запускают локальные инструменты.

Раскрытие работает как узкий контекстный popover (до 420 px) над компактной строкой: высота composer и размеры переписки не меняются. Клик вне панели, Escape или смена чата закрывают подробности. Native Popover API выводит их из clipping-контейнеров, а высота ограничена visual viewport и шапкой сайта. Меню ChatGPT имеют приоритет: временно скрываются только подробности, а не строка состояния. Отличительный акцент Signal — световая линия и индикатор состояния в цветах светлой/тёмной темы. Нужна проверка установленного расширения на реальном сайте — стенд её не заменяет.

Панель читает шрифт, фон, текст и границу из computed styles composer, использует отдельный Shadow DOM и сохраняет раскрытые подробности при обновлении состояния. Автоматические проверки фокуса, подтверждений, тем и remount находятся в `tests/browser-dom.test.mjs`.

Проверено 23.11.2026: DOM/computed styles реального ChatGPT; визуально — отдельный стенд в light/dark и на ширине 340 px. Установка расширения во встроенный браузер недоступна. Проверка установленного расширения в реальном чате, длинной переписке и при изменении масштаба остаётся отдельной приёмкой; стенд её не заменяет.

## Документация исходной реализации

Ниже сохранена документация перенесённой кодовой базы; старое имя в технических примерах относится к совместимым идентификаторам.

# GPT-Agent

Local MCP tools that let ChatGPT work with one selected Windows project: read and search files, create folders, preview/apply edits, inspect Git and run command jobs. ChatGPT supplies the model; GPT-Agent supplies local execution through a local browser extension. No model API integration is required by GPT-Agent itself.

## Start

After one-time installation, use the **GPT-Agent** panel in ChatGPT to start or stop local tools. The windowless launcher starts at Windows login. No BAT or console is needed for daily use.

Initial installation/repair: `GPT-Agent.bat` prepares dependencies and a user Startup shortcut. Load the generated unpacked extension from `%LOCALAPPDATA%\INNVoices\GPT-Agent\browser\extension`. See [setup](docs/CHATGPT_SETUP.md).

The extension uses the pinned Web MCP Bridge engine with a minimal GPT-Agent interface. It is a browser integration, not a native ChatGPT MCP connection. No API key or tunnel is needed. Changes to the ChatGPT website may require adapter updates.

## Capabilities and boundaries

- Files: bounded UTF-8 read/search, directory creation, text patch preview and hash-checked apply, plus previewed UTF-8 file moves and deletions. Existing parent directories must be created before preparing new files.
- Git: status/diff/history, branches, switch/create branch, selected-path commits and configured-remote fetch/pull/push. Windows setup enables Git commit/network tools in the write profile. Pull requires a clean tree and fast-forward; push never forces or deletes remote refs. Existing Git authentication is used.
- Commands: Node.js, Python and configured build/package tools by alias, bounded time/output, job status/result/cancel. `workspace_info` lists the configured aliases. An alias may fail if its executable is not installed.
- Workspace root and sensitive-path checks apply to file tools, including links. Command executables are **not an OS sandbox**; Node/Python and package scripts have the Windows user's permissions. Select a trusted project.
- No desktop clicking, keyboard automation or screenshot tools are implemented. Those need a separate computer-use backend; an MCP connection alone does not provide them.
- A running server makes tools available. ChatGPT decides when to call them; approvals and conversation lifetime are controlled by the ChatGPT host. GPT-Agent does not continue model reasoning after the chat stops.
- The local read-only profile removes write/command tools regardless of the ChatGPT plan. It is a local policy, not a statement of current plan entitlements.

The Russian panel shows connection, current project, permission mode, pending action and recent tool outcomes. Select another project from the panel without running BAT. Tool calls and results are shown as a compact work log in the conversation; the original transport data remains available in the operation details.

## Development

Node.js >=22.12, npm. `npm ci`, then `npm run check` (typecheck, tests, production build). On Windows, `powershell -NoProfile -ExecutionPolicy Bypass -File tests/launcher-smoke.ps1` also verifies script parsing and the process supervisor. The regular launcher uses input fingerprints to avoid reinstalling/rechecking unchanged code, including the runtime version and checkout path. Failed checks are retried on the next run.

The optional legacy tunnel transport uses runtime keys entered through hidden input and kept in Windows Credential Manager. The tunnel receives a temporary file reference and a minimal environment; that temporary key file is removed after readiness. Settings live under `%LOCALAPPDATA%\INNVoices\GPT-Agent`.

Other documents under docs describe previous design work and optional integrations. For the current basic setup use CHATGPT_SETUP.md. Lumen and IDA integrations are outside this test.

MIT; see LICENSE and THIRD_PARTY_NOTICES.md.
