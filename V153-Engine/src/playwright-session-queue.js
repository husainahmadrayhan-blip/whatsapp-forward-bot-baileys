'use strict';

/**
 * FIFO admission queue for isolated Playwright application sessions.
 * A slot is held for the complete application lifetime and is released only
 * when that application's BrowserContext is closed or startup fails.
 */
class PlaywrightSessionQueue {
  constructor({ getCapacity, maxQueued = 32, onTaskError = null } = {}) {
    this.getCapacity = typeof getCapacity === 'function' ? getCapacity : () => 8;
    this.maxQueued = Math.max(8, Number(maxQueued) || 32);
    this.onTaskError = typeof onTaskError === 'function' ? onTaskError : null;
    this.active = new Set();
    this.pending = [];
    this.pumping = false;
  }

  enqueue(sessionKey, task) {
    const key = String(sessionKey || '');
    if (!key) throw new Error('Session queue key আবশ্যক');
    if (this.active.has(key) || this.pending.some(item => item.sessionKey === key)) {
      throw new Error('এই Application Session আগে থেকেই active অথবা queue-তে আছে');
    }
    if (this.active.size < Math.max(8, Number(this.getCapacity()) || 8)) {
      this.active.add(key);
      return { queued: false, promise: Promise.resolve().then(task), position: 0 };
    }
    if (this.pending.length >= this.maxQueued) {
      throw new Error(`Playwright queue পূর্ণ (${this.maxQueued}); পরে আবার চেষ্টা করুন`);
    }
    const item = { sessionKey: key, task, queuedAt: Date.now() };
    this.pending.push(item);
    return { queued: true, position: this.pending.length, queuedAt: item.queuedAt };
  }

  release(sessionKey) {
    const key = String(sessionKey || '');
    const removed = this.active.delete(key);
    this.pump();
    return removed;
  }

  pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.pending.length && this.active.size < Math.max(8, Number(this.getCapacity()) || 8)) {
        const item = this.pending.shift();
        if (this.active.has(item.sessionKey)) continue;
        this.active.add(item.sessionKey);
        Promise.resolve().then(item.task).catch(error => {
          this.active.delete(item.sessionKey);
          if (this.onTaskError) Promise.resolve(this.onTaskError(item.sessionKey, error)).catch(() => {});
          this.pump();
        });
      }
    } finally {
      this.pumping = false;
    }
  }

  removeQueued(sessionKey) {
    const before = this.pending.length;
    this.pending = this.pending.filter(item => item.sessionKey !== String(sessionKey || ''));
    return before - this.pending.length;
  }

  stats() {
    return { active: this.active.size, queued: this.pending.length, capacity: Math.max(8, Number(this.getCapacity()) || 8), maxQueued: this.maxQueued };
  }

  clear() {
    this.pending.length = 0;
    this.active.clear();
  }
}

module.exports = { PlaywrightSessionQueue };
