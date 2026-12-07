# 사용법: python3 tools/test_game.py index.html
import sys, os
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_page(viewport={'width':390,'height':780})
    errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto('file://'+os.path.abspath(sys.argv[1] if len(sys.argv)>1 else 'index.html')); pg.wait_for_timeout(500)
    r=pg.evaluate('''()=>{const G=window.__game,out=[];
     G.LEVELS.forEach((L,i)=>{G.load(i);const S=G.S;
      const pts=[L.start,...L.flags];
      for(const q of pts)for(const s of S.shapes){const d=G.nearest(q[0],q[1],s)[0];if(d<G.PR+30)out.push(`L${i} point ${q} near shape n${s.n} d=${d.toFixed(1)}`)}
      for(let a=0;a<S.shapes.length;a++)for(let b=a+1;b<S.shapes.length;b++)if(G.overlap(S.shapes[a],S.shapes[b]))out.push(`L${i} overlap ${a},${b}`);
      // idle 3s at start: should not get caught
      G.hide();for(let k=0;k<180;k++)G.update(1/60);if(G.S.count)out.push(`L${i} caught while idle`);
      // walk straight up from start: expect caught or not
      G.load(i);for(let k=0;k<300;k++){G.pad.dy-=1.2;G.update(1/60)}out.push(`L${i} straight-up: count=${G.S.count} won=${G.S.won} y=${G.S.p.y.toFixed(0)}`);
     });return out}''')
    print('\n'.join(r)); print('errors',errs)
    G=pg.evaluate('()=>{window.__game.load(1);return 1}')
    pg.screenshot(path='shot.png'); b.close()
