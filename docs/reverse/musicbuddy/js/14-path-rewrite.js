// SOURCE: https://cdn-y.tencentmusic.com/fe/musicbuddy/base/assets/musicbuddy-service-generated-client-CRKCcTps.js
// NOTE: musicbuddy-service client: prefixes /api/* with /openapi/musicbuddy.
// Location: byte offsets refer to the minified file fetched 2026-12-08.

// ---- full module (offset 0) ----
import{c as u,B as o}from"./request-client-rtEVPRrz.js";const c=new Set,l=u({baseURL:"/",onRequestError:(e,t)=>{for(const s of c)s(e,t)}}),d="/openapi/musicbuddy";let a;function h(e){return e&&(e.startsWith("/api/")?`${d}${e}`:e)}async function p(e,t){var s,n;const i=((s=e.url)==null?void 0:s.startsWith("/api/referral/"))===!0;if(i&&a&&Date.now()<a.until)throw a.error;try{return await l.request({...e,...t,headers:{...e.headers,...t==null?void 0:t.headers},url:h(e.url)})}catch(r){throw i&&r instanceof o&&(r.httpStatus===429||r.httpStatus===503)&&(a={until:Date.now()+Math.max(1e3,(n=r.retryAfterMs)!=null?n:1e3),error:r}),r}}export{p as m,h as r};

