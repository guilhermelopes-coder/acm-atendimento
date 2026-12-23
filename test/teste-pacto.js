// Cadastro de e-mail/telefone pelo robô, conferência no Pacto (rotas da tarefa diária) e funil da Visão geral.
// Uso: DATABASE_URL=postgres://... ADMIN_EMAIL=... ADMIN_SENHA=... node test/teste-pacto.js
const { spawn } = require('child_process');
const path = require('path');
const { Pool } = require('pg');

const PORTA = 3995;
const BASE = 'http://localhost:' + PORTA;
const TOKEN = 'token-teste-pacto-1234567890';
const banco = new Pool({ connectionString: process.env.DATABASE_URL });
let falhas = 0;
const ok = (cond, msg) => { console.log((cond ? '✔' : '✘') + ' ' + msg); if (!cond) falhas++; };
const espera = ms => new Promise(r => setTimeout(r, ms));
const sufixo = String(Date.now()).slice(-6);
const W1 = '55218' + sufixo + '1', W3 = '55218' + sufixo + '3', W4 = '55218' + sufixo + '4', W5 = '55218' + sufixo + '5';
const FB = 'fb' + sufixo;
const E1 = 'maria.' + sufixo + '@teste.com', E2 = 'fb.' + sufixo + '@teste.com', E4 = 'jose.' + sufixo + '@teste.com', E5 = 'antigo.' + sufixo + '@teste.com';
const hojeBR = () => new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
const diasAtrasBR = n => new Date(Date.now() - n * 864e5).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });

let cookie = '';
async function req(metodo, caminho, corpo, headers) {
  const r = await fetch(BASE + caminho, { method: metodo, headers: Object.assign({ 'Content-Type': 'application/json', cookie }, headers || {}), body: corpo ? JSON.stringify(corpo) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch (e) { j = t; }
  return { status: r.status, j };
}
const acao = (a, d) => req('POST', '/api/acao/' + a, d || {});
const entrar = async (email, senha) => { cookie = ''; return (await req('POST', '/api/login', { email, senha })).status === 200; };
const auth = { authorization: 'Bearer ' + TOKEN };
async function wa(from, texto) {
  await req('POST', '/webhooks/whatsapp', { entry: [{ changes: [{ value: { contacts: [{ wa_id: from, profile: { name: 'Cliente ' + from.slice(-3) } }], messages: [{ from, id: 'm' + Math.random(), type: 'text', text: { body: texto } }] } }] }] });
  await espera(350);
}
async function fb(texto) {
  await req('POST', '/webhooks/meta', { object: 'page', entry: [{ id: 'pagina-x', messaging: [{ sender: { id: FB }, message: { text: texto } }] }] });
  await espera(350);
}
const conversa = async ext => (await banco.query('SELECT id, status, unidade FROM conversas WHERE externo_id = $1 ORDER BY id DESC LIMIT 1', [ext])).rows[0];
const ultimaDoRobo = async ext => (await banco.query(`SELECT texto FROM mensagens m JOIN conversas c ON c.id = m.conversa_id WHERE c.externo_id = $1 AND m.autor = 'Robô' ORDER BY m.id DESC LIMIT 1`, [ext])).rows[0].texto;
const cliente = async ext => (await banco.query('SELECT * FROM clientes WHERE externo_id = $1', [ext])).rows[0];

const servidor = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
  env: { ...process.env, PORT: String(PORTA), SESSION_SECRET: 'teste', WEBHOOK_VERIFY_TOKEN: 'verif', PACTO_SYNC_TOKEN: TOKEN,
    WHATSAPP_TOKEN: '', WHATSAPP_PHONE_ID: '', META_PAGE_TOKEN: '', META_APP_SECRET: '', WHATSAPP_APP_SECRET: '' },
  stdio: ['ignore', 'ignore', 'inherit']
});
(async () => {
  try {
    for (let i = 0; i < 40; i++) { try { if ((await fetch(BASE + '/health')).ok) break; } catch (e) { /* subindo */ } await espera(250); }
    ok(await entrar(process.env.ADMIN_EMAIL, process.env.ADMIN_SENHA), 'login do administrador');
    // Distribuição automática desligada para as conversas ficarem na fila durante o teste.
    const antes = await banco.query("SELECT valor FROM configuracoes WHERE chave = 'distribuicaoAutomatica'");
    await acao('salvarConfig', { distribuicaoAutomatica: false });

    // ---------- Robô pede e-mail (WhatsApp) ----------
    await wa(W1, 'Oi');
    await wa(W1, '1');            // unidade Lapa
    await wa(W1, '1');            // primeiro setor
    let c = await conversa(W1);
    ok(c.status === 'cadastro_email' && /e-mail/.test(await ultimaDoRobo(W1)), 'depois do setor, o robô pede o e-mail');
    await wa(W1, 'maria arroba gmail');
    ok((await conversa(W1)).status === 'cadastro_email' && /não parece válido/.test(await ultimaDoRobo(W1)), 'e-mail inválido: pede de novo');
    await wa(W1, '  ' + E1.toUpperCase() + ' ');
    c = await conversa(W1);
    ok(c.status === 'fila' && (await cliente(W1)).email === E1, 'e-mail válido é gravado (minúsculo) e o cliente vai para a fila');
    ok(/fila/.test(await ultimaDoRobo(W1)), 'avisa que está na fila');

    // ---------- Facebook: e-mail e telefone ----------
    await fb('Olá'); await fb('1'); await fb('1');
    ok((await conversa(FB)).status === 'cadastro_email', 'Facebook também pede o e-mail');
    await fb(E2);
    ok((await conversa(FB)).status === 'cadastro_telefone' && /telefone/.test(await ultimaDoRobo(FB)), 'quem vem do Facebook informa também o telefone');
    await fb('123');
    ok((await conversa(FB)).status === 'cadastro_telefone', 'telefone inválido: pede de novo');
    await fb('(21) 98888-7777');
    ok((await conversa(FB)).status === 'fila' && (await cliente(FB)).telefone === '5521988887777', 'telefone gravado com 55 e cliente na fila');

    // ---------- Quem não informa e-mail não fica travado ----------
    await wa(W3, 'Oi'); await wa(W3, '1'); await wa(W3, '1');
    await wa(W3, 'não tenho'); await wa(W3, 'nao'); await wa(W3, 'sei lá');
    c = await conversa(W3);
    const logW3 = (await banco.query(`SELECT 1 FROM mensagens WHERE conversa_id = $1 AND texto LIKE '%não informou um e-mail%'`, [c.id])).rowCount;
    ok(c.status === 'fila' && logW3 === 1, 'depois de 3 respostas inválidas segue para a fila e registra que não deu e-mail');

    // ---------- Quem já tem e-mail não é perguntado de novo ----------
    await banco.query("UPDATE conversas SET status = 'finalizada', finalizada_em = now() WHERE externo_id = $1", [W1]);
    await wa(W1, 'Oi de novo'); await wa(W1, '1'); await wa(W1, '1');
    ok((await conversa(W1)).status === 'fila', 'cliente que já deu o e-mail vai direto para a fila');

    // Mais dois clientes (Ilha) com e-mail, para nome e venda antiga
    for (const [w, e] of [[W4, E4], [W5, E5]]) { await wa(w, 'Oi'); await wa(w, '2'); await wa(w, '1'); await wa(w, e); }
    ok((await cliente(W4)).email === E4 && (await conversa(W4)).unidade === 'Ilha', 'clientes da Ilha com e-mail');

    // ---------- Rotas da tarefa diária ----------
    ok((await req('GET', '/api/integracao/pacto/pendentes')).status === 401, 'sem token: recusa');
    ok((await req('GET', '/api/integracao/pacto/pendentes', null, { authorization: 'Bearer errado-errado-errado' })).status === 401, 'token errado: recusa');
    const pend = await req('GET', '/api/integracao/pacto/pendentes?dias=30', null, auth);
    const emailsPend = (pend.j.pendentes || []).map(x => x.email);
    ok(pend.status === 200 && [E1, E2, E4, E5].every(e => emailsPend.includes(e)), 'lista os e-mails pendentes de conferência');
    const p1 = pend.j.pendentes.find(x => x.email === E1);
    ok(p1 && p1.primeiroContato && p1.unidade === 'Lapa', 'cada pendente vem com a data do primeiro contato e a unidade');

    const envio = {
      alunos: [
        { email: E1.toUpperCase(), matricula: '0099' + sufixo, nome: 'Maria Teste', unidade: 'ACM LAPA', cadastro: hojeBR() },
        { email: E4, matricula: '', nome: 'José Conceição da Silva', unidade: 'ACM ILHA', cadastro: '01/02/2020' },
        { email: E5, matricula: '77' + sufixo, nome: 'Antigo Aluno', unidade: 'ACM ILHA', cadastro: '01/02/2019' }
      ],
      naoEncontrados: [E2],
      vendas: [
        { unidade: 'ACM LAPA', contrato: 'T' + sufixo + '1', matricula: '99' + sufixo, nome: 'MARIA OUTRA PESSOA', plano: 'START 12 MESES', tipo: 'Matrícula', data: hojeBR(), valor: 199.9 },
        { unidade: 'ACM ILHA', contrato: 'T' + sufixo + '2', matricula: '555', nome: 'JOSE CONCEICAO DA SILVA', plano: 'NATAÇÃO', tipo: 'Matrícula', data: hojeBR() },
        { unidade: 'ACM ILHA', contrato: 'T' + sufixo + '3', matricula: '77' + sufixo, nome: 'ANTIGO ALUNO', plano: 'MUSCULAÇÃO', tipo: 'Renovação', data: diasAtrasBR(15) },
        { unidade: 'ACM ILHA', data: 'ontem' }
      ]
    };
    const r1 = await req('POST', '/api/integracao/pacto', envio, auth);
    ok(r1.status === 200 && r1.j.alunos === 3 && r1.j.naoEncontrados === 1 && r1.j.vendas === 3 && r1.j.ignorados === 1, 'recebe alunos, não encontrados e vendas (ignora linha sem data)');
    const r2 = await req('POST', '/api/integracao/pacto', { vendas: envio.vendas }, auth);
    ok(r2.status === 200 && r2.j.vendas === 0, 'reenviar as mesmas vendas não duplica');
    const c1 = await cliente(W1);
    ok(c1.pacto_status === 'encontrado' && c1.pacto_matricula === '0099' + sufixo && c1.pacto_nome === 'MARIA TESTE', 'cliente encontrado pelo e-mail guarda matrícula e nome do Pacto');

    // ---------- Funil ----------
    const f = (await acao('funilPacto', { dias: 30 })).j.dados;
    const linha = e => f.lista.find(x => x.email === e) || {};
    ok(linha(E4).situacao === 'fechou' && linha(E4).plano === 'NATAÇÃO' && linha(E4).dias === 0, 'fechou pelo nome do Pacto (sem acento) com venda depois do contato');
    ok(linha(E1).situacao !== 'fechou', 'venda de outra pessoa (matrícula e nome diferentes) não conta');
    ok(linha(E2).situacao === 'nao_encontrado', 'e-mail que não está no Pacto aparece como não encontrado');
    ok(linha(E5).situacao === 'aluno_sem_compra', 'venda de antes do contato não conta como fechamento');
    ok(f.contatos >= 5 && f.comEmail >= 4 && f.semEmail >= 1 && f.fecharam >= 1 && f.naoFecharam >= 3, 'funil conta contatos, com e-mail, sem e-mail, fecharam e não fecharam');
    ok(f.integracaoLigada && f.ultimaSincronizacao, 'mostra a última atualização vinda do Pacto');
    ok(linha(E4).contatoEm && linha(E4).compraEm, 'mostra quando entrou em contato e quando fechou a compra');

    // venda por matrícula igual
    await req('POST', '/api/integracao/pacto', { vendas: [{ unidade: 'ACM LAPA', contrato: 'T' + sufixo + '4', matricula: '0099' + sufixo, nome: 'Outra Grafia', plano: 'HIDRO', tipo: 'Matrícula', data: hojeBR() }] }, auth);
    const f2 = (await acao('funilPacto', { dias: 30 })).j.dados;
    ok((f2.lista.find(x => x.email === E1) || {}).situacao === 'fechou', 'fechou pela matrícula do Pacto');
    const pend2 = (await req('GET', '/api/integracao/pacto/pendentes?dias=30', null, auth)).j.pendentes.map(x => x.email);
    ok(!pend2.includes(E1) && !pend2.includes(E4) && pend2.includes(E5), 'quem já fechou sai da lista de pendentes');

    // ---------- Permissões ----------
    const senha = 'Senha12345';
    await acao('salvarAtendente', { nome: 'Sup Ilha Funil', email: 'sup.funil' + sufixo + '@acm.test', perfil: 'supervisor', departamentos: 'ilha-financeiro', ativo: true, senha });
    await acao('salvarAtendente', { nome: 'At Funil', email: 'at.funil' + sufixo + '@acm.test', perfil: 'atendente', departamentos: 'lapa-financeiro', ativo: true, senha });
    await entrar('sup.funil' + sufixo + '@acm.test', senha);
    const fs = await acao('funilPacto', { dias: 30 });
    ok(fs.status === 200 && fs.j.dados.lista.some(x => x.email === E4) && !fs.j.dados.lista.some(x => x.email === E1), 'supervisor da Ilha vê só os clientes da Ilha');
    await entrar('at.funil' + sufixo + '@acm.test', senha);
    ok((await acao('funilPacto', { dias: 30 })).status === 403, 'atendente não vê o funil (tem e-mails de clientes)');
    await entrar(process.env.ADMIN_EMAIL, process.env.ADMIN_SENHA);
    await acao('salvarConfig', { distribuicaoAutomatica: antes.rows.length ? antes.rows[0].valor !== false : true });
  } catch (e) { console.error(e); falhas++; }

  try {
    const exts = [W1, W3, W4, W5, FB];
    await banco.query('DELETE FROM conversas WHERE externo_id = ANY($1)', [exts]);
    await banco.query('DELETE FROM clientes WHERE externo_id = ANY($1)', [exts]);
    await banco.query("DELETE FROM pacto_vendas WHERE contrato LIKE $1", ['T' + sufixo + '%']);
  } catch (e) { console.error('[limpeza]', e.message); }
  servidor.kill(); await banco.end();
  console.log(falhas ? `\n${falhas} falha(s)` : '\nTodos os testes do Pacto e do funil passaram.');
  process.exit(falhas ? 1 : 0);
})();
