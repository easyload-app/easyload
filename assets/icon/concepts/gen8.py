def svg(d,b): return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs>{d}</defs>{b}</svg>'
RJ='stroke-linejoin="round"'
def tri(cx,cy,w,h,c="#fff",s=40): return f'<path d="M{cx-w/2} {cy-h/2}H{cx+w/2}L{cx} {cy+h/2}Z" fill="{c}" stroke="{c}" stroke-width="{s}" {RJ}/>'
CREAM='<rect width="1024" height="1024" rx="230" fill="#F6EBDD"/>'
PL=lambda x,y,c,o="": f'<rect x="{x}" y="{y}" width="724" height="470" rx="150" fill="{c}" {o}/>'
grain='<filter id="n"><feTurbulence type="fractalNoise" baseFrequency="1.2" numOctaves="2"/><feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 .07 0"/><feComposite in2="SourceGraphic" operator="in"/></filter>'
# BB retro misregistration
BB=svg(grain,CREAM+PL(172,298,"#1E7BD6",'')+PL(150,276,"#E8262B",'')+tri(512,511,250,200,c="#F6EBDD")+'<rect width="1024" height="1024" rx="230" filter="url(#n)"/>')
# CC halftone
dots=''.join(f'<circle cx="{x}" cy="{y}" r="{4+ (y-290)/470*22:.1f}" fill="#B8001F"/>' for y in range(300,770,34) for x in range(160+((y//34)%2)*17,880,34))
CC=svg('<clipPath id="c"><rect x="150" y="290" width="724" height="470" rx="150"/></clipPath>',CREAM+PL(150,290,"#FF2A3D")+f'<g clip-path="url(#c)">{dots}</g>'+tri(512,525,250,200,c="#F6EBDD"))
# DD glossy
DD=svg('<linearGradient id="b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FF4D63"/><stop offset="1" stop-color="#C8001E"/></linearGradient><linearGradient id="h" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".45"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#ECECEC"/></linearGradient>',
 '<rect width="1024" height="1024" rx="230" fill="url(#bg)"/><rect x="150" y="310" width="724" height="470" rx="150" fill="#000" opacity=".12" transform="translate(0 22)"/>'+PL(150,290,"url(#b)")+'<rect x="190" y="310" width="644" height="200" rx="100" fill="url(#h)"/>'+tri(512,525,250,200))
# EE retro X: arrow breaks out, cream+grain
cp='<clipPath id="c"><rect x="150" y="230" width="724" height="430" rx="140"/></clipPath>'
EE=svg(cp+grain,CREAM+'<rect x="150" y="230" width="724" height="430" rx="140" fill="#E8262B"/>'+tri(512,560,300,330,c="#E8262B",s=44)+f'<g clip-path="url(#c)">{tri(512,560,300,330,c="#F6EBDD")}</g>'+'<rect width="1024" height="1024" rx="230" filter="url(#n)"/>')
for n,s in zip(["BB","CC","DD","EE"],[BB,CC,DD,EE]): open(f"{n}.svg","w").write(s)
