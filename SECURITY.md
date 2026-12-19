# Security Policy

## Supported versions

| Version | Supported |
| --- | --- |
| `0.2.x` | Yes |
| `< 0.2` | No |

Security fixes ship in the latest release. Update before reporting an issue that may already be fixed.

## Reporting a vulnerability

Preferred: open a private GitHub Security Advisory on this repository.

If you cannot use advisories, email **itisaddy7@gmail.com** with:

- the affected version and platform,
- a description of the issue and its impact,
- reproduction steps or a proof of concept,
- whether the issue is already public.

Do not open a public issue, discussion, or pull request for a suspected vulnerability.

## Agent execution

PulseCode runs the agent CLIs you already have installed. A session can edit files and run commands the same way those tools would in a terminal. Treat a bad prompt like running those CLIs yourself.

## What to expect

- Acknowledgement within 3 business days.
- A triage decision within 10 business days.
- A coordinated disclosure window of up to 90 days, shortened when a fix ships.
- Credit in the release notes if you want it.

## Scope

In scope:

- the desktop application and its updater,
- the local daemon and its control surface,
- the Android companion and the E2EE relay,
- the website and download routes.

Out of scope:

- vulnerabilities in third-party agent CLIs or model providers,
- issues that require a compromised local administrator account,
- social engineering,
- denial of service against your own machine.

## Safe harbor

We will not pursue legal action for good-faith research that follows this policy, avoids privacy violations, avoids data destruction, and gives us reasonable time to fix the issue before disclosure.

## Release integrity

New releases publish:

- a signed updater artifact,
- SHA-256 checksums for the published files,
- a CycloneDX software bill of materials.

Verify the checksums before running an installer from a mirror.
