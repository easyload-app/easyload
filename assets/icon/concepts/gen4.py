def svg(d,b): return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs>{d}</defs>{b}</svg>'
def gr(a,b): return f'<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="{a}"/><stop offset="1" stop-color="{b}"/></linearGradient>'
RED=gr("#FF6A7A","#E8002A"); BG='<rect width="1024" height="1024" rx="230" fill="url(#g)"/>'
RJ='stroke-linejoin="round"'
# K feather pointing down
K=svg(RED,BG+'<path d="M512 860C430 760 330 600 360 400C380 270 450 190 512 160C574 190 644 270 664 400C694 600 594 760 512 860Z" fill="#fff"/>'
 '<path d="M512 210V800" stroke="#E8002A" stroke-width="26" stroke-linecap="round"/>'
 '<g stroke="#E8002A" stroke-width="18" stroke-linecap="round"><path d="M512 420L420 340"/><path d="M512 420L604 340"/><path d="M512 560L400 470"/><path d="M512 560L624 470"/></g>')
# L smile
L=svg(RED,BG+'<path d="M462 200H562V470H650L512 620L374 470H462Z" fill="#fff" stroke="#fff" stroke-width="34" '+RJ+'/>'
 '<path d="M250 640Q512 900 774 640" fill="none" stroke="#fff" stroke-width="80" stroke-linecap="round"/>')
# M bubble pastel
M=svg(gr("#FFD1D8","#FF8A9B"),BG+'<circle cx="512" cy="512" r="300" fill="#fff" fill-opacity="0.35" stroke="#fff" stroke-width="40"/>'
 '<path d="M330 400A200 200 0 0 1 430 300" fill="none" stroke="#fff" stroke-width="34" stroke-linecap="round"/>'
 '<path d="M472 370H552V550H630L512 680L394 550H472Z" fill="#E8002A" stroke="#E8002A" stroke-width="32" '+RJ+'/>')
# N paper plane diving down
N=svg(RED,BG+'<g transform="rotate(115 512 512)"><path d="M230 512L820 300L640 760L520 590Z" fill="#fff" stroke="#fff" stroke-width="30" '+RJ+'/>'
 '<path d="M520 590L820 300L560 700Z" fill="#FFD5DB"/></g>'
 '<path d="M300 840H724" stroke="#fff" stroke-width="56" stroke-linecap="round" stroke-dasharray="1 110"/>')
for n,s in zip("KLMN",[K,L,M,N]): open(f"{n}.svg","w").write(s)
