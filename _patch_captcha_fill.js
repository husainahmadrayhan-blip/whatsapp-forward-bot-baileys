const fs = require('fs');
const p = 'C:\\projacts\\whatsapp-forward-bot-baileys\\Make-Server\\index.js';
let s = fs.readFileSync(p, 'utf8');
const lines = s.split(/\r?\n/);

const idx = lines.findIndex(l => l.includes('await setInputValue(') && l.includes('captchaField.element'));
if (idx === -1) {
    // find by proximity to CAPTCHA INPUT
    const capIdx = lines.findIndex(l => l.includes('CAPTCHA INPUT'));
    for (let i = capIdx; i < Math.min(lines.length, capIdx + 40); i++) {
        if (lines[i].includes('setInputValue(')) {
            console.log('FOUND AT', i + 1);
        }
    }
    throw new Error('setInputValue line not found');
}

if (!s.includes('[MAKE CAPTCHA FILLED]')) {
    // find closing ');'
    let endIdx = idx;
    for (let i = idx; i < Math.min(lines.length, idx + 8); i++) {
        if (lines[i].includes(');')) { endIdx = i; break; }
    }
    const inject = [
        '        try {',
        '            await captchaField.element.click({ clickCount: 3 }).catch(() => {});',
        '            await captchaField.element.type(String(captcha), { delay: 25 });',
        '        } catch (_) {}',
        '        const filledCheck = await captchaField.element.evaluate(el => String(el.value || \'\')).catch(() => \'\');',
        '        console.log(\'[MAKE CAPTCHA FILLED]\', JSON.stringify({ expected: String(captcha), actual: filledCheck }));'
    ];
    lines.splice(endIdx + 1, 0, ...inject);
    fs.writeFileSync(p, lines.join('\n'), 'utf8');
    console.log('PATCHED_LINE_' + (endIdx + 1));
} else {
    console.log('ALREADY_PATCHED');
}
