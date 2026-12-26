from pathlib import Path
import re, shutil
root=Path(r'C:\projacts\whatsapp-forward-bot-baileys')
p=root/'index.js'
backup=root/'.backups'/'unified-platform-20261226'
backup.mkdir(parents=True,exist_ok=True)
shutil.copy2(p,backup/'index.js.pre-enforcement')
s=p.read_text(encoding='utf-8-sig')
start=s.index('                if (identity) {',s.index('const platformAccountRequired'))
end=s.index('\n            } catch (identityError)',start)
new='''                if (!identity) {
                    if (process.env.UNIFIED_PLATFORM_ENFORCE === '1') {
                        await client.sendMessage(message.from, 'WhatsApp number could not be verified. Please use a private chat and try again, or contact Admin.');
                        return;
                    }
                } else {
                    message.unifiedPlatformIdentity = identity;
                    if (process.env.UNIFIED_PLATFORM_ENFORCE === '1' && (!identity.registered || identity.user?.status !== 'active')) {
                        const publicUrl = String(process.env.UNIFIED_PLATFORM_PUBLIC_URL || '').trim();
                        const suffix = publicUrl ? '\\nRegister here: ' + publicUrl : '\\nContact Admin for the registration link.';
                        await client.sendMessage(message.from, 'This WhatsApp number is not registered or active on Unified Platform. Please register and verify the number first.' + suffix);
                        return;
                    }
                }'''
s=s[:start]+new+s[end:]
p.write_text(s,encoding='utf-8')
env=root/'.env'
t=env.read_text(encoding='utf-8-sig')
t,n=re.subn(r'(?m)^UNIFIED_PLATFORM_ENFORCE=.*$','UNIFIED_PLATFORM_ENFORCE=1',t)
assert n==1, f'Expected one enforcement flag, found {n}'
url='UNIFIED_PLATFORM_PUBLIC_URL=https://desktop-18jqpvf.tail3c7dea.ts.net/platform/'
if re.search(r'(?m)^UNIFIED_PLATFORM_PUBLIC_URL=',t): t=re.sub(r'(?m)^UNIFIED_PLATFORM_PUBLIC_URL=.*$',url,t)
else: t+='\\n'+url+'\\n'
env.write_text(t,encoding='utf-8')
print('Enforcement enabled; unknown, inactive, and unresolvable senders will be blocked; admin account remains allowed when active.')
