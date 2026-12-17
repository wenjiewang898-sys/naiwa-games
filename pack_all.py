import base64, os, re, json, subprocess, mimetypes, io
from PIL import Image

ROOT = os.path.expanduser('~/workspace/naiwa-games')
GAMES = [
    # (ts-space slug, repo slug, expected version)
    ('he-cheng-da-nai-wa', 'he-cheng-da-nai-wa', 'v2026.12.17c'),
    ('nai-wa-wa-kuang-da-heng', 'nai-wa-da-heng', 'v2026.12.17d'),
    ('nai-jia-ren-huang-shi-zhan-zheng', 'nai-shi-zhan-zheng', 'v2026.12.17c'),
    ('bao-hu-nai-wa', 'bao-hu-nai-wa', 'v2026.12.17c'),
    ('nai-jing', 'nai-jing', 'v2026.12.17c'),
    ('nai-wa-huang-dao-qiu-sheng', 'nai-wa-huang-dao-qiu-sheng', 'v2026.12.17e'),
]
SKIP = {'assets/island-map.webp'}  # 未被页面引用

def data_uri(path, rel):
    if rel.endswith('.wav'):
        mp3 = '/tmp/pack-' + re.sub(r'[^A-Za-z0-9]+', '-', rel) + '.mp3'
        if not os.path.exists(mp3):
            subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', path,
                            '-ac', '1', '-b:a', '96k', mp3], check=True)
        return 'data:audio/mpeg;base64,' + base64.b64encode(open(mp3, 'rb').read()).decode()
    if rel.endswith(('.png', '.webp', '.jpg', '.jpeg')):
        im = Image.open(path)
        big = os.path.getsize(path) > 300_000
        maxdim = 1024 if big else 256
        if max(im.size) > maxdim or rel.endswith('.png'):
            im = im.convert('RGBA')
            im.thumbnail((maxdim, maxdim))
            buf = io.BytesIO()
            im.save(buf, 'WEBP', quality=72, method=4)
            return 'data:image/webp;base64,' + base64.b64encode(buf.getvalue()).decode()
    mime = mimetypes.guess_type(path)[0] or 'application/octet-stream'
    return f'data:{mime};base64,' + base64.b64encode(open(path, 'rb').read()).decode()

def pack(src_slug, repo_slug, version):
    src_dir = os.path.expanduser(f'~/workspace/ts-spaces/{src_slug}')
    html = open(os.path.join(src_dir, 'index.html'), encoding='utf-8').read()
    assert version in html, f'{src_slug} 缺版本号 {version}'
    assets = {}
    for root, dirs, files in os.walk(os.path.join(src_dir, 'assets')):
        for f in sorted(files):
            p = os.path.join(root, f)
            rel = os.path.relpath(p, src_dir)
            if rel in SKIP or rel.endswith('.json'):
                continue
            assets[rel] = data_uri(p, rel)
    # 1) HTML 字面 src="assets/xxx.ext" -> data URI
    def lit_src(m):
        rel = m.group(1)
        return 'src="' + assets.get(rel, rel) + '"'
    html = re.sub(r'src="(assets/[^"]+\.[a-z0-9]+)"', lit_src, html)
    # 字面音频已内嵌且无动态引用时，从字典去掉避免双份体积
    for rel in list(assets):
        if rel.endswith(('.mp3', '.wav')) and rel not in html:
            del assets[rel]
    # 2) 单引号 JS 字符串内 src="assets/dir/'+expr+'.ext"
    html = re.sub(r'''src="assets/([^"]*?)'\s*\+\s*(.+?)\s*\+\s*'(\.[a-z0-9]+)''',
                  r'''src="'+__A("assets/\1"+\2+"\3")+' ''', html).replace(") +' \"", ") +'\"")
    # 3) "assets/dir/" + expr + ".ext" / 'assets/dir/' + expr + '.ext'
    html = re.sub(r'''(["'])assets/([^"']*?)\1\s*\+\s*(.+?)\s*\+\s*(["'])(\.[a-z0-9]+)\4''',
                  r'''__A("assets/\2"+\3+"\5")''', html)
    html = re.sub(r'''(["'])assets/([^"']*?)\1\s*\+\s*([A-Za-z0-9_.\[\]]+)(?=[;)])''',
                  r'''__A("assets/\2"+\3)''', html)
    # 4) JS 字面 "assets/xxx.ext" / 'assets/xxx.ext' -> __A(...)
    html = re.sub(r'''(["'])(assets/[^"']+\.[a-z0-9]+)\1''',
                  r'''__A("\2")''', html)
    inject = ('<script>var __ASSETS=' + json.dumps(assets) +
              ';function __A(p){return __ASSETS[p]||p;}</script>\n')
    m = re.search(r'<script(?![^>]*\bsrc=)[^>]*>', html)
    html = html[:m.start()] + inject + html[m.start():]
    out_dir = os.path.join(ROOT, repo_slug)
    os.makedirs(out_dir, exist_ok=True)
    for out in [os.path.join(out_dir, 'index.html'),
                os.path.join(ROOT, repo_slug + '.htm'),
                os.path.join(ROOT, repo_slug + '.html')]:
        open(out, 'w', encoding='utf-8').write(html)
    leftover = [l.strip()[:180] for l in html.splitlines()
                if 'assets/' in l and '__ASSETS' not in l and '__A(' not in l
                and '/*' not in l and '//' not in l.split('assets/')[0][-40:]]
    print(repo_slug, version, 'size', len(html.encode()), 'assets', len(assets),
          'leftover', len(leftover))
    for l in leftover[:8]:
        print('  LEFT:', l)
    return len(html.encode()), leftover

if __name__ == '__main__':
    for g in GAMES:
        pack(*g)
