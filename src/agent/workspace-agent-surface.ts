import type {
  WorkspaceAgentMessage,
  WorkspaceAgentViewState
} from "./workspace-agent-feature";

export interface WorkspaceAgentSurfaceOptions {
  readonly parent: HTMLElement;
  readonly submit: (
    prompt: string,
    attachments: readonly File[]
  ) => Promise<void> | void;
  readonly stop: () => Promise<void> | void;
  readonly signIn: () => Promise<void> | void;
  readonly newChat: () => Promise<void> | void;
  readonly selectChat: (id: string) => Promise<void> | void;
  readonly renderMarkdown: (
    source: string,
    target: HTMLElement,
    contextPath: string | null
  ) => Promise<void> | void;
}

interface MessageElement {
  readonly root: HTMLElement;
  readonly context: HTMLDivElement;
  readonly attachments: HTMLDivElement;
  readonly body: HTMLDivElement;
  generation: number;
  role: WorkspaceAgentMessage["role"];
  contextLabel: string | null | undefined;
  attachmentKey: string;
  sourcePath: string | null | undefined;
  text: string;
  streaming: boolean;
}

interface PendingAttachment {
  readonly file: File;
  readonly previewUrl: string | null;
}

const MAX_ATTACHMENTS = 8;

/** Native Obsidian chat surface; the active workspace leaf remains the subject. */
export class WorkspaceAgentSurface {
  readonly element: HTMLDivElement;
  private readonly chatSelect: HTMLSelectElement;
  private readonly newChatButton: HTMLButtonElement;
  private readonly transcript: HTMLDivElement;
  private readonly empty: HTMLDivElement;
  private readonly account: HTMLDivElement;
  private readonly signInButton: HTMLButtonElement;
  private readonly notice: HTMLDivElement;
  private readonly activity: HTMLDivElement;
  private readonly error: HTMLDivElement;
  private readonly context: HTMLDivElement;
  private readonly attachmentTray: HTMLDivElement;
  private readonly form: HTMLFormElement;
  private readonly attachButton: HTMLButtonElement;
  private readonly fileInput: HTMLInputElement;
  private readonly input: HTMLTextAreaElement;
  private readonly submitButton: HTMLButtonElement;
  private readonly messageElements = new Map<string, MessageElement>();
  private readonly stopStatusBarObservation: () => void;
  private state: WorkspaceAgentViewState | null = null;
  private messageOrder: readonly string[] = [];
  private pendingMessages: readonly WorkspaceAgentMessage[] | null = null;
  private pendingAttachments: PendingAttachment[] = [];
  private attachmentError: string | null = null;
  private messageFrame: number | null = null;
  private messageMicrotaskScheduled = false;
  private followLatest = true;
  private disposed = false;

  constructor(private readonly options: WorkspaceAgentSurfaceOptions) {
    const document = options.parent.ownerDocument;
    this.element = document.createElement("div");
    this.element.className = "workspace-agent";
    this.stopStatusBarObservation = observeStatusBarInset(
      document,
      (height) => {
        this.element.style.setProperty(
          "--workspace-agent-status-bar-height",
          `${String(height)}px`
        );
      }
    );

    const header = document.createElement("header");
    header.className = "workspace-agent__header";
    this.chatSelect = document.createElement("select");
    this.chatSelect.className = "workspace-agent__chat-select dropdown";
    this.chatSelect.setAttribute("aria-label", "Разговор");
    this.chatSelect.addEventListener("change", () => {
      this.clearAttachments();
      void this.options.selectChat(this.chatSelect.value);
    });
    this.newChatButton = document.createElement("button");
    this.newChatButton.type = "button";
    this.newChatButton.className = "workspace-agent__new-chat clickable-icon";
    this.newChatButton.textContent = "+";
    this.newChatButton.setAttribute("aria-label", "Новый разговор");
    this.newChatButton.addEventListener("click", () => {
      this.clearAttachments();
      void this.options.newChat();
    });
    header.append(this.chatSelect, this.newChatButton);

    this.transcript = document.createElement("div");
    this.transcript.className = "workspace-agent__transcript";
    this.transcript.setAttribute("role", "log");
    this.transcript.setAttribute("aria-live", "polite");
    this.transcript.setAttribute("aria-relevant", "additions text");
    this.transcript.addEventListener("scroll", () => {
      this.followLatest = nearBottom(this.transcript);
    });

    this.empty = document.createElement("div");
    this.empty.className = "workspace-agent__empty";

    this.account = document.createElement("div");
    this.account.className = "workspace-agent__account";
    const accountText = document.createElement("p");
    accountText.textContent = "Войдите в Codex, чтобы работать с текущим контекстом.";
    this.signInButton = document.createElement("button");
    this.signInButton.type = "button";
    this.signInButton.className = "workspace-agent__primary";
    this.signInButton.textContent = "Войти в Codex";
    this.signInButton.addEventListener("click", () => {
      void this.options.signIn();
    });
    this.account.append(accountText, this.signInButton);

    this.notice = document.createElement("div");
    this.notice.className = "workspace-agent__notice";
    this.notice.setAttribute("role", "status");

    this.activity = document.createElement("div");
    this.activity.className = "workspace-agent__activity";
    this.activity.setAttribute("role", "status");

    this.error = document.createElement("div");
    this.error.className = "workspace-agent__error";
    this.error.setAttribute("role", "alert");

    const composer = document.createElement("div");
    composer.className = "workspace-agent__composer";
    this.context = document.createElement("div");
    this.context.className = "workspace-agent__context";
    this.context.setAttribute("aria-label", "Текущий контекст Obsidian");
    this.attachmentTray = document.createElement("div");
    this.attachmentTray.className = "workspace-agent__attachments";

    this.form = document.createElement("form");
    this.form.className = "workspace-agent__form";
    this.form.addEventListener("dragenter", (event) => this.handleDrag(event));
    this.form.addEventListener("dragover", (event) => this.handleDrag(event));
    this.form.addEventListener("dragleave", (event) => {
      if (!this.form.contains(event.relatedTarget as Node | null)) {
        this.form.classList.remove("is-dragging");
      }
    });
    this.form.addEventListener("drop", (event) => {
      event.preventDefault();
      this.form.classList.remove("is-dragging");
      this.addFiles(event.dataTransfer?.files ?? null);
    });

    this.attachButton = document.createElement("button");
    this.attachButton.type = "button";
    this.attachButton.className = "workspace-agent__attach clickable-icon";
    this.attachButton.textContent = "+";
    this.attachButton.setAttribute("aria-label", "Прикрепить изображения");
    this.attachButton.addEventListener("click", () => this.fileInput.click());
    this.fileInput = document.createElement("input");
    this.fileInput.type = "file";
    this.fileInput.accept = "image/*";
    this.fileInput.multiple = true;
    this.fileInput.hidden = true;
    this.fileInput.addEventListener("change", () => {
      this.addFiles(this.fileInput.files);
      this.fileInput.value = "";
    });

    this.input = document.createElement("textarea");
    this.input.className = "workspace-agent__input";
    this.input.rows = 1;
    this.input.maxLength = 32_000;
    this.input.setAttribute("aria-label", "Сообщение Codex");
    this.input.addEventListener("paste", (event) => {
      const images = imageFiles(event.clipboardData?.files ?? null);
      if (images.length > 0) {
        event.preventDefault();
        this.addFiles(images);
      }
    });
    this.input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        this.form.requestSubmit();
      }
    });

    this.submitButton = document.createElement("button");
    this.submitButton.type = "submit";
    this.submitButton.className = "workspace-agent__submit";
    this.submitButton.setAttribute("aria-label", "Отправить");
    this.submitButton.textContent = "↑";
    this.form.addEventListener("submit", (event) => {
      event.preventDefault();
      const state = this.state;
      if (state?.running === true) {
        void this.options.stop();
        return;
      }
      const prompt = this.input.value.trim();
      const files = this.pendingAttachments.map(({ file }) => file);
      if (
        (prompt.length === 0 && files.length === 0) ||
        this.submitButton.disabled
      ) {
        return;
      }
      this.input.value = "";
      this.clearAttachments();
      void this.options.submit(prompt, files);
    });
    this.form.append(
      this.attachButton,
      this.fileInput,
      this.input,
      this.submitButton
    );
    composer.append(this.context, this.attachmentTray, this.form);

    this.transcript.append(
      this.empty,
      this.account,
      this.notice,
      this.activity,
      this.error
    );
    this.element.append(header, this.transcript, composer);
    options.parent.replaceChildren(this.element);
  }

  update(state: WorkspaceAgentViewState): void {
    if (this.disposed) {
      return;
    }
    const previousChat = this.state?.activeChatId ?? null;
    if (previousChat !== state.activeChatId) {
      this.followLatest = true;
      this.clearAttachments();
    }
    this.state = state;
    this.updateChats(state);
    this.scheduleMessages(state.messages);

    this.empty.hidden = state.messages.length > 0 || !state.signedIn;
    this.empty.textContent = state.loadingConversation
      ? "Открываю разговор…"
      : "Спросите о том, с чем сейчас работаете.";

    this.account.hidden = state.signedIn || state.connection !== "ready";
    this.signInButton.disabled = state.signingIn;
    this.signInButton.textContent = state.signingIn
      ? "Открываю вход…"
      : "Войти в Codex";

    const notice = state.receipt?.text ?? state.notice;
    this.notice.hidden = notice === null;
    this.notice.textContent = notice ?? "";

    const connectionActivity = state.connection === "starting"
      ? "Подключаю Codex"
      : null;
    this.activity.hidden = state.activity === null && connectionActivity === null;
    this.activity.textContent = state.activity ?? connectionActivity ?? "";

    const error = this.attachmentError ?? state.error;
    this.error.hidden = error === null;
    this.error.textContent = error ?? "";

    this.context.textContent = contextText(state);
    this.input.placeholder = state.contextKind === "workspace"
      ? "Спросить о хранилище…"
      : "Спросить об этом…";
    this.input.disabled =
      !state.signedIn ||
      state.connection !== "ready" ||
      state.loadingConversation;
    this.attachButton.disabled = this.input.disabled || state.running;
    this.submitButton.disabled = this.input.disabled;
    this.submitButton.textContent = state.running ? "■" : "↑";
    this.submitButton.type = state.running ? "button" : "submit";
    this.submitButton.setAttribute(
      "aria-label",
      state.running ? "Остановить" : "Отправить"
    );
    this.submitButton.onclick = state.running
      ? () => { void this.options.stop(); }
      : null;
  }

  focus(): void {
    this.input.focus();
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.stopStatusBarObservation();
    if (this.messageFrame !== null) {
      globalThis.cancelAnimationFrame(this.messageFrame);
      this.messageFrame = null;
    }
    this.clearAttachments();
    this.pendingMessages = null;
    this.messageElements.clear();
    this.element.remove();
  }

  private updateChats(state: WorkspaceAgentViewState): void {
    const currentIds = [...this.chatSelect.options].map((option) => option.value);
    const nextIds = state.chats.map((chat) => chat.id);
    if (!sameIds(currentIds, nextIds)) {
      this.chatSelect.replaceChildren(...state.chats.map((chat) => {
        const option = this.element.ownerDocument.createElement("option");
        option.value = chat.id;
        option.textContent = chat.running ? `${chat.title} •` : chat.title;
        return option;
      }));
    } else {
      for (const [index, chat] of state.chats.entries()) {
        const option = this.chatSelect.options.item(index);
        if (option !== null) {
          option.textContent = chat.running ? `${chat.title} •` : chat.title;
        }
      }
    }
    this.chatSelect.value = state.activeChatId;
  }

  private reconcileMessages(
    messages: readonly WorkspaceAgentMessage[]
  ): void {
    const orderedIds = messages.map((message) => message.id);
    const ids = new Set(orderedIds);
    for (const [id, element] of this.messageElements) {
      if (!ids.has(id)) {
        element.root.remove();
        this.messageElements.delete(id);
      }
    }
    const orderChanged = !sameIds(this.messageOrder, orderedIds);
    let cursor: ChildNode | null = this.transcript.firstChild;
    for (const message of messages) {
      let element = this.messageElements.get(message.id);
      if (element === undefined) {
        element = this.createMessageElement(message);
        this.messageElements.set(message.id, element);
      }
      if (orderChanged) {
        if (element.root === cursor) {
          cursor = cursor.nextSibling;
        } else {
          this.transcript.insertBefore(element.root, cursor ?? this.empty);
        }
      }
      if (element.role !== message.role) {
        element.role = message.role;
        element.root.dataset.role = message.role;
      }
      if (element.contextLabel !== message.contextLabel) {
        element.contextLabel = message.contextLabel;
        element.context.hidden = message.contextLabel === null;
        element.context.textContent = message.contextLabel ?? "";
      }
      const attachmentKey = message.attachmentNames.join("\u0000");
      if (element.attachmentKey !== attachmentKey) {
        element.attachmentKey = attachmentKey;
        element.attachments.replaceChildren(...message.attachmentNames.map((name) => {
          const chip = this.element.ownerDocument.createElement("span");
          chip.textContent = name;
          return chip;
        }));
        element.attachments.hidden = message.attachmentNames.length === 0;
      }
      if (
        element.text === message.text &&
        element.streaming === message.streaming &&
        element.sourcePath === message.sourcePath
      ) {
        continue;
      }
      element.text = message.text;
      element.streaming = message.streaming;
      element.sourcePath = message.sourcePath;
      element.generation += 1;
      const generation = element.generation;
      element.body.replaceChildren();
      if (message.role === "user" || message.streaming) {
        element.body.textContent = message.text;
      } else {
        element.body.textContent = message.text;
        const staging = this.element.ownerDocument.createElement("div");
        void Promise.resolve(
          this.options.renderMarkdown(message.text, staging, message.sourcePath)
        ).then(() => {
          if (element.generation === generation) {
            element.body.replaceChildren(...staging.childNodes);
            if (this.followLatest) {
              this.scrollToLatest();
            }
          }
        }, () => {
          if (element.generation === generation) {
            element.body.textContent = message.text;
          }
        });
      }
    }
    this.messageOrder = orderedIds;
  }

  private scheduleMessages(
    messages: readonly WorkspaceAgentMessage[]
  ): void {
    this.pendingMessages = messages;
    if (this.messageFrame !== null || this.messageMicrotaskScheduled) {
      return;
    }
    if (typeof globalThis.requestAnimationFrame === "function") {
      this.messageFrame = globalThis.requestAnimationFrame(() => {
        this.messageFrame = null;
        this.flushMessages();
      });
      return;
    }
    this.messageMicrotaskScheduled = true;
    queueMicrotask(() => {
      this.messageMicrotaskScheduled = false;
      this.flushMessages();
    });
  }

  private flushMessages(): void {
    const messages = this.pendingMessages;
    if (this.disposed || messages === null) {
      return;
    }
    this.pendingMessages = null;
    this.reconcileMessages(messages);
    if (this.followLatest) {
      this.scrollToLatest();
    }
  }

  private createMessageElement(message: WorkspaceAgentMessage): MessageElement {
    const document = this.element.ownerDocument;
    const root = document.createElement("article");
    root.className = "workspace-agent-message";
    root.dataset.role = message.role;
    const context = document.createElement("div");
    context.className = "workspace-agent-message__context";
    const attachments = document.createElement("div");
    attachments.className = "workspace-agent-message__attachments";
    const body = document.createElement("div");
    body.className = "workspace-agent-message__body markdown-rendered";
    root.append(context, attachments, body);
    return {
      root,
      context,
      attachments,
      body,
      generation: 0,
      role: message.role,
      contextLabel: undefined,
      attachmentKey: "",
      sourcePath: undefined,
      text: "",
      streaming: false
    };
  }

  private handleDrag(event: DragEvent): void {
    if (imageFiles(event.dataTransfer?.files ?? null).length === 0) {
      return;
    }
    event.preventDefault();
    if (event.dataTransfer !== null) {
      event.dataTransfer.dropEffect = "copy";
    }
    this.form.classList.add("is-dragging");
  }

  private addFiles(source: FileList | readonly File[] | null): void {
    const files = imageFiles(source);
    if (files.length === 0) {
      this.attachmentError = "Можно прикреплять изображения.";
      this.renderAttachmentTray();
      return;
    }
    const existing = new Set(this.pendingAttachments.map(({ file }) => fileKey(file)));
    for (const file of files) {
      if (this.pendingAttachments.length >= MAX_ATTACHMENTS) {
        this.attachmentError = `Можно прикрепить до ${String(MAX_ATTACHMENTS)} изображений.`;
        break;
      }
      if (existing.has(fileKey(file))) {
        continue;
      }
      const previewUrl = createPreviewUrl(file);
      this.pendingAttachments.push({ file, previewUrl });
      existing.add(fileKey(file));
    }
    if (this.pendingAttachments.length <= MAX_ATTACHMENTS) {
      this.attachmentError = null;
    }
    this.renderAttachmentTray();
  }

  private renderAttachmentTray(): void {
    const document = this.element.ownerDocument;
    this.attachmentTray.replaceChildren(...this.pendingAttachments.map((item) => {
      const chip = document.createElement("div");
      chip.className = "workspace-agent__attachment";
      if (item.previewUrl !== null) {
        const image = document.createElement("img");
        image.src = item.previewUrl;
        image.alt = "";
        chip.append(image);
      }
      const name = document.createElement("span");
      name.textContent = item.file.name;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "×";
      remove.setAttribute("aria-label", `Убрать ${item.file.name}`);
      remove.addEventListener("click", () => {
        revokePreview(item.previewUrl);
        this.pendingAttachments = this.pendingAttachments.filter(
          (candidate) => candidate !== item
        );
        this.attachmentError = null;
        this.renderAttachmentTray();
      });
      chip.append(name, remove);
      return chip;
    }));
    this.attachmentTray.hidden = this.pendingAttachments.length === 0;
    const stateError = this.state?.error ?? null;
    const error = this.attachmentError ?? stateError;
    this.error.hidden = error === null;
    this.error.textContent = error ?? "";
  }

  private clearAttachments(): void {
    for (const attachment of this.pendingAttachments) {
      revokePreview(attachment.previewUrl);
    }
    this.pendingAttachments = [];
    this.attachmentError = null;
    this.attachmentTray.replaceChildren();
    this.attachmentTray.hidden = true;
  }

  private scrollToLatest(): void {
    this.transcript.scrollTop = this.transcript.scrollHeight;
  }
}

function contextText(state: WorkspaceAgentViewState): string {
  return state.contextLabel === state.contextName
    ? state.contextName
    : `${state.contextName} · ${state.contextLabel}`;
}

function imageFiles(source: FileList | readonly File[] | null): File[] {
  if (source === null) {
    return [];
  }
  return Array.from(source).filter((file) =>
    file.type.startsWith("image/") ||
    /\.(?:avif|bmp|gif|jpe?g|png|svg|webp)$/iu.test(file.name)
  );
}

function fileKey(file: File): string {
  return `${file.name}\u0000${String(file.size)}\u0000${String(file.lastModified)}`;
}

function createPreviewUrl(file: File): string | null {
  try {
    return typeof URL.createObjectURL === "function"
      ? URL.createObjectURL(file)
      : null;
  } catch {
    return null;
  }
}

function revokePreview(url: string | null): void {
  if (url !== null && typeof URL.revokeObjectURL === "function") {
    URL.revokeObjectURL(url);
  }
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return (
    left.length === right.length &&
    left.every((id, index) => id === right[index])
  );
}

function nearBottom(element: HTMLElement): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight < 72;
}

/** Reserves only the measured fixed overlay owned by Obsidian itself. */
function observeStatusBarInset(
  document: Document,
  update: (height: number) => void
): () => void {
  const statusBar = document.querySelector(".status-bar");
  const window = document.defaultView;
  const sync = (): void => {
    const overlaysWindow =
      statusBar !== null &&
      window?.getComputedStyle(statusBar).position === "fixed";
    update(overlaysWindow
      ? Math.max(0, Math.ceil(statusBar.getBoundingClientRect().height))
      : 0);
  };
  sync();
  const ResizeObserverConstructor = window?.ResizeObserver;
  const resizeObserver =
    statusBar !== null && ResizeObserverConstructor !== undefined
      ? new ResizeObserverConstructor(sync)
      : null;
  resizeObserver?.observe(statusBar as Element, { box: "border-box" });

  const MutationObserverConstructor = window?.MutationObserver;
  const mutationObserver =
    statusBar !== null && MutationObserverConstructor !== undefined
      ? new MutationObserverConstructor(sync)
      : null;
  if (statusBar !== null) {
    mutationObserver?.observe(statusBar, {
      attributes: true,
      childList: true,
      subtree: true
    });
  }
  mutationObserver?.observe(document.documentElement, { attributes: true });
  mutationObserver?.observe(document.body, { attributes: true });
  window?.addEventListener("resize", sync);
  return () => {
    resizeObserver?.disconnect();
    mutationObserver?.disconnect();
    window?.removeEventListener("resize", sync);
  };
}
