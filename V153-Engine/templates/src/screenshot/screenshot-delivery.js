// V155 SCREENSHOT: screenshot-delivery.js
// Per-session screenshot task isolation. Every task stores its own
// sessionKey/applicationId/verifiedJson/original/final — no global shared name
// variables exist, so one user's screenshot can never receive another user's
// name. Concurrent tasks for the same session are serialized with a mutex.
'use strict';

const tasks = new Map();      // `${sessionKey}::${applicationId}` -> task record
const mutexes = new Map();    // sessionKey -> promise chain

function taskKey(sessionKey, applicationId) {
  return `${String(sessionKey || 'unknown')}::${String(applicationId || 'unknown')}`;
}

function registerTask({ sessionKey, applicationId, verifiedJson }) {
  const key = taskKey(sessionKey, applicationId);
  const task = {
    key, sessionKey: String(sessionKey || ''), applicationId: String(applicationId || ''),
    verifiedJson: verifiedJson ? JSON.parse(JSON.stringify(verifiedJson)) : null,
    originalScreenshot: null, finalScreenshot: null, createdAt: Date.now()
  };
  tasks.set(key, task);
  // Keep only the newest 20 tasks per process; closed sessions never leak names.
  while (tasks.size > 20) {
    tasks.delete(tasks.keys().next().value);
  }
  return task;
}

function getTask(sessionKey, applicationId) {
  return tasks.get(taskKey(sessionKey, applicationId)) || null;
}

function attachOriginal(task, buffer, filePath) {
  task.originalScreenshot = { buffer, filePath: filePath || '', at: Date.now() };
}

function attachFinal(task, buffer, filePath) {
  task.finalScreenshot = { buffer, filePath: filePath || '', at: Date.now() };
}

// Serializes overlay work per sessionKey so two concurrent tasks of the same
// user cannot interleave buffers.
function withSessionLock(sessionKey, job) {
  const previous = mutexes.get(sessionKey) || Promise.resolve();
  const run = previous.catch(() => {}).then(job);
  mutexes.set(sessionKey, run.catch(() => {}));
  return run;
}

// Delivery goes through the caller-provided sender (the existing shared Baileys
// sendImage in src/index.js). No second WhatsApp login is ever created here.
async function deliverFinalScreenshot({ jid, task, buffer, caption, sendImage }) {
  if (!task?.finalScreenshot) throw new Error('final screenshot তৈরি হয়নি; delivery বন্ধ');
  if (typeof sendImage !== 'function') throw new Error('sendImage পাওয়া যায়নি; delivery বন্ধ');
  const sent = await sendImage(jid, buffer, caption);
  if (!sent?.key?.id) throw new Error('final screenshot WhatsApp-এ পাঠানো নিশ্চিত হয়নি');
  console.log('[ V155 SCREENSHOT ] final screenshot sent to WhatsApp');
  return sent;
}

function releaseTask(sessionKey, applicationId) {
  tasks.delete(taskKey(sessionKey, applicationId));
}

module.exports = { registerTask, getTask, attachOriginal, attachFinal, withSessionLock, deliverFinalScreenshot, releaseTask, taskKey };
