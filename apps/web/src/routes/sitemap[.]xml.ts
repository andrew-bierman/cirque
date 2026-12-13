import { RESORTS_CATALOG } from "@cirque/contracts";
import { createFileRoute } from "@tanstack/react-router";
import type {} from "@tanstack/react-start";

const BASE_URL = "https://cirque.ski";

const STATIC_ROUTES: Array<{ path: string; changefreq: string; priority: string }> = [
  { path: "/", changefreq: "hourly", priority: "1.0" },
  { path: "/dashboard", changefreq: "hourly", priority: "0.95" },
  { path: "/map", changefreq: "hourly", priority: "0.9" },
  { path: "/compare", changefreq: "hourly", priority: "0.9" },
  { path: "/accuracy", changefreq: "daily", priority: "0.8" },
  { path: "/research", changefreq: "weekly", priority: "0.8" },
  { path: "/about", changefreq: "weekly", priority: "0.6" },
  { path: "/privacy", changefreq: "monthly", priority: "0.3" },
];

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function buildSitemapXml(): string {
  const entries = [
    ...STATIC_ROUTES.map(
      (entry) =>
        `  <url>\n    <loc>${escapeXml(`${BASE_URL}${entry.path}`)}</loc>\n    <changefreq>${entry.changefreq}</changefreq>\n    <priority>${entry.priority}</priority>\n  </url>`,
    ),
    ...RESORTS_CATALOG.map(
      (resort) =>
        `  <url>\n    <loc>${escapeXml(`${BASE_URL}/forecast/${resort.slug}`)}</loc>\n    <changefreq>hourly</changefreq>\n    <priority>${resort.featured ? "0.9" : "0.8"}</priority>\n  </url>`,
    ),
  ];

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join("\n")}\n</urlset>\n`;
}

export const Route = createFileRoute("/sitemap.xml")({
  server: {
    handlers: {
      GET: () =>
        new Response(buildSitemapXml(), {
          status: 200,
          headers: {
            "Content-Type": "application/xml; charset=utf-8",
            "Cache-Control": "public, max-age=3600",
          },
        }),
    },
  },
});
