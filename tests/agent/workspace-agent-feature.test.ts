import { describe, expect, it, vi } from "vitest";

import {
  WORKSPACE_AGENT_VIEW_TYPE,
  WorkspaceAgentFeature,
  messagesFromThread
} from "../../src/agent/workspace-agent-feature";
import { DEFAULT_ELEMENT_STYLE, getWorkspaceRevision } from "../../src/core";
import { nativeEdge, nativeNode, workspace } from "../core/fixtures";

import type {
  CodexAccountState,
  CodexAppServerClient,
  CodexConnectionStatus,
  CodexNotification,
  CodexServerRequest,
  CodexThread,
  CodexTurn,
  JsonValue
} from "../../src/agent/codex-app-server-client";
import type { JsonObject } from "../../src/core";
import type {
  CanvasHost,
  CanvasHostChangeEvent,
  CanvasHostViewportImage
} from "../../src/host";
import type { WorkspaceAgentChatState } from "../../src/settings";
import type { CanvasSession } from "../../src/view/canvas-session";
import type { App, EventRef, WorkspaceLeaf } from "obsidian";

const obsidian = vi.hoisted(() => ({
  FileSystemAdapter: class {
    getBasePath(): string {
      return "/Vault";
    }
  }
}));

vi.mock("obsidian", () => ({
  FileSystemAdapter: obsidian.FileSystemAdapter,
  Platform: { isDesktop: true }
}));

describe("WorkspaceAgentFeature", () => {
  it("restores a workspace referent while keeping literal markup human", () => {
    const context = [
      '<obsidian-workspace-context version="1">',
      JSON.stringify({
        contractVersion: 1,
        kind: "markdown",
        referent: "выделенный механизм",
        userAttachmentNames: ["reference.png"]
      }),
      "</obsidian-workspace-context>"
    ].join("\n");
    const messages = messagesFromThread(thread("history", [{
      id: "turn-history",
      status: "completed",
      items: [{
        type: "userMessage",
        id: "user-history",
        content: [
          { type: "text", text: "Почему это связано?" },
          { type: "text", text: context }
        ]
      }]
    }]));

    expect(messages).toEqual([{
      id: "user-history",
      role: "user",
      text: "Почему это связано?",
      contextLabel: "выделенный механизм",
      sourcePath: null,
      attachmentNames: ["reference.png"],
      streaming: false
    }]);

    const literal = messagesFromThread(thread("literal", [{
      id: "turn-literal",
      status: "completed",
      items: [{
        type: "userMessage",
        id: "user-literal",
        content: [{
          type: "text",
          text: "Покажи <obsidian-workspace-context буквально."
        }]
      }]
    }]));
    expect(literal[0]?.text).toBe(
      "Покажи <obsidian-workspace-context буквально."
    );
  });

  it("keeps only the answer produced after authoritative Canvas vision", () => {
    const messages = messagesFromThread(thread("visual", [{
      id: "turn-visual",
      status: "completed",
      items: [
        {
          type: "userMessage",
          id: "human",
          content: [{ type: "text", text: "Создай схему." }]
        },
        {
          type: "agentMessage",
          id: "provisional",
          phase: "final_answer",
          text: "Файл изменён."
        },
        {
          type: "userMessage",
          id: "vision",
          content: [{
            type: "text",
            text: '<canvas-post-load-observation version="1">{}</canvas-post-load-observation>'
          }]
        },
        {
          type: "agentMessage",
          id: "reviewed",
          phase: "final_answer",
          text: "Наложений нет."
        }
      ]
    }]));

    expect(messages.map(({ id }) => id)).toEqual(["human", "reviewed"]);
  });

  it("sends Markdown selection, document and a dropped image in one turn", async () => {
    const client = new FakeCodexClient();
    const app = new FakeApp(markdownLeaf());
    const harness = createFeature(app, client);
    harness.feature.start();
    await settle();

    const image = new File([Uint8Array.from([137, 80, 78, 71])], "diagram.png", {
      type: "image/png"
    });
    await harness.feature.send("Что здесь происходит?", [image]);

    expect(client.startThreadCalls).toHaveLength(1);
    expect(client.startThreadCalls[0]?.developerInstructions).toContain(
      "active Obsidian view"
    );
    expect(client.turnCalls).toHaveLength(1);
    expect(client.turnCalls[0]?.applicationContext).toContain(
      '"kind": "markdown"'
    );
    expect(client.turnCalls[0]?.applicationContext).toContain(
      '"selection": "заряд проходит через мембрану"'
    );
    expect(client.turnCalls[0]?.applicationContext).toContain(
      "Полный текст заметки"
    );
    expect(client.turnCalls[0]?.imagePaths).toHaveLength(1);
    expect(client.turnCalls[0]?.imagePaths?.[0]).toMatch(/diagram\.png$/u);
    expect(harness.feature.state.messages[0]).toMatchObject({
      text: "Что здесь происходит?",
      contextLabel: "заряд проходит через мембрану",
      attachmentNames: ["diagram.png"]
    });

    harness.feature.dispose();
  });

  it("keeps independent conversations and implements /compact and /clear", async () => {
    const client = new FakeCodexClient();
    const app = new FakeApp(markdownLeaf());
    const harness = createFeature(app, client);
    harness.feature.start();
    await settle();

    await harness.feature.send("Первый вопрос");
    client.notify("turn/completed", {
      threadId: "thread-1",
      turn: { id: "turn-1", status: "completed" }
    });
    const firstChatId = harness.feature.state.activeChatId;
    await harness.feature.newChat();
    const secondChatId = harness.feature.state.activeChatId;
    await harness.feature.send("Второй вопрос");
    client.notify("turn/completed", {
      threadId: "thread-2",
      turn: { id: "turn-2", status: "completed" }
    });

    expect(client.startThreadCalls).toHaveLength(2);
    expect(harness.settings.chats).toHaveLength(2);
    expect(harness.feature.state.chats.map(({ title }) => title)).toEqual([
      "Первый вопрос",
      "Второй вопрос"
    ]);

    await harness.feature.selectChat(firstChatId);
    expect(harness.feature.state.messages[0]?.text).toBe("Первый вопрос");
    await harness.feature.send("/compact");
    expect(client.compactCalls).toEqual(["thread-1"]);
    expect(harness.feature.state.notice).toBe(
      "Контекст сжат. Разговор продолжается."
    );

    await harness.feature.selectChat(secondChatId);
    await harness.feature.send("/clear");
    expect(harness.feature.state.messages).toEqual([]);
    expect(harness.feature.state.notice).toBe("Контекст очищен.");
    expect(harness.settings.chats.find(({ id }) => id === secondChatId)).toMatchObject({
      threadId: null,
      title: "Новый разговор"
    });
    expect(client.turnCalls).toHaveLength(2);

    harness.feature.dispose();
  });

  it("follows graph and file leaves but keeps that subject when chat gets focus", async () => {
    const client = new FakeCodexClient();
    const app = new FakeApp(markdownLeaf());
    const harness = createFeature(app, client);
    harness.feature.start();
    await settle();

    const graph = graphLeaf();
    app.activate(graph);
    expect(harness.feature.state).toMatchObject({
      contextKind: "graph",
      contextName: "Граф хранилища"
    });

    app.focusChat(chatLeaf());
    expect(harness.feature.state).toMatchObject({
      contextKind: "graph",
      contextName: "Граф хранилища"
    });

    await harness.feature.send("Какие узлы образуют центр?");
    expect(client.turnCalls[0]?.applicationContext).toContain(
      '"viewType": "graph"'
    );

    harness.feature.dispose();
  });

  it("approves one exact active text file and observes its native vault reload", async () => {
    const client = new FakeCodexClient();
    const leaf = markdownLeaf();
    const app = new FakeApp(leaf);
    const harness = createFeature(app, client);
    harness.feature.start();
    await settle();
    await harness.feature.send("Уточни формулировку в заметке.");

    client.notify("item/started", {
      threadId: "thread-1",
      item: {
        type: "fileChange",
        id: "patch-note",
        changes: [{ path: "/Vault/Notes/Neuron.md" }]
      }
    });
    await expect(client.request({
      id: 1,
      method: "item/fileChange/requestApproval",
      params: { threadId: "thread-1", itemId: "patch-note" }
    })).resolves.toEqual({ decision: "accept" });
    expect(leaf.view.save).toHaveBeenCalledTimes(2);

    app.modify({ path: "Notes/Neuron.md" });
    expect(harness.feature.state.notice).toBe("«Neuron» обновлён.");

    client.notify("item/started", {
      threadId: "thread-1",
      item: {
        type: "fileChange",
        id: "patch-other",
        changes: [{ path: "/Vault/Other.md" }]
      }
    });
    await expect(client.request({
      id: 2,
      method: "item/fileChange/requestApproval",
      params: { threadId: "thread-1", itemId: "patch-other" }
    })).resolves.toEqual({ decision: "decline" });

    harness.feature.dispose();
  });

  it("keeps Canvas history and sends a fresh physical result after one patch", async () => {
    const client = new FakeCodexClient();
    const leaf = canvasLeaf();
    const app = new FakeApp(leaf);
    const session = new FakeSession();
    session.enableViewportCapture();
    const harness = createFeature(app, client, session.value);
    harness.feature.openSession(session.value);
    harness.feature.start();
    await settle();
    await harness.feature.send("Добавь недостающий механизм.");

    expect(client.turnCalls[0]?.applicationContext).toContain(
      "<canvas-application-context"
    );
    expect(client.turnCalls[0]?.imagePaths?.[0]).toMatch(/canvas\.png$/u);
    client.notify("item/started", {
      threadId: "thread-1",
      item: {
        type: "fileChange",
        id: "patch-canvas",
        changes: [{ path: "/Vault/Models.canvas" }]
      }
    });
    await expect(client.request({
      id: 3,
      method: "item/fileChange/requestApproval",
      params: { threadId: "thread-1", itemId: "patch-canvas" }
    })).resolves.toEqual({ decision: "accept" });

    session.installBridge();
    session.emit("loaded");
    await vi.waitFor(() => expect(client.steerCalls).toHaveLength(1));

    expect(harness.feature.state.receipt?.text).toBe(
      "«Механизм C» теперь связывает «Гипотеза» и «Результат»."
    );
    expect(client.steerCalls[0]?.prompt).toContain(
      "<canvas-post-load-observation"
    );
    expect(client.steerCalls[0]?.imagePaths).toHaveLength(1);
    expect(session.prepareExternalFileAccess).toHaveBeenCalledTimes(2);

    harness.feature.dispose();
  });

  it("silences an obsolete thread load after plugin disposal", async () => {
    const client = new FakeCodexClient();
    const resume = deferred<{ readonly thread: CodexThread }>();
    client.resumeThread = () => resume.promise;
    const app = new FakeApp(markdownLeaf());
    const onError = vi.fn();
    const saved: WorkspaceAgentChatState = {
      chats: [{ id: "chat-stale", threadId: "thread-stale", title: "Старый" }],
      activeChatId: "chat-stale"
    };
    const harness = createFeature(app, client, null, saved, onError);

    harness.feature.start();
    await settle();
    harness.feature.dispose();
    resume.reject(new Error("Codex app-server client was disposed."));
    await settle();

    expect(onError).not.toHaveBeenCalled();
  });
});

function createFeature(
  app: FakeApp,
  client: FakeCodexClient,
  session: CanvasSession | null = null,
  initial: WorkspaceAgentChatState = { chats: [], activeChatId: null },
  onError = vi.fn()
): {
  readonly feature: WorkspaceAgentFeature;
  readonly settings: WorkspaceAgentChatState;
} {
  let settings = initial;
  const harness = {
    feature: null as unknown as WorkspaceAgentFeature,
    get settings(): WorkspaceAgentChatState {
      return settings;
    }
  };
  harness.feature = new WorkspaceAgentFeature({
    app: app.value,
    client: client as unknown as CodexAppServerClient,
    files: {
      workspaceRoot: "/Vault",
      resolvePath: (candidate) =>
        candidate.startsWith("/") ? candidate : `/Vault/${candidate}`,
      writeImage: (label) => Promise.resolve(
        `/tmp/${label.includes(".") ? label : `${label}.png`}`
      ),
      dispose: vi.fn()
    },
    getActiveSession: () => session,
    getChatState: () => settings,
    saveChatState: (next) => {
      settings = next;
      return Promise.resolve();
    },
    openExternal: vi.fn(),
    onError
  });
  return harness;
}

class FakeApp {
  readonly value: App;
  private readonly workspaceListeners = new Map<string, Set<(...args: never[]) => void>>();
  private readonly vaultListeners = new Map<string, Set<(...args: never[]) => void>>();
  private recentLeaf: WorkspaceLeaf;

  constructor(leaf: WorkspaceLeaf) {
    this.recentLeaf = leaf;
    this.value = {
      vault: {
        adapter: new obsidian.FileSystemAdapter(),
        cachedRead: vi.fn(() => Promise.resolve("# Полный текст заметки\nМеханизм.")),
        on: (name: string, callback: (...args: never[]) => void) =>
          this.on(this.vaultListeners, name, callback),
        offref: vi.fn()
      },
      workspace: {
        getMostRecentLeaf: () => this.recentLeaf,
        on: (name: string, callback: (...args: never[]) => void) =>
          this.on(this.workspaceListeners, name, callback),
        offref: vi.fn()
      }
    } as unknown as App;
  }

  activate(leaf: WorkspaceLeaf): void {
    this.recentLeaf = leaf;
    this.emit(this.workspaceListeners, "active-leaf-change", leaf);
  }

  focusChat(leaf: WorkspaceLeaf): void {
    this.emit(this.workspaceListeners, "active-leaf-change", leaf);
  }

  modify(file: { readonly path: string }): void {
    this.emit(this.vaultListeners, "modify", file);
  }

  private on(
    map: Map<string, Set<(...args: never[]) => void>>,
    name: string,
    callback: (...args: never[]) => void
  ): EventRef {
    const listeners = map.get(name) ?? new Set();
    listeners.add(callback);
    map.set(name, listeners);
    return {} as EventRef;
  }

  private emit(
    map: Map<string, Set<(...args: never[]) => void>>,
    name: string,
    ...args: unknown[]
  ): void {
    for (const callback of map.get(name) ?? []) {
      (callback as (...values: unknown[]) => void)(...args);
    }
  }
}

class FakeCodexClient {
  readonly startThreadCalls: {
    readonly cwd: string;
    readonly developerInstructions: string;
  }[] = [];
  readonly turnCalls: {
    readonly threadId: string;
    readonly prompt: string;
    readonly applicationContext: string;
    readonly imagePaths?: readonly string[];
  }[] = [];
  readonly steerCalls: {
    readonly threadId: string;
    readonly turnId: string;
    readonly prompt: string;
    readonly imagePaths: readonly string[];
  }[] = [];
  readonly compactCalls: string[] = [];
  connectionStatus: CodexConnectionStatus = "ready";
  connectionError: Error | null = null;
  accountState: CodexAccountState = {
    signedIn: true,
    requiresOpenaiAuth: true,
    accountType: "chatgpt",
    planType: "pro"
  };
  resumeThread: (input: {
    readonly threadId: string;
    readonly cwd: string;
    readonly developerInstructions: string;
  }) => Promise<{ readonly thread: CodexThread }> = (input) =>
    Promise.resolve({ thread: thread(input.threadId) });
  private readonly notificationListeners = new Set<
    (notification: CodexNotification) => void
  >();
  private handler: ((request: CodexServerRequest) => Promise<JsonValue> | JsonValue) | null = null;

  start(): Promise<CodexAccountState> {
    return Promise.resolve(this.accountState);
  }

  subscribeNotifications(
    listener: (notification: CodexNotification) => void
  ): () => void {
    this.notificationListeners.add(listener);
    return () => this.notificationListeners.delete(listener);
  }

  subscribeStatus(
    listener: (status: CodexConnectionStatus, error: Error | null) => void
  ): () => void {
    listener(this.connectionStatus, null);
    return () => undefined;
  }

  setServerRequestHandler(
    handler: ((request: CodexServerRequest) => Promise<JsonValue> | JsonValue) | null
  ): void {
    this.handler = handler;
  }

  startThread(input: {
    readonly cwd: string;
    readonly developerInstructions: string;
  }): Promise<{ readonly thread: CodexThread }> {
    this.startThreadCalls.push(input);
    return Promise.resolve({
      thread: thread(`thread-${String(this.startThreadCalls.length)}`)
    });
  }

  nameThread(): Promise<void> {
    return Promise.resolve();
  }

  startTurn(input: {
    readonly threadId: string;
    readonly prompt: string;
    readonly applicationContext: string;
    readonly imagePaths?: readonly string[];
  }): Promise<CodexTurn> {
    this.turnCalls.push(input);
    return Promise.resolve({
      id: `turn-${String(this.turnCalls.length)}`,
      status: "inProgress",
      items: []
    });
  }

  steerTurn(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly prompt: string;
    readonly imagePaths: readonly string[];
  }): Promise<string> {
    this.steerCalls.push(input);
    return Promise.resolve(input.turnId);
  }

  compactThread(threadId: string): Promise<void> {
    this.compactCalls.push(threadId);
    return Promise.resolve();
  }

  interruptTurn(): Promise<void> {
    return Promise.resolve();
  }

  readAccount(): Promise<CodexAccountState> {
    return Promise.resolve(this.accountState);
  }

  loginChatGPT(): Promise<{ readonly loginId: string; readonly authUrl: string }> {
    return Promise.resolve({ loginId: "login", authUrl: "https://example.com" });
  }

  notify(method: string, params: Record<string, unknown>): void {
    for (const listener of this.notificationListeners) {
      listener({ method, params });
    }
  }

  request(request: CodexServerRequest): Promise<JsonValue> {
    if (this.handler === null) {
      throw new Error("Missing request handler.");
    }
    return Promise.resolve(this.handler(request));
  }

  dispose(): void {}
}

class FakeSession {
  private current = workspace(
    [],
    [
      { ...nativeNode("hypothesis", 0, 0), type: "text", text: "# Гипотеза" },
      { ...nativeNode("result", 900, 0), type: "text", text: "# Результат" }
    ]
  );
  private readonly listeners = new Set<(event: CanvasHostChangeEvent) => void>();
  private readonly rawNodes = new Map<string, JsonObject>(
    this.current.nativeNodes.map((node) => [node.id, rawNodeData(node)])
  );
  readonly prepareExternalFileAccess = vi.fn(() => Promise.resolve({
    filePath: "Models.canvas",
    revision: getWorkspaceRevision(this.current)
  }));
  private viewportCapture: CanvasHostViewportImage | null = null;
  readonly host: CanvasHost;
  readonly value: CanvasSession;

  constructor() {
    this.host = {
      readSnapshot: () => ({
        workspace: this.current,
        revision: getWorkspaceRevision(this.current)
      }),
      readWorkspace: () => this.current,
      getNativeSelection: () => ({
        nodeIds: ["hypothesis"],
        edgeIds: [],
        drawingIds: []
      }),
      readNativeNodeData: (id: string) => this.rawNodes.get(id) ?? null,
      listNativeEdgeData: () => this.current.nativeEdges.map((edge) => ({
        id: edge.id,
        fromNode: edge.fromNode,
        toNode: edge.toNode,
        data: { ...edge }
      })),
      prepareExternalFileAccess: this.prepareExternalFileAccess,
      captureViewportImage: () => Promise.resolve(this.viewportCapture),
      subscribe: (listener: (event: CanvasHostChangeEvent) => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
      }
    } as unknown as CanvasHost;
    this.value = {
      host: this.host,
      filePath: "Models.canvas",
      readonly: false,
      readWorkspace: () => this.current,
      getSelection: () => [],
      getViewportBounds: () => ({ x: -100, y: -100, width: 1_400, height: 900 })
    } as unknown as CanvasSession;
  }

  enableViewportCapture(): void {
    this.viewportCapture = {
      png: Uint8Array.from([137, 80, 78, 71]),
      pixelWidth: 1_400,
      pixelHeight: 900,
      viewport: { x: -100, y: -100, width: 1_400, height: 900 }
    };
  }

  installBridge(): void {
    const bridge = {
      ...nativeNode("mechanism", 450, 0),
      type: "text",
      text: "# Механизм C"
    };
    this.rawNodes.set("mechanism", rawNodeData(bridge));
    this.current = workspace(
      [],
      [...this.current.nativeNodes, bridge],
      [
        nativeEdge("into-mechanism", "hypothesis", "mechanism"),
        nativeEdge("out-of-mechanism", "mechanism", "result")
      ]
    );
  }

  emit(source: CanvasHostChangeEvent["source"]): void {
    for (const listener of this.listeners) {
      listener({ source, host: this.host });
    }
  }
}

function markdownLeaf(): WorkspaceLeaf & {
  readonly view: {
    readonly save: ReturnType<typeof vi.fn>;
  };
} {
  return {
    view: {
      getViewType: () => "markdown",
      getDisplayText: () => "Neuron",
      file: { path: "Notes/Neuron.md", extension: "md" },
      editor: {
        getSelection: () => "заряд проходит через мембрану",
        getCursor: () => ({ line: 1, ch: 5 }),
        getLine: () => "Мембранный потенциал растёт"
      },
      save: vi.fn(() => Promise.resolve())
    },
    getViewState: () => ({ type: "markdown", state: { mode: "source" } })
  } as unknown as WorkspaceLeaf & {
    readonly view: { readonly save: ReturnType<typeof vi.fn> };
  };
}

function canvasLeaf(): WorkspaceLeaf {
  return {
    view: {
      getViewType: () => "canvas",
      getDisplayText: () => "Models",
      file: { path: "Models.canvas", extension: "canvas" }
    },
    getViewState: () => ({ type: "canvas", state: { file: "Models.canvas" } })
  } as unknown as WorkspaceLeaf;
}

function graphLeaf(): WorkspaceLeaf {
  return {
    view: {
      getViewType: () => "graph",
      getDisplayText: () => "Graph view"
    },
    getViewState: () => ({ type: "graph", state: { search: "neuron" } })
  } as unknown as WorkspaceLeaf;
}

function chatLeaf(): WorkspaceLeaf {
  return {
    view: {
      getViewType: () => WORKSPACE_AGENT_VIEW_TYPE,
      getDisplayText: () => "Codex"
    }
  } as unknown as WorkspaceLeaf;
}

function thread(id: string, turns: readonly CodexTurn[] = []): CodexThread {
  return { id, cwd: "/Vault", turns, name: null };
}

function rawNodeData(node: {
  readonly id: string;
  readonly bounds: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
}): JsonObject {
  return {
    id: node.id,
    type: "text",
    text: node.id === "hypothesis" ? "# Гипотеза" : "# Результат",
    x: node.bounds.x,
    y: node.bounds.y,
    width: node.bounds.width,
    height: node.bounds.height,
    canvasStyleAttributes: {
      ...DEFAULT_ELEMENT_STYLE,
      border: "visible"
    }
  };
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
}
