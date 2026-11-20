# Office DOB Dashboard Button Fix

Fixed the Office Image/PDF dashboard controls shown in the DOB retry card.

## Fixed controls
- DOB সংরক্ষণ
- আবার মিলিয়ে পাঠান
- বাতিল

The previous HTML used JSON.stringify() inside a double-quoted inline `onclick` attribute, producing malformed HTML such as `onclick="saveOfficeDob("...")"`. The buttons could therefore appear but not execute their handlers.

The dashboard now uses `data-*` attributes with one delegated click handler, so Office record IDs containing `@`, `:`, `_`, `-`, or other normal identifier characters no longer break the buttons.

## DOB rule
Office delivery matching uses one canonical DOB and requires exact:
- day
- month
- year

A different day, month, or year does not match.

## Notice Poll
The existing one-Poll guard and `Yes, Customer-কে পাঠান` eligible-customer broadcast logic are preserved.
