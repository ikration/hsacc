import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // WhatsApp chat exports are sent to the import action as text
  experimental: { serverActions: { bodySizeLimit: "8mb" } },
  // the daily report PDF embeds this font (it has the ₹ sign)
  outputFileTracingIncludes: { "/api/daily-report": ["./src/lib/fonts/*.ttf"] },
};

export default nextConfig;
