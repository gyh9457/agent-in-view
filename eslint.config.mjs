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
      }, {
        selector: "JSXOpeningElement[name.name=/^(span|div)$/]:has(JSXAttribute[name.name='aria-label']):not(:has(JSXAttribute[name.name='role']))",
        message: "Avoid aria-label on unroled <span>/<div> elements (ARIA 1.2); use sr-only text or a semantic role.",
      }],
    },
  },
  {
    files: ["src/components/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [{
          group: ["@radix-ui/*"],
          message: "Use @base-ui/react primitives instead of Radix UI.",
        }, {
          group: ["@/lib/mcp/config", "@/lib/mcp/client-manager", "@/lib/mcp/run-tools", "node:*"],
          message: "Client components must only import client-safe modules (e.g. @/lib/mcp/contracts or @/lib/mcp/presentation).",
        }],
      }],
    },
  },
  globalIgnores([".next/**", "coverage/**", "next-env.d.ts", ".agents/**", ".github/**", "test-results/**", "playwright-report/**", "data/**"]),
]);
