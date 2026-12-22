import raycastConfig from "@raycast/eslint-config";
import { defineConfig, globalIgnores } from "eslint/config";

export default defineConfig([globalIgnores([".deps/", ".omc/", "dist/", "raycast-env.d.ts"]), ...raycastConfig]);
