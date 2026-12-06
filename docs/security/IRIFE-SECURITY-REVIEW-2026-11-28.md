# IRIFE Security Review — 2026-11-28

**Status:** Engineering review in progress; not a penetration-test report or security certification.  
**Scope:** Current repository API and the authentication/session changes in PR #49.  
**Reviewed areas:** Identity controller and DTOs, access-token validation, session and refresh-token lifecycle, password reset/change, rate limiting, Prisma schema and migrations, public catalogue endpoints, enquiry ownership, saved experiences, API bootstrap/CORS, and CI configuration.

## Executive assessment

The reviewed foundation has useful security controls: opaque 256-bit credentials stored as SHA-256 verifiers, 15-minute access credentials, single-use refresh credentials, server-side session validation, platform secure storage, password hashing with scrypt, account-row serialization for password changes and reset flows, DTO validation, explicit CORS origins, and ownership-scoped traveler queries.

This is not enough to declare the entire project secure. Provider/admin authorization is not implemented, production deployment configuration has not been reviewed, the rate limiter depends on the network topology, and the API still needs broader adversarial integration testing. PR #49 remains Draft and must not be merged solely because CI is green.

## Findings and disposition

### SEC-001 — Inconsistent database lock ordering could deadlock refresh and revocation

**Severity:** High reliability/security-control risk  
**Status:** Fixed in PR #49; PostgreSQL concurrency verification pending.

The refresh flow originally locked a `SessionCredential` row before updating its parent `Session`. Password change, password reset, logout, and session revocation lock the session before updating credentials. Under concurrency, the refresh transaction could hold a credential lock while waiting for the session, while a revocation transaction held the session and waited for the credential. PostgreSQL could abort one transaction as a deadlock victim.

**Change:** Refresh now locks `Session` first and `SessionCredential` second, matching the session-to-credential order used by logout/revocation. The transaction then reloads the credential and checks its current state.

**Verification:** Added PostgreSQL-backed concurrency tests for simultaneous same-ID retries, different-ID replay, and refresh racing with password change. Await the CI result; mocked unit tests alone are not sufficient evidence.

### SEC-002 — Encrypted refresh responses could remain recoverable after the retry window

**Severity:** High  
**Status:** Mitigated in PR #49; operational behavior pending CI/runtime verification.

The idempotent retry response contains live bearer credentials. Encrypting it at rest is necessary but not sufficient if the ciphertext remains indefinitely after the 10-minute retry window.

**Change:** AES-256-GCM additional authenticated data binds the ciphertext to the credential ID and request ID. A lifecycle-managed cleanup worker clears the ciphertext, request ID, and expiry metadata at startup and every 60 seconds while the API process is running.

**Residual limitation:** If all API instances remain stopped, cleanup is delayed until the next startup. Production key custody, backup retention, and key-rotation procedures still require deployment review.

### SEC-003 — Password change did not invalidate outstanding password-reset tokens

**Severity:** Medium  
**Status:** Fixed in PR #49; test/CI verification pending.

An outstanding password-reset token could remain usable after a user changed their password through an authenticated session.

**Change:** Password change now consumes all outstanding password-reset tokens in the same transaction that updates the password and revokes active sessions.

### SEC-004 — Password-reset expiry was checked before waiting for the account lock

**Severity:** Medium  
**Status:** Fixed in PR #49; test/CI verification pending.

A reset token could pass the initial expiry check, wait for the account-row lock, and then be consumed using a timestamp captured before the wait.

**Change:** The expiry predicate and consumed timestamp are now evaluated after acquiring the account lock.

### SEC-005 — Unit tests did not exercise PostgreSQL lock semantics

**Severity:** High verification gap  
**Status:** PostgreSQL integration tests added; CI result pending.

The earlier refresh tests mocked Prisma transactions and therefore could not establish real row-lock ordering, concurrent transaction behavior, or database constraint behavior.

**Change:** Added an API E2E test suite using the PostgreSQL service already provisioned by CI. The root test command now includes it.

**Acceptance:** The new E2E job must pass on the latest PR head. Review its logs, not only the aggregate green status.

### SEC-011 — Authentication rate-limit route variants

**Severity:** Medium  
**Status:** Fixed in PR #49; regression test added, CI verification pending.

The API router accepts case-insensitive paths and trailing slashes, while the rate-limit guard originally matched exact lowercase paths. A request using a case or trailing-slash variant could therefore reach an authentication route without matching its configured rate-limit policy.

**Change:** Normalize the path to lowercase, strip the API prefix case-insensitively, and remove trailing slashes before policy lookup. A regression test covers an uppercase path with a trailing slash.

## Open risks before public release

### SEC-006 — Rate limiting depends on the effective client IP

**Severity:** Medium  
**Status:** Open; deployment topology required.

Authentication limits are keyed by `request.ip`. The API does not currently configure Express `trust proxy`. Behind a reverse proxy, requests may all appear to originate from the proxy address, causing unrelated users to share one bucket. Enabling trust proxy without a strict trusted-proxy configuration would allow client-IP spoofing.

**Required action:** Before deployment, define the actual proxy chain and configure only the trusted proxy addresses/hops. Verify that spoofed `X-Forwarded-For` values cannot change the rate-limit identity.

### SEC-007 — Authentication throttling is IP-based, not account-aware

**Severity:** Medium  
**Status:** Open.

The current login, registration, refresh, and password-reset throttles use IP-based buckets. Distributed sources can evade per-IP limits. Account-aware throttling must be designed carefully because hard account lockouts can themselves be abused to deny service to legitimate users.

**Required action:** Add a risk-based account/email dimension or edge abuse controls, with privacy-preserving identifiers and explicit anti-lockout behavior.

### SEC-008 — Provider and administrator authorization are not implemented

**Severity:** High release blocker for provider/admin features  
**Status:** Not implemented; no provider/admin API controllers were found in the reviewed surface.

The schema contains provider memberships and user roles, but the current API does not yet provide provider/admin workflows or a complete server-side role/resource policy layer. Traveler-owned enquiry and saved-experience queries are scoped by the authenticated user, but this does not establish provider tenant isolation.

**Required action:** Do not expose provider dashboards, administrative mutations, or tenant data until server-side role checks, provider membership checks, resource-level ownership rules, audit events, and negative cross-tenant tests are implemented.

### SEC-009 — Broader authorization and abuse testing is incomplete

**Severity:** Medium  
**Status:** Open.

The new PostgreSQL tests focus on refresh rotation and a password-change race. They do not constitute a complete API security suite or verify every BOLA/IDOR scenario, malformed payload, concurrent enquiry transition, or abuse pattern.

**Required action:** Add HTTP-level negative tests for unauthenticated access, Traveler A versus Traveler B, role escalation, unpublished content, concurrent state changes, and rate-limit behavior. Run DAST against a non-production environment before public launch.

### SEC-010 — Production key and infrastructure controls are not verified

**Severity:** High release blocker  
**Status:** Open.

The application now requires `REFRESH_TOKEN_ENCRYPTION_KEY` in production, but no production secret store, proxy configuration, TLS termination, database least-privilege role, backup retention, or incident-response configuration has been reviewed in this change.

**Required action:** Configure a stable, secret-managed 32-byte base64 key; verify TLS, database access boundaries, backups, monitoring, and key rotation before any production deployment.

## CI evidence and limitations

The standard CI workflow runs dependency installation, Expo SDK peer checks, Prisma validation, migrations against a clean PostgreSQL service, unit tests, and TypeScript/build checks. This PR extends the root test command to include the new PostgreSQL-backed identity E2E suite.

A green CI run establishes only that those configured checks passed. It does not prove the absence of vulnerabilities, test every trust boundary, validate production secrets/infrastructure, or replace independent code review and penetration testing. Optional third-party scanner workflows may fail because their external credentials or project configuration are not present; those failures must not be reported as successful scans.

## Release decision

- Keep PR #49 in Draft until the latest CI run, including PostgreSQL E2E tests, completes successfully and its logs are reviewed.
- Do not merge to `main` without explicit approval.
- Do not enable provider/admin functionality until SEC-008 is closed.
- Do not deploy publicly until SEC-006, SEC-007, and SEC-010 have documented mitigations or explicit risk acceptance.
- Do not describe IRIFE as penetration-tested, certified, or fully secure based on CI results.


---

## Evidence update — 2026-12-04

This addendum supersedes earlier statements above that PR #49 and its PostgreSQL verification were still pending.

### Verified changes and CI

- PR #49 was merged into `main` at commit `c7f1d17b3dda7aecfd53b0287c4c5ada9370c52e`. This records repository history; it does not imply that every security finding is closed.
- The current email-verification change is PR #52, still **Draft** and not merged. Its head is `74d784c95090e6386878e5a80a5d7fb52535b224`.
- The PR #52 merge-ref CI run (`47259904337`, merge ref `ee251b27f624ba85b1074ba926df8f5754d3d468`) passed all steps: locked dependency installation, Expo SDK peer checks, Prisma validation, clean PostgreSQL migrations, workspace/mobile/API tests, API/contracts build, and mobile type-check.
- The push CI run for the PR head (`47259899244`) also passed all steps, including PostgreSQL migrations and tests.
- CodeQL passed for both `actions` and `javascript-typescript` (`47259904370`); Dependency Review passed (`47259904439`).
- These results close the CI-pending status for SEC-001, SEC-003, SEC-004, SEC-005, and SEC-011 on the tested PR #52 merge ref. They are CI evidence, not a penetration test or runtime-production validation.

### Workflow failures that must not be hidden

The same PR #52 checks included failures outside the core IRIFE CI:
- ESLint could not load the configured `.eslintrc.js`; no SARIF file was produced, so this is not a successful lint scan.
- The Docker workflow attempted to validate a root `Dockerfile`, which is absent from the repository.
- Datadog Synthetics failed because API and APP keys were not configured.
- Checkmarx failed authentication because its access key was not supplied.
- Microsoft Defender's Windows checkout failed on the malformed tracked path `github/workflows/opencode.yml:`.
- Deno lint ran despite the absence of a root Deno project and reported 75 findings; the Deno tests were skipped.
- The separate Conda starter workflow also failed; it is not the IRIFE workspace CI.

A separate draft PR #48 contains workflow corrections for several of these conditions. An earlier head had a successful IRIFE CI run, but that result does not validate the latest revision. On the latest head checked 2026-12-06, the Node.js 24 workspace build passed (run `47586186162`), and the corrected ESLint run passed, including SARIF generation and upload (run `47586457104`). The prior run (`47586185865`) had exposed two duplicate-import violations in `services/api/src/health/health.service.ts` and `services/api/src/identity/identity-rate-limit.guard.spec.ts`; both were consolidated in follow-up commits. The Node.js 24 workspace build passed (run `47586457127`), as did CodeQL and Dependency Review (runs `47586457143` and `47586457226`). Docker CI and Deno completed successfully with conditional skips where their required project files were absent. The latest core IRIFE CI run (`47586186156`) failed at the PostgreSQL refresh-rotation assertion because it counted the consumed predecessor alongside the new live refresh credential (expected 1, received 2). The isolated assertion correction is present in PR #51 and also in PR #52; PR #48 intentionally does not duplicate a test file introduced on `main` after its branch base. PR #48 also corrects the OpenCode workflow location to `.github/workflows/opencode.yml`; this change remains unmerged. Therefore none of these corrections is part of `main` yet.

### Current authorization and network boundary

- The API module currently registers Health, Destinations, Experiences, Identity, Enquiries, and Saved Experiences only. No provider/admin API module or controller is registered. SEC-008 therefore remains a **High release blocker for any provider/admin feature**, not a demonstrated cross-tenant exploit in an exposed provider API.
- Traveler enquiry endpoints derive the traveler ID from the authenticated session; list and cancel operations are scoped to that user. This does not prove provider tenant isolation.
- The API binds to `0.0.0.0:3000`; PostgreSQL is published only on `127.0.0.1:5432` in the supplied Compose configuration. The API's external reachability cannot be inferred from its bind address alone.
- CORS is restricted to configured `CORS_ORIGINS`, with credentials disabled. `trust proxy` remains unset. Do not enable it until the real reverse-proxy chain is known; do not expose PostgreSQL publicly.
- Production TLS, secret custody, database least-privilege, backup/restore, proxy topology, and incident response remain unverified. SEC-006, SEC-007, SEC-009, and SEC-010 remain open.

### Updated release decision

Keep PR #52 and PR #48 as Draft until their own current checks and review findings are resolved. Do not merge either PR or deploy publicly without explicit approval and the required production evidence. Provider/admin workflows remain blocked until server-side membership/role/resource authorization and negative cross-tenant tests exist.


---

## Evidence update — 2026-12-06

### Independent PR validation

- PR #51's core IRIFE CI passed on its head (run `46147915000`), including PostgreSQL migrations, unit tests, refresh-token E2E tests, build, and type-check. CodeQL and Dependency Review also passed. PR #51 remains Draft and unmerged.
- PR #52's core IRIFE CI passed on its tested merge ref (run `47259904337`) and its push head (run `47259899244`). This PR includes the same refresh-rotation assertion correction as PR #51, plus the email-verification feature. PR #52 remains Draft and unmerged.
- PR #48's latest revision is not fully green: Node.js 24 build passed; ESLint readable output and SARIF generation passed; core IRIFE CI failed only at the known refresh assertion described above. SARIF upload and some optional scanner jobs were still running when this addendum was prepared.
- PR #50's core IRIFE CI passed (run `46147628162`). The updated README, mobile setup guide, ADR, and mobile foundation plan were checked on its branch and contain no `Expo Go` references. Its mobile scripts target a native development client and native Android/iOS builds. Expo SDK modules remain in use; Expo Go itself is not the runtime target.
- All referenced PRs remain Draft and unmerged. No merge, deployment, or write to `main` was performed.

### Current release interpretation

Green core CI is evidence for the tested commit only. Optional scanner workflows that skip because credentials or project files are absent are not completed security scans. Provider/admin authorization, production secrets and network controls, database least privilege, backup/restore, and adversarial authorization testing remain open release blockers as previously recorded.


### Additional verification — 2026-12-06, later run

- PR #48's latest head is `4ecb47342029f6fcfa2577311f0be35489a1a7a4`. The previous head passed ESLint, Node.js 24 build, CodeQL, Dependency Review, and the applicable conditional Docker/Deno checks. The latest revision adds Checkov policy fixes and OpenCode trigger hardening; its fresh Defender, ESLint, CodeQL, and core CI runs are still processing. The core CI on the prior head failed only at the refresh-token active-credential assertion.
- PR #51's updated head (`8e4809fabbeb992c62b9acf7864679cb625f04ca`) passed core IRIFE CI (run `47586743579`), ESLint including SARIF upload (run `47586743735`), CodeQL (run `47586743750`), and Dependency Review (run `47586743573`).
- PR #52's updated head (`61ea4b47973be21ed48342420441f19417a4d47d`) passed core IRIFE CI (run `47586747189`), ESLint including SARIF upload (run `47586747082`), Dependency Review (run `47586747126`), and CodeQL (run `47586747220`).
- PR #50's core CI passed (run `46147628162`). Its checked README, mobile setup guide, ADR, and mobile foundation plan contain no `Expo Go` references; its scripts target a native development client and native Android/iOS builds. Expo SDK modules remain in use.
- All referenced PRs remain Draft and unmerged. No merge, deployment, or write to `main` was performed.

### Documentation PR's own baseline checks — 2026-12-06

- PR #53 is documentation-only. Its core CI run `47586666741` failed at the same refresh-token active-credential assertion (expected 1, received 2); its branch does not include the correction on PR #51/#52. The rest of the API unit suites passed.
- PR #53's old ESLint workflow attempted to upload a SARIF file that was not generated because it used the absent `.eslintrc.js` config path. PR #48 contains the corrected `.eslintrc.cjs` workflow and the configuration file; PR #51 and #52 now carry those changes and have passing ESLint runs.
- These branch-specific CI failures are dependencies on unmerged fixes, not evidence that the documentation edit changed application code. Do not merge until the intended dependency order is approved.


### GitHub Actions policy and agent-trigger hardening — 2026-12-06

A Defender/Checkov run against PR #48's earlier revision reported four workflow policy findings: a non-empty container-publish dispatch input and missing explicit top-level permissions in the Defender, Docker-publish, and Fortify workflows. The PR #48 branch now removes the dispatch input, restricts container publishing to manual dispatches from `main`, and adds explicit top-level permissions. These changes are awaiting a new Checkov/Defender run.

The OpenCode workflow was previously stored outside GitHub's recognized workflow directory. Moving it into `.github/workflows/` would activate a comment-triggered agent with access to `OPENCODE_API_KEY`. Before activation, the PR #48 branch was hardened to require both the comment author and PR author to be OWNER, MEMBER, or COLLABORATOR, remove the unused `id-token: write` permission, preserve pinned action SHAs, and disable persisted checkout credentials. This is a fail-closed policy change; runtime trigger behavior still requires validation after the workflow is enabled.


### Completed workflow policy scan — 2026-12-06

The latest hardened PR #48 head (`4ecb47342029f6fcfa2577311f0be35489a1a7a4`) completed Microsoft Security DevOps and SARIF upload successfully (run `47587051934`). Checkov reported **500 passed, 0 failed, 0 skipped** for GitHub Actions policy checks. The earlier four findings (manual-dispatch input and missing top-level permissions) are resolved in this branch. The dedicated ESLint workflow also passed (run `47587051968`), and the Node.js 24 workspace build passed (run `47587051874`).

The remaining core CI failure is the known refresh-token assertion on the PR #48 merge ref. PR #51 and PR #52 independently pass core CI with the corrected assertion; no merge has been performed to combine the branches.


### Scanner coverage classification — PR #48 head `4ecb47342029f6fcfa2577311f0be35489a1a7a4`

Completed scans on this head:
- Checkov GitHub Actions policy: 500 passed, 0 failed, 0 skipped.
- Microsoft Security DevOps job and SARIF upload: success.
- Dedicated ESLint and SARIF upload: success.
- CodeQL Actions and JavaScript/TypeScript: success.
- clj-holmes scan and SARIF upload: success.
- Dependency Review: success.
- Node.js 24 workspace build: success.

Not executed (jobs completed with explicit skips; do not count these as security coverage):
- Checkmarx, Fortify, Synopsys, and Datadog: required service credentials were not configured.
- Appknox: no Android Gradle wrapper was detected.
- iOS native build: no native Xcode project was detected.
- Docker image build: no root Dockerfile was detected.
- Deno lint/tests: no Deno project configuration was detected.

The core IRIFE CI remains blocked by the known refresh-token assertion on PR #48's merge ref. PR #51 and #52 independently pass that core test after applying the assertion correction. These are separate findings from the successful security scans above.


### Latest PR #53 validation snapshot — 2026-12-06

This snapshot supersedes earlier statements that the PR #53 checks were still running. It records the completed workflow results for head `b015022065eda421a3fe9fd07000020db6cf38be`:

- Core IRIFE CI (`47587372478`) failed in the combined mobile/contracts/workspace/API test step. PostgreSQL startup, Prisma validation, and clean-database migrations completed successfully; the build/type-check step was skipped after the test failure. The failing assertion is the known refresh-token active-credential count (expected 1, received 2), because this documentation branch does not contain the isolated correction carried by PR #51 and PR #52.
- ESLint (`47587372479`): the ESLint step completed with a success conclusion, but SARIF upload failed. The workflow on this branch still points at `.eslintrc.js`, while the corrected configuration is `.eslintrc.cjs`; therefore this run is not counted as a completed lint/SARIF scan.
- Microsoft Defender for DevOps (`47587372481`) failed at its checkout step; the analyzer did not run. The exact checkout failure cause is not inferred from the available job summary.
- Docker validation (`47587372494`) failed at the Dockerfile validation step. No successful image build is claimed.
- Dependency Review (`47587372493`), CodeQL (`47587372482`), and clj-holmes (`47587372505`) completed successfully.
- Datadog, Synopsys, Deno, iOS, Node.js/Webpack, Appknox, Checkmarx, Fortify, and the separate Docker workflow also ended with failure conclusions in this run. Their detailed logs were not available in the inspected job summary; they are classified as failed/unverified, not successful scans. No credential- or project-file-specific cause is asserted for this run without log evidence.

### Dependency decision

PR #51's current head (`8e4809fabbeb992c62b9acf7864679cb625f04ca`) independently passes the core IRIFE CI, ESLint/SARIF, CodeQL, and Dependency Review. Its refresh-token test change is narrowly scoped: the active refresh credential count excludes consumed credentials. PR #48 is based on an older `main` snapshot (`6c4053f1e832c8b7be11e0f32812ae0e64ef00e4)), whereas PR #51, #52, and #53 target the newer `main` snapshot (`c7f1d17b3dda7aecfd53b0287c4c5ada9370c52e`). This branch divergence is the reason the known assertion remains a blocker on PR #48's merge ref.

No branch was rebased, no PR was merged, and `main` was not modified during this validation. Resolving the dependency without merging requires an explicitly approved branch synchronization/rebase strategy; until then PR #48 must remain blocked on core CI, and PR #53's CI status must not be represented as green.
