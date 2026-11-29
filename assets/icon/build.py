import math,struct,subprocess,os
R="#FF0033"
def tri(cx,cy,w,h,ang):
    a=math.radians(-ang); pts=[(0,0),(0,-h),(w,0)]
    r=[(x*math.cos(a)-y*math.sin(a), x*math.sin(a)+y*math.cos(a)) for x,y in pts]
    mx=(min(p[0] for p in r)+max(p[0] for p in r))/2; my=(min(p[1] for p in r)+max(p[1] for p in r))/2
    return "M"+" L".join(f"{x-mx+cx:.1f} {y-my+cy:.1f}" for x,y in r)+"Z"
def svg(body,defs=""): return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs>{defs}</defs>{body}</svg>'
BG='<rect width="1024" height="1024" rx="230" fill="#fff"/>'
SH='<radialGradient id="sh"><stop offset="0" stop-color="#000" stop-opacity=".32"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>'
def mark(px=170,py=230,pw=740,ph=480,lw=56,lines=(150,110,150),tx=660,ty=470,ts=(190,230),sw=44,dx=40):
    lx=px+120; ly=py+140; gap=100*ph/480
    L=''.join(f'<path d="M{lx} {ly+i*gap:.0f}H{lx+l}"/>' for i,l in enumerate(lines))
    return (f'<g transform="translate({dx} 0) skewX(-10)"><rect x="{px}" y="{py}" width="{pw}" height="{ph}" rx="{ph*0.32:.0f}" fill="{R}"/>'
            f'<g stroke="#fff" stroke-width="{lw}" stroke-linecap="round">{L}</g>'
            f'<path d="{tri(tx,ty,ts[0],ts[1],18)}" fill="#fff" stroke="#fff" stroke-width="{sw}" stroke-linejoin="round"/></g>')
big=svg(BG+'<ellipse cx="540" cy="830" rx="290" ry="42" fill="url(#sh)"/>'+mark(),SH)
# small: no shadow, plate larger & centred, thicker strokes, fewer details
small=svg('<rect width="1024" height="1024" rx="200" fill="#fff"/>'+mark(px=90,py=220,pw=870,ph=580,lw=84,lines=(170,120,170),tx=690,ty=510,ts=(250,300),sw=60,dx=60))
# mac: Big Sur grid 824 inside 1024 with drop shadow
mac=svg(defs='<filter id="d" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="10" stdDeviation="14" flood-opacity=".28"/></filter>'+SH,
        body=f'<g filter="url(#d)"><g transform="translate(100 100) scale({824/1024})"><rect width="1024" height="1024" rx="230" fill="#fff"/><ellipse cx="540" cy="830" rx="290" ry="42" fill="url(#sh)"/>{mark()}</g></g>')
for n,s in [("icon.svg",big),("icon-small.svg",small),("icon-mac.svg",mac)]: open(n,"w").write(s)
def png(src,size,out): subprocess.run(["rsvg-convert","-w",str(size),"-h",str(size),src,"-o",out],check=True)
os.makedirs("png",exist_ok=True)
for s in (16,24,32,48,64,128,180,256,512,1024):
    png("icon-small.svg" if s<=48 else "icon.svg",s,f"png/icon-{s}.png")
png("icon.svg",1024,"icon.png")
# ICO (Windows): small art for <=48, big for rest
subprocess.run(["convert"]+[f"png/icon-{s}.png" for s in (16,24,32,48,64,128,256)]+["icon.ico"],check=True)
subprocess.run(["convert"]+[f"png/icon-{s}.png" for s in (16,32,48)]+["favicon.ico"],check=True)
png("icon.svg",180,"apple-touch-icon.png")
# ICNS (Mac)
os.makedirs("mac",exist_ok=True)
def mp(size,small_art=False):
    out=f"mac/{size}.png"; png("icon-small.svg" if small_art else "icon-mac.svg",size,out); return open(out,"rb").read()
entries=[(b"icp4",mp(16,True)),(b"icp5",mp(32,True)),(b"icp6",mp(64)),(b"ic07",mp(128)),(b"ic08",mp(256)),(b"ic09",mp(512)),(b"ic10",mp(1024)),
         (b"ic11",mp(32,True)),(b"ic12",mp(64)),(b"ic13",mp(256)),(b"ic14",mp(512))]
body=b"".join(t+struct.pack(">I",len(d)+8)+d for t,d in entries)
open("icon.icns","wb").write(b"icns"+struct.pack(">I",len(body)+8)+body)
