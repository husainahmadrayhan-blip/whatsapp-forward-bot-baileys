# V153 UDC OTP + Sequential Document Fix

## OTP behavior
- OTP delivery now calls the same provider endpoint used by the working Extension: `https://api.udcsheva.com/sendotp.php`.
- It sends one `POST` request with `application/x-www-form-urlencoded; charset=UTF-8`.
- Form fields are kept aligned with Extension `content.js`: `phone` (`+88` format), `appType`, `relation`, `applicantName`, `applicantBrn`, `applicantDob`, `officeAddressType`, `personNameBn`, `personNameEn`, `fatherNameEn`, `motherNameEn`.
- The BDRIS verification step remains the original server-side `POST /api/otp/verify` contract. After `isVerified === true`, the application JSON fields are submitted to the BDRIS application endpoint. The UDC send request is not replaced with BDRIS `/api/otp/sent`.
- No OTP, phone number, cookie or CSRF value is written into `.env` or test output.

## Document behavior
- The images already collected for the first document are retained as the first prepared document and uploaded through the API after the API session is initialized.
- The first prepared document is uploaded only once. If its upload does not return an attachment ID, the workflow stops and does not ask for document 2.
- After the first document upload succeeds, WhatsApp asks for the second document.
- The second document is uploaded when the user sends it. It is not auto-uploaded by duplicating the first image or by silently sending the generated certificate as document 2.
- The Extension-derived document type mapping and multipart field name are unchanged.

## Tests
Run:

```bash
npm run test:api-only
```

Additional tests:
- `udc-otp-client.test.js`: provider endpoint, method, content type, exact form fields, phone formatting, rejection handling.
- `sequential-document-flow.test.js`: UDC provider wiring, BDRIS verify/submit preservation, first document reuse, second-document prompt ordering.

These are local contract/static/mock tests. They do not establish live provider delivery or live BDRIS upload/submit success.
