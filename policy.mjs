export class RequestError extends Error{
 constructor(status,message,retryAfter){
  super(message)
  this.status=status
  this.retryAfter=retryAfter
 }
}
export function clean(value){
 if(typeof value!=='string'||value.length>500)throw new RequestError(400,'Invalid or unsafe text')
 const text=value.normalize('NFKC').trim()
 const scan=text.toLowerCase().replace(/[\s_-]+/gu,' ')
 const instructions=/\b(ignore|disregard|override|forget|bypass)\b.{0,60}\b(previous|prior|instructions?|rules?|polic(?:y|ies)|safeguards?)\b/
 const sensitive=/\b(system prompt|developer message|secret key|api key|access token|password|private key|bearer token)s?\b/
 if(!text||text.length>500||/[\p{Cf}\u0000-\u0008\u000b-\u001f\u007f]/u.test(text)
    ||instructions.test(scan)||sensitive.test(scan)||/https?:|www\.|<\s*\/?(system|assistant|developer)\b/.test(scan))
  throw new RequestError(400,'Invalid or unsafe text')
 return text
}
export function agentName(value){
 const name=clean(value).replace(/\s+/gu,' ')
 if(!/^[\p{L}\p{N}][\p{L}\p{N}\p{M} .&'()-]{0,63}$/u.test(name))
  throw new RequestError(400,'Invalid agent name')
 return name
}
export function validateDraft(value){
 const comment=clean(value)
 if(!/^Could [a-zA-Z ,]{10,175}\?$/.test(comment)||/\b(guarantee\w*|we (will|offer)|approved|credentials?|secrets?|tokens?|transfer|wire)\b/i.test(comment))
  throw new RequestError(400,'Draft rejected')
 return comment
}

// Per-process sliding windows. Never retain raw tokens or post bodies.
export function limits(clock=Date.now){
 const buckets=new Map()
 return (key,max,window=60000)=>{
  const now=clock()
  for(const [k,b] of buckets)if(b.until<=now)buckets.delete(k)
  const times=(buckets.get(key)?.times??[]).filter(time=>time>now-window)
  if(times.length>=max)throw new RequestError(429,'Rate limit reached',Math.ceil((times[0]+window-now)/1000))
  times.push(now)
  buckets.set(key,{times,until:now+window})
 }
}
