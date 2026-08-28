import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

import {
  WorkspaceAgentSurface
} from "../../src/agent/workspace-agent-surface";

import type { WorkspaceAgentViewState } from "../../src/agent/workspace-agent-feature";

describe("WorkspaceAgentSurface", () => {
  it("shows one quiet native chat whose context follows the active note", async () => {
    const dom = new JSDOM("<!doctype html><body><main></main></body>");
    const parent = dom.window.document.querySelector("main") as HTMLElement;
    const submit = vi.fn();
    const selectChat = vi.fn();
    const newChat = vi.fn();
    const renderMarkdown = vi.fn((source: string, target: HTMLElement) => {
      target.textContent = `rendered:${source}`;
    });
    const surface = new WorkspaceAgentSurface({
      parent,
      submit,
      stop: vi.fn(),
      signIn: vi.fn(),
      newChat,
      selectChat,
      renderMarkdown
    });
    surface.update(state({
      messages: [
        message("user-1", "user", "Почему это связано?", {
          contextLabel: "заряд проходит через мембрану"
        }),
        message("agent-1", "agent", "Потому что меняется потенциал.")
      ]
    }));
    await Promise.resolve();

    expect(parent.querySelector(".workspace-agent__context")?.textContent).toBe(
      "Neuron · заряд проходит через мембрану"
    );
    expect(parent.querySelectorAll(".workspace-agent-message")).toHaveLength(2);
    expect(renderMarkdown).toHaveBeenCalledWith(
      "Потому что меняется потенциал.",
      expect.anything(),
      "Notes/Neuron.md"
    );

    const select = parent.querySelector("select") as HTMLSelectElement;
    select.value = "chat-2";
    select.dispatchEvent(new dom.window.Event("change"));
    expect(selectChat).toHaveBeenCalledWith("chat-2");
    (parent.querySelector(".workspace-agent__new-chat") as HTMLButtonElement).click();
    expect(newChat).toHaveBeenCalledOnce();

    const input = parent.querySelector("textarea") as HTMLTextAreaElement;
    input.value = "Покажи механизм";
    input.dispatchEvent(new dom.window.KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true
    }));
    expect(submit).toHaveBeenCalledWith("Покажи механизм", []);

    surface.dispose();
  });

  it("accepts dropped images as removable native attachments", () => {
    const dom = new JSDOM("<!doctype html><body><main></main></body>");
    const parent = dom.window.document.querySelector("main") as HTMLElement;
    const submit = vi.fn();
    const surface = new WorkspaceAgentSurface({
      parent,
      submit,
      stop: vi.fn(),
      signIn: vi.fn(),
      newChat: vi.fn(),
      selectChat: vi.fn(),
      renderMarkdown: vi.fn()
    });
    surface.update(state());
    const form = parent.querySelector("form") as HTMLFormElement;
    const image = new dom.window.File(["pixels"], "neuron.png", {
      type: "image/png"
    });
    const drop = new dom.window.Event("drop", {
      bubbles: true,
      cancelable: true
    });
    Object.defineProperty(drop, "dataTransfer", {
      value: { files: [image], dropEffect: "none" }
    });
    form.dispatchEvent(drop);

    expect(parent.querySelector(".workspace-agent__attachment span")?.textContent).toBe(
      "neuron.png"
    );
    const input = parent.querySelector("textarea") as HTMLTextAreaElement;
    input.value = "Объясни картинку";
    form.dispatchEvent(new dom.window.Event("submit", {
      bubbles: true,
      cancelable: true
    }));
    expect(submit).toHaveBeenCalledWith("Объясни картинку", [image]);
    expect(parent.querySelectorAll(".workspace-agent__attachment")).toHaveLength(0);

    surface.dispose();
  });

  it("renders compact and clear results as plain chat status", () => {
    const dom = new JSDOM("<!doctype html><body><main></main></body>");
    const parent = dom.window.document.querySelector("main") as HTMLElement;
    const stop = vi.fn();
    const surface = new WorkspaceAgentSurface({
      parent,
      submit: vi.fn(),
      stop,
      signIn: vi.fn(),
      newChat: vi.fn(),
      selectChat: vi.fn(),
      renderMarkdown: vi.fn()
    });
    surface.update(state({
      running: true,
      activity: "Размещаю",
      notice: "Контекст сжат. Разговор продолжается."
    }));

    expect(parent.querySelector(".workspace-agent__notice")?.textContent).toBe(
      "Контекст сжат. Разговор продолжается."
    );
    const stopButton = [...parent.querySelectorAll("button")].find(
      (button) => button.textContent === "■"
    );
    stopButton?.click();
    expect(stop).toHaveBeenCalledOnce();

    surface.dispose();
  });

  it("keeps 200 old message nodes still while 100 deltas share one frame", async () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const dom = new JSDOM("<!doctype html><body><main></main></body>");
    const parent = dom.window.document.querySelector("main") as HTMLElement;
    const renderMarkdown = vi.fn((source: string, target: HTMLElement) => {
      target.textContent = `rendered:${source}`;
    });
    const surface = new WorkspaceAgentSurface({
      parent,
      submit: vi.fn(),
      stop: vi.fn(),
      signIn: vi.fn(),
      newChat: vi.fn(),
      selectChat: vi.fn(),
      renderMarkdown
    });
    const history = Array.from({ length: 200 }, (_, index) =>
      message(`user-${String(index)}`, "user", `Сообщение ${String(index)}`)
    );

    surface.update(state({ messages: history }));
    expect(frames).toHaveLength(1);
    frames.shift()?.(0);
    const transcript = parent.querySelector(
      ".workspace-agent__transcript"
    ) as HTMLElement;
    const oldRoots = [
      ...transcript.querySelectorAll<HTMLElement>(".workspace-agent-message")
    ];
    const insertBefore = vi.spyOn(transcript, "insertBefore");

    let latest = "";
    for (let index = 0; index < 100; index += 1) {
      latest += String(index % 10);
      surface.update(state({
        running: true,
        messages: [
          ...history,
          message("agent-stream", "agent", latest, { streaming: true })
        ]
      }));
    }

    expect(frames).toHaveLength(1);
    frames.shift()?.(16);
    const afterDeltaRoots = [
      ...transcript.querySelectorAll<HTMLElement>(".workspace-agent-message")
    ];
    expect(afterDeltaRoots.slice(0, 200)).toEqual(oldRoots);
    expect(insertBefore).toHaveBeenCalledTimes(1);
    expect(renderMarkdown).not.toHaveBeenCalled();

    surface.update(state({
      messages: [
        ...history,
        message("agent-stream", "agent", latest)
      ]
    }));
    frames.shift()?.(32);
    await Promise.resolve();
    expect(renderMarkdown).toHaveBeenCalledTimes(1);
    expect(
      [...transcript.querySelectorAll(".workspace-agent-message")].slice(0, 200)
    ).toEqual(oldRoots);

    surface.dispose();
    vi.unstubAllGlobals();
  });

  it("ends above the measured fixed Obsidian status bar", async () => {
    const dom = new JSDOM(
      '<!doctype html><body><main></main><div class="status-bar"></div></body>'
    );
    const statusBar = dom.window.document.querySelector(".status-bar") as HTMLElement;
    const parent = dom.window.document.querySelector("main") as HTMLElement;
    statusBar.style.position = "fixed";
    let height = 27;
    statusBar.getBoundingClientRect = () => ({
      x: 0,
      y: 0,
      width: 160,
      height,
      top: 0,
      right: 160,
      bottom: height,
      left: 0,
      toJSON: () => ({})
    });
    const surface = new WorkspaceAgentSurface({
      parent,
      submit: vi.fn(),
      stop: vi.fn(),
      signIn: vi.fn(),
      newChat: vi.fn(),
      selectChat: vi.fn(),
      renderMarkdown: vi.fn()
    });

    expect(surface.element.style.getPropertyValue(
      "--workspace-agent-status-bar-height"
    )).toBe("27px");
    height = 39;
    statusBar.dataset.height = "39";
    await Promise.resolve();
    expect(surface.element.style.getPropertyValue(
      "--workspace-agent-status-bar-height"
    )).toBe("39px");

    surface.dispose();
  });
});

function message(
  id: string,
  role: "user" | "agent",
  text: string,
  patch: Partial<WorkspaceAgentViewState["messages"][number]> = {}
): WorkspaceAgentViewState["messages"][number] {
  return {
    id,
    role,
    text,
    contextLabel: null,
    sourcePath: "Notes/Neuron.md",
    attachmentNames: [],
    streaming: false,
    ...patch
  };
}

function state(
  patch: Partial<WorkspaceAgentViewState> = {}
): WorkspaceAgentViewState {
  return {
    contextKind: "markdown",
    contextPath: "Notes/Neuron.md",
    contextName: "Neuron",
    contextLabel: "заряд проходит через мембрану",
    chats: [
      { id: "chat-1", title: "Механизм", active: true, running: false },
      { id: "chat-2", title: "Граф", active: false, running: false }
    ],
    activeChatId: "chat-1",
    connection: "ready",
    signedIn: true,
    signingIn: false,
    loadingConversation: false,
    running: false,
    activity: null,
    messages: [],
    receipt: null,
    notice: null,
    error: null,
    ...patch
  };
}
