# RUN-BOT Tailscale Full Parser ও Review Link

- Public Funnel HTTPS port 10000 -> local Review Proxy 127.0.0.1:10059।
- একই URL-এ Full React Parser এবং token Review চলে।
- Browser HTTP Basic Username/Password popup নেই।
- Dashboard Gateway 8792 ও Playwright API 8791 public করা হয়নি।

## PowerShell
1. RUN-BOT চালু করুন।
2. PowerShell-এ এই project folder খুলুন।
3. `Set-ExecutionPolicy -Scope Process Bypass -Force`
4. `\.\CONNECT-TAILSCALE-REVIEW.ps1` চালান।
5. `tailscale funnel status` দিয়ে 10000 -> 10059 mapping দেখুন।

Full Parser: `https://<Tailscale-DNS-name>:10000/`
Review: `https://<Tailscale-DNS-name>:10000/?review=<token>`

সতর্কতা: Funnel public internet-এ পৌঁছায়। Full Parser-এর Parse API URL জানা যে কেউ ব্যবহার করতে পারে এবং Bot PC-তে saved provider key ব্যবহার হতে পারে। Secret key/config, AI usage ও private admin endpoint proxy দিয়ে বন্ধ রাখা হয়েছে।
