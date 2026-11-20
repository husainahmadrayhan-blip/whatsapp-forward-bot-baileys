const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = 'C:\\projacts\\whatsapp-forward-bot-baileys';
const BACKUP_DIR = path.join(ROOT, 'ocr_backups', 'before_persistent_worker_v2');
const mode = String(process.argv[2] || 'status').trim();

function checkSyntax() {
    const pyExe = path.join(ROOT, 'paddle-env', 'Scripts', 'python.exe');
    const r1 = spawnSync(pyExe, ['-m', 'py_compile', path.join(ROOT, 'captcha_ai', 'lab_ocr_cli.py')], { encoding: 'utf8' });
    const r2 = spawnSync(process.execPath, ['--check', path.join(ROOT, 'Make-Server', 'index.js')], { encoding: 'utf8' });
    const r3 = spawnSync(process.execPath, ['--check', path.join(ROOT, 'index.js')], { encoding: 'utf8' });
    return {
        pyOk: r1.status === 0,
        msOk: r2.status === 0,
        botOk: r3.status === 0,
        errors: [r1.stderr, r2.stderr, r3.stderr].filter(Boolean).join('\n')
    };
}

if (mode === 'rollback') {
    for (const fname of ['lab_ocr_cli.py', 'index.js']) {
        const src = path.join(BACKUP_DIR, fname);
        if (fs.existsSync(src)) {
            const dst = fname === 'index.js' ? path.join(ROOT, 'Make-Server', 'index.js') : path.join(ROOT, 'captcha_ai', fname);
            fs.copyFileSync(src, dst);
        }
    }
    const botBak = path.join(BACKUP_DIR, 'index.js');
    if (fs.existsSync(botBak)) {
        fs.copyFileSync(botBak, path.join(ROOT, 'index.js'));
    }
    console.log('ROLLBACK_RESTORED_FROM_BACKUP', JSON.stringify(checkSyntax()));
} else {
    console.log('OCR_VERSION_STATUS', JSON.stringify({
        backupExists: fs.existsSync(BACKUP_DIR),
        backedUpFiles: fs.existsSync(BACKUP_DIR) ? fs.readdirSync(BACKUP_DIR) : [],
        syntax: checkSyntax()
    }));
}
