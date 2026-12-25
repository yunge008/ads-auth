#!/usr/bin/env python3
"""评论 → Judge.me 的入库前审核：取待审 → 人工（Claude）逐条看文字、逐张看图 → 校验 → 写回 review_jm。网页「评论查看 → 导出 Judge.me」只导审过的。
用法见 README.md。仓库公开：评论、图片、口令都只放工作目录 / 环境变量。"""
import argparse, collections, glob, hashlib, json, os, re, subprocess, sys, unicodedata as ud
from concurrent.futures import ThreadPoolExecutor
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'review-zh'))
from review_zh import SB, http, sb_headers, sql, Feishu    # noqa: E402

LANGS = ('en', 'es', 'th', 'ja', 'tl', 'vi', 'x')
KEEP_LO = ('es', 'th', 'ja')            # 这三种可按比例保留原文，要另写原文标题 / 回复
SCRIPT = re.compile('[\u0e00-\u0e7f\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]')
# 标题不许出现：价格 / 否定 / 材质 / 真伪 / 平台
TITLE_BAD = re.compile(r"\b(prices?|cheap|inexpensive|expensive|affordable|money|payment|paid|penny|worth the \w+|not|no|never|without|legit|steel|stainless|titanium|gold|silver|diamonds?|"
                       r"water ?proof|tarnish\w*|fad\w+|authentic|genuine|original|tiktok|shopee|lazada|voucher|coupon|refund|damage\w*|"
                       r"precio\w*|barat\w*|caro|cara|dinero|sin|nunca|oro|plata|acero|impermeable)\b|n['’]t\b|[₱$฿]|ราคา|ถูก|แพง|ไม่|ทอง|กันน้ำ|価格|安い|高い|防水|本物", re.I)
REPLY_BAD = re.compile(r"water ?proof|(won'?t|never|will not) (fade|tarnish|rust)|hypo-?allergenic|tik ?tok|shopee|lazada|refund|replacement|discount|free gift|impermeable|กันน้ำ|防水", re.I)
HINT = {'平台/赠品': r'(?i)tik\s?tok|shopee|lazada|mercado|temu|\bcod\b|voucher|coupon|cup[oó]n|\blive\b|en vivo|\bcoins?\b|free ?(gift|bie)|gratis|\blbc\b|\bj ?& ?t\b|ไลฟ์|ของแถม|クーポン',
        '缺陷/投诉': r"(?i)\b(broke\w*|fell (off|out)|tarnish\w*|faded|rust\w*|itch\w*|rash|wrong|damag\w*|refund|return\w*|disappoint\w*|scratch\w*|kulang|sira|mali)\b|変色|錆|返品|หัก|ลอก|ดำ|คัน|roto|oxid|devoluci",
        '材质/功效': r'(?i)sterling|\b925\b|real (gold|diamond|silver)|moissanite|hand ?made|water ?proof|authentic|genuine|original|純銀|本物|防水|ของแท้|กันน้ำ|impermeable',
        '价格': r'[$¥€₱฿]\s?\d|\d+\s?(php|pesos?|baht|บาท|円|yen|usd|mxn)\b'}


def clean(s, emoji=False):
    """Judge.me 正文 / 回复不收 BMP 以外的字符：花体字母转普通字母，其余去掉；姓名、标题可留 emoji"""
    out = []
    for ch in s or '':
        o = ord(ch)
        if o > 0xFFFF:
            if emoji and 0x1F000 <= o <= 0x1FAFF: out.append(ch); continue
            n = ud.normalize('NFKC', ch)
            if n.isalnum() and all(ord(x) <= 0xFFFF for x in n): out.append(n)
        elif not 0xE000 <= o <= 0xF8FF and not (ud.category(ch) in ('Cc', 'Cf', 'Cs') and ch != '\n' and not (emoji and o == 0x200D)):
            if emoji or o != 0xFE0F: out.append(ch)
    t = re.sub(r'[ \t\u00a0\u3000]+', ' ', ''.join(out))
    return re.sub(r' *\n[ \n]*', '\n', t).strip()


def name_of(s):
    t = clean(s, True)
    return t if any(c.isalnum() or ord(c) >= 0x2190 for c in t) else ''


def rpc(fn, body): return http('POST', f'{SB}/rest/v1/rpc/{fn}', sb_headers(), body)
def path(a, *p): return os.path.join(a.work, *p)
def load(a): return json.load(open(path(a, 'pending.json'), encoding='utf8'))
flat = lambda s: re.sub(r'\s*\n\s*', ' / ', s or '').strip()
ids_sql = lambda ids: ','.join(f"'{i}'" for i in ids if re.fullmatch(r'\d+', i))


def fill(a): print(rpc('ai_review_jm_fill', {'p_days': a.days}))


def pull(a):
    if a.ids: ids = open(a.ids).read().split()
    else:
        cond = 'true' if a.code == 'new' else "code in (%s)" % ','.join(f"'{int(c)}'" for c in a.code.split(','))
        since = f"and at >= current_date - {int(a.since)}" if a.since else ''
        ids = [r['review_id'] for r in sql(f"select review_id from review_jm where status is null and code is not null and {cond} {since} "
                                           f"order by has_img desc, star desc, at desc limit {min(a.limit, 2000)}")]
    rows = []
    for i in range(0, len(ids), 200):
        rows += sql("select review_id, shop_key, star, review_at, product_id, seller_sku spec, content, content_zh, reply, reply_zh, user_name, imgs "
                    f"from review_texts where review_id in ({ids_sql(ids[i:i + 200])})")
    if not rows: sys.exit('没有待审')
    # 库里早期评论没有买家名：从飞书总评论表补，对照表缓存在工作目录
    miss = {r['review_id'] for r in rows if not r['user_name']}
    if miss:
        cache = path(a, '..', 'names_feishu.json')
        names = json.load(open(cache, encoding='utf8')) if os.path.exists(cache) else {}
        if not names:
            fs = Feishu(); n, _ = fs.rows()
            for s in range(2, n + 1, 5000):
                e = min(n, s + 4999)
                k, p = fs.get(f'K{s}:K{e}'), fs.get(f'P{s}:P{e}')
                for i, v in enumerate(k):
                    if v and v[0] and i < len(p) and p[i] and p[i][0]: names[str(v[0])] = str(p[i][0])
            os.makedirs(a.work, exist_ok=True); json.dump(names, open(cache, 'w', encoding='utf8'), ensure_ascii=False)
        for r in rows: r['user_name'] = r['user_name'] or names.get(r['review_id'])
    order = {i: n for n, i in enumerate(ids)}
    rows.sort(key=lambda r: order[r['review_id']])
    for d in ('in', 'out', 'th', 'sheets', 'vet'): os.makedirs(path(a, d), exist_ok=True)
    for n, r in enumerate(rows, 1):
        r['n'] = n; r['src'] = hashlib.md5(f"{r['star']}|{r['content']}".encode()).hexdigest()
        # 约 1/3 写感谢回复；一两个词的短评写不出对得上内容的回复，只从 4 个词以上的里抽一半
        r['t'] = len(re.findall(r'\w+', r['content'])) >= 4 and int(hashlib.md5(r['review_id'].encode()).hexdigest(), 16) % 2 == 0
    json.dump(rows, open(path(a, 'pending.json'), 'w', encoding='utf8'), ensure_ascii=False)
    for i in range(0, len(rows), a.chunk):
        with open(path(a, 'in', f'{i // a.chunk:03d}.txt'), 'w', encoding='utf8') as f:
            for r in rows[i:i + a.chunk]:
                h = '；'.join(k for k, rx in HINT.items() if re.search(rx, r['content']))
                f.write('|'.join([str(r['n']), 'T' if r['t'] else '-', str(r['star']), r['shop_key'], h or '-', flat(clean(r['content'])), flat(r['content_zh']) if SCRIPT.search(r['content']) else '',
                                  '店铺原回复：' + flat(r['reply_zh'] or r['reply']) if r['reply'] else '']) + '\n')
    print(f"待审 {len(rows)} 条 → {path(a, 'in')}（{(len(rows) - 1) // a.chunk + 1} 个文件）；带图 {sum(1 for r in rows if r['imgs'])} 条；仍缺买家名 {sum(1 for r in rows if not r['user_name'])}")


def images(a):
    from PIL import Image, ImageDraw, ImageFont, ImageOps
    L = []
    for r in load(a):
        for j, im in enumerate(r['imgs'] or []): L.append({'iid': len(L) + 1, 'n': r['n'], 'url': im[1] or im[0], 'f': path(a, 'th', f"{r['review_id']}_{j}.jpg")})

    def dl(x):
        ok = lambda: os.path.exists(x['f']) and os.path.getsize(x['f']) > 1500
        if ok(): return True
        small = x['url'].replace('origin-jpeg', 'resize-jpeg:360:360')
        for u in dict.fromkeys((small, x['url'])):
            subprocess.run(['curl', '-sSf', '--max-time', '30', '-o', x['f'], '--', u], capture_output=True)
            if ok():
                try: im = ImageOps.exif_transpose(Image.open(x['f'])).convert('RGB'); im.thumbnail((360, 360)); im.save(x['f'], 'JPEG', quality=85); return True
                except Exception: os.remove(x['f'])
        return False
    with ThreadPoolExecutor(12) as ex: got = list(ex.map(dl, L))
    for x, g in zip(L, got): x['ok'] = g
    json.dump(L, open(path(a, 'images.json'), 'w'))
    G = [x for x in L if x['ok']]
    for f in glob.glob(path(a, 'sheets', '*.jpg')): os.remove(f)
    CW, CH, CN, RN = 250, 272, 6, 4
    font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', 16)
    for s in range(0, len(G), CN * RN):
        sh = Image.new('RGB', (CN * CW, RN * CH), 'white'); d = ImageDraw.Draw(sh)
        for j, x in enumerate(G[s:s + CN * RN]):
            X, Y = j % CN * CW, j // CN * CH; im = Image.open(x['f']); im.thumbnail((CW - 6, CH - 26)); sh.paste(im, (X + 3, Y + 22))
            d.rectangle([X, Y, X + CW - 1, Y + 20], fill=(30, 30, 30)); d.text((X + 4, Y + 2), f"{x['iid']}", fill='white', font=font)
        sh.save(path(a, 'sheets', f'{s // (CN * RN):03d}.jpg'), quality=82)
    print(f"图片 {len(L)}，失效 {len(L) - len(G)}（{(len(L) - len(G)) / max(1, len(L)):.1%}），联系表 {-(-len(G) // (CN * RN))} 张 → {path(a, 'sheets')}")


def verdicts(a):
    """合并 out/*.tsv + vet/*.tsv → 待写回的行；任何一处不合规就列出来不写"""
    R = {r['n']: r for r in load(a)}; bad, out, seen = [], [], set()
    vet = {}
    for f in sorted(glob.glob(path(a, 'vet', '*.tsv'))):
        for ln in open(f, encoding='utf8'):
            p = ln.rstrip('\n').split('\t')
            if len(p) >= 2 and p[0].isdigit() and p[1] in ('K', 'R'): vet[int(p[0])] = p[1]
            elif ln.strip(): bad.append(f'{f}: {ln.strip()[:60]}')
    pics = collections.defaultdict(list)
    im = json.load(open(path(a, 'images.json'))) if os.path.exists(path(a, 'images.json')) else []
    lines = [(f, i, ln.rstrip('\n').split('\t')) for f in sorted(glob.glob(path(a, 'out', '*.tsv'))) for i, ln in enumerate(open(f, encoding='utf8'), 1) if ln.strip()]
    oks = {int(p[0]) for _, _, p in lines if len(p) > 1 and p[0].isdigit() and p[1] == 'OK'}
    if any(r['imgs'] for r in R.values()) and not im: sys.exit('还没跑 images')
    for x in im:
        if x['ok'] and x['n'] in oks and x['iid'] not in vet: bad.append(f"图 {x['iid']} 没有结论")
        if vet.get(x['iid']) == 'K': pics[x['n']].append(x['url'])
    for f, i, p in lines:
        at = f'{os.path.basename(f)}:{i}'
        if not p[0].isdigit() or int(p[0]) not in R: bad.append(f'{at} 编号不对'); continue
        n = int(p[0]); r = R[n]
        if n in seen: bad.append(f'{at} 重复 {n}')
        seen.add(n); base = {'review_id': r['review_id'], 'src': r['src']}
        if len(p) == 3 and p[1] == 'X' and p[2].strip(): out.append({**base, 'status': 'drop', 'reason': p[2].strip()}); continue
        p += [''] * (8 - len(p))
        if p[1] != 'OK' or len(p) != 8 or p[2] not in LANGS: bad.append(f'{at} 格式应为 OK<TAB>语言<TAB>英文<TAB>标题<TAB>回复<TAB>原文标题<TAB>原文回复，或 X<TAB>原因'); continue
        nl = lambda s: s.replace(' / ', '\n')
        lang, body = p[2], clean(r['content']) if p[3] == '=' else clean(nl(p[3]))
        lo = clean(r['content']) if lang in KEEP_LO else ''
        tE, rE, tL, rL = clean(p[4], True), clean(p[5]), clean(p[6], True), clean(p[7])
        e = []
        if not body: e.append('没有英文')
        if SCRIPT.search(body + tE + rE): e.append('英文里有别的文字')
        if p[3] == '=' and lang != 'en': e.append('不是英语不能写 =')
        for t, b in ((tE, body), (tL, lo)):
            if t and TITLE_BAD.search(t): e.append(f'标题含禁词：{TITLE_BAD.search(t).group(0)}')
            if t and re.sub(r'\W', '', t).lower() == re.sub(r'\W', '', b).lower(): e.append('标题 = 正文')
            if len(t) > 60: e.append('标题过长')
        if REPLY_BAD.search(rE + ' ' + rL): e.append('回复含禁词')
        if (tL or rL) and not lo: e.append('只有 es / th / ja 写原文标题 / 回复')
        if lo and bool(rE) != bool(rL): e.append('两种语言的回复要同时有')
        if r['t'] and not rE: e.append('标 T 的要有回复')
        if e: bad.append(f'{at} {n}：' + '；'.join(e)); continue
        out.append({**base, 'status': 'ok', 'lang': lang, 'name': name_of(r['user_name']), 'body_en': body, 'title_en': tE, 'reply_en': rE,
                    'body_lo': lo, 'title_lo': tL, 'reply_lo': rL, 'imgs': pics[n][:5]})
    todo = sorted(set(R) - seen)
    if todo: bad.append(f'没审完 {len(todo)} 条：{todo[:20]}')
    dup = [t for t, c in collections.Counter(x['reply_en'] for x in out if x.get('reply_en')).items() if c > 1]
    if dup: bad.append(f'回复重复 {len(dup)} 种：{dup[:3]}')
    return out, bad


def check(a):
    out, bad = verdicts(a); c = collections.Counter(x['status'] for x in out)
    print(f"可导 {c['ok']}（带图 {sum(1 for x in out if x.get('imgs'))}、标题 {sum(1 for x in out if x.get('title_en'))}、回复 {sum(1 for x in out if x.get('reply_en'))}），剔除 {c['drop']}")
    print('剔除原因', collections.Counter(re.split('[：:]', x['reason'])[0] for x in out if x['status'] == 'drop').most_common(12))
    print('语言', dict(collections.Counter(x['lang'] for x in out if x['status'] == 'ok')))
    if bad: print(f'要改 {len(bad)} 处：', *bad[:40], sep='\n  '); sys.exit(1)
    print('校验通过')
    return out


def save(a):
    out, tot = check(a), collections.Counter()
    for i in range(0, len(out), 300): tot.update(rpc('ai_review_jm_set', {'p_rows': out[i:i + 300]}))
    print(dict(tot))


if __name__ == '__main__':
    ap = argparse.ArgumentParser(); ap.add_argument('--work', required=True, help='每批一个目录，放仓库外'); sp = ap.add_subparsers(dest='cmd', required=True)
    p = sp.add_parser('fill'); p.add_argument('--days', type=int, default=30)
    p = sp.add_parser('pull'); p.add_argument('--code', default='new', help='款号数字，逗号分隔；new = 全部款号（配合 --since）'); p.add_argument('--since', type=int, help='只取最近 N 天')
    p.add_argument('--limit', type=int, default=400); p.add_argument('--chunk', type=int, default=100); p.add_argument('--ids', help='直接给评论 ID 文件')
    for c in ('images', 'check', 'save'): sp.add_parser(c)
    a = ap.parse_args(); globals()[a.cmd](a)
