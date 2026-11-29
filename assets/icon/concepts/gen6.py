def svg(d,b): return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs>{d}</defs>{b}</svg>'
WB='<rect width="1024" height="1024" rx="230" fill="#fff"/><rect x="6" y="6" width="1012" height="1012" rx="226" fill="none" stroke="#e4e4e4" stroke-width="12"/>'
RD="#FF0033"; RJ='stroke-linejoin="round"'
PL='<rect x="150" y="290" width="724" height="470" rx="150" fill="#FF0033"/>'
def tri(cx,cy,w,h,c="#fff",s=40): return f'<path d="M{cx-w/2} {cy-h/2}H{cx+w/2}L{cx} {cy+h/2}Z" fill="{c}" stroke="{c}" stroke-width="{s}" {RJ}/>'
# S: plate, play rotated down + speed lines above (motion, lightness)
S=svg('',WB+PL+tri(512,545,250,200)+'<g stroke="#FF0033" stroke-width="34" stroke-linecap="round"><path d="M430 150V230"/><path d="M512 120V230"/><path d="M594 150V230"/></g>')
# T: down triangle made of 3 stripes (IBM/Dropbox pattern) -> arrow + E-bars
mask='<mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="1024" height="1024"><rect width="1024" height="1024" fill="#fff"/>'+''.join(f'<rect x="300" y="{y}" width="424" height="22" fill="#000"/>' for y in (468,548))+'</mask>'
T=svg(mask,WB+PL+f'<g mask="url(#m)">{tri(512,525,300,250)}</g>')
# U: floating plate, tilted, soft shadow
U=svg('<radialGradient id="sh"><stop offset="0" stop-color="#000" stop-opacity=".22"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>',
 WB+'<ellipse cx="512" cy="840" rx="300" ry="46" fill="url(#sh)"/><g transform="rotate(-8 512 470) translate(0 -70)">'+PL+tri(512,545,250,200)+'</g>')
# W: plate whose bottom becomes a pin/arrow point
W=svg('',WB+'<path d="M300 250H724A150 150 0 0 1 874 400V560A150 150 0 0 1 724 710H600L512 820L424 710H300A150 150 0 0 1 150 560V400A150 150 0 0 1 300 250Z" fill="#FF0033" stroke="#FF0033" stroke-width="30" '+RJ+'/>'
 +tri(512,470,240,190))
for n,s in zip("STUW",[S,T,U,W]): open(f"{n}.svg","w").write(s)
