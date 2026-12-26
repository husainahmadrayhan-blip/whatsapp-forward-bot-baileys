import React, { useEffect, useState } from 'react';
import './direct-apply.css';

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('ফাইল পড়া যায়নি'));
    reader.readAsDataURL(file);
  });
}

async function imageToJpegBase64(file) {
  const mime = String(file.type || '').toLowerCase();
  const isJpeg = mime === 'image/jpeg' || mime === 'image/jpg' || /\.jpe?g$/i.test(file.name || '');
  if (isJpeg && file.size <= 1024 * 1024) {
    return fileToBase64(file);
  }
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    let scale = 1;
    let w = bitmap.width;
    let h = bitmap.height;
    const maxDim = 2200;
    if (Math.max(w, h) > maxDim) {
      scale = maxDim / Math.max(w, h);
      w = Math.max(1, Math.round(w * scale));
      h = Math.max(1, Math.round(h * scale));
    }
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bitmap, 0, 0, w, h);
    let quality = 0.88;
    let blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', quality));
    while (blob && blob.size > 980 * 1024 && quality > 0.45) {
      quality -= 0.08;
      blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', quality));
    }
    if (!blob) throw new Error('ছবি JPG-এ রূপান্তর করা যায়নি');
    const converted = new File([blob], (file.name || 'doc').replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
    return fileToBase64(converted);
  } finally {
    bitmap.close?.();
  }
}

function validateData(d) {
  if (!d || typeof d !== 'object') return { ok: false, missing: ['সম্পূর্ণ JSON'], validDob: false, gender: false };
  const req = [
    'person.firstNameEn', 'person.birthDate', 'person.gender',
    'father.nameEn', 'mother.nameEn',
    'birthPlace.district', 'birthPlace.upazila',
    'permanentAddress.district', 'permanentAddress.upazila',
    'presentAddress.district', 'presentAddress.upazila'
  ];
  const get = p => p.split('.').reduce((v, k) => v?.[k], d) ?? '';
  const missing = req.filter(p => !String(get(p)).trim());
  const dob = String(d.person?.birthDate || '').trim();
  const validDob = /^(\d{2}[/-]\d{2}[/-]\d{4}|\d{4}-\d{2}-\d{2})$/.test(dob);
  const gender = ['MALE', 'FEMALE', 'THIRD_GENDER'].includes(String(d.person?.gender || '').toUpperCase());
  return { missing, validDob, gender, ok: !missing.length && validDob && gender };
}

function formatBdrisError(error) {
  const detail = String(error?.message || error || 'BDRIS request failed').trim();
  if (/The resource cannot be found|Requested URL:|HTTP\s*404|BDRIS_SEARCH_ROUTE_404|Server Error in .{0,30}Application|HTTP\s*5\d\d|internal server error|bad gateway|gateway timeout|service unavailable|temporarily unavailable/i.test(detail)) {
    return `⚠️ BDRIS মূল সার্ভারে সাময়িক সমস্যা হচ্ছে।\n${detail}\n\n🔗 BDRIS সার্ভার নিজে পরীক্ষা করুন: https://everify.bdris.gov.bd/UBRNVerification/Search

সার্ভার ঠিক হলে আবার চেষ্টা করবেন। এখন অপেক্ষা করুন; এই আবেদনটি সম্পন্ন হয়নি।`;
  }
  return detail;
}
export default function WebDirectSubmit({ data, raw = '', approved, officeMode }) {
  const [session, setSession] = useState(null);
  const [queue, setQueue] = useState({ parent: null, medical: null });
  const [stepLogs, setStepLogs] = useState([]);
  const [officeAddressType, setOfficeAddressType] = useState('PERMANENT');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [phone, setPhone] = useState('');
  const [otp, setOtp] = useState('');
  const [submitConfirm, setSubmitConfirm] = useState(false);
  const [result, setResult] = useState(null);

  const v = validateData(data);

  useEffect(() => {
    if (!officeMode) return;
    setOfficeAddressType(officeMode === 'all' || officeMode === 'birthPresent' ? 'BIRTHPLACE' : 'PERMANENT');
  }, [officeMode]);

  useEffect(() => {
    setSession(null);
    setQueue({ parent: null, medical: null });
    setStepLogs([]);
    setResult(null);
    setError('');
    setStatus('');
    setPhone('');
    setOtp('');
    setSubmitConfirm(false);
  }, [data?.person?.firstNameEn, data?.person?.birthDate]);

  async function ensureSession() {
    if (session?.id) return session;
    const cr = await fetch('/api/direct-apply/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data, raw: String(raw || ''), consent: true })
    });
    const cj = await cr.json();
    if (!cr.ok) throw new Error(cj.error || 'সেশন তৈরি হয়নি');
    const rr = await fetch('/api/direct-apply/review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: cj.id, data, raw: String(raw || ''), consent: true })
    });
    const rj = await rr.json();
    if (!rr.ok) throw new Error(rj.error || 'Review সেভ হয়নি');
    setSession(rj);
    return rj;
  }

  async function handleQueueFile(kind, file) {
    if (!file) return;
    if (!approved || !v.ok) {
      setError('আগে উপরের ফর্মের তথ্য যাচাই করে চেকবক্সে টিক দিন');
      return;
    }
    setBusy(true);
    setError('');
    setStatus(`${kind === 'parent' ? 'ডকুমেন্ট ১ (পিতা/মাতা)' : 'ডকুমেন্ট ২ (হাসপাতাল/প্রত্যয়ন)'} Queue-তে নেওয়া হচ্ছে…`);
    try {
      const active = await ensureSession();
      const encoded = await imageToJpegBase64(file);
      const jpegName = file.name.replace(/\.[^.]+$/, '') + '.jpg';
      const res = await fetch('/api/direct-apply/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: active.id,
          kind,
          filename: jpegName,
          contentType: 'image/jpeg',
          dataBase64: encoded
        })
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'Queue upload ব্যর্থ');
      setQueue(prev => ({
        ...prev,
        [kind]: { filename: jpegName, size: j.size, stage: j.currentStage }
      }));
      setStatus(`✅ ${jpegName} Queue-তে সংরক্ষিত হয়েছে`);
    } catch (e) {
      setError(formatBdrisError(e));
      setStatus('');
    } finally {
      setBusy(false);
    }
  }

  async function startPlaywrightAndUpload() {
    if (!session?.id || !queue.parent || !queue.medical) return;
    setBusy(true);
    setError('');
    setStatus('Bot-এর Playwright ইঞ্জিনে JSON পাঠানো হচ্ছে: ফর্ম ফিলাপ → ২টি ডকুমেন্ট আপলোড → Preview পেজ খোলা হচ্ছে…');
    try {
      const res = await fetch('/api/direct-apply/browser/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: session.id, officeAddressType })
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'Playwright / Document upload ব্যর্থ');
      setSession(prev => ({ ...prev, ...j }));
      if (Array.isArray(j.stepLogs)) setStepLogs(j.stepLogs);
      setStatus('✅ ২টি ডকুমেন্ট আপলোড সম্পন্ন এবং BDRIS Preview/OTP পেজ প্রস্তুত। এখন মোবাইল নম্বর দিন।');
    } catch (e) {
      setError(formatBdrisError(e));
      setStatus('');
    } finally {
      setBusy(false);
    }
  }

  async function sendOtp() {
    if (!session?.id || !session?.documentsUploaded || !phone.trim()) return;
    setBusy(true);
    setError('');
    setStatus('BDRIS-এ OTP অনুরোধ পাঠানো হচ্ছে…');
    try {
      const res = await fetch('/api/direct-apply/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: session.id, phone: phone.trim() })
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'OTP পাঠানো ব্যর্থ');
      setSession(prev => ({ ...prev, otpSent: true, stage: j.stage, state: j.state }));
      setStatus('✅ ' + (j.serverMessage || 'মোবাইলে OTP পাঠানো হয়েছে। কোডটি নিচে বসান।'));
    } catch (e) {
      setError(formatBdrisError(e));
      setStatus('');
    } finally {
      setBusy(false);
    }
  }

  async function submitFinal() {
    if (!session?.id || !session?.otpSent || !otp.trim() || !submitConfirm) return;
    setBusy(true);
    setError('');
    setStatus('OTP যাচাই ও চূড়ান্ত আবেদন Submit হচ্ছে…');
    try {
      const res = await fetch('/api/direct-apply/application/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: session.id, otp: otp.trim(), confirmSubmit: true })
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'Final submit ব্যর্থ');
      setResult(j);
      setSession(prev => ({ ...prev, state: 'completed', applicationNumber: j.applicationNumber }));
      setStatus('✅ আবেদন সফলভাবে জমা হয়েছে! Application No: ' + (j.applicationNumber || 'CONFIRMED'));
    } catch (e) {
      setError(formatBdrisError(e));
      setStatus('');
    } finally {
      setBusy(false);
    }
  }

  async function closeBrowser() {
    if (!session?.id) return;
    setBusy(true);
    setError('');
    try {
      await fetch('/api/direct-apply/browser/close', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: session.id })
      });
      setSession(prev => (prev ? { ...prev, browserClosed: true, state: 'closed' } : null));
      setStatus('Playwright সেশন বন্ধ করা হয়েছে');
    } catch (e) {
      setError(formatBdrisError(e));
    } finally {
      setBusy(false);
    }
  }

  const docsReady = Boolean(queue.parent && queue.medical);
  const previewReady = Boolean(session?.documentsUploaded && session?.previewReady);
  const previewShot = result?.finalScreenshot || session?.previewScreenshot || '';

  return (
    <section className="panel section direct-apply-panel">
      <div className="panel-head">
        <h2>🚀 সরাসরি ওয়েব আবেদন (Bot Playwright JSON)</h2>
        <span>{session?.state || (approved ? 'Queue প্রস্তুত' : 'অনুমোদনের অপেক্ষায়')}</span>
      </div>

      <p className="muted">
        বটের মতোই পুরো JSON (<code>applicant</code>, <code>officeType</code>, <code>__botSessionKey</code>, <code>__botJid</code>, <code>__nameModifier</code>, <code>__tileSlot</code>-সহ) অনুমোদন করার পর ২টি ডকুমেন্ট Queue-তে দিন এবং Playwright দিয়ে ফর্ম পূরণ ও আপলোড শুরু করুন।
      </p>

      {!approved && (
        <p className="warning">
          ⚠️ আগে উপরের “আমি মূল লেখা, নাম, জন্মতারিখ ও ঠিকানা মিলিয়ে দেখেছি” চেকবক্সে টিক দিন।
        </p>
      )}

      {approved && !v.ok && (
        <p className="error">
          অসম্পূর্ণ তথ্য: {v.missing.join(', ')} {!v.validDob ? '· জন্মতারিখ ফরম্যাট ঠিক নেই' : ''} {!v.gender ? '· লিঙ্গ নির্বাচন করুন' : ''}
        </p>
      )}

      {session?.id && (
        <div className="direct-meta">
          <span>Session: <code>{session.id.slice(0, 8)}</code></span>
          <span>Stage: <code>{session.stage || session.currentStage || 'ready'}</code></span>
          {session.geoResolved > 0 && <span>Geo Resolved: <code>{session.geoResolved}/3</code></span>}
          {session.applicationNumber && <span>Application No: <code>{session.applicationNumber}</code></span>}
        </div>
      )}

      {stepLogs.length > 0 && (
        <div className="direct-step">
          <h3>ধাপ লগ (Console / Step Trace)</h3>
          <pre className="api-preview" style={{ maxHeight: 180, overflowY: 'auto' }}>{stepLogs.join('\n')}</pre>
        </div>
      )}

      <div className="direct-step">
        <h3>ধাপ ১: ২টি ডকুমেন্ট Queue-তে যুক্ত করুন (JPG/PNG/WEBP → Auto JPEG)</h3>
        <div className="direct-fields">
          <label>
            ডকুমেন্ট ১ (পিতা/মাতা/সনদ)
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              disabled={!approved || !v.ok || busy || previewReady}
              onChange={e => handleQueueFile('parent', e.target.files?.[0])}
            />
            <small>{queue.parent ? `✅ Queue-তে আছে: ${queue.parent.filename}` : 'ফাইল নির্বাচন করুন'}</small>
          </label>
          <label>
            ডকুমেন্ট ২ (হাসপাতাল/মেডিকেল/প্রত্যয়ন)
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              disabled={!approved || !v.ok || busy || previewReady}
              onChange={e => handleQueueFile('medical', e.target.files?.[0])}
            />
            <small>{queue.medical ? `✅ Queue-তে আছে: ${queue.medical.filename}` : 'ফাইল নির্বাচন করুন'}</small>
          </label>
        </div>

        <div className="direct-fields" style={{ marginTop: 10 }}>
          <label>
            নিবন্ধন কার্যালয়ের ঠিকানার ধরন
            <select
              value={officeAddressType}
              disabled={busy || previewReady}
              onChange={e => setOfficeAddressType(e.target.value)}
            >
              <option value="PERMANENT">স্থায়ী ঠিকানা (PERMANENT — ডিফল্ট বট ফ্লো)</option>
              <option value="BIRTHPLACE">জন্মস্থান (BIRTHPLACE — ৩ ঠিকানা / জন্ম+বর্তমান)</option>
            </select>
          </label>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 10 }}>
            <button
              type="button"
              disabled={!approved || !v.ok || !docsReady || busy || previewReady}
              onClick={startPlaywrightAndUpload}
            >
              {previewReady
                ? '✅ ২টি ডকুমেন্ট আপলোড সম্পন্ন'
                : busy
                ? 'চলছে…'
                : '▶ Playwright চালু ও ২টি ডকুমেন্ট আপলোড করুন'}
            </button>
            {session?.id && !result && (
              <button type="button" className="secondary" disabled={busy} onClick={closeBrowser}>
                সেশন বন্ধ করুন
              </button>
            )}
          </div>
        </div>
      </div>

      {previewReady && (
        <div className="direct-step">
          <h3>ধাপ ২: BDRIS Preview যাচাই ও মোবাইল নম্বর দিয়ে OTP পাঠান</h3>
          <div className="direct-fields">
            <label>
              মোবাইল নম্বর (01XXXXXXXXX)
              <input
                type="tel"
                value={phone}
                disabled={busy || Boolean(result)}
                onChange={e => setPhone(e.target.value)}
                placeholder="017XXXXXXXX"
              />
            </label>
            <div style={{ display: 'flex', alignItems: 'flex-end' }}>
              <button type="button" disabled={busy || !phone.trim() || Boolean(result)} onClick={sendOtp}>
                {session?.otpSent ? 'OTP পুনরায় পাঠান' : 'OTP পাঠান'}
              </button>
            </div>
          </div>
        </div>
      )}

      {session?.otpSent && !result && (
        <div className="direct-step">
          <h3>ধাপ ৩: OTP বসিয়ে চূড়ান্ত আবেদন Submit করুন</h3>
          <div className="direct-fields">
            <label>
              OTP কোড
              <input
                type="text"
                inputMode="numeric"
                maxLength={8}
                value={otp}
                disabled={busy}
                onChange={e => setOtp(e.target.value)}
                placeholder="6-digit OTP"
              />
            </label>
            <label className="approval approval-compact" style={{ alignSelf: 'center', marginTop: 14 }}>
              <input
                type="checkbox"
                checked={submitConfirm}
                disabled={busy}
                onChange={e => setSubmitConfirm(e.target.checked)}
              />
              <span>আমি Preview ও OTP যাচাই করে চূড়ান্ত Submit করতে সম্মত</span>
            </label>
          </div>
          <div className="actions" style={{ marginTop: 10 }}>
            <button type="button" className="otp-submit-button" style={{ minWidth: 260, minHeight: 48, fontSize: 16, fontWeight: 800, background: '#087443', color: '#fff', border: '2px solid #075d36', borderRadius: 9, boxShadow: '0 3px 10px #08744333' }} disabled={busy || !otp.trim() || !submitConfirm} onClick={submitFinal}>
              {busy ? 'OTP verification in progress...' : 'SUBMIT OTP & FINAL APPLICATION'}
            </button>
          </div>
        </div>
      )}

      {previewShot && (
        <div className="direct-step">
          <h3>{result ? 'চূড়ান্ত নিশ্চিতকরণ পেজ (Screenshot)' : 'BDRIS Preview পেজ (Screenshot)'}</h3>
          <img
            src={previewShot}
            alt="BDRIS Preview Screenshot"
            style={{ width: '100%', height: 'auto', borderRadius: 10, border: '1px solid #cbd5e1' }}
          />
        </div>
      )}

      {result && (
        <div className="direct-result" style={{ marginTop: 16, padding: 18, border: '2px solid #16834a', borderRadius: 12, background: '#effaf3', color: '#123b27', lineHeight: 1.9 }}>
          <strong style={{ display: 'block', fontSize: 18, color: '#087443', marginBottom: 8 }}>SUCCESS: Application submitted</strong>
          <div><b>Application Number:</b> <code style={{ fontSize: 16 }}>{result.applicationNumber || 'Confirmed by BDRIS'}</code></div>
          <div><b>Applicant Name (Bangla):</b> {[data?.person?.firstNameBn, data?.person?.lastNameBn].filter(Boolean).join(' ') || '?'}</div>
          <div><b>Applicant Name (English):</b> {[data?.person?.firstNameEn, data?.person?.lastNameEn].filter(Boolean).join(' ') || '?'}</div>
          <div><b>Date of Birth:</b> {data?.person?.birthDate || '?'}</div>
          {result.serverMessage && <div><b>BDRIS Message:</b> {result.serverMessage}</div>}
        </div>
      )}

      {status && <p className="muted" role="status">{status}</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}
