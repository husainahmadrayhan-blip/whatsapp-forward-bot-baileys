# v18 DONE + POLL Update

## Poll
- Real WhatsApp Poll sending now uses a robust 3-step send path: message reply, chat.sendMessage, client.sendMessage.
- Text fallback was removed for the two required confirmation flows, so a failed poll is visible as `POLL_FAILED` instead of silently becoming plain text.
- Dashboard can retry a failed Format confirmation Poll.
- Format confirmation Poll: `Yes, জমা` / `No`.
- Format destination Poll remains editable from Dashboard.
- Office notice Poll: `Yes, Customer-কে পাঠান` / `No`.

## DONE
- Office Image/PDF successful delivery is recorded as `DONE_DOCUMENT`.
- Application completion after the configured document limit is recorded as `DONE_APPLICATION`.
- Customer receives the requested completion message after application documents are complete.
- Dashboard shows a separate DONE count.
- Customer work list shows DONE count.
- Office delivery history shows `DONE` and a working `বাতিল` action.
- Cancel changes the dashboard delivery record to `CANCELLED`. It does not attempt to retract a WhatsApp message that was already delivered.
- Case Management status is updated to `DONE` when an application is completed/delivered.
