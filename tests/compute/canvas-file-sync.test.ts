import { describe, expect, it, vi } from "vitest";

import {
  CanvasFileSynchronizer,
  canvasContentRevision,
  decodeCanvasFileVersion
} from "../../src/compute/canvas-file-sync";

import type { App, EventRef } from "obsidian";
import type {
  CanvasFileApplyResult,
  CanvasFileVersion
} from "../../src/compute/canvas-file-sync";

function canvas(label: string): string {
  return JSON.stringify({
    nodes: [],
    edges: [],
    metadata: { label }
  });
}

function version(
  path: string,
  baseContent: string,
  content: string
): CanvasFileVersion {
  return {
    path,
    baseRevision: canvasContentRevision(baseContent),
    revision: canvasContentRevision(content),
    content
  };
}

function receivingApp(initialContent: string): {
  readonly app: App;
  read(): string;
  write(content: string): void;
} {
  let content = initialContent;
  const file = { path: "Board.canvas", extension: "canvas" };
  const modifyListeners = new Set<(file: unknown) => void>();
  const refs = new Map<EventRef, () => void>();
  const emitModify = (): void => {
    for (const listener of modifyListeners) {
      listener(file);
    }
  };
  return {
    app: {
      workspace: {
        getActiveFile: () => file,
        on: (event: string) => ({ event }) as unknown as EventRef,
        offref: () => undefined
      },
      vault: {
        read: () => Promise.resolve(content),
        cachedRead: () => Promise.resolve(content),
        getFileByPath: (path: string) => path === file.path ? file : null,
        process: (
          _file: unknown,
          transform: (current: string) => string
        ) => {
          content = transform(content);
          emitModify();
          return Promise.resolve(content);
        },
        on: (event: string, listener: (file: unknown) => void) => {
          const ref = { event, listener } as unknown as EventRef;
          if (event === "modify") {
            modifyListeners.add(listener);
            refs.set(ref, () => modifyListeners.delete(listener));
          } else {
            refs.set(ref, () => undefined);
          }
          return ref;
        },
        offref: (ref: EventRef) => {
          refs.get(ref)?.();
          refs.delete(ref);
        }
      }
    } as unknown as App,
    read: () => content,
    write: (next) => {
      content = next;
      emitModify();
    }
  };
}

function synchronizer(
  app: App,
  send: (version: CanvasFileVersion) => Promise<CanvasFileApplyResult>
): CanvasFileSynchronizer {
  return new CanvasFileSynchronizer({
    app,
    send,
    onError: () => undefined
  });
}

describe("Canvas file fast sync", () => {
  it("treats JSON formatting and object key order as the same Canvas version", async () => {
    const compact = JSON.stringify({
      nodes: [],
      edges: [],
      metadata: { label: "same", nested: { b: 2, a: 1 } }
    });
    const reformatted = JSON.stringify({
      metadata: { nested: { a: 1, b: 2 }, label: "same" },
      edges: [],
      nodes: []
    }, null, 2);
    const changed = canvas("changed");
    const receiver = receivingApp(reformatted);
    const sync = synchronizer(receiver.app, () =>
      Promise.reject(new Error("Unexpected echo."))
    );
    await sync.start();

    expect(canvasContentRevision(compact)).toBe(
      canvasContentRevision(reformatted)
    );
    await expect(sync.receive(
      version("Board.canvas", compact, changed)
    )).resolves.toEqual({
      status: "applied",
      revision: canvasContentRevision(changed)
    });
    expect(receiver.read()).toBe(changed);
    sync.dispose();
  });

  it("atomically applies the iPad version when Mac still has its base", async () => {
    const before = canvas("before");
    const after = canvas("after");
    const receiver = receivingApp(before);
    const sync = synchronizer(receiver.app, () =>
      Promise.reject(new Error("Unexpected echo."))
    );
    await sync.start();

    const result = await sync.receive(
      version("Board.canvas", before, after)
    );

    expect(result).toEqual({
      status: "applied",
      revision: canvasContentRevision(after)
    });
    expect(receiver.read()).toBe(after);
    sync.dispose();
  });

  it("acknowledges a repeated delivery without writing a second version", async () => {
    const before = canvas("before");
    const after = canvas("after");
    const receiver = receivingApp(after);
    const sync = synchronizer(receiver.app, () =>
      Promise.reject(new Error("Unexpected echo."))
    );
    await sync.start();

    const result = await sync.receive(
      version("Board.canvas", before, after)
    );

    expect(result).toEqual({
      status: "already-applied",
      revision: canvasContentRevision(after)
    });
    expect(receiver.read()).toBe(after);
    sync.dispose();
  });

  it("preserves a newer Mac version when the shared base has diverged", async () => {
    const base = canvas("base");
    const ipad = canvas("ipad");
    const mac = canvas("mac");
    const receiver = receivingApp(mac);
    const sync = synchronizer(receiver.app, () =>
      Promise.reject(new Error("Unexpected echo."))
    );
    await sync.start();

    const result = await sync.receive(
      version("Board.canvas", base, ipad)
    );

    expect(result).toEqual({
      status: "conflict",
      revision: canvasContentRevision(mac)
    });
    expect(receiver.read()).toBe(mac);
    sync.dispose();
  });

  it("publishes a saved Canvas with its previous revision as the base", async () => {
    const before = canvas("before");
    const after = canvas("after");
    const file = { path: "Board.canvas", extension: "canvas" };
    let content = before;
    const listeners = new Map<string, (...values: unknown[]) => void>();
    let finishSeed: (content: string) => void = () => undefined;
    const cachedSeed = new Promise<string>((resolve) => {
      finishSeed = resolve;
    });
    let receiveVersion: (value: CanvasFileVersion) => void = () => undefined;
    const sent = new Promise<CanvasFileVersion>((resolve) => {
      receiveVersion = resolve;
    });
    const app = {
      workspace: {
        getActiveFile: () => file,
        on: (event: string) => ({ event }) as unknown as EventRef,
        offref: () => undefined
      },
      vault: {
        read: () => Promise.resolve(content),
        cachedRead: () => cachedSeed,
        on: (event: string, listener: (...values: unknown[]) => void) => {
          listeners.set(event, listener);
          return { event } as unknown as EventRef;
        },
        offref: () => undefined
      }
    } as unknown as App;
    const publisher = new CanvasFileSynchronizer({
      app,
      send: (outbound) => {
        receiveVersion(outbound);
        return Promise.resolve({
          status: "applied",
          revision: outbound.revision
        });
      },
      onError: () => undefined
    });
    const ready = publisher.start();
    content = after;
    listeners.get("modify")?.(file);
    finishSeed(before);
    await ready;
    const outbound = await sent;

    expect(outbound).toEqual(version("Board.canvas", before, after));
    publisher.dispose();
  });

  it("moves later saves in both directions without echoing remote writes", async () => {
    const initial = canvas("initial");
    const mac = receivingApp(initial);
    const ipad = receivingApp(initial);
    const errors: unknown[] = [];
    const peers = {} as {
      mac: CanvasFileSynchronizer;
      ipad: CanvasFileSynchronizer;
    };
    const macSync = new CanvasFileSynchronizer({
      app: mac.app,
      send: (outbound) => peers.ipad.receive(outbound),
      onError: (_message, error) => errors.push(error)
    });
    const ipadSync = new CanvasFileSynchronizer({
      app: ipad.app,
      send: (outbound) => peers.mac.receive(outbound),
      onError: (_message, error) => errors.push(error)
    });
    peers.mac = macSync;
    peers.ipad = ipadSync;
    await Promise.all([macSync.start(), ipadSync.start()]);

    const movedOnMac = canvas("moved-on-mac");
    mac.write(movedOnMac);
    await vi.waitFor(() => expect(ipad.read()).toBe(movedOnMac));

    const drawnOnIpad = canvas("drawn-on-ipad");
    ipad.write(drawnOnIpad);
    await vi.waitFor(() => expect(mac.read()).toBe(drawnOnIpad));

    expect(errors).toEqual([]);
    macSync.dispose();
    ipadSync.dispose();
  });

  it("rejects traversal, tampered content and malformed Canvas JSON", () => {
    const valid = version("Board.canvas", canvas("base"), canvas("after"));

    expect(() => decodeCanvasFileVersion({
      ...valid,
      path: "../Board.canvas"
    })).toThrow("outside the vault contract");
    expect(() => decodeCanvasFileVersion({
      ...valid,
      content: canvas("tampered")
    })).toThrow("does not match its revision");
    const malformed = "{broken";
    expect(() => decodeCanvasFileVersion({
      ...valid,
      revision: canvasContentRevision(malformed),
      content: malformed
    })).toThrow("not valid JSON");
  });
});
