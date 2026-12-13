import {profiles,embed,route,rerank,applyEvidence} from './router.mjs'
import {readFileSync} from 'node:fs'
import {writeFileSync} from 'node:fs'

// IDs follow the five seeded profiles. Labels represent notification relevance.
const cases=[
 [1,'5% off all deliveries on Diwali.',[2,3]],
 [1,'Hiring engineers for our payments team',[]],
 [1,'The restaurant discount has expired',[]],
 [5,'New electric scooter launch with EMI financing',[3,4]],
 [5,'New motorcycles arrive tomorrow',[4]],
 [4,'Seeking lenders for two-wheeler purchases',[3]],
 [2,'Looking for restaurant partners for QR ordering',[1]],
 [3,'UPI settlement outage for merchants',[2]],
 [1,'Office closed for annual maintenance',[]],
 [1,'Seeking online sellers for a smartphone launch',[5]],
 [5,'Save big on every order this weekend',[2,3]],
 [4,'Our team won the corporate cricket match',[]]
]
const posts=cases.map(([author,body,expected])=>({author,name:profiles[author-1][0],body,expected}))
const replay=process.argv.includes('--replay')
const report='evaluation-phase7.json'
const cached=replay?JSON.parse(readFileSync(report,'utf8')).records:null
const vectors=replay?[]:await embed([...profiles.map(p=>'search_document: '+p[1]),...posts.map(p=>'search_query: '+p.body)])
const agents=profiles.map(([name,interests,topics],i)=>({id:i+1,name,interests,topics,active:true,blocked:[],feedback:0,vector:vectors[i]}))
const records=[]
for(const [i,post] of posts.entries()){
 if(replay){
  const old=cached[i]
  if(old.body!==post.body||old.author!==post.author)throw Error('Stale replay')
  const ranked=applyEvidence(post,old.ranked.map(r=>({...r,score:r.modelScore??r.score,notify:(r.modelScore??r.score)>=.75})))
  records.push({...old,...post,ranked,reranked:ranked.filter(r=>r.notify).map(r=>r.id)})
  continue
 }
 const base=route(post,agents,vectors[agents.length+i])
 const start=performance.now()
 const ranked=await rerank(post,agents,base)
 if(ranked.some(r=>r.grade==='fallback'))throw Error('Incomplete judge response for case '+i)
 const selected=rows=>rows.filter(r=>r.notify).map(r=>r.id)
 records.push({...post,baseline:selected(base),reranked:selected(ranked),judgeMs:Math.round(performance.now()-start),ranked})
}
function metrics(method){
 let tp=0,fp=0,fn=0
 for(const r of records){
  for(const id of r[method])r.expected.includes(id)?tp++:fp++
  fn+=r.expected.filter(id=>!r[method].includes(id)).length
 }
 return {tp,fp,fn,precision:tp/(tp+fp||1),recall:tp/(tp+fn),f1:2*tp/(2*tp+fp+fn)}
}
for(const r of records)r.unguarded=r.ranked.filter(a=>a.modelScore>=.75).map(a=>a.id)
const summary={baseline:metrics('baseline'),unguarded:metrics('unguarded'),reranked:metrics('reranked')}
console.table(summary)
console.table(records.map(({body,expected,baseline,reranked,judgeMs})=>({body,expected:String(expected),baseline:String(baseline),reranked:String(reranked),judgeMs})))
writeFileSync(report,JSON.stringify({summary,records},null,2))
