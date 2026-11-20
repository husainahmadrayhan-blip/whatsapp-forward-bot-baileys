'use strict';

const ENDPOINT = 'https://api.udcsheva.com/sendotp.php';

function cleanText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, 260);
}

/**
 * Send the OTP using the same UDC endpoint and form contract used by the
 * working Chrome Extension. This sends exactly one request for each explicit
 * WhatsApp phone-number submission. BDRIS OTP verification and JSON submit
 * remain separate server-side API steps.
 */
async function sendUdcOtp({ phone, context = {}, fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('Fetch API পাওয়া যায়নি');
  const digits = String(phone || '').replace(/\D/g, '').replace(/^০-৯$/, '');
  const local = digits.startsWith('880') ? digits.slice(2) : digits;
  if (!/^01[3-9]\d{8}$/.test(local)) {
    throw new Error('সঠিক ১১ সংখ্যার বাংলাদেশি মোবাইল নম্বর পাওয়া যায়নি');
  }
  const formattedPhone = digits.startsWith('880') ? `+${digits}` : `+88${local}`;
  const body = new URLSearchParams({
    phone: formattedPhone,
    appType: 'BIRTH_REGISTRATION_APPLICATION',
    relation: context.relation || 'SELF',
    applicantName: context.applicantName || '',
    applicantBrn: context.applicantBrn || '',
    applicantDob: context.applicantDob || '',
    officeAddressType: context.officeAddressType || 'BIRTHPLACE',
    personNameBn: context.personNameBn || '',
    personNameEn: context.personNameEn || '',
    fatherNameEn: context.fatherNameEn || '',
    motherNameEn: context.motherNameEn || '',
  });

  let response;
  let responseText = '';
  try {
    response = await fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'Accept': 'application/json, text/plain, */*',
      },
      body: body.toString(),
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'follow',
    });
    responseText = await response.text().catch(() => '');
  } catch (cause) {
    const error = new Error(`UDC OTP network error: ${cause?.message || cause}`);
    error.code = 'OTP_NETWORK';
    throw error;
  }

  let payload = null;
  try { payload = responseText ? JSON.parse(responseText) : null; } catch (_) {}
  const serverMessage = cleanText(
    payload?.message || payload?.error || payload?.detail || payload?.statusMessage ||
    (responseText && !payload ? responseText.replace(/<[^>]*>/g, ' ') : '')
  );
  const rejectedByBody = payload?.success === false || payload?.ok === false ||
    payload?.status === 'error' || /\b(invalid|failed|failure|error|rejected|not sent)\b|ভুল|ব্যর্থ|পাঠানো হয়নি|পাঠানো যায়নি/i.test(serverMessage);

  if (!response.ok || rejectedByBody) {
    const error = new Error(`[UDC_OTP_RESPONSE] ${serverMessage || `OTP API HTTP ${response.status}`}`);
    error.code = response.status === 429 || /limit|exceed|maximum|too many|সীমা|লিমিট|সর্বোচ্চ/i.test(serverMessage)
      ? 'OTP_LIMIT' : 'OTP_UNCONFIRMED';
    error.httpStatus = response.status;
    throw error;
  }

  return {
    ok: true,
    providerRequest: true,
    status: 'accepted',
    httpStatus: response.status,
    serverMessage: serverMessage || 'OTP API request accepted',
  };
}

module.exports = { ENDPOINT, sendUdcOtp };
