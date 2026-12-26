(function (root) {
  'use strict';

  const LABELS = [
    { key: 'house', re: /^(?:বাড়ি|বাড়ি|বাসা|হোল্ডিং|রোড|রাস্তা|house|holding|road|house\/road)\s*[:：-]\s*/i, line: 1, order: 1 },
    { key: 'village', re: /^(?:গ্রাম|মহল্লা|গ্রাম\/মহল্লা|village|mohalla|locality|village\/mohalla)\s*[:：-]\s*/i, line: 1, order: 2 },
    { key: 'post', re: /^(?:ডাকঘর|ডাক অফিস|পোস্ট অফিস|post office|postoffice|p\.?o\.?)\s*[:：-]\s*/i, line: 1, order: 3 },
    { key: 'ward', re: /^(?:ওয়ার্ড|ওয়ার্ড|ওয়ার্ড নং|ওয়ার্ড নং|ward(?: no\.?)?|ward number)\s*[:：-]\s*/i, line: 2, order: 1 },
    { key: 'union', re: /^(?:ইউনিয়ন|ইউনিয়ন|ইউপি|পৌরসভা|সিটি কর্পোরেশন|union|union parishad|municipality|city corporation)\s*[:：-]\s*/i, line: 2, order: 2 },
    { key: 'upazila', re: /^(?:উপজেলা|থানা|upazila|thana|subdistrict)\s*[:：-]\s*/i, line: 2, order: 3 },
    { key: 'district', re: /^(?:জেলা|district|zilla)\s*[:：-]\s*/i, line: 2, order: 4 }
  ];

  function clean(value) {
    return String(value ?? '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').trim();
  }

  function classify(part) {
    const value = clean(part);
    for (const item of LABELS) {
      const match = value.match(item.re);
      if (match) return { key: item.key, line: item.line, order: item.order, label: match[0], value: clean(value.slice(match[0].length)) };
    }
    return null;
  }

  function split(value) {
    const original = clean(value);
    if (!original) return '';
    const sourceLines = original.split(/\n+/).map(clean).filter(Boolean);
    if (sourceLines.length > 1) return sourceLines.join('\n');
    const parts = original.split(/\n|[,;|،]+/).map(clean).filter(Boolean);
    if (!parts.length) return '';

    const first = [], second = [], unknown = [];
    const seen = new Set();
    for (const part of parts) {
      const item = classify(part);
      const text = item ? (item.key === 'ward' ? item.label + item.value : item.value) : part;
      if (!text) continue;
      const dedupeKey = text.normalize('NFC').toLocaleLowerCase();
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      if (!item) unknown.push(text);
      else (item.line === 1 ? first : second).push({ order: item.order, text });
    }

    first.sort((a,b) => a.order - b.order);
    second.sort((a,b) => a.order - b.order);

    // Unknown original fragments are retained exactly once. Do not infer Geo values.
    // If labels identify both address groups, attach unlabelled fragments to line 1
    // in source order; otherwise preserve source order and split after three chunks.
    if (unknown.length) {
      if (first.length || second.length) first.push(...unknown.map((text,i) => ({order: 10+i, text})));
      else {
        const pivot = Math.min(3, Math.max(1, Math.ceil(parts.length / 2)));
        const rawFirst = parts.slice(0, pivot);
        const rawSecond = parts.slice(pivot);
        return [rawFirst.join(', '), rawSecond.join(', ')].filter(Boolean).join('\n');
      }
    }

    const line1 = first.map(x => x.text).join(', ');
    const line2 = second.map(x => x.text).join(', ');
    return [line1, line2].filter(Boolean).join('\n');
  }

  root.PDFAddressSplitter = Object.freeze({
    version: '1.0.0',
    split,
    // Language is intentionally independent: caller supplies the original
    // Bengali or English address field; no translation or Geo lookup occurs.
    format: split
  });
})(typeof window !== 'undefined' ? window : globalThis);
