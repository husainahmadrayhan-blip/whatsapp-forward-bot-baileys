V146 OFFICE COMMAND REACTION MENU
- V145 base preserved.
- Send /জুন-০৮, /জুন-০৭, /মুহাম্মদপুর or any configured office name to show that office's supported application command variants.
- Each command is sent as its own WhatsApp message with a short description.
- React to the desired command message with any non-empty emoji; the bot executes that exact existing /আবেদন command.
- Existing parseCommand() remains the single source of truth; menu does not duplicate application semantics.
- Supported variants exposed: base, /৩, /', /'F, /'M, /হাইড, /হাইডF, /হাইডM.
- Existing gender/review reactions remain supported; office-menu reactions are matched by reacted message ID first.
