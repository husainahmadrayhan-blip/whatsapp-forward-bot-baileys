# Baileys Migration Plan / Implementation Notes

## Scope
The original ZIP was inspected as a whole (207 archive entries). The migrated copy keeps the existing business/data/dashboard/OCR/BDRIS files and replaces the WhatsApp transport used by `index.js`.

## Existing `index.js` dependencies identified
- `config.js`
- `runtime_config.js`
- `office_matcher.js`
- `message_classifier.js`
- `text_to_json.js`
- `order_system.js`
- `six_digit_code_monitor.js`
- `identity_counts.js`
- `case_store.js`
- `admin_server.js`
- Node built-ins: `fs`, `path`, `crypto`
- `qrcode-terminal`
- Existing BDRIS/Puppeteer functionality remains untouched.

## Transport replacement
`baileys_transport.js` provides the compatibility boundary consumed by the existing business logic. It uses:
- Baileys `makeWASocket`
- `useMultiFileAuthState`
- `messages.upsert`
- `downloadMediaMessage`
- `sock.sendMessage`
- QR output
- `connection.update` reconnection
- contact/LID mapping from Baileys contact/LID events

No `whatsapp-web.js`, `MessageMedia`, `LocalAuth`, WhatsApp Web Store APIs, Puppeteer WhatsApp page upload, or `client.on(...)` remains in the migrated runtime.

## Identity rules
- Incoming personal chat keeps its Baileys `remoteJid` (`@lid` or phone JID).
- Group chat keeps the exact `@g.us` group ID.
- Configured phone targets are converted to Baileys `@s.whatsapp.net` JIDs at the transport boundary.
- Existing `@lid` targets are preserved as LIDs; they are not guessed into unrelated phone numbers.
- LID-to-phone mappings are populated only from Baileys contact/LID data.

## Media rules
- Incoming image/PDF/document/video is downloaded with Baileys `downloadMediaMessage`.
- Existing OCR/matching/queue logic receives the same `{data,mimetype,filename}` contract it used before.
- Outbound media is converted to a Baileys image/video/document payload and sent with `sock.sendMessage`.
- Business logic still controls when document counters and serials advance; transport failures throw/return failure so callers can avoid counting undelivered media.

## Important verification limit
A real WhatsApp account/session cannot be authenticated from this build environment. Therefore live QR login, live Office delivery, live customer delivery, and live BDRIS `/make` end-to-end delivery are not claimed as tested here. Static syntax, transport adapter behavior, JID/LID handling, text/image/PDF/reply mapping, and the non-WhatsApp regression suite that does not require the old transport can be tested locally.
