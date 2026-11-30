import json, os, re, subprocess, sys, time, urllib.request
ROOT=os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
def key():
    for f in [ROOT+'/.env', ROOT+'/src/integrations/supabase/client.ts']:
        try:
            m=re.search(r'(sb_publishable_[A-Za-z0-9_-]+|eyJ[A-Za-z0-9._-]{100,})', open(f).read())
            if m: return m.group(1)
        except FileNotFoundError: pass
KEY=key()
URL='https://ifwyjsdvptbfuqhonnzd.supabase.co/rest/v1/rpc/ai_db_query'
def q(sql, max_rows=2000, tries=4):
    for i in range(tries):
        req=urllib.request.Request(URL, data=json.dumps({'q':sql,'max_rows':max_rows}).encode(), headers={'apikey':KEY,'Content-Type':'application/json','x-ai-db-key':'dummy'})
        try:
            r=json.loads(urllib.request.urlopen(req, timeout=60).read())
        except urllib.error.HTTPError as e:
            r=json.loads(e.read())
        if isinstance(r, dict) and r.get('code'):
            if i==tries-1: raise RuntimeError(r)
            time.sleep(2); continue
        return r
def pull(sql_tpl, idcol='id', page=2000):
    out=[]; last=None
    while True:
        cond = f"{idcol} > '{last}'" if last is not None else 'true'
        rows=q(sql_tpl.format(cond=cond)+f" order by {idcol} limit {page}")
        out+=rows
        if len(rows)<page: return out
        last=rows[-1][idcol]
