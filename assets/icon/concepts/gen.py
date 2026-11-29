R='<rect width="1024" height="1024" rx="230" fill="{f}"/>'
def svg(defs,body):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs>{defs}</defs>{body}</svg>'
G='<linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FF3355"/><stop offset="1" stop-color="#D90020"/></linearGradient>'
def P(d,c="#fff",s=36): return f'<path d="{d}" fill="{c}" stroke="{c}" stroke-width="{s}" stroke-linejoin="round"/>'
A=svg(G,R.format(f="url(#g)")+P("M210 290H470V400H330V624H470V734H210Z")+P("M360 420L360 604L490 512Z")+P("M570 290H690V624H830V734H570Z"))
B=svg('',R.format(f="#161616")+'<rect x="140" y="262" width="744" height="500" rx="150" fill="#FF0033"/>'
  +P("M262 372H432V438H332V480H412V544H332V586H432V652H262Z",s=24)
  +P("M572 352H636V532H690L604 622L518 532H572Z",s=24)+P("M512 640H790V680H512Z",s=24))
C=svg('','<rect width="1024" height="1024" rx="230" fill="#fff"/><rect x="6" y="6" width="1012" height="1012" rx="226" fill="none" stroke="#e4e4e4" stroke-width="12"/>'
  +P("M220 280H500V390H340V634H600V280H720V634H820V744H220Z",c="#FF0033")+P("M370 420L370 604L500 512Z",c="#FF0033"))
D=svg(G,R.format(f="url(#g)")+P("M452 210H572V470H700L512 680L324 470H452Z")+P("M280 760H744V830H280Z"))
for n,s in zip("ABCD",[A,B,C,D]): open(f"{n}.svg","w").write(s)
