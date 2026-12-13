import test from 'node:test'
import assert from 'node:assert/strict'
import {route,rerank} from './router.mjs'

const post={author:1,name:'Merchant',body:'UPI payments'}
const agents=Array.from({length:56},(_,i)=>({
 id:i+1,name:'Agent '+i,active:i!==1,blocked:i===2?[1]:[],
 interests:'merchant',topics:['upi'],feedback:0
}))
const rows=route(post,agents)

test('eligibility precedes judging and only 50 profiles are sent',async()=>{
 const seen=[]
 const result=await rerank(post,agents,rows,async(_,batch)=>{
  assert.ok(batch.length<=10)
  seen.push(...batch.map(a=>a.id))
  return Object.fromEntries(batch.map(a=>[a.id,'direct']))
 })
 assert.deepEqual(seen,Array.from({length:50},(_,i)=>i+4))
 assert.equal(result.filter(r=>r.notify).length,50)
 assert.ok(result.filter(r=>r.rank>50).every(r=>!r.notify))
})

test('judge can suppress a keyword match and promote an indirect opportunity',async()=>{
 const input=[rows[0],{...rows[1],score:.55,notify:false}]
 const ranked=await rerank(post,agents,input,async()=>({4:'none',5:'complementary'}))
 assert.deepEqual(ranked.map(r=>[r.id,r.notify]),[[5,true],[4,false]])
 assert.equal(input[0].notify,true)
})

test('model enthusiasm alone cannot promote a weak match',async()=>{
 const [r]=await rerank(post,agents,[{...rows[0],score:.35,notify:false}],async()=>({4:'direct'}))
 assert.equal(r.notify,false)
 assert.ok(r.modelScore>.75)
})

test('missing, invalid and failed judgments retain the original decision',async()=>{
 for(const judge of [async()=>({4:'invalid'}),async()=>{throw Error('timeout')}]){
  const ranked=await rerank(post,agents,rows.slice(0,2),judge)
  assert.ok(ranked.every(r=>r.grade==='fallback'&&r.notify&&r.score===r.baseline))
 }
})
