import json, sys, urllib.request, websocket, base64
ts = json.loads(urllib.request.urlopen('http://127.0.0.1:9222/json/list', timeout=3).read())
page = next(t for t in ts if t.get('type')=='page' and 'workbench' in t.get('url',''))
ws = websocket.create_connection(page['webSocketDebuggerUrl'], timeout=10, suppress_origin=True)
ws.send(json.dumps({'id':1,'method':'Page.enable','params':{}}))
while True:
    m = json.loads(ws.recv())
    if m.get('id')==1: break
clip = json.loads(sys.argv[2]) if len(sys.argv)>2 else None
params = {'format':'png'}
if clip: params['clip'] = clip
ws.send(json.dumps({'id':2,'method':'Page.captureScreenshot','params':params}))
while True:
    m = json.loads(ws.recv())
    if m.get('id')==2:
        open(sys.argv[1],'wb').write(base64.b64decode(m['result']['data']))
        print('saved')
        break
ws.close()
