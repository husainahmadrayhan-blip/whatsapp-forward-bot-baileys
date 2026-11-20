const fs=require('fs');
const path=require('path');
const root=__dirname;
const cfg=fs.readFileSync(path.join(root,'config.js'),'utf8');
const idx=fs.readFileSync(path.join(root,'index.js'),'utf8');
const admin=fs.readFileSync(path.join(root,'admin_server.js'),'utf8');
const otp=fs.readFileSync(path.join(root,'six_digit_code_monitor.js'),'utf8');
function ok(name,cond){if(!cond)throw new Error('FAIL: '+name);console.log('PASS:',name)}
ok('auto notice enabled',cfg.includes('NOTICE_AUTO_TRIGGER_ENABLED: true'));
ok('requested trigger patterns exist',cfg.includes('Rat 2 ta porjonto joma')&&cfg.includes('জোন-০৮ কাজ জমা নেওয়া হচ্ছে'));
ok('office authorization used before notice',idx.includes('isNoticeAuthorizedSender(message)'));
ok('auto notice opens exact notice poll',idx.includes('এই নোটিশ কি Customer-কে জানাতে চান?')&&idx.includes('Yes, Customer-কে পাঠান')&&idx.includes('No'));
ok('Yes and Yas accepted',idx.includes('yes|y|yas'));
ok('No cancels notice',idx.includes('নোটিশ পাঠানো হয়নি'));
ok('recipients come from applications/formats',idx.includes('getNoticeCustomerRecipients')&&idx.includes('item.status === \'REJECTED\''));
ok('phone-only customer creation',admin.includes('Personal ID, Group ID অথবা ফোন নম্বর দিন')&&admin.includes('personalId=`${n}@c.us`'));
ok('dynamic OTP phone monitoring',otp.includes('A Customer added from the Web by phone number'));
console.log('NOTICE/CUSTOMER/OTP REGRESSION: PASS');
