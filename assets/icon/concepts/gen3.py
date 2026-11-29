def svg(d,b): return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs>{d}</defs>{b}</svg>'
def gr(a,b,i="g"): return f'<linearGradient id="{i}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="{a}"/><stop offset="1" stop-color="{b}"/></linearGradient>'
BG='<rect width="1024" height="1024" rx="230" fill="url(#g)"/>'
ARR='<path d="M472 420H552V600H630L512 730L394 600H472Z" fill="#000" stroke="#000" stroke-width="34" stroke-linejoin="round"/>'
def M(shape,cut=ARR): return f'<mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="1024" height="1024">{shape}{cut}</mask>'
CLOUD='<g fill="#fff"><circle cx="400" cy="500" r="170"/><circle cx="610" cy="430" r="210"/><circle cx="270" cy="610" r="120"/><circle cx="770" cy="600" r="130"/><rect x="270" y="560" width="500" height="170" rx="85"/></g>'
W='<rect width="1024" height="1024" fill="#fff" mask="url(#m)"/>'
H=svg(gr("#FF6A7A","#E8002A")+M(CLOUD),BG+W)
H2=svg(gr("#7FD3FF","#3A7BFF")+M(CLOUD),BG+W)
# parachute
PAR=('<path d="M222 470A290 290 0 0 1 802 470Q757 440 705 470Q658 440 610 470Q560 440 512 470Q464 440 414 470Q366 440 319 470Q267 440 222 470Z" fill="#fff"/>'
 '<g stroke="#fff" stroke-width="22" stroke-linecap="round" fill="none"><path d="M232 480L470 690"/><path d="M792 480L554 690"/><path d="M414 478L490 690"/><path d="M610 478L534 690"/></g>'
 '<path d="M462 660H562V760H620L512 860L404 760H462Z" fill="#fff" stroke="#fff" stroke-width="30" stroke-linejoin="round"/>')
J=svg(gr("#FF6A7A","#E8002A"),BG+PAR)
DROP='<path d="M512 170C512 170 260 470 260 640A252 252 0 0 0 764 640C764 470 512 170 512 170Z" fill="#fff"/>'
DA='<path d="M474 470H550V650H622L512 770L402 650H474Z" fill="#000" stroke="#000" stroke-width="32" stroke-linejoin="round"/>'
I=svg(gr("#FF6A7A","#E8002A")+M(DROP,DA),BG+W)
for n,s in zip(["H","H2","J","I"],[H,H2,J,I]): open(f"{n}.svg","w").write(s)
