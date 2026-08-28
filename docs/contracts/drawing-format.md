# Формат Canvas Drawing

## Назначение и владелец

`DrawingDocument.elements` хранит векторный чертёжный слой Canvas Drawing:
штрихи, фигуры, цельные SVG-объекты, визуальные коннекторы, линейные размеры и углы. Нативные
карточки, группы и semantic edges остаются данными Obsidian Canvas.
`DrawingDocument.extensions` хранит только namespaced semantic facets, которые
не дублируют владельцев нативных данных.

`.canvas` является единственным редактируемым документом доски. Человек меняет
его через Canvas UI, агент читает и точечно меняет тот же JSON через
`apply_patch`. Sidecar, request-файл, live API и отдельная агентная модель
доски отсутствуют.

Наблюдаемый `DrawingDocument` собирается из двух физических владельцев.
Свободные элементы и глобальные extensions находятся в
`metadata.canvas-drawing`, а элементы, помещённые в карточку, находятся в
одноимённом unknown-data block самой native node:

```json
{
  "nodes": [
    {
      "id": "card:hypothesis",
      "type": "text",
      "x": 100,
      "y": 80,
      "width": 320,
      "height": 220,
      "canvas-drawing": {
        "schema": 1,
        "owner": "card:hypothesis",
        "elements": []
      }
    }
  ],
  "metadata": {
    "version": "1.0-1.0",
    "canvas-drawing": {
      "schema": 1,
      "elements": [],
      "extensions": {}
    }
  }
}
```

Canvas Drawing владеет только обоими namespaced `canvas-drawing` blocks;
остальные поля node и metadata остаются у Canvas. Такое размещение делает
рисунок частью жизненного цикла карточки: нативные copy/duplicate переносят
unknown data вместе с node, delete удаляет его вместе с node, а Undo возвращает
тот же block. Поле `owner` отличает нативную копию от исходной карточки; при
первом чтении копии её child IDs и group IDs детерминированно получают новую
область идентичности, без анализа overlap или координат.

Точный машиночитаемый контракт публичного документа находится в
`schemas/drawing-document.schema.json`.

## Документ и каноническая форма

```ts
interface DrawingDocument {
  schema: 1;
  owner?: string; // только persisted node.canvas-drawing
  elements: DrawingElement[];
  extensions?: Record<string, JsonValue>;
}
```

Ключ extension принадлежит одной feature и не может дублировать состояние,
которым уже владеет Canvas: содержимое карточек, координаты, selection и camera.

Поддерживается schema `1`. Документ с другим номером schema отклоняется, а не
преобразуется молча.

Перед сохранением codec:

1. проверяет данные и ссылочную целостность;
2. приводит `-0` к `0`, а rotation к диапазону `[0, 360)`;
3. сортирует элементы по `plane`, затем `zIndex`, `id` и `type`;
4. сериализует ключи объектов детерминированно.

Порядок planes: `background`, затем `foreground`. Внутри plane меньший
`zIndex` рисуется раньше.

ID имеет длину от 1 до 256 символов, не содержит управляющих символов и не
начинается и не заканчивается пробелом. ID остаётся неизменным на протяжении
жизни элемента. Нативное дублирование карточки создаёт новые ID для её
копий-детей, как и обычное дублирование самого drawing-элемента.

Свободные элементы сохраняют координаты в мировой системе Obsidian Canvas.
Элемент внутри карточки сохраняет геометрию относительно верхнего левого угла
карточки и сам находится в `node.canvas-drawing`; явный
`container: {kind: "native", id}` закрепляет ту же coordinate frame в полном
декларативном элементе. Human tools переводят world -> local при помещении и
local -> world при наблюдении.
Экранные пиксели, построенный DOM и текущий viewport остаются состоянием
рендера. Для `type: "svg"` файл хранит декларативный SVG-source, а плагин
каждый раз строит из него безопасное визуальное дерево. Все числа должны быть
конечными.

## Общие поля элемента

| Поле | Тип | Смысл |
|---|---|---|
| `id` | `string` | Стабильная идентичность |
| `type` | discriminator | Вид элемента |
| `plane` | `background \| foreground` | Положение относительно native Canvas |
| `zIndex` | integer | Порядок внутри plane |
| `style` | `ElementStyle` | Полный визуальный стиль |
| `label` | `string`, optional | Явная подпись |
| `groupId` | `string`, optional | Логическая группа drawing-элементов |
| `container` | `{kind: "native", id: string}`, optional | Native card, владеющая локальной системой координат и жизненным циклом |

Операция `group` назначает элементам один `groupId`, а `ungroup` удаляет его.
Этот же идентификатор владеет человеческим переходом «целое ↔ части»: обычный
клик выбирает и переносит все элементы группы, double-click или `Enter`
фокусирует одного участника, а `Escape` возвращает selection всей группы.
Геометрия и история остаются операциями самих элементов.

Группа свободных Drawing-элементов сохраняет видимую область прямого hit-test.
Геометрия, полностью принадлежащая native card, хранится в `node.canvas-drawing`
этой карточки и перемещается её нативным владельцем. Так одна и та же область
не получает конкурирующих владельцев pointer-жеста.

### Containment native card

Contained-элемент всегда находится на `foreground`, не имеет endpoint bindings
и физически рисуется в SVG mount внутри `.canvas-node-container`. Поэтому
native move, stacking и clipping применяются самой карточкой, а не параллельной
синхронизацией transform. Обычный drag поддерживает три симметричных перехода:

```text
world element --drop in card--> card-local child
card-local child --drop outside--> world element
card A child --drop in card B--> card B child
```

Во всех переходах наблюдаемая world-геометрия сохраняется. Resize карточки не
масштабирует child: он остаётся в её локальной позиции и обрезается новыми
bounds. Явное удаление карточки каскадно удаляет её drawing children; нативное
delete/copy/duplicate получает ту же семантику из node-owned storage.

### Стиль

```ts
interface ElementStyle {
  stroke: string;
  strokeWidth: number;       // > 0
  fill: string | null;
  opacity: number;           // 0..1
  dash: number[];            // каждое значение >= 0
  lineCap: "round" | "square" | "butt";
  lineJoin: "round" | "bevel" | "miter";
  markerStart: "none" | "arrow" | "dot";
  markerEnd: "none" | "arrow" | "dot";
  fontSize: number;          // > 0
  fontFamily?: string;
}
```

`stroke` и `fill` содержат либо **токен чернил**, либо литеральный CSS-цвет.
`fill: null` означает отсутствие заливки.

Токены чернил — единственный словарь, доступный человеку в панели свойств:

| Токен | Экран | Экспорт |
| --- | --- | --- |
| `ink` | `var(--text-normal)` | `#222222` |
| `red` `orange` `yellow` `green` `cyan` `purple` | `var(--canvas-color-1..6, rgb(var(--color-*-rgb)))` | абсолютный hex |

Токен разрешается по-разному в зависимости от поверхности и роли: на экране —
в переменную темы Obsidian, поэтому рисунок остаётся читаемым в светлой и
тёмной теме и совпадает по палитре с цветными карточками Canvas; в SVG-экспорте
— в абсолютный цвет, потому что внешний просмотрщик не знает переменных темы. В
роли заливки тот же токен даёт мягкий полупрозрачный вариант того же цвета, так
что заливка никогда не выбирается отдельно от обводки.

Литеральный цвет проходит через обе поверхности без изменений — точный JSON
может задать его напрямую, когда он важен. Единственный владелец разрешения —
`src/core/ink.ts`.

У SVG внутренние presentation attributes владеют красками самой иллюстрации.
Общий `style.opacity` управляет целым объектом, а `style.stroke` задаёт
`currentColor`. Поэтому контекстная панель SVG показывает opacity, plane и
точную геометрию, оставляя внутренние fill и stroke самому SVG-source.

## Геометрические элементы

### Stroke

```ts
interface StrokeElement {
  type: "stroke";
  brush: "pen" | "marker";
  geometry: {
    kind: "stroke";
    points: Array<{x: number; y: number; pressure?: number}>;
  };
}
```

Stroke содержит минимум одну точку. `pressure`, если задан, лежит в диапазоне
`0..1`. `brush` хранит намерение инструмента явно; оно не выводится из
толщины или opacity.

### Shape

Bounds-фигуры используют общий пространственный каркас и, только когда у
фигуры действительно есть собственная степень свободы, небольшой
shape-specific payload:

Их необязательное `labelPosition: {x, y}` задаёт положение подписи в
нормализованных координатах собственных bounds: `{0, 0}` — левый верхний угол,
`{1, 1}` — правый нижний, отсутствие поля — центр `{0.5, 0.5}`. Позиция не
смешивается с geometry: при move, resize, rotation и помещении в карточку
подпись следует за той же фигурой. Прямой drag подписи записывает одну
`set_label_position` транзакцию и ограничивает её так, чтобы видимая подпись
оставалась внутри bounds, насколько это позволяет размер самой фигуры.

| `shape` | Полная geometry сверх `kind`, `bounds`, `rotation` |
|---|---|
| `rectangle`, `rounded-rectangle` | `cornerRadius: number` |
| `ellipse` | `innerRadius: number`, `rings: integer` |
| `diamond` | `waist: number`, `cornerRadius: number` |
| `triangle` | `vertices: [Point, Point, Point]`, `cornerRadius: number` |
| `hexagon` | `inset: number`, `sides: integer`, `cornerRadius: number` |
| `parallelogram` | `skew: number`, `verticalSkew: number`, `cornerRadius: number` |
| `cylinder` | `capRatio: number`, `levels: integer` |
| `cycle` | `gapAngle: number`, `direction: "clockwise" | "counterclockwise"` |
| `axis` | `tickStep: number` |
| `wave` | `cycles: integer`, `phase: number`, `details: WaveDetail[3]` |
| `arc` | `startAngle: number`, `sweepAngle: number`, `innerRadius: number`, `rings: integer` |
| `brace` | `variant: "curly" | "square"`, `orientation: "vertical" | "horizontal"`, `depth: number`, `center: number` |

`bounds.width` и `bounds.height` положительны. Rotation задаётся в градусах по
часовой стрелке в системе координат Canvas. Конструктивные параметры одни и те
же для прямых точек, Exact properties, SVG, hit-testing и файлового JSON. Доли
нормированы относительно bounds:

- `cornerRadius: 0..0.5` задаёт радиус углов относительно короткой стороны;
- `rings: 0..64` задаёт число внутренних эллипсов или дуг, а
  `innerRadius: 0.05..0.95` — радиус самого внутреннего;
- `waist: 0..1` перемещает боковые вершины ромба по высоте;
- три normalized `vertices` перемещают вершины треугольника независимо внутри
  его bounds;
- `sides: 3..32` меняет число рёбер Polygon, а `inset: 0..0.5` — его
  горизонтальную пропорцию;
- `skew` и `verticalSkew` из `-0.45..0.45` независимо наклоняют
  параллелограмм по горизонтали и вертикали;
- `capRatio: 0..0.5` задаёт высоту торца цилиндра, а `levels: 0..32` — число
  внутренних цилиндрических углублений;
- `gapAngle: 1..90` задаёт половину разрыва `cycle`, а `direction` — ход
  стрелок по или против часовой стрелки.

Новые прямоугольники создаются только инструментом `rectangle`: его
`cornerRadius` охватывает и острое, и полностью скруглённое состояние.
`rounded-rectangle` остаётся читаемым именем ранее сохранённых элементов, но не
выставляется как второй человеческий инструмент. Diamond, Triangle, Polygon и
Parallelogram используют один rounded-polygon contour, поэтому округление
одинаково проходит через экран, экспорт и выбор. `cycle` остаётся двумя
согласованными эллиптическими дугами с обязательными наконечниками; направление
и величина разрыва сохраняются явно.

`Scientific` не вводит отдельный слой объектов: `axis`, `wave`, `arc` и
`brace` остаются обычными shape и проходят тот же lifecycle создания,
selection, resize, rotation, контейнера, истории и сериализации. У оси
`tickStep >= 1`. У волны `cycles` лежит в `1..64`, фаза канонизируется в
`[0, 360)`, амплитуда равна `bounds.height / 2`, а длина волны —
`bounds.width / cycles`. Три записи `details` соответствуют более мелким
диадическим волнам `2x`, `4x`, `8x`. У каждой независимо задаются
`amplitude: 0..1` относительно основной волны и горизонтальный
`shift: -180..180` в градусах её собственного периода. Нулевая амплитуда
выключает только выбранный уровень. Сумма нормализуется в исходные bounds,
поэтому детализация не создаёт вторую конкурирующую амплитуду и не меняет
внешний размер фигуры. Дуга идёт по часовой стрелке от `startAngle` на
`sweepAngle` из `(0, 360)`; `rings` добавляет внутрь неё соразмерные дуги.
Скобка создаётся вертикальной; `orientation` может развернуть её горизонтально,
`depth` задаёт долю короткой стороны, `center` — положение центрального изгиба,
а `variant` выбирает curly или square contour. Старые обычные фигуры читаются с
прежним силуэтом и при следующей сериализации получают новые параметры явно.
Старый сохранённый `axis` без `tickStep` читается с шагом `40`. Wave из `0.8.0` без
detail-полей читается как простая волна. Сохранённые `detailLevels` и
`detailAmplitude` однократно переводятся в независимые амплитуды с тем же
силуэтом и при следующем сохранении уступают место каноническому `details`.

```text
WaveDetail = { amplitude: number, shift: number }
details[0] -> 2x (1/2)
details[1] -> 4x (1/4)
details[2] -> 8x (1/8)
```

Эти же стабильные токены фигур записываются непосредственно в `.canvas`.
Человек и агент поэтому создают один документ, а не две параллельные формы
данных.

Polyline:

```text
shape: polyline
geometry: {kind: "polyline", points: Point[2..], closed: boolean}
```

`closed: true` замыкает путь и позволяет использовать fill.

### SVG

```ts
interface SvgElement {
  type: "svg";
  content: string; // один полный <svg> document
  geometry: {
    kind: "svg";
    bounds: Rect;
    rotation: number;
  };
}
```

`content` содержит обычный декларативный `<svg>` с положительным `viewBox`.
`viewBox` владеет внутренними координатами иллюстрации, а `geometry.bounds` и
`rotation` владеют её местом на доске. Поэтому один SVG выбирается, двигается,
масштабируется, группируется, помещается в native card, экспортируется и
возвращается Undo тем же маршрутом, что фигура. Внутренние элементы не
становятся отдельными Canvas-объектами.

Поддерживаются primitives, текст, nested groups, reusable defs, gradients,
patterns, masks, clip paths, markers, filter primitives и нативная
декларативная анимация: `animate`, `animateTransform`, `animateMotion`, `mpath`
и `set`. Source использует presentation attributes. Анимация может идти по
часам или продолжать локальный `id.begin`/`id.end`; её временная шкала живёт в
том же смонтированном SVG и продолжается при move/resize. Локальные `id`, `href="#id"` и
`url(#id)` получают область идентичности самого drawing-элемента, поэтому две
иллюстрации с одинаковым именем gradient сохраняют независимый вид. Встроенный
raster передаётся data URL формата PNG, JPEG, GIF, WebP или AVIF.

SVG владеет визуальным движением, которое выражается самой декларативной SVG-
геометрией. `canvas-web` владеет пользовательским вводом, изменяемым состоянием,
вычислением и JavaScript/TypeScript в sandbox. Так анимация остаётся частью
одного Drawing-объекта, а интерактивное приложение остаётся приложением.

Человек вставляет полный SVG из системного clipboard командой
`Insert SVG from clipboard`. Команда сохраняет один `type: "svg"`, ставит его
в центр видимого viewport и сразу выбирает. Агент записывает ту же структуру
непосредственно в обычный `.canvas` одним `apply_patch`.

### Connector

```ts
interface ConnectorElement {
  type: "connector";
  routing: "straight" | "orthogonal";
  geometry: {
    kind: "connector";
    start: ConnectorEndpoint;
    end: ConnectorEndpoint;
    waypoints: Point[];
    curve?: {
      kind: "multiscale";
      controls: Array<{
        level: number;
        index: number;
        amplitude: number;
      }>;
    };
  };
}
```

Line и arrow являются одним типом connector. Стрелка выражается
`style.markerStart` и `style.markerEnd`, а не отдельным видом элемента.
`waypoints` задаются в мировых координатах и сохраняют явный маршрут.

`curve` задаёт многоуровневую гладкую кривую только для
`routing: "straight"` при пустом `waypoints`. При выборе прямой сначала виден
control в `1/2`. После его смещения появляются `1/4` и `3/4`; смещение `1/4`
открывает `1/8` и `3/8`, и тот же порядок продолжается локально.

```text
level 1:                     1/2
                            /   \
level 2:                 1/4     3/4
                         / \     / \
level 3:              1/8 3/8 5/8 7/8
```

Control адресуется точной dyadic-позицией `index / 2^level`: `index` нечётный,
а control глубже первого уровня допустим только вместе с родителем.
`amplitude` — signed world-space смещение вдоль левой нормали хорды,
добавленное к форме предков. Каждый control является компактным C1 cubic
bump: он меняет только интервал своего родителя. Поэтому уточнение `1/8` не
сдвигает `1/4`, `1/2` или противоположную половину линии, а чередование знаков
позволяет собрать волну любой требуемой локальности.

Отсутствующий `curve` означает прямую. Нулевой лист codec удаляет; нулевой
родитель с живыми потомками сохраняется как структурный узел. Комбинации
`curve` с `routing: "orthogonal"` или непустым `waypoints` отклоняются.
Перемещение связанных карточек меняет разрешённые endpoints, но сохраняет
дерево amplitudes, поэтому вся волна следует за bindings как одна геометрия.

Старый одиночный `bend` codec при чтении переводит в root-control
`{level: 1, index: 1}`, а при следующем encode записывает только `curve`. Host
при этом сохраняет нетронутый global raw block при passive, native-only и
card-only save: миграция происходит лишь вместе с транзакцией, действительно
изменившей global drawing.

### Dimension

```ts
interface DimensionElement {
  type: "dimension";
  geometry: {
    kind: "dimension";
    start: ConnectorEndpoint;
    end: ConnectorEndpoint;
    offset: number;
  };
  unit: string;
  scale: number;
  precision: number;
}
```

`scale` — положительное количество отображаемых единиц на одну мировую
единицу:

```text
displayedLength = worldLength * scale
```

Например, `100` мировых единиц при `scale: 0.01` отображаются как `1.00`.
`unit` добавляется к вычисленному значению, `precision` задаёт от `0` до `12`
знаков после запятой. Если `label` задан, рендерер показывает его вместо
вычисленного текста. `offset` смещает размерную линию относительно измеряемого
отрезка.

### Angle

```ts
interface AngleElement {
  type: "angle";
  geometry: {
    kind: "angle";
    vertex: ConnectorEndpoint;
    start: ConnectorEndpoint;
    end: ConnectorEndpoint;
    radius: number;
  };
  unit: "degrees" | "radians";
  precision: number;
}
```

Лучи идут от `vertex` к `start` и `end`; обе точки лучей должны отличаться от
вершины. `radius > 0` определяет радиус дуги. Для degrees подпись получает
символ `°`, для radians — суффикс `rad`. Явный `label` заменяет вычисленное
значение.

## Endpoint и binding

```ts
interface ConnectorEndpoint {
  point: Point;
  binding?: {
    target: {
      kind: "drawing" | "native";
      id: string;
    };
    anchor: "center" | "top" | "right" | "bottom" | "left";
  };
}
```

`point` всегда сохраняется как fallback. При наличии binding текущая точка
для render и inspect вычисляется из bounds target:

```text
persisted endpoint = fallback point + semantic binding
rendered endpoint  = resolve(binding, current workspace)
```

Вычисленная точка обратно в документ не записывается. Поэтому перемещение
shape или native node перестраивает связь без второго источника истины.
Anchors поворачиваются вместе с bounds-фигурой.

Bindable endpoints:

| Элемент | Endpoints |
|---|---|
| Connector | `start`, `end` |
| Dimension | `start`, `end` |
| Angle | `vertex`, `start`, `end` |

Drawing target обязан существовать в документе. Native target — мягкая ссылка
на объект с отдельным жизненным циклом: если карточка временно отсутствует,
binding и fallback сохраняются, а render использует fallback. Когда карточка с
тем же ID возвращается, например после Undo, endpoint снова разрешается из её
текущих bounds. При удалении drawing target binding у оставшегося элемента
удаляется, а fallback point сохраняется.

`applyTransaction` различает сохранённую мягкую ссылку и новую мутацию:
неизменённый detached binding можно редактировать и сохранять, но новый либо
изменённый native binding принимается только при наличии target ID в текущем
workspace. Так агент не может внести опечатку как новую dangling-ссылку, не
ломая delete/undo lifecycle уже существующей стрелки.

## Native workspace и revision

Нативная topology не входит в `metadata.canvas-drawing`: node bounds, card
content и semantic edges остаются у Canvas. Namespaced drawing block внутри
node содержит только её card-local drawing children. Обе части участвуют в
одной транзакции и revision:

```ts
interface DrawingWorkspace {
  document: DrawingDocument;
  nativeNodes: Array<{id: string; bounds: Rect}>;
  nativeEdges: NativeCanvasEdge[];
}
```

Перед вычислением revision nodes и edges сортируются по ID. Если у native edge
не задана сторона, она детерминированно выводится из центров nodes:

```text
abs(dx) >= abs(dy):
  dx >= 0 -> right / left
  dx <  0 -> left / right

abs(dx) < abs(dy):
  dy >= 0 -> bottom / top
  dy <  0 -> top / bottom
```

Явно заданная сторона сохраняется; вычисляется только отсутствующая.
Revision имеет форму `fnv1a64:<16 hex>`. Это fingerprint для optimistic
concurrency, а не криптографическая подпись. Он охватывает DrawingDocument,
native node bounds и semantic native edges.

## Неизвестные элементы

Элемент с неизвестным `type` декодируется как opaque и при следующем
сохранении возвращается с исходными JSON-полями. Canvas Drawing его не
редактирует и не рисует. Дополнительные неизвестные поля уже известного
элемента также проходят через focused human edit: codec удерживает исходный
JSON и накладывает на него только изменённые поля schema 1. То же относится к
неизвестным полям оболочек `metadata.canvas-drawing` и
`node.canvas-drawing`. Нативные node, edge, metadata и их неизвестные поля
вообще не проходят через drawing codec и остаются буквально данными Canvas.

Агент достигает той же сохранности структурно: читает текущий `.canvas` и
одним `apply_patch` меняет только адресованные фрагменты. Входной patch
сохраняется как diff этой законченной правки; если обратное изменение выполняет
агент, он инвертирует именно этот diff, а не реконструирует прежнюю доску из
нормализованной модели.

## Полный пример

Следующий блок является валидным `DrawingDocument` schema 1:

```json
{
  "schema": 1,
  "elements": [
    {
      "id": "draw:length-ab",
      "type": "dimension",
      "plane": "foreground",
      "zIndex": 10,
      "style": {
        "stroke": "#315efb",
        "strokeWidth": 2,
        "fill": null,
        "opacity": 1,
        "dash": [],
        "lineCap": "round",
        "lineJoin": "round",
        "markerStart": "arrow",
        "markerEnd": "arrow",
        "fontSize": 16
      },
      "geometry": {
        "kind": "dimension",
        "start": {
          "point": {"x": 100, "y": 120}
        },
        "end": {
          "point": {"x": 500, "y": 120}
        },
        "offset": 32
      },
      "unit": "m",
      "scale": 0.0025,
      "precision": 2
    }
  ]
}
```

Мировая длина `400` при таком scale отображается как `1.00 m`.
