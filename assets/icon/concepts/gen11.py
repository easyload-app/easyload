def svg(d,b): return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs>{d}</defs>{b}</svg>'
WB='<rect width="1024" height="1024" rx="230" fill="#fff"/><rect x="6" y="6" width="1012" height="1012" rx="226" fill="none" stroke="#e4e4e4" stroke-width="12"/>'
R="#FF0033"; RJ='stroke-linejoin="round"'
SH='<radialGradient id="sh"><stop offset="0" stop-color="#000" stop-opacity=".32"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>'
def plate(x,y,w,h): return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{h*0.32:.0f}" fill="{R}"/>'
SK=lambda inner,dx: f'<g transform="translate({dx} 0) skewX(-10)">{inner}</g>'
def Ltri(cx,cy,s,ang,c="#fff"):
    # right angle at bottom-left; centroid at (cx,cy); rotate ang deg clockwise
    h=s*1.3; p=f"M{-s/3} {h/3}V{-2*h/3}L{2*s/3} {h/3}Z"
    return f'<path d="{p}" fill="{c}" stroke="{c}" stroke-width="44" {RJ} transform="translate({cx} {cy}) rotate({-ang})"/>'
def E(x,y,lens,gap,w,c="#fff"):
    return f'<g stroke="{c}" stroke-width="{w}" stroke-linecap="round">'+''.join(f'<path d="M{x} {y+i*gap}H{x+l}"/>' for i,l in enumerate(lens))+'</g>'
shadow='<ellipse cx="540" cy="830" rx="290" ry="42" fill="url(#sh)"/>'
out={}
# E1: on plate, lines + L-triangle tilted 20°
out["E1"]=svg(SH,WB+shadow+SK(plate(170,230,740,480)+E(290,370,[150,110,150],100,56)+Ltri(690,545,200,35),40))
# E2: same, triangle 45° = pure down arrow (L turned on its corner)
out["E2"]=svg(SH,WB+shadow+SK(plate(170,230,740,480)+E(290,370,[150,110,150],100,56)+Ltri(690,540,200,45),40))
# E3: no plate, red marks on white, skewed (lines = motion)
out["E3"]=svg('',WB+SK(E(170,330,[230,170,230],160,90,R)+Ltri(660,580,320,40,R),40))
# E4: lines outside as motion, L-triangle 30° in plate (1a layout)
out["E4"]=svg(SH,WB+shadow+SK(plate(250,230,680,480)+Ltri(590,480,240,42),40)+E(95,370,[130,90,130],100,50,R))
for k,v in out.items(): open(f"{k}.svg","w").write(v)
