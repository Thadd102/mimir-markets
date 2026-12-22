# Stellar network architecture

Mimir runs entirely on **Stellar Testnet**.

| Concern | How it works |
|---|---|
| Smart contracts | `contracts-soroban/mimib-market` and `contracts-soroban/mimir-squad` (Rust/Soroban) |
| Wallet connect | Stellar Wallet Kit (`@creit.tech/stellar-wallets-kit`) — Freighter/xBull/Albedo/Lobstr/Ledger |
| Stake/payout asset | Circle testnet USDC on Stellar (issued asset + trustline) |
| Network fee | Native XLM (account reserve + a small per-operation fee); users fund their own wallet, no sponsor |
| One-tap batching | Asingle Stellar transaction with multiple operations |
| Paid endpoints (x402) | A Stellar-native payment scheme: signed Stellar payment verified/settled via Horizon/Soroban RPC |
| Agent wallets | Stellar keypairs (`G...`/`S...`) |
| Chain reads | Soroban RPC `getEvents` |

**One deliberate exception:** XMTP messaging (`lib/xmtp/identity.ts`) needs its own
protocol-level signing identity that isn't Stellar-shaped. That identity is
- internal-only, never surfaced to the user, and never touches a Mimir contract
  or any trading path — it exists solely to satisfy XMTP's own auth handshake.

This document is the reference for the current architecture; the guardrail in
`scripts/check-forbidden-terms.mjs` keeps it that way.

## Environment doctor

Before running the web app or any worker, diagnose your local `.env.local`

with the doctor script:

```bash

npx tsx scripts/doctor.ts                 # checks .env.local

npx tsx scripts/doctor.ts --env=.env.example

```

The doctor is a pure checker (`lib/env-doctor.ts`, unit-tested in

`tests/node/env-doctor.test.ts`) that the CLI in `scripts/doctor.ts` feeds a

parsed `.env` body. It validates:

- Stellar strkey shapes — account addresses (`G…`), secret seeds (`S…`) and

  Soroban contract ids (`C…`), each 56 base32 characters — for the variables

  the web app, the oracle and market-creator workers, the deploy tooling and

  the paid x402 endpoints actually read (`ORACLE_SECRET`/`ORACLE_PUBLIC`,

  `CREATOR_SECRET`/`CREATOR_PUBLIC`, `STELLAR_DEPLOYER_*`, `STELLAR_ORACLE_*`,

  `SELLER_ADDRESS`, `X402_NETWORK`, …), plus any `*_PUBLIC`/`*_ADDRESS`/

  `*_SECRET` slot such as the council persona and trader wallets.

- Network consistency: `NEXT_PUBLIC_STELLAR_NETWORK` must agree with

  `NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE`, and `STELLAR_NETWORK` (the

  worker/tooling selector) with `STELLAR_NETWORK_PASSPHRASE` when set.

  Accepted pairs are `testnet` → `Test SDF Network ; September 2015`,

  `local` → `Standalone Network ; February 2017`, and the mainnet passphrase

  recorded in `lib/env-doctor.ts`.

- Shared-secret strength (`PASS_SECRET`, `CRON_SECRET`) using the same rule as

  `lib/ops/secrets.ts`: missing is a failure, a short or placeholder value is

  a warning outside production.

It prints a pass/warn/fail table keyed by variable name. It never echoes a

value — not a seed, not an API key, not a shared secret — and exits non-zero

when any check fails, so it can be used in CI or as a pre-flight step.
