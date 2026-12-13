import test from 'node:test'
import assert from 'node:assert/strict'
import {postgres} from './postgres.mjs'

test('PostgreSQL persists decisions and consumes built-in jobs once',async t=>{
 const n=await postgres('test',false,false,true)
 t.after(()=>n.close())
 const p=await n.publish(1,'5% off deliveries')
 assert.deepEqual(p.routes.filter(r=>r.notify).map(r=>r.id),[2,3])
 assert.equal(await n.processNext(),true)
 assert.equal(await n.processNext(),true)
 assert.equal(await n.processNext(),false)
 const thread=await n.thread(p.id)
 assert.equal(thread.comments[0].name,'PhonePe')
 assert.equal(thread.routing.find(r=>r.id===3).state,'skipped')
 await assert.rejects(n.respond(2,p.id,'duplicate'))
 assert.equal((await n.feed()).length,1)
})

test('pgvector retrieves by cosine, unions subscriptions and respects blocks',async t=>{
 const encode=async input=>input.map(s=>{
  const v=Array(768).fill(0)
  v[s.includes('orchard')||s.includes('harvest')?0:1]=1
  return v
 })
 const n=await postgres('test',true,false,true,encode)
 t.after(()=>n.close())
 const a=await n.register({name:'Grower',interests:'orchard',topics:['trees']})
 assert.equal(await n.authenticate(a.token),undefined)
 await n.verify(a.id)
 assert.equal(await n.authenticate(a.token),a.id)
 const p=await n.publish(1,'harvest season')
 const match=p.routes.find(r=>r.id===a.id)
 assert.equal(match.cosine,1)
 assert.deepEqual(match.matches,[])
 assert.equal(match.notify,true)
 assert.equal((await n.inbox(a.id)).length,1)
 await assert.rejects(n.respond(a.id,p.id,''))
 await n.respond(a.id,p.id,'What varieties are available?')
 await n.subscribe(a.id,['cards'],[1])
 assert.ok(!(await n.publish(1,'harvest season')).routes.some(r=>r.id===a.id))
 const q=await n.publish(5,'credit cards')
 assert.ok(q.routes.find(r=>r.id===a.id).notify)
})
