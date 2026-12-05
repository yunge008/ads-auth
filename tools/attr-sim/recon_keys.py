import json, collections
d=json.load(open('keys.json'))
def agg(rows):
    m=collections.defaultdict(lambda:[0.0,0.0,0])
    for r in rows:
        k=(r['vid'] or '', r['product_id'] or '')
        m[k][0]+=float(r['cost'] or 0); m[k][1]+=float(r['gmv'] or 0); m[k][2]+=int(r['orders'] or 0)
    return m
rep={}
for c in sorted(d):
    a=agg(d[c].get('api',[])); e=agg(d[c].get('excel',[]))
    T=lambda m,i: round(sum(v[i] for v in m.values()),2)
    onlyA=[k for k in a if k not in e]; onlyE=[k for k in e if k not in a]
    both=[k for k in a if k in e]
    s=lambda m,ks,i: round(sum(m[k][i] for k in ks),2)
    gdiff=[(k,round(a[k][1]-e[k][1],2),a[k][2]-e[k][2]) for k in both if abs(a[k][1]-e[k][1])>0.05 or a[k][2]!=e[k][2]]
    cdiff=[(k,round(a[k][0]-e[k][0],2)) for k in both if abs(a[k][0]-e[k][0])>0.05]
    print(f"== {c}: 花费 接口{T(a,0)} 上传{T(e,0)} 差{round(T(a,0)-T(e,0),2)} | GMV 差{round(T(a,1)-T(e,1),2)} | 订单 {T(a,2)}/{T(e,2)}")
    print(f"   键 接口{len(a)} 上传{len(e)} 共{len(both)} | 仅接口 {len(onlyA)} 键 花费{s(a,onlyA,0)} GMV{s(a,onlyA,1)} 单{s(a,onlyA,2)} | 仅上传 {len(onlyE)} 键 花费{s(e,onlyE,0)} GMV{s(e,onlyE,1)} 单{s(e,onlyE,2)}")
    print(f"   共有键 GMV/订单不同 {len(gdiff)} 个: GMV {round(sum(x[1] for x in gdiff),2)} 单 {sum(x[2] for x in gdiff)}; 花费差>0.05 {len(cdiff)} 个 合计 {round(sum(x[1] for x in cdiff),2)} (正{round(sum(x[1] for x in cdiff if x[1]>0),2)} 负{round(sum(x[1] for x in cdiff if x[1]<0),2)})")
    for x in sorted(gdiff,key=lambda x:-abs(x[1]))[:6]: print('     ',x, [round(v,2) for v in a[x[0]]], [round(v,2) for v in e[x[0]]])
    oa_gmv=[k for k in onlyA if a[k][1]>0.005 or a[k][2]]
    for k in oa_gmv[:6]: print('      仅接口有成交',k,[round(v,2) for v in a[k]])
    oe_gmv=[k for k in onlyE if e[k][1]>0.005 or e[k][2]]
    for k in oe_gmv[:6]: print('      仅上传有成交',k,[round(v,2) for v in e[k]])
