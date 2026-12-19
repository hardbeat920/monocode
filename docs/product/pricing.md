# PulseCode pricing policy

Owner: product  
Last verified: 2026-12-17  
Public page: `/pricing`

## Public status

PulseCode is free during beta. There is no account, no license check, and no
paid feature gate today. The public pricing page must say:

> **PulseCode is free during beta. Pro, Team, and Enterprise pricing will be
> announced with the Team release. Join the pilot to get early access and
> founder pricing.**

Do not publish a price, a countdown, or an “offer ends” date until the Team
features and billing sandbox are working. “Announced soon” is honest only while
the paid value is being built.

## Founder promise

Every feature available in the app today stays free for existing installs. New
collaboration, governance, and enterprise features are paid. No data lock, no
forced account, no offline break, no removal of an existing Free feature.

Installs before the public announcement get 12 months of Pro at no cost, once,
then choose Free or Pro. Design partners get Team free during the pilot. The
local claim lives at **Settings → Providers → License & plan**, as described in
`docs/product/licensing.md`.

## Target tiers (internal only)

Do not copy these figures to the public website until billing is live and the
sandbox purchase passes.

| | **Free** | **Pro** | **Team** | **Enterprise** |
|---|---|---|---|---|
| **Price** | $0 forever | $12/mo or $99/yr | $29/seat/mo or $290/yr | from $10k/yr, annual |
| **Who** | individual, local | power user, consultant | 3–50 engineers | 50+, regulated |
| **Agents** | all 26+ | all | all | all |
| **Worktrees / sessions** | unlimited local | unlimited local | unlimited | unlimited |
| **Devices** | 1 desktop + 1 phone | 3 desktops + phones | per seat | per seat |
| **Sync / relay** | local only | hosted E2EE relay, cross-device | team relay, shared sessions | self-hosted relay |
| **Automation** | local schedules, issue triggers | advanced webhooks, templates | shared automations, approvals | policy-driven |
| **Governance** | basic approvals | per-CLI policies | audit log, budgets, roles, Teams | SSO, SCIM, MDM, retention |
| **Support** | community | email | priority | dedicated + SLA |
| **Updates** | stable | stable + beta | stable + beta | LTS channel |

### Packaging rules

- Do not charge for the core local workflow: agents, worktrees, chat, diff, PR.
- Charge for hosted relay convenience, team collaboration, audit, policy,
  SSO/MDM, support, and LTS.
- No token markup: users bring their own agent subscriptions and keys.
- No forced cloud: Free works fully offline; paid sync is optional.
- No feature removal from Free; new paid features are additive.
- Price positioning: Pro under Paseo Hub’s $15/seat; Team under Conductor’s
  $50/mo Pro. Do not race to $5.

### Planned billing mechanics

- Merchant of record: Paddle or Lemon Squeezy; they handle VAT/sales tax.
- License: Ed25519-signed JSON verified locally (see `docs/product/licensing.md`).
- Offline: Free needs no license; Pro/Team offline for 14 days after last
  activation, then fall back to Free without locking data.
- Trials: 14-day Pro trial without a card; 30-day Team pilot with onboarding.
- Refunds: planned 30-day, no-questions refund; cancel anytime, access to the
  end of the paid period.
- Existing users: founder license by install date or one-time local claim.

## Public `/pricing` page implementation

- `website/src/lib/pricing.ts` holds tier cards, feature matrix rows, FAQ copy,
  and team-size options. No dollar amounts are stored there.
- `website/src/app/pricing/page.tsx` renders the Free card plus three
  “Announced with Team” cards, the founder promise, the feature matrix (Free =
  Included; paid cells = Planned or —), the pilot waitlist, and the FAQ.
- `website/src/components/PricingWaitlistForm.tsx` collects email, company,
  team size, and “what would you pay for?”. There is no waitlist backend yet:
  submitting opens the visitor’s email app with a prefilled message to
  `SUPPORT_EMAIL`; the site does not store the answers. The form displays that
  privacy note next to the submit button.
- `website/src/components/Navbar.tsx` and the home footer link to `/pricing`;
  `/pricing` is included in `website/src/app/sitemap.ts`.

## Announcement sequence

1. **Now:** `/pricing` says free during beta; paid plans announced with Team;
   waitlist collects pilot interest only. No price, countdown, or checkout.
2. **Team pilot:** 30-day pilot with design partners; measure willingness to
   pay.
3. **After pilot:** publish prices, run billing sandbox, then live. Give
   existing users 30 days’ notice and founder pricing.
4. **Never:** fake countdowns, forced account creation, surprise paywalls, or
   disabling local features on expiry.
