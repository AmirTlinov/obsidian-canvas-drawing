import type { SecretStorage } from "obsidian";

export interface ComputeIdentity {
  readonly id: string;
  readonly publicKey: JsonWebKey;
  readonly privateKey: JsonWebKey;
  readonly fingerprint: string;
}

interface StoredIdentity {
  readonly id: string;
  readonly publicKey: JsonWebKey;
  readonly privateKey: JsonWebKey;
}

export async function loadComputeIdentity(
  secrets: SecretStorage,
  secretId: string
): Promise<ComputeIdentity> {
  const stored = secrets.getSecret(secretId);
  if (stored !== null) {
    const decoded = decodeStoredIdentity(stored);
    return {
      ...decoded,
      fingerprint: await publicKeyFingerprint(decoded.publicKey)
    };
  }
  const pair = await globalThis.crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"]
  );
  const created: StoredIdentity = {
    id: globalThis.crypto.randomUUID(),
    publicKey: await globalThis.crypto.subtle.exportKey("jwk", pair.publicKey),
    privateKey: await globalThis.crypto.subtle.exportKey("jwk", pair.privateKey)
  };
  secrets.setSecret(secretId, JSON.stringify(created));
  return {
    ...created,
    fingerprint: await publicKeyFingerprint(created.publicKey)
  };
}

export async function signComputePayload(
  identity: ComputeIdentity,
  payload: string
): Promise<string> {
  const key = await globalThis.crypto.subtle.importKey(
    "jwk",
    identity.privateKey,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );
  const signature = await globalThis.crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new TextEncoder().encode(payload)
  );
  return base64Url(new Uint8Array(signature));
}

export async function verifyComputePayload(
  publicKey: JsonWebKey,
  payload: string,
  signature: string
): Promise<boolean> {
  try {
    const key = await globalThis.crypto.subtle.importKey(
      "jwk",
      publicKey,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"]
    );
    return await globalThis.crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      fromBase64Url(signature),
      new TextEncoder().encode(payload)
    );
  } catch {
    return false;
  }
}

export async function publicKeyFingerprint(
  publicKey: JsonWebKey
): Promise<string> {
  const canonical = JSON.stringify({
    crv: publicKey.crv,
    kty: publicKey.kty,
    x: publicKey.x,
    y: publicKey.y
  });
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonical)
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function decodeStoredIdentity(value: string): StoredIdentity {
  const decoded: unknown = JSON.parse(value);
  if (
    !isRecord(decoded) ||
    typeof decoded.id !== "string" ||
    !isRecord(decoded.publicKey) ||
    !isRecord(decoded.privateKey)
  ) {
    throw new Error("Canvas Drawing compute identity is invalid.");
  }
  return {
    id: decoded.id,
    publicKey: decoded.publicKey,
    privateKey: decoded.privateKey
  };
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "");
}

function fromBase64Url(value: string): ArrayBuffer {
  const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes.buffer;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
