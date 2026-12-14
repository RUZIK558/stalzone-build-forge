# Stalzone Build Forge

Десктопное приложение для Windows, которое собирает сборки артефактов для STALZONE по данным калькулятора [stalzone.wiki](https://stalzone.wiki/builds-calculator).

## Что умеет

- Запрашивает **бюджет**, **режим** (Сессионки / Опен мир / оба) и **цели**.
- Обязательно добавляет артефакт с **восстановлением выносливости** в каждую сборку.
- Считает статы по формуле калькулятора с учётом качества, заточки и эффективности контейнера.
- Балансирует радиацию, температуру, пси, био и другие накопления контр-артефактами.
- Берёт реальные цены аукциона через API сайта и проверяет бюджет.
- Отдаёт краткий разбор от модели **IceMan Free** (`oc/iceman-free`) через локальный 9Router.
- Светлая и тёмная темы; настройки сохраняются.

## Первый запуск

Приложение само запускает локальный сервер 9Router. В окне подключения:

1. Проверьте пути к `node.exe` и `custom-server.js` (по умолчанию — `%LOCALAPPDATA%\9router-runtime\...`).
2. Нажмите **«Запустить и проверить»** — приложение поднимет сервер и проверит модель.
3. Если поле ключа пусто, вставьте ключ из панели 9Router. Ключ также подтягивается из `%USERPROFILE%\.config\opencode\opencode.json`.

Адрес API по умолчанию: `http://localhost:20128/v1`, модель: `oc/iceman-free`.

## Сборка из исходников

Нужен Node.js (например, встроенный в 9Router).

```powershell
npm install
npm run dist
```

Установщик появится в `dist/` (`Stalzone Build Forge Setup 1.0.0.exe`).

## Проверка движка

```powershell
node test-engine.js
```

Тест загружает реальные данные API и проверяет: все слоты заполнены, есть восстановление выносливости, сборки получаются для обоих режимов.

## Источники данных

- `GET https://stalzone.wiki/api/builds-calculator/items/?category=artefact`
- `GET https://stalzone.wiki/api/builds-calculator/items/?category=containers&category=backpacks`
- `POST https://stalzone.wiki/api/exbo/uwu/builds-calculator/price`

Лицензия: MIT.
