"""Runs on an Android emulator, when asked for: does the player in the notifications really appear? It talks to the app over the
debugging line of its WebView, plays a pretend song, and asks Android what it shows."""
import json, re, subprocess, sys, time, urllib.request
import websocket  # pip install websocket-client

PKG = 'dev.everythingyouneed.listentogether'


def sh(*a):
    return subprocess.run(['adb', *a], capture_output=True, text=True, timeout=120).stdout


def show():
    media = sh('shell', 'dumpsys', 'media_session')
    note = sh('shell', 'dumpsys', 'notification', '--noredact')
    mine = [x for x in note.split('NotificationRecord(') if PKG in x[:300]]
    print('SESSION', '\n'.join(x for x in media.splitlines() if PKG in x or 'Listen Together' in x or 'state=Playback' in x or 'metadata' in x)[:1500], flush=True)
    print('NOTIFICATION', (mine or ['none'])[0][:2500], flush=True)
    print('CRASH', sh('logcat', '-d', '-b', 'crash')[-3000:], flush=True)
    print('LOG', '\n'.join(x[:260] for x in sh('logcat', '-d').splitlines() if 'JamService' in x or 'Capacitor' in x or 'ForegroundService' in x or 'MediaSession' in x)[-5000:], flush=True)
    return media, mine


print('INSTALL', sh('install', '-g', sys.argv[1]), flush=True)
print('START', sh('shell', 'am', 'start', '-W', '-n', f'{PKG}/.MainActivity'), flush=True)
time.sleep(25)


def connect():
    """The page needs a while to come up on a slow emulator."""
    global ws
    for left in range(30, -1, -1):
        try:
            pid = sh('shell', 'pidof', PKG).strip()
            sh('forward', 'tcp:9333', f'localabstract:webview_devtools_remote_{pid}')
            pages = json.load(urllib.request.urlopen('http://127.0.0.1:9333/json', timeout=10))
            page = next(p for p in pages if 'localhost' in p['url'])
            ws = websocket.create_connection(page['webSocketDebuggerUrl'], suppress_origin=True, timeout=60)
            return
        except Exception as e:
            print('waiting', type(e).__name__, flush=True)
            if left == 24:
                print('PID', sh('shell', 'pidof', PKG), 'SOCKETS', '\n'.join(x[-60:] for x in sh('shell', 'cat', '/proc/net/unix').splitlines() if 'devtools' in x), flush=True)
                print('CRASH', sh('logcat', '-d', '-b', 'crash')[-4000:], flush=True)
                print('FRONT', '\n'.join(x for x in sh('shell', 'dumpsys', 'activity', 'activities').splitlines() if 'ResumedActivity' in x), flush=True)
                sh('shell', 'am', 'force-stop', PKG); sh('shell', 'am', 'start', '-W', '-n', f'{PKG}/.MainActivity')
            if not left: raise
            time.sleep(4)


def js(code):
    ws.send(json.dumps({'id': 1, 'method': 'Runtime.evaluate', 'params': {'expression': code, 'awaitPromise': True, 'returnByValue': True}}))
    while True:
        m = json.loads(ws.recv())
        if m.get('id') == 1:
            return m['result']


# The way a person gets there: a jam, and a song of YouTube Music in it.
connect()
js("localStorage.setItem('lt-debug','1'); location.reload()")
time.sleep(12)
connect()
TRACK = "{key:'t1',title:'Test song',artists:['Someone'],durationMs:215000,ids:{yt:'dQw4w9WgXcQ'}}"
print('HOST', js("__lt.toEngine({type:'host',platform:'yt'}).then(v=>JSON.stringify(v).slice(0,400),e=>String(e))"), flush=True)
time.sleep(8)
print('PLAY', js("__lt.toEngine({type:'dispatch',action:{type:'playNow',track:" + TRACK + ",positionMs:0,playing:true}}).then(v=>JSON.stringify(v).slice(0,900),e=>String(e))"), flush=True)
time.sleep(12)
print('VIEW', js("__lt.toEngine({type:'getView'}).then(v=>JSON.stringify([v.phase,v.state&&v.state.playback]).slice(0,900))"), flush=True)
media, mine = show()
sh('shell', 'cmd', 'statusbar', 'expand-notifications')
time.sleep(3)
png = subprocess.run(['adb', 'exec-out', 'screencap', '-p'], capture_output=True).stdout
open('shade.png', 'wb').write(png)
try:
    import base64, io
    from PIL import Image
    im = Image.open(io.BytesIO(png)).convert('RGB').resize((360, 760)); out = io.BytesIO(); im.save(out, 'JPEG', quality=45)
    b = base64.b64encode(out.getvalue()).decode()
    for i in range(0, len(b), 200): print('PIC', b[i:i + 200])
except Exception as e: print('no picture', e)
ok = 'metadata: size=3' in media and mine and 'android.mediaSession' in mine[0]
print('MEDIA TEST', 'PASSED' if ok else 'FAILED')
sys.exit(0 if ok else 1)
