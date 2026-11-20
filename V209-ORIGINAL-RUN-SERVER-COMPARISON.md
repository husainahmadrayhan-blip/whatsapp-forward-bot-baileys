# V209: Original LOCAL-DIRECT-FINAL-VERSION restoration

Reference: user-provided LOCAL-DIRECT-FINAL-VERSION.zip (root RUN-SERVER.bat, index.js, server.js, script1.js).
Integrated base: V208.

## Verified regression
- The integrated Make-Server omitted the original eVerify rendered `Location Of the Registered Office` extraction.
- Its office classifier scanned broad page labels/text, potentially treating a union as a City Corporation.
- The original direct location-based Upazila/District parser and post-evaluate mapping were missing.

## Restored verbatim from original index.js
1. eVerify rendered office location capture into `registerOfficeLocation`.
2. Original exact-label District/Upazila extraction and office classification (City/Union/Pourashava).
3. Original `extractGeoFromRegisteredOfficeLocation` helper.
4. Original post-evaluate direct location mapping and registrationOffice preservation.

Existing Gemini, OCR, PDF image library, CAPTCHA, /Verified and WhatsApp integration are left in place. The V208 custom resolver remains defined but is no longer called in this path.

## Original-only components not blindly merged
Original standalone server also has legacy image ZIP and geo helpers. Some are replaced by the integrated permanent image library or are unused. Copying these wholesale risks breaking new features. Original index.html and script1.js are not identical to integrated files. This is a source-level regression repair, not a claim that every historical subsystem was runtime-tested.

## Verification
Node syntax checks for Make-Server/index.js and bot index.js, ZIP CRC verification. Live BDRIS verification and generated PDF comparison require a running authenticated environment and were not performed here.
