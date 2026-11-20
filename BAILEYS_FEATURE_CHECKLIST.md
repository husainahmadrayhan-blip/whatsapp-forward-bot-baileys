# Baileys Feature Checklist

| Feature | Implementation | Local verification | Live WhatsApp verification |
|---|---|---|---|
| Application number + DOB parser | Preserved in `index.js` | Existing parser/regression tests | Not available here |
| Office/Zone routing | Preserved | Existing routing tests | Not available here |
| 1/6 document queue | Preserved | Existing logic tests | Not available here |
| Delayed documents | Preserved | Existing delayed-flow tests | Not available here |
| DOB OCR matching | Preserved via `office_matcher.js` | Existing certificate tests | Not available here |
| Duplicate document protection | Preserved | Existing regression tests | Not available here |
| Office serial system | Preserved | Existing serial tests | Not available here |
| Configured Office numbers | Preserved from config/runtime files | Static/config checks | Not available here |
| `/make` BRN + DOB | Preserved | Syntax/static inspection | Not available here |
| `/make` BDRIS API | Preserved | Source inspection | Not available here |
| `/make` CAPTCHA image | Baileys image send adapter | Transport unit test | Not available here |
| `/make` CAPTCHA response | Preserved | Syntax/static inspection | Not available here |
| Bangla + English address | Preserved | Existing logic tests | Not available here |
| `/make` PDF generation | Preserved | Syntax/static inspection | Not available here |
| `/make` PDF delivery | Baileys document send adapter | Transport unit test | Not available here |
| Wallet/account/balance | Preserved | Existing project tests where applicable | Not available here |
| Admin dashboard | Preserved | Existing server/static inspection | Not available here |
| Runtime config reload | Preserved | Source inspection | Not available here |
| LID/phone mapping | Baileys contact + LID mapping adapter | Transport unit test | Not available here |
| Image/PDF/document/video forwarding | Baileys media adapter | Image/PDF unit test; video payload path implemented | Not available here |
| Persistent multi-file auth | `useMultiFileAuthState` | Source inspection | Not available here |
| QR login | `connection.update` QR handler | Source inspection | Not available here |
| Reconnection | `connection.update` close/restart | Source inspection | Not available here |
| `messages.upsert` | Implemented | Static inspection | Not available here |
| No whatsapp-web.js transport | Removed from runtime/package dependency | Static scan | N/A |
