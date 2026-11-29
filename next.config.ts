import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // WhatsApp chat exports are sent to the import action as text
  experimental: { serverActions: { bodySizeLimit: "8mb" } },
  // PDFs embed this font (it has the ₹ sign) and the default shop logo
  outputFileTracingIncludes: {
    "/api/daily-report": ["./src/lib/fonts/*.ttf", "./public/logo.png"],
    "/api/pdf": ["./src/lib/fonts/*.ttf", "./public/logo.png"],
  },
};

export default nextConfig;
