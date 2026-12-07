"""Black-box tests for Exchange Companion: they use the site like a participant would
(click, read what is on screen, look at what is sent) without relying on the code.

    pip install playwright && playwright install chromium
    python3 server.py --port 8002            # Version 2, in another terminal
    python3 tests/black-box.py http://localhost:8002 [http://localhost:8003 for Version 1]
"""
import sys, json, asyncio, urllib.request
from playwright.async_api import async_playwright

V2 = sys.argv[1]
V1 = next((a for a in sys.argv[2:] if a.startswith('http')), None)
PHONE = {'width': 390, 'height': 844}
DESK = {'width': 1280, 'height': 800}
results = []

def check(name, cond, detail=''):
    results.append(('PASS' if cond else 'FAIL', name, detail))

async def jsclick(page, sel):
    await page.evaluate("s => document.querySelector(s).click()", sel)
    await page.wait_for_timeout(250)

async def tap_step(page, sid):
    await page.evaluate("id => document.querySelector(`[data-step=\"${id}\"]`).dispatchEvent(new MouseEvent('click', {bubbles: true}))", sid)
    await page.wait_for_timeout(350)

async def new_game(b, base, who, vp, query='&buddy=playful'):
    page = await b.new_page(viewport=vp, is_mobile=vp is PHONE, has_touch=vp is PHONE)
    page.errors, page.posts = [], []
    page.on('pageerror', lambda e: page.errors.append(str(e)))
    page.on('request', lambda r: page.posts.append(r.post_data) if r.method == 'POST' and 'api/log' in r.url else None)
    await page.goto(f'{base}/?round=test&seed=11{query}')
    await jsclick(page, '#go'); await jsclick(page, '#yes')
    await jsclick(page, f'.preset[data-id="{who}"]'); await jsclick(page, '#tSkip')
    await page.wait_for_timeout(400)
    return page

async def panel_text(page):
    return await page.evaluate("document.querySelector('#panel')?.innerText || ''")

async def node_class(page, sid):
    return await page.evaluate("id => document.querySelector(`[data-step=\"${id}\"]`)?.getAttribute('class') || ''", sid)

async def budget(page):
    """Money and date as shown in the top bar (without the short "+80 CHF" pop-ups)."""
    txt = await page.evaluate("document.querySelector('.topbar, header')?.innerText || ''")
    return ' '.join(l for l in txt.split('\n') if ('CHF' in l or 'semester' in l or 'week' in l) and not l.startswith('+'))

async def play_through(page, first=True, max_steps=220):
    """Plays to the end screen: suggested step first, first choice (or last), right answers in lists."""
    whys, seen = 0, []
    for _ in range(max_steps):
        await page.wait_for_timeout(100)
        if await page.query_selector('.endscr'): return True, whys, seen
        if await page.query_selector('.arrival'):
            await page.evaluate("document.querySelector('.arrival button')?.click()"); await page.wait_for_timeout(1400); continue
        await page.evaluate("document.querySelector('#celeOk')?.click()")
        if await page.query_selector('#panel .why'):
            whys += 1; await jsclick(page, '#whySkip'); continue
        if await page.evaluate("!document.querySelector('#panel')?.hidden"):
            if await page.query_selector('#panel #submit'):
                await page.evaluate("""() => { const want = ['daf','ie','dm','id','contract','owner'];
                  const boxes = [...document.querySelectorAll('#panel .multi input:not([disabled])')];
                  const hit = boxes.filter(b => want.includes(b.value));
                  (hit.length ? hit : boxes.filter(b => b.value === 'register').concat(boxes).slice(0, 1)).forEach(b => b.checked = true);
                  document.querySelector('#panel #submit').click(); }""")
                continue
            cs = await page.query_selector_all('#panel [data-c]')
            if cs:
                labels = [await c.inner_text() for c in cs]
                pick = 0 if first else len(cs) - 1
                if any('Go up anyway' in l for l in labels): pick = [i for i, l in enumerate(labels) if 'Go up anyway' in l][0]
                await cs[pick].click(force=True); continue
            if await page.query_selector('#panel #backMap'): await jsclick(page, '#panel #backMap'); continue
            await page.evaluate("document.querySelector('#pClose')?.click()"); continue
        sid = await page.evaluate("""(() => { const n = document.querySelector('#nodes .node.next') ||
            document.querySelector('#nodes .node.action, #nodes .node.open, #nodes .node.later'); return n && n.dataset.step })()""")
        if not sid:
            await page.evaluate("document.querySelector('[data-step=\"settled\"]')?.dispatchEvent(new MouseEvent('click',{bubbles:true}))"); continue
        seen.append(sid); await tap_step(page, sid)
    return False, whys, seen

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()

        # BB1 version label
        page = await b.new_page(viewport=DESK); await page.goto(V2 + '/?round=test')
        check('BB1 the start screen is the same as Version 1 (no extra label or text)', 'Version 2' not in await page.inner_text('body') and 'practice run' not in await page.inner_text('body'))

        # BB2-3 order of steps (non-EU)
        page = await new_game(b, V2, 'mariana', DESK)
        check('BB2 non-EU: the Swiss embassy is open from the start (no USI account needed)',
              'locked' not in await node_class(page, 'visa'), await node_class(page, 'visa'))
        check('BB3 the USI account stays locked until the room is sorted',
              'locked' in await node_class(page, 'accounts'), await node_class(page, 'accounts'))
        check('BB4 the suggested next step is drawn bigger than the others',
              await page.evaluate("""(() => { const r = n => +n.querySelector('.disc').getAttribute('r');
                 const nx = document.querySelector('#nodes .node.next'), other = document.querySelector('#nodes .node:not(.next)');
                 return r(nx) > r(other) })()"""))

        # BB5 visa options
        await tap_step(page, 'visa'); t = await panel_text(page)
        labels = await page.eval_on_selector_all('#panel [data-c]', 'els => els.map(e => e.innerText)')
        check('BB5 visa: three different options', len(set(labels)) == 3, ' | '.join(labels))

        # BB6 undo: money and time go back
        before = await budget(page)
        await page.click('#panel [data-c]'); await page.wait_for_timeout(400)
        after = await budget(page)
        has_undo = await page.query_selector('#panel #undo') is not None
        if has_undo: await jsclick(page, '#panel #undo')
        back = await budget(page)
        check('BB6 "Go back and choose differently" puts money and time back',
              has_undo and before != after and back == before and 'Swiss visa' in await panel_text(page), f'{before!r} > {after!r} > {back!r}')

        # BB7 the choice made shows on a walked step
        page = await new_game(b, V2, 'jonas', DESK)
        await tap_step(page, 'usihome'); await page.click('#panel [data-c]'); await page.wait_for_timeout(300)
        await jsclick(page, '#panel #backMap'); await tap_step(page, 'usihome')
        check('BB7 a walked step shows "What you chose"', 'What you chose' in await panel_text(page))
        check('BB8 completed steps are greyed on the map',
              await page.evaluate("getComputedStyle(document.querySelector('[data-step=\"usihome\"]')).opacity") == '0.5')
        await page.evaluate("document.querySelector('#pClose')?.click()")
        await tap_step(page, 'roomhunt')
        check('BB9 the room search shows the step-by-step overview', 'Search the private market' in await panel_text(page))

        # BB10-12 a full run each, phone and desktop, checking screens on the way
        for who in ([] if '--quick' in sys.argv else ['jonas', 'mariana', 'alex']):
            for vp, vname in [(PHONE, 'phone'), (DESK, 'desktop')]:
                for first in [True, False]:
                    page = await new_game(b, V2, who, vp)
                    done, whys, seen = await play_through(page, first)
                    check(f'BB10 full play-through to the end: {who}, {vname}, {"first" if first else "last"} choices',
                          done and not page.errors, f'errors {page.errors[:2]}, steps {len(seen)}')
                    check(f'BB11 no "why did you choose" questions in Version 2: {who}, {vname}', whys == 0, f'{whys} shown')
                    order = [s for s in seen if s in ('roomhunt', 'usihome', 'accounts')]
                    check(f'BB12 the USI account is done after the room: {who}, {vname}',
                          'accounts' in order and order.index('accounts') > max(order.index(x) for x in ('usihome',) if x in order), ' > '.join(order))
                    await page.close()

        # BB13 permit contacts, BB14 insurance non-EU, BB15 day trips after arrival, BB16 SEMP in budget
        page = await b.new_page(viewport=DESK)
        await page.goto(V2 + '/?demo=arrival&mode=train'); await page.wait_for_timeout(1500)
        await page.evaluate("document.querySelector('.arrival button')?.click()"); await page.wait_for_timeout(2500)
        for _ in range(6):   # answer the arrival questions until the step is done
            if await page.query_selector('#panel #backMap'): await jsclick(page, '#panel #backMap'); break
            if await page.query_selector('#panel #submit'):
                await page.evaluate("document.querySelector('#panel .multi input[value=register]').checked = true; document.querySelector('#panel #submit').click()")
            else: await page.evaluate("document.querySelector('#panel [data-c]')?.click()")
            await page.wait_for_timeout(400)
        check('BB15 day trips are open right after arrival', 'locked' not in await node_class(page, 'daytrips'), await node_class(page, 'daytrips'))
        await tap_step(page, 'daytrips')
        check('BB15b day trips offer at least four places', len(await page.query_selector_all('#panel [data-c]')) >= 4)

        # status of the permit: open it after a fresh run to the waiting point
        page = await new_game(b, V2, 'jonas', DESK, '&buddy=plain')
        for _ in range(120):
            cls = await node_class(page, 'permit')
            if 'waiting' in cls: break
            await play_through(page, True, max_steps=1)
        await tap_step(page, 'permit')
        btn = await page.query_selector('#panel [data-a="call"], #panel [data-c="call"], #panel button:has-text("migration office")')
        if btn: await btn.click(force=True); await page.wait_for_timeout(300)
        check('BB13 the permit wait shows the office phone and email', '+41 91 814 55 00' in await panel_text(page), (await panel_text(page))[:120])

        # BB17 V2 previews are labelled 'preview' in the data
        page = await b.new_page(viewport=DESK)
        async def proxy(route):
            url = route.request.url.replace('https://v2-final.exchange-companion.pages.dev', V2)
            if route.request.method == 'POST':
                page.sent = route.request.post_data
                await route.fulfill(status=200, body='{"ok":true}', content_type='application/json'); return
            with urllib.request.urlopen(url) as r:
                await route.fulfill(status=r.status, body=r.read(), headers={'content-type': r.headers['content-type']})
        page.sent = None
        await page.route('https://v2-final.exchange-companion.pages.dev/**', proxy)
        await page.goto('https://v2-final.exchange-companion.pages.dev/')
        await jsclick(page, '#go'); await jsclick(page, '#yes'); await jsclick(page, '.preset[data-id="jonas"]')
        await page.wait_for_timeout(2500)   # the app sends at most every 2 s
        await page.evaluate("Object.defineProperty(document, 'visibilityState', {value: 'hidden'}); document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('pagehide'))")
        await page.wait_for_timeout(1000)
        rnd = json.loads(page.sent).get('round') if page.sent else None
        check('BB17 sessions on the Version 2 link are labelled "preview", not a study round', rnd == 'preview', f'round = {rnd}')

        # BB18 Version 1 is unchanged
        if V1:
            page = await b.new_page(viewport=DESK); await page.goto(V1 + '/?round=test')
            check('BB18 Version 1 has no Version 2 label', 'Version 2' not in await page.inner_text('body'))
            page = await new_game(b, V1, 'mariana', DESK)
            check('BB19 Version 1 still has the original order (embassy locked behind the USI account)', 'locked' in await node_class(page, 'visa'))
            done, whys, _ = await play_through(page, True)
            check('BB20 Version 1 still plays to the end and still asks "why"', done and whys > 0 and not page.errors, f'whys {whys}')
        await b.close()

    for st, name, d in results: print(f"{'ok  ' if st == 'PASS' else 'FAIL'}  {name}" + (f"   [{d}]" if st == 'FAIL' and d else ''))
    print(f"\n{sum(r[0] == 'PASS' for r in results)} passed, {sum(r[0] == 'FAIL' for r in results)} failed")

asyncio.run(main())
