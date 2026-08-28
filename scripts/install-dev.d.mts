export interface InstallDevelopmentOptions {
  readonly root?: string;
  readonly vault?: string;
  readonly advancedCanvasSource?: string;
}

export interface InstallDevelopmentResult {
  readonly vault: string;
  readonly pluginLink: string;
  readonly advancedCanvas: string;
  readonly enabled: readonly string[];
  readonly createdFixtures: readonly string[];
}

export function installDevelopment(
  options?: InstallDevelopmentOptions
): Promise<InstallDevelopmentResult>;
