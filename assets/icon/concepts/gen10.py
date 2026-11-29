def svg(d,b): return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs>{d}</defs>{b}</svg>'
WB='<rect width="1024" height="1024" rx="230" fill="#fff"/><rect x="6" y="6" width="1012" height="1012" rx="226" fill="none" stroke="#e4e4e4" stroke-width="12"/>'
R="#FF0033"; RJ='stroke-linejoin="round"'
SH='<radialGradient id="sh"><stop offset="0" stop-color="#000" stop-opacity=".32"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>'
def tri(cx,cy,w,h,c="#fff",s=44): return f'<path d="M{cx-w/2} {cy-h/2}H{cx+w/2}L{cx} {cy+h/2}Z" fill="{c}" stroke="{c}" stroke-width="{s}" {RJ}/>'
def plate(x,y,w,h): return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{h*0.32:.0f}" fill="{R}"/>'
SK=lambda inner,dx: f'<g transform="translate({dx} 0) skewX(-10)">{inner}</g>'
def lines(spec,w=44): return f'<g stroke="{R}" stroke-width="{w}" stroke-linecap="round">'+''.join(f'<path d="M{a} {y}H{b}"/>' for a,b,y in spec)+'</g>'
# 1a: bigger plate, short lines close
A=svg(SH,WB+'<ellipse cx="560" cy="830" rx="290" ry="42" fill="url(#sh)"/>'+SK(plate(250,230,680,480)+tri(590,470,270,215),40)+lines([(130,215,370),(105,205,470),(130,195,570)]))
# 1b: lines = E hint (left ends aligned, middle shorter)
B=svg(SH,WB+'<ellipse cx="560" cy="830" rx="290" ry="42" fill="url(#sh)"/>'+SK(plate(250,230,680,480)+tri(590,470,270,215),40)+lines([(95,225,360),(95,170,470),(95,225,580)],50))
# 1c small-size master: no lines, no shadow, plate fills
C=svg('',WB+SK(plate(150,230,700,520)+tri(500,490,300,240,s=50),60))
for n,s in zip(["1a","1b","1c"],[A,B,C]): open(f"V{n}.svg","w").write(s)
