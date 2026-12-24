export const MAX_TILE_STATE_BYTES = 16_384;
export const SESSION_TILE_FRAME = "session.tile";

export type TileStateObject = Record<string, unknown>;

export interface TileColors {
  bg: string | null;
  fg: string | null;
}

const UNSAFE_CSS_RE = /[;{}<>\\]|url\s*\(|expression\s*\(|@import/i;
const SAFE_COLOR_RE =
  /^(?:#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|[a-z]{3,24}|(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color|color-mix|linear-gradient|radial-gradient|conic-gradient)\([^;{}<>\\]{1,220}\))$/i;

export function sanitizeTileColor(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 240 || UNSAFE_CSS_RE.test(trimmed)) return null;
  if (!SAFE_COLOR_RE.test(trimmed)) return null;
  return trimmed;
}

export function extractTileColors(state: TileStateObject | null | undefined): TileColors {
  if (!state || typeof state !== "object") return { bg: null, fg: null };
  const bg =
    sanitizeTileColor(state.bg) ??
    sanitizeTileColor(state.background) ??
    sanitizeTileColor(state.backgroundColor);
  const fg =
    sanitizeTileColor(state.fg) ??
    sanitizeTileColor(state.color) ??
    sanitizeTileColor(state.fontColor);
  return { bg, fg };
}

export function parseTileState(raw: unknown): TileStateObject {
  if (!raw) return {};
  if (typeof raw === "object" && !Array.isArray(raw)) return raw as TileStateObject;
  if (typeof raw !== "string") return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as TileStateObject) : {};
  } catch {
    return {};
  }
}

export function mergeTileState(previous: TileStateObject, patch: unknown): { state: TileStateObject; json: string } {
  const next: TileStateObject = { ...previous };
  if (patch && typeof patch === "object" && !Array.isArray(patch)) {
    for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
      if (value === undefined) {
        delete next[key];
      } else if (key === "bg" || key === "background" || key === "backgroundColor") {
        if (value === null || value === "") {
          delete next.bg;
          delete next.background;
          delete next.backgroundColor;
        } else {
          const clean = sanitizeTileColor(value);
          if (clean) {
            delete next.background;
            delete next.backgroundColor;
            next.bg = clean;
          }
        }
      } else if (key === "fg" || key === "color" || key === "fontColor") {
        if (value === null || value === "") {
          delete next.fg;
          delete next.color;
          delete next.fontColor;
        } else {
          const clean = sanitizeTileColor(value);
          if (clean) {
            delete next.color;
            delete next.fontColor;
            next.fg = clean;
          }
        }
      } else {
        next[key] = value;
      }
    }
  }
  const json = JSON.stringify(next);
  if (new TextEncoder().encode(json).byteLength > MAX_TILE_STATE_BYTES) {
    throw new Error(`tile state exceeds ${MAX_TILE_STATE_BYTES} bytes`);
  }
  return { state: next, json };
}

export const TILE_BASE_CSS = `
:root,.dark{color-scheme:dark;--bg:#151413;--bg-alt:#1d1c1a;--line:rgb(226 215 195 / 0.11);--fg:#f7f5f2;--fg-mut:#b7b1a9;--brand:#f6821f;--await:#facc15;--good:#4ade80;--warn:#d49a29;--bad:#f87171;--seismo-empty:rgb(226 215 195 / 0.16);--seismo-llm:#d49a29;--seismo-box:#8a847c;--seismo-mac:#f6821f;--seismo-web:#a9b184;--seismo-alert:#f87171}
.light{color-scheme:light;--bg:#f3f1ed;--bg-alt:#fefefd;--line:rgb(74 43 24 / 0.14);--fg:#1f1a17;--fg-mut:#4d463f;--brand:#9a4310;--await:#eab308;--good:#136a34;--warn:#7a5206;--bad:#b3261e;--seismo-empty:rgb(74 43 24 / 0.16);--seismo-llm:#a87414;--seismo-box:#8a847c;--seismo-mac:#c85a17;--seismo-web:#555a3a;--seismo-alert:#b3261e}
*{box-sizing:border-box}
html,body{margin:0;padding:0;width:100%;height:100%;background:var(--bg);color:var(--fg);font-family:"Inter",system-ui,-apple-system,sans-serif;overflow:hidden;font-size:12px;line-height:1.35}
#app{width:100%;height:100%;display:flex;flex-direction:column;justify-content:flex-end;overflow:hidden}
`;

export const TILE_RUNTIME_JS = `(function(){
  var listeners=[];
  var api={
    state:{},
    session:{},
    onUpdate:function(fn){
      if(typeof fn!=='function')return function(){};
      var active=true;
      listeners.push(fn);
      var emit=function(){if(!active)return;try{fn(api.state,api.session);}catch(e){}};
      if(typeof queueMicrotask==='function')queueMicrotask(emit);
      else setTimeout(emit,0);
      return function(){active=false;var i=listeners.indexOf(fn);if(i>=0)listeners.splice(i,1);};
    },
    send:function(text){
      if(typeof text!=='string'||!text.trim())return;
      try{window.parent.postMessage({type:'my-ax:tile-send',text:text.trim().slice(0,2000)},'*');}catch(e){}
    }
  };
  window.myAxTile=api;
  function applyBrand(b){
    var ok=/^#[0-9a-f]{6}$/;
    var on=!!(b&&ok.test(b.dark)&&ok.test(b.light));
    var el=document.getElementById("myax-accent");
    if(!el){el=document.createElement("style");el.id="myax-accent";document.head.appendChild(el);}
    el.textContent=on?"html:root{--brand:"+b.dark+";--seismo-mac:"+b.dark+"}html:root[data-theme=light],html:root.light{--brand:"+b.light+";--seismo-mac:"+b.light+"}":"";
  }
  window.addEventListener("message",function(ev){if(ev&&ev.data&&ev.data.type==="my-ax:accent")applyBrand(ev.data.brand);});
  try{window.parent.postMessage({type:"my-ax:accent-request"},"*");}catch(e){}
  function applyStateColors(st){
    var root=document.documentElement;
    var body=document.body;
    var bg=st&&(st.bg||st.background||st.backgroundColor);
    var fg=st&&(st.fg||st.color||st.fontColor);
    if(typeof bg==='string'&&bg.trim()){
      root.style.setProperty('--bg','transparent');
      root.style.background='transparent';
      if(body)body.style.background='transparent';
    }else{
      root.style.removeProperty('--bg');
      root.style.background='';
      if(body)body.style.background='';
    }
    if(typeof fg==='string'&&fg.trim()){
      root.style.setProperty('--fg',fg.trim());
      root.style.setProperty('--fg-mut','color-mix(in srgb, '+fg.trim()+' 72%, transparent)');
      root.style.color=fg.trim();
      if(body)body.style.color=fg.trim();
    }else{
      root.style.removeProperty('--fg');
      root.style.removeProperty('--fg-mut');
      root.style.color='';
      if(body)body.style.color='';
    }
  }
  window.addEventListener('message',function(ev){
    var d=ev&&ev.data;
    if(!d||d.type!=='my-ax:tile-state')return;
    if(d.theme==='light'||d.theme==='dark'){document.documentElement.className=d.theme;}
    if(d.state&&typeof d.state==='object')api.state=d.state;
    if(d.session&&typeof d.session==='object')api.session=d.session;
    applyStateColors(api.state);
    for(var i=0;i<listeners.length;i++){try{listeners[i](api.state,api.session);}catch(e){}}
  });
  document.addEventListener('click',function(ev){
    var t=ev.target&&ev.target.closest?ev.target.closest('button,a,input,select,textarea,label,[role="button"],[data-tile-interactive]'):null;
    if(t)return;
    try{window.parent.postMessage({type:'my-ax:tile-select'},'*');}catch(e){}
  });
  document.addEventListener('contextmenu',function(ev){
    ev.preventDefault();
    try{window.parent.postMessage({type:'my-ax:tile-contextmenu',x:ev.clientX,y:ev.clientY},'*');}catch(e){}
  });
  try{window.parent.postMessage({type:'my-ax:tile-ready'},'*');}catch(e){}
})();`;
