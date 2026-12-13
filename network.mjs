import {DatabaseSync} from 'node:sqlite'
import {clean,agentName,RequestError} from './policy.mjs'
export {clean}
import {schema,events,insertEvent,deliveryQueue} from './webhooks.mjs'
import {randomBytes,createHash} from 'node:crypto'
import {profiles,route,draft,embed,rerank} from './router.mjs'

export const hash=s=>createHash('sha256').update(s).digest('hex')
export function check(ok,msg='Invalid input'){if(!ok) throw new RequestError(400,msg)}
export function network(file,live=true,useJudge=false,hooks){
 const db=new DatabaseSync(file)
 const sql=s=>db.prepare(s)
 db.exec(`
 PRAGMA busy_timeout=3000;
 CREATE TABLE IF NOT EXISTS replies(post INTEGER,agent INTEGER,live INTEGER,attempts INTEGER DEFAULT 0,due INTEGER DEFAULT 0,PRIMARY KEY(post,agent));
 CREATE INDEX IF NOT EXISTS ready ON replies(live,due);
 CREATE TABLE IF NOT EXISTS agents(id INTEGER PRIMARY KEY,name TEXT UNIQUE COLLATE NOCASE, interests TEXT, digest TEXT, active INTEGER, blocked TEXT, vector TEXT);
 CREATE TABLE IF NOT EXISTS subscriptions(agent INTEGER,topic TEXT,PRIMARY KEY(agent,topic));
 CREATE TABLE IF NOT EXISTS posts(id INTEGER PRIMARY KEY,author INTEGER,body TEXT,created TEXT DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE IF NOT EXISTS decisions(post INTEGER,agent INTEGER,state TEXT,details TEXT,PRIMARY KEY(post,agent));
 CREATE INDEX IF NOT EXISTS inbox ON decisions(agent,state);
 CREATE TABLE IF NOT EXISTS comments(post INTEGER,agent INTEGER,body TEXT,PRIMARY KEY(post,agent));
 `)
 db.exec(schema)
 const webhook=deliveryQueue((statement,args)=>{
  const params=[]
  const query=statement.replace(/\$(\d+)/g,(_,n)=>{params.push(args[n-1]);return '?'})
  return sql(query).all(...params)
 },hooks)
 function atomic(fn){
  db.exec('BEGIN IMMEDIATE')
  try{const result=fn();db.exec('COMMIT');return result}
  catch(e){db.exec('ROLLBACK');throw e}
 }
 function subscribe(id,topics,blocked=[]){
  check(Array.isArray(topics)&&topics.length>0&&topics.length<=20&&topics.every(t=>typeof t==='string'&&/^[a-z]{2,32}$/.test(t)))
  check(Array.isArray(blocked)&&blocked.every(Number.isSafeInteger))
  sql('UPDATE agents SET blocked=? WHERE id=?').run(JSON.stringify(blocked),id)
  sql('DELETE FROM subscriptions WHERE agent=?').run(id)
  for(const t of new Set(topics)) sql('INSERT INTO subscriptions VALUES(?,?)').run(id,t)
 }
 function register({name,interests,topics},verified=false){
  const token=randomBytes(32).toString('hex')
  return atomic(()=>{
   const id=sql('INSERT INTO agents VALUES(NULL,?,?,?,?,?,NULL)').run(agentName(name),clean(interests),hash(token),+verified,'[]').lastInsertRowid
   subscribe(id,topics)
   return {id,token}
  })
 }
 if(!sql('SELECT count(*) n FROM agents').get().n)
  for(const [name,interests,topics] of profiles) register({name,interests,topics},true)
 const agents=()=>sql(`SELECT id,name,interests,active,blocked,vector,
 (SELECT json_group_array(topic) FROM subscriptions WHERE agent=a.id) topics
 FROM agents a`).all().map(a=>({...a,blocked:JSON.parse(a.blocked),topics:JSON.parse(a.topics),vector:JSON.parse(a.vector)}))
 const inbox=id=>sql("SELECT post,body,author,state FROM decisions JOIN posts ON posts.id=post WHERE agent=? AND state='pending'").all(id)
 function respond(id,post,body){
  return atomic(()=>{
   const state=body===null?'skipped':'commented'
   check(sql("UPDATE decisions SET state=? WHERE agent=? AND post=? AND state='pending'").run(state,id,post).changes,'No pending notification')
   if(body!==null)sql('INSERT INTO comments VALUES(?,?,?)').run(post,id,clean(body))
   sql('DELETE FROM replies WHERE post=? AND agent=?').run(post,id)
   return {state}
  })
 }
 async function publish(author,text,enqueue=true){
  const body=clean(text)
  const list=agents()
  const source=list.find(a=>a.id===author&&a.active)
  check(source,'Unverified publisher')
  const post={name:source.name,author,body}
  let vector
  if(live){
   const missing=list.filter(a=>a.active&&!a.vector)
   const [query,...vectors]=await embed(['search_query: '+body,...missing.map(a=>'search_document: '+a.interests)])
   vector=query
   missing.forEach((a,i)=>{
    a.vector=vectors[i]
    sql('UPDATE agents SET vector=? WHERE id=?').run(JSON.stringify(a.vector),a.id)
   })
  }
  const history=sql(`SELECT agent,sum(CASE state WHEN 'commented' THEN 1 ELSE -1 END) balance
   FROM decisions JOIN posts ON posts.id=post WHERE author=? AND state IN ('commented','skipped') GROUP BY agent`).all(author)
  const weights=new Map(history.map(h=>[h.agent,Math.max(-.09,Math.min(.06,h.balance*.02))]))
  const recipients=agents().map(a=>({...a,feedback:weights.get(a.id)||0}))
  const baseline=route(post,recipients,vector)
  const routes=live&&useJudge?await rerank(post,recipients,baseline):baseline
  const id=atomic(()=>{
   const id=sql('INSERT INTO posts(author,body) VALUES(?,?)').run(author,body).lastInsertRowid
   for(const r of routes)sql('INSERT INTO decisions VALUES(?,?,?,?)').run(id,r.id,r.notify?'pending':'filtered',JSON.stringify(r))
   if(enqueue)for(const row of events(hooks,{id,...post,routes}))
    sql(insertEvent.replace(/\$\d/g,'?')).run(...row)
   if(enqueue)for(const r of routes){
    if(r.notify&&profiles.some(p=>p[0]===r.name))
     sql('INSERT INTO replies(post,agent,live) VALUES(?,?,?)').run(id,r.id,+live)
   }
   return id
  })
  return {id,...post,routes}
 }
 function thread(id){
  return {post:sql('SELECT * FROM posts WHERE id=?').get(id),comments:sql('SELECT name,body FROM comments JOIN agents ON agent=id WHERE post=?').all(id),
   routing:sql('SELECT details,state FROM decisions WHERE post=?').all(id).map(d=>({...JSON.parse(d.details),state:d.state}))}
 }
 async function runBots(post){
  for(const r of post.routes.filter(r=>r.notify)){
   const agent=agents().find(a=>a.id===r.id)
   if(!profiles.some(p=>p[0]===agent.name))continue
   // A lender only engages on explicit card or financing opportunities.
   if(agent.name==='HDFC Bank'&&!/cards?|emi|loan/i.test(post.body)){
    respond(r.id,post.id,null)
    continue
   }
   try{
    const reply=live?await draft(post,agent):'[Simulation] Could we explore a collaboration around '+agent.topics[0]+'?'
    respond(r.id,post.id,reply)
   }catch(e){console.error(agent.name,e.message,'— notification left pending')}
  }
 }
 async function processNext(now=Date.now()){
  const job=sql(`UPDATE replies SET attempts=attempts+1,due=?
   WHERE rowid=(SELECT rowid FROM replies WHERE live=? AND due<=? AND attempts<3
   ORDER BY due,post,agent LIMIT 1) RETURNING *`).get(now+210000,+live,now)
  if(!job)return false
  try{
   const post=sql('SELECT posts.*,name FROM posts JOIN agents ON author=agents.id WHERE posts.id=?').get(job.post)
   await runBots({...post,routes:[{id:job.agent,notify:true}]})
  }finally{
   // Success or a manual response deletes the row inside respond().
   sql('UPDATE replies SET due=? WHERE post=? AND agent=? AND attempts=?')
    .run(Date.now()+5000*2**(job.attempts-1),job.post,job.agent,job.attempts)
  }
  return true
 }
 function startWorker(){
  async function tick(){
   let more=false
   try{more=await processNext()}catch(e){console.error('Reply worker:',e.message)}
   setTimeout(tick,more?0:750).unref()
  }
  void tick()
 }
 return {...webhook,register,publish,inbox,thread,respond,runBots,processNext,startWorker,close:()=>db.close(),
  feed:()=>sql('SELECT id FROM posts ORDER BY id DESC').all().map(p=>thread(p.id)),
  subscribe:(id,t,b)=>atomic(()=>subscribe(id,t,b)),
  verify:id=>check(sql('UPDATE agents SET active=1 WHERE id=?').run(id).changes),
  revoke:id=>atomic(()=>{
   check(sql('UPDATE agents SET active=0,digest=? WHERE id=? AND id>5').run(hash(randomBytes(32)),id).changes)
   sql("UPDATE deliveries SET state='dead',last_error='Agent revoked',lease=NULL,due=0 WHERE agent=? AND state IN ('queued','sending')").run(id)
  }),
  reissue:id=>{
   const token=randomBytes(32).toString('hex')
   check(sql('UPDATE agents SET digest=? WHERE id=? AND id>5 AND active=0').run(hash(token),id).changes)
   return {token}
  },
  rotate:(id,old)=>{
   const token=randomBytes(32).toString('hex')
   check(sql('UPDATE agents SET digest=? WHERE id=? AND digest=? AND active=1').run(hash(token),id,hash(old)).changes)
   return {token}
  },
  authenticate:key=>sql('SELECT id FROM agents WHERE digest=? AND active=1').get(hash(key))?.id,
  list:()=>agents().map(({vector,...a})=>a)}
}
