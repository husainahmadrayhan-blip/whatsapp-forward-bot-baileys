# Poll Reply Route Fix

## Problem
Format Poll was failing after the LID→phone lookup succeeded. The bot was trying `client.sendMessage(phone@c.us, poll)` first. On some WhatsApp Web/LID sessions that destination is not accepted for Poll creation even though normal messages can use the phone JID.

## Fix
For Polls created from an incoming WhatsApp message, the bot now tries the original message's `reply(new Poll(...))` first, then the chat's `sendMessage(new Poll(...))`, and only then falls back to direct client sends using resolved phone/LID targets.

A fresh Poll object is created for every send attempt so a failed attempt cannot contaminate a later retry.

This applies to:
- Customer Format confirmation Poll
- Office Notice confirmation Poll
- Dashboard "Poll আবার পাঠান" fallback

Existing application/document/6-document/DONE rules are not intentionally changed.
