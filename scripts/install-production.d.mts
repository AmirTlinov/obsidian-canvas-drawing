export interface InstallProductionOptions {
  readonly root?: string;
  readonly vault: string;
  readonly confirm?: boolean;
  readonly isObsidianRunning?: () => boolean;
}

export interface InstallProductionResult {
  readonly vault: string;
  readonly installed: string;
  readonly backup: string | null;
  readonly enabled: true;
  readonly release: {
    readonly archive: string;
    readonly sha256: string;
    readonly version: string;
  };
  readonly settingsPreserved: boolean;
  readonly reloadRequired: true;
}

export function installProduction(
  options: InstallProductionOptions
): Promise<InstallProductionResult>;
