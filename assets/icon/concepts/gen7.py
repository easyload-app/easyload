def svg(d,b): return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs>{d}</defs>{b}</svg>'
WB='<rect width="1024" height="1024" rx="230" fill="#fff"/><rect x="6" y="6" width="1012" height="1012" rx="226" fill="none" stroke="#e4e4e4" stroke-width="12"/>'
R="#FF0033"; RJ='stroke-linejoin="round"'
def tri(cx,cy,w,h,c="#fff",s=40): return f'<path d="M{cx-w/2} {cy-h/2}H{cx+w/2}L{cx} {cy+h/2}Z" fill="{c}" stroke="{c}" stroke-width="{s}" {RJ}/>'
# X: arrow breaks out of plate
cp='<clipPath id="c"><rect x="150" y="230" width="724" height="430" rx="140"/></clipPath>'
X=svg(cp,WB+f'<rect x="150" y="230" width="724" height="430" rx="140" fill="{R}"/>'+tri(512,560,300,330,c=R,s=44)+f'<g clip-path="url(#c)">{tri(512,560,300,330)}</g>')
# Y: cloud-plate
Y=svg('',WB+f'<g fill="{R}"><rect x="150" y="380" width="724" height="400" rx="150"/><circle cx="380" cy="400" r="130"/><circle cx="590" cy="360" r="170"/><circle cx="760" cy="440" r="100"/></g>'+tri(512,560,250,200))
# Z: motion trail ghost plates
Z=svg('',WB+f'<rect x="210" y="170" width="604" height="380" rx="130" fill="{R}" opacity=".15"/><rect x="180" y="230" width="664" height="420" rx="140" fill="{R}" opacity=".3"/><rect x="150" y="300" width="724" height="460" rx="150" fill="{R}"/>'+tri(512,535,250,200))
# AA: skewed plate with speed stripes
AA=svg('',WB+f'<g transform="translate(60 0) skewX(-10)"><rect x="250" y="290" width="640" height="440" rx="140" fill="{R}"/>{tri(570,510,240,190)}</g>'
 +f'<g stroke="{R}" stroke-width="40" stroke-linecap="round"><path d="M110 400H220"/><path d="M80 510H200"/><path d="M110 620H190"/></g>')
for n,s in zip(["X","Y","Z","AA"],[X,Y,Z,AA]): open(f"{n}.svg","w").write(s)
