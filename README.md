# Доски VALPOD

Холст для проектов на базе [Excalidraw](https://github.com/excalidraw/excalidraw) (MIT): https://valpod87.github.io/board/

- Несколько досок, список слева.
- Всё сохраняется в браузере (IndexedDB).
- Синхронизация между устройствами — в приватный репозиторий `VALPOD87/boards` (⚙ внизу слева, нужен fine-grained токен с доступом Contents: Read and write только к нему). В этом публичном репозитории лежит только код.

Сборка: `npm i && npx vite build`, содержимое `dist/` — в ветку `gh-pages`.
