#!/usr/bin/env python3
"""Render the simple Mermaid flowcharts in audit-docs/flows/*.mmd to Miro-style SVG.

Only the small subset of Mermaid used in this project is supported:
  flowchart TD|LR, node ["rect"] {"diamond"} [("database")], edges  A -->|"label"| B
Standard library only. Usage: diagram.py <in.mmd> <out.svg> "<Title>"  (prints W H)
"""
import html
import re
import sys
import textwrap

CHAR_W = 7.0
LINE_H = 17

NODE = r'([A-Za-z0-9_]+)(?:\[\("([^"]*)"\)\]|\["([^"]*)"\]|\{"([^"]*)"\})?'
EDGE_RE = re.compile(r'^\s*' + NODE + r'\s*-->(?:\|"([^"]*)"\|)?\s*' + NODE + r'\s*$')
NODE_RE = re.compile(r'^\s*' + NODE + r'\s*$')


def parse(text):
    direction = 'TD'
    nodes, edges = {}, []

    def add(nid, cyl, rect, dia):
        n = nodes.setdefault(nid, {'id': nid, 'label': nid, 'shape': 'rect'})
        if cyl is not None:
            n.update(label=cyl, shape='cyl')
        elif rect is not None:
            n.update(label=rect, shape='rect')
        elif dia is not None:
            n.update(label=dia, shape='diamond')

    for raw in text.strip().split('\n'):
        line = raw.strip()
        if not line or line.startswith('%%'):
            continue
        if line.startswith('flowchart'):
            direction = 'LR' if 'LR' in line else 'TD'
            continue
        m = EDGE_RE.match(line)
        if m:
            g = m.groups()
            add(g[0], g[1], g[2], g[3])
            add(g[5], g[6], g[7], g[8])
            edges.append({'a': g[0], 'b': g[5], 'label': g[4] or ''})
            continue
        m = NODE_RE.match(line)
        if m:
            g = m.groups()
            add(*g)
            continue
        raise ValueError('Unsupported line: ' + line)
    return direction, nodes, edges


def style_for(n, has_incoming):
    label = n['label'].lower()
    nid = n['id']
    if n['shape'] == 'diamond':
        return dict(fill='#ffffff', stroke='#4a7bd6', text='#1a1a1a', sw=1.6)
    if n['shape'] == 'cyl':
        return dict(fill='#ffd9a8', stroke='#e08a1e', text='#1a1a1a', sw=1.4)
    if re.match(r'^X\d*$', nid) or label.startswith(('401', '400', '403', '429', '503', 'blocked', 'rejected')):
        return dict(fill='#ffc9c9', stroke='#e06666', text='#1a1a1a', sw=1.2)
    if label in ('approve',):
        return dict(fill='#c8f0d2', stroke='#3fa65a', text='#1a1a1a', sw=1.4)
    if label in ('manual_review',):
        return dict(fill='#fff3a8', stroke='#d6b400', text='#1a1a1a', sw=1.4)
    if label in ('deny',):
        return dict(fill='#ffc9c9', stroke='#e06666', text='#1a1a1a', sw=1.4)
    if not has_incoming:
        return dict(fill='#dbe9ff', stroke='#4a7bd6', text='#1a1a1a', sw=1.4)
    return dict(fill='#ffffff', stroke='#8a8f98', text='#1a1a1a', sw=1.2)


def measure(n):
    if n['shape'] == 'diamond':
        lines = textwrap.wrap(n['label'], 15, break_long_words=False, break_on_hyphens=False) or ['']
        tw = max(len(l) for l in lines) * CHAR_W
        th = len(lines) * LINE_H
        n['w'] = max(150, 1.75 * tw + 36)
        n['h'] = max(68, 1.7 * th + 30)
    else:
        lines = textwrap.wrap(n['label'], 24, break_long_words=False, break_on_hyphens=False) or ['']
        tw = max(len(l) for l in lines) * CHAR_W
        n['w'] = min(max(tw + 30, 110), 270)
        n['h'] = len(lines) * LINE_H + 22 + (18 if n['shape'] == 'cyl' else 0)
    n['lines'] = lines


def layout(direction, nodes, edges):
    lr = direction == 'LR'
    incoming = {k: 0 for k in nodes}
    for e in edges:
        incoming[e['b']] += 1
    for n in nodes.values():
        measure(n)
        n['style'] = style_for(n, incoming[n['id']] > 0)

    ids = list(nodes)
    out = {k: [] for k in ids}
    for i, e in enumerate(edges):
        out[e['a']].append((i, e['b']))

    # break cycles: mark back edges with a DFS
    state, back = {}, set()

    def dfs(u):
        state[u] = 1
        for i, v in out[u]:
            if state.get(v, 0) == 1:
                back.add(i)
            elif state.get(v, 0) == 0:
                dfs(v)
        state[u] = 2

    for k in ids:
        if state.get(k, 0) == 0:
            dfs(k)

    eff = []  # effective (forward) edges
    for i, e in enumerate(edges):
        a, b = (e['b'], e['a']) if i in back else (e['a'], e['b'])
        eff.append((i, a, b))

    # longest-path layering
    preds = {k: [] for k in ids}
    for _, a, b in eff:
        preds[b].append(a)
    layer = {}

    def lay(k):
        if k in layer:
            return layer[k]
        layer[k] = 0
        layer[k] = max([lay(p) + 1 for p in preds[k]] or [0])
        return layer[k]

    for k in ids:
        lay(k)

    # dummy nodes for long edges
    dn = 0
    paths = {}
    items = {k: dict(id=k, layer=layer[k], bw=(nodes[k]['h'] if lr else nodes[k]['w']),
                     ld=(nodes[k]['w'] if lr else nodes[k]['h'])) for k in ids}
    for i, a, b in eff:
        chain = [a]
        for L in range(layer[a] + 1, layer[b]):
            dn += 1
            did = f'_d{dn}'
            items[did] = dict(id=did, layer=L, bw=8, ld=0)
            chain.append(did)
        chain.append(b)
        paths[i] = (chain, i in back)

    nl = max(it['layer'] for it in items.values()) + 1
    layers = [[] for _ in range(nl)]
    for k, it in items.items():
        layers[it['layer']].append(k)

    up = {k: [] for k in items}
    down = {k: [] for k in items}
    for chain, _ in paths.values():
        for x, y in zip(chain, chain[1:]):
            down[x].append(y)
            up[y].append(x)

    pos = {}

    def reindex():
        for L in layers:
            for j, k in enumerate(L):
                pos[k] = j

    reindex()
    for _ in range(6):
        for li in range(1, nl):
            layers[li].sort(key=lambda k: (sum(pos[p] for p in up[k]) / len(up[k])) if up[k] else pos[k])
            reindex()
        for li in range(nl - 2, -1, -1):
            layers[li].sort(key=lambda k: (sum(pos[p] for p in down[k]) / len(down[k])) if down[k] else pos[k])
            reindex()

    GAP = 44
    cx = {}
    for L in layers:
        x = 0
        for k in L:
            cx[k] = x + items[k]['bw'] / 2
            x += items[k]['bw'] + GAP
        total = x - GAP
        for k in L:
            cx[k] -= total / 2

    def settle(order, nbrs):
        for li in order:
            L = layers[li]
            want = {k: (sum(cx[p] for p in nbrs[k]) / len(nbrs[k])) if nbrs[k] else cx[k] for k in L}
            cur = {}
            prev_right = None
            for k in L:
                x = want[k]
                if prev_right is not None:
                    x = max(x, prev_right + GAP + items[k]['bw'] / 2)
                cur[k] = x
                prev_right = x + items[k]['bw'] / 2
            shift = (sum(want.values()) - sum(cur.values())) / len(L)
            for k in L:
                cx[k] = cur[k] + shift
            # re-resolve overlaps after shifting
            for a, b in zip(L, L[1:]):
                need = cx[a] + items[a]['bw'] / 2 + GAP + items[b]['bw'] / 2
                if cx[b] < need:
                    cx[b] = need

    for _ in range(8):
        settle(range(1, nl), up)
        settle(range(nl - 2, -1, -1), down)

    # depth axis
    LGAP = 52 if not lr else 100
    depth_c = {}
    y = 0
    for li, L in enumerate(layers):
        d = max(items[k]['ld'] for k in L)
        for k in L:
            depth_c[k] = y + d / 2
        y += d + LGAP

    minx = min(cx[k] - items[k]['bw'] / 2 for k in ids)
    maxx = max(cx[k] + items[k]['bw'] / 2 for k in ids)
    maxy = max(depth_c[k] + items[k]['ld'] / 2 for k in ids)
    return dict(lr=lr, items=items, cx=cx, dc=depth_c, paths=paths, back=back,
                minb=minx, maxb=maxx, maxd=maxy)


def to_xy(L, k, off_b, off_d):
    b = L['cx'][k] - L['minb'] + off_b
    d = L['dc'][k] + off_d
    return (d, b) if L['lr'] else (b, d)


def render(direction, nodes, edges, title):
    L = layout(direction, nodes, edges)
    lr = L['lr']
    MARGIN, TOP = 40, 64
    if lr:
        W = L['maxd'] + 2 * MARGIN
        H = (L['maxb'] - L['minb']) + MARGIN + TOP
        off_b, off_d = TOP, MARGIN
    else:
        W = (L['maxb'] - L['minb']) + 2 * MARGIN
        H = L['maxd'] + MARGIN + TOP
        off_b, off_d = MARGIN, TOP
    W = max(W, 560)

    def xy(k):
        return to_xy(L, k, off_b, off_d)

    parts = []
    parts.append(f'<svg xmlns="http://www.w3.org/2000/svg" width="{W:.0f}" height="{H:.0f}" viewBox="0 0 {W:.0f} {H:.0f}" '
                 f'font-family="Helvetica, Arial, sans-serif">')
    parts.append('<defs><marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" '
                 'orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#5b6270"/></marker></defs>')
    parts.append(f'<rect width="{W:.0f}" height="{H:.0f}" fill="#ffffff"/>')
    parts.append(f'<text x="{MARGIN}" y="38" font-size="20" font-weight="700" fill="#1f3a8a">{html.escape(title)}</text>')

    def anchor(k, end):
        """Connection point on node k: end='out' leaves, 'in' enters. Direction-aware."""
        x, y = xy(k)
        n = nodes.get(k)
        if n is None:  # dummy
            return x, y
        if lr:
            return (x + n['w'] / 2, y) if end == 'out' else (x - n['w'] / 2, y)
        return (x, y + n['h'] / 2) if end == 'out' else (x, y - n['h'] / 2)

    labels = []
    for i, e in enumerate(edges):
        chain, is_back = L['paths'][i]
        order = list(reversed(chain)) if is_back else chain
        src, dst = order[0], order[-1]
        pts = []
        for j, k in enumerate(order):
            if j == 0:
                # leaving: forward edges leave the 'out' side, back edges leave the 'in' side
                pts.append(anchor(k, 'in' if is_back else 'out'))
            elif j == len(order) - 1:
                pts.append(anchor(k, 'out' if is_back else 'in'))
            else:
                pts.append(xy(k))
        d = f'M{pts[0][0]:.1f} {pts[0][1]:.1f}'
        for (x1, y1), (x2, y2) in zip(pts, pts[1:]):
            if lr:
                m = (x2 - x1) / 2
                d += f' C{x1 + m:.1f} {y1:.1f} {x2 - m:.1f} {y2:.1f} {x2:.1f} {y2:.1f}'
            else:
                m = (y2 - y1) / 2
                d += f' C{x1:.1f} {y1 + m:.1f} {x2:.1f} {y2 - m:.1f} {x2:.1f} {y2:.1f}'
        parts.append(f'<path d="{d}" fill="none" stroke="#5b6270" stroke-width="1.4" marker-end="url(#ar)"/>')
        if e['label']:
            (x1, y1), (x2, y2) = pts[0], pts[1]
            fan = sum(1 for q in edges if q['a'] == e['a']) > 1
            t = 0.66 if fan else 0.3
            if lr:
                m = (x2 - x1) / 2
                c1, c2 = (x1 + m, y1), (x2 - m, y2)
            else:
                m = (y2 - y1) / 2
                c1, c2 = (x1, y1 + m), (x2, y2 - m)
            u = 1 - t
            lx = u**3 * x1 + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t**3 * x2
            ly = u**3 * y1 + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t**3 * y2
            labels.append((lx, ly, e['label']))

    for k, n in nodes.items():
        x, y = xy(k)
        s = n['style']
        w, h = n['w'], n['h']
        if n['shape'] == 'diamond':
            pts = f'{x:.1f},{y - h / 2:.1f} {x + w / 2:.1f},{y:.1f} {x:.1f},{y + h / 2:.1f} {x - w / 2:.1f},{y:.1f}'
            parts.append(f'<polygon points="{pts}" fill="{s["fill"]}" stroke="{s["stroke"]}" stroke-width="{s["sw"]}"/>')
        elif n['shape'] == 'cyl':
            ry = 9
            x0, y0 = x - w / 2, y - h / 2
            parts.append(f'<path d="M{x0:.1f} {y0 + ry:.1f} A{w / 2:.1f} {ry} 0 0 1 {x0 + w:.1f} {y0 + ry:.1f} '
                         f'V{y0 + h - ry:.1f} A{w / 2:.1f} {ry} 0 0 1 {x0:.1f} {y0 + h - ry:.1f} Z" '
                         f'fill="{s["fill"]}" stroke="{s["stroke"]}" stroke-width="{s["sw"]}"/>')
            parts.append(f'<path d="M{x0:.1f} {y0 + ry:.1f} A{w / 2:.1f} {ry} 0 0 0 {x0 + w:.1f} {y0 + ry:.1f}" '
                         f'fill="none" stroke="{s["stroke"]}" stroke-width="{s["sw"]}"/>')
        else:
            parts.append(f'<rect x="{x - w / 2:.1f}" y="{y - h / 2:.1f}" width="{w:.1f}" height="{h:.1f}" rx="4" '
                         f'fill="{s["fill"]}" stroke="{s["stroke"]}" stroke-width="{s["sw"]}"/>')
        lines = n['lines']
        ty = y - (len(lines) - 1) * LINE_H / 2 + 4.5 + (7 if n['shape'] == 'cyl' else 0)
        for j, ln in enumerate(lines):
            parts.append(f'<text x="{x:.1f}" y="{ty + j * LINE_H:.1f}" text-anchor="middle" font-size="13" '
                         f'fill="{s["text"]}">{html.escape(ln)}</text>')

    for lx, ly, text in labels:
        parts.append(f'<text x="{lx:.1f}" y="{ly + 4:.1f}" text-anchor="middle" font-size="12" font-weight="600" '
                     f'fill="#3b4252" stroke="#ffffff" stroke-width="5" paint-order="stroke" '
                     f'stroke-linejoin="round">{html.escape(text)}</text>')

    parts.append('</svg>')
    return '\n'.join(parts), W, H


if __name__ == '__main__':
    src, dst, title = sys.argv[1], sys.argv[2], sys.argv[3]
    direction, nodes, edges = parse(open(src, encoding='utf-8').read())
    svg, w, h = render(direction, nodes, edges, title)
    open(dst, 'w', encoding='utf-8').write(svg)
    print(f'{w:.0f} {h:.0f}')
