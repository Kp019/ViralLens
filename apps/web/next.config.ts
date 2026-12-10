import type { NextConfig } from "next";
const config: NextConfig = {
  experimental: { proxyTimeout: 240000, proxyClientMaxBodySize: "21mb" },
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: `${process.env.API_INTERNAL_URL || "http://127.0.0.1:4000"}/api/:path*`,
      },
    ];
  },
  poweredByHeader: false,
};
export default config;
