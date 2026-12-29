// Copyright (c) 2026 MCP Tool Shop
// SPDX-License-Identifier: MIT
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      exclude: [
        "node_modules",
        "dist",
        "tests",
        "**/*.test.ts",
        "**/index.ts",
        "**/types.ts",
      ],
      // The org's 90% bar, ratcheted after C08 negative security coverage additions.
      thresholds: {
        statements: 92,
        branches: 92,
        functions: 96,
        lines: 92,
      },
    },
  },
});
