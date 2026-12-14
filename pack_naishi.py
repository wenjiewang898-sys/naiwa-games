import base64, os, re, json, subprocess, mimetypes
src_dir = os.path.expanduser('~/workspace/ts-spaces/nai-jia-ren-huang-shi-zhan-zheng')
html = open(os.path.join(src_dir,'index.html'),encoding='utf-8').read()
mp3='/tmp/naishi-laugh.mp3'
if not os.path.exists(mp3):
    subprocess.run(['ffmpeg','-y','-loglevel','error','-i',os.path.join(src_dir,'assets/laugh.wav'),'-ac','1','-b:a','96k',mp3],check=True)
assets={}
for root,dirs,files in os.walk(os.path.join(src_dir,'assets')):
    for f in sorted(files):
        p=os.path.join(root,f)
        rel=os.path.relpath(p,src_dir)
        if rel=='assets/laugh.wav':
            assets[rel]='data:audio/mpeg;base64,'+base64.b64encode(open(mp3,'rb').read()).decode()
        elif rel.startswith('assets/chars/') and rel.endswith('.png'):
            from PIL import Image
            import io
            im=Image.open(p).convert('RGBA')
            im.thumbnail((320,320))
            buf=io.BytesIO(); im.save(buf,'WEBP',quality=82,method=6)
            assets[rel]='data:image/webp;base64,'+base64.b64encode(buf.getvalue()).decode()
        else:
            mime=mimetypes.guess_type(p)[0] or 'application/octet-stream'
            assets[rel]=f'data:{mime};base64,'+base64.b64encode(open(p,'rb').read()).decode()
for k,v in assets.items():
    html=html.replace('src="'+k+'"','src="'+v+'"')
repls=[
 ('im.src = "assets/chars/" + k + ".png";','im.src = __A("assets/chars/" + k + ".png");'),
 ('gim.src = "assets/" + pair[1] + ".jpg";','gim.src = __A("assets/" + pair[1] + ".jpg");'),
 ('fim.src = "assets/fx/" + FX_DEF[k].file;','fim.src = __A("assets/fx/" + FX_DEF[k].file);'),
 ('new Audio("assets/laugh.wav")','new Audio(__A("assets/laugh.wav"))'),
 ('ghostEl.querySelector("img").src = "assets/chars/" + dragSt.key + ".png";','ghostEl.querySelector("img").src = __A("assets/chars/" + dragSt.key + ".png");'),
 ("""<img src="assets/chars/' + key + '.png" alt=\"""","""<img src="' + __A("assets/chars/" + key + ".png") + '" alt=\""""),
 ('document.getElementById("nextImg").src = "assets/chars/" + nk + ".png";','document.getElementById("nextImg").src = __A("assets/chars/" + nk + ".png");'),
 ('document.getElementById("endHero").src = "assets/chars/" + (win ? "sigma" : "naidan") + ".png";','document.getElementById("endHero").src = __A("assets/chars/" + (win ? "sigma" : "naidan") + ".png");'),
 ("""'<img src="assets/chars/' + k + '.png" alt="'""","""'<img src="' + __A("assets/chars/" + k + ".png") + '" alt="'"""),
]
for a,b in repls:
    if a not in html: print('MISS',a[:80])
    html=html.replace(a,b)
inject='<script>var __ASSETS='+json.dumps(assets)+';function __A(p){return __ASSETS[p]||p;}</script>\n'
m=re.search(r'<script(?![^>]*\bsrc=)[^>]*>',html)
html=html[:m.start()]+inject+html[m.start():]
out=os.path.expanduser('~/workspace/naiwa-games/nai-shi-zhan-zheng/index.html')
open(out,'w',encoding='utf-8').write(html)
open(os.path.expanduser('~/workspace/naiwa-games/nai-shi-zhan-zheng.htm'),'w',encoding='utf-8').write(html)
print('size',os.path.getsize(out))
leftover=[l for l in html.splitlines() if 'assets/' in l and '__ASSETS' not in l and '__A(' not in l]
print('leftover',len(leftover))
for l in leftover[:10]: print(l[:200])
print('version marker', 'v2026.12.14a' in html, 'friend', 'friend-signal' in html)
