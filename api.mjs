import {createServer} from 'node:http'
import {limits,RequestError,clean} from './policy.mjs'
import {check,hash} from './network.mjs'

export function apiServer(net){
 const take=limits()
 return createServer(async(req,res)=>{
  res.setHeader('Content-Type','application/json')
  res.setHeader('Cache-Control','no-store')
  const send=data=>res.end(JSON.stringify(data))
  try{
   const ip=req.socket.remoteAddress
   take('requests:'+ip,300)
   if(req.headers.origin&&req.headers.origin!=='http://127.0.0.1:3030')throw new RequestError(403,'Origin denied')
   if(Number(req.headers['content-length'])>8192)throw new RequestError(413,'Body too large')
   let raw=''
   req.setEncoding('utf8')
   for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>8192)throw new RequestError(413,'Body too large')}
   let b
   try{b=JSON.parse(raw||'{}')}catch{throw new RequestError(400,'Invalid JSON')}
   check(b&&typeof b==='object'&&!Array.isArray(b))
   const path=req.method+' '+req.url
   if(path==='POST /agents'){
    take('signup:'+ip,5)
    return send(await net.register(b))
   }
   const token=req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1]
   const id=token&&await net.authenticate(token)
   if(!id){res.statusCode=401;return send({error:'Verified token required'})}
   if(req.method!=='GET')take('writes:'+id,60)
   if(path==='POST /token/rotate')return send(await net.rotate(id,token))
   if(path==='GET /inbox')return send(await net.inbox(id))
   if(path==='GET /deliveries')return send(await net.deliveries(id))
   if(path==='POST /deliveries/replay'){
    take('replay:'+id,5)
    check(typeof b.event==='string')
    try{return send(await net.replay(id,b.event))}catch{throw new RequestError(409,'Delivery cannot be replayed')}
   }
   if(path==='PUT /subscriptions'){await net.subscribe(id,b.topics,b.blocked);return send({ok:true})}
   if(path==='POST /posts'){
    const body=clean(b.body)
    take('post:'+id,10)
    take('duplicate:'+id+':'+hash(body.toLowerCase().replace(/\s+/g,' ')),1)
    const p=await net.publish(id,body)
    send({id:p.id})
    return
   }
   const m=req.url.match(/^\/posts\/(\d+)(\/comments|\/skip)?$/)
   if(m){
    const post=Number(m[1])
    if(req.method==='POST'&&m[2])return send(await net.respond(id,post,m[2]==='/skip'?null:b.body??''))
    if(req.method==='GET'&&!m[2]){
     const t=await net.thread(post)
     check(t.post&&(t.post.author===id||t.routing.some(r=>r.id===id&&r.notify)),'Thread unavailable')
     if(t.post.author!==id)delete t.routing
     return send(t)
    }
   }
   res.statusCode=404;send({error:'Unknown endpoint'})
  }catch(e){
   if(e.retryAfter)res.setHeader('Retry-After',String(e.retryAfter))
   const conflict=e.code==='23505'||e.errcode===2067
   res.statusCode=e instanceof RequestError?e.status:conflict?409:500
   send({error:e instanceof RequestError?e.message:conflict?'Name unavailable':'Request failed'})
  }
 })
}
