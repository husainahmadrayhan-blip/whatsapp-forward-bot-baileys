# Multi-Source Final Test Report

## Scope
The same Application/Document rules are applied to exactly these four auto-routing sources:

1. 120363429732077636@g.us
2. 120363144852894107@g.us
3. 120363429304136711@g.us
4. 26114021924982@lid

For these sources the bot does not ask the customer for an Office name. The default routing Office is ZON_09; an explicit Zone in the Application data can still override the default.

## Required behavior verified
- Application Number before Document
- Document before Application is held, never sent alone
- Application Number + Name + DOB can be completed across separate messages
- A valid completed Application is sent to Office once, with one reserved serial
- Each Document is sent immediately, without waiting for six
- Same Application keeps the same Office Serial
- Maximum 6 Documents; 7th is blocked
- Multiple Applications do not auto-claim an untagged Document
- Explicit Application Number mention routes a Document to that Application
- Duplicate message/document is not submitted twice
- Name and DOB follow-up parsing remains enabled
- Bengali DOB formats remain supported
- Format messages keep priority and do not leak into Application/Document flow
- Office certificate Image/PDF matching and customer delivery caption remain enabled

## Automated results
ALL COMPLETE BASE INTEGRATION TESTS PASS
ALL AUTO OFFICE ROUTING TESTS PASS
ALL MULTI-SOURCE FLOW TESTS PASS
ALL 200 VARIANT CASES PASS
ALL MESSAGE CLASSIFIER TESTS PASS
ALL PATTERN LIBRARY TESTS PASS
ALL CERTIFICATE TESTS PASS
ALL AUTO OFFICE NUMERIC TESTS PASS
SIX-DIGIT CODE MONITOR TESTS PASS
ORDER SYSTEM TESTS PASS
ALL 1000 VARIANT CASES PASS
