import { Platform } from "obsidian";

declare const require: NodeJS.Require;

const nodeModules = Platform.isDesktop
  ? {
      os: require("node:os") as typeof import("node:os"),
      path: require("node:path") as typeof import("node:path")
    }
  : null;
if (nodeModules === null) {
  throw new Error("Research commands are available on desktop only.");
}
const { os, path } = nodeModules;

export interface ResearchCommandEnvironmentOptions {
  readonly inheritedEnvironment?: Readonly<NodeJS.ProcessEnv>;
  readonly overrides?: Readonly<Record<string, string>>;
  readonly homeDirectory?: string;
  readonly platform?: NodeJS.Platform;
}

/**
 * Reconstructs the executable search path that a desktop application does not
 * inherit from the user's shell. Notebook commands still receive the complete
 * Obsidian environment; only conventional user-local and package-manager
 * executable directories are prepended when resolving research tools.
 */
export function createResearchCommandEnvironment(
  options: ResearchCommandEnvironmentOptions = {}
): NodeJS.ProcessEnv {
  const inheritedEnvironment = options.inheritedEnvironment ?? process.env;
  const overrides = options.overrides ?? {};
  const platform = options.platform ?? process.platform;
  const homeDirectory = options.homeDirectory ?? os.homedir();
  const pathImplementation = platform === "win32" ? path.win32 : path.posix;
  const environment = Object.fromEntries(
    Object.entries({ ...inheritedEnvironment, ...overrides }).filter(
      ([key]) => !isExecutablePathKey(key)
    )
  ) as NodeJS.ProcessEnv;
  const pathEntry =
    findExecutablePathEntry(overrides) ??
    findExecutablePathEntry(inheritedEnvironment);
  const pathKey = pathEntry?.[0] ?? (platform === "win32" ? "Path" : "PATH");
  const inheritedPath = pathEntry?.[1] ?? "";

  const conventionalDirectories = [
    pathImplementation.join(homeDirectory, ".local", "bin"),
    ...(platform === "darwin"
      ? ["/opt/homebrew/bin", "/usr/local/bin"]
      : platform === "linux"
        ? ["/home/linuxbrew/.linuxbrew/bin", "/usr/local/bin"]
        : [])
  ];
  environment[pathKey] = uniqueExecutableDirectories(
    [
      ...conventionalDirectories,
      ...inheritedPath.split(pathImplementation.delimiter)
    ],
    platform
  ).join(pathImplementation.delimiter);
  return environment;
}

function findExecutablePathEntry(
  environment: Readonly<Record<string, string | undefined>>
): readonly [string, string] | undefined {
  for (const [key, value] of Object.entries(environment)) {
    if (isExecutablePathKey(key) && value !== undefined) {
      return [key, value];
    }
  }
  return undefined;
}

function isExecutablePathKey(key: string): boolean {
  return key.toUpperCase() === "PATH";
}

function uniqueExecutableDirectories(
  directories: readonly string[],
  platform: NodeJS.Platform
): readonly string[] {
  const seen = new Set<string>();
  return directories.filter((directory) => {
    if (directory.length === 0) {
      return false;
    }
    const identity = platform === "win32" ? directory.toLowerCase() : directory;
    if (seen.has(identity)) {
      return false;
    }
    seen.add(identity);
    return true;
  });
}
