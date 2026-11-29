G='<linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FF3355"/><stop offset="1" stop-color="#D90020"/></linearGradient>'
def mask(sc=1,ox=0,oy=0):
    t=f'transform="translate({ox} {oy}) scale({sc})"'
    st='stroke-linejoin="round"'
    return (f'<mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="1024" height="1024"><g {t}>'
     f'<path d="M200 260H470V370H310V457H470V567H310V654H470V764H200Z" fill="#fff" stroke="#fff" stroke-width="30" {st}/>'
     f'<path d="M554 260H664V654H824V764H554Z" fill="#fff" stroke="#fff" stroke-width="30" {st}/>'
     f'<path d="M482 230H542V600H640L512 740L384 600H482Z" fill="#000" stroke="#000" stroke-width="40" {st}/></g></mask>')
def svg(defs,body): return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs>{defs}</defs>{body}</svg>'
F='<rect width="1024" height="1024" mask="url(#m)" fill="{c}"/>'
E=svg(G+mask(),'<rect width="1024" height="1024" rx="230" fill="url(#g)"/>'+F.format(c="#fff"))
Fv=svg(mask(),'<rect width="1024" height="1024" rx="230" fill="#fff"/><rect x="6" y="6" width="1012" height="1012" rx="226" fill="none" stroke="#e4e4e4" stroke-width="12"/>'+F.format(c="#FF0033"))
Gv=svg(mask(0.62,195,195),'<rect width="1024" height="1024" rx="230" fill="#161616"/><rect x="130" y="250" width="764" height="524" rx="160" fill="#FF0033"/>'+F.format(c="#fff"))
for n,s in zip("EFG",[E,Fv,Gv]): open(f"{n}.svg","w").write(s)
