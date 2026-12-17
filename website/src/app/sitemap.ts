import type { MetadataRoute } from "next";
import { migrationUrl } from "@/lib/migrationGuides";
import { WEBSITE_URL } from "@/lib/site";

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    {
      url: WEBSITE_URL,
      changeFrequency: "weekly",
      priority: 1,
    },
    {
      url: `${WEBSITE_URL}/docs`,
      changeFrequency: "monthly",
      priority: 0.8,
    },
    {
      url: `${WEBSITE_URL}/docs/enterprise`,
      changeFrequency: "monthly",
      priority: 0.7,
    },
    {
      url: `${WEBSITE_URL}/pricing`,
      changeFrequency: "monthly",
      priority: 0.8,
    },
    {
      url: `${WEBSITE_URL}/roadmap`,
      changeFrequency: "monthly",
      priority: 0.6,
    },
    {
      url: `${WEBSITE_URL}/changelog`,
      changeFrequency: "weekly",
      priority: 0.7,
    },
    {
      url: `${WEBSITE_URL}/security`,
      changeFrequency: "monthly",
      priority: 0.6,
    },
    {
      url: `${WEBSITE_URL}/compare/orca`,
      changeFrequency: "monthly",
      priority: 0.7,
    },
    {
      url: `${WEBSITE_URL}/compare/paseo`,
      changeFrequency: "monthly",
      priority: 0.7,
    },
    {
      url: `${WEBSITE_URL}/compare/conductor`,
      changeFrequency: "monthly",
      priority: 0.7,
    },
    {
      url: `${WEBSITE_URL}/compare/emdash`,
      changeFrequency: "monthly",
      priority: 0.7,
    },
    {
      url: migrationUrl("orca"),
      changeFrequency: "monthly",
      priority: 0.6,
    },
    {
      url: migrationUrl("paseo"),
      changeFrequency: "monthly",
      priority: 0.6,
    },
    {
      url: migrationUrl("conductor"),
      changeFrequency: "monthly",
      priority: 0.6,
    },
  ];
}
