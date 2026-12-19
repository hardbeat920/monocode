# Windows Authenticode Signing — Deferred Plan

Status: **deferred** (2026-12-13). Current releases ship a Tauri/minisign-signed
updater artifact only; the NSIS installer has no Authenticode signature, so
Windows SmartScreen warns on first run.

2026-12-15: Phase 1 ships the free distribution path (NSIS, portable ZIP,
winget manifest, enterprise docs) and stays unsigned. Free OSS signing programs
do not apply to this closed-source product; a paid Azure Trusted Signing or
commercial cloud certificate is still required before the installer can pass
SmartScreen as a verified publisher. Do not add an unsigned release bypass.

Product is closed source, which rules out the free OSS signing programs.

## Why no free option

| Route | Cost | Trusted by SmartScreen | Eligible here |
| --- | --- | --- | --- |
| SignPath Foundation | free | yes | **no** — OSI-licensed public projects only |
| Certum Open Source Code Signing | free | yes | **no** — open-source only |
| Self-signed certificate | free | no | pointless; warning gets worse |
| Sigstore / minisign | free | no | updater integrity only, not Windows trust |
| **Azure Trusted Signing** | ~$9.99/mo | yes | yes, if 3-year verifiable business history |
| Certum / SSL.com cloud cert | ~€130–250/yr | yes | yes, no history requirement |
| Microsoft Store | free (Store signs) | yes | only for Store-installed MSIX; website NSIS stays unsigned |

Since 2023 the CA/Browser Forum requires code-signing keys in an HSM or cloud
service, so a file-based `.pfx` is no longer issued. `certificateThumbprint`
therefore only works when the certificate is installed into the Windows
certificate store by a hardware token or a cloud agent (e.g. Certum
SimplySign, SSL.com eSigner).

**Decision: Azure Trusted Signing** — cheapest legitimate route, HSM-managed,
no token, integrates with Tauri. Fall back to Certum Cloud if Azure identity
validation is rejected.

## Hard constraint: signing order vs minisign

The Tauri updater verifies `PulseCode_<version>_x64-setup.exe.sig`, a minisign
signature over the **final installer bytes**. Authenticode embeds a signature
into the PE file, so:

- Authenticode **must** be applied before the `.sig` is generated, or
- the `.sig` must be regenerated and `latest.json` updated after signing.

The `.sig` is produced by `tauri build` (`createUpdaterArtifacts: true`), so the
clean path is Tauri's `bundle.windows.signCommand`, which during bundling signs
the binaries before updater artifacts are written.

Tauri config schema (`@tauri-apps/cli/config.schema.json`,
`CustomSignCommandConfig`) accepts a string (`%1` placeholder) or an object
`{ "cmd": "...", "args": ["...", "%1"] }`.

## Implementation A — signCommand (preferred)

In `src-tauri/tauri.conf.json` under `bundle`:

```jsonc
"windows": {
  "signCommand": {
    "cmd": "trusted-signing-cli",
    "args": [
      "-e", "https://neu.codesigning.azure.net",
      "-a", "<trusted-signing-account>",
      "-c", "<certificate-profile>",
      "-d", "PulseCode",
      "%1"
    ]
  }
}
```

Then confirm the NSIS installer itself is signed (first build only):

```powershell
Get-AuthenticodeSignature target/release/bundle/nsis/PulseCode_<version>_x64-setup.exe | Format-List Status, SignerCertificate
```

If the installer comes out unsigned (only the app binary signed), use
Implementation B.

## Implementation B — post-sign + regenerate minisign

In the release flow, after `tauri build`:

1. Sign the installer with the cloud signer.
2. Regenerate the updater signature:

   ```bash
   npx tauri signer sign -f ~/.tauri/pulsecode.key -p "" \
     target/release/bundle/nsis/PulseCode_<version>_x64-setup.exe
   ```

   This overwrites the `.sig`.
3. Write the new signature into `latest.json`.

Keep the signing step idempotent; do not sign twice.

## Azure Trusted Signing setup

1. Azure subscription → **Trusted Signing** resource (e.g. West Europe).
2. **Identity Validation**: organization documents, or 3 years of verifiable
   individual business history. Approval takes days.
3. **Certificate Profile**: type `PublicTrust`, subject `PulseCode`.
4. Install `trusted-signing-cli` (npm or cargo).
5. Credentials: `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`
   (or federated identity in CI). Keep them in repo secrets, never in the tree.

## Release gate addition

`scripts/push-gate.mjs --verify-release` must refuse an unsigned installer:

```js
// Windows: Authenticode must be valid and issued to PulseCode
// Get-AuthenticodeSignature <exe> -> Status === 'Valid' && SignerCertificate.Subject match /PulseCode/
```

Until this check exists, a signing misconfiguration ships silently.

## Verification

```powershell
Get-AuthenticodeSignature .\PulseCode_<version>_x64-setup.exe | Format-List *
signtool verify /pa /v .\PulseCode_<version>_x64-setup.exe
```

Then install on a clean Windows VM: SmartScreen must show the verified
publisher name instead of "Unknown publisher". Reputation builds with download
volume; OV certificates start neutral, EV and Azure Trusted Signing start
trusted.

## Open items

- Decide whether the repository stays public while the product is closed
  source. If it goes private, the website already supports a server-side
  GitHub token (`GITHUB_TOKEN` on Vercel) and the updater feed keeps working;
  verify `/api/latest?fresh=1` and `/api/download?platform=windows` after the
  switch.
- Signing the Android APK is separate: it is already upload-keystore signed,
  which is what Play/updates require.
- macOS notarization is out of scope until a Mac release exists.
