import sys,base64,json,subprocess,pathlib
image=pathlib.Path(sys.argv[1]); payload=json.dumps({'data':base64.b64encode(image.read_bytes()).decode()})
result=subprocess.run([sys.executable,str(pathlib.Path(__file__).with_name('make_paddle_ocr.py'))],input=payload,text=True,capture_output=True,timeout=180)
print(result.stdout or result.stderr)
