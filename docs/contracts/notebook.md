# Контракт исследовательского notebook

## Граница данных

Jupyter notebook входит в Canvas как обычная нативная file-карточка JSON
Canvas:

```json
{
  "id": "research-notebook",
  "type": "file",
  "file": "Research/Study.ipynb",
  "x": 0,
  "y": 0,
  "width": 900,
  "height": 680
}
```

`.canvas` хранит только ссылку и геометрию карточки. Ячейки, outputs, notebook
metadata и runtime identity туда не копируются. Перемещение карточки изменяет
`.canvas`, а редактирование notebook изменяет `.ipynb`; drawing transaction к
notebook не применяется.

Advanced Canvas host наблюдает нативные file nodes и предоставляет
жизненный цикл mount внутри их content area. Он не читает NBFormat и не
становится владельцем notebook. Отдельная вкладка `.ipynb` использует
публичные `registerView` и `registerExtensions`; Canvas mount изолирован в host
adapter, поскольку публичного Obsidian API регистрации Canvas embed нет.

## Единственный владелец документа

```text
.canvas file node -> NotebookFeature -> NotebookSession(path)
                                      -> YNotebook <-> Jupyter document session
                                                   -> .ipynb
```

`NotebookSessionRegistry` канонизирует vault-relative путь и выдаёт leases на
одну `NotebookSession` для этого пути. Несколько карточек и отдельная
`.ipynb`-вкладка поэтому видят один `YNotebook`, одну историю изменений и один
Jupyter document provider.

Writable notebook существует только после синхронизации `YNotebook` с
Jupyter Server. Сохранение отправляется через collaboration connection, после
чего provider ожидает, пока Jupyter Contents API вернёт записанное состояние.
Прямой `Vault.modify`, параллельная writable-копия и sidecar-файл не являются
допустимыми путями записи.

Vault-чтение используется только для исходного immutable snapshot. Snapshot
остаётся доступен в read-only режиме, если:

- Jupyter document provider не поднялся или отключился;
- collaboration session сообщила внешний конфликт;
- NBFormat не может пройти через `YNotebook` без потери неизвестного root/cell
  поля, неизвестного типа ячейки или некорректного cell id.

В read-only режиме toolbar и редакторы отключены. Система не подменяет
отсутствующий Jupyter прямой записью `.ipynb`.

Поддерживается NBFormat `4.x`. Само открытие notebook не должно переписывать
multiline source, rich outputs, metadata или старый документ только ради
добавления cell ids.

## Один server, session и kernel

```text
canonical notebook path -> one Jupyter session -> one kernel
                         -> UI execution queue
                         -> widgets/comms
                         -> external Jupyter MCP when explicitly attached
```

`JupyterServerCoordinator` сначала ищет доступный loopback Jupyter Server,
чей `root_dir` покрывает vault. Внешний server переиспользуется и не
останавливается плагином. Если подходящего server нет, coordinator лениво
запускает один `jupyter server` на `127.0.0.1`, случайном порту, без browser,
terminals и remote access. Token owned server хранится через Obsidian
`SecretStorage`, а не в `.canvas`, `.ipynb`, логах или receipt.

`JupyterRuntime` держит одну Jupyter session connection и одну
последовательную execution queue на канонический notebook path. Он
подключается к уже существующей Jupyter session того же пути либо создаёт её с
managed kernelspec. UI, RenderMime, ipywidgets и внешняя агентная сессия должны
использовать exact `kernelId`; создание второго raw kernel нарушает контракт.

Настройка **Keep Python kernels alive** определяет, остаётся ли runtime после
закрытия последней поверхности. Она не создаёт второй runtime и не меняет
владельца документа.

Rename или delete `.ipynb` безусловно закрывает document session и runtime
прежнего пути: настройка удержания kernel не сохраняет orphan runtime для уже
не существующего имени. Notebook runtime загружается только при открытии
`.ipynb`, появлении notebook-карточки или явной notebook-команде. Yjs, Jupyter,
Lumino, ipywidgets и Plotly собраны в один `notebook-vendor.cjs`: его API и
constructor identity сохраняются в process-global registry. Loader вычисляет
SHA-256 sidecar перед использованием; новый hash в уже живом процессе требует
холодного перезапуска вместо создания второго мира конструкторов.

При reload плагина teardown Promise публикуется через глобальный generation
fence; новый `NotebookFeature` ждёт завершения предыдущих sessions и owned
server. Сам vendor при совпадающем hash не исполняется повторно.

Поверхность владеет конкретными RenderMime и widget views, а kernel manager —
общим comm target. Поэтому закрытие сначала освобождает views, затем manager.
Obsidian может снять DOM file-view до вызова его async `onClose`; в этой точке
`reconcileLuminoAttachment` передаёт Lumino пропущенный detach lifecycle через
публичный `MessageLoop`, после чего обычный `dispose` остаётся единственным
путём освобождения. Live-gate ждёт завершения generation fence и только затем
проверяет поздние developer errors.

## User-owned Python environment

Владелец окружения — пользователь. `ProjectEnvironmentManager` только находит
и проверяет готовое окружение. Для notebook выбирается
ближайшая вверх по vault исследовательская папка с `pyproject.toml` или
`uv.lock`; если её нет, владельцем становится папка самого notebook.

Пользователь заранее создаёт воспроизводимое окружение:

```text
research folder -> pyproject.toml + uv.lock + .venv
                -> ipykernel + ipywidgets
                -> canvas-research-<project-hash> kernelspec
```

Команда **Notebook: Connect Python environment** проверяет эти три артефакта и
регистрирует готовый `.venv` как пользовательский Jupyter kernelspec. Плагин не
вызывает `uv init`, `uv add`, `uv remove` или `uv sync` и не меняет зависимости.

**Fresh run** повторно читает текущее `uv.lock`, перезапускает тот же session
kernel и исполняет все code cells по порядку. Обычный **Run all** не
перезапускает kernel и не создаёт clean-run receipt.

## Trust и rich outputs

Jupyter ContentsManager/NotebookNotary остаётся владельцем trust. Persisted
`cell.metadata.trusted` учитывается только после того, как notebook загрузил
Jupyter provider. Явная команда **Trust notebook outputs** сначала сохраняет
текущий документ, затем вызывает Jupyter Contents API `trust`.

До подтверждённого trust активное HTML/SVG/widget-содержимое не получает
доверенный путь рендеринга. Текст, Markdown, изображения, LaTeX, ошибки и
неизвестные MIME-типы проходят через единый `RichOutputRenderer`; ipywidgets
используют comms того же kernel, а не отдельный frontend runtime.

## Research provenance

Один ref-counted `NotebookResearchCoordinator` обслуживает все поверхности
канонической `NotebookSession`. Он держит одну последовательную очередь
refresh/attach/finalize, поэтому две карточки одного notebook не создают
параллельных владельцев provenance и поздний старый read не может перезаписать
более новое состояние.

Canvas Drawing владеет только одним стандартным namespace внутри root NBFormat
metadata:

```json
{
  "metadata": {
    "canvas_drawing": {
      "version": 1,
      "dataSources": [
        {
          "path": "Research/data/results.csv",
          "kind": "csv",
          "bytes": 128,
          "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
        }
      ],
      "cleanRun": {
        "kernelId": "jupyter-kernel-id",
        "executedCellIds": ["load", "model"],
        "completedAt": "2026-07-30T11:00:00.000Z",
        "hashes": {
          "cells": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "dataSources": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          "environment": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
        }
      }
    }
  }
}
```

Открытие чужого notebook без этого namespace не добавляет пустой
`canvas_drawing`, не создаёт ячейку и не вызывает save. Первая запись происходит
только при явном drop источника или после успешного fresh run.

`dataSources` принимает только канонические vault-local CSV, XLSX и JSON
пути. Запись хранит размер и SHA-256 реальных байтов. Порядок источников не
имеет смысла и канонически сортируется по path. Другие notebook metadata
namespaces не переписываются.

При drop coordinator также создаёт или обновляет обычную Markdown-ячейку с
читаемой таблицей `path / type / bytes / SHA-256`. Её cell metadata
`canvas_drawing: {version: 1, role: "data_sources"}` помечает производную
проекцию; root `metadata.canvas_drawing.dataSources` остаётся единственным
источником истины. Поэтому изменение проекции не меняет computational
freshness, а её удаление не удаляет tracked source.

`cleanRun` появляется только после успешного fresh run всех текущих code cells
в notebook order. Coordinator сначала фиксирует descriptors всех tracked
sources и monotonic data epoch, затем runtime исполняет notebook, после чего
sources перечитываются. Новый receipt допустим только если epoch не изменился,
pre/post descriptors совпадают, а текущий `uv.lock` совпадает с
`environmentLockHash` runtime receipt. Modify/rename/delete tracked source
меняет epoch даже когда файл успел вернуться к прежним bytes; нерелевантный
путь его не меняет.

Его hashes означают:

| Hash | Канонический вход |
|---|---|
| `cells` | ordered code-cell `id` и точный `source` |
| `dataSources` | отсортированные `path`, `kind`, `bytes`, `sha256` |
| `environment` | байты актуального `uv.lock` |

`cells` всегда вычисляется из immutable `receipt.executedCodeCells`, а не из
возможно уже изменившейся post-run `NotebookSession`. Если код изменился после
завершённого execution, receipt честно описывает исполненный snapshot, а
текущее состояние сразу показывается stale. Если data source или environment
изменились во время run, новый receipt не создаётся и предыдущий сохраняется
как свидетельство последнего определённого clean run.

Markdown и raw cells не меняют computational freshness. Состояние становится
stale, если изменились code source/order/ids, байты tracked source или
`uv.lock`; недоступный tracked source также не может считаться clean.
Предыдущий receipt сохраняется как след того, что именно было исполнено, а не
переписывается под новое состояние.

При rename tracked data source coordinator наблюдает обе стороны события:
старый путь становится недоступным, а новый путь проверяется отдельно. Это
исключает состояние, в котором rename в уже отслеживаемое имя оставляет
freshness неизменённым.

## Внешний агент и Jupyter MCP

Плагин не реализует notebook MCP. Агентная работа с ячейками остаётся у уже
существующего внешнего Jupyter MCP; `.canvas` содержит только нативную file-
карточку со ссылкой на notebook.

Для совместной с UI сессии внешний MCP подключается к тому же loopback server
с `start-new-runtime=false`, затем выбирает notebook в режиме `connect` и
передаёт exact `kernel_id` из `JupyterRuntime`. Внутри плагина JupyterLab
Services использует канонический `baseUrl` с завершающим `/`; на границе
существующего Jupyter MCP URL передаётся без завершающего `/`. Это
transport-нормализация одного server, а не второй server.

Token передаётся только в authenticated connection. Его нельзя включать в
Canvas metadata, notebook receipt, screenshots или отчёт live proof.

## Наблюдаемая проверка

Локальный entry point:

```bash
pnpm dev:install
pnpm live:notebook
```

`live:notebook` ограничен vault `Canvas Drawing Lab`, записывает receipt в
`artifacts/notebook/receipt.json` и screenshot в
`artifacts/notebook/notebook.png`, после чего восстанавливает fixture-файлы.
Наличие команды или артефакта само по себе не означает успешный результат:
текущее выполнение оценивается по `receipt.ok`, заполненным gates и отсутствию
`failure`.

Notebook gate должен делать наблюдаемыми как минимум:

```text
native file card -> shared YNotebook -> fresh execution receipt
                 -> external MCP edit on same kernel -> UI/document update
                 -> code/source/environment change -> stale state
```
