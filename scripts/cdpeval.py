import json, sys, urllib.request, websocket
def evaluate(expr):
    ts = json.loads(urllib.request.urlopen('http://127.0.0.1:9222/json/list', timeout=3).read())
    page = next((t for t in ts if t.get('type')=='page' and 'workbench' in t.get('url','')), ts[0])
    ws = websocket.create_connection(page['webSocketDebuggerUrl'], timeout=8, suppress_origin=True)
    ws.send(json.dumps({'id':1,'method':'Runtime.evaluate','params':{'expression':expr,'returnByValue':True,'awaitPromise':True}}))
    while True:
        m = json.loads(ws.recv())
        if m.get('id')==1:
            ws.close()
            r = m.get('result',{}).get('result',{})
            if 'value' in r: return r['value']
            return m.get('result',{})
if __name__=='__main__':
    print(json.dumps(evaluate(sys.argv[1]), ensure_ascii=False)[:3000])
