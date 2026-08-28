import { EventEmitter } from "node:events";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import pluginManifest from "../../manifest.json";

import { describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({ Platform: { isDesktop: true } }));

import {
  CodexAppServerClient,
  resolveCodexCommand
} from "../../src/agent/codex-app-server-client";

import type { ChildProcessWithoutNullStreams } from "node:child_process";

describe("CodexAppServerClient", () => {
  it("finds the user Codex install when a GUI app has a minimal PATH", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "canvas-codex-path-"));
    const home = path.join(root, "home");
    const command = path.join(home, ".local", "bin", "codex");
    await mkdir(path.dirname(command), { recursive: true });
    await writeFile(command, "#!/bin/sh\nexit 0\n");
    await chmod(command, 0o755);
    vi.stubEnv("PATH", "/usr/bin:/bin");
    const homeSpy = vi.spyOn(os, "homedir").mockReturnValue(home);
    try {
      expect(resolveCodexCommand()).toBe(command);
    } finally {
      homeSpy.mockRestore();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("owns the handshake and sends user text separately from application context", async () => {
    const server = new FakeAppServer();
    const client = new CodexAppServerClient({
      spawnProcess: () => server.process,
      requestTimeoutMs: 1_000
    });

    const account = await client.start();
    const thread = await client.startThread({
      cwd: "/vault",
      developerInstructions: "Canvas contract"
    });
    const turn = await client.startTurn({
      threadId: thread.thread.id,
      prompt: "Почему это связано?",
      applicationContext: "<canvas-context>fresh</canvas-context>",
      imagePaths: ["/tmp/canvas-before.png", "/tmp/user-reference.png"]
    });
    const steeredTurnId = await client.steerTurn({
      threadId: thread.thread.id,
      turnId: turn.id,
      prompt: "<canvas-post-load-observation>fresh</canvas-post-load-observation>",
      imagePaths: ["/tmp/canvas-after.png"]
    });
    await client.compactThread(thread.thread.id);

    expect(account).toEqual({
      signedIn: true,
      requiresOpenaiAuth: true,
      accountType: "chatgpt",
      planType: "pro"
    });
    expect(turn.id).toBe("turn-1");
    expect(steeredTurnId).toBe("turn-1");
    expect(server.requests.map((request) => request.method)).toEqual([
      "initialize",
      "account/read",
      "thread/start",
      "turn/start",
      "turn/steer",
      "thread/compact/start"
    ]);
    expect(server.request("initialize").params).toMatchObject({
      clientInfo: { version: pluginManifest.version }
    });
    expect(server.request("thread/start").params).toMatchObject({
      cwd: "/vault",
      sandbox: "read-only",
      developerInstructions: "Canvas contract"
    });
    expect(server.request("turn/start").params).toMatchObject({
      threadId: "thread-1",
      input: [
        {
          type: "text",
          text: "Почему это связано?",
          text_elements: []
        },
        {
          type: "localImage",
          path: "/tmp/canvas-before.png",
          detail: "original"
        },
        {
          type: "localImage",
          path: "/tmp/user-reference.png",
          detail: "original"
        },
        {
          type: "text",
          text: "\n\n<canvas-context>fresh</canvas-context>",
          text_elements: []
        }
      ],
      sandboxPolicy: {
        type: "readOnly",
        networkAccess: false
      }
    });
    expect(server.request("turn/steer").params).toMatchObject({
      threadId: "thread-1",
      expectedTurnId: "turn-1",
      input: [
        {
          type: "text",
          text: "<canvas-post-load-observation>fresh</canvas-post-load-observation>",
          text_elements: []
        },
        {
          type: "localImage",
          path: "/tmp/canvas-after.png",
          detail: "original"
        }
      ]
    });
    expect(server.request("thread/compact/start").params).toEqual({
      threadId: "thread-1"
    });

    client.dispose();
  });

  it("routes app-server approval requests through one product handler", async () => {
    const server = new FakeAppServer();
    const client = new CodexAppServerClient({
      spawnProcess: () => server.process,
      requestTimeoutMs: 1_000
    });
    const handler = vi.fn(() => ({ decision: "accept" } as const));
    client.setServerRequestHandler(handler);
    await client.start();

    server.requestClient(700, "item/fileChange/requestApproval", {
      threadId: "thread-1",
      turnId: "turn-1",
      itemId: "patch-1"
    });
    await server.waitForClientResponse(700);

    expect(handler).toHaveBeenCalledWith({
      id: 700,
      method: "item/fileChange/requestApproval",
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        itemId: "patch-1"
      }
    });
    expect(server.response(700)).toEqual({
      id: 700,
      result: { decision: "accept" }
    });

    client.dispose();
  });

  it("declines writes when no product handler owns the request", async () => {
    const server = new FakeAppServer();
    const client = new CodexAppServerClient({
      spawnProcess: () => server.process,
      requestTimeoutMs: 1_000
    });
    await client.start();

    server.requestClient(701, "item/fileChange/requestApproval", {});
    await server.waitForClientResponse(701);

    expect(server.response(701)).toEqual({
      id: 701,
      result: { decision: "decline" }
    });

    client.dispose();
  });
});

interface ClientMessage {
  readonly id?: number;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: unknown;
}

class FakeAppServer {
  readonly requests: ClientMessage[] = [];
  readonly responses: ClientMessage[] = [];
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly process: ChildProcessWithoutNullStreams;
  private readonly emitter = new EventEmitter();
  private input = "";

  constructor() {
    this.process = {
      stdin: this.stdin,
      stdout: this.stdout,
      stderr: this.stderr,
      once: this.emitter.once.bind(this.emitter),
      kill: () => true
    } as unknown as ChildProcessWithoutNullStreams;
    this.stdin.on("data", (chunk: Buffer) => {
      this.input += chunk.toString("utf8");
      this.drainInput();
    });
  }

  request(method: string): ClientMessage {
    const request = this.requests.find((candidate) => candidate.method === method);
    if (request === undefined) {
      throw new Error(`Missing request ${method}.`);
    }
    return request;
  }

  requestClient(
    id: number,
    method: string,
    params: Record<string, unknown>
  ): void {
    this.write({ id, method, params });
  }

  response(id: number): ClientMessage | undefined {
    return this.responses.find((candidate) => candidate.id === id);
  }

  async waitForClientResponse(id: number): Promise<void> {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (this.response(id) !== undefined) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    throw new Error(`Missing client response ${String(id)}.`);
  }

  private drainInput(): void {
    for (;;) {
      const newline = this.input.indexOf("\n");
      if (newline === -1) {
        return;
      }
      const line = this.input.slice(0, newline);
      this.input = this.input.slice(newline + 1);
      const message = JSON.parse(line) as ClientMessage;
      if (message.method === "initialized") {
        continue;
      }
      if (message.method !== undefined && message.id !== undefined) {
        this.requests.push(message);
        this.answer(message);
      } else if (message.id !== undefined) {
        this.responses.push(message);
      }
    }
  }

  private answer(message: ClientMessage): void {
    if (message.method === "initialize") {
      this.write({ id: message.id, result: { userAgent: "test" } });
    } else if (message.method === "account/read") {
      this.write({
        id: message.id,
        result: {
          account: { type: "chatgpt", planType: "pro" },
          requiresOpenaiAuth: true
        }
      });
    } else if (message.method === "thread/start") {
      this.write({
        id: message.id,
        result: {
          thread: {
            id: "thread-1",
            cwd: "/vault",
            turns: [],
            name: null
          }
        }
      });
    } else if (message.method === "turn/start") {
      this.write({
        id: message.id,
        result: {
          turn: {
            id: "turn-1",
            status: "inProgress",
            items: []
          }
        }
      });
    } else if (message.method === "turn/steer") {
      this.write({
        id: message.id,
        result: { turnId: "turn-1" }
      });
    } else if (message.method === "thread/compact/start") {
      this.write({ id: message.id, result: {} });
    }
  }

  private write(value: unknown): void {
    this.stdout.write(`${JSON.stringify(value)}\n`);
  }
}
