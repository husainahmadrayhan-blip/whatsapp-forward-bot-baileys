# V288 accounting safety update

- Atomic writes and one previous backup for `admin-data.json` and `office-delivery-accounting.json`.
- Fallback to backup if the primary file cannot be parsed.
- Closed daily report snapshots are no longer trimmed to 14 days.
- Office image `received` events are idempotent by WhatsApp message ID.
- Customer service-specific rates stored independently (`application`, `format`, `image`) using `POST /api/delivery-service-rate`.
- Permanent history accessible at `GET /api/delivery-history?period=all`.
- Existing Office DOB matching and Office registry routing are preserved; no blind rewrite.

**Important:** Do not delete the existing `admin-data.json`, `office-delivery-accounting.json`, mapping files, or `office-unmatched-media` when upgrading. These are the source of prior history. The delivery dashboard now exposes separate Application, Format, and Image rate controls for customers; historical events that were never recorded cannot be backfilled. Existing delivered events keep their recorded amounts. Live WhatsApp/BDRIS testing is not possible here.

**Upgrade warning:** ZIP contains example/runtime JSON files. Before extraction, back up the whole old Bot folder. Preserve the live `admin-data.json`, `office-delivery-accounting.json`, `runtime-overrides.json`, office mapping files, and `office-unmatched-media` folder; restore them after extraction before starting the new Bot. Never overwrite real ledgers with ZIP defaults.
