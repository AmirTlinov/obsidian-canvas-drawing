import eslint from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "main.js",
      "notebook-vendor.cjs",
      "node_modules/",
      "artifacts/",
      "coverage/"
    ]
  },
  eslint.configs.recommended,
  ...tseslint.configs.strictTypeChecked.map((config) => ({
    ...config,
    files: ["**/*.ts"]
  })),
  {
    files: ["**/*.ts"],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname
      },
      globals: {
        ...globals.browser,
        ...globals.node
      }
    },
    rules: {
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-confusing-void-expression": "off",
      "@typescript-eslint/no-misused-promises": [
        "error",
        {
          "checksVoidReturn": false
        }
      ]
    }
  },
  {
    files: ["**/*.mjs"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: {
        ...globals.node
      }
    }
  },
  {
    files: [
      "src/agent/codex-app-server-client.ts",
      "src/compute/mac-host.ts",
      "src/notebook/jupyter-server.ts",
      "src/notebook/project-environment.ts",
      "src/notebook/research-command-environment.ts",
      "src/platform/desktop-adapters.ts",
      "src/platform/desktop-notebook-vendor.ts"
    ],
    rules: {
      "@typescript-eslint/consistent-type-imports": "off"
    }
  }
);
