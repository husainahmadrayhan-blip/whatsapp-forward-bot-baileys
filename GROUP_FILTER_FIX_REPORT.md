# Group Traffic Filter Fix

## Problem
Ordinary WhatsApp group messages were entering the bot event bridge and producing `message_create`, `NEW MESSAGE`, `getChat`, and `GROUP DETECTED` processing/logs even when the group was not a configured bot/work group.

## Fix
- Added an explicit configured-group allowlist built from `MAIN_GROUP_ID`, `FORMAT_GROUP_ID`, `DOCUMENT_LOG_GROUP_ID`, `WORK_GROUP_IDS`, and `AUTO_OFFICE_ROUTING_SOURCES` group IDs.
- Unconfigured `@g.us` messages are rejected at the incoming event boundary before message-id tracking or `handleIncomingMessage()`.
- `message_create` debug logging is also skipped for unconfigured groups.
- Configured groups continue through the existing application/document/office flows unchanged.
- Personal chats are unaffected.

## Test
`node group_filter_test.js`

Result: **ALL GROUP FILTER TESTS PASS**
