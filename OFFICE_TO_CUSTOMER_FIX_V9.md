# Office -> Customer Delivery Fix v9

## Root cause fixed
`ZON_03` was present as an Office WhatsApp LID mapping (`26114021924982@lid`) but it was missing from `OFFICE_IMAGE_MATCHING_OFFICE_IDS`. Therefore an Office image/PDF could fall through to the Customer document pipeline.

## New behavior
1. Resolve the incoming source as an Office first.
2. All configured Offices are eligible for Office image/PDF matching, including ZON_03.
3. Office media never falls through to Customer document intake.
4. Office DOB is normalized and matched against saved customer applications.
5. Customer name is optional. Exact DOB is the ownership key.
6. If DOB cannot be read or no customer match exists, the Office media is consumed as an Office event instead of being misrouted as a customer document.

## Known Office mapping in this package
- `26114021924982@lid` -> `ZON_03`

## Validation
- `node --check index.js` PASS
- `node --check office_matcher.js` PASS
- `node office_source_priority_test.js` PASS
- `node certificate_match_test.js` PASS (test process later remains alive because the bot test harness starts the server)
