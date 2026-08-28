export interface ProjectEnvironmentIdentity {
  readonly projectRoot: string;
  readonly pyprojectPath: string;
  readonly lockPath: string;
  readonly pythonPath: string;
  readonly kernelName: string;
  readonly kernelDisplayName: string;
  readonly lockHash: string;
}

export interface ProjectEnvironmentStatus {
  readonly projectRoot: string;
  readonly pyprojectPath: string;
  readonly lockPath: string;
  readonly pythonPath: string;
  readonly kernelName: string;
  readonly kernelDisplayName: string;
  readonly ready: boolean;
  readonly lockHash?: string;
}

export class ProjectEnvironmentError extends Error {
  constructor(
    readonly code:
      | "invalid_notebook_path"
      | "invalid_project"
      | "environment_missing"
      | "kernel_registration_failed",
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = "ProjectEnvironmentError";
  }
}
