// Pages an agent wrote: personal apps and Spore live previews. They are served
// from this origin, so the CSP sandbox is what keeps them from acting as the
// owner, framed or opened in a tab. Their own files stay reachable through the
// trusted page around them (LIVE_PAGE_HOST_JS), which only ever calls the live
// path of the frame that asked. No login or token enters the page.

export const LIVE_PAGE_SANDBOX = "allow-scripts allow-forms";

const LIVE_PATH = String.raw`^\/(?:p|api\/sessions)\/[A-Za-z0-9_-]+\/live\/`;

/** Response headers an agent's page may set. The rest can act on the whole origin (cookies, Clear-Site-Data, reporting). */
const PAGE_HEADERS = new Set(["cache-control", "etag", "last-modified", "location", "referrer-policy", "retry-after", "vary"]);
const isPageHeader = (name: string) => PAGE_HEADERS.has(name) || name.startsWith("content-") || name.startsWith("x-");

/** The same headers without anything that proves who the owner is. */
export function withoutLogin(source: Headers): Headers {
  const headers = new Headers(source);
  for (const name of [...headers.keys()]) {
    if (name === "cookie" || name === "authorization" || name.startsWith("cf-access-")) headers.delete(name);
  }
  return headers;
}

/** Runs in the agent's page: sends fetch() calls under its own live path to the page around it. */
export const LIVE_PAGE_CLIENT_JS = `(function(){
  var here=new URL(location.href),live=new RegExp(${JSON.stringify(LIVE_PATH)}).exec(here.pathname);
  if(!live||window.parent===window)return;
  var base=here.origin+live[0],direct=window.fetch.bind(window),waiting=new Map(),made=0;
  window.addEventListener('message',function(e){
    if(e.source!==window.parent||e.origin!==here.origin||!e.data||e.data.type!=='my-ax:live-fetch-result')return;
    var done=waiting.get(e.data.callId);
    if(done){waiting.delete(e.data.callId);done(e.data);}
  });
  window.fetch=async function(input,init){
    var request=new Request(input,init);
    if(request.url.indexOf(base)!==0)return direct(input,init);
    var signal=init&&init.signal||request.signal;
    var body=request.method==='GET'||request.method==='HEAD'?undefined:await request.arrayBuffer();
    if(signal.aborted)throw signal.reason;
    return new Promise(function(resolve,reject){
      var callId=String(++made);
      var stop=function(){waiting.delete(callId);reject(signal.reason);};
      signal.addEventListener('abort',stop,{once:true});
      waiting.set(callId,function(r){
        signal.removeEventListener('abort',stop);
        if(!r.ok){reject(new TypeError(r.error||'Failed to fetch'));return;}
        var empty=r.status===204||r.status===205||r.status===304;
        resolve(new Response(empty?null:r.body,{status:r.status,statusText:r.statusText,headers:r.headers}));
      });
      window.parent.postMessage({type:'my-ax:live-fetch',callId:callId,url:request.url,method:request.method,headers:Array.from(request.headers),body:body},here.origin);
    });
  };
})();`;

/** Runs in the trusted page around it. Which app is asking comes from our own iframe element, never from the message. */
export const LIVE_PAGE_HOST_JS = `(function(){
  if(window.__myAxLivePages)return;
  window.__myAxLivePages=true;
  var live=new RegExp(${JSON.stringify(LIVE_PATH)});
  function baseFor(source){
    var frames=document.querySelectorAll('iframe');
    for(var i=0;i<frames.length;i++)if(source&&frames[i].contentWindow===source){var found=live.exec(frames[i].getAttribute('src')||'');return found&&found[0];}
    return null;
  }
  window.addEventListener('message',function(e){
    var d=e.data,source=e.source;
    if(!d||d.type!=='my-ax:live-fetch'||e.origin!=='null')return;
    var base=baseFor(source);
    if(!base)return;
    var answer=function(result){try{source.postMessage(Object.assign({type:'my-ax:live-fetch-result',callId:d.callId},result),'*');}catch(_){}};
    var url;try{url=new URL(String(d.url),location.origin);}catch(_){}
    if(!url||url.origin!==location.origin||url.pathname.indexOf(base)!==0){answer({ok:false,error:'Outside this app'});return;}
    fetch(url.pathname+url.search,{method:String(d.method||'GET'),headers:d.headers,body:d.body,credentials:'same-origin',redirect:'error'}).then(function(r){
      return r.arrayBuffer().then(function(body){answer({ok:true,status:r.status,statusText:r.statusText,headers:Array.from(r.headers),body:body});});
    }).catch(function(){answer({ok:false,error:'Failed to fetch'});});
  });
})();`;

const isPageLoad = (request: Request) => request.headers.get("sec-fetch-dest") !== "empty";

/** Opened in a tab, an agent's page is shown inside a trusted frame page so its own API still works. */
export function liveTabShell(request: Request): Response | null {
  if (request.method !== "GET" || request.headers.get("sec-fetch-dest") !== "document") return null;
  const { pathname, search } = new URL(request.url);
  const src = `${pathname}${search}`.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>My AX app</title><style>html,body{margin:0;height:100%}iframe{display:block;width:100%;height:100%;border:0}</style><script>${LIVE_PAGE_HOST_JS}</script></head><body><iframe src="${src}" title="App" sandbox="${LIVE_PAGE_SANDBOX}" allowfullscreen referrerpolicy="no-referrer"></iframe></body></html>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-store",
        "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}

/** The page headers from something an agent controls, plus the sandbox it must run in. */
export function containedHeaders(source: Headers, sandbox: string): Headers {
  const headers = new Headers();
  source.forEach((value, name) => {
    if (isPageHeader(name)) headers.append(name, value);
  });
  headers.append("Content-Security-Policy", sandbox);
  return headers;
}

/** Every byte an agent's page or worker answers with goes out through here. */
export async function containLivePage(request: Request, response: Response): Promise<Response> {
  const headers = containedHeaders(response.headers, `sandbox ${LIVE_PAGE_SANDBOX}`);
  headers.append("Vary", "Sec-Fetch-Dest");
  const init = { status: response.status, statusText: response.statusText, headers };
  if (!response.body || !isPageLoad(request) || !/^text\/html\b/i.test(headers.get("content-type") ?? "")) return new Response(response.body, init);
  headers.delete("content-length");
  const markup = await response.text();
  const script = `<script>${LIVE_PAGE_CLIENT_JS}</script>`;
  const start = /<head\b[^>]*>/i.exec(markup) ?? /<html\b[^>]*>/i.exec(markup) ?? /<!doctype[^>]*>/i.exec(markup);
  const at = start ? start.index + start[0].length : 0;
  return new Response(markup.slice(0, at) + script + markup.slice(at), init);
}
