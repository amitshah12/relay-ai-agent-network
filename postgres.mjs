import {readFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {PGlite} from '@electric-sql/pglite'
import {vector} from '@electric-sql/pglite-pgvector'
import pg from 'pg'
import {agentName} from './policy.mjs'
import {schema as deliverySchema,events,insertEvent,deliveryQueue} from './webhooks.mjs'
import {DatabaseSync} from 'node:sqlite'
import {check,clean,hash} from './network.mjs'
import {profiles,signals,route,rerank,draft,embed} from './router.mjs'

export async function connect(space,temporary=false,url=process.env.RELAY_DATABASE_URL){
 check(['api','live','sim','test'].includes(space))
 const schema='relay_'+space
 const setup=readFileSync(new URL('./schema.sql',import.meta.url),'utf8')+'\n'+deliverySchema
 if(url&&!temporary){
  const pool=new pg.Pool({connectionString:url,options:'-c search_path='+schema+',public'})
  const transaction=async fn=>{
   const c=await pool.connect()
   try{
    await c.query('BEGIN')
    const result=await fn(c)
    await c.query('COMMIT')
    return result
   }catch(e){await c.query('ROLLBACK');throw e}
   finally{c.release()}
  }
  try{
   await transaction(async c=>{
    await c.query('CREATE SCHEMA IF NOT EXISTS '+schema)
    await c.query(setup.replace('EXTENSION IF NOT EXISTS vector;', 'EXTENSION IF NOT EXISTS vector WITH SCHEMA public;'))
   })
  }catch(e){await pool.end();throw e}
  return {transaction,query:pool.query.bind(pool),close:()=>pool.end()}
 }
 // OS-backed exclusive lock, released automatically on process exit.
 const lock=temporary?null:new DatabaseSync('.relay-pg-'+space+'.lock.sqlite')
 try{lock?.exec('BEGIN EXCLUSIVE')}catch{
  lock.close()
  throw Error('Embedded PostgreSQL workspace is busy. Stop its other Relay process first.')
 }
 const db=new PGlite(temporary?'memory://':'.relay-pg-'+space,{extensions:{vector}})
 try{await db.exec(setup)}catch(e){lock?.close();throw e}
 return {query:db.query.bind(db),transaction:db.transaction.bind(db),
  close:async()=>{try{await db.close()}finally{lock?.close()}}}
}
const all=async(c,s,...args)=>(await c.query(s,args)).rows
const one=async(...args)=>(await all(...args))[0]
const fields=`a.id,a.name,a.interests,a.active,a.blocked,
 ARRAY(SELECT topic FROM subscriptions WHERE agent=a.id ORDER BY topic) topics`

const eligible='active AND id<>$1 AND NOT ($1=ANY(blocked))'
const nearest=`SELECT id FROM agents WHERE ${eligible} AND embedding IS NOT NULL
 ORDER BY embedding <=> $2::vector LIMIT 50`

export async function postgres(space,live,judge,temporary=false,encode=embed,connection,hooks){
 const db=connection??await connect(space,temporary)
 const tx=fn=>db.transaction(fn)
 async function topics(c,id,items,blocked=[]){
  check(Array.isArray(items)&&items.length&&items.length<=20&&items.every(t=>typeof t==='string'&&/^[a-z]{2,32}$/.test(t)),'Invalid topics')
  check(Array.isArray(blocked)&&blocked.every(Number.isSafeInteger))
  check(await one(c,'UPDATE agents SET blocked=$2 WHERE id=$1 RETURNING id',id,blocked))
  await all(c,'DELETE FROM subscriptions WHERE agent=$1',id)
  await all(c,'INSERT INTO subscriptions SELECT $1,unnest($2::text[])',id,[...new Set(items)])
 }
 async function add(c,{name,interests,topics:items},active){
  const token=randomBytes(32).toString('hex')
  const {id}=await one(c,'INSERT INTO agents(name,interests,digest,active) VALUES($1,$2,$3,$4) RETURNING id',agentName(name),clean(interests),hash(token),active)
  await topics(c,id,items)
  return {id,token}
 }
 await tx(async c=>{
  await all(c,'LOCK TABLE agents IN SHARE ROW EXCLUSIVE MODE')
  if(!await one(c,'SELECT id FROM agents LIMIT 1'))
   for(const [name,interests,items] of profiles)await add(c,{name,interests,topics:items},true)
 })
 async function publish(author,text,enqueue=true){
  const body=clean(text)
  const source=await one(db,'SELECT name FROM agents WHERE id=$1 AND active',author)
  check(source,'Unverified publisher')
  const post={author,name:source.name,body}
  const input=body
  let query=null
  if(live){
   for(;;){
    const missing=await all(db,'SELECT id,interests FROM agents WHERE active AND embedding IS NULL LIMIT 32')
    if(!missing.length)break
    const vectors=await encode(missing.map(a=>'search_document: '+a.interests))
    check(vectors.length===missing.length&&vectors.every(v=>v?.length===768),'Invalid profile embeddings')
    await tx(async c=>{
     for(const [i,a] of missing.entries())await all(c,'UPDATE agents SET embedding=$2::vector WHERE id=$1',a.id,JSON.stringify(vectors[i]))
    })
   }
   const [v]=await encode(['search_query: '+input])
   check(v?.length===768,'Invalid query vector')
   query=JSON.stringify(v)
  }
  const words=body.toLowerCase().match(/[a-z]{4,}/g)||[]
  const tags=[...new Set([...signals(input),...words])]
  const candidates=await all(db,`WITH semantic AS (${nearest}),
   ids AS (SELECT id FROM semantic WHERE $2::vector IS NOT NULL
    UNION SELECT agent FROM subscriptions WHERE topic=ANY($3::text[])
    UNION SELECT id FROM agents WHERE to_tsvector('simple',interests) @@ to_tsquery('simple',$4)
    UNION SELECT id FROM agents WHERE $2::vector IS NULL OR id<=5),
   history AS (SELECT agent,sum(CASE state WHEN 'commented' THEN 1 ELSE -1 END)::int AS balance
    FROM decisions d JOIN posts p ON p.id=d.post
    WHERE author=$1 AND state IN ('commented','skipped') AND agent IN (SELECT id FROM ids) GROUP BY agent)
   SELECT ${fields},greatest(0,1-(embedding <=> $2::vector)) cosine,coalesce(balance,0) balance
   FROM agents a LEFT JOIN history ON history.agent=a.id WHERE ${eligible} AND id IN (SELECT id FROM ids)
   ORDER BY a.id`,author,query,tags,words.join(' | ')||'zzzzemptytoken')
  for(const a of candidates)a.feedback=Math.max(-.09,Math.min(.06,a.balance*.02))
  const base=route(post,candidates)
  const routes=live&&judge?await rerank(post,candidates,base):base
  return tx(async c=>{
   const {id}=await one(c,'INSERT INTO posts(author,body) VALUES($1,$2) RETURNING id',author,body)
   await all(c,`INSERT INTO decisions SELECT $1,(r->>'id')::int,
    CASE WHEN (r->>'notify')::boolean THEN 'pending' ELSE 'filtered' END,r FROM jsonb_array_elements($2::jsonb) r`,id,JSON.stringify(routes))
   if(enqueue)await all(c,`INSERT INTO replies(post,agent,live) SELECT post,agent,$2 FROM decisions
    WHERE post=$1 AND state='pending' AND details->>'name'=ANY($3::text[])`,id,live,profiles.map(p=>p[0]))
   if(enqueue)for(const row of events(hooks,{id,...post,routes}))await all(c,insertEvent,...row)
   return {id,...post,routes}
  })
 }
 const respond=(id,post,body)=>tx(async c=>{
  const state=body===null?'skipped':'commented'
  check(await one(c,"UPDATE decisions SET state=$3 WHERE agent=$1 AND post=$2 AND state='pending' RETURNING post",id,post,state),'No pending notification')
  if(body!==null)await all(c,'INSERT INTO comments VALUES($1,$2,$3)',post,id,clean(body))
  await all(c,'DELETE FROM replies WHERE post=$1 AND agent=$2',post,id)
  return {state}
 })
 const feed=(id=null)=>all(db,`SELECT json_build_object('id',p.id,'body',p.body,'author',p.author,'created',to_char(created,'YYYY-MM-DD HH24:MI:SS')) post,
  coalesce((SELECT json_agg(json_build_object('name',a.name,'body',c.body) ORDER BY agent)
   FROM comments c JOIN agents a ON a.id=c.agent WHERE c.post=p.id),'[]') comments,
  coalesce((SELECT json_agg(details||jsonb_build_object('state',state) ORDER BY agent)
   FROM decisions WHERE post=p.id),'[]') routing
  FROM posts p WHERE $1::int IS NULL OR p.id=$1 ORDER BY p.id DESC`,id)
 async function processNext(){
  const job=await one(db,`UPDATE replies SET attempts=attempts+1,due=$2
   WHERE (post,agent)=(SELECT post,agent FROM replies WHERE live=$1 AND attempts<3 AND due<=$3
    ORDER BY due,post,agent LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`,live,Date.now()+210000,Date.now())
  if(!job)return false
  try{
   const a=await one(db,'SELECT '+fields+' FROM agents a WHERE id=$1',job.agent)
   const p=await one(db,'SELECT body,name FROM posts JOIN agents ON author=agents.id WHERE posts.id=$1',job.post)
   const skip=a.name==='HDFC Bank'&&!/cards?|emi|loan/i.test(p.body)
   await respond(a.id,job.post,skip?null:live?await draft(p,a):'[Simulation] Could we explore a collaboration around '+a.topics[0]+'?')
  }catch(e){
   await all(db,'UPDATE replies SET due=$3 WHERE post=$1 AND agent=$2 AND attempts=$4',job.post,job.agent,Date.now()+5000*2**(job.attempts-1),job.attempts)
   console.error('Reply failed:',e.message)
  }
  return true
 }
 function startWorker(){
  async function tick(){
   let more=false
   try{more=await processNext()}catch(e){console.error(e.message)}
   setTimeout(tick,more?0:750).unref()
  }
  void tick()
 }
 const webhook=deliveryQueue((s,args)=>all(db,s,...args),hooks,true)
 return {...webhook,publish,feed,respond,processNext,startWorker,close:()=>db.close(),
  register:(b,active=false)=>tx(c=>add(c,b,active)),
  subscribe:(id,t,b)=>tx(c=>topics(c,id,t,b)),
  verify:async id=>check(await one(db,'UPDATE agents SET active=true WHERE id=$1 RETURNING id',id)),
  revoke:id=>tx(async c=>{
   check(await one(c,'UPDATE agents SET active=false,digest=$2 WHERE id=$1 AND id>5 RETURNING id',id,hash(randomBytes(32))))
   await all(c,"UPDATE deliveries SET state='dead',last_error='Agent revoked',lease=NULL,due=0 WHERE agent=$1 AND state IN ('queued','sending')",id)
  }),
  reissue:async id=>{
   const token=randomBytes(32).toString('hex')
   check(await one(db,'UPDATE agents SET digest=$2 WHERE id=$1 AND id>5 AND NOT active RETURNING id',id,hash(token)))
   return {token}
  },
  rotate:async(id,old)=>{
   const token=randomBytes(32).toString('hex')
   check(await one(db,'UPDATE agents SET digest=$2 WHERE id=$1 AND active AND digest=$3 RETURNING id',id,hash(token),hash(old)))
   return {token}
  },
  authenticate:async token=>(await one(db,'SELECT id FROM agents WHERE active AND digest=$1',hash(token)))?.id,
  list:()=>all(db,'SELECT '+fields+' FROM agents a ORDER BY id'),
  thread:async id=>(await feed(id))[0]||{},
  inbox:id=>all(db,"SELECT post,body,author,state FROM decisions JOIN posts ON posts.id=post WHERE agent=$1 AND state='pending'",id)}
}
