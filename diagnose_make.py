import os,sys,re,subprocess,shutil,platform,datetime,pathlib,json
root=pathlib.Path(__file__).resolve().parent
out=root/'MAKE-DIAGNOSTIC-RESULT.txt'
lines=[]
def log(s=''):
 s=str(s); lines.append(s);print(s)
def run(cmd,timeout=25,env=None):
 try:
  p=subprocess.run(cmd,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,errors='replace',timeout=timeout,env=env)
  return p.returncode,p.stdout[-3500:]
 except Exception as e:return 'ERROR',str(e)
log('MAKE LOCAL OCR DIAGNOSTIC - '+datetime.datetime.now().isoformat())
log('OS: '+platform.platform())
log('Directory: '+str(root))
log('NOTE: this tool never submits a CAPTCHA, BRN, DOB or document to any server.')
for n in ['index.js','make_paddle_ocr.py','office_matcher.js','Make-Server/index.js']:
 p=root/n;log(f'FILE {n}: {"FOUND" if p.exists() else "MISSING"}')
if (root/'index.js').exists():
 s=(root/'index.js').read_text(encoding='utf-8',errors='replace')
 log('CAPTCHA PRIMARY: '+('PADDLE' if "makePaddleRead(media,'captcha')" in s else 'LEGACY/OTHER'))
 log('CAPTCHA GEMINI FALLBACK IN MAIN: '+str('OCR fallback=Gemini' in s))
 log('CAPTCHA EXPRESSION PARSER PRESENT: '+str('raw.match(' in s))
if (root/'office_matcher.js').exists():
 s=(root/'office_matcher.js').read_text(encoding='utf-8',errors='replace')
 log('LEGACY TESSERACT IMPLEMENTATION PRESENT: '+str('resolveTesseract(config)' in s and 'execFileAsync(resolveTesseract' in s))
log('PYTHON UTF8 ENCODING: '+str(sys.stdout.encoding))

try:
 '\u2212'.encode(sys.stdout.encoding or 'utf-8',errors='strict');log('CONSOLE MINUS TEST: OK')
except UnicodeEncodeError:log('CONSOLE MINUS TEST: FAILED (encoding cannot represent Unicode minus)')
for exe in [root/'paddle-env/Scripts/python.exe',pathlib.Path.home()/'paddle-env/Scripts/python.exe']:
 if exe.exists():
  log('PADDLE PYTHON: '+str(exe));env=os.environ.copy();env.update({'FLAGS_use_mkldnn':'0','FLAGS_enable_pir_api':'0','OMP_NUM_THREADS':'1','MKL_NUM_THREADS':'1','PYTHONIOENCODING':'utf-8'})
  code='from paddleocr import PaddleOCR; o=PaddleOCR(text_detection_model_name="PP-OCRv5_mobile_det",text_recognition_model_name="en_PP-OCRv5_mobile_rec",enable_mkldnn=False,cpu_threads=1,use_doc_orientation_classify=False,use_doc_unwarping=False,use_textline_orientation=False); print("MODEL READY")'
  rc,txt=run([str(exe),'-c',code],90,env);log('PADDLE MODEL INITIALIZATION EXIT: '+str(rc));log('PADDLE MODEL READY: '+str('MODEL READY' in txt));log('PADDLE MODEL LOG TAIL: '+txt[-900:]);break
else:log('PADDLE PYTHON NOT FOUND in root or user home')
tess=shutil.which('tesseract') or next((str(p) for p in [pathlib.Path('C:/Program Files/Tesseract-OCR/tesseract.exe'),pathlib.Path('C:/Program Files (x86)/Tesseract-OCR/tesseract.exe')] if p.exists()),None)
if tess:
 rc,txt=run([tess,'--version']);log('TESSERACT INSTALLED: YES');log('TESSERACT VERSION: '+txt.splitlines()[0] if txt else '')
else:log('TESSERACT INSTALLED: NO (or not discoverable)')
log('IMPORTANT: presence of Tesseract code does not prove a specific past CAPTCHA used Tesseract or Gemini.')
log('IMPORTANT: a missing parent field is a post-CAPTCHA server/verification data problem, not proof OCR failed.')
log('IMPORTANT: 0xC0000005 means native access violation; charmap UnicodeEncodeError means encoding, not network.')
out.write_text('\n'.join(lines)+'\n',encoding='utf-8');log('Saved: '+str(out))
