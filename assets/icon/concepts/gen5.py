def svg(d,b): return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs>{d}</defs>{b}</svg>'
def gr(a,b,i="g"): return f'<linearGradient id="{i}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="{a}"/><stop offset="1" stop-color="{b}"/></linearGradient>'
RED=gr("#FF6A7A","#E8002A"); BG='<rect width="1024" height="1024" rx="230" fill="url(#g)"/>'
RJ='stroke-linejoin="round"'
# O lowercase e, tail turns into arrow
O=svg(RED,BG+'<path d="M300 500H700A190 190 0 1 0 640 640" fill="none" stroke="#fff" stroke-width="96" stroke-linecap="round"/>'
 '<path d="M512 690V880" stroke="#fff" stroke-width="0"/>'
 '<path d="M600 610L740 610L740 750Z" fill="#fff" stroke="#fff" stroke-width="40" '+RJ+' transform="rotate(45 690 660)"/>')
# P breeze: wavy line into arrow
P=svg(RED,BG+'<path d="M512 170C380 260 640 340 512 440C430 505 512 560 512 600" fill="none" stroke="#fff" stroke-width="90" stroke-linecap="round"/>'
 '<path d="M370 600H654L512 780Z" fill="#fff" stroke="#fff" stroke-width="50" '+RJ+'/>'
 '<path d="M300 850H724" stroke="#fff" stroke-width="64" stroke-linecap="round"/>')
# Q soft puffy arrow on pastel
Q=svg(gr("#FFE3E7","#FFB3BF")+gr("#FF5C70","#E0001F","a"),BG+
 '<path d="M452 230H572V520H690L512 760L334 520H452Z" fill="url(#a)" stroke="url(#a)" stroke-width="90" '+RJ+'/>'
 '<path d="M470 260V480" stroke="#fff" stroke-opacity=".55" stroke-width="34" stroke-linecap="round"/>')
# R arrow + sparkles
S='M0 -90C10 -20 20 -10 90 0C20 10 10 20 0 90C-10 20 -20 10 -90 0C-20 -10 -10 -20 0 -90Z'
R=svg(RED,BG+'<path d="M452 220H572V520H680L512 720L344 520H452Z" fill="#fff" stroke="#fff" stroke-width="40" '+RJ+'/>'
 f'<path d="{S}" fill="#fff" transform="translate(760 300) scale(1.3)"/><path d="{S}" fill="#fff" transform="translate(270 420) scale(.8)"/>'
 '<path d="M300 830H724" stroke="#fff" stroke-width="64" stroke-linecap="round"/>')
for n,s in zip("OPQR",[O,P,Q,R]): open(f"{n}.svg","w").write(s)
