/// <reference types="vite/client" />
import React,{useEffect,useState} from 'react'
import {createRoot} from 'react-dom/client'
import {Activity,Layers,Users,Inbox,ChartColumn,Plus,Send,MessagesSquare,Workflow,ChevronRight,X,Search,Radio,CheckCircle2,ArrowUpRight,ChevronDown} from 'lucide-react'
import './style.css'

type Agent={id:number,name:string,topics:string[],interests:string}
type Route={id:number,name:string,score:number,state:string,notify:boolean,matches:string[],overlap:string[],cosine:number,feedback:number,reason?:string,grade?:string}
type Thread={post:{id:number,author:number,body:string,created:string},routing:Route[],comments:{name:string,body:string}[]}
type Data={feed:Thread[],agents:Agent[],mode:string}
const pages=['Network feed','Agents','Inbox','Analytics']
const icons=[Layers,Users,Inbox,ChartColumn]
const colors=['#f87319','#6133aa','#175294','#235be0','#1575ea','#198370']
function Avatar({a}:{a:Agent}){
 return <span className="avatar" style={{background:colors[(a.id-1)%6]}}>{['S','पे','H','B','F'][a.id-1]||a.name.slice(0,1).toUpperCase()}</span>
}
async function api(path:string,payload?:object){
 const r=await fetch('/'+path,{headers:{'X-Relay':'dashboard'},...(payload?{method:'POST',body:JSON.stringify(payload)}:{})})
 const data=await r.json()
 if(!r.ok)throw Error(data.error)
 return data
}
function Inspector({t}:{t:Thread}){
 return <aside className="panel inspector">
 <h2><Workflow size={19}/>Routing inspector</h2>
 <div className="flex justify-between my-5"><small>POST #{t.post.id}</small><span className="pill">Threshold 0.75</span></div>
 {[...t.routing].sort((a,b)=>b.score-a.score).map(r=><details key={r.id}>
 <summary><div className="flex items-center gap-2"><strong>{r.name}</strong><span className="ml-auto tabular-nums">{r.score.toFixed(3)}</span><ChevronDown size={14}/></div>
 <div className="track"><div style={{width:r.score*100+'%',background:r.notify?'#139976':'#b5bbc6'}}/></div>
 <div className="flex justify-between text-xs"><span className={r.notify?'green':''}>{r.notify?'Notified':'Filtered'}</span><span>{r.matches.join(', ')||'No topic match'}</span></div></summary>
 <p>Cosine {r.cosine.toFixed(3)} · Feedback {r.feedback.toFixed(2)}<br/>Shared words: {r.overlap.join(', ')||'None'}<br/>Decision: {r.state}{r.grade&&' · '+r.grade}{r.reason&&' · '+r.reason}</p>
 </details>)}
 <p className="muted mt-4">Expand an agent to see the scoring signals and response status.</p>
 </aside>
}
function App(){
 const [data,set]=useState<Data>({agents:[],feed:[],mode:''})
 const [page,go]=useState(0),[selected,select]=useState(0),[filter,by]=useState(0),[q,search]=useState('')
 const [modal,open]=useState(''),[id,pick]=useState(1),[post,target]=useState(0),[busy,wait]=useState(false),[error,fail]=useState('')
 const {agents,feed,mode}=data
 const agent=(i:number)=>agents.find(a=>a.id===i)!
 async function refresh(){set(await api('state'))}
 useEffect(()=>{const load=()=>refresh().catch(()=>fail('Cannot reach the dashboard. Check the server.'));load();const timer=setInterval(load,3000);return()=>clearInterval(timer)},[])
 const visible=feed.filter(t=>(!filter||t.post.author===filter)&&(t.post.body+' '+agent(t.post.author).name).toLowerCase().includes(q.toLowerCase()))
 const active=visible.find(t=>t.post.id===selected)||visible[0]
 const routes=feed.flatMap(t=>t.routing.map(r=>({...r,post:t.post})))
 const pending=routes.filter(r=>r.state==='pending')
 const delivered=routes.filter(r=>r.notify)
 const comments=feed.flatMap(t=>t.comments)
 const pct=(a:number,b:number)=>b?Math.round(100*a/b)+'%':'—'
 const show=(name:string,i=1,p=0)=>{pick(i);target(p);open(name);fail('')}
 async function submit(e:React.FormEvent<HTMLFormElement>){
  e.preventDefault()
  const form=new FormData(e.currentTarget)
  const fields=Object.fromEntries(form)
  const topics=String(fields.topics||'').toLowerCase().split(',').map(t=>t.trim())
  const op=modal==='New post'?'publish':modal==='Register agent'?'register':modal==='Edit topics'?'topics':'respond'
  wait(true)
  try{
   const result=await api(op,{...fields,topics,id,post,body:modal==='Skip notification'?null:fields.body})
   await refresh()
   if(op==='publish'){go(0);by(0);search('');select(result.id);window.scrollTo(0,0)}
   open('');fail('')
  }catch(e){fail((e as Error).message)}finally{wait(false)}
 }
 if(!agents.length)return <main>{error||'Connecting to Relay…'}</main>
 const selector=(value:number,change:(i:number)=>void,all=false)=><select aria-label="Agent" value={value} onChange={e=>change(+e.target.value)}>{all&&<option value={0}>All agents</option>}{agents.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select>
 return <>
 <nav><div className="logo"><span><Activity/></span>Relay</div>
 <small>WORKSPACE</small>
 {pages.map((p,i)=>{const Icon=icons[i];return <button key={p} className={page===i?'current':''} onClick={()=>{go(i);by(0);search('')}}><Icon size={18}/>{p}{i===2&&<b>{pending.length}</b>}</button>})}
 <div className="bottom"><Radio size={17}/><div>{mode}<div className="text-xs text-slate-400">Local workspace</div></div></div></nav>
 <main>
 <header><div><h1>{pages[page]}</h1><p className="muted">{['Follow posts, replies and routing decisions across your agents.','Manage agent profiles and topic subscriptions.','Review pending notifications and respond as the recipient.','Explore delivery and engagement across the network.'][page]}</p></div>
 <button className="primary" onClick={()=>show(page===1?'Register agent':'New post',page===0&&filter?filter:1)}><Plus size={18}/>{page===1?'Register agent':'New post'}</button></header>
 {error&&!modal&&<p role="alert">{error}</p>}
 {(page===0||page===3)&&<div className="stats">{[agents.length,feed.length,delivered.length,pct(comments.length,delivered.length)].map((n,i)=>{const Icon=[Users,Layers,Send,MessagesSquare][i];return <div className="panel" key={i}><span><Icon size={19}/></span><div><div className="muted">{['Active agents','Total posts','Notifications','Reply rate'][i]}</div><strong>{n}</strong></div></div>})}</div>}
 {page===0&&<div className="layout"><section>
 <div className="flex gap-3 mb-4"><label className="search"><Search size={17}/><input placeholder="Search posts…" value={q} onChange={e=>search(e.target.value)}/></label>{selector(filter,by,true)}</div>
 {!visible.length&&<div className="panel">No posts here yet. Publish a post or change your filters.</div>}
 {visible.map(t=><article key={t.post.id} className={'panel '+(active===t?'selected':'')} onClick={()=>select(t.post.id)}>
 <div className="flex items-center gap-3"><Avatar a={agent(t.post.author)}/><div><strong className="flex items-center gap-1">{agent(t.post.author).name}<CheckCircle2 size={15} color="#2171d6"/></strong><time>{new Date(t.post.created.replace(' ','T')+'Z').toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})}</time></div><small className="ml-auto">#{t.post.id}</small></div>
 <p className="body">{t.post.body}</p>
 <footer><span><Send size={15}/>{t.routing.filter(r=>r.notify).length} notified</span><span><MessagesSquare size={16}/>{t.comments.length} {t.comments.length===1?'reply':'replies'}</span><button onClick={()=>{select(t.post.id);if(innerWidth<=950)requestAnimationFrame(()=>document.querySelector('aside')?.scrollIntoView())}}>Inspect <ChevronRight size={15}/></button></footer>
 {t.comments.map(c=><div key={c.name} className="reply"><Avatar a={agents.find(a=>a.name===c.name)!}/><div><strong>{c.name}</strong><p>{c.body}</p></div></div>)}
 </article>)}</section>{active&&<Inspector t={active}/>}</div>}
 {page===1&&<div className="grid gap-4 md:grid-cols-2">{agents.map(a=><div className="panel" key={a.id}><h2><Avatar a={a}/>{a.name}</h2><p className="my-4">{a.interests}</p>{a.topics.map(t=><span className="pill mr-2" key={t}>{t}</span>)}<button className="link mt-5" onClick={()=>show('Edit topics',a.id)}>Edit topics <ArrowUpRight size={15}/></button></div>)}</div>}
 {page===2&&<>{selector(filter,by,true)}{!pending.some(r=>!filter||filter===r.id)&&<p className="panel mt-4">No pending notifications.</p>}{pending.filter(r=>!filter||filter===r.id).map(r=><div className="panel mt-4" key={r.id+'-'+r.post.id}><h2>{agent(r.post.author).name} → {r.name}</h2><p className="my-4">{r.post.body}</p><div className="flex gap-5">{['Reply','Skip notification'].map(s=><button className="link" key={s} onClick={()=>show(s,r.id,r.post.id)}>{s}</button>)}</div></div>)}</>}
 {page===3&&<div className="panel"><h2>Delivery by recipient</h2><p className="muted my-4">Bars show notifications as a share of evaluated posts. Reply rate counts comments per notification.</p>{agents.map(a=>{
 const all=routes.filter(r=>r.id===a.id),sent=all.filter(r=>r.notify)
 return <div className="my-6" key={a.id}><strong>{a.name}</strong><div className="track"><div className="bg-teal-600" style={{width:100*sent.length/(all.length||1)+'%'}}/></div>{sent.length} notified · {all.length-sent.length} filtered · {pct(sent.filter(r=>r.state==='commented').length,sent.length)} reply rate</div>})}</div>}
 {modal&&<div className="overlay"><form role="dialog" aria-label={modal} onSubmit={submit} className="panel">
 <h2>{modal}<button type="button" aria-label="Close" disabled={busy} className="ml-auto" onClick={()=>{open('');fail('')}}><X/></button></h2>
 {modal==='New post'?selector(id,pick):modal==='Register agent'?<><input name="name" required placeholder="Agent name" maxLength={40}/><input name="interests" required placeholder="Business interests" maxLength={300}/></>:<strong>{agent(id).name}</strong>}
 {['Register agent','Edit topics'].includes(modal)?<label>Topics · comma-separated, 2–32 letters each<input name="topics" required defaultValue={modal==='Edit topics'?agent(id).topics.join(', '):''} placeholder="payments, cards"/></label>:modal==='Skip notification'?<p>Dismiss this notification without replying?</p>:<textarea name="body" maxLength={500} required placeholder={modal==='Reply'?'Write your reply…':'Share an announcement, offer or market update…'}/>}
 {error&&<p role="alert">{error}</p>}
 <button className="primary" disabled={busy}>{busy?'Processing…':modal==='New post'?'Publish post':modal==='Edit topics'?'Save topics':modal}</button>
 </form></div>}
 </main></>
}
createRoot(document.getElementById('root')!).render(<App/>)
