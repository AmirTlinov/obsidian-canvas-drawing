export const COMPUTE_PROTOCOL_VERSION = 2 as const;

const PRIVATE_PORT_START = 49_152;
const PRIVATE_PORT_COUNT = 16_384;

/** Stable local port lets an iPad reconnect while cloud settings catch up. */
export function stableMacRuntimePort(hostId: string, vaultName: string): number {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(`${hostId}\0${vaultName}`)) {
    hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  }
  return PRIVATE_PORT_START + (hash % PRIVATE_PORT_COUNT);
}

export function stableMacRuntimePorts(
  hostId: string,
  vaultName: string,
  count = 32
): readonly number[] {
  const preferred = stableMacRuntimePort(hostId, vaultName);
  return Array.from(
    { length: count },
    (_value, offset) =>
      PRIVATE_PORT_START +
      ((preferred - PRIVATE_PORT_START + offset) % PRIVATE_PORT_COUNT)
  );
}

export interface MacRuntimeDescriptor {
  readonly protocol: typeof COMPUTE_PROTOCOL_VERSION;
  readonly hostId: string;
  readonly name: string;
  readonly endpoints: readonly string[];
  readonly publicKey: JsonWebKey;
  readonly updatedAt: string;
}

export interface ComputeRuntimeInfo {
  readonly protocol: typeof COMPUTE_PROTOCOL_VERSION;
  readonly hostId: string;
  readonly workspaceRoot: string;
  readonly codexAvailable: boolean;
  readonly jupyterAvailable: boolean;
}

export interface ComputeOfferRequest {
  readonly protocol: typeof COMPUTE_PROTOCOL_VERSION;
  readonly hostId: string;
  readonly deviceId: string;
  readonly deviceName: string;
  readonly devicePublicKey: JsonWebKey;
  readonly nonce: string;
  readonly offer: RTCSessionDescriptionInit;
  readonly signature: string;
}

export interface ComputeOfferResponse {
  readonly protocol: typeof COMPUTE_PROTOCOL_VERSION;
  readonly hostId: string;
  readonly deviceId: string;
  readonly nonce: string;
  readonly answer: RTCSessionDescriptionInit;
  readonly signature: string;
}

export function decodeMacRuntimeDescriptor(
  value: unknown
): MacRuntimeDescriptor | null {
  if (!isRecord(value)) {
    return null;
  }
  const publicKey = value.publicKey;
  if (
    value.protocol !== COMPUTE_PROTOCOL_VERSION ||
    !boundedString(value.hostId, 128) ||
    !boundedString(value.name, 256) ||
    !Array.isArray(value.endpoints) ||
    value.endpoints.length === 0 ||
    value.endpoints.length > 16 ||
    !value.endpoints.every(isLocalSignalingEndpoint) ||
    !isP256PublicKey(publicKey) ||
    typeof value.updatedAt !== "string" ||
    !Number.isFinite(Date.parse(value.updatedAt))
  ) {
    return null;
  }
  return {
    protocol: COMPUTE_PROTOCOL_VERSION,
    hostId: value.hostId,
    name: value.name,
    endpoints: [...new Set(value.endpoints)],
    publicKey,
    updatedAt: value.updatedAt
  };
}

export function offerSignaturePayload(
  request: Omit<ComputeOfferRequest, "signature">
): string {
  return JSON.stringify([
    request.protocol,
    request.hostId,
    request.deviceId,
    request.deviceName,
    request.devicePublicKey,
    request.nonce,
    request.offer
  ]);
}

export function answerSignaturePayload(
  response: Omit<ComputeOfferResponse, "signature">,
  offer: RTCSessionDescriptionInit
): string {
  return JSON.stringify([
    response.protocol,
    response.hostId,
    response.deviceId,
    response.nonce,
    offer,
    response.answer
  ]);
}

function isLocalSignalingEndpoint(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  try {
    const url = new URL(value);
    return url.protocol === "http:" &&
      url.pathname === "/canvas-drawing/compute/offer" &&
      url.username === "" &&
      url.password === "" &&
      localHostname(url.hostname);
  } catch {
    return false;
  }
}

function localHostname(value: string): boolean {
  const hostname = value.toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".local")) {
    return true;
  }
  const parts = hostname.split(".").map(Number);
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return false;
  }
  return parts[0] === 10 ||
    parts[0] === 127 ||
    (parts[0] === 169 && parts[1] === 254) ||
    (parts[0] === 192 && parts[1] === 168) ||
    (parts[0] === 172 && (parts[1] ?? 0) >= 16 && (parts[1] ?? 0) <= 31);
}

function isP256PublicKey(value: unknown): value is JsonWebKey {
  return isRecord(value) &&
    value.kty === "EC" &&
    value.crv === "P-256" &&
    boundedString(value.x, 128) &&
    boundedString(value.y, 128);
}

function boundedString(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= maximum;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
