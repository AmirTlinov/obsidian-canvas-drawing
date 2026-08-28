import {
  type CodexAccountState,
  type CodexClient,
  type CodexConnectionStatus,
  type CodexNotification,
  type CodexServerRequest,
  type CodexThread,
  type CodexThreadItem,
  type JsonValue
} from "./codex-app-server-client";
import {
  createCanvasAgentReceipt,
  type CanvasAgentNativeDataSnapshot,
  type CanvasAgentReceipt
} from "./canvas-agent-receipt";
import {
  buildWorkspaceAgentTurnContext,
  captureWorkspaceLeaf,
  describeWorkspaceAgentContext,
  type WorkspaceAgentContextDescriptor,
  type WorkspaceAgentTurnContext
} from "./workspace-agent-context";
import {
  WORKSPACE_AGENT_DEVELOPER_INSTRUCTIONS
} from "./workspace-agent-contract";

import type { App, EventRef, TAbstractFile, WorkspaceLeaf } from "obsidian";
import type { DrawingWorkspace } from "../core/index";
import type { CanvasHostChangeEvent } from "../host/index";
import type {
  WorkspaceAgentChatRecord,
  WorkspaceAgentChatState
} from "../settings";
import type { CanvasSession } from "../view/canvas-session";
import type { CanvasAgentVisualViewport } from "./canvas-agent-context";

export const WORKSPACE_AGENT_VIEW_TYPE = "canvas-drawing-agent" as const;

const NEW_CHAT_TITLE = "Новый разговор";
const MAX_ATTACHMENT_COUNT = 8;
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const IMAGE_EXTENSIONS = new Set([
  "avif", "bmp", "gif", "jpeg", "jpg", "png", "svg", "webp"
]);

export interface WorkspaceAgentMessage {
  readonly id: string;
  readonly role: "user" | "agent";
  readonly text: string;
  readonly contextLabel: string | null;
  readonly sourcePath: string | null;
  readonly attachmentNames: readonly string[];
  readonly streaming: boolean;
}

export interface WorkspaceAgentChatSummary {
  readonly id: string;
  readonly title: string;
  readonly active: boolean;
  readonly running: boolean;
}

export interface WorkspaceAgentViewState {
  readonly contextKind: WorkspaceAgentContextDescriptor["kind"];
  readonly contextPath: string | null;
  readonly contextName: string;
  readonly contextLabel: string;
  readonly chats: readonly WorkspaceAgentChatSummary[];
  readonly activeChatId: string;
  readonly connection: CodexConnectionStatus;
  readonly signedIn: boolean;
  readonly signingIn: boolean;
  readonly loadingConversation: boolean;
  readonly running: boolean;
  readonly activity: string | null;
  readonly messages: readonly WorkspaceAgentMessage[];
  readonly receipt: CanvasAgentReceipt | null;
  readonly notice: string | null;
  readonly error: string | null;
}

export interface WorkspaceAgentFeatureOptions {
  readonly app: App;
  readonly client: CodexClient;
  readonly files: WorkspaceAgentFileHost;
  readonly getActiveSession: () => CanvasSession | null;
  readonly getChatState: () => WorkspaceAgentChatState;
  readonly saveChatState: (state: WorkspaceAgentChatState) => Promise<void>;
  readonly openExternal: (url: string) => Promise<void> | void;
  readonly onError: (message: string, error: unknown) => void;
}

/**
 * The only filesystem-shaped boundary used by the portable chat feature.
 * Returned paths belong to the machine that executes Codex.
 */
export interface WorkspaceAgentFileHost {
  readonly workspaceRoot: string;
  resolvePath(path: string): string;
  writeImage(label: string, bytes: Uint8Array): Promise<string>;
  dispose(): void;
}

interface WorkspaceConversation {
  readonly id: string;
  title: string;
  threadId: string | null;
  loaded: boolean;
  loading: Promise<void> | null;
  messages: WorkspaceAgentMessage[];
  running: boolean;
  activeTurnId: string | null;
  activity: string | null;
  receipt: CanvasAgentReceipt | null;
  notice: string | null;
  error: string | null;
  itemPhases: Map<string, string | null>;
  proposedFileChanges: Map<string, readonly string[]>;
  deferredAgentMessages: Map<string, WorkspaceAgentMessage>;
  turnContext: WorkspaceAgentTurnContext | null;
  beforeWorkspace: DrawingWorkspace | null;
  beforeNativeData: CanvasAgentNativeDataSnapshot | null;
  awaitingCanvasChange: boolean;
  awaitingTextChange: boolean;
  fileChangedInTurn: boolean;
}

interface CapturedView {
  readonly path: string;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly canvasVisualViewport: CanvasAgentVisualViewport | null;
}

type StateListener = (state: WorkspaceAgentViewState) => void;

/**
 * Owns workspace-level Codex conversations. The active Obsidian leaf supplies
 * a fresh referent for each turn; CanvasSession remains the specialized owner
 * of Canvas snapshots, post-load vision and native history adoption.
 */
export class WorkspaceAgentFeature {
  private readonly client: CodexClient;
  private readonly listeners = new Set<StateListener>();
  private readonly conversations = new Map<string, WorkspaceConversation>();
  private readonly conversationByThread = new Map<string, WorkspaceConversation>();
  private readonly sessions = new Map<CanvasSession, () => void>();
  private readonly workspaceRefs: readonly EventRef[];
  private readonly vaultRefs: readonly EventRef[];
  private readonly unsubscribeNotifications: () => void;
  private readonly unsubscribeStatus: () => void;
  private account: CodexAccountState;
  private activeChatId: string;
  private contextLeaf: WorkspaceLeaf | null = null;
  private signingIn = false;
  private disposed = false;
  private messageSequence = 0;
  private persistence: Promise<void> = Promise.resolve();

  constructor(private readonly options: WorkspaceAgentFeatureOptions) {
    this.client = options.client;
    this.account = this.client.accountState;

    const saved = options.getChatState();
    for (const chat of saved.chats) {
      this.conversations.set(chat.id, createConversation(chat));
    }
    const requested = saved.activeChatId;
    const first = this.conversations.keys().next().value;
    this.activeChatId = requested !== null && this.conversations.has(requested)
      ? requested
      : (first ?? this.createLocalConversation().id);

    this.client.setServerRequestHandler((request) =>
      this.handleServerRequest(request)
    );
    this.unsubscribeNotifications = this.client.subscribeNotifications(
      (notification) => this.handleNotification(notification)
    );
    this.unsubscribeStatus = this.client.subscribeStatus((status, error) => {
      if (status === "ready") {
        this.account = this.client.accountState;
        void this.ensureActiveConversation();
      } else if (status === "failed" && error !== null) {
        this.setActiveError(connectionErrorMessage(error));
      }
      this.emit();
    });
    this.workspaceRefs = [
      options.app.workspace.on("active-leaf-change", (leaf) =>
        this.refreshContextLeaf(leaf)
      ),
      options.app.workspace.on("layout-change", () =>
        this.refreshContextLeaf(this.mostRecentContentLeaf())
      )
    ];
    this.vaultRefs = [
      options.app.vault.on("modify", (file) => this.handleFileModified(file))
    ];
  }

  private get vaultRoot(): string {
    return this.options.files.workspaceRoot;
  }

  get state(): WorkspaceAgentViewState {
    return this.makeState();
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.makeState());
    return () => this.listeners.delete(listener);
  }

  start(): void {
    this.refreshContextLeaf(this.mostRecentContentLeaf());
    void this.persistChats();
    void this.client.start().then(
      (account) => {
        if (this.disposed) {
          return;
        }
        this.account = account;
        this.emit();
        return this.ensureActiveConversation();
      },
      (error: unknown) => {
        if (this.disposed) {
          return;
        }
        this.setActiveError(connectionErrorMessage(error));
        this.emit();
      }
    );
  }

  openSession(session: CanvasSession): void {
    if (this.sessions.has(session)) {
      return;
    }
    const unsubscribe = session.host.subscribe((event) =>
      this.handleSessionChange(session, event)
    );
    this.sessions.set(session, unsubscribe);
    this.refreshContextLeaf(this.mostRecentContentLeaf());
  }

  closeSession(session: CanvasSession): void {
    this.sessions.get(session)?.();
    this.sessions.delete(session);
    this.refreshContextLeaf(this.mostRecentContentLeaf());
  }

  async newChat(): Promise<void> {
    if (this.disposed) {
      return;
    }
    const conversation = this.createLocalConversation();
    this.activeChatId = conversation.id;
    await this.persistChats();
    this.emit();
  }

  async selectChat(id: string): Promise<void> {
    if (this.disposed || !this.conversations.has(id)) {
      return;
    }
    this.activeChatId = id;
    await this.persistChats();
    this.emit();
    await this.ensureActiveConversation();
  }

  async clearCurrentChat(): Promise<void> {
    const conversation = this.activeConversation();
    if (conversation.running) {
      conversation.notice = "Сначала остановите текущий ответ.";
      this.emit();
      return;
    }
    if (conversation.threadId !== null) {
      this.conversationByThread.delete(conversation.threadId);
    }
    resetConversation(conversation);
    await this.persistChats();
    this.emit();
  }

  async compactCurrentChat(): Promise<void> {
    const conversation = this.activeConversation();
    if (conversation.running) {
      conversation.notice = "Сначала остановите текущий ответ.";
      this.emit();
      return;
    }
    if (conversation.threadId === null) {
      conversation.notice = "Контекст этого разговора уже пуст.";
      this.emit();
      return;
    }
    conversation.notice = null;
    conversation.error = null;
    conversation.activity = "Сжимаю контекст";
    this.emit();
    try {
      await this.client.compactThread(conversation.threadId);
      if (this.lifecycleEnded()) {
        return;
      }
      conversation.activity = null;
      conversation.notice = "Контекст сжат. Разговор продолжается.";
    } catch (error) {
      if (this.lifecycleEnded()) {
        return;
      }
      conversation.activity = null;
      conversation.error = errorText(error);
      this.options.onError("Obsidian Codex could not compact the chat.", error);
    }
    this.emit();
  }

  async send(prompt: string, attachments: readonly File[] = []): Promise<void> {
    const normalized = prompt.trim();
    if (this.disposed) {
      return;
    }
    if (attachments.length === 0 && normalized === "/clear") {
      await this.clearCurrentChat();
      return;
    }
    if (attachments.length === 0 && normalized === "/compact") {
      await this.compactCurrentChat();
      return;
    }
    if (normalized.length === 0 && attachments.length === 0) {
      return;
    }
    const conversation = this.activeConversation();
    if (conversation.running) {
      return;
    }

    conversation.error = null;
    conversation.notice = null;
    conversation.receipt = null;
    try {
      const account = await this.client.start();
      if (this.lifecycleEnded()) {
        return;
      }
      this.account = account;
      if (!account.signedIn) {
        conversation.error = "Войдите в Codex, чтобы начать разговор.";
        this.emit();
        return;
      }

      const leaf = this.contextLeaf ?? this.mostRecentContentLeaf();
      const session = this.sessionForLeaf(leaf);
      await this.flushActiveSubject(leaf, session);
      if (this.lifecycleEnded()) {
        return;
      }
      const capture = await this.captureActiveView(leaf, session);
      const context = await buildWorkspaceAgentTurnContext({
        app: this.options.app,
        vaultRoot: this.vaultRoot,
        resolveFilePath: (path) => this.options.files.resolvePath(path),
        leaf,
        canvasSession: session,
        canvasVisualViewport: capture?.canvasVisualViewport ?? null,
        workspaceVisual: capture === null
          ? null
          : {
              pixelWidth: capture.pixelWidth,
              pixelHeight: capture.pixelHeight
            },
        userAttachmentNames: attachments.map((file) => file.name)
      });
      const userImages = await this.saveAttachments(attachments);
      await this.ensureThread(conversation, normalized || "Изучи изображение");
      if (this.lifecycleEnded() || conversation.threadId === null) {
        return;
      }

      const attachmentNames = attachments.map((file) => file.name);
      const userMessage: WorkspaceAgentMessage = {
        id: this.nextMessageId("user"),
        role: "user",
        text: normalized,
        contextLabel: context.contextLabel,
        sourcePath: context.filePath,
        attachmentNames,
        streaming: false
      };
      conversation.messages.push(userMessage);
      conversation.turnContext = context;
      conversation.beforeWorkspace = context.canvas?.workspace ?? null;
      conversation.beforeNativeData = null;
      conversation.itemPhases.clear();
      conversation.proposedFileChanges.clear();
      conversation.deferredAgentMessages.clear();
      conversation.awaitingCanvasChange = false;
      conversation.awaitingTextChange = false;
      conversation.fileChangedInTurn = false;
      conversation.running = true;
      conversation.activity = "Разбираю";
      this.emit();

      const imagePaths = uniqueStrings([
        ...(capture === null ? [] : [capture.path]),
        ...(context.sourceImagePath === null ? [] : [context.sourceImagePath]),
        ...userImages
      ]);
      const turn = await this.client.startTurn({
        threadId: conversation.threadId,
        prompt: normalized || "Изучи прикреплённое изображение.",
        applicationContext: context.applicationContext,
        ...(imagePaths.length === 0 ? {} : { imagePaths })
      });
      conversation.activeTurnId = turn.id;
      this.emit();
    } catch (error) {
      if (this.lifecycleEnded()) {
        return;
      }
      conversation.running = false;
      conversation.activity = null;
      conversation.error = errorText(error);
      this.options.onError("Obsidian Codex could not start the turn.", error);
      this.emit();
    }
  }

  async stop(): Promise<void> {
    const conversation = this.activeConversation();
    if (conversation.threadId === null || conversation.activeTurnId === null) {
      return;
    }
    await this.client.interruptTurn(
      conversation.threadId,
      conversation.activeTurnId
    );
  }

  async signIn(): Promise<void> {
    if (this.signingIn || this.disposed) {
      return;
    }
    this.signingIn = true;
    this.emit();
    try {
      await this.client.start();
      const login = await this.client.loginChatGPT();
      await this.options.openExternal(login.authUrl);
    } catch (error) {
      if (this.lifecycleEnded()) {
        return;
      }
      this.signingIn = false;
      this.setActiveError(errorText(error));
      this.options.onError("Obsidian Codex sign-in failed.", error);
      this.emit();
    }
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const unsubscribe of this.sessions.values()) {
      unsubscribe();
    }
    this.sessions.clear();
    for (const ref of this.workspaceRefs) {
      this.options.app.workspace.offref(ref);
    }
    for (const ref of this.vaultRefs) {
      this.options.app.vault.offref(ref);
    }
    this.unsubscribeNotifications();
    this.unsubscribeStatus();
    this.client.setServerRequestHandler(null);
    this.client.dispose();
    this.options.files.dispose();
    this.listeners.clear();
  }

  private lifecycleEnded(): boolean {
    return this.disposed;
  }

  private createLocalConversation(): WorkspaceConversation {
    const created = createConversation({
      id: globalThis.crypto.randomUUID(),
      threadId: null,
      title: NEW_CHAT_TITLE
    });
    this.conversations.set(created.id, created);
    return created;
  }

  private mostRecentContentLeaf(): WorkspaceLeaf | null {
    const workspace = this.options.app.workspace;
    const leaf = workspace.getMostRecentLeaf();
    return leaf?.view.getViewType() === WORKSPACE_AGENT_VIEW_TYPE
      ? this.contextLeaf
      : leaf;
  }

  private refreshContextLeaf(leaf: WorkspaceLeaf | null): void {
    if (this.disposed) {
      return;
    }
    const candidate = leaf ?? this.mostRecentContentLeaf();
    if (
      candidate !== null &&
      candidate.view.getViewType() !== WORKSPACE_AGENT_VIEW_TYPE
    ) {
      this.contextLeaf = candidate;
    }
    this.emit();
  }

  private handleSessionChange(
    session: CanvasSession,
    event: CanvasHostChangeEvent
  ): void {
    for (const conversation of this.conversations.values()) {
      if (
        conversation.turnContext?.canvas?.canvasPath !== session.filePath ||
        !conversation.awaitingCanvasChange ||
        event.source !== "loaded" ||
        conversation.beforeWorkspace === null
      ) {
        continue;
      }
      const snapshot = session.host.readSnapshot();
      const receipt = createCanvasAgentReceipt({
        before: conversation.beforeWorkspace,
        after: snapshot.workspace,
        ...(conversation.beforeNativeData === null
          ? {}
          : { beforeNativeData: conversation.beforeNativeData }),
        afterNativeData: captureNativeData(session),
        revision: snapshot.revision
      }) ?? {
        text: "Canvas обновлён.",
        revision: snapshot.revision
      };
      conversation.receipt = receipt;
      conversation.error = null;
      conversation.awaitingCanvasChange = false;
      conversation.fileChangedInTurn = true;
      if (
        conversation.running &&
        conversation.activeTurnId !== null &&
        conversation.threadId !== null
      ) {
        void this.sendPostLoadObservation(conversation, session, receipt);
      }
    }
    this.emit();
  }

  private handleFileModified(file: TAbstractFile): void {
    for (const conversation of this.conversations.values()) {
      if (
        conversation.awaitingTextChange &&
        conversation.turnContext?.filePath === file.path
      ) {
        conversation.awaitingTextChange = false;
        conversation.fileChangedInTurn = true;
        conversation.notice = `«${conversation.turnContext.displayName}» обновлён.`;
        conversation.activity = conversation.running ? "Проверяю" : null;
      }
    }
    this.emit();
  }

  private async ensureActiveConversation(): Promise<void> {
    if (
      this.disposed ||
      this.client.connectionStatus !== "ready" ||
      !this.account.signedIn
    ) {
      this.emit();
      return;
    }
    try {
      await this.ensureConversation(this.activeConversation());
    } catch (error) {
      if (this.lifecycleEnded()) {
        return;
      }
      this.setActiveError(errorText(error));
      this.options.onError("Obsidian Codex could not open the conversation.", error);
      this.emit();
    }
  }

  private async ensureConversation(
    conversation: WorkspaceConversation
  ): Promise<void> {
    if (this.disposed || conversation.loaded || conversation.threadId === null) {
      return;
    }
    if (conversation.loading !== null) {
      return conversation.loading;
    }
    conversation.loading = this.loadConversation(conversation).finally(() => {
      conversation.loading = null;
      this.emit();
    });
    this.emit();
    return conversation.loading;
  }

  private async loadConversation(
    conversation: WorkspaceConversation
  ): Promise<void> {
    const threadId = conversation.threadId;
    if (threadId === null) {
      conversation.loaded = true;
      return;
    }
    let thread: CodexThread;
    try {
      thread = (await this.client.resumeThread({
        threadId,
        cwd: this.vaultRoot,
        developerInstructions: WORKSPACE_AGENT_DEVELOPER_INSTRUCTIONS
      })).thread;
    } catch (error) {
      if (!missingThread(error)) {
        conversation.error = errorText(error);
        throw error;
      }
      conversation.threadId = null;
      conversation.loaded = true;
      conversation.messages = [];
      conversation.title = NEW_CHAT_TITLE;
      await this.persistChats();
      return;
    }
    if (this.disposed) {
      return;
    }
    conversation.threadId = thread.id;
    conversation.title = thread.name?.trim() || conversation.title;
    conversation.messages = messagesFromThread(thread);
    conversation.loaded = true;
    conversation.error = null;
    this.conversationByThread.set(thread.id, conversation);
    await this.persistChats();
  }

  private async ensureThread(
    conversation: WorkspaceConversation,
    prompt: string
  ): Promise<void> {
    await this.ensureConversation(conversation);
    if (conversation.threadId !== null) {
      return;
    }
    if (conversation.title === NEW_CHAT_TITLE) {
      conversation.title = chatTitle(prompt);
    }
    const thread = (await this.client.startThread({
      cwd: this.vaultRoot,
      developerInstructions: WORKSPACE_AGENT_DEVELOPER_INSTRUCTIONS
    })).thread;
    if (this.disposed) {
      return;
    }
    conversation.threadId = thread.id;
    conversation.loaded = true;
    this.conversationByThread.set(thread.id, conversation);
    try {
      await this.client.nameThread(thread.id, conversation.title);
    } catch {
      // The local title still identifies the chat when naming is unavailable.
    }
    await this.persistChats();
  }

  private handleNotification(notification: CodexNotification): void {
    if (this.disposed) {
      return;
    }
    if (notification.method === "account/updated") {
      this.account = this.client.accountState;
      this.signingIn = false;
      void this.ensureActiveConversation();
      this.emit();
      return;
    }
    if (notification.method === "account/login/completed") {
      this.signingIn = false;
      if (notification.params.success === true) {
        void this.client.readAccount().then((account) => {
          if (this.disposed) {
            return;
          }
          this.account = account;
          this.emit();
          return this.ensureActiveConversation();
        });
      } else {
        this.setActiveError(
          nullableString(notification.params.error) ?? "Вход в Codex не завершён."
        );
      }
      this.emit();
      return;
    }

    const threadId = nullableString(notification.params.threadId);
    if (threadId === null) {
      return;
    }
    const conversation = this.conversationByThread.get(threadId);
    if (conversation === undefined) {
      return;
    }
    if (notification.method === "turn/started") {
      const turn = recordField(notification.params, "turn");
      conversation.activeTurnId = nullableString(turn?.id);
      conversation.running = true;
      conversation.activity = "Разбираю";
    } else if (notification.method === "item/started") {
      this.handleItemStarted(conversation, recordField(notification.params, "item"));
    } else if (notification.method === "item/agentMessage/delta") {
      this.handleAgentDelta(conversation, notification.params);
    } else if (notification.method === "item/completed") {
      this.handleItemCompleted(conversation, recordField(notification.params, "item"));
    } else if (notification.method === "turn/completed") {
      this.flushDeferredAgentMessage(conversation);
      conversation.running = false;
      conversation.activeTurnId = null;
      conversation.activity = null;
      const turn = recordField(notification.params, "turn");
      if (turn?.status === "failed") {
        conversation.error = turnErrorText(turn) ?? "Codex не завершил ответ.";
      }
      if (conversation.awaitingCanvasChange || conversation.awaitingTextChange) {
        setTimeout(() => {
          if (
            !this.disposed &&
            !conversation.running &&
            (conversation.awaitingCanvasChange || conversation.awaitingTextChange)
          ) {
            conversation.awaitingCanvasChange = false;
            conversation.awaitingTextChange = false;
            this.emit();
          }
        }, 5_000);
      }
    }
    this.emit();
  }

  private handleItemStarted(
    conversation: WorkspaceConversation,
    item: Record<string, unknown> | null
  ): void {
    if (item === null) {
      return;
    }
    const id = nullableString(item.id);
    const type = nullableString(item.type);
    if (id === null || type === null) {
      return;
    }
    if (type === "agentMessage") {
      const phase = nullableString(item.phase);
      conversation.itemPhases.set(id, phase);
      if (phase !== "commentary") {
        this.upsertAgentMessage(conversation, id, nullableString(item.text) ?? "", true);
      }
    } else if (type === "fileChange") {
      conversation.activity = "Редактирую";
      conversation.proposedFileChanges.set(id, fileChangePaths(item));
    } else if (type === "commandExecution" || type === "mcpToolCall") {
      conversation.activity = "Читаю";
    } else if (type === "reasoning" || type === "plan") {
      conversation.activity = "Разбираю";
    }
  }

  private handleAgentDelta(
    conversation: WorkspaceConversation,
    params: Record<string, unknown>
  ): void {
    const id = nullableString(params.itemId);
    const delta = nullableString(params.delta);
    if (
      id === null ||
      delta === null ||
      conversation.itemPhases.get(id) === "commentary"
    ) {
      return;
    }
    const existing = conversation.messages.find((message) => message.id === id);
    this.upsertAgentMessage(
      conversation,
      id,
      `${existing?.text ?? ""}${delta}`,
      true
    );
  }

  private handleItemCompleted(
    conversation: WorkspaceConversation,
    item: Record<string, unknown> | null
  ): void {
    if (item === null) {
      return;
    }
    const id = nullableString(item.id);
    const type = nullableString(item.type);
    if (id === null || type === null) {
      return;
    }
    if (type === "agentMessage") {
      if (conversation.itemPhases.get(id) !== "commentary") {
        this.upsertAgentMessage(
          conversation,
          id,
          nullableString(item.text) ?? "",
          false
        );
      }
    } else if (type === "fileChange") {
      conversation.proposedFileChanges.set(id, fileChangePaths(item));
      if (item.status === "completed") {
        conversation.activity = "Проверяю";
      } else if (item.status === "failed" || item.status === "declined") {
        conversation.awaitingCanvasChange = false;
        conversation.awaitingTextChange = false;
      }
    }
  }

  private async handleServerRequest(
    request: CodexServerRequest
  ): Promise<JsonValue> {
    if (request.method === "item/fileChange/requestApproval") {
      return this.reviewFileChange(request);
    }
    if (request.method === "item/commandExecution/requestApproval") {
      return { decision: "decline" };
    }
    if (request.method === "item/permissions/requestApproval") {
      return { permissions: {}, scope: "turn" };
    }
    if (request.method === "item/tool/requestUserInput") {
      return { answers: {} };
    }
    return {};
  }

  private async reviewFileChange(
    request: CodexServerRequest
  ): Promise<JsonValue> {
    const threadId = nullableString(request.params.threadId);
    const itemId = nullableString(request.params.itemId);
    const conversation = threadId === null
      ? undefined
      : this.conversationByThread.get(threadId);
    const turnContext = conversation?.turnContext ?? null;
    if (conversation === undefined || itemId === null || turnContext === null) {
      return { decision: "decline" };
    }
    const target = turnContext.editableFilePath;
    const paths = conversation.proposedFileChanges.get(itemId) ?? [];
    if (
      conversation.awaitingCanvasChange ||
      conversation.awaitingTextChange ||
      conversation.fileChangedInTurn
    ) {
      conversation.error = "Один ответ изменяет активный файл один раз.";
      this.emit();
      return { decision: "decline" };
    }
    if (
      target === null ||
      paths.length === 0 ||
      paths.some((candidate) => this.options.files.resolvePath(candidate) !== target)
    ) {
      conversation.error = "Codex предложил изменение за пределами активного файла.";
      this.emit();
      return { decision: "decline" };
    }
    const current = this.describeCurrentContext();
    if (current.contextKey !== turnContext.contextKey) {
      conversation.error = "Активный файл сменился; изменение остановлено.";
      this.emit();
      return { decision: "decline" };
    }

    if (turnContext.canvas !== null) {
      const session = this.sessionForCanvasPath(turnContext.canvas.canvasPath);
      if (session === null || session.readonly) {
        conversation.error = session === null
          ? "Откройте целевой Canvas перед применением изменения."
          : "Canvas открыт только для чтения.";
        this.emit();
        return { decision: "decline" };
      }
      try {
        await session.host.prepareExternalFileAccess();
        conversation.beforeWorkspace = session.readWorkspace();
        conversation.beforeNativeData = captureNativeData(session);
        conversation.awaitingCanvasChange = true;
        this.deferCurrentAgentMessages(conversation);
        conversation.activity = "Размещаю";
        this.emit();
        return { decision: "accept" };
      } catch (error) {
        conversation.error = errorText(error);
        this.emit();
        return { decision: "decline" };
      }
    }

    try {
      await saveTextView(this.contextLeaf);
      conversation.awaitingTextChange = true;
      conversation.activity = "Редактирую";
      this.emit();
      return { decision: "accept" };
    } catch (error) {
      conversation.error = errorText(error);
      this.emit();
      return { decision: "decline" };
    }
  }

  private async sendPostLoadObservation(
    conversation: WorkspaceConversation,
    session: CanvasSession,
    receipt: CanvasAgentReceipt
  ): Promise<void> {
    const threadId = conversation.threadId;
    const turnId = conversation.activeTurnId;
    if (threadId === null || turnId === null) {
      return;
    }
    conversation.activity = "Смотрю";
    this.emit();
    const capture = await this.captureCanvas(session);
    if (
      capture === null ||
      this.disposed ||
      !conversation.running ||
      conversation.threadId !== threadId ||
      conversation.activeTurnId !== turnId
    ) {
      return;
    }
    const observation = [
      '<canvas-post-load-observation version="1">',
      JSON.stringify({
        authority:
          "This is the live Canvas after the accepted file change. The attached pixels are authoritative for the physical result.",
        canvasPath: session.filePath,
        revision: receipt.revision,
        semanticReceipt: receipt.text,
        visualViewport: capture.canvasVisualViewport,
        review:
          "Inspect spacing, overlap, clipping, label placement, control readability and hierarchy in the attached image. Answer with the observed result. Keep this turn to its single accepted Canvas patch."
      }, null, 2),
      "</canvas-post-load-observation>"
    ].join("\n");
    try {
      await this.client.steerTurn({
        threadId,
        turnId,
        prompt: observation,
        imagePaths: [capture.path]
      });
      if (this.turnIsActive(conversation, turnId)) {
        conversation.activity = "Проверяю";
        this.emit();
      }
    } catch {
      // A completed turn receives fresh pixels with the next user message.
    }
  }

  private async flushActiveSubject(
    leaf: WorkspaceLeaf | null,
    session: CanvasSession | null
  ): Promise<void> {
    if (session !== null) {
      await session.host.prepareExternalFileAccess();
      return;
    }
    await saveTextView(leaf);
  }

  private async captureActiveView(
    leaf: WorkspaceLeaf | null,
    session: CanvasSession | null
  ): Promise<CapturedView | null> {
    if (session !== null) {
      return this.captureCanvas(session);
    }
    try {
      const capture = await captureWorkspaceLeaf(leaf);
      if (capture === null || this.disposed) {
        return null;
      }
      const imagePath = await this.writeCapture("view", capture.png);
      return {
        path: imagePath,
        pixelWidth: capture.pixelWidth,
        pixelHeight: capture.pixelHeight,
        canvasVisualViewport: null
      };
    } catch (error) {
      if (!this.disposed) {
        this.options.onError("Obsidian Codex could not capture the active view.", error);
      }
      return null;
    }
  }

  private async captureCanvas(
    session: CanvasSession
  ): Promise<CapturedView | null> {
    try {
      const capture = await session.host.captureViewportImage();
      if (capture === null || this.disposed) {
        return null;
      }
      const imagePath = await this.writeCapture("canvas", capture.png);
      return {
        path: imagePath,
        pixelWidth: capture.pixelWidth,
        pixelHeight: capture.pixelHeight,
        canvasVisualViewport: {
          viewport: capture.viewport,
          pixelWidth: capture.pixelWidth,
          pixelHeight: capture.pixelHeight
        }
      };
    } catch (error) {
      if (!this.disposed) {
        this.options.onError("Obsidian Codex could not capture the live Canvas.", error);
      }
      return null;
    }
  }

  private async saveAttachments(files: readonly File[]): Promise<readonly string[]> {
    if (files.length > MAX_ATTACHMENT_COUNT) {
      throw new Error(`Можно прикрепить до ${String(MAX_ATTACHMENT_COUNT)} изображений.`);
    }
    const paths: string[] = [];
    for (const file of files) {
      if (!isImageFile(file)) {
        throw new Error(`«${file.name}» не является изображением.`);
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        throw new Error(`«${file.name}» больше 20 МБ.`);
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const safeName = safeAttachmentName(file.name);
      paths.push(await this.writeCapture(`attachment-${safeName}`, bytes));
    }
    return paths;
  }

  private async writeCapture(label: string, bytes: Uint8Array): Promise<string> {
    return this.options.files.writeImage(label, bytes);
  }

  private sessionForLeaf(leaf: WorkspaceLeaf | null): CanvasSession | null {
    const view = leaf?.view;
    if (view?.getViewType() !== "canvas") {
      return null;
    }
    const filePath = viewFilePath(view);
    return filePath === null ? null : this.sessionForCanvasPath(filePath);
  }

  private sessionForCanvasPath(canvasPath: string): CanvasSession | null {
    const active = this.options.getActiveSession();
    if (active?.filePath === canvasPath) {
      return active;
    }
    return [...this.sessions.keys()].find(
      (session) => session.filePath === canvasPath
    ) ?? null;
  }

  private describeCurrentContext(): WorkspaceAgentContextDescriptor {
    const leaf = this.contextLeaf ?? this.mostRecentContentLeaf();
    return describeWorkspaceAgentContext({
      leaf,
      canvasSession: this.sessionForLeaf(leaf),
      vaultRoot: this.vaultRoot,
      resolveFilePath: (path) => this.options.files.resolvePath(path)
    });
  }

  private turnIsActive(
    conversation: WorkspaceConversation,
    turnId: string
  ): boolean {
    return conversation.running && conversation.activeTurnId === turnId;
  }

  private upsertAgentMessage(
    conversation: WorkspaceConversation,
    id: string,
    text: string,
    streaming: boolean
  ): void {
    const index = conversation.messages.findIndex((message) => message.id === id);
    const next: WorkspaceAgentMessage = {
      id,
      role: "agent",
      text,
      contextLabel: null,
      sourcePath: conversation.turnContext?.filePath ?? null,
      attachmentNames: [],
      streaming
    };
    if (conversation.awaitingCanvasChange && conversation.running) {
      conversation.deferredAgentMessages.set(id, next);
      if (index !== -1) {
        conversation.messages.splice(index, 1);
      }
      return;
    }
    if (index === -1) {
      conversation.messages.push(next);
    } else {
      conversation.messages[index] = next;
    }
  }

  private flushDeferredAgentMessage(conversation: WorkspaceConversation): void {
    const deferred = [...conversation.deferredAgentMessages.values()];
    conversation.deferredAgentMessages.clear();
    const finalMessage = deferred.at(-1);
    if (finalMessage === undefined) {
      return;
    }
    const deferredIds = new Set(deferred.map((message) => message.id));
    conversation.messages = conversation.messages.filter(
      (message) => !deferredIds.has(message.id)
    );
    conversation.messages.push({ ...finalMessage, streaming: false });
  }

  private deferCurrentAgentMessages(conversation: WorkspaceConversation): void {
    conversation.messages = conversation.messages.filter((message) => {
      if (
        message.role !== "agent" ||
        !conversation.itemPhases.has(message.id)
      ) {
        return true;
      }
      conversation.deferredAgentMessages.set(message.id, message);
      return false;
    });
  }

  private activeConversation(): WorkspaceConversation {
    const existing = this.conversations.get(this.activeChatId);
    if (existing !== undefined) {
      return existing;
    }
    const created = this.createLocalConversation();
    this.activeChatId = created.id;
    return created;
  }

  private makeState(): WorkspaceAgentViewState {
    const conversation = this.activeConversation();
    const context = this.describeCurrentContext();
    return {
      contextKind: context.kind,
      contextPath: context.filePath,
      contextName: context.displayName,
      contextLabel: context.contextLabel,
      chats: [...this.conversations.values()].map((candidate) => ({
        id: candidate.id,
        title: candidate.title,
        active: candidate.id === this.activeChatId,
        running: candidate.running
      })),
      activeChatId: this.activeChatId,
      connection: this.client.connectionStatus,
      signedIn: this.account.signedIn,
      signingIn: this.signingIn,
      loadingConversation: conversation.loading !== null,
      running: conversation.running,
      activity: conversation.activity,
      messages: conversation.messages,
      receipt: conversation.receipt,
      notice: conversation.notice,
      error: conversation.error ?? (
        this.client.connectionStatus === "failed" &&
        this.client.connectionError !== null
          ? connectionErrorMessage(this.client.connectionError)
          : null
      )
    };
  }

  private emit(): void {
    if (this.disposed) {
      return;
    }
    const state = this.makeState();
    for (const listener of this.listeners) {
      listener(state);
    }
  }

  private setActiveError(message: string): void {
    this.activeConversation().error = message;
  }

  private nextMessageId(prefix: string): string {
    this.messageSequence += 1;
    return `${prefix}:${String(Date.now())}:${String(this.messageSequence)}`;
  }

  private persistChats(): Promise<void> {
    const state: WorkspaceAgentChatState = {
      chats: [...this.conversations.values()].map((conversation) => ({
        id: conversation.id,
        threadId: conversation.threadId,
        title: conversation.title
      })),
      activeChatId: this.activeChatId
    };
    this.persistence = this.persistence
      .catch(() => undefined)
      .then(() => this.options.saveChatState(state));
    return this.persistence;
  }
}

export function messagesFromThread(thread: CodexThread): WorkspaceAgentMessage[] {
  const messages: WorkspaceAgentMessage[] = [];
  for (const turn of thread.turns) {
    const sourcePath = sourcePathFromTurn(turn.items);
    const visualReviewIndex = turn.items.findIndex(isVisualReviewItem);
    const hasReviewedAnswer =
      visualReviewIndex !== -1 &&
      turn.items.slice(visualReviewIndex + 1).some(isVisibleAgentItem);
    for (const [index, item] of turn.items.entries()) {
      const message = messageFromThreadItem(item, sourcePath);
      if (
        message !== null &&
        !(
          message.role === "agent" &&
          hasReviewedAnswer &&
          index < visualReviewIndex
        )
      ) {
        messages.push(message);
      }
    }
  }
  return messages;
}

function createConversation(chat: WorkspaceAgentChatRecord): WorkspaceConversation {
  return {
    id: chat.id,
    title: chat.title,
    threadId: chat.threadId,
    loaded: chat.threadId === null,
    loading: null,
    messages: [],
    running: false,
    activeTurnId: null,
    activity: null,
    receipt: null,
    notice: null,
    error: null,
    itemPhases: new Map(),
    proposedFileChanges: new Map(),
    deferredAgentMessages: new Map(),
    turnContext: null,
    beforeWorkspace: null,
    beforeNativeData: null,
    awaitingCanvasChange: false,
    awaitingTextChange: false,
    fileChangedInTurn: false
  };
}

function resetConversation(conversation: WorkspaceConversation): void {
  conversation.title = NEW_CHAT_TITLE;
  conversation.threadId = null;
  conversation.loaded = true;
  conversation.loading = null;
  conversation.messages = [];
  conversation.running = false;
  conversation.activeTurnId = null;
  conversation.activity = null;
  conversation.receipt = null;
  conversation.notice = "Контекст очищен.";
  conversation.error = null;
  conversation.itemPhases.clear();
  conversation.proposedFileChanges.clear();
  conversation.deferredAgentMessages.clear();
  conversation.turnContext = null;
  conversation.beforeWorkspace = null;
  conversation.beforeNativeData = null;
  conversation.awaitingCanvasChange = false;
  conversation.awaitingTextChange = false;
  conversation.fileChangedInTurn = false;
}

function isVisibleAgentItem(item: CodexThreadItem): boolean {
  return (
    item.type === "agentMessage" &&
    item.phase !== "commentary" &&
    typeof item.text === "string"
  );
}

function isVisualReviewItem(item: CodexThreadItem): boolean {
  if (item.type !== "userMessage" || !Array.isArray(item.content)) {
    return false;
  }
  return item.content.some(
    (value) =>
      isRecord(value) &&
      value.type === "text" &&
      typeof value.text === "string" &&
      isInternalVisualObservation(value.text)
  );
}

function messageFromThreadItem(
  item: CodexThreadItem,
  turnSourcePath: string | null
): WorkspaceAgentMessage | null {
  const id = nullableString(item.id);
  if (id === null) {
    return null;
  }
  if (item.type === "userMessage") {
    const content = Array.isArray(item.content) ? item.content : [];
    const texts = content.flatMap((value) =>
      isRecord(value) && value.type === "text" && typeof value.text === "string"
        ? [value.text]
        : []
    );
    if (texts.some(isInternalVisualObservation)) {
      return null;
    }
    const decoded = decodePersistedUserContent(texts);
    if (decoded === null) {
      return null;
    }
    return {
      id,
      role: "user",
      text: decoded.text,
      contextLabel: decoded.contextLabel,
      sourcePath: decoded.sourcePath,
      attachmentNames: decoded.attachmentNames,
      streaming: false
    };
  }
  if (
    item.type === "agentMessage" &&
    item.phase !== "commentary" &&
    typeof item.text === "string"
  ) {
    return {
      id,
      role: "agent",
      text: item.text,
      contextLabel: null,
      sourcePath: turnSourcePath,
      attachmentNames: [],
      streaming: false
    };
  }
  return null;
}

function decodePersistedUserContent(texts: readonly string[]): {
  readonly text: string;
  readonly contextLabel: string | null;
  readonly sourcePath: string | null;
  readonly attachmentNames: readonly string[];
} | null {
  let prompt: string | null = null;
  let contextLabel: string | null = null;
  let sourcePath: string | null = null;
  let attachmentNames: readonly string[] = [];
  for (const value of texts) {
    const decoded = decodeWorkspaceContext(value);
    if (decoded !== null) {
      contextLabel = decoded.contextLabel;
      sourcePath = decoded.sourcePath;
      attachmentNames = decoded.attachmentNames;
      if (decoded.prefix.length > 0 && prompt === null) {
        prompt = decoded.prefix;
      }
      continue;
    }
    if (prompt === null && value.trim().length > 0) {
      prompt = value;
    }
  }
  return prompt === null
    ? null
    : { text: prompt, contextLabel, sourcePath, attachmentNames };
}

function decodeWorkspaceContext(value: string): {
  readonly prefix: string;
  readonly contextLabel: string | null;
  readonly sourcePath: string | null;
  readonly attachmentNames: readonly string[];
} | null {
  const marker = "<obsidian-workspace-context";
  const closing = "</obsidian-workspace-context>";
  const markerIndex = value.lastIndexOf(marker);
  if (markerIndex === -1) {
    return null;
  }
  const closeIndex = value.indexOf(closing, markerIndex);
  if (closeIndex === -1) {
    return null;
  }
  const jsonStart = value.indexOf("\n", markerIndex);
  if (jsonStart === -1 || jsonStart >= closeIndex) {
    return null;
  }
  try {
    const context: unknown = JSON.parse(value.slice(jsonStart + 1, closeIndex));
    if (!isRecord(context) || typeof context.contractVersion !== "number") {
      return null;
    }
    return {
      prefix: value.slice(0, markerIndex).trimEnd(),
      contextLabel: nullableString(context.referent),
      sourcePath: nullableString(context.filePath),
      attachmentNames: stringArray(context.userAttachmentNames)
    };
  } catch {
    return null;
  }
}

function sourcePathFromTurn(items: readonly CodexThreadItem[]): string | null {
  for (const item of items) {
    if (item.type !== "userMessage" || !Array.isArray(item.content)) {
      continue;
    }
    for (const value of item.content) {
      if (!isRecord(value) || value.type !== "text" || typeof value.text !== "string") {
        continue;
      }
      const decoded = decodeWorkspaceContext(value.text);
      if (decoded !== null && decoded.sourcePath !== null) {
        return decoded.sourcePath;
      }
    }
  }
  return null;
}

function isInternalVisualObservation(value: string): boolean {
  return value.trimStart().startsWith("<canvas-post-load-observation");
}

function fileChangePaths(item: Record<string, unknown>): readonly string[] {
  if (!Array.isArray(item.changes)) {
    return [];
  }
  return item.changes.flatMap((change) =>
    isRecord(change) && typeof change.path === "string" ? [change.path] : []
  );
}

function captureNativeData(
  session: CanvasSession
): CanvasAgentNativeDataSnapshot {
  const nodes = session.readWorkspace().nativeNodes.flatMap((node) => {
    const data = session.host.readNativeNodeData(node.id);
    return data === null ? [] : [data];
  });
  const edges = session.host.listNativeEdgeData().map((edge) => edge.data);
  return { nodes, edges };
}

function viewFilePath(view: WorkspaceLeaf["view"]): string | null {
  const file = (view as { readonly file?: { readonly path?: unknown } }).file;
  return typeof file?.path === "string" ? file.path : null;
}

async function saveTextView(leaf: WorkspaceLeaf | null): Promise<void> {
  const view = leaf?.view as { save?: (clear?: boolean) => Promise<void> } | undefined;
  if (typeof view?.save === "function") {
    await view.save(false);
  }
}

function isImageFile(file: File): boolean {
  if (file.type.startsWith("image/")) {
    return true;
  }
  const extension = fileExtension(file.name).toLowerCase();
  return IMAGE_EXTENSIONS.has(extension);
}

function fileExtension(value: string): string {
  const name = value.replaceAll("\\", "/").split("/").at(-1) ?? value;
  const index = name.lastIndexOf(".");
  return index < 0 ? "" : name.slice(index + 1);
}

function safeAttachmentName(value: string): string {
  const normalized = value
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 80);
  return normalized || "image";
}

function chatTitle(prompt: string): string {
  const title = prompt.replace(/\s+/gu, " ").trim();
  if (title.length === 0) {
    return "Изображение";
  }
  return title.length <= 52 ? title : `${title.slice(0, 51)}…`;
}

function uniqueStrings(values: readonly string[]): readonly string[] {
  return [...new Set(values)];
}

function connectionErrorMessage(error: unknown): string {
  const text = errorText(error);
  return /ENOENT|not found|spawn codex/iu.test(text)
    ? "Codex CLI не найден в PATH."
    : text;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function missingThread(error: unknown): boolean {
  return /not found|does not exist|no rollout|unknown thread/iu.test(errorText(error));
}

function turnErrorText(turn: Record<string, unknown>): string | null {
  const error = recordField(turn, "error");
  return nullableString(error?.message);
}

function recordField(
  value: Record<string, unknown>,
  key: string
): Record<string, unknown> | null {
  return isRecord(value[key]) ? value[key] : null;
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function stringArray(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
