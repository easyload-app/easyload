import math
def svg(d,b): return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs>{d}</defs>{b}</svg>'
WB='<rect width="1024" height="1024" rx="230" fill="#fff"/><rect x="6" y="6" width="1012" height="1012" rx="226" fill="none" stroke="#e4e4e4" stroke-width="12"/>'
R="#FF0033"; RJ='stroke-linejoin="round"'
SH='<radialGradient id="sh"><stop offset="0" stop-color="#000" stop-opacity=".32"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>'
def plate(x,y,w,h): return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{h*0.32:.0f}" fill="{R}"/>'
SK=lambda inner,dx: f'<g transform="translate({dx} 0) skewX(-10)">{inner}</g>'
def Ltri(cx,cy,w,h,ang,c="#fff"):
    a=math.radians(-ang); pts=[(0,0),(0,-h),(w,0)]  # corner bottom-left
    r=[(x*math.cos(a)-y*math.sin(a), x*math.sin(a)+y*math.cos(a)) for x,y in pts]
    mx=(min(p[0] for p in r)+max(p[0] for p in r))/2; my=(min(p[1] for p in r)+max(p[1] for p in r))/2
    d="M"+" L".join(f"{x-mx+cx:.1f} {y-my+cy:.1f}" for x,y in r)+"Z"
    return f'<path d="{d}" fill="{c}" stroke="{c}" stroke-width="44" {RJ}/>'
def E(x,y,lens,gap,w): return f'<g stroke="#fff" stroke-width="{w}" stroke-linecap="round">'+''.join(f'<path d="M{x} {y+i*gap}H{x+l}"/>' for i,l in enumerate(lens))+'</g>'
sh='<ellipse cx="540" cy="830" rx="290" ry="42" fill="url(#sh)"/>'
for ang in (0,10,18,25,35):
    open(f"L{abs(ang)}.svg","w").write(svg(SH,WB+sh+SK(plate(170,230,740,480)+E(290,370,[150,110,150],100,56)+Ltri(660,470,190,230,ang),40)))
