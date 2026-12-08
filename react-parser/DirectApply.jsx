import React, { useEffect, useState } from 'react';
import './direct-apply.css';
import AgeCertificateAndFlow from './AgeCertificateAndFlow.jsx';

async function toJpegBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 1800;
        let w = img.width || 1200;
        let h = img.height || 1600;
        if (w > maxDim || h > maxDim) {
          const scale = maxDim / Math.max(w, h);
          w = Math.round(w * scale);
          h = Math.round(h * scale);
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
        resolve(dataUrl.split(',').pop());
      };
      img.onerror = () => reject(new Error('ছবি পড়া যায়নি; JPG/PNG দিন'));
      img.src = String(reader.result || '');
    };
    reader.onerror = () => reject(reader.error || new Error('File read failed'));
    reader.readAsDataURL(file);
  });
}

function birthYearFromData(d) {
  const dob = String(d?.person?.birthDate || '').trim();
  const iso = dob.match(/^(\d{4})[-/.]\d{1,2}[-/.]\d{1,2}$/);
  if (iso) return Number(iso[1]);
  const dmy = dob.match(/(\d{4})$/);
  return dmy ? Number(dmy[1]) : 0;
}

function checkData(d) {
  if (!d || typeof d !== 'object') return { ok: false, missing: ['data'], validDob: false, gender: false };
  const req = [
    'person.firstNameBn', 'person.firstNameEn', 'person.birthDate', 'person.gender',
    'father.nameBn', 'father.nameEn', 'mother.nameBn', 'mother.nameEn',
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

export default function StandaloneWebApply({ data, approved, raw }) {
  const [queueItems, setQueueItems] = useState([]);
  const [suppressCertificate, setSuppressCertificate] = useState(false);
  const [sid, setSid] = useState('');
  const [stage, setStage] = useState('idle');
  const [officeAddressType, setOfficeAddressType] = useState('BIRTHPLACE');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [reviewOpen, setReviewOpen] = useState(false);
  const [flowConfirmed, setFlowConfirmed] = useState(false);
  const [previewShot, setPreviewShot] = useState('');
  const [docsUploaded, setDocsUploaded] = useState(false);
  const [previewReady, setPreviewReady] = useState(false);
  const [phone, setPhone] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [otp, setOtp] = useState('');
  const [submitConfirm, setSubmitConfirm] = useState(false);
  const [doneResult, setDoneResult] = useState(null);

  const v = checkData(data);
  const birthYear = birthYearFromData(data);
  const doc1Type = birthYear >= 2013 ? '31' : '41';
  const doc2Type = birthYear >= 2013 ? '30' : '40';

  useEffect(() => {
    setQueueItems([]);
    setSid('');
    setStage('idle');
    setReviewOpen(false);
    setFlowConfirmed(false);
    setPreviewShot('');
    setDocsUploaded(false);
    setPreviewReady(false);
    setPhone('');
    setOtpSent(false);
    setOtp('');
    setSubmitConfirm(false);
    setDoneResult(null);
    setError('');
    setStatus('');
  }, [data?.person?.firstNameEn, data?.person?.birthDate]);

  async function addFilesToQueue(fileList) {
    const picked = Array.from(fileList || []).filter(Boolean);
    if (!picked.length) return;
    setBusy(true);
    setError('');
    try {
      const encodedList = [];
      for (const file of picked) {
        const b64 = await toJpegBase64(file);
        encodedList.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          filename: file.name.replace(/\.[^.]+$/, '') + '.jpg',
          contentType: 'image/jpeg',
          dataBase64: b64
        });
      }
      setQueueItems(prev => {
        const merged = [...prev, ...encodedList];
        return merged;
      });
      setFlowConfirmed(false);
      setStatus(`✅ ${encodedList.length}টি ফাইল Queue-তে যুক্ত হয়েছে। নিচে তথ্য দেখে কনফার্ম করুন।`);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  function removeQueueItem(id) {
    setQueueItems(prev => prev.filter(item => item.id !== id));
    setFlowConfirmed(false);
  }

  function prepareBotReview() {
    if (!approved || !v.ok) {
      setError('আগে উপরের JSON যাচাই করে অনুমোদন চেকবক্সে টিক দিন');
      return;
    }
    if (!queueItems.length) {
      setError('আগে অন্তত ১টি ডকুমেন্ট Queue-তে দিন');
      return;
    }
    setError('');
    setReviewOpen(true);
    setFlowConfirmed(false);
    setStatus('React তথ্য ও ডকুমেন্ট Queue প্রস্তুত। যাচাই করে কনফার্ম বাটন চাপুন।');
  }

  function confirmAndEnterBotFlow() {
    if (!reviewOpen || !approved || !v.ok || !queueItems.length) return;
    setError('');
    setFlowConfirmed(true);
    setStage('bot-flow-confirmed');
    setStatus('✅ কনফার্ম সম্পন্ন। এখন বটের ধাপে ফর্ম ফিল ও ডকুমেন্ট আপলোড শুরু করতে পারেন।');
  }

  async function runBotFlow() {
    if (!flowConfirmed || !approved || !v.ok || !queueItems.length) return;
    setBusy(true);
    setError('');
    setStatus('বটের ধাপে সেশন তৈরি, ফর্ম ফিল, ডকুমেন্ট আপলোড ও শেষ পেজ স্ক্রিনশট চলছে…');
    try {
      let activeSid = sid;
      if (!activeSid) {
        const r1 = await fetch('/api/direct-apply/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ data, consent: true })
        });
        const j1 = await r1.json();
        if (!r1.ok || !j1?.id) throw new Error(j1?.error || 'সেশন তৈরি হয়নি');

        const r2 = await fetch('/api/direct-apply/review', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: j1.id, data, consent: true })
        });
        const j2 = await r2.json();
        if (!r2.ok) throw new Error(j2?.error || 'রিভিউ অনুমোদন হয়নি');
        activeSid = j1.id;
        setSid(activeSid);
      }

      const firstDoc = queueItems[0];
      const secondDoc = queueItems[1] || queueItems[0];

      const up1 = await fetch('/api/direct-apply/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: activeSid,
          kind: 'parent',
          filename: firstDoc.filename,
          contentType: 'image/jpeg',
          dataBase64: firstDoc.dataBase64
        })
      });
      const uj1 = await up1.json();
      if (!up1.ok) throw new Error(uj1?.error || '১ম ডকুমেন্ট Queue হয়নি');

      const up2 = await fetch('/api/direct-apply/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: activeSid,
          kind: 'medical',
          filename: secondDoc.filename,
          contentType: 'image/jpeg',
          dataBase64: secondDoc.dataBase64
        })
      });
      const uj2 = await up2.json();
      if (!up2.ok) throw new Error(uj2?.error || '২য় ডকুমেন্ট Queue হয়নি');

      setStage('bot-playwright-running');
      const startRes = await fetch('/api/direct-apply/browser/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: activeSid, officeAddressType })
      });
      const sj = await startRes.json();
      if (!startRes.ok) throw new Error(sj?.error || 'বটের ব্রাউজার ধাপ ব্যর্থ হয়েছে');

      setDocsUploaded(Boolean(sj.documentsUploaded));
      setPreviewReady(Boolean(sj.previewReady));
      setPreviewShot(sj.previewScreenshot || '');
      setStage(sj.stage || 'awaiting-phone');
      setStatus('✅ ফর্ম ফিল, ডকুমেন্ট আপলোড ও শেষ পেজ স্ক্রিনশট সম্পন্ন। এখন মোবাইল নম্বর দিয়ে OTP পাঠান।');
    } catch (e) {
      setError(e.message);
      setStatus('');
    } finally {
      setBusy(false);
    }
  }

  async function sendOtpStep() {
    if (!sid || !docsUploaded || !previewReady || !phone.trim()) return;
    setBusy(true);
    setError('');
    setStatus('UDC/BDRIS-এ OTP অনুরোধ পাঠানো হচ্ছে…');
    try {
      const res = await fetch('/api/direct-apply/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sid, phone: phone.trim() })
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j?.error || 'OTP পাঠানো যায়নি');
      setOtpSent(true);
      setStage(j.stage || 'otp-requested');
      setStatus('✅ ' + (j.serverMessage || 'OTP পাঠানো হয়েছে; কোডটি নিচে বসান।'));
    } catch (e) {
      setError(e.message);
      setStatus('');
    } finally {
      setBusy(false);
    }
  }

  async function submitFinalStep() {
    if (!sid || !otpSent || !otp.trim() || !submitConfirm) return;
    setBusy(true);
    setError('');
    setStatus('OTP যাচাই ও চূড়ান্ত আবেদন জমা হচ্ছে…');
    try {
      const res = await fetch('/api/direct-apply/application/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sid, otp: otp.trim(), confirmSubmit: true })
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j?.error || 'চূড়ান্ত Submit ব্যর্থ হয়েছে');
      setDoneResult(j);
      setStage(j.stage || 'final-submit-completed');
      setStatus('🎉 আবেদন সফলভাবে সম্পন্ন হয়েছে!');
    } catch (e) {
      setError(e.message);
      setStatus('');
    } finally {
      setBusy(false);
    }
  }

  async function resetAll() {
    if (sid) {
      await fetch('/api/direct-apply/browser/close', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sid })
      }).catch(() => {});
    }
    setQueueItems([]);
    setSid('');
    setStage('idle');
    setReviewOpen(false);
    setFlowConfirmed(false);
    setPreviewShot('');
    setDocsUploaded(false);
    setPreviewReady(false);
    setPhone('');
    setOtpSent(false);
    setOtp('');
    setSubmitConfirm(false);
    setDoneResult(null);
    setError('');
    setStatus('রিসেট সম্পন্ন।');
  }

  const personFullBn = [data?.person?.firstNameBn, data?.person?.lastNameBn].filter(Boolean).join(' ') || '—';
  const personFullEn = [data?.person?.firstNameEn, data?.person?.lastNameEn].filter(Boolean).join(' ') || '—';

  return (
    <section className="panel section direct-wrap" style={{ maxWidth: '100%', marginTop: 18 }}>
      <div className="panel-head">
        <h2>🌐 ওয়েব ফরম্যাট + ডকুমেন্ট Queue → তথ্য যাচাই ও কনফার্ম → বটের ধাপ</h2>
        <span>{sid ? `Session: ${sid.slice(0, 8)} · ${stage}` : `Queue: ${queueItems.length}টি ফাইল`}</span>
      </div>

      {!approved && (
        <div className="direct-warning">
          ⚠️ শুরু করতে উপরের <strong>“JSON ফলাফল”</strong> অংশে তথ্য মিলিয়ে অনুমোদন চেকবক্সে টিক দিন।
        </div>
      )}
      {approved && !v.ok && (
        <div className="direct-warning">
          ⚠️ প্রয়োজনীয় ঘর বাকি আছে: {v.missing.join(', ')} {!v.validDob ? '(জন্মতারিখ)' : ''} {!v.gender ? '(লিঙ্গ)' : ''}
        </div>
      )}

      {/* Step 1: Queue format + documents */}
      <div className="direct-card">
        <h3>ধাপ ১: ফরম্যাট ও ডকুমেন্ট Queue-তে রাখুন</h3>
        <div className="direct-fields">
          <label>
            <strong>ডকুমেন্ট Queue-তে যুক্ত করুন (১টি বা একাধিক ছবি)</strong>
            <input
              type="file"
              multiple
              accept="image/png,image/jpeg,image/webp"
              disabled={!approved || !v.ok || busy || previewReady}
              onChange={e => addFilesToQueue(e.target.files)}
            />
            <small>
              জন্মসাল: {birthYear || 'অজানা'} · নির্ধারিত টাইপ: ১ম ({doc1Type}) / ২য় ({doc2Type})
            </small>
          </label>
          <label>
            অফিস ঠিকানার ধরন
            <select
              value={officeAddressType}
              disabled={busy || previewReady}
              onChange={e => setOfficeAddressType(e.target.value)}
            >
              <option value="BIRTHPLACE">জন্মস্থান (BIRTHPLACE)</option>
              <option value="PERMANENT">স্থায়ী ঠিকানা (PERMANENT)</option>
            </select>
          </label>
        </div>

        <div className="direct-card" style={{ marginTop: 12, background: '#f8fafc' }}>
          <strong>Queue তালিকা ({queueItems.length}টি)</strong>
          {!queueItems.length ? (
            <p className="muted" style={{ margin: '6px 0 0' }}>এখনও কোনো ডকুমেন্ট Queue-তে নেই।</p>
          ) : (
            <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
              {queueItems.map((item, idx) => (
                <li key={item.id} style={{ marginBottom: 4 }}>
                  <span>
                    #{idx + 1} — <strong>{item.filename}</strong> ({idx === 0 ? `টাইপ ${doc1Type}` : `টাইপ ${doc2Type}`})
                  </span>{' '}
                  {!previewReady && (
                    <button
                      type="button"
                      className="text-button"
                      disabled={busy}
                      onClick={() => removeQueueItem(item.id)}
                    >
                      বাদ দিন
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        <AgeCertificateAndFlow
          data={data}
          approved={approved}
          suppressCertificate={suppressCertificate}
          onToggleSuppressCertificate={checked => {
            setSuppressCertificate(checked);
            setFlowConfirmed(false);
          }}
        />

        <div style={{ display: 'flex', gap: 10, marginTop: 12, flexWrap: 'wrap' }}>
          <button
            type="button"
            disabled={!approved || !v.ok || !queueItems.length || busy || previewReady}
            onClick={prepareBotReview}
          >
            📋 React তথ্য ও Queue দেখুন
          </button>
          {(queueItems.length > 0 || sid) && (
            <button type="button" className="secondary" disabled={busy} onClick={resetAll}>
              রিসেট
            </button>
          )}
        </div>
      </div>

      {/* Step 2: React shows parsed data + queue & asks confirmation */}
      {reviewOpen && (
        <div className="direct-card">
          <h3>ধাপ ২: React তথ্য ও Queue যাচাই → কনফার্ম</h3>
          <p className="muted" style={{ marginTop: 0 }}>
            <strong>আবেদনকারী (বাংলা):</strong> {personFullBn} · <strong>English:</strong> {personFullEn} · <strong>জন্মতারিখ:</strong> {data?.person?.birthDate || '—'}
          </p>
          <p className="muted">
            <strong>পিতা:</strong> {data?.father?.nameBn || '—'} ({data?.father?.nameEn || '—'}) · <strong>মাতা:</strong> {data?.mother?.nameBn || '—'} ({data?.mother?.nameEn || '—'})
          </p>
          <p className="muted">
            <strong>ঠিকানা:</strong> {data?.birthPlace?.district || '—'} / {data?.birthPlace?.upazila || '—'} / {data?.birthPlace?.union || '—'} / ওয়ার্ড {data?.birthPlace?.ward || '—'}
          </p>
          {raw && (
            <details style={{ marginBottom: 10 }}>
              <summary>মূল ফরম্যাট দেখুন</summary>
              <pre style={{ maxHeight: 140, overflow: 'auto' }}>{raw}</pre>
            </details>
          )}

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <button
              type="button"
              disabled={busy || flowConfirmed || previewReady}
              onClick={confirmAndEnterBotFlow}
            >
              {flowConfirmed ? '✅ কনফার্ম হয়েছে' : '✔️ কনফার্ম করুন'}
            </button>

            <button
              type="button"
              disabled={!flowConfirmed || busy || previewReady}
              onClick={runBotFlow}
            >
              {previewReady ? '✅ বটের ফিল ও আপলোড সম্পন্ন' : busy ? 'বটের ধাপ চলছে…' : '▶ বটের ধাপে আবেদন শুরু করুন'}
            </button>
          </div>
        </div>
      )}

      {/* Step 3: Bot flow screenshot + OTP + Final Submit */}
      {previewShot && !doneResult && (
        <div className="direct-card">
          <h3>ধাপ ৩: বটের শেষ পেজ স্ক্রিনশট</h3>
          <img
            src={previewShot}
            alt="BDRIS Preview Page"
            style={{ maxWidth: '100%', maxHeight: 420, objectFit: 'contain', border: '1px solid #cbd6e4', borderRadius: 8 }}
          />
        </div>
      )}

      <div className="direct-card" style={{ opacity: previewReady ? 1 : 0.6 }}>
        <h3>ধাপ ৪: UDC OTP পাঠানো ও চূড়ান্ত Submit</h3>
        <div className="direct-fields">
          <label>
            মোবাইল নম্বর (১১ ডিজিট)
            <input
              value={phone}
              disabled={!previewReady || busy || !!doneResult}
              onChange={e => setPhone(e.target.value)}
              placeholder="017XXXXXXXX"
              inputMode="tel"
            />
          </label>
          <div style={{ display: 'flex', alignItems: 'flex-end' }}>
            <button
              type="button"
              disabled={!sid || !docsUploaded || !previewReady || !phone.trim() || busy || !!doneResult}
              onClick={sendOtpStep}
            >
              {otpSent ? '🔄 পুনরায় OTP পাঠান' : '📱 Send OTP'}
            </button>
          </div>
        </div>

        <div className="direct-fields" style={{ marginTop: 12 }}>
          <label>
            OTP কোড
            <input
              value={otp}
              disabled={!otpSent || busy || !!doneResult}
              onChange={e => setOtp(e.target.value.replace(/\D/g, ''))}
              placeholder="৬ ডিজিট OTP"
              maxLength={8}
              inputMode="numeric"
            />
          </label>
          <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', gap: 8 }}>
            <label className="direct-consent">
              <input
                type="checkbox"
                checked={submitConfirm}
                disabled={!otpSent || busy || !!doneResult}
                onChange={e => setSubmitConfirm(e.target.checked)}
              />
              <span>সব তথ্য ও ডকুমেন্ট সঠিক; চূড়ান্ত Submit করুন</span>
            </label>
            <button
              type="button"
              disabled={!sid || !otpSent || !otp.trim() || !submitConfirm || busy || !!doneResult}
              onClick={submitFinalStep}
            >
              ✅ Final Submit
            </button>
          </div>
        </div>
      </div>

      {status && <p className="direct-ok" role="status">{status}</p>}
      {error && <p className="direct-warning" role="alert">❌ {error}</p>}

      {doneResult && (
        <div className="direct-card direct-ok">
          <h3>🎉 আবেদন সম্পন্ন হয়েছে</h3>
          <p><strong>Application Number:</strong> {doneResult.applicationNumber}</p>
          <p><strong>বার্তা:</strong> {doneResult.serverMessage}</p>
          {doneResult.finalScreenshot && (
            <img
              src={doneResult.finalScreenshot}
              alt="BDRIS Final Result"
              style={{ maxWidth: '100%', marginTop: 10, borderRadius: 8, border: '1px solid #167339' }}
            />
          )}
        </div>
      )}
    </section>
  );
}
