"""Persistent PaddleOCR PP-OCRv5 worker. One JSON request and one JSON response per line."""
import os,sys,json,base64,io,tempfile,contextlib,traceback,time,re
for k,v in {'FLAGS_use_mkldnn':'0','FLAGS_enable_mkldnn':'0','FLAGS_use_onednn':'0','FLAGS_enable_pir_api':'0','OMP_NUM_THREADS':'1','MKL_NUM_THREADS':'1','PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK':'True'}.items(): os.environ[k]=v
STDOUT=sys.stdout

def reply(obj):
    STDOUT.write(json.dumps(obj,ensure_ascii=False)+'\n');STDOUT.flush()

def extract_lines(results):
    lines=[]
    for result in results or []:
        data=getattr(result,'json',None)
        if callable(data):data=data()
        if not isinstance(data,dict):
            try:data=dict(result)
            except Exception:data={}
        if isinstance(data.get('res'),dict):data=data['res']
        lines.extend(str(t).strip() for t in (data.get('rec_texts') or []) if str(t).strip())
    return lines

def captcha_variants(image):
    """Generate a few bounded, local-only variants of blue dotted arithmetic text."""
    from PIL import Image, ImageOps, ImageEnhance, ImageFilter
    rgb=image.convert('RGB')
    # Dominant blue strokes survive while near-white background and weak speckles disappear.
    mask=Image.new('L',rgb.size,255)
    source=rgb.load(); target=mask.load()
    for y in range(rgb.height):
        for x in range(rgb.width):
            r,g,b=source[x,y]
            strength=b-max(r,g)
            target[x,y]=0 if b>75 and strength>38 and r<185 else 255
    # A tiny closing operation joins dot-matrix strokes; median removes isolated pixels.
    clean=mask.filter(ImageFilter.MinFilter(3)).filter(ImageFilter.MaxFilter(3))
    variants=[('blue-closed',clean),('blue-mask',mask),('gray-contrast',ImageEnhance.Contrast(ImageOps.grayscale(rgb)).enhance(2.4))]
    for name,im in variants:
        factor=2 if rgb.width<650 else 1
        if factor>1:im=im.resize((im.width*factor,im.height*factor),Image.Resampling.NEAREST)
        yield name,im.convert('RGB')

def captcha_expression(lines):
    s=' '.join(lines).translate(str.maketrans('０１２３４５６７８９','0123456789'))
    s=s.replace('−','-').replace('–','-').replace('—','-').replace('＋','+')
    return bool(re.search(r'\d{1,4}\s*[+\-]\s*\d{1,4}',s))

def main():
    from PIL import Image,ImageOps,ImageEnhance,ImageFilter
    from paddleocr import PaddleOCR
    engine=PaddleOCR(text_detection_model_name='PP-OCRv5_mobile_det',text_recognition_model_name='en_PP-OCRv5_mobile_rec',use_doc_orientation_classify=False,use_doc_unwarping=False,use_textline_orientation=False,enable_mkldnn=False,cpu_threads=1,device='cpu')
    reply({'ready':True})
    for line in sys.stdin:
        try:
            payload=json.loads(line)
            img=Image.open(io.BytesIO(base64.b64decode(payload['data'],validate=True))).convert('RGB')
            mode=payload.get('mode','identity')
            if mode=='captcha':
                pass  # Original CAPTCHA pixels are needed for color separation.
            else:
                img=ImageEnhance.Contrast(ImageOps.autocontrast(img)).enhance(1.3)
                if img.width<1200:
                    scale=min(1.6,2000/max(img.width,1))
                    img=img.resize((max(1,int(img.width*scale)),max(1,int(img.height*scale))))
            name=None
            try:
                with tempfile.NamedTemporaryFile(suffix='.png',delete=False) as f:name=f.name
                if mode=='captcha':
                    lines=[]; attempts=[]
                    for variant,prepared in captcha_variants(img):
                        prepared.save(name)
                        candidate=extract_lines(engine.predict(name))
                        attempts.append({'variant':variant,'lines':candidate})
                        if captcha_expression(candidate):
                            lines=candidate
                            break
                        if not lines or len(''.join(candidate))>len(''.join(lines)):
                            lines=candidate
                    reply({'id':payload.get('id'),'lines':lines,'attempts':attempts})
                    continue
                img.save(name)
                lines=extract_lines(engine.predict(name))
                reply({'id':payload.get('id'),'lines':lines})
            finally:
                if name:
                    try:os.unlink(name)
                    except OSError:pass
        except Exception as exc:
            traceback.print_exc(file=sys.stderr)
            reply({'id':payload.get('id') if isinstance(payload,dict) else None,'error':str(exc)})

if __name__=='__main__':
    try:
        with contextlib.redirect_stdout(sys.stderr):main()
    except Exception as exc:
        traceback.print_exc(file=sys.stderr)
        reply({'fatal':str(exc)})
