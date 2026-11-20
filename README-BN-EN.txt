V153 HOME REDIRECT CLASSIFIER PATCH

This patch is based on the bdris-api-client.js excerpt uploaded in the chat.

Problem found:
1. FORM_VALIDATION is evaluated before HOME_PAGE.
2. A broad alert/validation heuristic can classify a home landing page as FORM_VALIDATION.
3. submitApplication() calculates diagnostics.rejectionReason for HOME_PAGE, but the thrown
   BdrisApiError message still uses only parsed.error or the generic message. Therefore the
   useful home-redirect explanation may not reach the WhatsApp display layer.

Apply:
1. Open bdris-api-client.js.
2. Replace the complete existing classifyOfficialResponse() function with the function
   in classifyOfficialResponse.fixed.js.
3. In submitApplication(), replace the BdrisApiError throw message with:

   const userReason = diagnostics.rejectionReason || parsed.error ||
     `final submit not confirmed by official response (POST HTTP ${submitStatus}, final HTTP ${finalStatus})`;

   throw new BdrisApiError(ERR.SUBMIT_REJECTED, userReason,
     { ...diagnostics, snippet });

Important:
- This patch does NOT claim OTP was wrong.
- A redirect to the home page is reported as HOME_PAGE with an unknown rejection reason
  unless the official response contains an explicit OTP/security/validation error.
- It does not bypass authentication or treat HTTP 200 as success.
- This is a source patch only, not a complete runnable V153 project ZIP.
- Run the project's existing tests after applying. Live BDRIS behavior has not been tested.
