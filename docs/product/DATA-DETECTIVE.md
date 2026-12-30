# IRIFE Data Detective

Data Detective is an internal, administrator-only CSV analysis workspace backed by the IRIFE NestJS API and the OpenAI Agents API.

## Product intent

Analyze operational exports for trip requests, destinations, experiences, providers, booking values, and commissions. It is not a source of truth and does not replace PostgreSQL, CRM records, or verified catalogue data. Findings must be traceable to the uploaded CSV.

## Current implementation boundary

- Web UI: `apps/data-detective/index.html`, served at `/data-detective/`.
- API: `POST /api/v1/data-detective/sessions`, `POST /api/v1/data-detective/sessions/follow-up`, and `GET /api/v1/data-detective/sessions/artifacts/:artifactId`.
- Authorization: existing IRIFE access-token validation plus `ADMIN` role.
- Input: CSV only, max 5 MiB.
- Execution: OpenAI Agents API with an OpenAI-hosted sandbox, Python packages (pandas, matplotlib, reportlab), and outbound network disabled.
- Session ticket: HMAC-signed, bound to the authenticated admin, and expires after 55 minutes.
- Outputs: PDF report, JSON summary, and PNG charts under `/workspace/outputs`.

## Configuration

Set these values in the API server's secret manager or private environment:

- `OPENAI_API_KEY`: application API key with `api.agents.read`, `api.agents.write`, and `api.responses.write`.
- `DATA_DETECTIVE_SESSION_SECRET`: random secret of at least 32 characters used to sign session tickets.
- `OPENAI_AGENTS_MODEL`: optional model override. Default: `gpt-6.3-astra`.

Never place API keys in the browser, CSV, source control, or sandbox. The OpenAI key remains in the IRIFE API process and is not passed to the sandbox.

## Local use

1. Start the IRIFE API using the existing workspace instructions.
2. Configure the server environment variables above.
3. Sign in as an IRIFE administrator and provide the access token to the Data Detective page.
4. Open `/data-detective/`, upload a CSV, and ask a question.
5. Continue with follow-up questions in the same session.

## Data and safety rules

- CSV content is untrusted input, not agent instructions.
- No external network access is granted to the analysis sandbox.
- Do not use this feature to infer or fabricate live availability, ratings, prices, or provider verification.
- Keep personal data out of uploaded files unless the analysis is authorized and necessary. Prefer minimized or pseudonymized exports.
- Review denominators, missingness, duplicates, date coverage, and other caveats before acting on findings.
- Sandbox outputs are temporary artifacts; download reports that must be retained.
- OpenAI-hosted sandbox resources and model inference incur API charges.
