/**
 * Persisted cell trust is authoritative only after it came through the
 * Jupyter provider. Explicit trust is set after the Jupyter Notary call.
 */
export const notebookOutputTrusted = (
  explicitlyTrusted: boolean,
  providerTrustVerified: boolean,
  cellMetadataTrusted: boolean
): boolean =>
  explicitlyTrusted ||
  (providerTrustVerified && cellMetadataTrusted);

/**
 * Live widget views execute comm-backed frontend behavior, so they are never
 * selected from persisted output until Jupyter trust has been verified.
 */
export const trustedWidgetModelId = (
  modelId: string | null,
  trusted: boolean
): string | null => trusted ? modelId : null;
