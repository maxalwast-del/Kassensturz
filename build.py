import json, os
from PIL import Image, ImageDraw, ImageFont
OUT = os.environ.get('OUT', '.')
os.makedirs(OUT, exist_ok=True)
shell=open('src/shell.html').read()
html=shell.replace('/*CORE*/',open('src/core.js').read()).replace('/*APP*/',open('src/app.js').read())
open(OUT+'/index.html','w').write(html)
open(OUT+'/manifest.webmanifest','w').write(json.dumps({"name":"Kassensturz","short_name":"Kassensturz","start_url":"./index.html","scope":"./","display":"standalone","background_color":"#ffffff","theme_color":"#ffffff","lang":"de","icons":[{"src":"icon-192.png","sizes":"192x192","type":"image/png"},{"src":"icon-512.png","sizes":"512x512","type":"image/png","purpose":"any maskable"}]},ensure_ascii=False,indent=1))
open(OUT+'/sw.js','w').write("""const V='kassensturz-v3',FILES=['./','./index.html','./manifest.webmanifest','./icon-180.png','./icon-192.png','./icon-512.png'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(V).then(c=>c.addAll(FILES)).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==V).map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{if(e.request.method!=='GET')return;e.respondWith(fetch(e.request).then(r=>{const cp=r.clone();caches.open(V).then(c=>c.put(e.request,cp));return r}).catch(()=>caches.match(e.request).then(r=>r||caches.match('./index.html'))))});
""")
for size in (180,192,512):
    im=Image.new('RGB',(size,size),'#ff4a1c'); d=ImageDraw.Draw(im)
    s=size/512
    # drei Balken (Kassensturz) in Schwarz + weißer Grund-Strich
    for i,(h) in enumerate([150,250,330]):
        x=int((118+i*100)*s); w=int(72*s); y1=int(400*s); d.rounded_rectangle([x,y1-int(h*s),x+w,y1],radius=int(14*s),fill='#141414')
    d.rectangle([int(96*s),int(412*s),int(416*s),int(428*s)],fill='#141414')
    im.save(f'{OUT}/icon-{size}.png')
print(len(html),'bytes')
