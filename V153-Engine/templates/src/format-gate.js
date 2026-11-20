"use strict";
// Conservative prefilter only. Extraction still belongs to the parser.
function mightBeFormat(value) {
  const raw=String(value||'').trim();
  if(!raw) return false;
  const text=raw.replace(/[০-৯]/g,c=>String('০১২৩৪৫৬৭৮৯'.indexOf(c)));
  if(/(?:19|20)\d{2}/u.test(text)) return true;
  const labels=text.match(/(?:পিতার|মাতার|father|mother|জন্ম\s*তারিখ|date\s*of\s*birth|\bdob\b|নাম\s*[:ঃ]|\bname\s*:)/giu)||[];
  if(labels.length>=2) return true;
  return text.split(/\n/).filter(x=>x.trim()).length>=5 && /[A-Za-z]/u.test(text) && /[\u0980-\u09ff]/u.test(text);
}
module.exports={mightBeFormat};
