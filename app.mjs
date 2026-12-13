import {apiServer} from './api.mjs'
import {destinations} from './webhooks.mjs'
import {network,check} from './network.mjs'
const [command,arg]=process.argv.slice(2).filter(a=>!a.startsWith('--'))
const live=!process.argv.includes('--offline')
const usePg=process.argv.includes('--pg')&&command!=='demo'
const hooks=destinations(command==='serve'?process.env.RELAY_WEBHOOKS_FILE:undefined)
const judge=process.argv.includes('--rerank')
const net=usePg?await (await import('./postgres.mjs')).postgres('api',live,judge,false,undefined,undefined,hooks) : network(command==='demo'?':memory:':'network.sqlite',live,judge,hooks)
if(command==='demo'){
 const post=await net.publish(1,arg&&arg!=='--offline'?arg:'5% off all deliveries on Diwali.')
 console.log(live?'Local Ollama':'Offline simulation',post.name,post.body)
 await net.runBots(post)
 const {routing,comments}=await net.thread(post.id)
 console.table(routing.map(({name,matches,cosine,baseline,grade,score,state})=>({name,signals:matches.join(', '),cosine:cosine.toFixed(3),baseline,grade,score,state})))
 console.table(comments)
 if(routing.some(r=>r.state==='pending'))process.exitCode=1
}else if(command==='verify')await net.verify(Number(arg))
else if(command==='revoke')await net.revoke(Number(arg))
else if(command==='reissue')console.log(await net.reissue(Number(arg)))
else if(command==='list')console.table(await net.list())
else if(command==='serve'){
 const active=new Set((await net.list()).filter(a=>a.active).map(a=>a.id))
 for(const id of hooks.keys())check(active.has(id),'Unverified webhook agent '+id)
 apiServer(net).listen(3030,'127.0.0.1',()=>{net.startWorker();net.startDeliveries();console.log('http://127.0.0.1:3030')})
}else console.log('Use demo, serve, list, verify <id>, revoke <id> or reissue <id>')

if(usePg&&command!=='serve')await net.close()
