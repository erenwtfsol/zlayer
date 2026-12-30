# Mailslot

A slot in your door for money. Payment links and an API that settle ZEC, SOL and USDC into a merchant's own shielded Zcash wallet. Non-custodial: no component can hold or spend funds.

Runs on one Cloudflare Worker with static assets, D1, a one-minute cron and rate limit bindings.

## Verification

| Payment | Who establishes that money arrived | `settled_by` |
| --- | --- | --- |
| ZEC with a viewing key | Mailslot trial-decrypts compact blocks for a one-time address, then waits for 10 confirmations | `viewing_key` |
| ZEC without a key | The merchant, from their own wallet | `merchant` |
| SOL, USDC | NEAR Intents 1Click reports the shielded payout | `near_intents` |

- The browser reduces any viewing key to its external Orchard *incoming* key before upload. The API rejects full viewing keys.
- Keys and addresses are AES-256-GCM encrypted in D1 and erased when a payment closes.
- An incoming key covers a whole account. Zcash has no key for a single address, so merchants should use a separate account.
- The compact block source could withhold or invent blocks. Mailslot does not validate proof of work.

Public API reference and privacy limits: `/docs` on the deployment.

The Cloudflare Worker and D1 database still use the original internal name, `zlayer`. Renaming them would mean moving the database, the secret and the domain.

## Layout

- `zcore/` Rust wrapper over the `orchard` and `zcash_address` crates, built to `public/zcore.wasm`. Used by the Worker and the browser.
- `src/core.ts` payment lifecycle, `src/providers.ts` external services, `src/index.ts` HTTP and cron.
- `public/` static site, no build step.

## Develop

```sh
npm install
printf 'DATA_KEY=%s\n' "$(openssl rand -base64 32)" > .dev.vars
npm run dev
npm test              # needs cargo: tests encrypt real notes for the Worker to decrypt
npm run build:zcore   # only after changing zcore/. Needs the wasm32-unknown-unknown target and wasm-opt
```

## Deploy

`npm run deploy` applies D1 migrations and deploys.

| Name | Type | Required | Purpose |
| --- | --- | --- | --- |
| `DATA_KEY` | Secret | Yes | 32 random bytes, base64. Encrypts stored data and derives manage tokens. Changing it breaks open payments and existing manage links. |
| `ONECLICK_API_KEY` | Secret | No | NEAR Intents partner key. Without it, 1Click adds a 0.25% fee. |
| `ONECLICK_URL`, `COINBASE_URL`, `CHAIN_MAIN_URL`, `CHAIN_TEST_URL` | Variable | Yes | Set in `wrangler.jsonc`. |
