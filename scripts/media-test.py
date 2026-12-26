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


sh('install', '-g', sys.argv[1])
sh('shell', 'am', 'start', '-W', '-n', f'{PKG}/.MainActivity')
time.sleep(25)
pid = sh('shell', 'pidof', PKG).strip()
sh('forward', 'tcp:9333', f'localabstract:webview_devtools_remote_{pid}')
pages = json.load(urllib.request.urlopen('http://127.0.0.1:9333/json'))
print([p['url'] for p in pages])
page = next(p for p in pages if 'localhost' in p['url'])
ws = websocket.create_connection(page['webSocketDebuggerUrl'], suppress_origin=True)


def js(code):
    ws.send(json.dumps({'id': 1, 'method': 'Runtime.evaluate', 'params': {'expression': code, 'awaitPromise': True, 'returnByValue': True}}))
    while True:
        m = json.loads(ws.recv())
        if m.get('id') == 1:
            return m['result']


song = "{title:'Test song',artist:'Someone',artwork:'',duration:200000,position:1000,playing:true,mayPlay:true,maySkip:true,maySeek:true}"
print(js("Capacitor.Plugins.LtNative.setJamActive({active:true,text:'Test'}).then(()=>'jam ok')"))
time.sleep(4)
print(js(f"Capacitor.Plugins.LtNative.nowPlaying({{song:{song}}}).then(()=>'song ok')"))
time.sleep(5)
media, mine = show()
sh('shell', 'cmd', 'statusbar', 'expand-notifications')
time.sleep(3)
png = subprocess.run(['adb', 'exec-out', 'screencap', '-p'], capture_output=True).stdout
open('shade.png', 'wb').write(png)
ok = PKG in media and mine and 'Test song' in mine[0]
print('MEDIA TEST', 'PASSED' if ok else 'FAILED')
sys.exit(0 if ok else 1)
