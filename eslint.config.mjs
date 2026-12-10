import { defineConfig, globalIgnores } from "eslint/config";
import next from "eslint-config-next/core-web-vitals";
import typescript from "eslint-config-next/typescript";

export default defineConfig([
  ...next,
  ...typescript,
  {
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [{
          group: ["@radix-ui/*"],
          message: "Use @base-ui/react primitives instead of Radix UI.",
        }],
      }],
      "no-restricted-syntax": ["error", {
        selector: "JSXAttribute[name.name='asChild']",
        message: "Use Base UI render composition instead of asChild.",
      }],
    },
  },
  globalIgnores([".next/**", "coverage/**", "next-env.d.ts", ".agents/**", ".github/**", "test-results/**", "playwright-report/**", "data/**"]),
]);
