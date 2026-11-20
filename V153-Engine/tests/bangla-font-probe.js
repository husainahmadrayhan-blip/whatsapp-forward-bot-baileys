const sharp=require('sharp');
const svg=Buffer.from(`<svg xmlns='http://www.w3.org/2000/svg' width='640' height='130'><rect width='100%' height='100%' fill='white'/><text x='10' y='50' font-family='Nirmala UI' font-size='28' fill='black'>নিবন্ধন ক্রিয়া দ্ব্যঞ্জন মাত্রা কার ফলা</text><text x='10' y='100' font-family='Nirmala UI' font-size='28' fill='black'>Md Rabiul Akanda</text></svg>`);
sharp(svg).png().toBuffer().then(b=>{require('fs').writeFileSync('bangla-render-test.png',b);console.log('OK',b.length);}).catch(e=>console.error('FAIL',e.message));
