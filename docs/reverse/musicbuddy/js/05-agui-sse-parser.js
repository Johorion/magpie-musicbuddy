// SOURCE: https://cdn-y.tencentmusic.com/fe/musicbuddy/base/assets/main-B_K3Ttqf.js
// NOTE: SSE decoder: split on 

, take lines starting 'data:', join with 
, JSON.parse -> event object. No event: field, no [DONE].
// Location: byte offsets refer to the minified file fetched 2026-12-08.

// ---- SSE to event stream parser (offset 1050200) ----
==Cf.HEADERS&&a.type===Cf.DATA&&a.data){let c=o.decode(a.data,{stream:!0});i+=c;let l=i.split(/\n\n/);i=l.pop()||"";for(let u of l)s(u)}},error:a=>r.error(a),complete:()=>{i&&(i+=o.decode(),s(i)),r.complete()}});function s(a){let c=a.split(`
`),l=[];for(let u of c)u.startsWith("data:")&&l.push(u.slice(5).replace(/^ /,""));if(l.length>0)try{let u=l.join(`
`),f=JSON.parse(u);n==null||n.event("SSE","Event received:",f,{type:f.type}),r.next(f)}catch(u){r.error(u)}}return r.asObservable()},q2e=e=>{let t=new Ef,n=new Uint8Array;e.subscribe({next:o=>{if(o.type!==Cf.HEADERS&&o.type===Cf.DATA&&o.data){let i=new Uint8Array(n.length+o.data.length);i.set(n,0),i.set(o.data,n.length),n=i,r()}},error:o=>t.error(o),complete:()=>{if(n.length>0)try{r()}catch{console.warn("Incomplete or invalid protocol buffer data at stream end")}t.complete()}});function r(){for(;n.length>=4;){let o=4+new DataView(n.buffer,n.byteOffset,4).getUint32(0,!1);if(n.length<o)break;try{let i=n.slice(4,o),s=$2e(i);t.next(s),n=n.slice(o)}catch(i){let s=i instanceof Error?i.message:String(i);t.error(Error(`Failed to decode protocol buffer message: ${s}`));return}}}return t.asObservable()},K2e=(e,t)=>{let n=d0(t),r=new Ef,o=new

// ---- HttpAgent (POST, Accept: text/event-stream) requestInit + run (offset 1073500) ----
eturn(this.middlewares.length===0?this.run(t):this.middlewares.reduceRight((n,r)=>({run:o=>r.run(o,n),get messages(){return n.messages},get state(){return n.state}}),this).run(t)).pipe(px(this.debugLogger),iC(this.debugLogger),aIe(this.threadId,t.runId,this.agentId),n=>n.pipe(Pw(r=>{var o;return(o=this.debugLogger)==null||o.event("LEGACY","Event:",r,{type:r.type}),r})))}},wIe=class extends xIe{requestInit(e){return{method:"POST",headers:{...this.headers,"Content-Type":"application/json",Accept:"text/event-stream"},body:JSON.stringify(e),signal:this.abortController.signal}}runAgent(e,t){return this.abortController=(e==null?void 0:e.abortController)??new AbortController,super.runAgent(e,t)}abortRun(){this.abortController.abort(),super.abortRun()}constructor(e){super(e),this.abortController=new AbortController,this.url=e.url,this.headers=Qt(e.headers??{}),this.fetch=e.fetch??((t,n)=>fetch(t,n))}run(e){return K2e(H2e(()=>this.fetch(this.url,this.requestInit(e))),this.debugLogger)}clone(){let e=super.clone();e.url=this.url,e.headers=Qt(this.headers??{}),e.fetch=this.fetch;let t=new AbortController,n=this.abortController.signal;return n.aborted&&t.abort(n.reason),e.abortController=t,e}};

