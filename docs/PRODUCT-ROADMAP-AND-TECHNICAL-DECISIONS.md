# Lumen Link: сводка требований, аудитов и технических решений

**Дата:** 7 декабря 2026  
**Назначение:** единая точка отсчёта по требованиям владельца, подтверждённым возможностям Lumen Link, результатам аудитов и будущим направлениям.  
**Важно:** документ не означает, что все перечисленные предложения утверждены к реализации. Статус каждого пункта указан отдельно.

## 0. Снимки исходников и границы проверки

| Репозиторий | Проверенная ветка/снимок | Область |
|---|---|---|
| INNVoices/Lumen-Link | main — b6bd81ce1fe37ad61cc7fb202f6563037d739064 (код и тесты до этой документационной записи) | Расширение, Native Host, MCP server, process/job manager, operation store, outbox, ChatGPT adapter, tests и документы |
| 4ipolino23/L2UE5.8 | main — 4fa57a09e7fa645f1142b731c011115a17fc008f | AGENTS/CLAUDE, Build-Team/L2Build MCP, UBT/Build scripts, cook/stage, TestQueue, Replay и Perf tools |

Это GitHub-снимки, а не чтение локального Windows-профиля пользователя. Не проверены локальные upstreams.json, limits.json, policy.json, .local/agent-policy.json, реальные пути к UE/client и фактический список MCP-инструментов в работающей установке Lumen. Поэтому наличие кода/интерфейса в репозитории не приравнивается к доказанному подключению и разрешению в конкретной установке.

### Статусы

- **USER_APPROVED_BACKLOG** — пользователь прямо попросил сохранить требование как будущую функцию. Это утверждённое требование к продукту, но не разрешение немедленно менять runtime-код.
- **USER_APPROVED_DIRECTION** — пользователь утвердил цель/направление, конкретная реализация ещё не выбрана.
- **VERIFIED_EXISTING** — подтверждено исходниками, тестами или проектной документацией.
- **USER_PROVIDED_EVIDENCE** — результат/скриншот, предоставленный владельцем; не следует выдавать его за собственный прогон аудита.
- **RECOMMENDED_NOT_APPROVED** — техническая рекомендация аудита, пока не утверждённая владельцем как ТЗ.
- **NEEDS_RUNTIME_VERIFICATION** — зависит от локальной конфигурации/подключения, которую GitHub не показывает.
- **SYNTHETIC_REPRODUCED** — сценарий воспроизведён в изолированном DOM/browser harness; это не подтверждение на настоящем chatgpt.com.
- **FIXED_PENDING_REAL_SITE_VERIFICATION** — адресный кодовый фикс и synthetic regression test опубликованы, но требуется проверка на реальной странице пользователя.
- **OUT_OF_SCOPE_FOR_NOW** — осознанно не реализовывать в текущем объёме.

## 1. Утверждённые требования владельца

### 1.1 Автопрокрутка ChatGPT, включая фоновые вкладки

**Статус: USER_APPROVED_BACKLOG. Реализации в проверенном снимке не подтверждено.**

Пользователь запросил автопрокрутку вывода/ленты ChatGPT, в том числе когда вкладка чата не находится в фокусе.

Требуемое поведение:

- Каждая открытая вкладка/беседа отслеживает собственную прокрутку независимо от остальных.
- Когда читатель находится внизу, новый потоковый текст, сообщения, результаты инструментов и изменение размера содержимого удерживают прокрутку у актуального конца.
- Не переключать вкладки, не фокусировать окно и не перетягивать фокус пользователя ради автопрокрутки.
- Если пользователь вручную ушёл вверх читать историю, автопрокрутка этой беседы приостанавливается. Она возобновляется, когда пользователь возвращается к низу или явно включает follow.
- Не бороться с ручной прокруткой, не создавать циклы scroll/resize и не дёргать страницу на каждом DOM mutation.
- Учитывать смену/перемонтирование контейнера прокрутки, длинные ответы, code blocks и tool results.
- Если Chrome заморозил/выгрузил фоновую вкладку, нельзя обещать обновление в реальном времени во время заморозки. После возобновления вкладка должна догнать актуальный низ.

Критерии приёмки:

1. Две и более вкладки одновременно получают длинные ответы; каждая следует своему выводу без переключения вкладок.
2. Ручная прокрутка вверх приостанавливает follow только в соответствующей беседе.
3. Возврат вниз возобновляет follow.
4. Фоновые вкладки обновляются, пока браузер реально исполняет их страницу; после throttling/suspension происходит reconciliation.
5. Нет регрессий в распознавании MCP, очереди, доставке результатов и компактной панели.

**Нюанс существующего кода:** у адаптера есть отдельный focusFallback для восстановления доставки/обнаружения ответа в некоторых сценариях. По умолчанию он выключен. Это не реализация автопрокрутки; новая функция не должна использовать фокусировку вкладки как обходной путь.

Подробная исходная запись: [FUTURE-IMPROVEMENTS.md](FUTURE-IMPROVEMENTS.md).

### 1.1a Поломка DOM/UI ChatGPT: скрытое тело сообщения и оставшиеся action toolbars

**Статус: USER_PROVIDED_EVIDENCE + VERIFIED_EXISTING + SYNTHETIC_REPRODUCED + FIXED_PENDING_REAL_SITE_VERIFICATION.**

#### Наблюдение по скриншотам владельца

Владелец приложил три изображения:
- Первые два — одна беседа с интервалом примерно в одну секунду. Текст/тело нескольких сообщений исчезает, а штатные панели ChatGPT (copy, like/dislike, audio, share, menu) остаются вертикальным рядом. Перед этим сообщения визуально перемещаются/перестраиваются.
- Третье — другая беседа: текст в основном отображается, но видны дублирующиеся панели действий.
- В это время Lumen продолжает исполнять MCP-операции; проблема наблюдается в отображении/структуре беседы, а не в том, что локальный исполнитель перестал работать.

Скриншоты подтверждают симптом, но не содержат DOM/HTML-снимка. Поэтому точная структура реальной страницы в момент сбоя не была непосредственно захвачена.

#### Кто создаёт панели действий

Кнопки copy/feedback/audio/share/menu — штатные элементы ChatGPT. Lumen не создаёт эти кнопки и не клонирует их напрямую.

Lumen создаёт только собственный work-log host с маркером data-lumen-log и управляет видимостью некоторых нативных сообщений/панелей через data-lumen-hidden. Следовательно, Lumen может косвенно оставить нативную панель без тела сообщения, если скрыл тело, но не нашёл связанный toolbar.

#### Подтверждённая причина «ряд иконок без текста»

В исходниках обнаружен конкретный путь:

1. WorkLog распознаёт подтверждённый Lumen tool call или MCP_RESULT.
2. Для технических сообщений он скрывает блок/строку через data-lumen-hidden. В CSS work-log.js этот атрибут означает display:none!important.
3. Для последующих tool-only сообщений WorkLog вызывает hideTurn(), который скрывает message.turn и просит ChatGPT adapter найти соседние нативные action bars.
4. Прежняя реализация ChatGPTAdapter.adjacentActions() искала toolbar только среди следующих siblings внутри ближайшего boundary: data-turn-key, data-talvt-turn-state или legacy turn selector.
5. Если ChatGPT монтирует action toolbar sibling-ом после всего turn wrapper, а не внутри него, поиск заканчивался до toolbar. Тело уже скрыто, toolbar остаётся видимым. Визуальный результат совпадает с первыми двумя скриншотами.

Это не просто предположение о CSS: ограничение области поиска видно в исходном коде. Synthetic regression test создаёт именно такую структуру и проверяет, что прежняя реализация оставляла orphan toolbar.

#### Дополнительная проблема при React remount

Во время React-style remount старый и новый DOM экземпляры одного сообщения могут кратковременно сосуществовать. Ранее WorkLog проходил по обоим экземплярам, даже если у них совпадали role + messageId. В результате один логический tool call мог несколько раз попасть в построение timeline/segments; hosts keyed по operation ID переиспользовался и мог перемещаться между якорями. Это правдоподобный источник «прыгающих» элементов и дублирующейся презентации.

Synthetic test с двумя одновременно подключёнными копиями одного текущего сообщения подтвердил этот сценарий на DOM harness. Это не доказывает, что именно он был причиной каждого движения на реальном сайте, но теперь он закрыт regression test.

#### Что исправлено в Lumen Link

Опубликованы два небольших адресных изменения:

- ChatGPTAdapter.adjacentActions() теперь ищет native action bars как внутри message turn, так и среди siblings после всего turn boundary. Внешний поиск применяется только к assistant messages: это важно, чтобы не скрыть toolbar видимого финального assistant ответа, когда MCP_RESULT находится в user части того же turn.
- WorkLog перед построением timeline схлопывает кратковременно сосуществующие копии одного сообщения по паре role + messageId. Предпочитается более поздняя копия с видимым текстом или media; устаревшая копия и её action row скрываются. Если две копии находятся в одном turn scope, скрывается только stale message element, а не общий контейнер.

Кодовые коммиты:
- [a914e6f](https://github.com/INNVoices/Lumen-Link/commit/a914e6f1758ce8885e963dfabe952790d00ccc96) — поиск action toolbar за границей turn wrapper.
- [24fce18](https://github.com/INNVoices/Lumen-Link/commit/24fce181fa3995b177e08c203cf56c10d68e6aa1) — дедупликация пересекающихся React copies в work log.
- [068eb3c](https://github.com/INNVoices/Lumen-Link/commit/068eb3cae8229bfbbbc0d5099a05f07dfb7a86a2), [52b2247](https://github.com/INNVoices/Lumen-Link/commit/52b2247e674b314cc4128982f9aff851b91ec429), [5f2ac5b](https://github.com/INNVoices/Lumen-Link/commit/5f2ac5b6910b9c14b9cdbff1f6c722293d34e55f), [b6bd81c](https://github.com/INNVoices/Lumen-Link/commit/b6bd81ce1fe37ad61cc7fb202f6563037d739064) — защита общей панели действий при remount в одном turn, уточнение границ legacy/current DOM и выбор актуальной копии с учётом media.
- [ca79ecb](https://github.com/INNVoices/Lumen-Link/commit/ca79ecb0f35fbe3c42240d84d5df5cadd71a0d2e) и [27a31eb](https://github.com/INNVoices/Lumen-Link/commit/27a31ebea93ec4c85552455e56ac6a31e0295b3a) — synthetic regression tests и уточнение remount fixture.

#### Synthetic сценарии

В tests/browser-dom.test.mjs добавлены проверки:

1. Tool-only assistant turn с native action bars, размещёнными siblings после data-turn-key boundary. Проверяется, что orphan bars скрыты.
2. Два action toolbar контейнера у одного tool-only ответа — оба скрываются.
3. Первый tool-call и финальный ответ с обычным текстом сохраняют прежнее поведение: их нативные действия не скрываются без необходимости.
4. Action bars, пересозданные при React-style remount, снова распознаются и скрываются.
5. Полная замена turn DOM не создаёт второй Lumen work-log host.
6. Две одновременно подключённые копии одного current message ID: stale turn и его toolbar скрываются, актуальная копия остаётся canonical.

Существующий тест «Grouped current turns fold their native action rows across remounts and keep prose actions usable» сохраняется как проверка регрессии.

#### Что доказано, а что пока нет

- **Доказано исходниками:** Lumen скрывает технические тела сообщений; старый поиск action bars не выходил за границу turn wrapper; action buttons создаёт ChatGPT.
- **Воспроизведено синтетически:** orphan action bars при внешнем размещении; дублирующиеся DOM-копии с одинаковым messageId; восстановление после React-style remount.
- **Исправлено в коде:** расширен поиск внешних action bars и добавлено схлопывание stale message copies в WorkLog.
- **Не доказано на реальном сайте:** что каждый из трёх пользовательских скриншотов вызван только этими двумя сценариями. Нет реального DOM capture и прогона на пользовательской сессии; его нельзя подменять синтетикой.
- **Остаётся гипотезой:** перемещение Lumen-owned work-log host через anchor.before() внутри React-managed message subtree может усиливать визуальное движение при remount. В этом аудите этот механизм не переписывался, потому что нет достаточного доказательства, что именно он вызывает наблюдаемый дефект.

#### CI и результаты проверок

- [GitHub Actions run 47898870139](https://github.com/INNVoices/Lumen-Link/actions/runs/47898870139) на commit b6bd81c: **npm run check — PASS**; **Windows acceptance / Playwright на synthetic ChatGPT page — PASS**.
- Два новых целевых сценария находятся в tests/browser-dom.test.mjs и входят в npm run check. Они проверяют DOM-сценарии с внешним action toolbar, несколькими toolbar wrappers, remount и overlapping copies одного messageId.
- Отдельный Windows Playwright acceptance проверяет полный UI/tool/queue/approval цикл расширения на синтетической странице; он прошёл на том же последнем commit. Это не реальная пользовательская беседа и не доказательство конкретной DOM-разметки chatgpt.com.
- На промежуточном commit 5f2ac5b один acceptance run дал 47/50 из-за трёх queue/approval UI assertions; последующий полный run на b6bd81c прошёл. Поэтому промежуточный результат считаем нестабильным прогоном, а не подтверждённой регрессией текущего HEAD.

#### Негативные границы / что не делали

- Не меняли MCP execution, Operation Store, Outbox, delivery/retry и очереди.
- Не меняли текст/контент сообщений ChatGPT и не удаляли нативные message nodes.
- Не запускали реальный chatgpt.com с аккаунтом/куками и не управляли пользовательской вкладкой.
- Не меняли автопрокрутку: это отдельное USER_APPROVED_BACKLOG из §1.1.
- Не делали широкий DOM rewrite и не пытались «чинить React» извне.

#### Следующая проверка

После установки обновлённого расширения проверить на реальном ChatGPT:
1. длинную цепочку из нескольких MCP tool calls и MCP_RESULT;
2. переключение беседы/возврат в неё во время выполнения;
3. быстрый React remount/пересоздание сообщения;
4. наличие только одной work-log карточки на логическую цепочку и отсутствие рядов orphan toolbars;
5. сохранение action bar у обычного финального ответа с текстом.

Если реальный UI продолжит перемещать/дублировать панели, следующий шаг — снять DOM snapshot конкретной беседы (без cookie/token/секретов) и проверить расположение action toolbar относительно data-turn-key, а также момент, когда React заменяет message body.

### 1.2 Постоянные инструкции/мини-правила для каждого проекта

**Статус: USER_APPROVED_BACKLOG. Реализации поля Project Instructions в проверенном снимке не подтверждено.**

Пользователь хочет при добавлении/выборе проекта задать несколько строк дополнительного контекста и правил, которые ChatGPT будет получать при работе именно с этим проектом.

Требуемое поведение:

- В настройках/деталях выбранного проекта есть редактируемое поле Project Instructions.
- Можно сохранить, изменить и полностью очистить текст; пустое поле не должно отвязывать проект.
- Инструкции принадлежат проекту/workspace, а не отдельной беседе. Все беседы, привязанные к одному проекту, используют один набор.
- При переключении проекта меняется и набор инструкций. Новый чат без проекта не получает инструкции предыдущего проекта.
- В интерфейсе виден понятный индикатор, что инструкции существуют и активны для текущего проекта.
- Самое важное: текст должен реально попасть в model-visible контекст ChatGPT. Наличие текста только в панели или локальном хранилище не считается реализацией.
- Нужно определить безопасную стратегию для обычной ручной отправки и сообщений из очереди. Если надёжное автоматическое внедрение не получается, нужен явный Insert project context и честный индикатор, что контекст не был добавлен.
- Не менять пользовательский текст неожиданным образом и не дублировать блок инструкций.
- Ключ проекта должен быть стабильным/каноническим (например, нормализованный workspace root или стабильный project ID), а не conversation ID.
- Инструкции — это пользовательский контекст для модели, а не security policy, не разрешение на запуск команд и не замена allowlist.
- Ограничить размер и считать содержимое пользовательским недоверенным текстом.

Критерии приёмки:

1. Инструкции переживают перезапуск браузера и расширения.
2. Два проекта не получают инструкции друг друга даже при быстрой смене проекта и навигации по чатам.
3. Пустое/очищенное поле не добавляет старый текст в следующие сообщения.
4. Проверка transcript/fixture доказывает фактическое попадание текста в сообщение, которое получает модель.
5. Отдельно проверены ручные отправки, queued sends, retry, temporary/new chat и rename.
6. Существующие привязки проектов, очередь, разрешения и пользовательские черновики не ломаются.

**Что уже есть:** Lumen привязывает conversation к workspace и внедряет в чат собственный протокол MCP/напоминание о доступных инструментах. Это не равно проектным инструкциям. Корневые AGENTS.md/CLAUDE.md проекта автоматически не подмешиваются Lumen в каждое сообщение; модель может открыть их как файлы, если знает об этом и запрашивает чтение.

Подробная исходная запись: [FUTURE-IMPROVEMENTS.md](FUTURE-IMPROVEMENTS.md).

### 1.3 Ускорить обмен по всему контуру

**Статус: USER_APPROVED_DIRECTION.**

Цель владельца — ускорить полный путь:

**модель ↔ расширение ↔ MCP ↔ Native Host ↔ диск/Git/процессы/внешние MCP ↔ результат обратно в модель.**

Ограничения цели:

- Не переписывать ядро ради абстрактной чистоты.
- Не заниматься фанатичной оптимизацией каждого участка.
- Исходная система уже работает, выполняет команды и не зависает; нужны адресные улучшения.
- Сначала измерять реальные задержки и число циклов, затем менять только подтверждённые узкие места.
- Сохранять надёжность доставки, защиту от повторного исполнения, изоляцию проектов и ограничения тяжёлых операций.

Подробный аудит: [BATCHING-PERFORMANCE-AUDIT.md](BATCHING-PERFORMANCE-AUDIT.md).

## 2. Подтверждённое устройство Lumen Link

### 2.1 Lumen — исполнитель инструментов, а не отдельная модель

**Статус: VERIFIED_EXISTING.**

ChatGPT остаётся моделью и пользовательским интерфейсом. Lumen — браузерное расширение и локальный Windows Native Host, который:
- внедряет инструкции о доступных инструментах;
- распознаёт protocol blocks в сообщениях ChatGPT;
- проверяет контекст, conversation/project, tool и permission;
- вызывает локальный MCP executor или настроенный upstream MCP;
- сохраняет операции/результаты и доставляет их обратно в тот же чат.

Lumen не реализует второй LLM runtime и не подменяет Codex/Claude как модельный продукт.

Основные места в коде:
- vendor/web-mcp-bridge/content_scripts/agent-protocol.js
- vendor/web-mcp-bridge/content_scripts/core_bridge.js
- vendor/web-mcp-bridge/content_scripts/adapters/chatgpt.js
- vendor/web-mcp-bridge/background/operation-store.js
- vendor/web-mcp-bridge/background/delivery-outbox.js
- vendor/web-mcp-bridge/background/conversation-store.js
- scripts/native/native-agent.mjs
- src/mcp/server.ts

### 2.2 Автоматический цикл tool → result → следующий ход модели уже существует

**Статус: VERIFIED_EXISTING.**

Фактический цикл:

1. ChatGPT формирует Lumen tool call.
2. Адаптер распознаёт корректный protocol block.
3. Operation Store проверяет стабильный operation ID и не допускает повторного выполнения уже принятой операции.
4. Вызов уходит в локальный executor/upstream.
5. Результат сохраняется в outbox до доставки.
6. Lumen автоматически отправляет результат обратно в тот же чат, вместе с напоминанием о продолжении.
7. ChatGPT получает результат и может вызвать следующий инструмент без ручного сообщения пользователя.

Поэтому тезис «обычный чат вообще не умеет продолжать tool loop» неверен. Lumen уже делает автоматический возврат результата и допускает цепочки вызовов.

Ограничение другое: если модель завершает ответ обычным текстом («причина найдена», «вот отчёт»), Lumen считает ход законченным. Он не знает, выполнены ли acceptance criteria карточки, и не заставляет модель продолжить.

Вызовы модели обрабатываются последовательно намеренно. Это сохраняет порядок и не даёт зависимым side effects перемешиваться. Параллелить независимые чтения следует внутри batch, а не превращать всю беседу в параллельный исполнитель.

### 2.3 Долгие команды: 30 секунд не обязательно означает новый ход модели

**Статус: VERIFIED_EXISTING.**

На уровне MCP:
- run_job принимает alias программы и argv-массив, а не shell command string.
- run_job.waitMs ограничен 10 секундами.
- job_wait.waitMs ограничен 30 секундами за вызов.
- Есть job_status, job_result, job_cancel.

Но в vendor/web-mcp-bridge/background/job-wait.js есть Lumen-level локальная orchestration:
- стандартный режим until_done;
- до 6 часов общего ожидания;
- локальные шаги ожидания до 30 секунд;
- расширение само вызывает job_wait и удерживает контекст;
- итог отправляется модели отдельным сообщением, когда команда завершилась;
- waitMode:"return" оставляет старое короткое поведение для watcher/server процессов, которые не завершаются сами.

Следовательно, модель не обязана вручную тратить отдельный ход каждые 30 секунд. Это важная уже реализованная возможность, её не нужно переписывать.

### 2.4 Команды, ограничения и Python subprocess

**Статус: VERIFIED_EXISTING + SECURITY CAVEAT.**

В текущем Native Host buildConfig() создаёт alias map из:
- node;
- python;
- npm;
- pnpm;
- dotnet;
- cmake;
- ninja;
- cargo;
- rustc;

конкретный набор зависит от наличия программ в PATH. Owner settings могут изменить лимиты и upstreams.

Для текущего Native Host:
- профиль создаётся как chatgpt-business;
- maxCommandMs по умолчанию 3 часа;
- maxOutputBytes — 1 MiB;
- стандартная параллельность Job Manager — 1, настраиваемый предел до 4;
- очередь по умолчанию 8, настраиваемый предел до 32.

src/process/run-process.ts запускает процесс через spawn/cross-spawn с shell:false, argv-массивом, ограниченным environment, таймаутом, ограниченным выводом, redaction секретов и завершением дерева процессов. Вывод сохраняет начало и хвост, чтобы не потерять последние ошибки сборки.

Прямые aliases cmd, PowerShell/pwsh, bash и Git заблокированы валидатором commandAllowlist. Это не OS sandbox.

**Python caveat:** разрешённый Python-процесс технически способен вызвать subprocess и запустить другой executable, включая PowerShell или игру. Это означает, что allowlist прямых aliases не является полной изоляцией дочерних процессов. Это техническая возможность, а не рекомендуемый интерфейс и не безопасный контракт управления ПК. Не превращать её в стандартный способ запускать произвольные команды. Для повторяющихся действий лучше иметь фиксированный typed MCP tool/recipe с ограниченными аргументами, явными разрешениями, блокировками и структурированным результатом.

### 2.5 Изображения и передача скриншотов

**Статус: VERIFIED_EXISTING, но полного локального screenshot workflow нет.**

Lumen умеет обрабатывать MCP result content типов image и audio, а также binary resource blobs:
- WMB.parseResult() преобразует image content в файл;
- core_bridge.js передаёт такие файлы адаптеру;
- BaseAdapter.attachFiles() пробует paste, drag/drop и input[type=file];
- файл прикрепляется к composer ChatGPT и может быть отправлен вместе с текстом результата.

Значит, утверждение «Lumen вообще не умеет передавать изображения модели» слишком категорично.

Но это **не** означает, что уже есть инструмент «снять локальный PNG и передать его ChatGPT»:
- run_job возвращает текстовый stdout/stderr и exit code;
- текущий L2Build MCP в репозитории возвращает текстовый JSON result;
- отдельного штатного MCP tool, который читает локальный PNG, формирует MCP image content и доставляет его в ChatGPT, не обнаружено;
- проектный screenshot path и механизм Lumen image attachment пока не соединены end-to-end.

Итого: канал MCP-image → attachment существует; локальный capture → MCP image → модельный visual review не реализован как готовая функция.

### 2.6 Управление рабочим столом

**Статус: VERIFIED_EXISTING LIMITATION.**

Lumen не является Computer Use системой:
- нет общего управления мышью/клавиатурой;
- нет управления произвольными окнами Windows;
- нет интерактивного захвата/перевода фокуса на игровой клиент;
- нет UI automation backend.

Persistent terminal и SSH sessions — это управление командными сессиями, не рабочим столом.

В L2UE5.8 AGENTS.md дополнительно сохраняет ввод и фокус владельца: агент не должен захватывать мышь/клавиатуру и переводить фокус. Живой сервер требует разрешения владельца. Поэтому отсутствие произвольного desktop control не следует обходить скрытыми вводами.

## 3. Batching и производительность

**Статус: аудит подтверждён исходниками; предложения ниже пока RECOMMENDED_NOT_APPROVED. Измерений ускорения ещё нет.**

### 3.1 Что уже есть

- batch_read: один model-facing MCP вызов для 1–12 read-only операций; до 4 операций одновременно; порядок результатов сохраняется; отдельная ошибка на каждый callId; общий deadline до 20 секунд; общий результат ограничен 4–11 тыс. символов.
- project_snapshot: один вызов собирает workspace capabilities, command aliases, Git status/branches/log и ограниченный список файлов. Снимок не атомарный.
- NativeClient мультиплексирует запросы по request ID.
- Native Host держит переиспользуемый executor на проект; конкурентный первый запуск одного executor разделяет startup promise.
- Tool calls модели в рамках страницы обрабатываются последовательно; это сохранённая защита от перепутанных side effects и результатов.
- Job Manager имеет ограничение параллельности и bounded queue.
- Operation Store, outbox, delivery receipt и project isolation защищают от дубликатов и ошибочной доставки.

### 3.2 Кандидаты на оптимизацию

| Кандидат | Подтверждённая текущая особенность | Предлагаемое улучшение | Статус |
|---|---|---|---|
| Upstream tool metadata | McpUpstreamRegistry.callTool() вызывает client.listTools() перед каждым вызовом и заново классифицирует инструмент | Сначала измерить фактический SDK cache/TTL на Agent Bridge; при отсутствии полезного cache — connection-scoped metadata cache с refresh по reconnect/list_changed | RECOMMENDED_NOT_APPROVED |
| Git diff | WorkspaceService.gitDiff() последовательно запускает git diff для каждого разрешённого файла | Один Git process на группу проверенных путей, сохраняя path safety/output budget | RECOMMENDED_NOT_APPROVED |
| Remote MCP reads | Есть upstream_call_read, но нет batch для нескольких независимых read-only tools одного upstream | Рассмотреть bounded upstream_batch_read с exact allowlist, отдельными ошибками, порядком и общим лимитом | RECOMMENDED_NOT_APPROVED |
| Workspace search | Файлы читаются/сканируются последовательно | Небольшой worker pool (например, 4), только если benchmark на большом SSD workspace покажет выгоду | RECOMMENDED_NOT_APPROVED |

Нюанс SDK: закреплён @modelcontextprotocol/client 2.4.0. SDK поддерживает cache hints с положительным ttlMs; без такого hint default TTL равен нулю. Поэтому повторный вызов API listTools() в коде подтверждён, но реальный сетевой round trip зависит от протокола и ответов конкретного upstream. Нельзя объявлять эту задержку измеренной без проверки Agent Bridge.

### 3.3 Что не менять ради скорости

- Не убирать operation IDs, duplicate prevention, outbox и delivery receipts.
- Не распараллеливать зависимые write operations.
- Не снимать ограничения maxConcurrentJobs и не запускать несколько тяжёлых UE build/cook процессов без измерений и политики ПК.
- Не превращать весь model tool call loop в параллельную очередь.
- Не делать unbounded file search.
- Не менять hash-check/preview/apply и permission gates.

### 3.4 Как измерять

До/после фиксировать:
- время и число запросов одного upstream tool call;
- Git diff: 1/10/50 файлов, время и число процессов;
- search: число файлов/байтов, длительность и пик параллельных чтений;
- число model-facing tool calls для одинаковой read-only задачи;
- правильность порядка, per-call errors, truncation, read-only gate, deduplication и project isolation.

Не выдавать синтетический unit test за доказанное end-to-end ускорение.

Подробный аудит и полный measurement plan: [BATCHING-PERFORMANCE-AUDIT.md](BATCHING-PERFORMANCE-AUDIT.md).

## 4. Chat vs agent: что выяснили

**Статус: VERIFIED_EXISTING + RECOMMENDED_NOT_APPROVED.**

### 4.1 Что в исходном тезисе Claude было верно

У специализированных coding agents обычно есть собственный harness: task loop, durable state, acceptance criteria, session lifecycle, tool orchestration, checkpoint/resume и явное условие остановки.

Обычный ChatGPT с Lumen не имеет полного task-level controller. Если модель заканчивает обычным текстом, Lumen не знает, что карточка Agent Bridge ещё не достигла acceptance criteria.

### 4.2 Что было преувеличено

Lumen уже умеет автоматический цикл:
- tool call → execute → result back to same chat → следующий model turn;
- несколько последовательных tool calls без ручного сообщения пользователя;
- локальное ожидание долгой команды до 6 часов с push результата;
- сохранение operation state/outbox/conversation queue/project binding.

Поэтому чат не «не умеет работать циклом». Основной пробел — модель сама решает остановиться, а Lumen не владеет формальным критерием завершения карточки.

### 4.3 Что сохраняется на диске и чего не хватает

Уже есть:
- Operation Store и защита от повторного исполнения;
- Outbox и состояние доставки;
- очередь пользовательских сообщений на conversation;
- project binding;
- рабочее дерево/Git;
- job handles в активном native executor.

Нет отдельного durable per-card task checkpoint, содержащего acceptance criteria, текущую фазу, сделанные изменения, проверки, незакрытые ошибки, следующий шаг и причину остановки.

### 4.4 Наблюдение владельца по 14 карточкам

Владелец сообщил: из 14 карточек реальное изменение игрового кода произошло в одной, остальные часто уходили в review как «локализовано, runtime не изменён». Это важное наблюдение, но исходные карточки/логи в рамках этого аудита не были собраны в dataset; число не считается независимо проверенной статистикой.

### 4.5 Предложения, которые пока не являются утверждённым ТЗ

- Structured card contract: task type, goal, acceptance criteria, allowed scope, evidence, owner-only acceptance.
- Durable per-card checkpoint keyed by project + task ID.
- Explicit result states task_continue, task_complete, task_blocked, task_awaiting_owner.
- Bounded auto-continuation только при явном task_continue.
- Iteration/time limits, no-progress fingerprint, stop on permission denial/unknown write outcome/user interruption.
- Validation recipes с коротким PASS/FAIL, exit code и полезными ошибками.
- Review handback с причиной и следующим действием.

Это хорошие кандидаты, но пользователь не утверждал их как готовое ТЗ на реализацию. Сначала согласовать отдельный минимальный контракт.

Не делать: второй LLM runtime, blind continuation после любого final answer, generic shell, широкие write permissions, параллельные зависимые writes, новую систему orchestration вместо существующих Job Manager/Outbox.

Подробный разбор: [CHAT-AGENT-MODEL-AUDIT.md](CHAT-AGENT-MODEL-AUDIT.md).

## 5. UE 5.8: фактические возможности проекта и граница Lumen

### 5.1 Адресная компиляция TU уже доказана владельцем

**Статус: USER_PROVIDED_EVIDENCE.**

На предоставленном скриншоте показан вызов:

python -B Tools/Common/compile_ubt_tu.py --jobs 1 L2AnimatedMeshComponent.cpp

Итог в чате: production-компиляция L2AnimatedMeshComponent.cpp завершилась с exit 0 за 45,6 секунды.

Это реальный успешный прогон, не предположение о теоретической возможности.

Сам Tools/Common/compile_ubt_tu.py:
- находит существующий UBT response-file recipe для точного TU;
- сохраняет compile flags/defines;
- отключает PCH reuse для изолированного прогона;
- пишет объект/dep/log/receipt в .local;
- не строит весь Unreal Engine и не выполняет link игрового клиента.

Следовательно, это доказывает генерацию object code для указанного TU. Это не доказательство линковки L2World, полной UBT-сборки, cook или запуска игры.

### 5.2 Инкрементальная и полная сборка — это не один переключатель

**Статус: VERIFIED_EXISTING.**

В L2UE5.8 несколько разных уровней, которые нельзя смешивать:

1. **TU compile** — адресная компиляция одного translation unit по существующему UBT recipe; отдельный объект, без линковки всего target.
2. **UBT target build** — сборка выбранной цели (например, L2World) и линковка; UBT сам определяет устаревшие действия, если сохраняются пригодные Intermediate/Binaries.
3. **Bake материалов** — генерация исходных материалов/пакетов и связанных артефактов.
4. **Windows cook** — подготовка ресурсов и shader archives в Saved/Cooked/Windows с Saved/MaterialBake/cooked.json.
5. **DDC** — кеш производных данных; не заменяет cook.
6. **Stage/install** — проверка и перенос бинарников/ресурсов в отдельный systemUE; не компиляция и не игровая приёмка.

Build/BuildWorld.ps1 — штатная инкрементальная C++-сборка, сохраняет предыдущие build outputs и по умолчанию использует -NoUBA, если не включён TeamBuild. Она собирает NWindow runtime, native capture worker и выбранный L2World/L2WorldDev; не запускает cook и не строит ShaderCompileWorker как скрытую часть кнопки.

-PrepareMaterials — отдельный тяжёлый путь, не добавлять его автоматически при обычной code build. Проектные инструкции требуют сначала получить совместимый shared cook, проверить его и не запускать новый bake/cook только потому, что локально чего-то не хватает.

В доступных L2Build MCP actions нет отдельной команды «автоматически выбери incremental или full rebuild» и нет безопасного общего full_rebuild. Обычная инкрементальность достигается штатным UBT reuse. Удаление Intermediate/DDC/outputs, Clean/Rebuild/Force — не обычный способ исправления ошибки; полная очистка должна быть отдельным осознанным решением.

### 5.3 Build-Team / L2Build MCP уже существует

**Статус: VERIFIED_EXISTING в L2UE5.8; подключение к конкретной Lumen installation — NEEDS_RUNTIME_VERIFICATION.**

В L2UE5.8 есть Build-Team/L2BuildDesktop.exe и Build-Team/L2Build.exe. L2Build.exe mcp предоставляет MCP интерфейс к локальному Desktop через named pipe под тем же Windows-пользователем.

Основные действия:
- build_plan, build, build_status — план/запуск/статус выбранных Win64 UBA targets;
- verify_cook — проверка локального Windows cook против исходников, receipt и engine pin;
- history, download_cook, deploy_cook, publish_cook — опубликованные cook артефакты;
- client_plan, client_stage — проверка/установка в systemUE;
- cook, prepare_reissue, publish_reissue — producer route;
- status, sessions, lead, assist, stop, cache_status, cache_check, cache_sync, cache_put, cache_get.

Каталог UBA targets в Build-Team/BuildTargets.json включает, среди прочего, L2World, L2WorldDev, L2Client, L2ClientEditor, ShaderCompileWorker, EpicWebHelper и MaterialBake. build_plan и build принимают явно выбранные цели; build исполняет их на активном UBA leader. BuildTargets.ps1 использует TeamBuild UBA route.

**Не путать UBA и полноценную очередь Horde.** Документы L2UE5.8 описывают фактический командный маршрут как L2BuildDesktop + прямой UBA/WSS + Cloud DDC и хранилище опубликованных cook. Полноценная стандартная Horde job queue требует работающего MongoDB; считать её установленной только по слову Horde нельзя.

Обычный работник в первую очередь получает готовый совместимый cook, а не запускает cook самостоятельно. Cook через L2Build — producer route, который выполняет PrepareWorldMaterials.ps1 -TeamBuild, затем публикует результат.

**Ключевая неизвестная:** Lumen умеет подключать stdio upstream MCP по фиксированному абсолютному executable path и фиксированным аргументам. Но текущая конфигурация пользователя хранится вне Git в owner-edited upstreams.json. Поэтому из репозитория нельзя доказать, что L2Build.exe mcp уже подключён к его текущему Lumen. Кроме того, L2Build MCP actions требуют явной классификации exact tool names через upstream readOnlyTools/writeTools; write actions должны оставаться защищёнными. Нужно проверить upstream_status/upstream_list_tools и локальный allowlist, прежде чем считать весь Build-Team набор доступным модели.

### 5.4 Запуск клиента, TestQueue, replay и screenshots в самом L2UE5.8 уже есть

**Статус: VERIFIED_EXISTING в проекте; готовый Lumen end-to-end workflow не подтверждён.**

- Build/RunWorld.ps1 запускает установленный systemUE/L2.exe; поддерживает Map, RHI (Default/D3D11/D3D12), diagnostics, ExitAfterFrames, Screenshot и ScreenshotFrame.
- Tools/Replay/run-replay.ps1 поддерживает record/replay, режимы trigger, realtime, fast, frames; создаёт PNG screenshot и log, задаёт frame/time limits.
- Tools/TestQueue/run-client.ps1 сериализует запуск одного клиентского экземпляра на ПК, проверяет admission/approval, берёт mutex, ждёт окончания UBT/cl/link (если не задан NoWaitForBuilds), следит за timeout/hang, сохраняет журнал и завершает зависший процесс.
- Fixture replay может работать без GameServer; AGENTS.md и docs/workflow/BUILD.md требуют использовать подходящий offline/fixture путь, а live server запускать только с разрешением владельца.
- Профиль разработки/исследований/сборки/cook/приёмки в AGENTS.md — ClassicAden; Live/Main, Classic и Arena исключены для этого проектного маршрута.

То есть проект умеет запускать клиент и сохранять скриншот/лог через свои скрипты. Но в L2Build MCP action list нет отдельного run_replay, capture_screenshot или launch_game tool. Наличие PowerShell/Python scripts в репозитории не означает, что ChatGPT получил их как готовый безопасный tool.

### 5.5 В L2UE5.8 есть профилировщики и performance capture

**Статус: VERIFIED_EXISTING в проекте; Lumen integration — NEEDS_IMPLEMENTATION/VERIFICATION.**

Tools/Perf/README.md описывает:
- встроенные клиентские -L2SampleGameThread, -L2SampleFocus, -L2SamplePackets, -L2SampleFunctions;
- -L2MemReport, -L2MemTrimProbe, -L2WorkLog;
- -L2ProfileGpu / ProfileGPU;
- -L2HitchStacks;
- Tracy capture и uProf workflow;
- Tools/Perf/capture_passport.ps1 для паспорта сцены/процесса/артефактов;
- скрипты для разбора профилей и сравнений.

В документации явно указано, что некоторые профилировщики сами создают overhead; например heap profiling нельзя напрямую сравнивать с прогоном без него. Для воспроизводимых замеров нужны PID, EXE/PDB identity, HEAD/dirty source, scene/config, RHI, resolution, FPS cap, foreground/diagnostics и фактическое окно измерения.

Следовательно, профилировщики не отсутствуют в L2UE5.8. Отсутствует проверенный сквозной Lumen workflow, который выбирает правильный capture recipe, безопасно запускает/подключает collector, ждёт завершения, забирает артефакты, передаёт их модели и формирует сравнимый отчёт.

### 5.6 Что именно не хватает для визуальной/игровой приёмки

Текущая граница:

| Возможность | В проекте L2UE5.8 | Готовность в Lumen |
|---|---|---|
| TU compile | compile_ubt_tu.py | Выполняется через Python alias; реальный успешный прогон показан владельцем |
| UBT incremental target build | BuildWorld.ps1, BuildTargets.ps1 | Возможен через script/Build-Team MCP, но точная локальная интеграция не подтверждена |
| UBA / team build | L2BuildDesktop + UBA/WSS | Нужен подключённый и разрешённый L2Build MCP upstream |
| Shared cook / verify / deploy | L2Build MCP и Build-Team scripts | Нужен подключённый upstream и точная write allowlist |
| Replay/TestQueue | Tools/Replay, Tools/TestQueue | Нет готового typed MCP action в L2Build; не считать интегрированным |
| Screenshot PNG | RunWorld.ps1/run-replay.ps1 | Generic image attachment в Lumen есть, но нет локального screenshot-to-MCP-image tool |
| CPU/GPU/memory profiling | Tools/Perf, Tracy, uProf, ProfileGPU | Нет готового orchestration/collector/report MCP workflow |
| Визуальное сравнение | В проекте есть отдельные capture/compare scripts и данные | Нет единого model-visible pipeline для захвата, сравнения и передачи evidence |
| Mouse/keyboard/window control | Для агента не предусмотрено; проектные правила сохраняют ввод/фокус владельца | Нет desktop Computer Use backend |

**Вывод владельца, подтверждённый текущим обсуждением:** запускать игру только ради запуска сейчас бессмысленно, если модель не получает нужные наблюдения и не может проверить результат. Это не повод срочно добавлять launch_game в Lumen. Сначала нужен полный evidence loop: управляемый fixture/replay или разрешённый live run → screenshot/profile/log artifacts → передача модели → comparison/analysis → понятный PASS/FAIL и handback. До этого текущий офлайн-first workflow рационален.

## 6. Будущая архитектура: что предлагается, но ещё не утверждено

### 6.1 Task-aware loop

**Статус: RECOMMENDED_NOT_APPROVED.**

Над существующим циклом можно добавить минимальный task harness:
1. Card contract с типом задачи и acceptance criteria.
2. Durable checkpoint по project + task ID.
3. Явные состояния continue/complete/blocked/awaiting-owner.
4. Ограниченное автопродолжение только при явном task_continue.
5. No-progress detector, итерационный/временной лимит и user stop.
6. Доказательства в checkpoint: diff, команды, exit codes, test result, handback.

Не строить второй LLM runtime. Не продолжать автоматически после любого обычного финального ответа.

### 6.2 UE QA integration поверх существующего проекта

**Статус: OUT_OF_SCOPE_FOR_NOW как немедленная реализация; направление на будущее.**

Если владелец решит автоматизировать полный игровой контур, предпочтительно добавлять небольшие typed MCP recipes поверх существующих Build-Team, Tools/TestQueue, Tools/Replay и Tools/Perf, а не создавать параллельные build/replay/profiler systems.

Возможные будущие инструменты:
- l2_build_plan / l2_build с явным target/configuration и запретом неявного clean;
- l2_verify_cook, l2_stage_client с существующими receipts/mutexes;
- l2_replay_run с заранее заданными replay mode, timeout, ClassicAden scope и TestQueue admission;
- l2_capture_screenshot / l2_collect_artifact, которые возвращают MCP image content или проверенные artifact references;
- l2_profile_capture для выбранного uProf/Tracy/ProfileGPU recipe и обязательного scene passport;
- l2_compare_evidence для сравнения с эталоном и выдачи числового/визуального diff.

Условия безопасности:
- Никакого generic shell и снятия executable allowlist.
- Никаких скрытых mouse/keyboard injections и захвата фокуса.
- Сохранять TestQueue и build/client mutexes, admission и timeout/hang policy.
- Никакого автоматического live server запуска без разрешения владельца.
- Не запускать cook автоматически для обычного теста; использовать совместимый shared cook.
- Не запускать полный rebuild/clean и не удалять Intermediate/DDC без отдельного основания и явного разрешения.
- Скриншот/профиль считается доказательством только при наличии scene/build/EXE/RHI/config паспорта.
- Tool result должен передавать изображения как MCP image content, а не просто печатать путь к PNG.
- Для GPU/Tracy/uProf учитывать overhead и использовать сравнимые окна.

Это направление не следует реализовывать до согласования владельцем. Сейчас достаточно проверить, подключён ли существующий L2Build MCP, и продолжать пользоваться уже работающими офлайн-проверками.

## 7. Что не нужно делать

**Статус: зафиксированные ограничения и рекомендации.**

- Не переписывать ядро Lumen и не строить второй model runtime.
- Не превращать Python subprocess в стандартный способ запуска произвольных процессов.
- Не добавлять generic shell/PowerShell/cmd alias и не снимать security gates.
- Не запускать игру только ради наличия факта запуска.
- Не дублировать Build-Team, UBT, cook, TestQueue, replay и profiling tools проекта.
- Не добавлять параллельный game control через mouse/keyboard, который конфликтует с вводом владельца.
- Не распараллеливать весь model tool loop и зависимые writes.
- Не увеличивать global job concurrency без измерений.
- Не делать blind continuation после обычного final answer.
- Не объявлять research/localization завершённой implementation-карточкой без evidence, но и не требовать code diff для research/documentation задач.
- Не считать client_stage=0 или успешный TU compile доказательством игровой/runtime/GPU приёмки.

## 8. Реестр решений и backlog

| Пункт | Статус | Следующее действие |
|---|---|---|
| Автопрокрутка ChatGPT, включая background tabs, без фокуса | USER_APPROVED_BACKLOG | Спроектировать и реализовать с критериями §1.1 |
| Поломка DOM/UI: orphan action toolbars и дубли stale turns | FIXED_PENDING_REAL_SITE_VERIFICATION | Адресный фикс и synthetic tests опубликованы; проверить на реальной странице ChatGPT |
| Project Instructions per project, реально model-visible | USER_APPROVED_BACKLOG | Спроектировать injection/storage/isolation; затем E2E |
| Ускорение всего обменного контура | USER_APPROVED_DIRECTION | Измерить текущие узкие места, затем адресные изменения |
| Upstream tool metadata cache | RECOMMENDED_NOT_APPROVED | Проверить SDK TTL/cache на Agent Bridge |
| Git diff batching | RECOMMENDED_NOT_APPROVED | Бенчмарк 1/10/50 файлов |
| Bounded upstream read-only batch | RECOMMENDED_NOT_APPROVED | Отдельный design + security/ordering tests |
| Bounded parallel workspace search | RECOMMENDED_NOT_APPROVED | Только если benchmark оправдает |
| Task contract + checkpoint + continuation protocol | RECOMMENDED_NOT_APPROVED | Сначала согласовать минимальный формат карточки и state machine |
| L2Build MCP подключён в текущей установке Lumen | NEEDS_RUNTIME_VERIFICATION | Проверить локальный upstream config, upstream_status, upstream_list_tools, exact allowlists |
| Полный replay/screenshot/profiler loop через Lumen | OUT_OF_SCOPE_FOR_NOW | Вернуться после согласования и определения нужных evidence paths |
| Автозапуск игры как отдельная функция без наблюдаемости | OUT_OF_SCOPE_FOR_NOW | Не реализовывать |
| Скриншот TU compile L2AnimatedMeshComponent.cpp, exit 0 / 45,6 s | USER_PROVIDED_EVIDENCE | Сохранить как доказательство адресной компиляции; не трактовать как full link/game acceptance |

## 9. Приоритеты внедрения

1. **Автопрокрутка** — bounded browser-side UX change, первая утверждённая функция.
2. **Project Instructions** — спроектировать фактическое model-visible injection и cross-project isolation; после этого реализовать.
3. **Batching/performance** — сначала получить baseline, затем небольшие оптимизации с доказанным эффектом.
4. **Task-aware agent loop** — только после отдельного согласования card contract/checkpoint/continuation.
5. **UE visual QA** — не запускать как отдельную задачу сейчас; сначала проверить подключение существующего L2Build MCP. Полный QA workflow — отдельное будущее решение.

## 10. Связанные документы и источники истины

### В Lumen Link

- [FUTURE-IMPROVEMENTS.md](FUTURE-IMPROVEMENTS.md) — первоначальные пользовательские требования по autoscroll и project instructions.
- [BATCHING-PERFORMANCE-AUDIT.md](BATCHING-PERFORMANCE-AUDIT.md) — подробный batching audit и measurement plan.
- [CHAT-AGENT-MODEL-AUDIT.md](CHAT-AGENT-MODEL-AUDIT.md) — независимый разбор chat vs agent и task-harness proposal.
- [ARCHITECTURE.md](ARCHITECTURE.md) — текущие границы MCP server, profiles, command workflow и Lumen architecture.
- [CHATGPT_SETUP.md](CHATGPT_SETUP.md) — установка, ограничения, локальные инструменты и исторические заметки о batching.

### В L2UE5.8

- [AGENTS.md](https://github.com/4ipolino23/L2UE5.8/blob/main/AGENTS.md) и [CLAUDE.md](https://github.com/4ipolino23/L2UE5.8/blob/main/CLAUDE.md) — инструкции исполнителям.
- [Build-Team/README.md](https://github.com/4ipolino23/L2UE5.8/blob/main/Build-Team/README.md) — L2BuildDesktop, UBA, MCP/CLI, cook и client stage.
- [docs/testing/BUILD-FOUNDATIONS.md](https://github.com/4ipolino23/L2UE5.8/blob/main/docs/testing/BUILD-FOUNDATIONS.md) — UBT, UBA, DDC, cook и инкрементальность.
- [docs/testing/BUILD-DESKTOP.md](https://github.com/4ipolino23/L2UE5.8/blob/main/docs/testing/BUILD-DESKTOP.md) — получение/проверка/установка shared cook.
- [docs/workflow/BUILD.md](https://github.com/4ipolino23/L2UE5.8/blob/main/docs/workflow/BUILD.md) — правила сборки, fixtures, client locks и live permission.
- [Tools/Common/compile_ubt_tu.py](https://github.com/4ipolino23/L2UE5.8/blob/main/Tools/Common/compile_ubt_tu.py) — адресная TU compilation.
- [Build-Team/src/AgentCommands.cs](https://github.com/4ipolino23/L2UE5.8/blob/main/Build-Team/src/AgentCommands.cs) — фактический набор L2Build MCP actions.
- [Build-Team/BuildTargets.ps1](https://github.com/4ipolino23/L2UE5.8/blob/main/Build-Team/BuildTargets.ps1) и [Build-Team/BuildTargets.json](https://github.com/4ipolino23/L2UE5.8/blob/main/Build-Team/BuildTargets.json) — UBA target catalog/recipes.
- [Build/BuildWorld.ps1](https://github.com/4ipolino23/L2UE5.8/blob/main/Build/BuildWorld.ps1) — обычная инкрементальная C++ build.
- [Build/RunWorld.ps1](https://github.com/4ipolino23/L2UE5.8/blob/main/Build/RunWorld.ps1) — launch/screenshot/RHI/diagnostics options.
- [Tools/Replay/run-replay.ps1](https://github.com/4ipolino23/L2UE5.8/blob/main/Tools/Replay/run-replay.ps1) и [Tools/TestQueue/run-client.ps1](https://github.com/4ipolino23/L2UE5.8/blob/main/Tools/TestQueue/run-client.ps1) — replay, screenshot, admission, queue and timeout.
- [Tools/Perf/README.md](https://github.com/4ipolino23/L2UE5.8/blob/main/Tools/Perf/README.md) — встроенные CPU/GPU/memory profiler routes, Tracy/uProf and evidence passport.

### Ключевые Lumen source paths

- src/config.ts — profiles, command alias validation, upstream config.
- src/process/run-process.ts — shell:false, environment, timeout, output cap/redaction, process tree.
- src/mcp/server.ts — run_job, job_wait, batch_read, project_snapshot, upstream tools.
- src/jobs/job-manager.ts — job queue and execution state.
- scripts/native/native-agent.mjs — per-project executor, dynamic aliases, owner-edited upstreams/limits.
- vendor/web-mcp-bridge/background/job-wait.js — local long wait.
- vendor/web-mcp-bridge/content_scripts/utils.js — MCP image parsing.
- vendor/web-mcp-bridge/content_scripts/adapters/base_adapter.js — file/image attachment and ChatGPT composer delivery.
- vendor/web-mcp-bridge/content_scripts/core_bridge.js — protocol, tool execution, delivery, prompt injection and queue.

## 11. Правило обновления этого документа

Это каноническая сводка, а не замена исходным детальным аудитам.

При новых решениях:
1. Сначала определить, является ли это пользовательским требованием, подтверждённым фактом или предложением.
2. Не менять USER_APPROVED_BACKLOG на RECOMMENDED_NOT_APPROVED без прямого решения владельца и наоборот.
3. После реализации переместить пункт в VERIFIED_EXISTING, указав commit и acceptance evidence.
4. При изменении кода обновлять ссылки/снимки и не оставлять устаревшее утверждение как факт.
5. Не записывать runtime benchmark gains, пока не проведено воспроизводимое измерение.

**Текущий результат консолидации:** runtime-код не изменялся; UE build/cook/game/replay/profiler jobs не запускались. Документ фиксирует требования, source-level findings, пользовательское screenshot evidence и предложения с явным статусом.
