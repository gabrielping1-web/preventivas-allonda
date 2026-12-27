/* Preventivas Allonda Incêndio – app instalado (PWA)
   Faz o papel do google.script.run: chama o Apps Script pela internet e,
   sem internet, deixa o app trabalhar com o que está guardado no celular. */
(function(){
  var CFG = window.APP_CFG || {};
  var LEITURA = {listarResponsaveis:1, listarRegistros:1, listarMod:1, listarGas:1};
  var LONGAS = {salvarCheck:1, atualizarCheck:1, salvarMod:1, atualizarMod:1, salvarGas:1, atualizarGas:1, baixarRM:1};

  async function chamar(fn, args){
    if(!CFG.API_URL || CFG.API_URL.indexOf("COLE_AQUI")>=0) throw new Error("App sem o endereço do Apps Script (arquivo config.js).");
    if(navigator.onLine === false) throw new Error("offline");
    var ctl = new AbortController(); var t = setTimeout(function(){ ctl.abort(); }, LONGAS[fn] ? 240000 : 45000);
    var resp;
    try{ resp = await fetch(CFG.API_URL, {method:"POST", body:JSON.stringify({chave:CFG.CHAVE, fn:fn, args:args}), signal:ctl.signal, redirect:"follow"}); }
    catch(e){ throw new Error("offline"); }
    finally{ clearTimeout(t); }
    var j;
    try{ j = await resp.json(); }
    catch(e){ throw new Error("O servidor não respondeu como esperado (" + resp.status + "). Confira se o Apps Script está implantado para \"Qualquer pessoa\"."); }
    if(!j.ok) throw new Error(j.erro || "Erro no servidor");
    return j.r;
  }
  function chaveCache(fn, args){ return "api-cache:" + fn + ":" + JSON.stringify(args); }
  async function chamarComCache(fn, args){
    try{
      var r = await chamar(fn, args);
      if(LEITURA[fn]) try{ localStorage.setItem(chaveCache(fn, args), JSON.stringify(r)); }catch(e){}
      return r;
    }catch(e){
      if(LEITURA[fn] && e && e.message === "offline"){ var c = null; try{ c = localStorage.getItem(chaveCache(fn, args)); }catch(_){} if(c) return JSON.parse(c); }
      throw e;
    }
  }
  function runner(ok, fail){
    return new Proxy({}, { get: function(_, p){
      if(p === "withSuccessHandler") return function(f){ return runner(f, fail); };
      if(p === "withFailureHandler") return function(f){ return runner(ok, f); };
      if(typeof p !== "string") return undefined;
      return function(){ var a = Array.prototype.slice.call(arguments); chamarComCache(p, a).then(function(r){ ok && ok(r); }, function(e){ fail && fail(e); }); };
    }});
  }
  window.google = { script: { run: runner(null, null) } };
  window.APP_API = { chamar: chamar };

  /* ---------- envia as filas de TODAS as preventivas (não só a da tela aberta) ---------- */
  var FILAS = [
    {db:"checklist-hidrantes", mod:"hidrante", fn:function(x){ return ["salvarCheck", [x.rec, x.fotos]]; }},
    {db:"checklist-gas-inerte", mod:"gas", fn:function(x){ return ["salvarGas", [x.rec, x.fotos]]; }},
    {db:"checklist-porta-corta-fogo", mod:"porta", fn:function(x){ return ["salvarMod", ["porta", x.rec, x.fotos]]; }},
    {db:"checklist-casa-de-bombas", mod:"bomba", fn:function(x){ return ["salvarMod", ["bomba", x.rec, x.fotos]]; }},
    {db:"checklist-vga", mod:"vga", fn:function(x){ return ["salvarMod", ["vga", x.rec, x.fotos]]; }},
    {db:"checklist-poco-recalque", mod:"poco", fn:function(x){ return ["salvarMod", ["poco", x.rec, x.fotos]]; }},
    {db:"checklist-equipamentos", mod:"equip", fn:function(x){ return ["salvarMod", ["equip", x.rec, x.fotos]]; }}
  ];
  function abrirDb(nome){ return new Promise(function(res){ try{ var r = indexedDB.open(nome);
    r.onupgradeneeded = function(){ var d = r.result; if(!d.objectStoreNames.contains("fotos")) d.createObjectStore("fotos"); if(!d.objectStoreNames.contains("fila")) d.createObjectStore("fila", {keyPath:"qid"}); };
    r.onsuccess = function(){ res(r.result); }; r.onerror = function(){ res(null); }; }catch(e){ res(null); } }); }
  function tx(db, modo, fn){ return new Promise(function(res, rej){ var t = db.transaction("fila", modo); var q = fn(t.objectStore("fila")); t.oncomplete = function(){ res(q && q.result); }; t.onerror = function(){ rej(t.error); }; }); }
  var sincronizando = false;
  async function sincronizarOutras(){
    if(sincronizando || navigator.onLine === false) return; sincronizando = true; var enviados = 0;
    var atual = MODULO_ATUAL();
    try{
      for(var i = 0; i < FILAS.length; i++){
        var F = FILAS[i]; if(F.mod === atual) continue;   /* a tela aberta cuida da própria fila */
        var db = await abrirDb(F.db); if(!db) continue;
        var itens = []; try{ itens = await tx(db, "readonly", function(st){ return st.getAll(); }) || []; }catch(e){}
        for(var k = 0; k < itens.length; k++){
          var c = F.fn(itens[k]);
          try{ await chamar(c[0], c[1]); await tx(db, "readwrite", function(st){ return st.delete(itens[k].qid); }); enviados++; }
          catch(e){ break; }
        }
        db.close();
      }
    }finally{ sincronizando = false; }
    if(enviados) aviso(enviados + " checklist(s) de outras preventivas enviado(s).", 5000);
    contarPendentes();
  }
  function MODULO_ATUAL(){ var m = document.body && document.body.getAttribute("data-mod"); return m || "hidrante"; }
  async function contarPendentes(){
    var n = 0;
    for(var i = 0; i < FILAS.length; i++){ var db = await abrirDb(FILAS[i].db); if(!db) continue; try{ n += await tx(db, "readonly", function(st){ return st.count(); }) || 0; }catch(e){} db.close(); }
    var el = document.getElementById("app-pend"); if(el){ el.textContent = n ? (n + " checklist(s) guardado(s) no celular aguardando envio") : ""; el.hidden = !n; }
  }

  /* ---------- faixa do app: offline / instalar ---------- */
  var instalarEvt = null;
  function faixa(){
    var f = document.getElementById("app-faixa"); if(f) return f;
    f = document.createElement("div"); f.id = "app-faixa";
    f.innerHTML = '<span id="app-net"></span><span id="app-pend" hidden></span><button type="button" id="app-inst" hidden>Instalar app</button><span id="app-msg" hidden></span>';
    var st = document.createElement("style");
    st.textContent = '#app-faixa{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;max-width:760px;margin:8px auto 0;padding:0 16px;font:600 13px var(--f-body,Arial)}'
      + '#app-net{padding:3px 10px;border-radius:999px;background:var(--ok-soft,#e2f3e8);color:var(--ok,#1d7a46)}#app-net.off{background:var(--warn-soft,#fdf0dc);color:var(--warn,#a35d00)}'
      + '#app-pend{color:var(--muted,#5d6676);font-weight:500}#app-msg{color:var(--ok,#1d7a46)}'
      + '#app-inst{margin-left:auto;border:0;border-radius:9px;background:var(--red,#c8261c);color:#fff;font:700 14px var(--f-body,Arial);padding:8px 14px;cursor:pointer}';
    document.head.appendChild(st);
    var main = document.querySelector("main") || document.body; main.parentNode.insertBefore(f, main);
    return f;
  }
  function rede(){
    faixa(); var n = document.getElementById("app-net"); var on = navigator.onLine !== false;
    n.className = on ? "" : "off";
    n.textContent = on ? "Online" : "Sem internet: pode preencher, o envio é automático quando conectar";
  }
  function aviso(t, ms){ faixa(); var m = document.getElementById("app-msg"); m.textContent = t; m.hidden = false; setTimeout(function(){ m.hidden = true; }, ms || 4000); }
  addEventListener("beforeinstallprompt", function(e){ e.preventDefault(); instalarEvt = e; faixa(); var b = document.getElementById("app-inst"); b.hidden = false;
    b.onclick = async function(){ b.hidden = true; instalarEvt.prompt(); try{ await instalarEvt.userChoice; }catch(_){} instalarEvt = null; }; });
  addEventListener("appinstalled", function(){ var b = document.getElementById("app-inst"); if(b) b.hidden = true; aviso("App instalado. Abra pelo ícone na tela inicial.", 6000); });
  addEventListener("online", function(){ rede(); setTimeout(sincronizarOutras, 2500); });
  addEventListener("offline", rede);
  document.addEventListener("DOMContentLoaded", function(){ rede(); contarPendentes(); setTimeout(sincronizarOutras, 4000); setInterval(function(){ contarPendentes(); sincronizarOutras(); }, 90000); });

  /* ---------- guarda o app no celular para abrir sem internet ---------- */
  if("serviceWorker" in navigator){
    addEventListener("load", function(){
      navigator.serviceWorker.register("sw.js").then(function(reg){
        reg.addEventListener("updatefound", function(){ var w = reg.installing; if(!w) return;
          w.addEventListener("statechange", function(){ if(w.state === "installed" && navigator.serviceWorker.controller) aviso("Nova versão do app baixada. Ela vale a partir da próxima vez que abrir.", 8000); }); });
      }).catch(function(){});
    });
  }
})();
