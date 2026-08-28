# Контракт хоста Obsidian Canvas

## Назначение

`AdvancedCanvasHost` — единственная граница, которая знает закрытые runtime-
объекты Obsidian Canvas. Он не реализует геометрию и не редактирует файл через
`Vault`; его ответственность ограничена жизненным циклом view, мировой
системой координат, нативными nodes/edges, общей историей и сохранением
глобального `metadata.canvas-drawing` и card-owned drawing blocks на native
nodes.

```text
Obsidian Canvas 1.12.7
          |
Advanced Canvas 6.5.0 events
          |
AdvancedCanvasHost
          |
DrawingWorkspace / one native history snapshot
```

Все остальные модули зависят от `CanvasHost` из
`src/host/canvas-host.ts`, а не от runtime-полей Canvas.

## Проверенная реализация владельца

Контракт проверен 2026-07-30 на:

| Владелец | Проверенная версия |
|---|---|
| Obsidian | `1.12.7` |
| Advanced Canvas | `6.5.0` |
| Advanced Canvas tag | `11c822b8494b9d0a7c3b57031b5c30d8ff3cb174` |
| Advanced JSON Canvas metadata | `1.0-1.0` |

Реальные события определены в
`Advanced Canvas/src/@types/CustomWorkspaceEvents.d.ts`, а вызываются
`src/patchers/canvas-patcher.ts`. Плагин Canvas Drawing не добавляет свои
prototype patches.

## Наблюдаемый DOM и координаты

Read-only probe через Obsidian CLI показал:

```text
.canvas-wrapper
|-- .canvas-card-menu       native bottom actions
|-- .canvas-controls        native right rail
`-- .canvas                 transformed world element
    |-- svg.canvas-edges
    |-- svg.canvas-edges
    |-- .canvas-node ...
    |   `-- .canvas-node-container
    |       `-- svg.canvas-drawing-native-card-plane
    `-- .canvas-node-interaction-layer
        `-- .canvas-node-resizer
            `-- .canvas-node-connection-point[data-side]
```

На проверенном viewport `.canvas` имел transform
`matrix(0.754043, 0, 0, 0.754043, 140.999, 126.447)`. Нативные nodes были
прямыми детьми `.canvas` и использовали мировые `translate(x, y)`.

Поэтому обе drawing-plane SVG являются прямыми детьми `canvas.canvasEl`:

- background вставляется до нативных edges;
- foreground вставляется после нативных nodes;
- никакой второй pan/zoom transform не вычисляется;
- screen-to-world выполняется только нативным `canvas.posFromClient`.

`CanvasHost.captureViewportImage()` является read-only проекцией этого же
view. `AdvancedCanvasHost` берёт client rect своего `canvas.wrapperEl` и через
Electron `webContents.capturePage` возвращает PNG вместе с native viewport,
который был виден в момент кадра. Так агент получает уже отрисованные native
cards, edge labels, drawing и web surfaces без второго renderer и без захвата
соседних workspace panes. Electron и private Canvas DOM остаются внутри
единственного host adapter. Перед capture host сопоставляет loaded workspace с
runtime data и экранными прямоугольниками видимых native nodes. К этому
моменту embedded surfaces завершают `aria-busy`, Markdown даёт
видимый текст, MathJax отмечает формулу `.math.is-loaded`, а
`document.fonts` переходит в `loaded`. Затем совпадение держится ещё
два render tick подряд; каждый tick использует rAF с 50-миллисекундным
fallback для фонового окна. Кадр выдаётся только после этого, поэтому его
пиксели относятся к той же версии, что и semantic receipt.

Contained drawing использует другой, card-owned mount. Хост выдаёт один
стабильный SVG lease внутри `.canvas-node-container` и переносит тот же root
при нативном DOM rerender. Его user coordinates совпадают с локальными Canvas
units карточки; поэтому move, z-order, resize clipping, delete и Undo выполняет
сама native card. Отдельного transform loop или screen-space overlay для
вложенных элементов нет.

## Проекция второго устройства

Peer-канал передаёт только стабильные проекции; приватные runtime-объекты
остаются внутри `AdvancedCanvasHost`:

| Действие | Владелец | Следствие |
|---|---|---|
| Показать движение карточек | `setPeerNativePreview(nodes)` | Хост запоминает исходные bounds и вызывает native `moveAndResize`; preview не создаёт history и save. |
| Завершить движение карточек | `commitPeerNativeBounds(nodes)` | Хост сначала возвращает исходные bounds, затем сливает финальные bounds в текущий `DrawingWorkspace` одним обычным commit. |
| Передать камеру | `getViewportState` / `setPeerViewport` | Используются native `x`, `y`, `zoom` и `setViewport`; документ не меняется. |
| Передать native selection | `getNativeSelection` / `setNativeSelection` | Native Set selection изменяется через `updateSelection`; следующий совпадающий event поглощается как receipt, а локальное различие снова публикуется. |

Одновременное локальное действие имеет приоритет над peer-preview. Если во
время проекции изменилось что-то кроме её bounds, хост восстанавливает только
проецируемую геометрию и пропускает локальное изменение в обычный native
lifecycle. При финальном peer commit неизвестные поля карточки берутся из
текущего host-owned JSON, поэтому канал не становится вторым владельцем node.

Pointer events принадлежат локальному `canvas.wrapperEl`. SVG по умолчанию
имеют `pointer-events: none`; конкретный интерактивный дочерний элемент может
явно включить hit testing.

`Pen` и `Marker` владеют каждым принятым Pencil/mouse contact на drawing
surface. Попадание в уже созданный stroke, его selection contour или resize
boundary начинает новый stroke; move и resize выполняет `Select`. Завершённый
freehand stroke остаётся невыбранным, поэтому следующий contact сразу может
пересечь его и продолжить штриховку.

На iPad `TouchHistoryGesture` наблюдает finger-pointer внутри того же
`canvas.wrapperEl`. Движущийся chord остаётся нативным pan/zoom Canvas.
Неподвижный chord из двух пальцев вызывает один `CanvasHost.stepHistory("undo")`,
из трёх — `stepHistory("redo")`; после 420 ms удержание повторяет тот же шаг до
отпускания или границы history. Pencil имеет отдельный `pointerType` и в этот
распознаватель не входит.

Chromeless web-widget следует нативному режиму embedded content. Пока node не
выбран, его blocker оставляет pointer sequence владельцу Canvas для selection и
move. Selection выдаёт content lease режим взаимодействия и передаёт interior
iframe; маленький grip внутри native container остаётся обычной точкой Canvas
movement, пока controls активны.

## Левая drawing-панель и Canvas chrome

`CanvasHost.acquireToolbarMount()` — единственная точка, через которую view
находит место для drawing toolbar. Хост возвращает view-local
`canvas.wrapperEl` с `placement: "left-rail"`: панель позиционируется
относительно своего Canvas и не зависит от нижнего card menu, split-view или
pop-out окна. Повторный acquire использует тот же parent; lease прекращается
после последнего `release()` либо при `host.dispose()`. Нативные action nodes
не клонируются, не переносятся и сохраняют свои click/pointer/drag listeners.

Видимость и disabled state левой панели остаются явной ответственностью Canvas
session. На desktop semantic tool groups живут внутри одной компактной рейки, а
contextual параметры раскрываются вертикально вправо. На iPad те же группы
становятся отдельными raised controls с 44 px touch targets; параметры
инструмента изначально свёрнуты, повторный tap по уже выбранному инструменту
переключает их горизонтальную полосу, а смена инструмента снова сворачивает её.
Contextual row выбранного drawing появляется автоматически, потому что
selection уже является явным предметом изменения. Геометрией, disclosure и
tooltip владеют `DrawingToolbar` и его responsive CSS-контракт.

Кнопка `File links` управляет только read-only проекцией. Пары file-карточек
берутся из публичного `MetadataCache.resolvedLinks` и рисуются одним
`pointer-events: none` SVG-слоем перед background drawings. Обратные ссылки
сходятся в одну слабую пунктирную линию, изменение metadata обновляет слой, а
нажатие кнопки сохраняет глобальную видимость в plugin settings. Обычные
Canvas edges продолжают владеть явно созданной семантической связью; проекция
сохраняет `.canvas` и его history байт-в-байт.

`Shape` является одним remembered picker в main rail; научные формы не имеют
второй панели:

```text
Shape: Rectangle | Ellipse | Diamond | Triangle
       Hexagon | Parallelogram | Cylinder | Cycle | Axis | Wave | Arc | Brace
```

Обычные восемь bounds-handles продолжают отвечать за размер. Параметрические
handles добавляются в тот же adorner, а не заменяют его: три вершины Triangle,
оба конца Axis, углы Arc, глубина и центр Brace, а также непрерывные параметры
обычных фигур редактируются на самом силуэте. Дискретные значения — число
колец, рёбер и цилиндрических уровней — получают slider в том же
`SelectionInspector`. Wave сохраняет по одной точке на каждом уровне `1/2`,
`1/4`, `1/8`: вертикальное движение меняет силу, горизонтальное — фазовый
сдвиг этого уровня. Направление Cycle, ориентация и curly/square вариант Brace
принадлежат тому же contextual row. Поэтому toolbar, drag и декларативный JSON
изменяют одну geometry, а не синхронизируют параллельные состояния.

Drawing-selection не создаёт второй набор параметров. `SvgScene` отдаёт
экранный rect уже отрисованного `g[data-selection-adorner]`, а `CanvasSession`
передаёт его в `DrawingToolbar` после selection, preview, refresh и viewport
events. Тот же contextual DOM становится горизонтальным
`[data-scope="selection"][data-positioned="true"]`, центрируется над adorner,
clamp-ится внутри view-local wrapper и при нехватке места раскрывается снизу.
Так shape, connector, measurement и freehand проходят через один экранный
anchor без второго world-to-client преобразования и без зависимости от
Advanced Canvas internals.

При одиночном drawing-selection одна кнопка
`[data-selection-properties="trigger"]` раскрывает существующий
`[data-selection-properties="panel"]`, вложенный в плавающий contextual row.
`DrawingToolbar` владеет только размещением и disclosure, а единственный
`SelectionInspector` — значениями, валидацией и drawing-операциями; смена exact
target закрывает flyout, refresh того же target оставляет его открытым.
Подпись каждого числового поля является scrub-control: горизонтальный drag
меняет значение существующего input, `Shift` ускоряет, `Alt` уточняет, а
pointerup проводит ровно ту же операцию, что и ручной ввод, одним history
snapshot. Pointer cancel возвращает исходное значение, readonly-поле жест не
принимает.
Transform объединяет X/Y/W/H/rotation в одну строку без отказа от точного input.
У Wave число повторов является stepper, уровни обертонов — сегментами `0..3`, а
Phase и Overtones — slider с точным числом рядом. Scrub и slider проводят
каждое промежуточное значение через чистый `applyTransaction` только в
`SvgScene` preview; завершение жеста очищает preview и делает одну обычную
операцию, поэтому live-отклик не создаёт параллельную модель или поток history.
Для selection из двух и более целей contextual row также раскрывает одно
нативное меню Align and distribute. Распределение доступно от трёх целей;
команды вызывают существующие `CanvasSession.align`/`distribute` и создают
обычный общий history snapshot.

`CanvasHost.isCanvasChromeTarget(target)` инкапсулирует обе приватные границы:
нижний card menu и правый control rail. Tool controller обязан проверить её до
захвата pointer event. Поэтому названия `.canvas-card-menu` и
`.canvas-controls` не выходят за `advanced-canvas-host.ts`.

`CanvasHost.isNativeCanvasTarget(target)` так же инкапсулирует фактические DOM
owners native nodes, их labels/affordances, общий node interaction layer и
semantic edges с labels. Select уступает им жест, если в этой точке нет
foreground drawing; их геометрию не подмешивают в binding hit-test визуальных
connectors.

World-point hit карточки проходит только через
`CanvasHost.hitNativeNode(point)` -> native `canvas.hitTestNode(point, 0)`.
Нормализованный `DrawingWorkspace.nativeNodes` отсортирован по ID и не хранит
визуальный z-order, тогда как runtime spatial index возвращает верхнюю карточку
по её фактическому `zIndex`.

Drop одной vault-папки целиком принадлежит штатному `DragManager` и Canvas.
Obsidian рекурсивно выбирает файлы и вызывает свой `createFileNodes`; private
adapter расширяет именно этот фабричный результат одной обычной `group` с
именем папки и отступом 20 Canvas-единиц вокруг фактических bounds карточек.
Группа создаётся с `save: false` и `focus: false`, а окружающий native drop
выполняет единственный `requestSave`, поэтому карточки и группа попадают в один
Undo snapshot. Пустая папка даёт пустую группу штатного размера в точке drop;
обычные file/files drops сохраняют исходное поведение Canvas.

Obsidian использует один общий `.canvas-node-interaction-layer`, который
перемещается поверх текущей карточки. Поэтому connection point не является
потомком `node.nodeEl`. `CanvasHost.getNativeConnectionHandle(target)` внутри
private adapter проверяет точный connection point, его принадлежность общему
interaction layer, текущий `nodeInteractionLayer.target`, идентичность этого
target в `canvas.nodes` и cardinal `data-side`. Наружу выходят только
`{id, bounds, anchor}`; selector и runtime target не покидают host.

Connection point имеет ровно одного владельца в каждом явном режиме:

```text
Select     -> untouched native pointer sequence -> semantic edge or native drop menu
Arrow tool -> wrapper capture -> visual create_connector -> bound or free endpoint
```

Select держит два исключительных домена. Native card/edge остаётся только в
`canvas.selection`; drawing IDs остаются только в `ToolSession.selection`.
Клик по drawing очищает native selection, а появление native selection очищает
drawing selection. Хост не создаёт временных Canvas nodes, не наблюдает native
menu и не подменяет `requestSave` либо `cloneData`.

Blank-space marquee получает один исходный pointer sequence у Obsidian.
`ToolSession` пассивно вычисляет enclosed drawings, не вызывает
`preventDefault`, не захватывает pointer и не рисует второй marquee. Если
Obsidian завершил тот же жест с выбранной карточкой или связью, drawing result
сбрасывается; если native selection пуст, результатом становятся drawings.

У одиночной замкнутой area-фигуры внешний силуэт одновременно является
resize-поверхностью. В пределах 12 экранных пикселей от него курсор принимает
направление существующего восьмистороннего resize, а внешний контур плавно
проявляется из прозрачности; постоянной рамки и отдельной кнопки нет. Opposite
side остаётся неподвижной, preview и commit используют прежние
`resizeRotatedBoundsFromHandle` -> `scaleGeometry`. Внутренние кольца ellipse и
seams cylinder не входят в resize-контур, а умные параметрические точки имеют
приоритет. Open scientific paths сохраняют endpoint/parameter controls и
обычное перетаскивание своей линии.

Resize общего drawing adorner создаёт одну human-транзакцию из `set_geometry`
для выбранных drawing members. Нативные карточки, их move/resize surfaces и
геометрия остаются целиком у Obsidian. Повёрнутая фигура сохраняет собственный
silhouette-resize; неоднозначный multi-resize с поворотом не создаёт handles.

Exclusive drawing-selection поддерживает нативный словарь действий без
перехвата чужих форматов: Ctrl-drag на Windows/Linux и Option-drag на macOS
создают world-space copy, Cmd/Ctrl+D дублирует со смещением, стрелки двигают,
Delete удаляет, Escape снимает selection. Copy/cut/paste использует отдельный
MIME `application/x-obsidian-canvas-drawing+json`; text editors и native
selection остаются владельцами своих clipboard events. На macOS только
`contextmenu`, порождённый уже захваченным Ctrl-drag в той же точке,
подавляется; обычный context menu не меняется. Cmd/Ctrl+A выбирает все drawings,
только когда drawing selection уже владеет клавиатурным доменом; иначе команда
остаётся у Canvas.

На Obsidian 1.12.7 локальный wrapper capture выполняется до target-listener
`CanvasNode.onConnectionPointerdown`. Поэтому только явно активный Arrow
вызывает `preventDefault`, `stopPropagation`, `stopImmediatePropagation` и
захватывает pointer для visual connector. Select не меняет native connection
event, selection или pointer capture: Advanced Canvas создаёт semantic edge
либо своё меню продолжения обычным путём. Select при этом является постоянным
fallback-состоянием drawing tools: запрос снять активный инструмент возвращает
к Select, а не отключает выделение drawing-элементов. Resizer, card body, links
и остальные native controls всегда остаются у своих DOM owners.

Видимые drawing-примитивы и сами SVG-плоскости не участвуют в DOM hit-testing:
у них `pointer-events: none`, постоянных прозрачных hit-proxy поверх нативных
cards нет. `ToolSession` слушает capture-фазу локального `canvas.wrapperEl` и
решает принадлежность drawing-жестов по канонической мировой геометрии.
Реальный DOM target semantic edge всегда остаётся у Canvas. Для card target
хост сообщает точный native node ID; Select сначала проверяет только drawing
children этой карточки и захватывает жест, если попал в их видимую геометрию.
Остальная поверхность карточки и её controls по-прежнему получают исходный
pointer sequence без синтетической пересылки событий.

## Используемые события Advanced Canvas

| Событие | Фактические аргументы | Реакция хоста |
|---|---|---|
| `advanced-canvas:canvas-changed` | `(canvas)` | создать или обновить host session |
| `advanced-canvas:canvas-view-unloaded:before` | `(view)` | удалить SVG и session state |
| `advanced-canvas:data-requested` | `(canvas, data)` | собрать global и card-owned drawing storage в свежем data envelope |
| `advanced-canvas:data-loaded:after` | `(canvas, data, setData)` | восстановить drawing и принять новую внешнюю версию одним history snapshot |
| `advanced-canvas:undo` / `redo` | `(canvas)` | перечитать выбранный `canvas.history` snapshot |
| `advanced-canvas:viewport-changed:after` | `(canvas)` | уведомить renderer |
| `advanced-canvas:selection-changed` | `(canvas, old, update)` | уведомить human tool view |
| `advanced-canvas:readonly-changed` | `(canvas, readonly)` | немедленно закрыть write path |
| `advanced-canvas:dragging-state-changed` | `(canvas, dragging)` | при завершении жеста провести немедленное native save |
| node/edge move/add/change/remove и text change | `(canvas, element, ...)` | обновить native bindings, mounts и card-owned children; вне незавершённого drag сохранить принятую версию сразу |

Во время нативного connection gesture Advanced Canvas временно добавляет
runtime-edge, один конец которого указывает на `.canvas-node.is-dummy`, ещё не
входящий в `canvas.nodes`. Это не является валидным persisted workspace.
`AdvancedCanvasHost` отслеживает только такой живой gesture-owned edge по
runtime identity, удерживает последнее валидное состояние и объединяет
сопутствующие node/edge notifications. После замены dummy endpoint реальной
карточкой либо удаления временного edge хост публикует один `native` refresh.
Та же dangling topology вне нативного gesture не скрывается и проходит в
строгую валидацию как ошибка.

`getData()` в Advanced Canvas вызывает `data-requested` синхронно и возвращает
тот же мутируемый data object. `importData(data, true)` вызывает
`data-loaded:*`, но не добавляет историю. Это и есть опубликованная точка
расширения; `Vault.modify` не используется.

Когда Obsidian загружает изменённый на диске `.canvas`, host откладывает
классификацию до microtask и сравнивает полный загруженный JSON с выбранным
`canvas.history` snapshot. Если они различаются, pending native history сначала
flush-ится, а загруженная версия добавляется одним `pushHistory(data)`. Save не
запрашивается: эти bytes уже пришли из файла. Поэтому одна запись `apply_patch`
становится одной законченной правкой открытой доски.

Undo/Redo тоже вызывает `data-loaded`, но следом публикует отдельное событие
history. Оно отменяет отложенную классификацию и восстанавливает drawing из уже
выбранного snapshot, поэтому возврат в прошлое никогда не порождает новую
историю. Если загруженный JSON уже равен выбранному snapshot, повторный load
также ничего не добавляет.

`CanvasHost.stepHistory()` проверяет границу текущего native history и вызывает
сам `canvas.undo()` или `canvas.redo()`. Поэтому touch-жест, Canvas controls и
клавиатурная история выбирают один и тот же snapshot; view не строит собственный
undo stack.

Read-only inspection фактического Obsidian `1.12.7` также подтвердил нативный
history lifecycle:

```js
requestSave(addHistory = true) {
  this.data = this.getData();
  if (addHistory) this.requestPushHistory(this.data);
  this.view.requestSave();
}
```

`requestPushHistory` является debounced-функцией. Поэтому host сначала
выполняет её `run()`, чтобы не потерять ожидающую human-транзакцию, а после
собственного синхронного `pushHistory` вызывает только
`requestSave(false)`. Вызов `requestSave()` без `false` добавляет второй
одинаковый final snapshot и превращает первый Undo в no-op.

После нативного Undo/Redo Advanced Canvas 6.5.0 вызывает
`importData(getData(), true)`. Событие `data-requested` в этот момент по
определению добавляет текущие drawing blocks, поэтому производный `getData()`
не является источником drawing-history. Источник истины — уже выбранный
`canvas.history.data[canvas.history.current]`: каждый snapshot получает global
block и card-owned node blocks при обычном native save либо при атомарном
`pushHistory`.
Обработчик Undo/Redo восстанавливает drawing именно из этого snapshot; иначе
native bounds откатываются, а drawing ошибочно остаётся в будущем состоянии.

В Obsidian 1.12.7 новый outer object из `getData()` сохраняет ссылку на
`metadata` выбранного history snapshot. Поэтому `data-requested` никогда не
дописывает extension block в существующий `metadata` in-place: хост заменяет
`value.metadata` новым объектом. Иначе подготовка `importData` сама загрязняет
прошлый snapshot текущим drawing ещё до события Undo/Redo.

Отсутствующий global `canvas-drawing` читается как пустой document, но остаётся
отсутствующим при открытии и обычном native save. Extension block появляется
только после первой реальной drawing mutation; native-only транзакция его также
не материализует. После этого пустой block сохраняется осознанно, потому что он
может означать удаление последнего drawing element. Undo к snapshot до первой
drawing mutation снова возвращает отсутствующий ключ.

Существующий global raw block также остаётся неизменным при пассивном native
save. Codec может проецировать прежнюю форму данных в актуальную доменную
модель для render и edit, но каноническая сериализация заменяет raw block только
когда транзакция действительно меняет global drawing. Поэтому startup
autosave, native-only и card-only изменения не становятся скрытой миграцией
пользовательского Canvas.

## Данные

Хост владеет одним namespaced ключом в двух местах:

```json
{
  "nodes": [
    {
      "id": "native:a",
      "canvas-drawing": {
        "schema": 1,
        "owner": "native:a",
        "elements": [
          {
            "id": "draw:inside-a",
            "type": "shape",
            "shape": "ellipse",
            "plane": "foreground",
            "zIndex": 0,
            "container": {"kind": "native", "id": "native:a"},
            "style": {
              "stroke": "ink",
              "strokeWidth": 2,
              "fill": null,
              "opacity": 1,
              "dash": [],
              "lineCap": "round",
              "lineJoin": "round",
              "markerStart": "none",
              "markerEnd": "none",
              "fontSize": 16
            },
            "geometry": {
              "kind": "shape",
              "bounds": {"x": 24, "y": 32, "width": 120, "height": 80},
              "rotation": 0,
              "innerRadius": 0.5,
              "rings": 2
            }
          }
        ]
      }
    }
  ],
  "metadata": {
    "version": "1.0-1.0",
    "canvas-drawing": {
      "schema": 1,
      "elements": []
    }
  }
}
```

При чтении:

1. global `DrawingDocument` декодируется доменным codec;
2. card-owned документы подтверждают явный `container` своего node и
   объединяются с global drawing;
3. native nodes сводятся к `{id, bounds}`;
4. native edges сводятся к идентификаторам endpoints, sides и label;
5. весь `DrawingWorkspace` нормализуется;
6. revision вычисляется доменным `getWorkspaceRevision`.

Для расширений, которым нужны неизвестные поля нативной связи, host отдельно
держит стабильный cloned snapshot edge data. Он обновляется из тех же
loaded/native/history версий и никогда не заставляет feature читать
transient `canvas.getData()` самостоятельно. Так `edge.canvas-web.routes`
следует ровно за нативной топологией при file reload, Undo и Redo.

Нативный `Canvas.cloneData()` сохраняет unknown node fields и меняет ID самой
node; хост оставляет сам метод неизменным и наблюдает только получившийся data
envelope. Поэтому несовпадение `block.owner` с текущим node ID является точным
сигналом copy/duplicate. Хост детерминированно remap-ит child/group IDs и при
следующей сборке data канонизирует owner; координаты и overlap в этом решении
не участвуют.

Неизвестные поля нативных nodes/edges и остальной metadata сохраняются из
исходного JSON. Неизвестные drawing element kinds сохраняются opaque. Для
известного element codec удерживает исходный JSON envelope и накладывает на
него только изменившиеся известные поля, поэтому будущие поля внутри style,
geometry, endpoint и control не исчезают после точечной human-правки.

Если global или card-owned drawing block повреждён либо имеет неподдерживаемую
schema, хост:

- сохраняет исходное raw-значение при последующих `getData()`;
- запрещает чтение и запись drawing tools;
- возвращает `drawing_decode_failed`;
- не заменяет данные пустым документом.

## Одна атомарная запись

`commitWorkspace(next, {expectedRevision, transactionId})` выполняет:

```text
read current getData()
 -> check expectedRevision and readonly
 -> normalize complete next workspace
 -> partition free drawing into metadata and children into native nodes
 -> preserve raw native fields
 -> flush pending native requestPushHistory.run()
 -> importData(next, true)
 -> verify imported semantic revision
 -> pushHistory(getData()) exactly once
 -> requestSave(false) exactly once
 -> canvas.view.saveImmediately()
 -> return receipt
```

`requestSave(false)` отмечает нативный Canvas как изменённый, а принадлежащий
Obsidian view метод `saveImmediately()` проводит уже принятую версию через его
обычный `getViewData -> Vault.modify` без ожидания autosave. Promise записи не
блокирует жест; следующий save штатно коалесцируется самим Obsidian.

`DrawingOperation` изменяет только drawing document. Карточки и semantic edges
человек меняет нативными действиями Obsidian, а агент — обычной правкой
`.canvas`. `commitWorkspace` сохраняет нативный envelope и unknown fields, но
не является вторым API создания, удаления или resize карточек и edges.

Если import или semantic verification падает до `pushHistory`, хост
восстанавливает предыдущий snapshot. Ошибка после `pushHistory` считается
`commit_indeterminate`: session блокируется, повторная запись запрещена до
перезагрузки view. Это предотвращает слепой retry поверх состояния, которое
уже могло попасть в history/save queue.

## Capability gate

Host session создаётся только если одновременно доказаны:

1. community plugin `advanced-canvas` активен;
2. Canvas содержит `getData`, `importData`, `pushHistory`, `requestSave`,
   `posFromClient`, `hitTestNode`, Map nodes/edges, Set selection и текущий
   JSON snapshot в `canvas.history`, а его view содержит `saveImmediately`;
3. вызов `getData()` синхронно породил
   `advanced-canvas:data-requested` для того же canvas;
4. `.canvas` и `.canvas-wrapper` подключены к DOM;
5. data имеет `nodes`, `edges`, `metadata`;
6. `metadata.version === "1.0-1.0"`.

Версия Advanced Canvas показывается в diagnostics, но сама строка версии не
заменяет capability probe. При провале хост не монтирует SVG, не пишет metadata
и оставляет нативный Canvas работоспособным.

## Интеграция

```ts
const hosts = new AdvancedCanvasHostRegistry(app, {
  onHostOpened(host) {
    const planes = {
      background: host.mountLayer("background"),
      foreground: host.mountLayer("foreground")
    };
    startCanvasSession(host, planes);
  },
  onHostClosed(host) {
    stopCanvasSession(host);
  }
});

hosts.start();
plugin.register(() => hosts.stop());
```

Human transaction integration:

```ts
const before = host.readSnapshot();
const result = applyTransaction(before.workspace, transaction);
const persisted = host.commitWorkspace(result.workspace, {
  expectedRevision: before.revision,
  transactionId: transaction.transactionId
});
```

Human UI не вызывает `importData`, `pushHistory`, `requestSave` напрямую — это
остаётся обязанностью host. Агент вообще не входит в этот runtime path: он
читает `.canvas`, меняет нужный JSON-фрагмент через `apply_patch` и сохраняет
diff как основание для обратной правки.

## Live gates

Запускать только в `Canvas Drawing Lab` на `Canvas Drawing Lab.canvas`:

```text
[ ] diagnostics.ok == true
[ ] background/foreground SVG являются прямыми детьми .canvas
[ ] clientToWorld совпадает с native posFromClient
[ ] captureViewportImage возвращает PNG только live Canvas и тот же native viewport
[ ] exact native connection point проецируется в current node ID + side
[ ] Select drag из connection point создаёт один native edge и не меняет drawing
[ ] Select drop на пустом месте оставляет нативное меню продолжения
[ ] marquee с карточкой оставляет только native selection; без карточек — drawings
[ ] native card resize surface не изменён плагином
[ ] drop одной папки создаёт её native file cards внутри одноимённой native group и один Undo snapshot
[ ] drawing group resize создаёт только drawing operations и один snapshot
[ ] Arrow drag из connection point создаёт одну straight visual arrow
[ ] native edges, native selection и viewport не меняются Arrow drag
[ ] move/resize карточки перестраивает resolved endpoint
[ ] drawing commit создаёт ровно один history snapshot
[ ] apply_patch добавляет native card, semantic edge и card-local drawing
[ ] открытая доска принимает эту файловую версию одним history snapshot
[ ] Cmd/Ctrl+Z удаляет все три части одной обычной отменой
[ ] stale expectedRevision отклоняется без изменения Canvas
[ ] wheel панорамирует при неизменном zoom, pinch меняет zoom
[ ] window содержит один drawing keyboard router
[ ] пять reload сохраняют listener counts и vendor identity без Yjs warning
[ ] save -> close -> reopen восстанавливает drawing
[ ] disable Canvas Drawing -> native edit/save не удаляет metadata block
[ ] readonly Canvas отклоняет commit
[ ] unload удаляет обе SVG и listeners
```

Production vault не используется для probe. Release proof начинается при
закрытом Obsidian: `production:baseline` фиксирует все не принадлежащие
верификатору Canvas до cold launch, а `production:verify` принимает этот
receipt через `--protected-baseline` и сверяет его до первого действия и после
всего failure/success lifecycle. Поэтому startup autosave входит в защищённый
интервал.

## Известная граница

Advanced Canvas сам разворачивает portal nodes асинхронно в обработчике
`data-loaded:before`. Host revision работает с логическим persisted snapshot,
который `data-requested` уже очистил от временных portal elements. Полный
portal stress-test остаётся отдельным compatibility gate; при несовпадении
revision commit отклоняется до history.

Во время `importData()` Advanced Canvas может послать промежуточные node events
до восстановления полного envelope `nodes + edges + metadata`. Такой event не
является новой версией Canvas: host удерживает последнее цельное состояние и
ждёт авторитетный `data-loaded`, не публикуя stale native change и не превращая
внутреннюю фазу импорта в ошибку пользователя.
