import {createHash,createHmac,randomUUID,timingSafeEqual} from 'node:crypto'
import {readFileSync} from 'node:fs'

export const schema=`CREATE TABLE IF NOT EXISTS deliveries(
 event text PRIMARY KEY,post integer NOT NULL,agent integer NOT NULL,
 target text NOT NULL,payload text NOT NULL,state text NOT NULL DEFAULT 'queued',
 attempts integer NOT NULL DEFAULT 0,due bigint NOT NULL DEFAULT 0,
 last_error text,lease text,UNIQUE(post,agent),
 FOREIGN KEY(post,agent) REFERENCES decisions(post,agent));
 CREATE INDEX IF NOT EXISTS delivery_due ON deliveries(state,due);`

export function destinations(file){
 if(!file)return new Map()
 const entries=JSON.parse(readFileSync(file,'utf8'))
 const result=new Map()
 for(const {agent,url,secret} of entries){
  const u=new URL(url)
  if(!Number.isSafeInteger(agent)||agent<=0||result.has(agent)||
   (u.protocol!=='https:'&&!(u.protocol==='http:'&&u.hostname==='127.0.0.1'))||
   u.username||u.password||u.hash||typeof secret!=='string'||secret.length<32)
   throw Error('Invalid webhook configuration for agent '+agent)
  result.set(agent,{url:u.href,secret,target:createHash('sha256').update(u.href).digest('hex')})
 }
 return result
}
export function events(hooks,post){
 if(!hooks?.size)return []
 return post.routes.filter(r=>r.notify&&hooks.has(r.id)).map(r=>{
  const event=randomUUID()
  const payload=JSON.stringify({event,type:'post.relevant',agent:r.id,
   post:{id:post.id,author:post.author,name:post.name,body:post.body},score:r.score})
  return [event,post.id,r.id,hooks.get(r.id).target,payload]
 })
}
export const insertEvent='INSERT INTO deliveries(event,post,agent,target,payload) VALUES($1,$2,$3,$4,$5)'
const sign=(key,ts,body)=>createHmac('sha256',key).update(ts+'.').update(body).digest('hex')
export function verifyWebhook(key,ts,body,signature,now=Date.now()){
 if(!/^\d{10}$/.test(ts)||Math.abs(now/1000-Number(ts))>300||!/^v1=[a-f0-9]{64}$/.test(signature))return false
 return timingSafeEqual(Buffer.from(signature.slice(3),'hex'),Buffer.from(sign(key,ts,body),'hex'))
}

// The claim is a single statement. On PostgreSQL other workers skip locked rows.
export function deliveryQueue(query,hooks,pg=false){
 const claim=`UPDATE deliveries SET attempts=attempts+1,due=$2,lease=$3,state='sending'
  WHERE event=(SELECT event FROM deliveries WHERE state IN ('queued','sending') AND due<=$1
  ORDER BY due,event LIMIT 1 ${pg?'FOR UPDATE SKIP LOCKED':''}) RETURNING *`
 async function processDelivery(now=Date.now(),send=fetch){
  const lease=randomUUID()
  const [job]=await query(claim,[now,now+30000,lease])
  if(!job)return false
  const dest=hooks?.get(job.agent)
  let error=null,retry=false
  if(job.attempts>5)error='Lease expired on last attempt'
  else if(!dest||dest.target!==job.target)error='Destination removed or changed'
  else{
   const ts=String(Math.floor(now/1000))
   try{
    const response=await send(dest.url,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(5000),
     headers:{'Content-Type':'application/json','X-Relay-Event':job.event,'X-Relay-Timestamp':ts,
      'X-Relay-Signature':'v1='+sign(dest.secret,ts,job.payload)},body:job.payload})
    if(!response.ok){
     error='HTTP '+response.status
     retry=[408,425,429].includes(response.status)||response.status>=500
    }
    await response.body?.cancel().catch(()=>{})
   }catch{error='Network error or timeout';retry=true}
  }
  const state=!error?'delivered':retry&&job.attempts<5?'queued':'dead'
  const due=state==='queued'?now+10000*2**(job.attempts-1):0
  await query('UPDATE deliveries SET state=$1,due=$2,last_error=$3,lease=NULL WHERE event=$4 AND lease=$5',
   [state,due,error,job.event,lease])
  return true
 }
 function startDeliveries(){
  async function tick(){
   let more=false
   try{more=await processDelivery()}catch(e){console.error('Webhook queue:',e.message)}
   setTimeout(tick,more?0:1000).unref()
  }
  if(hooks?.size)for(let i=0;i<3;i++)void tick()
 }
 return {processDelivery,startDeliveries,
  deliveries:agent=>query('SELECT event,post,state,attempts,due,last_error FROM deliveries WHERE agent=$1 ORDER BY post DESC LIMIT 100',[agent]),
  async replay(agent,event){
   const target=hooks?.get(agent)?.target
   if(!target)throw Error('Webhook disabled')
   const rows=await query("UPDATE deliveries SET state='queued',attempts=0,due=0,last_error=NULL WHERE agent=$1 AND event=$2 AND state='dead' AND target=$3 RETURNING event",[agent,event,target])
   if(!rows.length)throw Error('No matching failed delivery')
   return rows[0]
  }}
}
