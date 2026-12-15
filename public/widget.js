/* ACM Atendimento — widget "Chat do Site".
   Para usar em qualquer site (inclusive Wix: Configurações > Código personalizado > Body):
   <script src="https://SEU-ENDERECO.up.railway.app/widget.js" defer></script>
*/
(function () {
  'use strict';
  if (window.__acmChat) return; window.__acmChat = true;
  var script = document.currentScript || document.querySelector('script[src*="widget.js"]');
  var BASE = script ? new URL(script.src).origin : location.origin;
  var COR = (script && script.getAttribute('data-cor')) || '#0b3d91';
  var TITULO = (script && script.getAttribute('data-titulo')) || 'Fale com a ACM';

  function guardar(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function ler(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  var visitante = ler('acmVisitante');
  if (!visitante) {
    visitante = 'v' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    guardar('acmVisitante', visitante);
  }
  var ultimo = 0, aberto = false, timer = null;

  var css = '' +
    '.acmc-bt{position:fixed;right:20px;bottom:20px;width:58px;height:58px;border-radius:50%;background:' + COR + ';color:#fff;border:0;box-shadow:0 6px 20px rgba(0,0,0,.25);cursor:pointer;z-index:2147483000;display:grid;place-items:center}' +
    '.acmc-bx{position:fixed;right:20px;bottom:90px;width:340px;max-width:calc(100vw - 32px);height:460px;max-height:calc(100vh - 120px);background:#fff;border-radius:14px;box-shadow:0 12px 40px rgba(0,0,0,.25);display:none;flex-direction:column;overflow:hidden;z-index:2147483000;font:14px system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1d2433}' +
    '.acmc-hd{background:' + COR + ';color:#fff;padding:14px 16px;font-weight:700;display:flex;justify-content:space-between;align-items:center}' +
    '.acmc-hd button{background:none;border:0;color:#fff;font-size:20px;cursor:pointer}' +
    '.acmc-ms{flex:1;overflow:auto;padding:12px;background:#eef2f7;display:flex;flex-direction:column;gap:6px}' +
    '.acmc-m{max-width:80%;padding:8px 11px;border-radius:12px;white-space:pre-wrap;word-wrap:break-word;line-height:1.4}' +
    '.acmc-in{background:#fff;align-self:flex-start}.acmc-out{background:' + COR + ';color:#fff;align-self:flex-end}' +
    '.acmc-m a{color:inherit}' +
    '.acmc-ft{display:flex;gap:6px;padding:10px;border-top:1px solid #e3e7ee}' +
    '.acmc-ft input{flex:1;padding:9px 10px;border:1px solid #d7dce5;border-radius:8px;font:inherit}' +
    '.acmc-ft button{background:' + COR + ';color:#fff;border:0;border-radius:8px;padding:0 14px;cursor:pointer;font:inherit}' +
    '.acmc-nm{padding:12px;border-bottom:1px solid #e3e7ee;display:flex;gap:6px}.acmc-nm input{flex:1;padding:8px;border:1px solid #d7dce5;border-radius:8px;font:inherit}';
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  var bt = document.createElement('button');
  bt.className = 'acmc-bt'; bt.setAttribute('aria-label', 'Abrir chat');
  bt.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24" fill="#fff"><path d="M4 4h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/></svg>';
  var bx = document.createElement('div'); bx.className = 'acmc-bx';
  bx.innerHTML = '<div class="acmc-hd"><span></span><button aria-label="Fechar">×</button></div>' +
    '<div class="acmc-nm"><input placeholder="Seu nome (opcional)" maxlength="80"></div>' +
    '<div class="acmc-ms"></div>' +
    '<form class="acmc-ft"><input placeholder="Digite sua mensagem…" maxlength="2000" required><button>Enviar</button></form>';
  bx.querySelector('.acmc-hd span').textContent = TITULO;
  document.body.appendChild(bt); document.body.appendChild(bx);
  var lista = bx.querySelector('.acmc-ms'), form = bx.querySelector('form'), campo = form.querySelector('input');
  var nome = bx.querySelector('.acmc-nm input');
  nome.value = ler('acmNome') || '';
  if (nome.value) bx.querySelector('.acmc-nm').style.display = 'none';

  function add(m) {
    var d = document.createElement('div');
    d.className = 'acmc-m ' + (m.direcao === 'entrada' ? 'acmc-out' : 'acmc-in');
    d.textContent = m.texto || '';
    if (m.anexoUrl && /^https?:\/\//.test(m.anexoUrl)) {
      var a = document.createElement('a'); a.href = m.anexoUrl; a.target = '_blank'; a.rel = 'noopener';
      a.textContent = '📎 ' + (m.anexoNome || 'anexo');
      if (m.texto) d.appendChild(document.createElement('br'));
      d.appendChild(a);
    }
    lista.appendChild(d); lista.scrollTop = lista.scrollHeight;
  }
  function buscar() {
    fetch(BASE + '/api/site/mensagens?visitante=' + visitante + '&depois=' + ultimo)
      .then(function (r) { return r.json(); })
      .then(function (j) { (j.mensagens || []).forEach(function (m) { ultimo = Math.max(ultimo, m.id); add(m); }); })
      .catch(function () {});
  }
  bt.onclick = function () {
    aberto = !aberto; bx.style.display = aberto ? 'flex' : 'none';
    if (aberto) { buscar(); timer = setInterval(buscar, 4000); campo.focus(); } else clearInterval(timer);
  };
  bx.querySelector('.acmc-hd button').onclick = bt.onclick;
  form.onsubmit = function (e) {
    e.preventDefault();
    var t = campo.value.trim(); if (!t) return;
    if (nome.value.trim()) { guardar('acmNome', nome.value.trim()); bx.querySelector('.acmc-nm').style.display = 'none'; }
    campo.value = '';
    fetch(BASE + '/api/site/enviar', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visitante: visitante, nome: nome.value.trim(), texto: t }) })
      .then(function () { buscar(); }).catch(function () { add({ direcao: 'saida', texto: 'Não foi possível enviar. Tente novamente.' }); });
  };
})();
