import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: {
    // Only nudge coding agents about security upgrades of Next.js
    agentUpgrade: "security",
  },
  poweredByHeader: false,
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "same-origin" },
      ],
    }];
  },
};

export default nextConfig;
