export const PRICING_LAST_VERIFIED = "2026-12-17";

export type PricingTierId = "free" | "pro" | "team" | "enterprise";
export type FeatureAvailability = "included" | "planned" | "not-planned";

export interface PricingTier {
  id: PricingTierId;
  name: string;
  priceLabel: string;
  audience: string;
  summary: string;
  status: "available" | "planned";
  highlights: string[];
}

export const PRICING_TIERS: PricingTier[] = [
  {
    id: "free",
    name: "Free",
    priceLabel: "Free during beta",
    audience: "Individuals and local teams",
    summary: "Everything in PulseCode today, with no account and no feature gate.",
    status: "available",
    highlights: [
      "All current desktop features: 26+ agent CLIs, parallel Git worktrees, pulse orchestration, approval gates, and audit export.",
      "Android companion with QR pairing over a self-hosted end-to-end encrypted relay.",
      "Works offline; no PulseCode account or license check required.",
      "Bring your own agent subscriptions and API keys — no token markup.",
    ],
  },
  {
    id: "pro",
    name: "Pro",
    priceLabel: "Announced with Team",
    audience: "Power users and consultants",
    summary: "Personal scale and convenience on top of the free local workspace.",
    status: "planned",
    highlights: [
      "Hosted end-to-end encrypted relay and cross-device sync (planned).",
      "Advanced webhooks and reusable templates (planned).",
      "Per-CLI permission policies (planned).",
      "Email support and beta update channel (planned).",
    ],
  },
  {
    id: "team",
    name: "Team",
    priceLabel: "Announced with Team",
    audience: "Engineering teams (3–50 engineers)",
    summary: "Shared workflows and governance for teams running agents together.",
    status: "planned",
    highlights: [
      "Team relay, shared sessions, and shared automations (planned).",
      "Organization audit log, budgets, and roles (planned).",
      "Priority support and stable + beta updates (planned).",
      "Pilot onboarding with a human walkthrough (planned).",
    ],
  },
  {
    id: "enterprise",
    name: "Enterprise",
    priceLabel: "Announced with Team",
    audience: "50+ engineers and regulated environments",
    summary: "Deployment, identity, and retention controls for managed Windows fleets.",
    status: "planned",
    highlights: [
      "Self-hosted relay and policy-driven automation (planned).",
      "SSO, SCIM, MDM, and retention controls (planned).",
      "Dedicated support and LTS channel (planned).",
      "Annual plan with procurement-friendly terms (planned).",
    ],
  },
];

export interface PricingFeatureRow {
  feature: string;
  free: FeatureAvailability;
  pro: FeatureAvailability;
  team: FeatureAvailability;
  enterprise: FeatureAvailability;
}

export const PRICING_FEATURES: PricingFeatureRow[] = [
  {
    feature: "Desktop workspace with 26+ agent CLIs",
    free: "included",
    pro: "planned",
    team: "planned",
    enterprise: "planned",
  },
  {
    feature: "Unlimited local sessions and Git worktrees",
    free: "included",
    pro: "planned",
    team: "planned",
    enterprise: "planned",
  },
  {
    feature: "Approval gates, audit log export, and Teams approvals",
    free: "included",
    pro: "planned",
    team: "planned",
    enterprise: "planned",
  },
  {
    feature: "Android companion and self-hosted E2EE relay",
    free: "included",
    pro: "planned",
    team: "planned",
    enterprise: "planned",
  },
  {
    feature: "Hosted E2EE relay and cross-device sync",
    free: "not-planned",
    pro: "planned",
    team: "planned",
    enterprise: "planned",
  },
  {
    feature: "Shared sessions, team automations, and shared approvals",
    free: "not-planned",
    pro: "not-planned",
    team: "planned",
    enterprise: "planned",
  },
  {
    feature: "Organization audit, budgets, and roles",
    free: "not-planned",
    pro: "not-planned",
    team: "planned",
    enterprise: "planned",
  },
  {
    feature: "SSO, SCIM, MDM, and retention controls",
    free: "not-planned",
    pro: "not-planned",
    team: "not-planned",
    enterprise: "planned",
  },
  {
    feature: "Email, priority, or dedicated support",
    free: "not-planned",
    pro: "planned",
    team: "planned",
    enterprise: "planned",
  },
  {
    feature: "Stable + beta or LTS update channels",
    free: "not-planned",
    pro: "planned",
    team: "planned",
    enterprise: "planned",
  },
];

export interface PricingFaq {
  question: string;
  answer: string;
}

export const PRICING_FAQS: PricingFaq[] = [
  {
    question: "What stays free?",
    answer:
      "Every feature available in PulseCode today stays free for existing installs. New collaboration, governance, and enterprise capabilities will be paid additions; no existing Free feature will be removed or locked.",
  },
  {
    question: "What is the founder promise?",
    answer:
      "Installs made before the public paid announcement can claim 12 months of Pro at no cost, once, then choose Free or Pro. Design partners get Team free during the pilot. The claim is local and needs no account.",
  },
  {
    question: "Do I need a PulseCode account?",
    answer:
      "No. Free runs locally and does not require a PulseCode account or license check.",
  },
  {
    question: "Does PulseCode work offline?",
    answer:
      "Yes — Free works fully offline. Paid plans are planned to keep working offline for 14 days after the last successful activation, then fall back to Free without locking data.",
  },
  {
    question: "Do I pay for model tokens?",
    answer:
      "No. You bring your own agent subscriptions and API keys. PulseCode does not resell model tokens or add a markup.",
  },
  {
    question: "When will prices be announced?",
    answer:
      "With the Team release. We are not publishing a date, a countdown, or a checkout until the Team capabilities and billing sandbox are working. Join the pilot waitlist to hear first.",
  },
  {
    question: "What is the refund policy after billing launches?",
    answer:
      "The planned policy is a 30-day refund, no questions asked. Cancel anytime; access continues to the end of the paid period.",
  },
];

export const WAITLIST_TEAM_SIZES = [
  "Just me",
  "2–5",
  "6–20",
  "21–50",
  "51+",
] as const;

export function availabilityLabel(value: FeatureAvailability): string {
  switch (value) {
    case "included":
      return "Included";
    case "planned":
      return "Planned";
    default:
      return "—";
  }
}
