import { describe, expect, it } from "vitest";

import {
  decodeMacRuntimeDescriptor,
  stableMacRuntimePort
} from "../../src/compute/contract";

const publicKey = {
  kty: "EC",
  crv: "P-256",
  x: "public-x",
  y: "public-y"
};

describe("Mac runtime descriptor", () => {
  it("derives one stable private port for a Mac and vault", () => {
    const first = stableMacRuntimePort("mac-id", "Shared Lab");

    expect(first).toBe(stableMacRuntimePort("mac-id", "Shared Lab"));
    expect(first).toBeGreaterThanOrEqual(49_152);
    expect(first).toBeLessThanOrEqual(65_535);
    expect(stableMacRuntimePort("mac-id", "Other Vault")).not.toBe(first);
  });

  it("accepts the local mDNS, Wi-Fi and USB endpoints published by Mac", () => {
    const descriptor = decodeMacRuntimeDescriptor({
      protocol: 2,
      hostId: "mac-id",
      name: "MacBook.local",
      endpoints: [
        "http://MacBook.local:62743/canvas-drawing/compute/offer",
        "http://192.168.1.8:62743/canvas-drawing/compute/offer",
        "http://169.254.132.202:62743/canvas-drawing/compute/offer"
      ],
      publicKey,
      updatedAt: "2026-08-25T02:00:00.000Z"
    });

    expect(descriptor?.hostId).toBe("mac-id");
    expect(descriptor?.endpoints).toHaveLength(3);
  });

  it("keeps signaling inside local addresses and requires a P-256 host key", () => {
    const base = {
      protocol: 2,
      hostId: "mac-id",
      name: "MacBook.local",
      endpoints: [
        "http://MacBook.local:62743/canvas-drawing/compute/offer"
      ],
      publicKey,
      updatedAt: "2026-08-25T02:00:00.000Z"
    };

    expect(decodeMacRuntimeDescriptor({
      ...base,
      endpoints: ["https://compute.example.com/canvas-drawing/compute/offer"]
    })).toBeNull();
    expect(decodeMacRuntimeDescriptor({
      ...base,
      publicKey: { ...publicKey, crv: "P-384" }
    })).toBeNull();
  });
});
