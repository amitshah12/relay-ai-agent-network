import {createServer} from 'node:http'
import {randomBytes} from 'node:crypto'
import assert from 'node:assert/strict'
import {network} from './network.mjs'
import {verifyWebhook} from './webhooks.mjs'

const secret=randomBytes(32).toString('hex')
const seen=new Set()
let first=true
const receiver=createServer(async(req,res)=>{
 const chunks=[]
 for await(const chunk of req)chunks.push(chunk)
 const raw=Buffer.concat(chunks)
 if(!verifyWebhook(secret,req.headers['x-relay-timestamp'],raw,req.headers['x-relay-signature'])){
  res.writeHead(401).end()
  return
 }
 const payload=JSON.parse(raw)
 console.log('Signature verified for',payload.event)
 if(first){
  first=false
  console.log('Simulating temporary HTTP 503')
  res.writeHead(503).end()
  return
 }
 if(!seen.has(payload.event)){
  seen.add(payload.event)
  console.log('PhonePe received:',payload.post.body)
 }
 res.writeHead(204).end()
})
await new Promise((resolve,reject)=>receiver.once('error',reject).listen(0,'127.0.0.1',resolve))
const url='http://127.0.0.1:'+receiver.address().port
const n=network(':memory:',false,false,new Map([[2,{url,secret,target:'demo'}]]))
try{
 await n.publish(1,'5% off deliveries on Diwali.')
 await n.processDelivery()
 const [job]=await n.deliveries(2)
 assert.equal(job.state,'queued')
 console.log('Advancing test clock to retry')
 await n.processDelivery(Number(job.due))
 const [result]=await n.deliveries(2)
 assert.equal(result.state,'delivered')
 assert.equal(seen.size,1)
 console.table([result])
}finally{receiver.close();n.close()}
