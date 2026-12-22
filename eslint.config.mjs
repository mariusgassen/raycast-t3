import raycastConfig from "@raycast/eslint-config";
import { defineConfig, globalIgnores } from "eslint/config";

export default defineConfig([
  globalIgnores([".deps/", ".omc/", "dist/", "raycast-env.d.ts"]),
  ...raycastConfig,
  {
    files: ["src/t3/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [{ group: ["@raycast/*", "react"], message: "Keep the T3 client independent of Raycast." }] },
      ],
    },
  },
]);
