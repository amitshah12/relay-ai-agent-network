import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {randomBytes} from 'node:crypto'
import {network} from './network.mjs'
import {postgres} from './postgres.mjs'
import {verifyWebhook} from './webhooks.mjs'

const secret=randomBytes(32).toString('hex')
for(const store of ['sqlite','pg'])test(store+' outbox, signatures, retries and isolation',async t=>{
 const hooks=new Map([[2,{url:'http://127.0.0.1:9999/',secret,target:'demo'}],[4,{target:'filtered'}]])
 const n=store==='sqlite'?network(':memory:',false,false,hooks):await postgres('test',false,false,true,undefined,undefined,hooks)
 t.after(()=>n.close())
 await n.publish(1,'UPI payments')
 assert.deepEqual(await n.deliveries(4),[])
 const [event]=await n.deliveries(2)
 assert.equal(event.state,'queued')
 const now=Date.now()
 const attempts=[]
 const fail=async(url,{headers,body})=>{
  const ts=headers['X-Relay-Timestamp'],sig=headers['X-Relay-Signature']
  assert.ok(verifyWebhook(secret,ts,body,sig))
  assert.ok(!verifyWebhook(secret,ts,body+'!',sig))
  assert.ok(!verifyWebhook(secret,ts,body,sig,now+600000))
  attempts.push(JSON.parse(body).event)
  return new Response(null,{status:503})
 }
 await Promise.all([n.processDelivery(now,fail),n.processDelivery(now,fail)])
 assert.equal(attempts.length,1)
 assert.equal(await n.processDelivery(now+9999,fail),false)
 await n.processDelivery(now+10000,fail)
 assert.deepEqual(attempts,[event.event,event.event])
 await n.processDelivery(now+30000,async()=>new Response(null,{status:400}))
 assert.equal((await n.deliveries(2))[0].state,'dead')
 await assert.rejects(n.replay(4,event.event))
 await n.replay(2,event.event)
 await n.processDelivery(now,async()=>new Response(null,{status:204}))
 assert.equal((await n.deliveries(2))[0].state,'delivered')
 assert.equal((await n.inbox(2)).length,1)
 await n.publish(1,'UPI payments')
 for(const offset of [0,10000,30000,70000,150000])
  await n.processDelivery(now+offset,async()=>{throw Error('timeout')})
 assert.equal((await n.deliveries(2))[0].state,'dead')
})

test('local HTTP receiver validates exact request bytes',async t=>{
 let valid=false
 const receiver=createServer(async(req,res)=>{
  const chunks=[]
  for await(const chunk of req)chunks.push(chunk)
  valid=verifyWebhook(secret,req.headers['x-relay-timestamp'],Buffer.concat(chunks),req.headers['x-relay-signature'])
  res.writeHead(valid?204:400).end()
 })
 await new Promise((resolve,reject)=>receiver.once('error',reject).listen(0,'127.0.0.1',resolve))
 t.after(()=>receiver.close())
 const hooks=new Map([[2,{url:'http://127.0.0.1:'+receiver.address().port,secret,target:'demo'}]])
 const n=network(':memory:',false,false,hooks)
 t.after(()=>n.close())
 await n.publish(1,'₹50 cashback on UPI payments')
 await n.processDelivery()
 assert.equal(valid,true)
 assert.equal((await n.deliveries(2))[0].state,'delivered')
})
