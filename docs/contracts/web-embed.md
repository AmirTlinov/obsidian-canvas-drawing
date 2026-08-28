# Интерактивные Web-поверхности в нативном Canvas

## Владение

Интерактивный интерфейс остаётся частью обычного `.canvas`. Нативная
`text`- или `file`-карточка владеет положением, размером, selection,
дублированием и Canvas History. Поле `node.canvas-web` объявляет локальную
web-поверхность. Нативный edge остаётся видимой смысловой связью и через
`edge.canvas-web.routes` явно связывает именованные порты двух поверхностей.

```text
native node A              native edge               native node B
+----------------+     +--------------------+     +----------------+
| canvas-web     |     | canvas-web.routes  |     | canvas-web     |
| emit("value")  |---->| value -> selection |---->| on("selection")|
+----------------+     +--------------------+     +----------------+
```

В `.canvas` находится вся топология. HTML/CSS/JS/TypeScript-файлы содержат
только локальное поведение карточки. Плагин не угадывает маршрут по `label`,
стрелке, стороне edge, DOM или расположению карточек.

Точная schema обоих владельцев находится в
`schemas/canvas-web.schema.json`. Текущая версия — `1`. Неизвестные поля
node, edge и деклараций сохраняются; плагин читает только известный контракт.

## Поверхность карточки

Небольшой автономный control естественно живёт в нативной `text`-карточке.
Поле `text` остаётся читаемым fallback, если Canvas Drawing выключен.

```json
{
  "id": "period-control",
  "type": "text",
  "text": "Interactive period scale",
  "x": 100,
  "y": 120,
  "width": 560,
  "height": 360,
  "canvas-web": {
    "schema": 1,
    "source": {
      "kind": "inline",
      "html": "<input id=order type=range min=0 max=6>",
      "script": "const order=document.querySelector('#order'); order.addEventListener('input',()=>canvasWeb.emit('selection',{order:Number(order.value)}));",
      "language": "javascript"
    }
  }
}
```

Для содержательного интерфейса HTML является обычным vault-файлом и
владельцем нативной file-card. CSS и одна browser entry point перечисляются
рядом:

```json
{
  "id": "period-chart",
  "type": "file",
  "file": "Demos/period-chart.html",
  "x": 760,
  "y": 120,
  "width": 720,
  "height": 480,
  "canvas-web": {
    "schema": 1,
    "source": {
      "kind": "files",
      "css": ["Demos/period-chart.css"],
      "script": {
        "file": "Demos/period-chart.ts",
        "language": "typescript"
      }
    }
  }
}
```

У `text`-карточки file-backed вариант задаёт `source.html` явно. У file-card
это поле по умолчанию равно её собственному `.html`/`.htm` пути. Все пути
нормализованы относительно vault; абсолютные пути, `..` и backslash
недопустимы.

HTML может быть фрагментом или полным документом. Объявленные CSS объединяются
в указанном порядке; относительные `url()` разрешаются от каждого CSS-файла,
а найденные assets участвуют в том же hot reload. Одна JS/TS entry point исполняется как browser module
после DOM. TypeScript преобразуется встроенным
`node:module.stripTypeScriptTypes`; для графа импортов агент оставляет
исходники отдельными, собирает browser entry и указывает готовый `.js`.

## Маршруты нативного edge

Один edge может проводить несколько маршрутов и оба направления. `end`
ссылается строго на его нативные `fromNode` и `toNode`, поэтому перестановка
карточек на доске ничего не меняет.

```json
{
  "id": "edge-control-chart",
  "fromNode": "period-control",
  "fromSide": "right",
  "toNode": "period-chart",
  "toSide": "left",
  "label": "observation order",
  "canvas-web": {
    "schema": 1,
    "routes": [
      {
        "source": { "end": "from", "port": "selection" },
        "target": { "end": "to", "port": "filter" },
        "delivery": "state"
      },
      {
        "source": { "end": "to", "port": "hover" },
        "target": { "end": "from", "port": "preview" },
        "delivery": "event"
      }
    ]
  }
}
```

Маршрут всегда пересекает edge: `from -> to` либо `to -> from`. Связь внутри
одной карточки остаётся обычным локальным JavaScript и не требует фиктивного
edge.

| delivery | Что происходит | Для чего |
|---|---|---|
| `event` | передаётся только новое событие; по умолчанию | click, command, hover |
| `state` | последнее значение запоминается host и повторяется после mount/hot reload | selection, range, filter, mode |

Один output может fan-out через несколько нативных edges. Несколько outputs
могут входить в один input; обработчик получает источник и edge в context.

## Runtime внутри Canvas node

До пользовательского script плагин создаёт один маленький глобальный объект:

```ts
canvasWeb.nodeId: string

canvasWeb.emit(port: string, value: JsonValue): void

canvasWeb.on(
  port: string,
  handler: (
    value: JsonValue,
    context: {
      edgeId: string;
      delivery: "event" | "state";
      source: { nodeId: string; port: string };
    }
  ) => void
): () => void
```

Минимальная принимающая сторона:

```ts
const stop = canvasWeb.on("filter", (value) => {
  renderChart(value);
});
```

Передаются только конечные JSON-значения. Iframe имеет
`sandbox="allow-scripts"` без `allow-same-origin`, Obsidian `app`, Node и vault
API. Parent принимает сообщение только от конкретного `contentWindow` с новым
случайным token каждой загрузки. Порты не дают произвольного доступа к другому
узлу: host проводит значение только по декларативному route текущей версии
`.canvas`.

## Нативный жизненный цикл

```text
apply_patch .canvas
  -> Obsidian загружает одну внешнюю версию
  -> один native Canvas History snapshot
  -> nodes монтируют поверхности
  -> edges становятся маршрутами между их портами

изменение .html/.css/.js/.ts
  -> перезагружается только зависимая поверхность
  -> state-маршруты повторяют последнее значение
  -> event-маршруты ничего не повторяют

Ctrl/Cmd+Z
  -> native Canvas возвращает прежние nodes и edges
  -> broker принимает прежнюю топологию без второго документа
```

Поверхности `card` и `widget` входят в режим взаимодействия после native
selection. До selection поверхность принадлежит обычному Canvas move/select;
после selection её внутренние controls получают pointer и keyboard input.
Native perimeter и marquee сохраняют resize и групповое выделение. Semantic
edges, stacking, дублирование, удаление и Undo остаются механизмами Canvas.
Runtime-состояние HTML не сериализуется обратно в `.canvas`; только явная
топология и источники являются документом.

Переключение темы Obsidian передаёт новые theme tokens в уже работающий iframe
без перезагрузки его DOM и без потери локального состояния интерфейса.

## Агентная правка

Codex-чат создаёт новые самодостаточные примеры inline: `html`, `css`,
`script` и `language` живут в `node.canvas-web.source` внутри активного
`.canvas`. Так один patch одновременно создаёт native node и работающий
интерфейс, а native Undo возвращает их вместе. File-backed source остаётся
владельцем уже существующих больших проектов и может быть подключён узлом
без копирования его кода в Canvas.

`presentation: "widget"` превращает native node в отдельный интерактивный
объект без фона, рамки и page chrome. Его iframe остаётся sandbox-границей
исполнения, а видимым предметом является сам control, график или анимация.
Native node продолжает владеть bounds, selection, resize, stacking, edges и
Undo. Несколько DOM-элементов одного неразделимого control живут в одном
widget; независимо размещаемые предметы получают отдельные native bounds.
До selection widget является обычной поверхностью перемещения Canvas. Selection
активирует pointer/keyboard input его iframe; тонкий native perimeter сохраняет
resize и групповое выделение. Небольшой grip появляется у выбранного widget и
запускает обычное native Canvas movement, поэтому slider, canvas, chart и
другие интерактивные части сохраняют свои жесты.
`presentation: "card"` выражает именно документоподобную панель.

1. Прочитать текущий `.canvas` и сохранить стабильные node/edge ID.
2. Для отдельного control или visual выбрать `presentation: "widget"`; для
   намеренной страницы — `presentation: "card"`.
3. Для нового примера собрать HTML, CSS и script в одном inline source; для
   существующего file-backed проекта сохранить его vault-relative пути.
4. Одним `apply_patch` добавить или изменить native nodes, native edges и их
   `canvas-web` blocks в активном `.canvas`.
5. Для каждого route явно назвать source/target `end` и `port`, а для
   восстанавливаемого значения выбрать `delivery: "state"`.
6. Сохранить все неизвестные поля и проверить, что оба endpoint ID существуют.

Обычный `.canvas` полностью отвечает на вопрос, какие поверхности существуют
и как их значения проходят друг к другу. Obsidian Canvas владеет геометрией и
историей, а sandboxed iframe исполняет только объявленный web source.
