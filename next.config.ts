import type { NextConfig } from "next";
const config: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: process.cwd(),
  // The mounted runtime adapter resolves these SDKs from the application directory.
  serverExternalPackages: ["@aws-sdk/client-scheduler", "@google-cloud/storage"],
};
export default config;
