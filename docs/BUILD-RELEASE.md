# Полная сборка Lumen Link для Windows

## Что делает Build-Release.bat

Запуск из корня чистого Git checkout одной командой:

1. Проверяет Node.js, npm, Git и компилятор .NET Framework.
2. Устанавливает точные зависимости через `npm ci`.
3. Запускает полную проверку TypeScript, unit и DOM tests.
4. Устанавливает Chromium и запускает source acceptance.
5. Собирает изолированный Native Host и прогоняет harness E2E.
6. Собирает Windows installer с Native Host, локальным runtime, закреплёнными Node.js/MinGit и расширением.
7. Запускает acceptance уже на упакованном расширении.
8. Проверяет Manifest V3, nativeMessaging, обязательные runtime-файлы, source commit и SHA-256 каждого файла распакованного расширения.
9. Копирует установщик и распакованное расширение в отдельную папку релиза. Существующие папки релизов не перезаписываются.

BAT прекращает работу при любой ошибке и возвращает ненулевой exit code. Он не копирует пользовательские настройки, токены, upstreams, policy, SSH-ключи или локальные данные.

## Требования

- Windows 10/11.
- Node.js 22.12.0 или новее и npm.
- Git for Windows.
- Windows PowerShell 5.1.
- .NET Framework 4.x compiler (`csc.exe`).
- Интернет для установки npm-зависимостей и получения закреплённых build dependencies/Chromium.

Рабочее дерево Git должно быть чистым и закоммиченным. Это намеренное требование: EXE и unpacked extension должны иметь один однозначный source commit.

## Сборка

Из корня репозитория запустить:

```bat
Build-Release.bat
```

Выполняются все проверки, harness E2E, сборка installer и packaged extension acceptance. BAT не использует старый EXE как замену новой сборке.

## Результат

Каждый запуск создаёт новую папку:

```
.packaging/releases/<commit>-<timestamp>/
  Lumen-Link-Setup.exe
  extension/
  extension-checksums.json
  release-info.json
  README-RELEASE.txt
```

- `Lumen-Link-Setup.exe` — установщик. Включает Native Host и необходимые локальные компоненты; регистрирует Native Messaging host и устанавливает расширение.
- `extension/` — свежее распакованное расширение, собранное тем же запуском из тех же исходников. Его можно загрузить в Chrome через Load unpacked.
- `release-info.json` — source commit, extension revision и SHA-256 installer/native host/uninstaller.
- `extension-checksums.json` — SHA-256 файлов распакованного расширения.

Build script проверяет source commit и все перечисленные хэши до публикации папки релиза.

## Установка в Google Chrome

1. Запустить `Lumen-Link-Setup.exe` и завершить установку. Это устанавливает локальный Native Host и регистрирует его для extension ID Lumen Link.
2. Открыть `chrome://extensions`.
3. Включить «Режим разработчика».
4. Нажать «Загрузить распакованное расширение».
5. Выбрать папку `extension` из созданной папки релиза.
6. Если Lumen Link уже был загружен, Chrome обновит существующее расширение с тем же extension ID; при необходимости нажать «Обновить» на карточке.

Не загружайте extension до установки Native Host: панель может открыться, но локальные инструменты не подключатся.

## Обновление

Повторно запустить BAT из нового чистого commit. Он создаст новую release-папку и не удалит старую. Запустить новый installer, затем загрузить новую папку `extension` в Chrome или обновить существующую карточку с тем же ID.

## CI

Windows workflow запускает тот же `Build-Release.bat`, что и локальная сборка, и прикладывает проверенный release bundle как GitHub Actions artifact. Артефакт привязан к commit workflow run.
