#!/usr/bin/env python3
"""库内评论定期翻译：取待译 → 人工（Claude / Codex）译成 TSV → 写回库 → 追加飞书「总评论表」→ 标记两列同步进库。用法见 README.md。
仓库公开：评论原文、译文、口令都只放工作目录 / 环境变量，不进仓库。"""
import argparse, collections, datetime as dt, glob, hashlib, json, os, re, sys, time, urllib.error, urllib.parse, urllib.request

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
SB = 'https://ifwyjsdvptbfuqhonnzd.supabase.co'
FS = 'https://open.feishu.cn/open-apis'
WIKI, SHEET = 'WOVdw1QOSiW4iVk1bYoclPEDnRe', 'kYSbOX'
COLS = ['站点', '星级', '评论内容', '评论内容（中文）', '回复内容', '回复内容（中文）', '回复数', 'SKU', 'Seller SKU（原始）', '商品名称',
        '评论 ID', '订单 ID', '商品 ID', 'SKU ID', 'SKU 规格', '用户名', '评论时间', '评价图数量',
        '评论图1', '评论图2', '评论图3', '评论图4', '评论图5', '评论图6', '分类', 'shopify已同步']
MAX_CELLS = 5_000_000      # 飞书单个工作表单元格上限（含空格子）


# ── 接口 ──────────────────────────────────────────────────────────────────
def http(method, url, headers, body=None, tries=4):
    data = json.dumps(body, ensure_ascii=False).encode() if body is not None else None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, data, {'Content-Type': 'application/json; charset=utf-8', **headers}, method=method)
            return json.load(urllib.request.urlopen(req, timeout=120))
        except urllib.error.HTTPError as e:
            msg = f'HTTP {e.code} {e.read().decode(errors="replace")[:300]}'
            if e.code < 500 and e.code != 429: sys.exit(f'{url[:90]}：{msg}')
        except (urllib.error.URLError, TimeoutError) as e:
            msg = str(e)
        time.sleep(2 * (i + 1))
    sys.exit(f'{url[:90]}：{msg}')


def sb_headers():
    env = open(os.path.join(ROOT, '.env'), encoding='utf8').read()
    key = re.search(r'PUBLISHABLE_KEY\s*=\s*"?([^"\n]+)', env).group(1)   # 前端公开 key
    # AI_DB_KEY = 「AI只读」账号口令；项目云环境由代理自动注入，不用设
    return {'apikey': key, 'x-ai-db-key': os.environ.get('AI_DB_KEY', 'injected')}


def sql(q):
    return http('POST', SB + '/rest/v1/rpc/ai_db_query', sb_headers(), {'q': q})


def pages(cols, where, join=''):
    """按评论 ID 翻页（只读通道单次最多 2000 行、3 秒）"""
    out, last = [], ''
    while True:
        r = sql(f"select {cols} from review_texts r {join} where review_id > '{last}' and {where} order by review_id limit 1000")
        out += r
        if len(r) < 1000: return out
        last = r[-1]['review_id']


# ── 文本 ──────────────────────────────────────────────────────────────────
norm = lambda s: re.sub(r'\s*\n\s*', ' / ', re.sub(r'[ \t\r]+', ' ', s or '')).strip()
has_words = lambda s: any(c.isalnum() for c in s)
key = lambda kind, t: kind + hashlib.md5(t.encode()).hexdigest()[:10]
pend = "((coalesce(content,'') <> '' and content_zh is null) or (coalesce(reply,'') <> '' and reply_zh is null))"


def load_zh(work):
    zh = {}
    for f in sorted(glob.glob(os.path.join(work, 'zh_out', '*.tsv'))):
        for n, ln in enumerate(open(f, encoding='utf8'), 1):
            if not ln.strip(): continue
            p = ln.rstrip('\n').split('\t')
            if len(p) != 2 or not p[1].strip(): sys.exit(f'{f}:{n} 应为「key<TAB>中文」')
            zh[p[0]] = p[1].strip()
    return zh


def translate(zh, kind, text):
    t = norm(text)
    if not has_words(t): return text.strip()          # 只有表情 / 标点：原样当译文，否则永远算待译
    v = zh.get(key(kind, t))
    return v.replace(' / ', '\n') if v else None


def pull(a):
    rows = pages('review_id, shop_key, content, content_zh, reply, reply_zh', pend)
    for d in ('zh_in', 'zh_out'): os.makedirs(os.path.join(a.work, d), exist_ok=True)
    json.dump(rows, open(os.path.join(a.work, 'pending.json'), 'w', encoding='utf8'), ensure_ascii=False)
    done, todo = load_zh(a.work), {}
    for r in rows:
        for kind, src in (('C', 'content'), ('R', 'reply')):
            t = norm(r[src])
            if t and not r[src + '_zh'] and has_words(t) and key(kind, t) not in done: todo[key(kind, t)] = (r['shop_key'], t)
    for f in glob.glob(os.path.join(a.work, 'zh_in', '*.txt')): os.remove(f)
    items = list(todo.items()); tag = dt.date.today().strftime('%m%d')
    for i in range(0, len(items), a.chunk):
        with open(os.path.join(a.work, 'zh_in', f'{tag}_{i // a.chunk:02d}.txt'), 'w', encoding='utf8') as f:
            f.writelines(f'{k}|{s}|{t}\n' for k, (s, t) in items[i:i + a.chunk])
    print(f'待译评论 / 回复 {len(rows)} 条，去重后 {len(items)} 段，分 {-(-len(items) // a.chunk)} 个文件：{a.work}/zh_in')


def check(a):
    zh, bad = load_zh(a.work), 0
    for f in sorted(glob.glob(os.path.join(a.work, 'zh_in', '*.txt'))):
        src = dict((p[0], p[2]) for p in (ln.rstrip('\n').split('|', 2) for ln in open(f, encoding='utf8')))
        miss = [k for k in src if k not in zh]
        same = [k for k in src if k in zh and not re.search('[一-鿿]', zh[k]) and re.search(r'[^\W\d_]{4}', src[k])]
        lines = [k for k in src if k in zh and src[k].count(' / ') != zh[k].count(' / ')]
        nums = [k for k in src if k in zh and collections.Counter(re.findall(r'\d+/\d+', src[k])) != collections.Counter(re.findall(r'\d+/\d+', zh[k]))]
        bad += len(miss)
        print(f'{os.path.basename(f)}：{len(src)} 段，缺 {len(miss)}，译文无中文 {len(same)}，换行数不同 {len(lines)}，评分数字不同 {len(nums)}', (miss + same + nums)[:6] or '')
    sys.exit(1 if bad else 0)


def save(a):
    zh, body = load_zh(a.work), []
    for r in json.load(open(os.path.join(a.work, 'pending.json'), encoding='utf8')):
        x = {'id': r['review_id']}
        for kind, src in (('C', 'content'), ('R', 'reply')):
            if r[src] and not r[src + '_zh']:
                v = translate(zh, kind, r[src])
                if v: x[src], x[src + '_zh'] = r[src], v
        if len(x) > 1: body.append(x)
    tot = collections.Counter()
    for i in range(0, len(body), 200):
        tot.update(http('POST', SB + '/functions/v1/reviews', sb_headers(), {'action': 'zh_fill', 'rows': body[i:i + 200]}))
    left = sql(f'select count(*) n from review_texts where {pend}')[0]['n']
    print(f"提交 {len(body)} 条：填入 {tot['filled']}，已有译文 {tot['kept']}，原文已变 {tot['changed']}，库里找不到 {tot['missing']}；库内仍待译 {left} 条")


# ── 飞书 ──────────────────────────────────────────────────────────────────
class Feishu:
    def __init__(self):
        sec = os.environ.get('FEISHU_APP_SECRET') or os.environ.get('FEISHU_SECRET')
        r = http('POST', FS + '/auth/v3/tenant_access_token/internal', {}, {'app_id': os.environ['FEISHU_APP_ID'], 'app_secret': sec})
        self.h = {'Authorization': 'Bearer ' + r['tenant_access_token']}
        self.st = self('GET', f'/wiki/v2/spaces/get_node?token={WIKI}')['node']['obj_token']

    def __call__(self, m, path, body=None):
        r = http(m, FS + path, self.h, body, tries=4 if m == 'GET' else 1)   # 写入不自动重试，避免重复追加
        if r.get('code') != 0: sys.exit(f"飞书 {m} {path[:70]}：{r.get('code')} {r.get('msg')}")
        return r.get('data') or {}

    def rows(self):
        s = self('GET', f'/sheets/v3/spreadsheets/{self.st}/sheets/{SHEET}')['sheet']['grid_properties']
        return s['row_count'], s['column_count']

    def get(self, rng, opt='valueRenderOption=ToString&dateTimeRenderOption=FormattedString'):
        return self('GET', f'/sheets/v2/spreadsheets/{self.st}/values/{SHEET}!{rng}?{opt}')['valueRange'].get('values') or []


def norm_code(s):
    """商家 SKU → 货号，与 skill tk-reviews-to-judgeme 的 norm_code 同规则"""
    s = str(s or '').strip().upper()
    if re.match(r'^[BD]\d', s): return s
    m = re.match(r'^(AR|NE)?[\s\-_]*(\d{3,4})(?!\d)', s)
    if not m: return ''
    p, c = m.group(1) or '', m.group(2)
    if p == 'AR' and c == '000': return 'AR000'
    if p == 'AR' and c == '063': c = '1063'
    return p + c if c[0] in '12345678' else ''


def serial(ts):
    return (dt.datetime.fromisoformat(ts) - dt.datetime(1899, 12, 30)).total_seconds() / 86400


def feishu(a):
    fs = Feishu(); n, cols = fs.rows()
    if fs.get('A1:Z1')[0] != COLS: sys.exit('飞书表头与 26 列约定不一致，停止')
    have = set()
    for s in range(2, n + 1, 5000): have.update(str(r[0]) for r in fs.get(f'K{s}:K{min(n, s + 4999)}') if r and r[0])
    zh = load_zh(a.work)
    db = pages("""review_id, shop_key, star, content, content_zh, reply, reply_zh, product_id, sku_id, seller_sku spec, order_id, user_name, review_at, img_count, imgs,
        (select max(c.seller_sku) from sku_catalog c where c.sku_id = r.sku_id and c.country = r.shop_key) raw,
        (select p.title from review_products p where p.shop_key = r.shop_key and p.product_id = r.product_id) title""", f"review_at >= '{a.since}'")
    out, wait, nosku = [], 0, 0
    for r in sorted((r for r in db if r['review_id'] not in have), key=lambda r: (r['review_at'], r['review_id'])):
        cz = (r['content_zh'] or translate(zh, 'C', r['content'])) if r['content'] else ''
        rz = (r['reply_zh'] or translate(zh, 'R', r['reply'])) if r['reply'] else ''
        if cz is None or rz is None: wait += 1; continue
        code = norm_code(r['raw']); nosku += not code
        pics = [{'type': 'url', 'text': f'查看图片{i}', 'link': u[1]} for i, u in enumerate((r['imgs'] or [])[:6], 1)]
        out.append([r['shop_key'], r['star'], r['content'] or '', cz, r['reply'] or '', rz, 1 if r['reply'] else 0, code, r['raw'] or '', r['title'] or '',
                    r['review_id'], r['order_id'] or '', r['product_id'], r['sku_id'] or '', r['spec'] or '', r['user_name'] or '', serial(r['review_at']),
                    r['img_count'], *pics, *[None] * (6 - len(pics)), None, None])
    left = (MAX_CELLS // cols) - n
    print(f'飞书 {n - 1} 行；库内 {a.since} 起 {len(db)} 条，待追加 {len(out)}，未译跳过 {wait}，缺货号 {nosku}；工作表还能放 {left} 行', collections.Counter(r[0] for r in out))
    if len(out) > left: sys.exit('超过飞书单表 500 万单元格上限，停止')
    if left - len(out) < 3000: print('⚠️ 飞书剩余不到 3,000 行，提醒负责人停写飞书或另开工作表')
    if a.dry_run or not out: return

    def add(rows, s):                                   # range 行数须 ≥ 写入行数；从最后一行数据起算，接在其后
        fs('POST', f'/sheets/v2/spreadsheets/{fs.st}/values_append?insertDataOption=INSERT_ROWS', {'valueRange': {'range': f'{SHEET}!A{s - 1}:Z{s + len(rows) - 2}', 'values': rows}})
    def verify(s, rows):
        back = fs.get(f'A{s}:Z{s + len(rows) - 1}')
        bad = [i for i, (x, y) in enumerate(zip(back, rows)) if [str(x[k] or '').strip() for k in (0, 1, 10, 11, 12, 13)] != [str(y[k]).strip() for k in (0, 1, 10, 11, 12, 13)]
               or re.sub(r'[\s\\]', '', str(x[3] or '')) != re.sub(r'[\s\\]', '', y[3]) or bool(x[18]) != bool(y[18])]
        if len(back) != len(rows) or bad: sys.exit(f'读回不一致：第 {s} 行起 {len(rows)} 行，异常 {len(bad)} 行，例 {back[bad[0]] if bad else ""}')
    start = n + 1
    add(out[:1], start); verify(start, out[:1]); print(f'试写第 {start} 行读回一致')
    for i in range(1, len(out), 400):
        add(out[i:i + 400], start + i); verify(start + i, out[i:i + 400]); print(f'已写 {min(i + 400, len(out))} / {len(out)}', flush=True)
    for s in range(start, start + len(out), 5000):
        fs('PUT', f'/sheets/v2/spreadsheets/{fs.st}/style', {'appendStyle': {'range': f'{SHEET}!Q{s}:Q{min(s + 4999, start + len(out) - 1)}', 'style': {'formatter': 'yyyy/MM/dd'}}})
    print(f'追加完成：第 {start}～{start + len(out) - 1} 行（回退 = 删除这些行）')


def marks(a):
    """飞书「分类」「shopify已同步」和原始商家 SKU → 库 review_marks（单向；「分类」只在首次建行时带入）"""
    fs = Feishu(); n, _ = fs.rows()
    if fs.get('A1:Z1')[0] != COLS: sys.exit('飞书表头与 26 列约定不一致，停止')
    src = {}
    for s in range(2, n + 1, 5000):
        e = min(n, s + 4999); ids, yz = fs.get(f'I{s}:K{e}'), fs.get(f'Y{s}:Z{e}')
        if len(ids) != e - s + 1 or len(yz) != len(ids): sys.exit(f'飞书第 {s}～{e} 行没读全，停止')
        for (raw, _, rid), (y, z) in zip(ids, yz):
            if not rid: continue
            if str(rid) in src: sys.exit(f'飞书评论 ID 重复：{rid}，停止')
            tags = [t.strip() for t in re.split('[,，]', str(y or '')) if t.strip()]
            src[str(rid)] = (tags or None, str(z or '').strip() or None, str(raw or '').strip() or None)
    db = {r['review_id']: (r['tags'], r['shopify_file'], r['merchant_sku'], r['has']) for r in
          pages('review_id, m.tags, m.shopify_file, m.merchant_sku, m.review_id is not null has', 'true', 'left join review_marks m using (review_id)')}
    src = {i: (db[i][0], *v[1:]) if i in db and db[i][3] else v for i, v in src.items()}   # 分类已迁完，之后以库为准（网页补 tag 不被飞书覆盖）
    todo = [i for i, v in src.items() if i in db and (db[i][:3] != v or not db[i][3])]
    wipe = [i for i in todo if any(o and not v for o, v in zip(db[i], src[i][:2]))]
    print(f'飞书 {len(src)} 条，库内有 {sum(i in db for i in src)} 条，待写 {len(todo)}，其中清空已有标记 {len(wipe)}', wipe[:5] or '')
    if len(wipe) > 100 and not a.allow_wipe: sys.exit('清空超过 100 条，先核对飞书是否被误删；确认后加 --allow-wipe')
    if a.dry_run: return
    tot = collections.Counter()
    for i in range(0, len(todo), 1000):
        body = [dict(review_id=x, tags=src[x][0], shopify_file=src[x][1], merchant_sku=src[x][2]) for x in todo[i:i + 1000]]
        tot.update(http('POST', SB + '/rest/v1/rpc/ai_review_marks_set', sb_headers(), {'p_rows': body}))
    got = sql('select count(tags) y, count(shopify_file) z, count(*) n from review_marks')[0]
    print(f"写入 {tot['changed']}，未变 {tot['same']}，库里找不到 {tot['missing']}；库内有分类 {got['y']}、有 shopify {got['z']}、共 {got['n']} 条；"
          f"飞书有 shopify {sum(bool(v[1]) for v in src.values())}")


ap = argparse.ArgumentParser(); ap.add_argument('--work', required=True, help='工作目录（仓库外）'); sp = ap.add_subparsers(dest='cmd', required=True)
c = sp.add_parser('pull'); c.add_argument('--chunk', type=int, default=300)
sp.add_parser('check'); sp.add_parser('save')
c = sp.add_parser('feishu'); c.add_argument('--since', default=(dt.date.today() - dt.timedelta(days=60)).isoformat()); c.add_argument('--dry-run', action='store_true')
c = sp.add_parser('marks'); c.add_argument('--dry-run', action='store_true'); c.add_argument('--allow-wipe', action='store_true')
a = ap.parse_args(); {'pull': pull, 'check': check, 'save': save, 'feishu': feishu, 'marks': marks}[a.cmd](a)
