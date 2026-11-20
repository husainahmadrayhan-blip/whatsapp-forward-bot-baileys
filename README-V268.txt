V268 – New Ledger / Failed Image Card UI patch

This is a targeted Main Bot Control Center patch, NOT a replacement for V267/V266 Engine.
Replace admin_server.js in your Main Bot root with the included file, after backing up the original.
Existing Office and Customer cards remain in place. New permanent-ledger rows use cards; Failed Image Recovery entries use image-preview cards with the existing manual-send action.
Requires the existing V253 Main Bot delivery_accounting.js and the existing office-unmatched-media files.
No change to bot-state.json or accounting JSON.
Checks: Node syntax for server and extracted browser script, ZIP CRC. Live WhatsApp/Windows tests NOT run.
