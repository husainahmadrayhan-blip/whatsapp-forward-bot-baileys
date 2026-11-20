// V155: Sends the final edited screenshot through the EXISTING WhatsApp
// Baileys master socket. No second WhatsApp login is created: the caller
// passes its own sendImage implementation bound to the user's chat (jid).
async function deliverFinalScreenshot({ sendImage, jid, finalBuffer, caption }) {
  if (typeof sendImage !== 'function') throw new Error('DELIVERY_SEND_IMAGE_UNAVAILABLE');
  if (!Buffer.isBuffer(finalBuffer) || !finalBuffer.length) throw Error('DELIVERY_FINAL_EMPTY');
  if (!jid) throw new Error('DELIVERY_JID_MISSING');
  const sent = await sendImage(jid, finalBuffer, caption || '📄 BDRIS আবেদন (নামসহ)');
  if (!sent?.key?.id) throw new Error('DELIVERY_NOT_CONFIRMED');
  console.log('[ V155 SCREENSHOT ] final screenshot sent to WhatsApp');
  return sent;
}

module.exports = { deliverFinalScreenshot };
