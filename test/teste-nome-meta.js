// Teste do nome vindo da Meta (Messenger e Instagram), sem servidor e sem internet.
// Uso: node test/teste-nome-meta.js
const { buscarNomeMeta, montarNome, semNome, _cache } = require('../src/perfil-meta');
let falhas = 0;
const ok = (cond, msg) => { console.log((cond ? '✔' : '✘') + ' ' + msg); if (!cond) falhas++; };
const silencioso = { warn: () => {} };

function metaFalsa(respostas) {
  const chamadas = [];
  const fn = async url => {
    chamadas.push(url);
    const r = respostas.shift();
    if (r instanceof Error) throw r;
    return { ok: !r.error, status: r.error ? 400 : 200, json: async () => r };
  };
  fn.chamadas = chamadas;
  return fn;
}

(async () => {
  ok(montarNome('facebook', { first_name: 'Maria', last_name: 'Souza' }) === 'Maria Souza', 'Messenger: nome e sobrenome');
  ok(montarNome('instagram', { name: 'João Lima', username: 'joaolima' }) === 'João Lima (@joaolima)', 'Instagram: nome e @usuário');
  ok(montarNome('instagram', { username: 'joaolima' }) === '@joaolima', 'Instagram sem nome: só @usuário');
  ok(semNome('Cliente') && semNome('') && semNome(null) && !semNome('Maria'), 'reconhece cadastro sem nome');

  let f = metaFalsa([{ first_name: 'Ana', last_name: 'Reis' }]);
  ok(await buscarNomeMeta({ canal: 'facebook', id: '111', token: 't', fetchFn: f }) === 'Ana Reis', 'busca nome no Messenger');
  ok(f.chamadas[0].includes('/111?fields=first_name,last_name'), 'pede os campos do Messenger');
  ok(await buscarNomeMeta({ canal: 'facebook', id: '111', token: 't', fetchFn: f }) === 'Ana Reis' && f.chamadas.length === 1, 'segunda mensagem usa o cache');

  f = metaFalsa([{ name: 'Bia', username: 'bia.acm' }]);
  ok(await buscarNomeMeta({ canal: 'instagram', id: '222', token: 't', fetchFn: f }) === 'Bia (@bia.acm)', 'busca nome no Instagram');
  ok(f.chamadas[0].includes('/222?fields=name,username'), 'pede os campos do Instagram');

  f = metaFalsa([{ error: { message: 'Permissão negada', code: 10 } }]);
  ok(await buscarNomeMeta({ canal: 'facebook', id: '333', token: 't', fetchFn: f, log: silencioso }) === '', 'erro da Meta devolve vazio');
  ok(await buscarNomeMeta({ canal: 'facebook', id: '333', token: 't', fetchFn: f, log: silencioso }) === '' && f.chamadas.length === 1, 'depois de falhar, espera antes de tentar de novo');

  f = metaFalsa([new Error('timeout')]);
  ok(await buscarNomeMeta({ canal: 'instagram', id: '444', token: 't', fetchFn: f, log: silencioso }) === '', 'Meta fora do ar devolve vazio');

  f = metaFalsa([]);
  ok(await buscarNomeMeta({ canal: 'facebook', id: '555', token: '', fetchFn: f }) === '' && f.chamadas.length === 0, 'sem token não consulta');
  ok(await buscarNomeMeta({ canal: 'whatsapp', id: '555', token: 't', fetchFn: f }) === '' && f.chamadas.length === 0, 'WhatsApp não consulta (o nome já vem no webhook)');

  _cache.clear();
  let liberar;
  const lenta = async () => { await new Promise(r => { liberar = r; }); return { ok: true, status: 200, json: async () => ({ first_name: 'Caio' }) }; };
  let n = 0; const contar = async (...a) => { n++; return lenta(...a); };
  const p1 = buscarNomeMeta({ canal: 'facebook', id: '666', token: 't', fetchFn: contar });
  const p2 = buscarNomeMeta({ canal: 'facebook', id: '666', token: 't', fetchFn: contar });
  liberar();
  ok((await p1) === 'Caio' && (await p2) === 'Caio' && n === 1, 'duas mensagens juntas geram uma consulta só');

  console.log(falhas ? falhas + ' falha(s)' : 'Tudo certo');
  process.exit(falhas ? 1 : 0);
})();
