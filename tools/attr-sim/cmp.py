import json,sys,collections
d=json.load(open(sys.argv[1]))
same=diff=0; gs=gd=0.0; dif=collections.Counter(); ex=[]
for c,v,ct,b0,s0,m0,b1,s1,m1,g,cost,o,sw,r0,r1 in d:
    if (b0,s0)==(b1,s1): same+=1; gs+=g
    else:
        diff+=1; gd+=g; dif[(c,b0,s0,m0,'->',b1,s1,m1)]+=g
        if len(ex)<5: ex.append((c,v,ct,b0,s0,m0,b1,s1,m1,g))
print('same',same,round(gs,2),'diff',diff,round(gd,2))
for k,val in dif.most_common(15): print(round(val,2),k)
for e in ex: print(e)
