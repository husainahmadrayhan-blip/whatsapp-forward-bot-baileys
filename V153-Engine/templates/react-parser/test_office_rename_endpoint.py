import json, tempfile, threading, unittest
from pathlib import Path
from http.server import ThreadingHTTPServer
from urllib.request import Request, urlopen
from unittest.mock import patch
import server

class OfficeRenameEndpointTests(unittest.TestCase):
    def test_rename_updates_existing_preset_name_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); src=root/'src'; src.mkdir()
            parser=root/'react-parser'; parser.mkdir()
            preset=parser/'office-presets.json'; botpreset=src/'react-office-presets.json'; custom=src/'react-custom-offices.json'
            original=[{'id':'v20-1','name':'Old Name','address':{'district':'ঢাকা','ward':'৭৩'}}]
            preset.write_text(json.dumps(original,ensure_ascii=False),encoding='utf-8')
            botpreset.write_text(json.dumps(original,ensure_ascii=False),encoding='utf-8')
            custom.write_text('[]',encoding='utf-8')
            httpd=ThreadingHTTPServer(('127.0.0.1',0),server.Handler)
            thread=threading.Thread(target=httpd.serve_forever,daemon=True);thread.start()
            try:
                with patch.object(server,'ROOT',parser), patch.object(server,'CUSTOM_OFFICES_FILE',custom):
                    url=f'http://127.0.0.1:{httpd.server_port}/api/offices/rename'
                    body=json.dumps({'id':'v20-1','name':'New Office'}).encode()
                    req=Request(url,data=body,headers={'Content-Type':'application/json','Origin':f'http://127.0.0.1:{httpd.server_port}'},method='POST')
                    # Handler local-client guard uses loopback address.
                    with urlopen(req,timeout=3) as response: result=json.load(response)
                self.assertTrue(result['ok'])
                self.assertEqual(json.loads(preset.read_text())[0]['name'],'New Office')
                self.assertEqual(json.loads(botpreset.read_text())[0]['name'],'New Office')
                self.assertEqual(json.loads(preset.read_text())[0]['address'],original[0]['address'])
            finally:
                httpd.shutdown();httpd.server_close();thread.join(timeout=2)

if __name__=='__main__':unittest.main()
