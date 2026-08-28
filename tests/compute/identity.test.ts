import { webcrypto } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  loadComputeIdentity,
  signComputePayload,
  verifyComputePayload
} from "../../src/compute/identity";

import type { SecretStorage } from "obsidian";

class MemorySecrets {
  readonly values = new Map<string, string>();
  setSecret(id: string, value: string): void { this.values.set(id, value); }
  getSecret(id: string): string | null { return this.values.get(id) ?? null; }
  listSecrets(): string[] { return [...this.values.keys()]; }
}

describe("compute identity", () => {
  it("persists one device key and verifies its signed handshake", async () => {
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      value: webcrypto
    });
    const secrets = new MemorySecrets();
    const first = await loadComputeIdentity(
      secrets as unknown as SecretStorage,
      "canvas-drawing-test-identity"
    );
    const second = await loadComputeIdentity(
      secrets as unknown as SecretStorage,
      "canvas-drawing-test-identity"
    );
    const payload = JSON.stringify({ host: "mac", offer: "sdp" });
    const signature = await signComputePayload(first, payload);

    expect(second.id).toBe(first.id);
    expect(second.fingerprint).toBe(first.fingerprint);
    await expect(
      verifyComputePayload(second.publicKey, payload, signature)
    ).resolves.toBe(true);
    await expect(
      verifyComputePayload(second.publicKey, `${payload}!`, signature)
    ).resolves.toBe(false);
  });
});
