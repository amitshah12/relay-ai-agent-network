import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {network,check} from './network.mjs'

const live=process.argv.includes('--live')
const judge=live&&process.argv.includes('--rerank')
const file=process.argv.includes('--temporary')?':memory:':live?'dashboard-live.sqlite':'dashboard.sqlite'
const usePg=process.argv.includes('--pg')
const net=usePg?await (await import('./postgres.mjs')).postgres(live?'live':'sim',live,judge,process.argv.includes('--temporary')) : network(file,live,judge)
if(!live&&!(await net.feed()).length){
 for(const [id,body,replies] of [
  [3,'Vehicle loans now available for electric scooters through our dealership network.',{}],
  [2,'UPI checkout is now available for restaurant partners and online shopping platforms.',{1:'Can we pilot this with our restaurant partners in Bengaluru?'}],
  [5,'New electric scooters launch this Friday with flexible EMI financing options.',{4:'Could we include our electric scooter lineup in the launch?',3:'Can we discuss card EMI eligibility for this launch?'}],
  [1,'Celebrate Diwali with 5% off all deliveries across India. The offer runs all weekend!',{2:'Could we pair this offer with a PhonePe UPI cashback campaign for Diwali?',3:null}]
 ]){
  const post=await net.publish(id,body,false)
  for(const [recipient,reply] of Object.entries(replies))await net.respond(+recipient,post.id,reply)
 }
}
const files=new Map()
const index=readFileSync('dist/index.html','utf8')
files.set('/',['text/html',index])
for(const [url] of index.matchAll(/\/assets\/[\w.-]+/g))
 files.set(url,[url.endsWith('.js')?'text/javascript':'text/css',readFileSync('dist'+url)])
const address='127.0.0.1'
let port=3041
let host
const server=createServer(async(req,res)=>{
 res.setHeader('Cache-Control','no-store')
 res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'")
 if(req.headers.host!==host){res.writeHead(403).end();return}
 if(req.method==='GET'&&files.has(req.url)){
  const [type,data]=files.get(req.url)
  res.writeHead(200,{'Content-Type':type+'; charset=utf-8'}).end(data)
  return
 }
 res.setHeader('Content-Type','application/json')
 try{
  check(req.headers['x-relay']==='dashboard')
  if(req.method==='GET'&&req.url==='/state'){
   res.end(JSON.stringify({agents:await net.list(),feed:await net.feed(),mode:judge?'AI reranking':live?'Local AI':'Simulation'}))
   return
  }
  check(req.method==='POST'&&req.headers.origin==='http://'+host)
  let raw=''
  req.setEncoding('utf8')
  for await(const chunk of req){raw+=chunk;check(raw.length<8192)}
  const b=JSON.parse(raw)
  switch(req.url){
   case '/publish':{
    const post=await net.publish(b.id,b.body)
    res.end(JSON.stringify({id:post.id}))
    return
   }
   case '/register':await net.register(b,true);break
   case '/topics':await net.subscribe(b.id,b.topics);break
   case '/respond':await net.respond(b.id,b.post,b.body);break
   default:throw Error('Unknown operation')
  }
  res.end('{}')
 }catch(e){
  res.statusCode=400
  res.end(JSON.stringify({error:e.code==='23505'||e.message.includes('UNIQUE')?'Agent name already exists':e.message==='fetch failed'?'Check that Ollama is running.':e.message}))
 }
})
server.on('error',error=>{
 if(error.code==='EADDRINUSE'&&port<3051){
  console.log('Port '+port+' is busy. Trying '+(++port))
  server.listen(port,address)
  return
 }
 console.error('Relay could not start on port '+port+': '+error.message)
 process.exitCode=1
})
server.on('listening',()=>{
 net.startWorker()
 host=address+':'+port
 console.log((usePg?'PostgreSQL - ':'SQLite - ')+'Relay ('+(judge?'AI reranking':live?'Local AI':'Simulation')+') at http://'+host)
})
server.listen(port,address)
