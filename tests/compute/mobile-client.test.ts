import { describe, expect, it, vi } from "vitest";

import {
  resolveMobileRuntimeDescriptor
} from "../../src/compute/mobile-client";

import type { SecretStorage } from "obsidian";
import type { MacRuntimeDescriptor } from "../../src/compute/contract";

vi.mock("obsidian", () => ({ requestUrl: vi.fn() }));

const DESCRIPTOR: MacRuntimeDescriptor = {
  protocol: 2,
  hostId: "mac-host",
  name: "Mac.local",
  endpoints: ["http://Mac.local:54321/canvas-drawing/compute/offer"],
  publicKey: {
    kty: "EC",
    crv: "P-256",
    x: "x-coordinate",
    y: "y-coordinate"
  },
  updatedAt: "2026-08-25T21:00:00.000Z"
};

class MemorySecrets {
  readonly values = new Map<string, string>();

  getSecret(id: string): string | null {
    return this.values.get(id) ?? null;
  }

  setSecret(id: string, value: string): void {
    this.values.set(id, value);
  }
}

describe("Mobile compute descriptor cache", () => {
  it("keeps the last valid Mac descriptor across settings races", () => {
    const secrets = new MemorySecrets();

    expect(resolveMobileRuntimeDescriptor(
      secrets as unknown as SecretStorage,
      DESCRIPTOR
    )).toEqual(DESCRIPTOR);
    expect(resolveMobileRuntimeDescriptor(
      secrets as unknown as SecretStorage,
      null
    )).toEqual(DESCRIPTOR);
  });

  it("ignores malformed cached data", () => {
    const secrets = new MemorySecrets();
    secrets.values.set("canvas-drawing-runtime-host", "{broken");

    expect(resolveMobileRuntimeDescriptor(
      secrets as unknown as SecretStorage,
      null
    )).toBeNull();
  });
});
