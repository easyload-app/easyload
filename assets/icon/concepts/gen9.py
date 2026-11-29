def svg(d,b): return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs>{d}</defs>{b}</svg>'
WB='<rect width="1024" height="1024" rx="230" fill="#fff"/><rect x="6" y="6" width="1012" height="1012" rx="226" fill="none" stroke="#e4e4e4" stroke-width="12"/>'
R="#FF0033"; RJ='stroke-linejoin="round"'
SH='<radialGradient id="sh"><stop offset="0" stop-color="#000" stop-opacity=".25"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>'
def tri(cx,cy,w,h,c="#fff",s=40): return f'<path d="M{cx-w/2} {cy-h/2}H{cx+w/2}L{cx} {cy+h/2}Z" fill="{c}" stroke="{c}" stroke-width="{s}" {RJ}/>'
def plate(x,y,w=640,h=440,c=R,o=""): return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{h*0.32:.0f}" fill="{c}" {o}/>'
SK=lambda inner,dx=60: f'<g transform="translate({dx} 0) skewX(-10)">{inner}</g>'
LINES=f'<g stroke="{R}" stroke-width="40" stroke-linecap="round"><path d="M110 360H220"/><path d="M80 470H200"/><path d="M110 580H190"/></g>'
out={}
# 1 AA+U: motion lines + float shadow
out["1"]=svg(SH,WB+'<ellipse cx="560" cy="820" rx="270" ry="40" fill="url(#sh)"/>'+SK(plate(250,240)+tri(570,460,240,190))+LINES)
# 2 motion + stripes (IBM) + double meaning
m='<mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="1024" height="1024"><rect width="1024" height="1024" fill="#fff"/>'+''.join(f'<rect x="0" y="{y}" width="1024" height="22" fill="#000"/>' for y in (440,515))+'</mask>'
out["2"]=svg(m,WB+SK(plate(250,290)+f'<g mask="url(#m)">{tri(570,505,270,230)}</g>')+LINES)
# 3 negative-space E (3 notches cut into left edge) + motion + arrow
m3='<mask id="m3" maskUnits="userSpaceOnUse" x="0" y="0" width="1024" height="1024"><rect width="1024" height="1024" fill="#fff"/><rect x="200" y="395" width="150" height="60" rx="30" fill="#000"/><rect x="200" y="565" width="150" height="60" rx="30" fill="#000"/></mask>'
out["3"]=svg(m3,WB+SK(f'<g mask="url(#m3)">{plate(250,290)}</g>'+tri(600,510,230,180)))
# 4 float + smile: shadow becomes smile (friendliness + double meaning)
out["4"]=svg('',WB+SK(plate(250,200)+tri(570,420,240,190),40)+f'<path d="M300 760Q512 900 724 760" fill="none" stroke="{R}" stroke-width="56" stroke-linecap="round"/>')
# 5 repetition + motion: three plates flying in, diminishing (steps)
out["5"]=svg('',WB+SK(plate(120,150,300,206,o='opacity=".25"')+plate(200,250,440,300,o='opacity=".5"')+plate(330,380,560,390)+tri(610,575,200,160),40))
# 6 overlap (Mastercard) + float: two plates, overlap = arrow zone
out["6"]=svg(SH,WB+'<ellipse cx="512" cy="860" rx="260" ry="36" fill="url(#sh)"/>'+plate(190,170,520,340,c="#FF8A9B")+plate(314,360,520,340)+f'<path d="M314 470A109 109 0 0 1 423 360H710V400A110 110 0 0 1 600 510H314Z" fill="#C4001F"/>'+tri(574,540,190,150))
for k,v in out.items(): open(f"N{k}.svg","w").write(v)
