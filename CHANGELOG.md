# Changelog

## 0.3.0 — 2026-12-31

- Moved webhook processing from `ctx.waitUntil` to Cloudflare Queues.
- Added durable per-round/per-agent state in D1 and a dead-letter path for repeated failures.
- Added atomic inbound update claiming with a short recovery lease.
- Persisted model replies before Telegram delivery; avoided blind retries when provider or Telegram outcomes are uncertain.
- Corrected the xAI Responses API endpoint to `api.grok.com`.
- Removed `drop_pending_updates` from webhook registration.
- Enforced webhook body size using actual bytes instead of trusting `Content-Length`.
- Expanded the tests to cover SQLite migrations, queue handoff, deduplication, retries, and sequential multi-agent context.

### Verification and delivery hardening
- Persist inbound webhook claims with a time-limited lease and atomically reclaim expired work.
- Add SQLite-backed integration tests for webhook ingestion, duplicate delivery, round sequencing, and deletion behavior.
- Add a minimal GitHub Actions workflow to run the test suite on pushes and pull requests.
