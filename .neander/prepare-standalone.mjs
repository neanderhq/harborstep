import { cp } from "node:fs/promises";
await cp("public", ".next/standalone/public", { recursive: true });
await cp(".next/static", ".next/standalone/.next/static", { recursive: true });

// Turbopack traces the SDK under an alias. The mounted runtime resolves its
// published name from the app directory, so retain pnpm's relative package link.
await cp("node_modules/@google-cloud/storage", ".next/standalone/node_modules/@google-cloud/storage", {
  recursive: true,
  verbatimSymlinks: true,
});
