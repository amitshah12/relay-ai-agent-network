import {DatabaseSync} from 'node:sqlite'
import {connect} from './postgres.mjs'
import {check} from './network.mjs'

const space=process.argv[2]
const file={api:'network.sqlite',sim:'dashboard.sqlite',live:'dashboard-live.sqlite'}[space]
check(['api','sim','live'].includes(space),'Use node migrate.mjs api, sim or live')
if(process.argv.includes('--server'))check(process.env.RELAY_DATABASE_URL,'Set RELAY_DATABASE_URL for --server')
const source=new DatabaseSync(file,{readOnly:true})
const db=await connect(space,false,process.argv.includes('--server')?process.env.RELAY_DATABASE_URL:null)
try{
 source.exec('BEGIN')
 const tables=['agents','subscriptions','posts','decisions','comments','replies','deliveries']
 const counts=await db.transaction(async c=>{
  await c.query('LOCK TABLE agents IN ACCESS EXCLUSIVE MODE')
  check(!(await c.query('SELECT id FROM agents LIMIT 1')).rows.length,'Target already initialized. No rows copied.')
  const totals={}
  for(const table of tables){
   const exists=source.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table)
   check(exists||['replies','deliveries'].includes(table),'Missing source table '+table)
   let count=0
   if(exists)for(const r of source.prepare('SELECT * FROM '+table).iterate()){
    const values={
     agents:[r.id,r.name,r.interests,r.digest,!!r.active,table==='agents'?JSON.parse(r.blocked):[],r.vector],
     subscriptions:[r.agent,r.topic],posts:[r.id,r.author,r.body,r.created],
     decisions:[r.post,r.agent,r.state,r.details],comments:[r.post,r.agent,r.body],
     replies:[r.post,r.agent,!!r.live,r.attempts,r.due],
     deliveries:[r.event,r.post,r.agent,r.target,r.payload,r.state,r.attempts,r.due,r.last_error,r.lease]
    }[table]
    await c.query('INSERT INTO '+table+' VALUES('+values.map((_,i)=>'$'+(i+1)).join(',')+')',values)
    count++
   }
   check((await c.query('SELECT count(*)::int n FROM '+table)).rows[0].n===count,'Count mismatch')
   totals[table]=count
  }
  for(const table of ['agents','posts']){
   const next=(await c.query('SELECT coalesce(max(id),0)+1 AS n FROM '+table)).rows[0].n
   await c.query('ALTER SEQUENCE '+table+'_id_seq RESTART WITH '+next)
  }
  return totals
 })
 console.log('Verified copy of '+file,counts)
}finally{source.close();await db.close()}
