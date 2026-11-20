# Tailscale Full React Parser ও Review Access

এই build-এ একই Tailscale Funnel HTTPS origin-এ Full React Parser এবং Review Link দুটোতেই HTTP Username/Password Login নেই।

- Full Parser: `https://<tailscale-host>:10000/`
- Review: `https://<tailscale-host>:10000/?review=<token>`

`.env`-এ `TAILSCALE_APP_USER` বা `TAILSCALE_APP_PASSWORD` সেট করার প্রয়োজন নেই।

## গুরুত্বপূর্ণ নিরাপত্তা

Funnel URL ইন্টারনেট থেকে খোলা যায়। Full Parser-এ যে কেউ URL জানলে Parse request পাঠাতে পারে এবং Bot PC-তে সংরক্ষিত provider key ব্যবহার হতে পারে। তাই URL কেবল বিশ্বস্ত ব্যক্তিকে দিন। API key save/delete, AI usage, provider test এবং private admin/local configuration endpoint public Funnel দিয়ে বন্ধ রাখা হয়েছে। Office registry-এর public GET পড়া যায়; public write বন্ধ।

Tailscale account sign-in/Funnel permission আলাদা Tailscale network setup; এই পরিবর্তন শুধু Browser HTTP Basic Username/Password popup সরায়।
