# Web Control Center v8

## What changed

1. **Persistent data**: operational data is stored outside the extracted ZIP under the user's home directory in `.whatsapp-forward-bot-data`. A new ZIP does not overwrite the previous dashboard data, mappings, rules, counts, cases, order data, six-digit data, office-match data, or WhatsApp LocalAuth session. Existing local files are migrated automatically on first run.
2. **Customer directory**: customers are registered from accepted Format/Application activity. Personal and Group identities remain separate. A resolved phone number is stored when WhatsApp exposes it for an @lid contact.
3. **Format confirmation**: when `FORMAT_CONFIRMATION_ENABLED=true`, a customer Format first becomes Pending and the bot asks for `Yes/No`. A Zone can be supplied as `Zon-09`, `Zon-07`, `Zon-08`, `Zon-06`, etc. Only `Yes` counts the Format and sends it to the configured Format Office. `No` cancels it.
4. **Office image/PDF stale protection**: Office certificate matching is still DOB-first, with name optional, but records older than `OFFICE_MATCH_MAX_AGE_MS` are ignored. Default is 4 days and is editable in the Web rules panel.
5. **Dashboard**: Pending Format queue, customer phone/ID, Zone, Format/Application/Document counts, and the existing editable configuration remain available.

## Run

```bash
node index.js
```

Admin panel:

```text
http://127.0.0.1:8787
```

## Persistent location

Default:

```text
%USERPROFILE%/.whatsapp-forward-bot-data
```

on Windows, or:

```text
~/.whatsapp-forward-bot-data
```

on Linux/macOS.

You can override it with `BOT_DATA_DIR` before starting the bot.
