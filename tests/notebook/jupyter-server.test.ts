import { describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({ Platform: { isDesktop: true } }));

import {
  JupyterServerCoordinator,
  JupyterServerError,
  parseJupyterServerList
} from "../../src/notebook/jupyter-server";

import type {
  CommandResult,
  JupyterProcessPort,
  SpawnedProcess
} from "../../src/notebook/jupyter-server";

const VAULT = "/Users/research/Vault";

function listedServer(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    base_url: "/",
    hostname: "127.0.0.1",
    password: false,
    pid: 42,
    port: 8888,
    root_dir: VAULT,
    secure: false,
    token: "external-token",
    url: "http://127.0.0.1:8888/",
    ...overrides
  };
}

class FakeProcessPort implements JupyterProcessPort {
  readonly run = vi.fn<
    (
      command: string,
      args: readonly string[],
      options: { readonly cwd: string }
    ) => Promise<CommandResult>
  >();
  readonly spawn = vi.fn<
    (
      command: string,
      args: readonly string[],
      options: { readonly cwd: string }
    ) => SpawnedProcess
  >();
}

describe("Jupyter server discovery", () => {
  it("parses current array output without leaking query tokens into baseUrl", () => {
    const servers = parseJupyterServerList(
      JSON.stringify([
        listedServer({
          token: undefined,
          url: "http://localhost:9999/prefix/?token=query-secret"
        })
      ])
    );

    expect(servers).toHaveLength(1);
    expect(servers[0]).toMatchObject({
      baseUrl: "http://localhost:9999/prefix/",
      rootDir: VAULT,
      token: "query-secret"
    });
  });

  it("tolerates warnings before the JSON payload", () => {
    const servers = parseJupyterServerList(
      `warning from extension\n${JSON.stringify([listedServer()])}`
    );
    expect(servers).toHaveLength(1);
  });

  it("prefers the closest reachable loopback root covering the vault", async () => {
    const process = new FakeProcessPort();
    process.run.mockResolvedValue({
      stdout: JSON.stringify([
        listedServer({
          pid: 1,
          root_dir: "/Users/research",
          url: "http://127.0.0.1:8000/"
        }),
        listedServer({
          pid: 2,
          root_dir: VAULT,
          token: "preferred",
          url: "http://localhost:8001/"
        }),
        listedServer({
          pid: 3,
          hostname: "example.test",
          root_dir: VAULT,
          url: "https://example.test/"
        })
      ]),
      stderr: "",
      exitCode: 0
    });
    const probe = {
      isReady: vi.fn(() => Promise.resolve(true))
    };
    const coordinator = new JupyterServerCoordinator({
      vaultRoot: VAULT,
      process,
      probe
    });

    const connection = await coordinator.ensureServer();

    expect(connection.identity).toEqual({
      baseUrl: "http://localhost:8001/",
      rootDir: VAULT,
      pid: 2,
      ownership: "external"
    });
    expect(connection.authorizationToken()).toBe("preferred");
    expect(process.spawn).not.toHaveBeenCalled();
    expect(JSON.stringify(connection)).not.toContain("preferred");
  });
});

describe("managed Jupyter server lifecycle", () => {
  it("starts one loopback server and only stops the process it owns", async () => {
    const process = new FakeProcessPort();
    let token = "";
    const stopped = vi.fn(() => Promise.resolve());
    const neverExits = new Promise<never>(() => undefined);
    process.spawn.mockImplementation((
      _command: string,
      _args: readonly string[],
      options: Parameters<JupyterProcessPort["spawn"]>[2]
    ) => {
      token = options.environment?.JUPYTER_TOKEN ?? "";
      return {
        pid: 9001,
        exited: neverExits,
        stop: stopped
      };
    });
    process.run
      .mockResolvedValueOnce({ stdout: "[]", stderr: "", exitCode: 0 })
      .mockImplementation(() => Promise.resolve({
        stdout: JSON.stringify([
          listedServer({
            pid: 9001,
            token,
            root_dir: VAULT,
            port: 54321,
            url: "http://127.0.0.1:54321/"
          })
        ]),
        stderr: "",
        exitCode: 0
    }));
    const secrets = {
      setSecret: vi.fn()
    };
    const coordinator = new JupyterServerCoordinator({
      vaultRoot: VAULT,
      process,
      probe: { isReady: () => Promise.resolve(true) },
      randomToken: () => "0123456789abcdef-managed-token",
      secretStore: secrets,
      sleep: () => Promise.resolve(),
      startupTimeoutMs: 100
    });

    const [first, second] = await Promise.all([
      coordinator.ensureServer(),
      coordinator.ensureServer()
    ]);

    expect(first).toBe(second);
    expect(first.identity.ownership).toBe("owned");
    expect(first.authorizationToken()).toBe("0123456789abcdef-managed-token");
    expect(process.spawn).toHaveBeenCalledOnce();
    expect(process.spawn.mock.calls[0]?.[1]).toEqual(
      expect.arrayContaining([
        "--no-browser",
        "--ServerApp.ip=127.0.0.1",
        "--ServerApp.port=0",
        `--ServerApp.root_dir=${VAULT}`,
        "--ServerApp.terminals_enabled=False",
        "--ServerApp.allow_remote_access=False",
        "--ServerApp.allow_origin=app://obsidian.md"
      ])
    );
    expect(process.spawn.mock.calls[0]?.[1].join(" ")).not.toContain(
      "managed-token"
    );
    expect(process.spawn.mock.calls[0]?.[2]).toMatchObject({
      environment: {
        JUPYTER_TOKEN: "0123456789abcdef-managed-token"
      }
    });
    expect(secrets.setSecret).toHaveBeenCalledWith(
      "canvas-drawing-jupyter-token",
      "0123456789abcdef-managed-token"
    );

    await coordinator.dispose();
    await coordinator.dispose();
    expect(stopped).toHaveBeenCalledOnce();
  });

  it("never terminates an external server", async () => {
    const process = new FakeProcessPort();
    process.run.mockResolvedValue({
      stdout: JSON.stringify([listedServer()]),
      stderr: "",
      exitCode: 0
    });
    const coordinator = new JupyterServerCoordinator({
      vaultRoot: VAULT,
      process,
      probe: { isReady: () => Promise.resolve(true) }
    });

    await coordinator.ensureServer();
    await coordinator.dispose();

    expect(process.spawn).not.toHaveBeenCalled();
  });

  it("reports an unavailable jupyter executable as a prerequisite", async () => {
    const process = new FakeProcessPort();
    process.run.mockRejectedValue(
      Object.assign(new Error("spawn jupyter ENOENT"), {
        code: "ENOENT"
      })
    );
    const coordinator = new JupyterServerCoordinator({
      vaultRoot: VAULT,
      process,
      probe: { isReady: () => Promise.resolve(true) }
    });

    await expect(
      coordinator.ensureServer()
    ).rejects.toBeInstanceOf(JupyterServerError);
    await expect(coordinator.ensureServer()).rejects.toMatchObject({
      code: "jupyter_unavailable"
    });
    await expect(coordinator.ensureServer()).rejects.toThrow(
      "`jupyter` command is unavailable"
    );
  });
});
