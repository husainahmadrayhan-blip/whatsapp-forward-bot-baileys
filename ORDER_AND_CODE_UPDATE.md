# Order + 6-Digit Code Update

## Six-digit code monitor
Only these exact source IDs are monitored:
- 8801331167629@c.us
- 15990649786380@lid
- 247184477950079@lid

Only standalone exact 6-digit numeric values are counted. Repeats count once per Bangladesh calendar day. Messages from all other IDs are ignored for this counter. Daily report is scheduled for 01:00 Asia/Dhaka. Configure `SIX_DIGIT_CODE_REPORT_RECIPIENTS` or use `ORDER_ADMIN_NUMBERS` as the fallback destination.

## Order System
The order menu supports 13 selections and `/order <service>` aliases. Fixed-price orders require an explicit customer confirmation. Admin/office replies are handled by quoted replies. Customer follow-up messages are accepted for forwarding only when they are a reply to the relevant order conversation.

CDR, Location and IMEI workflows are marked manual-review only and are not automated by this build.
