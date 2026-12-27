export const ARTIFACT_RUNTIME_JS = `(function(){
  var pending = new Map();
  var seq = 0;
  function invoke(verb, args){
    var callId = "hcall-" + (++seq) + "-" + Date.now();
    return new Promise(function(resolve, reject){
      var timer = setTimeout(function(){
        if (!pending.has(callId)) return;
        pending.delete(callId);
        reject(new Error("host_invoke_timeout"));
      }, 10000);
      pending.set(callId, { resolve: resolve, reject: reject, timer: timer });
      window.parent.postMessage({ type: "my-ax:host-invoke", callId: callId, verb: verb, args: args || {} }, "*");
    });
  }
  window.addEventListener("message", function(event){
    var data = event.data;
    if (!data || data.type !== "my-ax:host-invoke-result") return;
    var entry = pending.get(data.callId);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(data.callId);
    if (data.ok) entry.resolve(data.result);
    else entry.reject(new Error(data.error || "host_invoke_failed"));
  });
  var state = null;
  var stateListeners = [];
  window.addEventListener("message", function(event){
    var data = event.data;
    if (data && data.type === "my-ax:artifact-theme") {
      if (data.theme === "light") document.documentElement.setAttribute("data-theme", "light");
      else document.documentElement.removeAttribute("data-theme");
      return;
    }
    if (!data || data.type !== "my-ax:artifact-state") return;
    state = data.state;
    for (var i = 0; i < stateListeners.length; i++) {
      try { stateListeners[i](state); } catch (e) {}
    }
  });
  function applyBrand(b){
    var ok=/^#[0-9a-f]{6}$/;
    var on=!!(b&&ok.test(b.dark)&&ok.test(b.light));
    var el=document.getElementById("myax-accent");
    if(!el){el=document.createElement("style");el.id="myax-accent";document.head.appendChild(el);}
    el.textContent=on?"html:root{--brand:"+b.dark+";--seismo-mac:"+b.dark+"}html:root[data-theme=light],html:root.light{--brand:"+b.light+";--seismo-mac:"+b.light+"}":"";
  }
  window.addEventListener("message",function(ev){if(ev&&ev.data&&ev.data.type==="my-ax:accent")applyBrand(ev.data.brand);});
  try{window.parent.postMessage({type:"my-ax:accent-request"},"*");}catch(e){}
  window.myax = {
    invoke: invoke,
    media: loadMedia,
    listSessions: function(limit){ return invoke("listSessions", limit ? { limit: limit } : {}); },
    switchSession: function(sessionId){ return invoke("switchSession", { sessionId: sessionId }); },
    sendToSession: function(sessionId, content){ return invoke("sendToSession", { sessionId: sessionId, content: content }); },
    notify: function(text, kind){ return invoke("notify", kind ? { text: text, kind: kind } : { text: text }); },
    deskRead: function(){ return invoke("deskRead", {}); },
    deskWrite: function(next){ return invoke("deskWrite", { state: JSON.stringify(next) }); },
    readVersion: function(){ return invoke("readVersion", {}); },
    getState: function(){ return state; },
    onState: function(fn){ stateListeners.push(fn); if (state !== null) { try { fn(state); } catch (e) {} } return function(){ stateListeners = stateListeners.filter(function(x){ return x !== fn; }); }; },
    submit: function(value, send){ window.parent.postMessage({ type: "my-ax:artifact-submit", value: String(value), send: send === true }, "*"); },
    register: function(tools){ window.parent.postMessage({ type: "my-ax:artifact-register", tools: tools }, "*"); }
  };
  // Private pictures and videos: the sandbox can't load /api/artifacts/<id>
  // itself, so ask the host for the bytes and show them from a blob: URL.
  // Anything with such a src or poster is filled in when it comes into view.
  var media = new Map();
  var mediaWaiting = new Map();
  var MEDIA_SRC = /^(?:https?:\\/\\/[^\\/]+)?\\/api\\/artifacts\\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:[?#].*)?$/i;
  function loadMedia(id){
    id = String(id).toLowerCase();
    if (media.has(id)) return media.get(id);
    if (window.parent === window) return Promise.reject(new Error("media_no_host"));
    var callId = "media-" + (++seq) + "-" + Date.now();
    var wait = new Promise(function(resolve, reject){
      var timer = setTimeout(function(){ mediaWaiting.delete(callId); reject(new Error("media_timeout")); }, 300000);
      mediaWaiting.set(callId, { resolve: resolve, reject: reject, timer: timer });
      window.parent.postMessage({ type: "my-ax:media-request", callId: callId, mediaId: id }, "*");
    });
    media.set(id, wait);
    wait.catch(function(){ media.delete(id); });
    return wait;
  }
  window.addEventListener("message", function(event){
    var data = event.data;
    if (event.source !== window.parent || !data || data.type !== "my-ax:media-result") return;
    var entry = mediaWaiting.get(data.callId);
    if (!entry) return;
    clearTimeout(entry.timer);
    mediaWaiting.delete(data.callId);
    if (data.ok && data.blob) entry.resolve(URL.createObjectURL(data.blob));
    else entry.reject(new Error(data.error || "media_unavailable"));
  });
  function mediaIdOf(el, name){
    var found = MEDIA_SRC.exec(el.getAttribute(name) || "");
    return found ? found[1].toLowerCase() : "";
  }
  function fillMedia(el){
    ["src", "poster"].forEach(function(name){
      var id = mediaIdOf(el, name);
      if (!id) return;
      loadMedia(id).then(function(url){
        if (mediaIdOf(el, name) !== id) return;
        el.setAttribute(name, url);
        if (el.tagName === "SOURCE" && el.parentNode && el.parentNode.load) el.parentNode.load();
      }, function(){ el.setAttribute("data-media-error", "1"); });
    });
  }
  var mediaSeen = typeof IntersectionObserver === "function" ? new IntersectionObserver(function(entries){
    entries.forEach(function(entry){
      if (!entry.isIntersecting) return;
      mediaSeen.unobserve(entry.target);
      fillMedia(entry.target);
      if (entry.target.querySelectorAll) entry.target.querySelectorAll("source").forEach(fillMedia);
    });
  }) : null;
  function noticeMedia(el){
    if (!mediaIdOf(el, "src") && !mediaIdOf(el, "poster")) return;
    el.removeAttribute("data-media-error");
    if (!mediaSeen) return fillMedia(el);
    var box = el.tagName === "SOURCE" && el.parentNode && el.parentNode.nodeType === 1 ? el.parentNode : el;
    mediaSeen.unobserve(box);
    mediaSeen.observe(box);
  }
  var MEDIA_TAGS = "video,img,source";
  new MutationObserver(function(changes){
    changes.forEach(function(change){
      if (change.type === "attributes") { if (change.target.matches(MEDIA_TAGS)) noticeMedia(change.target); return; }
      change.addedNodes.forEach(function(node){
        if (node.nodeType !== 1) return;
        if (node.matches(MEDIA_TAGS)) noticeMedia(node);
        node.querySelectorAll(MEDIA_TAGS).forEach(noticeMedia);
      });
    });
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["src", "poster"] });
  // Inline chat embeds (?inline=1) size the iframe to the content: report the
  // document height whenever it changes so the host can fit the frame.
  var lastHeight = 0;
  function reportSize(){
    var h = Math.ceil(document.documentElement.getBoundingClientRect().height);
    if (h > 0 && h !== lastHeight) {
      lastHeight = h;
      window.parent.postMessage({ type: "my-ax:artifact-resize", height: h }, "*");
    }
  }
  if (/[?&]inline=1(&|$)/.test(location.search) && typeof ResizeObserver === "function") {
    var sizeObserver = new ResizeObserver(function(){ reportSize(); });
    var startSizing = function(){
      sizeObserver.observe(document.documentElement);
      if (document.body) sizeObserver.observe(document.body);
      reportSize();
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", startSizing);
    else startSizing();
    window.addEventListener("load", reportSize);
  }
})();`;
