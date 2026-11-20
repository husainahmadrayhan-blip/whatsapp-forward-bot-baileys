BDRIS eVerify Registered Office Location Diagnostic
====================================================

PURPOSE
-------
This diagnostic is ONLY for finding why District / Upazila is not reaching the
Auto Fill field. The diagnostic source is the eVerify page itself:

  eVerify -> Location Of the Registered Office -> server/client -> BDRIS field

It does NOT use NextSoft as the diagnostic source, does NOT use permanent address
as the diagnostic source, and does NOT perform a Geo JSON lookup for the report.

HOW TO RUN
----------
1. Extract this folder.
2. Run GEO-DEBUG-CMD.bat.
3. Keep the CMD window open.
4. Open the local Auto Fill app.
5. Perform the normal Auto Fill/eVerify search.
6. Copy the complete block beginning with:

   ================ GEO DEBUG =================

   and ending with:

   =============== END GEO DEBUG ===============

7. Send that complete block back.

WHAT THE REPORT CHECKS
----------------------
- Exact visible eVerify "Location of the Register office" text
- Registration Office text
- District / Upazila / Union / Pourashava / City rows present in eVerify
- The value returned to the browser
- The target HTML field #in_upazilaPouroshavaUnion
- Value before and after Auto Fill
- Whether the returned value was lost before DOM assignment

IMPORTANT
---------
This package is diagnostic-first. Do not change the output based on guesses.
The report will identify the failing stage before the actual fix is applied.
