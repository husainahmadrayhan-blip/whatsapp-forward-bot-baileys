# FINAL BOT REQUIREMENTS

## Application flow
1. A real Application Number starts a new Application session.
2. Application Number may arrive before documents, or together with a document.
3. Required application fields are collected through the existing prompt/reply flow.
4. The existing application-to-office routing remains unchanged.
5. A new Application Number ends the previous Application session for the same customer/group.
6. A Format ends the active Application session for the same customer/group.
7. After documents are submitted, the Application session remains active until a new Application Number or Format.

## Documents
8. Valid application documents are image/PDF only.
9. Maximum is 6 documents per Application.
10. Documents are NOT held until 6. Each accepted document is sent to the Office immediately.
11. Document 1, 2, 3 ... 6 are numbered in arrival/submission order.
12. One Office serial is reserved for the Application and reused for every document.
13. Duplicate media must not be forwarded twice.
14. After each successful document, the customer gets an immediate progress message showing the submitted document count, Application Number, and Office serial.
15. Office document caption must be exactly the serial + Application Number + `Documents`; birth date is not included.
16. Bot document log continues to record the document media.
17. After 6/6, no extra session-over message is sent; the session remains active.

## Format flow
18. Format detection has priority over pending Application handling when no Application Number is present.
19. Application Number always has priority over Format detection.
20. Format text gets a `জাম-XX` serial and is sent to the configured Format Group.
21. Following Format media is sent to the Format Group while that Format session is active.
22. After successful Format document submission, the Format session ends.
23. A later Application Number starts a fresh Application session.
24. Format media must never be attached to an old Application session.
25. No misleading `SESSION OVER` text is sent to the customer just because an Application is waiting for documents.

## Reliability / existing systems
26. WhatsApp LID serialized message ID compatibility remains enabled.
27. Media download retries and native-forward fallback remain enabled.
28. Office image matching remains enabled.
29. Order, JSON, OCR/Geo and existing routing systems are preserved, not rewritten.
30. `whatsapp-web.js` remains pinned to 1.34.6.
31. Office serial is counted separately per Office and Dhaka date.
32. Customer submission counting remains available for daily reporting.

## Exact office/customer messaging
33. Office header remains the existing Application Number/Name/DOB/Office text.
34. Office media caption is only:
   `ক্রমিক: 01`
   `<Application Number> Documents`
   It does not include the birth date or `1/6`, `2/6`, etc.
35. Customer gets the document progress immediately after each successful document.
36. The customer progress includes the Office serial and today's Office submission count.
37. Format serial is `জাম-01`, `জাম-02`, ... globally per Dhaka day.


FINAL PATCH 2026-08-27:
- One application header is sent to Office once, prefixed with জমা-XX.
- Customer receives application acceptance with আজকের জমা-XX.
- Per-document Office text header is removed. Office media caption is exactly "APPLICATION Documents".
- Customer receives only short document progress: "📄 ডকুমেন্টস N জমা হয়েছে।"
- Same application keeps one Office serial; new application gets a new serial.
- Certificate delivery keeps completion message as media caption with ১/২ or ২/২ and retries media delivery once.
- Bengali shorthand "জুন ৩" maps to ZON_03.
