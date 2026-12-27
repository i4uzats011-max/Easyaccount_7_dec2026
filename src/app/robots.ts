import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: ["/", "/guide", "/utilities/"],
        disallow: [
          "/api/",
          "/developer/",
          "/finalization/",
          "/auth/",
          "/admin/",
          "/i/",
          "/_next/",
        ],
      },
      {
        userAgent: [
          "GPTBot",
          "ChatGPT-User",
          "CCBot",
          "anthropic-ai",
          "ClaudeBot",
          "PerplexityBot",
          "Bytespider",
          "Amazonbot",
          "AhrefsBot",
          "SemrushBot",
          "MJ12bot",
          "DotBot",
          "DataForSeoBot",
          "Scrapy",
          "HTTrack",
          "Google-Extended",
        ],
        disallow: ["/"],
      },
    ],
  };
}
