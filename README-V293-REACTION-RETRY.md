# V293 Reaction Office Delivery Retry

- Reaction on successfully submitted application now persists progress after office details and after each confirmed document send.
- If office number/profile is missing, reaction remains pending for a new reaction after configuration.
- On a retry, previously confirmed office details and documents are skipped; changed office target after partial delivery is blocked.
- Completed reaction entries are retained within the existing three-day mapping window to prevent duplicate forwarding.
- Office-return registrar completion is recorded and required before marking delivery completed.
- Missing cached document files cause a visible error rather than silent success.

Important limitations: WhatsApp send acknowledgments are not proof of recipient receipt. A crash between a WhatsApp send and writing the acknowledgment may still result in a duplicate on retry. The existing 3-day reaction retention remains. No live WhatsApp test was performed.

Before upgrading: back up all existing auth/session, runtime JSON, accounting, office registry and pending document directories. Do not overwrite live data with ZIP sample data.
