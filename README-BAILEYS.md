# WhatsApp Forward Bot — Baileys Edition

## Run

1. Extract this project to a new folder. Do not overwrite the original project.
2. Install Node.js 20+.
3. Run:

```bash
npm install
node index.js
```

4. On first run, scan the printed QR code with the WhatsApp account used by the bot.
5. Baileys stores persistent multi-file authentication under `auth_info_baileys/` (or the path configured by `BAILEYS_AUTH_DIR`). Keep that directory between restarts.

## Existing services

- The existing Admin Dashboard remains on `127.0.0.1:8787` unless its existing configuration changes it.
- The existing BDRIS AutoFill server remains the `/make` backend. Set `BDRIS_AUTOFILL_URL` if the server is not at its configured/default address.
- OCR, Office configuration, application stores, wallet files, JSON data, runtime overrides and dashboard assets are retained.

## Media transport

Incoming media is received through Baileys `messages.upsert` and downloaded with `downloadMediaMessage`. Outgoing image/PDF/document/video payloads are sent through the Baileys socket's `sendMessage`.

The transport preserves the existing business-layer media shape (`data`, `mimetype`, `filename`) so the existing OCR, duplicate, DOB, Office, serial and delayed-document logic can continue to operate without WhatsApp Web objects.

## LID handling

- Baileys `@lid` JIDs are preserved when they are the known chat target.
- Phone-number targets are normalized to Baileys `@s.whatsapp.net` JIDs at the transport boundary.
- LID-to-phone mapping is learned from Baileys contact/LID mapping events.
- The migration does not guess an unrelated phone number for an unresolved LID.

## Tests

Run the migration-safe smoke/regression set with:

```bash
npm test
```

The test command covers the Baileys transport adapter plus the existing parser/message-classifier/pattern-library tests.

A full live WhatsApp test requires a real account and QR authentication and cannot be performed automatically in a non-WhatsApp build environment.

## Important

This is a separate Baileys edition. The original project is preserved separately as a backup archive. Do not copy the old `.wwebjs_auth` session into this project; Baileys uses its own multi-file auth directory.
