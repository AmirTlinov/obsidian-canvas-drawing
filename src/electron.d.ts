declare module "electron" {
  export const clipboard: {
    readText(type?: "selection" | "clipboard"): string;
  };
  export const shell: {
    openExternal(target: string): Promise<void>;
  };
}
