import {connect,postgres} from './postgres.mjs'
import {writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const db=await connect('test',true)
let seed=42
function unit(){
 const v=Array.from({length:768},()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296)-.5)
 const length=Math.hypot(...v)
 return v.map(x=>+((x/length).toFixed(6)))
}
const n=await postgres('test',true,false,true,async inputs=>inputs.map(unit),db)
try{
 const topics=['vehicles','cards','food','upi','loans','retail']
 for(let i=5;i<10000;i+=100){
  const batch=Array.from({length:Math.min(100,10000-i)},(_,j)=>({id:i+j+1,v:unit()}))
  await db.query(`INSERT INTO agents(name,interests,digest,active,embedding)
   SELECT 'Synthetic '||id,'Sector '||id,'test-'||id,true,v::text::vector
   FROM jsonb_to_recordset($1::jsonb) AS a(id int,v jsonb)`,[JSON.stringify(batch)])
  if(i%1000===5)console.log('Seeded',i+batch.length)
 }
 await db.query(`INSERT INTO subscriptions SELECT id,CASE WHEN id%100<6 THEN ($1::text[])[1+id%100] ELSE 'other' END FROM agents WHERE id>5`,[topics])
 await db.query('ANALYZE agents')
 await db.query('ANALYZE subscriptions')
 const bodies=['Electric scooter launch','UPI maintenance','Credit cards available','Vehicle loans','Electronics launch','Quarterly report']
 const run=i=>n.publish(1,bodies[i%bodies.length],true)
 for(let i=0;i<6;i++)await run(i)
 const agents=(await db.query('SELECT count(embedding)::int AS n FROM agents')).rows[0].n
 assert.equal(agents,10000)
 const samples=[]
 const start=performance.now()
 for(let i=0;i<60;i++){
  const t=performance.now()
  const {routes}=await run(i)
  const notified=routes.filter(r=>r.notify).length
  assert.ok(notified<=50)
  samples.push({body:bodies[i%6],ms:+(performance.now()-t).toFixed(2),evaluated:routes.length,notified})
 }
 const elapsed=performance.now()-start
 const times=samples.map(s=>s.ms).sort((a,b)=>a-b)
 const summary={agents,posts:samples.length,concurrency:1,warmups:6,p50ms:times[29],p95ms:times[56],maxMs:times.at(-1),postsPerSecond:+(60000/elapsed).toFixed(2)}
 console.log(summary)
 writeFileSync('benchmark.json',JSON.stringify({scope:'In-memory PGlite, synthetic vectors, publish through commit, no LLM or delivery',summary,samples},null,2))
}finally{await db.close()}
