// Conexão com o PostgreSQL e criação automática das tabelas.
const { Pool } = require('pg');
const { hashSenha } = require('./auth');

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('ERRO: variável DATABASE_URL não definida. No Railway, use ${{Postgres.DATABASE_URL}}.');
  process.exit(1);
}

// Rede interna do Railway (*.railway.internal) não usa SSL; conexões públicas usam.
const ssl = /railway\.internal|localhost|127\.0\.0\.1/.test(url) || process.env.PGSSL === 'off'
  ? false : { rejectUnauthorized: false };

const pool = new Pool({ connectionString: url, ssl, max: 10 });

const q = (texto, params) => pool.query(texto, params);
const um = async (texto, params) => (await pool.query(texto, params)).rows[0] || null;
const varios = async (texto, params) => (await pool.query(texto, params)).rows;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS atendentes (
  id SERIAL PRIMARY KEY,
  nome TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  senha_hash TEXT,
  perfil TEXT NOT NULL DEFAULT 'atendente',
  departamentos TEXT[] NOT NULL DEFAULT '{}',
  unidades TEXT[] NOT NULL DEFAULT '{}',
  online BOOLEAN NOT NULL DEFAULT false,
  ativo BOOLEAN NOT NULL DEFAULT true,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS departamentos (
  id SERIAL PRIMARY KEY,
  chave TEXT NOT NULL UNIQUE,
  nome TEXT NOT NULL,
  ordem INT NOT NULL DEFAULT 1,
  ativo BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS clientes (
  id SERIAL PRIMARY KEY,
  canal TEXT NOT NULL,
  externo_id TEXT NOT NULL,
  nome TEXT,
  telefone TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (canal, externo_id)
);
CREATE TABLE IF NOT EXISTS conversas (
  id SERIAL PRIMARY KEY,
  cliente_id INT REFERENCES clientes(id) ON DELETE CASCADE,
  cliente_nome TEXT,
  canal TEXT NOT NULL,
  externo_id TEXT NOT NULL,
  status TEXT NOT NULL,
  unidade TEXT,
  departamento TEXT,
  atendente_id INT REFERENCES atendentes(id) ON DELETE SET NULL,
  atendente_nome TEXT,
  iniciada_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizada_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  finalizada_em TIMESTAMPTZ,
  nota INT,
  nao_lidas INT NOT NULL DEFAULT 0,
  ultima_mensagem TEXT,
  historico TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS conversas_status_idx ON conversas (status, atualizada_em DESC);
CREATE INDEX IF NOT EXISTS conversas_cliente_idx ON conversas (cliente_id);
CREATE TABLE IF NOT EXISTS anexos (
  id SERIAL PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  nome TEXT NOT NULL,
  mime TEXT NOT NULL,
  tipo TEXT NOT NULL,
  tamanho INT NOT NULL,
  dados BYTEA NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mensagens (
  id SERIAL PRIMARY KEY,
  conversa_id INT NOT NULL REFERENCES conversas(id) ON DELETE CASCADE,
  direcao TEXT NOT NULL,
  autor TEXT,
  texto TEXT NOT NULL DEFAULT '',
  anexo_url TEXT,
  anexo_tipo TEXT,
  anexo_nome TEXT,
  data TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mensagens_conversa_idx ON mensagens (conversa_id, id);
CREATE TABLE IF NOT EXISTS respostas (
  id SERIAL PRIMARY KEY,
  atalho TEXT NOT NULL,
  texto TEXT NOT NULL,
  departamento TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS configuracoes (
  chave TEXT PRIMARY KEY,
  valor JSONB NOT NULL
);
ALTER TABLE departamentos ADD COLUMN IF NOT EXISTS unidade TEXT NOT NULL DEFAULT '';
ALTER TABLE conversas ADD COLUMN IF NOT EXISTS fila_desde TIMESTAMPTZ;
UPDATE conversas SET fila_desde = atualizada_em WHERE status = 'fila' AND fila_desde IS NULL;
-- Chat do Site foi desativado: encerra conversas abertas desse canal (não há mais como respondê-las).
UPDATE conversas SET status = 'finalizada', finalizada_em = coalesce(finalizada_em, now()) WHERE canal = 'site' AND status <> 'finalizada';
-- Foto de perfil (imagem pequena em data URL, redimensionada no navegador).
ALTER TABLE atendentes ADD COLUMN IF NOT EXISTS foto TEXT NOT NULL DEFAULT '';
-- Conexões: cada perfil da ACM (Página do Facebook + Instagram vinculado) com o seu token.
CREATE TABLE IF NOT EXISTS conexoes (
  id SERIAL PRIMARY KEY,
  perfil TEXT NOT NULL UNIQUE,
  page_id TEXT NOT NULL DEFAULT '',
  instagram_id TEXT NOT NULL DEFAULT '',
  token TEXT NOT NULL DEFAULT '',
  unidade TEXT NOT NULL DEFAULT '',
  ativo BOOLEAN NOT NULL DEFAULT true,
  status TEXT NOT NULL DEFAULT 'pendente',
  detalhe TEXT NOT NULL DEFAULT '',
  verificado_em TIMESTAMPTZ
);
ALTER TABLE conversas ADD COLUMN IF NOT EXISTS conexao_id INT;
ALTER TABLE conversas ADD COLUMN IF NOT EXISTS conexao TEXT NOT NULL DEFAULT '';
-- Vários números de WhatsApp: canal 'whatsapp' com o Phone Number ID de cada número.
ALTER TABLE conexoes ADD COLUMN IF NOT EXISTS canal TEXT NOT NULL DEFAULT 'meta';
ALTER TABLE conexoes ADD COLUMN IF NOT EXISTS phone_id TEXT NOT NULL DEFAULT '';
-- Telas trazidas do ACM Atende: etiquetas e observações internas nas conversas e cadastro do cliente.
-- Só acrescenta tabelas e colunas: nada do que já existe muda.
CREATE TABLE IF NOT EXISTS etiquetas (
  id SERIAL PRIMARY KEY,
  nome TEXT NOT NULL,
  cor TEXT NOT NULL DEFAULT '#25D366'
);
ALTER TABLE conversas ADD COLUMN IF NOT EXISTS etiquetas INT[] NOT NULL DEFAULT '{}';
ALTER TABLE conversas ADD COLUMN IF NOT EXISTS observacoes TEXT NOT NULL DEFAULT '';
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS email TEXT NOT NULL DEFAULT '';
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS categoria TEXT NOT NULL DEFAULT '';
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS observacoes TEXT NOT NULL DEFAULT '';
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS consentimento_lgpd BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE departamentos ADD COLUMN IF NOT EXISTS descricao TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS conversas_iniciada_idx ON conversas (iniciada_em);
-- Biblioteca de modelos do WhatsApp (mensagens aprovadas pela Meta, para falar com o cliente depois de 24 horas).
ALTER TABLE conexoes ADD COLUMN IF NOT EXISTS waba_id TEXT NOT NULL DEFAULT '';
-- Coexistência: o número segue no app WhatsApp Business do celular e também chega no painel.
ALTER TABLE conexoes ADD COLUMN IF NOT EXISTS coexistencia BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE conexoes ADD COLUMN IF NOT EXISTS sincronizado_em TIMESTAMPTZ;
-- ID da mensagem no WhatsApp (wamid): evita gravar duas vezes o eco do celular e o histórico.
ALTER TABLE mensagens ADD COLUMN IF NOT EXISTS wamid TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS mensagens_wamid_idx ON mensagens (wamid) WHERE wamid IS NOT NULL;
ALTER TABLE conversas ADD COLUMN IF NOT EXISTS origem TEXT NOT NULL DEFAULT '';
-- Cadastro na abordagem (e-mail/telefone) e conferência no Pacto.
ALTER TABLE conversas ADD COLUMN IF NOT EXISTS tentativas_cadastro INT NOT NULL DEFAULT 0;
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS pacto_status TEXT NOT NULL DEFAULT '';
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS pacto_matricula TEXT NOT NULL DEFAULT '';
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS pacto_nome TEXT NOT NULL DEFAULT '';
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS pacto_unidade TEXT NOT NULL DEFAULT '';
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS pacto_cadastro DATE;
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS pacto_verificado_em TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS clientes_email_idx ON clientes (lower(email)) WHERE email <> '';
CREATE TABLE IF NOT EXISTS pacto_vendas (
  id SERIAL PRIMARY KEY,
  unidade TEXT NOT NULL DEFAULT '',
  contrato TEXT NOT NULL DEFAULT '',
  matricula TEXT NOT NULL DEFAULT '',
  nome TEXT NOT NULL DEFAULT '',
  plano TEXT NOT NULL DEFAULT '',
  tipo TEXT NOT NULL DEFAULT '',
  data DATE NOT NULL,
  valor NUMERIC(12,2),
  recebido_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (unidade, contrato, matricula, plano, data)
);
CREATE INDEX IF NOT EXISTS pacto_vendas_matricula_idx ON pacto_vendas (matricula);
CREATE TABLE IF NOT EXISTS modelos (
  id SERIAL PRIMARY KEY,
  conexao_id INT NOT NULL,
  nome TEXT NOT NULL,
  idioma TEXT NOT NULL DEFAULT 'pt_BR',
  categoria TEXT NOT NULL DEFAULT 'UTILITY',
  assunto TEXT NOT NULL DEFAULT '',
  corpo TEXT NOT NULL DEFAULT '',
  rodape TEXT NOT NULL DEFAULT '',
  exemplos TEXT[] NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'RASCUNHO',
  meta_id TEXT NOT NULL DEFAULT '',
  motivo TEXT NOT NULL DEFAULT '',
  criado_por TEXT NOT NULL DEFAULT '',
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (conexao_id, nome, idioma)
);
`;

const DEPS_PADRAO = [['secretaria', 'Secretaria'], ['financeiro', 'Financeiro'], ['esportes', 'Esportes'], ['eventos', 'Eventos']];
const slug = t => String(t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

async function unidadesConfiguradas() {
  const r = await um("SELECT valor FROM configuracoes WHERE chave = 'unidades'");
  return (r && Array.isArray(r.valor) && r.valor.length) ? r.valor : ['Lapa', 'Ilha'];
}

// Versões antigas tinham departamentos sem unidade. Cada um vira um departamento por unidade
// (ex.: "financeiro" -> "lapa-financeiro" e "ilha-financeiro"), levando junto atendentes,
// respostas rápidas e conversas.
async function separarDepartamentosPorUnidade() {
  const antigos = await varios("SELECT id, chave, nome, ordem, ativo FROM departamentos WHERE unidade = ''");
  if (!antigos.length) return;
  const unidades = await unidadesConfiguradas();
  const mapa = {}; // chave antiga -> [chaves novas]
  for (const d of antigos) {
    mapa[d.chave] = [];
    for (let i = 0; i < unidades.length; i++) {
      const nova = slug(unidades[i]) + '-' + d.chave;
      mapa[d.chave].push(nova);
      if (i === 0) await q('UPDATE departamentos SET chave = $2, unidade = $3 WHERE id = $1', [d.id, nova, unidades[i]]);
      else await q('INSERT INTO departamentos (chave, nome, ordem, ativo, unidade) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (chave) DO NOTHING', [nova, d.nome, d.ordem, d.ativo, unidades[i]]);
    }
  }
  for (const a of await varios('SELECT id, departamentos FROM atendentes')) {
    const novas = [].concat(...a.departamentos.map(k => mapa[k] || [k]));
    await q('UPDATE atendentes SET departamentos = $2 WHERE id = $1', [a.id, [...new Set(novas)]]);
  }
  await q(`UPDATE atendentes a SET unidades = coalesce((SELECT array_agg(DISTINCT d.unidade) FROM departamentos d
           WHERE d.chave = ANY(a.departamentos)), '{}')`);
  for (const r of await varios("SELECT id, atalho, texto, departamento FROM respostas WHERE departamento <> ''")) {
    const novas = mapa[r.departamento]; if (!novas) continue;
    await q('UPDATE respostas SET departamento = $2 WHERE id = $1', [r.id, novas[0]]);
    for (const k of novas.slice(1)) await q('INSERT INTO respostas (atalho, texto, departamento) VALUES ($1,$2,$3)', [r.atalho, r.texto, k]);
  }
  for (const [antiga] of Object.entries(mapa)) {
    for (const u of unidades) {
      await q('UPDATE conversas SET departamento = $3 WHERE departamento = $1 AND unidade = $2', [antiga, u, slug(u) + '-' + antiga]);
    }
    await q('UPDATE conversas SET departamento = $2 WHERE departamento = $1', [antiga, mapa[antiga][0]]);
  }
  console.log('Departamentos separados por unidade:', unidades.join(', '));
}

async function migrar() {
  await q(SCHEMA);
  const deps = await um('SELECT count(*)::int AS n FROM departamentos');
  if (deps.n === 0) {
    for (const u of await unidadesConfiguradas()) {
      for (const [chave, nome] of DEPS_PADRAO) {
        await q('INSERT INTO departamentos (chave, nome, unidade) VALUES ($1,$2,$3)', [slug(u) + '-' + chave, nome, u]);
      }
    }
  }
  await separarDepartamentosPorUnidade();
  // Perfis da ACM nas redes sociais (IDs e token são preenchidos depois, em Conexões).
  const cx = await um('SELECT count(*)::int AS n FROM conexoes');
  if (cx.n === 0) {
    await q(`INSERT INTO conexoes (perfil, unidade) VALUES ('@acmrio',''), ('@acmriolapa','Lapa'), ('@acmrioilha','Ilha'), ('@acmrio.araras','')`);
  }
  // O número que já estava nas variáveis do Railway vira a primeira conexão de WhatsApp
  // (sem token próprio: continua usando WHATSAPP_TOKEN).
  const phoneEnv = String(process.env.WHATSAPP_PHONE_ID || '').trim();
  if (phoneEnv && !(await um("SELECT 1 FROM conexoes WHERE canal = 'whatsapp' AND phone_id = $1", [phoneEnv]))) {
    const nome = (await um("SELECT 1 FROM conexoes WHERE perfil = 'WhatsApp principal'")) ? 'WhatsApp ' + phoneEnv.slice(-4) : 'WhatsApp principal';
    const cx = await um("INSERT INTO conexoes (perfil, canal, phone_id) VALUES ($1, 'whatsapp', $2) RETURNING id, perfil", [nome, phoneEnv]);
    await q("UPDATE conversas SET conexao_id = $1, conexao = $2 WHERE canal = 'whatsapp' AND conexao_id IS NULL AND status <> 'finalizada'", [cx.id, cx.perfil]);
    console.log('Conexão de WhatsApp criada a partir das variáveis:', nome);
  }
  const resp = await um('SELECT count(*)::int AS n FROM respostas');
  if (resp.n === 0) {
    await q(`INSERT INTO respostas (atalho, texto, departamento) VALUES
      ('ola','Olá, {cliente}! Em que posso ajudar?',''),
      ('horario','Funcionamos de segunda a sexta, das 6h às 22h, e aos sábados das 8h às 14h.',''),
      ('boleto','Vou gerar a segunda via do seu boleto e envio aqui em instantes.',''),
      ('matricula','Para a matrícula precisamos de documento com foto, CPF e comprovante de residência.','')`);
  }
  // Primeiro administrador (definido pelas variáveis ADMIN_EMAIL e ADMIN_SENHA).
  const admins = await um("SELECT count(*)::int AS n FROM atendentes WHERE perfil='admin'");
  if (admins.n === 0) {
    const email = (process.env.ADMIN_EMAIL || '').toLowerCase().trim();
    const senha = process.env.ADMIN_SENHA || '';
    if (email && senha) {
      await q(`INSERT INTO atendentes (nome, email, senha_hash, perfil, departamentos, unidades, ativo)
               VALUES ($1,$2,$3,'admin',(SELECT coalesce(array_agg(chave), '{}') FROM departamentos),
                       (SELECT coalesce(array_agg(DISTINCT unidade), '{}') FROM departamentos),true)
               ON CONFLICT (email) DO UPDATE SET perfil='admin', senha_hash=EXCLUDED.senha_hash, ativo=true`,
        [process.env.ADMIN_NOME || 'Administrador', email, hashSenha(senha)]);
      console.log('Administrador inicial criado:', email);
    } else {
      console.warn('AVISO: nenhum administrador cadastrado. Defina ADMIN_EMAIL e ADMIN_SENHA e reinicie.');
    }
  }
}

module.exports = { pool, q, um, varios, migrar, slug };
