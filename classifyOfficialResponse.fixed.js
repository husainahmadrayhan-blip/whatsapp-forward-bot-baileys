// Drop-in replacement for classifyOfficialResponse() in bdris-api-client.js.
// Dependencies already present in the original file:
// safeLocation(), redactDiagnosticText(), DEFAULT_BASE_URL.

function classifyOfficialResponse(response, safeUrl) {
  const body = String(response?.text || '');

  const visible = body
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();

  const title = (body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '')
    .replace(/<[^>]*>/g, '')
    .trim()
    .slice(0, 160);

  const url = String(safeUrl || '');
  const low = `${url} ${title} ${visible}`.toLowerCase();
  const pathname = (() => {
    try { return new URL(url, DEFAULT_BASE_URL).pathname.replace(/\/+$/, '') || '/'; }
    catch (_) { return url.split('?')[0].replace(/\/+$/, '') || '/'; }
  })();

  const loginUrl = /\/(?:login|signin|sign-in|auth)(?:\/|$)/i.test(pathname);
  const loginTitle = /\b(?:login|sign.?in|authentication)\b|লগইন\s*(?:করুন|প্রয়োজন|প্রয়োজন)/i.test(title);
  const hasPasswordField = /<input\b(?=[^>]*\btype\s*=\s*["']?password\b)[^>]*>/i.test(body);
  const explicitLoginPrompt =
    /(?:please\s+)?(?:log\s*in|sign\s*in)\s+to\s+continue|অনুগ্রহ করে লগইন করুন|লগইন করে এগিয়ে যান/i.test(visible);

  // Detect a genuine home landing page before generic validation heuristics.
  // The shared BDRIS navigation may contain login/help/required words and
  // unrelated hidden alerts; those must not turn the home page into FORM_VALIDATION.
  const homeUrl = pathname === '/' || /^\/(?:home|index)(?:\.html?)?$/i.test(pathname);
  const homeHeading = /<h[1-3]\b[^>]*>\s*(?:হোম|home)\s*<\/h[1-3]>/i.test(body);
  const homeTitle = /^(?:হোম|home)(?:\s|[-|:]|$)/i.test(title);
  const looksLikeHome = homeUrl || homeHeading || homeTitle;

  // Only explicit, meaningful OTP/security errors outrank a home redirect.
  const otpError =
    /otp.{0,30}(?:expired|invalid|incorrect)|(?:expired|invalid|incorrect).{0,30}otp|ওটিপি.{0,20}(?:ভুল|মেয়াদ)/i.test(visible);
  const csrfError = /csrf|invalid.?token|token.?mismatch|security.?token/i.test(visible);

  let pageKind = 'OTHER';

  if (loginUrl || loginTitle || hasPasswordField || explicitLoginPrompt) {
    pageKind = 'LOGIN_OR_AUTH';
  } else if (csrfError) {
    pageKind = 'CSRF_OR_SECURITY';
  } else if (otpError) {
    pageKind = 'OTP_ERROR';
  } else if (/submitted|সফলভাবে|আবেদনপত্র নম্বর|application number/i.test(visible)) {
    pageKind = 'POSSIBLE_SUBMIT_RESULT';
  } else if (looksLikeHome) {
    pageKind = 'HOME_PAGE';
  } else {
    // Validation must be tied to an actual validation element/message.
    // Avoid matching generic role=alert anywhere in the document.
    const hasValidationElement =
      /class=["'][^"']*(?:invalid-feedback|field-error|validation-error|text-danger|alert-danger)[^"']*["']/i.test(body);
    const hasSpecificValidationText =
      /(?:required field|field.?error|invalid date|is required|ওটিপি.{0,20}(?:ভুল|সঠিক নয়)|(?:নাম|জন্মতারিখ|লিঙ্গ).{0,25}(?:আবশ্যক|সঠিক নয়))/i.test(visible);

    if (hasValidationElement || hasSpecificValidationText) {
      pageKind = 'FORM_VALIDATION';
    } else if (/error|exception|failed|ব্যর্থ/i.test(visible)) {
      pageKind = 'SERVER_ERROR';
    }
  }

  const formActions = [...body.matchAll(/<form[^>]*action=["']([^"']*)["']/gi)]
    .slice(0, 4)
    .map(m => safeLocation(m[1], DEFAULT_BASE_URL));

  const metaRefresh =
    body.match(/<meta[^>]+http-equiv=["']refresh["'][^>]+content=["']([^"']+)["']/i)?.[1] || '';

  return {
    pageKind,
    title,
    formActions,
    metaRefresh: redactDiagnosticText(metaRefresh).slice(0, 200),
    visibleText: redactDiagnosticText(visible).slice(0, 900)
  };
}
