/* =========================================================
   Cartões & Rateio — Aplicação PWA integrada ao Firebase
   - Firebase Auth (Google + E-mail/Senha)
   - Cloud Firestore em tempo real (onSnapshot + cache offline)
   - Fallback automático para Modo Local (localStorage)
   - Valores monetários em CENTAVOS (inteiros) para soma exata
   ========================================================= */

import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  initializeFirestore,
  getFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  doc,
  getDoc,
  setDoc,
  onSnapshot,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

import {
  firebaseConfig,
  ALLOWED_EMAILS,
  isFirebaseConfigured
} from './firebase-config.js';

const STORAGE_KEY = 'cartoes_rateio_pwa_v1';
const THEME_KEY = 'cartoes_rateio_theme_v1';
const CLIENT_ID = `cli_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

const MONTHS_SHORT = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
const MONTHS_FULL = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

// ---------- Helpers de Data & Moeda ----------
function getTodayISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getCurrentComp() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function addMonths(comp, delta) {
  const [y, m] = comp.split('-').map(Number);
  const date = new Date(y, (m - 1) + delta, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function formatCompShort(comp) {
  if (!comp) return '';
  const [y, m] = comp.split('-').map(Number);
  return `${MONTHS_SHORT[m - 1]}/${y}`;
}

function formatCompFull(comp) {
  if (!comp) return '';
  const [y, m] = comp.split('-').map(Number);
  return `${MONTHS_FULL[m - 1]}/${y}`;
}

function formatDateBR(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

function formatMoney(cents) {
  const value = (cents || 0) / 100;
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatMoneyPlain(cents) {
  return ((cents || 0) / 100).toFixed(2).replace('.', ',');
}

function parseMoneyToCents(str) {
  if (typeof str === 'number') return Math.round(str * 100);
  if (!str) return 0;
  const cleaned = String(str).trim().replace(/[R$\s]/g, '');
  if (!cleaned) return 0;
  let normalized = cleaned;
  if (cleaned.includes(',')) {
    normalized = cleaned.replace(/\./g, '').replace(',', '.');
  }
  const num = Number(normalized);
  if (Number.isNaN(num)) return 0;
  return Math.round(num * 100);
}

function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function splitEquallyCents(totalCents, count) {
  if (count <= 0) return [];
  const sign = totalCents < 0 ? -1 : 1;
  const abs = Math.abs(totalCents);
  const base = Math.floor(abs / count);
  const remainder = abs % count;
  const parts = [];
  for (let i = 0; i < count; i++) {
    parts.push(sign * (base + (i < remainder ? 1 : 0)));
  }
  return parts;
}

function suggestCompetence(dateISO, closingDay) {
  if (!dateISO) return getCurrentComp();
  const [y, m, d] = dateISO.split('-').map(Number);
  const baseComp = `${y}-${String(m).padStart(2, '0')}`;
  if (d >= (closingDay || 1)) {
    return addMonths(baseComp, 1);
  }
  return baseComp;
}

// Remove qualquer campo undefined antes de gravar no Firestore
function sanitizeStateForCloud(rawState) {
  return JSON.parse(JSON.stringify({
    cards: Array.isArray(rawState.cards) ? rawState.cards : [],
    people: Array.isArray(rawState.people) ? rawState.people : [],
    purchases: Array.isArray(rawState.purchases) ? rawState.purchases : [],
    entries: Array.isArray(rawState.entries) ? rawState.entries : [],
    recurrences: Array.isArray(rawState.recurrences) ? rawState.recurrences : [],
    payments: Array.isArray(rawState.payments) ? rawState.payments : []
  }));
}

// ---------- Dados de Exemplo Iniciais ----------
function buildDemoState() {
  const current = getCurrentComp();
  const prev1 = addMonths(current, -1);
  const prev2 = addMonths(current, -2);

  const cards = [
    { id: 'c_elite', nome: 'ELITE', tipo: 'proprio', dia_fechamento: 9, dia_vencimento: 16, cor: '#4f46e5' },
    { id: 'c_bradesco', nome: 'BRADESCO', tipo: 'proprio', dia_fechamento: 8, dia_vencimento: 15, cor: '#dc2626' },
    { id: 'c_neon', nome: 'NEON', tipo: 'proprio', dia_fechamento: 14, dia_vencimento: 21, cor: '#0284c7' },
    { id: 'c_will', nome: 'Will', tipo: 'proprio', dia_fechamento: 13, dia_vencimento: 20, cor: '#ca8a04' },
    { id: 'c_igor', nome: 'Cartão Igor', tipo: 'terceiro', dia_fechamento: 1, dia_vencimento: 7, cor: '#7c3aed' }
  ];

  const people = [
    { id: 'p_eu', nome: 'Eu', eh_titular: true, whatsapp: '' },
    { id: 'p_jacq', nome: 'Jacqueline', eh_titular: false, whatsapp: '' },
    { id: 'p_neto', nome: 'Neto', eh_titular: false, whatsapp: '' },
    { id: 'p_igor', nome: 'Igor', eh_titular: false, whatsapp: '' },
    { id: 'p_matt', nome: 'Matt', eh_titular: false, whatsapp: '' },
    { id: 'p_felipe', nome: 'Felipe', eh_titular: false, whatsapp: '' },
    { id: 'p_adriana', nome: 'Adriana', eh_titular: false, whatsapp: '' },
    { id: 'p_veridiana', nome: 'Veridiana', eh_titular: false, whatsapp: '' },
    { id: 'p_julia', nome: 'Julia', eh_titular: false, whatsapp: '' },
    { id: 'p_renata', nome: 'Renata', eh_titular: false, whatsapp: '' },
    { id: 'p_brenda', nome: 'Brenda', eh_titular: false, whatsapp: '' },
    { id: 'p_vanessa', nome: 'Vanessa', eh_titular: false, whatsapp: '' },
    { id: 'p_thiago', nome: 'Thiago', eh_titular: false, whatsapp: '' }
  ];

  const demo = {
    cards,
    people,
    purchases: [],
    entries: [],
    recurrences: [
      {
        id: 'rec_internet',
        descricao: 'Internet Residencial',
        cartao_id: 'c_elite',
        dia: 15,
        inicio_comp: prev2,
        ativa: true,
        shares: [
          { pessoa_id: 'p_eu', valor_centavos: 4600 },
          { pessoa_id: 'p_jacq', valor_centavos: 5000 },
          { pessoa_id: 'p_neto', valor_centavos: 5000 }
        ]
      },
      {
        id: 'rec_cinemark',
        descricao: 'Cinemark Club',
        cartao_id: 'c_elite',
        dia: 16,
        inicio_comp: prev2,
        ativa: true,
        shares: [
          { pessoa_id: 'p_eu', valor_centavos: 3890 }
        ]
      },
      {
        id: 'rec_assinaturas',
        descricao: 'Assinaturas (Streaming / Spotify)',
        cartao_id: 'c_neon',
        dia: 21,
        inicio_comp: prev2,
        ativa: true,
        shares: [
          { pessoa_id: 'p_jacq', valor_centavos: 1700 },
          { pessoa_id: 'p_neto', valor_centavos: 4032 },
          { pessoa_id: 'p_igor', valor_centavos: 600 },
          { pessoa_id: 'p_felipe', valor_centavos: 3332 },
          { pessoa_id: 'p_matt', valor_centavos: 4332 },
          { pessoa_id: 'p_veridiana', valor_centavos: 4000 },
          { pessoa_id: 'p_renata', valor_centavos: 4975 },
          { pessoa_id: 'p_brenda', valor_centavos: 2000 },
          { pessoa_id: 'p_vanessa', valor_centavos: 6000 },
          { pessoa_id: 'p_thiago', valor_centavos: 4000 }
        ]
      }
    ],
    payments: [
      {
        id: 'pay_demo_1',
        pessoa_id: 'p_jacq',
        competencia: current,
        data: getTodayISO(),
        valor_centavos: 20000,
        observacao: 'Antecipação via Pix'
      }
    ]
  };

  const addSample = (opts) => createPurchaseInState(demo, opts);

  addSample({
    cartao_id: 'c_elite',
    descricao: 'Celular',
    categoria: 'Compras',
    data_compra: `${prev2}-05`,
    primeira_comp: prev2,
    valor_total: 361740,
    total_parcelas: 15,
    tipo: 'compra',
    shares: [{ pessoa_id: 'p_eu', valor_total: 361740 }]
  });

  addSample({
    cartao_id: 'c_elite',
    descricao: 'Óculos',
    categoria: 'Farmácia',
    data_compra: `${prev1}-12`,
    primeira_comp: prev1,
    valor_total: 50010,
    total_parcelas: 6,
    tipo: 'compra',
    shares: [{ pessoa_id: 'p_jacq', valor_total: 50010 }]
  });

  addSample({
    cartao_id: 'c_elite',
    descricao: 'Atakarejo (Feira da Casa)',
    categoria: 'Mercado',
    data_compra: `${current}-03`,
    primeira_comp: current,
    valor_total: 34904,
    total_parcelas: 1,
    tipo: 'compra',
    shares: [
      { pessoa_id: 'p_eu', valor_total: 11635 },
      { pessoa_id: 'p_jacq', valor_total: 11635 },
      { pessoa_id: 'p_neto', valor_total: 11634 }
    ]
  });

  addSample({
    cartao_id: 'c_bradesco',
    descricao: 'Cinema + Pipoca',
    categoria: 'Lazer',
    data_compra: `${current}-04`,
    primeira_comp: current,
    valor_total: 9932,
    total_parcelas: 1,
    tipo: 'compra',
    shares: [
      { pessoa_id: 'p_eu', valor_total: 3311 },
      { pessoa_id: 'p_igor', valor_total: 3311 },
      { pessoa_id: 'p_matt', valor_total: 3310 }
    ]
  });

  addSample({
    cartao_id: 'c_bradesco',
    descricao: 'Móveis Simonetti',
    categoria: 'Casa',
    data_compra: `${prev2}-02`,
    primeira_comp: prev2,
    valor_total: 46900,
    total_parcelas: 10,
    tipo: 'compra',
    shares: [{ pessoa_id: 'p_eu', valor_total: 46900 }]
  });

  addSample({
    cartao_id: 'c_bradesco',
    descricao: 'Gás de Cozinha',
    categoria: 'Casa',
    data_compra: `${current}-02`,
    primeira_comp: current,
    valor_total: 11220,
    total_parcelas: 1,
    tipo: 'compra',
    shares: [
      { pessoa_id: 'p_jacq', valor_total: 5610 },
      { pessoa_id: 'p_neto', valor_total: 5610 }
    ]
  });

  addSample({
    cartao_id: 'c_neon',
    descricao: 'Ração dos Gatos',
    categoria: 'Pets',
    data_compra: `${current}-05`,
    primeira_comp: current,
    valor_total: 15000,
    total_parcelas: 1,
    tipo: 'compra',
    shares: [
      { pessoa_id: 'p_eu', valor_total: 6000 },
      { pessoa_id: 'p_neto', valor_total: 6000 },
      { pessoa_id: 'p_jacq', valor_total: 3000 }
    ]
  });

  addSample({
    cartao_id: 'c_elite',
    descricao: 'Celular Adriana',
    categoria: 'Compras',
    data_compra: `${prev1}-04`,
    primeira_comp: prev1,
    valor_total: 120000,
    total_parcelas: 12,
    tipo: 'compra',
    shares: [{ pessoa_id: 'p_adriana', valor_total: 120000 }]
  });

  addSample({
    cartao_id: 'c_igor',
    descricao: 'Livros Faculdade',
    categoria: 'Compras',
    data_compra: `${prev1}-06`,
    primeira_comp: prev1,
    valor_total: 55972,
    total_parcelas: 4,
    tipo: 'compra',
    shares: [{ pessoa_id: 'p_eu', valor_total: 55972 }]
  });

  return demo;
}

function createPurchaseInState(targetState, opts) {
  const purchaseId = uid('pur');
  const sign = opts.tipo === 'estorno' ? -1 : 1;
  const totalParcelas = Math.max(1, Math.min(36, Number(opts.total_parcelas) || 1));

  targetState.purchases.push({
    id: purchaseId,
    cartao_id: opts.cartao_id,
    descricao: opts.descricao.trim(),
    categoria: opts.categoria || 'Outros',
    data_compra: opts.data_compra,
    primeira_comp: opts.primeira_comp,
    valor_total: sign * Math.abs(opts.valor_total),
    total_parcelas: totalParcelas,
    tipo: opts.tipo || 'compra'
  });

  opts.shares.forEach((share) => {
    const shareSignedTotal = sign * Math.abs(share.valor_total);
    const installmentValues = splitEquallyCents(shareSignedTotal, totalParcelas);
    for (let i = 0; i < totalParcelas; i++) {
      targetState.entries.push({
        id: uid('ent'),
        compra_id: purchaseId,
        cartao_id: opts.cartao_id,
        pessoa_id: share.pessoa_id,
        descricao: opts.descricao.trim(),
        categoria: opts.categoria || 'Outros',
        tipo: opts.tipo || 'compra',
        data_compra: opts.data_compra,
        competencia: addMonths(opts.primeira_comp, i),
        parcela_atual: i + 1,
        total_parcelas: totalParcelas,
        valor_centavos: installmentValues[i],
        rateio_total_pessoas: opts.shares.length
      });
    }
  });
}

// ---------- Estado Global + Camada Firebase ----------
let state = loadLocalState();
let currentComp = getCurrentComp();
let activeTab = 'dashboard';
let selectedCardId = null;
let peopleStatusFilter = 'all';
let activePersonModalId = null;

// Modal de Novo Lançamento
let launchSelectedCardId = null;
let launchSelectedPeopleIds = [];
let launchSplitMode = 'equal';
let launchCustomValues = {};

// Firebase Runtime
let firebaseApp = null;
let auth = null;
let db = null;
let currentUser = null;
let unsubscribeSnapshot = null;
let useLocalMode = false;
let isRegisterMode = false;
let cloudSaveChain = Promise.resolve();

function loadLocalState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.cards) && Array.isArray(parsed.people)) {
        return parsed;
      }
    }
  } catch (err) {
    console.warn('Falha ao ler localStorage:', err);
  }
  const demo = buildDemoState();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(demo));
  return demo;
}

function hasSavedLocalState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    return Boolean(parsed && Array.isArray(parsed.cards) && Array.isArray(parsed.people));
  } catch {
    return false;
  }
}

function setSyncStatus(kind, label) {
  const badge = document.getElementById('syncBadge');
  if (!badge) return;
  badge.className = `sync-badge sync-${kind}`;
  badge.textContent = label;
}

function getUserDocRef(userId) {
  return doc(db, 'users', userId, 'appData', 'main');
}

function saveState(nextState = state) {
  const clean = sanitizeStateForCloud(nextState);
  state = clean;
  // Mantém cópia local imediata como backup/cache
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
  } catch (err) {
    console.warn('Aviso localStorage:', err);
  }

  // Se estiver autenticado no Firebase, grava em nuvem enfileirado (evita race condition)
  if (db && currentUser && !useLocalMode) {
    setSyncStatus('saving', '⏳ Salvando...');
    const payload = {
      ...clean,
      lastClient: CLIENT_ID,
      updatedAt: serverTimestamp()
    };
    const docRef = getUserDocRef(currentUser.uid);

    cloudSaveChain = cloudSaveChain
      .then(() => setDoc(docRef, payload))
      .then(() => {
        setSyncStatus('online', navigator.onLine ? '☁️ Sincronizado' : '📴 Cache offline');
      })
      .catch((err) => {
        console.error('Erro ao salvar no Firestore:', err);
        setSyncStatus('error', '⚠️ Erro ao sincronizar');
        showToast('Erro ao salvar na nuvem. Verifique as regras do Firestore.');
      });
  } else {
    setSyncStatus('local', '💾 Local');
  }
}

function isEmailAllowed(email) {
  if (!Array.isArray(ALLOWED_EMAILS) || ALLOWED_EMAILS.length === 0) return true;
  if (!email) return false;
  return ALLOWED_EMAILS.map((e) => e.trim().toLowerCase()).includes(email.trim().toLowerCase());
}

function showAuthError(msg) {
  const el = document.getElementById('authErrorMsg');
  if (!el) return;
  if (!msg) {
    el.textContent = '';
    el.classList.add('hidden');
  } else {
    el.textContent = msg;
    el.classList.remove('hidden');
  }
}

function translateFirebaseError(err) {
  const code = err?.code || '';
  const map = {
    'auth/invalid-credential': 'E-mail ou senha incorretos.',
    'auth/user-not-found': 'Conta não encontrada. Clique em "Criar conta com e-mail".',
    'auth/wrong-password': 'Senha incorreta.',
    'auth/email-already-in-use': 'Este e-mail já está cadastrado. Tente entrar.',
    'auth/weak-password': 'A senha precisa ter no mínimo 6 caracteres.',
    'auth/invalid-email': 'Digite um e-mail válido.',
    'auth/popup-closed-by-user': 'Login cancelado antes de concluir.',
    'auth/popup-blocked': 'Pop-up bloqueado pelo navegador. Redirecionando...',
    'auth/unauthorized-domain': 'Domínio não autorizado no Firebase Auth (adicione este endereço em Authentication > Settings > Authorized domains).',
    'auth/operation-not-allowed': 'Ative este método de login no Console do Firebase (Authentication > Sign-in method).'
  };
  return map[code] || (err?.message || 'Não foi possível concluir a autenticação.');
}

async function initFirebaseLayer() {
  if (!isFirebaseConfigured()) {
    document.getElementById('authConfigWarning').classList.remove('hidden');
    document.getElementById('authFirebaseControls').classList.add('hidden');
    useLocalMode = true;
    setSyncStatus('local', '💾 Local');
    renderCloudSettingsCard();
    return;
  }

  try {
    firebaseApp = initializeApp(firebaseConfig);
    auth = getAuth(firebaseApp);

    // Ativa cache offline persistente no Firestore (IndexedDB)
    try {
      db = initializeFirestore(firebaseApp, {
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager()
        })
      });
    } catch {
      db = getFirestore(firebaseApp);
    }

    // Trata retorno de signInWithRedirect (se usado em celulares com popup bloqueado)
    getRedirectResult(auth).catch((err) => {
      if (err) showAuthError(translateFirebaseError(err));
    });

    onAuthStateChanged(auth, async (user) => {
      if (unsubscribeSnapshot) {
        unsubscribeSnapshot();
        unsubscribeSnapshot = null;
      }

      if (!user) {
        currentUser = null;
        if (!useLocalMode) {
          document.getElementById('authOverlay').classList.remove('hidden');
          setSyncStatus('local', '🔒 Desconectado');
        }
        renderCloudSettingsCard();
        return;
      }

      // Validação opcional de e-mail permitido
      if (!isEmailAllowed(user.email)) {
        await signOut(auth);
        currentUser = null;
        document.getElementById('authOverlay').classList.remove('hidden');
        showAuthError(`Acesso restrito: o e-mail ${user.email || ''} não está na lista ALLOWED_EMAILS.`);
        return;
      }

      currentUser = user;
      useLocalMode = false;
      showAuthError('');
      document.getElementById('authOverlay').classList.add('hidden');
      setSyncStatus('saving', '⏳ Carregando...');
      renderCloudSettingsCard();

      await startCloudSync(user);
    });

    // Atualiza badge quando ficar offline/online
    window.addEventListener('online', () => {
      if (currentUser && !useLocalMode) setSyncStatus('online', '☁️ Sincronizado');
    });
    window.addEventListener('offline', () => {
      if (currentUser && !useLocalMode) setSyncStatus('saving', '📴 Offline (cache)');
    });
  } catch (err) {
    console.error('Erro ao inicializar Firebase:', err);
    useLocalMode = true;
    setSyncStatus('error', '⚠️ Erro Firebase');
    renderCloudSettingsCard();
    showToast('Falha ao conectar no Firebase. Rodando em modo local.');
  }
}

async function startCloudSync(user) {
  const docRef = getUserDocRef(user.uid);

  try {
    const firstSnap = await getDoc(docRef);
    if (!firstSnap.exists()) {
      // Primeiro acesso na nuvem: migra o que já existir no localStorage ou cria o estado inicial
      const initialData = hasSavedLocalState() ? loadLocalState() : buildDemoState();
      state = sanitizeStateForCloud(initialData);
      await setDoc(docRef, {
        ...state,
        lastClient: CLIENT_ID,
        updatedAt: serverTimestamp()
      });
      renderAll();
      showToast('Dados iniciais enviados para a nuvem!');
    }
  } catch (err) {
    console.error('Erro ao verificar documento inicial no Firestore:', err);
    setSyncStatus('error', '⚠️ Sem permissão');
    showToast('Erro de leitura no Firestore. Confira as regras em firestore.rules.');
    return;
  }

  // Listener em tempo real: qualquer lançamento no celular aparece no PC instantaneamente
  unsubscribeSnapshot = onSnapshot(
    docRef,
    (snap) => {
      if (!snap.exists()) return;
      const data = snap.data();
      const fromCache = snap.metadata.fromCache;

      // Atualiza estado local se veio de outro dispositivo ou no carregamento inicial
      const next = sanitizeStateForCloud(data);
      state = next;
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch { /* ignore */ }

      setSyncStatus(
        fromCache && !navigator.onLine ? 'saving' : 'online',
        fromCache && !navigator.onLine ? '📴 Cache offline' : '☁️ Sincronizado'
      );
      renderAll();
    },
    (err) => {
      console.error('Erro no listener onSnapshot:', err);
      setSyncStatus('error', '⚠️ Erro sync');
    }
  );
}

function renderCloudSettingsCard() {
  const subtitle = document.getElementById('cloudAccountSubtitle');
  const actions = document.getElementById('cloudAccountActions');
  if (!subtitle || !actions) return;

  if (!isFirebaseConfigured()) {
    subtitle.textContent = 'Modo Local ativo. Para sincronizar em tempo real, cole suas chaves do Firebase em firebase-config.js.';
    actions.innerHTML = `<button type="button" id="btnShowAuthModal" class="btn btn-secondary btn-sm">Ver instruções de conexão</button>`;
    return;
  }

  if (currentUser && !useLocalMode) {
    subtitle.textContent = `Conectado como ${currentUser.email || currentUser.displayName || currentUser.uid} • Sincronização em tempo real ativa.`;
    actions.innerHTML = `
      <button type="button" id="btnForceSync" class="btn btn-secondary btn-sm">🔄 Enviar cópia agora</button>
      <button type="button" id="btnLogoutFirebase" class="btn btn-danger-outline btn-sm">Sair da conta</button>
    `;
  } else {
    subtitle.textContent = 'Você está no Modo Local (dados salvos apenas neste navegador). Faça login para sincronizar na nuvem.';
    actions.innerHTML = `
      <button type="button" id="btnShowAuthModal" class="btn btn-primary btn-sm">☁️ Entrar com Firebase</button>
    `;
  }
}

// ---------- Consultas / Agregações por Competência ----------
function getCardById(id) {
  return state.cards.find((c) => c.id === id) || null;
}

function getPersonById(id) {
  return state.people.find((p) => p.id === id) || null;
}

function getHolderPerson() {
  return state.people.find((p) => p.eh_titular) || state.people[0] || null;
}

function getMonthItems(comp) {
  const items = state.entries
    .filter((e) => e.competencia === comp)
    .map((e) => ({ ...e, is_recorrencia: false }));

  state.recurrences.forEach((rec) => {
    if (!rec.ativa) return;
    if (rec.inicio_comp && comp < rec.inicio_comp) return;
    rec.shares.forEach((sh) => {
      if (!sh.valor_centavos) return;
      items.push({
        id: `rec_${rec.id}_${sh.pessoa_id}_${comp}`,
        recorrencia_id: rec.id,
        compra_id: null,
        cartao_id: rec.cartao_id,
        pessoa_id: sh.pessoa_id,
        descricao: rec.descricao,
        categoria: 'Assinatura / Fixo',
        tipo: 'recorrencia',
        data_compra: `${comp}-${String(rec.dia || 15).padStart(2, '0')}`,
        competencia: comp,
        parcela_atual: 1,
        total_parcelas: 1,
        valor_centavos: sh.valor_centavos,
        rateio_total_pessoas: rec.shares.length,
        is_recorrencia: true
      });
    });
  });

  return items;
}

function getMonthSummary(comp) {
  const items = getMonthItems(comp);
  const holder = getHolderPerson();
  const holderId = holder ? holder.id : null;

  let totalMeusCartoes = 0;
  let totalTerceirosDevem = 0;
  let totalMeuCusto = 0;
  let totalMeusCartoesTerceiros = 0;

  const byPerson = {};
  const byCard = {};

  state.cards.forEach((c) => {
    byCard[c.id] = { card: c, total: 0, meu: 0, terceiros: 0, count: 0 };
  });

  items.forEach((item) => {
    const card = getCardById(item.cartao_id);
    const isOwnCard = !card || card.tipo !== 'terceiro';
    const isHolder = item.pessoa_id === holderId;

    if (card && byCard[card.id]) {
      byCard[card.id].total += item.valor_centavos;
      byCard[card.id].count += 1;
      if (isHolder) byCard[card.id].meu += item.valor_centavos;
      else byCard[card.id].terceiros += item.valor_centavos;
    }

    if (isOwnCard) {
      totalMeusCartoes += item.valor_centavos;
      if (isHolder) totalMeuCusto += item.valor_centavos;
      else totalTerceirosDevem += item.valor_centavos;
    } else if (isHolder) {
      totalMeuCusto += item.valor_centavos;
      totalMeusCartoesTerceiros += item.valor_centavos;
    }

    if (!byPerson[item.pessoa_id]) {
      byPerson[item.pessoa_id] = {
        person: getPersonById(item.pessoa_id),
        items: [],
        total: 0,
        paid: 0,
        balance: 0,
        payments: []
      };
    }
    byPerson[item.pessoa_id].items.push(item);
    byPerson[item.pessoa_id].total += item.valor_centavos;
  });

  let totalRecebidoTerceiros = 0;
  state.payments
    .filter((p) => p.competencia === comp)
    .forEach((pay) => {
      if (!byPerson[pay.pessoa_id]) {
        byPerson[pay.pessoa_id] = {
          person: getPersonById(pay.pessoa_id),
          items: [],
          total: 0,
          paid: 0,
          balance: 0,
          payments: []
        };
      }
      byPerson[pay.pessoa_id].payments.push(pay);
      byPerson[pay.pessoa_id].paid += pay.valor_centavos;
      if (pay.pessoa_id !== holderId) {
        totalRecebidoTerceiros += pay.valor_centavos;
      }
    });

  Object.values(byPerson).forEach((pb) => {
    pb.balance = pb.total - pb.paid;
  });

  return {
    items,
    totalMeusCartoes,
    totalTerceirosDevem,
    totalRecebidoTerceiros,
    totalFaltaReceber: Math.max(0, totalTerceirosDevem - totalRecebidoTerceiros),
    totalMeuCusto,
    totalMeusCartoesTerceiros,
    byPerson,
    byCard
  };
}

// ---------- Toast ----------
let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3000);
}

// ---------- Renderização Principal ----------
function renderAll() {
  document.getElementById('btnCurrentMonth').textContent = formatCompShort(currentComp);
  const summary = getMonthSummary(currentComp);

  renderDashboard(summary);
  renderCardsTab(summary);
  renderPeopleTab(summary);
  renderSettingsTab();
  renderCloudSettingsCard();
  populateFilterDropdowns();
}

function populateFilterDropdowns() {
  const selCard = document.getElementById('filterCard');
  const selPerson = document.getElementById('filterPerson');
  const prevCard = selCard.value;
  const prevPerson = selPerson.value;

  selCard.innerHTML = `<option value="">Todos os cartões</option>` +
    state.cards.map((c) => `<option value="${c.id}">${escapeHtml(c.nome)}</option>`).join('');
  selPerson.innerHTML = `<option value="">Todas as pessoas</option>` +
    state.people.map((p) => `<option value="${p.id}">${escapeHtml(p.nome)}</option>`).join('');

  selCard.value = prevCard;
  selPerson.value = prevPerson;
}

// ---------- ABA 1: DASHBOARD ----------
function renderDashboard(summary) {
  document.getElementById('kpiTotalFaturas').textContent = formatMoney(summary.totalMeusCartoes);
  document.getElementById('kpiTotalFaturasMeta').textContent =
    `${summary.items.length} lançamento(s) na competência`;

  document.getElementById('kpiTerceirosTotal').textContent = formatMoney(summary.totalTerceirosDevem);
  const pct = summary.totalTerceirosDevem > 0
    ? Math.min(100, Math.round((summary.totalRecebidoTerceiros / summary.totalTerceirosDevem) * 100))
    : 0;
  document.getElementById('kpiRecebidoBar').style.width = `${pct}%`;
  document.getElementById('kpiTerceirosMeta').textContent =
    `Recebido ${formatMoney(summary.totalRecebidoTerceiros)} • Falta ${formatMoney(summary.totalFaltaReceber)}`;

  document.getElementById('kpiMeuCusto').textContent = formatMoney(summary.totalMeuCusto);
  document.getElementById('kpiMeuCustoMeta').textContent = summary.totalMeusCartoesTerceiros > 0
    ? `Inclui ${formatMoney(summary.totalMeusCartoesTerceiros)} em cartão de terceiro`
    : 'Somente seus gastos líquidos';

  renderProjectionChart();
  renderDashboardPending(summary);
  renderMonthLaunches(summary.items);
}

function renderProjectionChart() {
  const container = document.getElementById('projectionChart');
  const months = [];
  let maxVal = 1;

  for (let i = 0; i < 6; i++) {
    const comp = addMonths(currentComp, i);
    const s = getMonthSummary(comp);
    const total = Math.max(0, s.totalMeuCusto) + Math.max(0, s.totalTerceirosDevem);
    if (total > maxVal) maxVal = total;
    months.push({ comp, me: Math.max(0, s.totalMeuCusto), other: Math.max(0, s.totalTerceirosDevem), total });
  }

  container.innerHTML = months.map((m) => {
    const hMe = Math.round((m.me / maxVal) * 100);
    const hOther = Math.round((m.other / maxVal) * 100);
    const isCurr = m.comp === currentComp;
    return `
      <div class="proj-col ${isCurr ? 'current' : ''}" data-jump-comp="${m.comp}" title="Seu custo: ${formatMoney(m.me)} | Terceiros: ${formatMoney(m.other)}">
        <span class="proj-total">${m.total >= 100000 ? 'R$ ' + (m.total / 100000).toFixed(1) + 'k' : formatMoney(m.total)}</span>
        <div class="proj-bars">
          <div class="proj-seg-other" style="height:${hOther}%"></div>
          <div class="proj-seg-me" style="height:${hMe}%"></div>
        </div>
        <span class="proj-label">${formatCompShort(m.comp).split('/')[0]}</span>
      </div>
    `;
  }).join('');
}

function renderDashboardPending(summary) {
  const holder = getHolderPerson();
  const listEl = document.getElementById('dashboardPendingList');
  const pending = Object.values(summary.byPerson)
    .filter((p) => p.person && p.person.id !== (holder && holder.id) && p.balance > 0)
    .sort((a, b) => b.balance - a.balance);

  if (!pending.length) {
    listEl.innerHTML = `<div class="empty-state">Nenhuma cobrança pendente em ${formatCompShort(currentComp)}. 🎉</div>`;
    return;
  }

  listEl.innerHTML = pending.slice(0, 6).map((p) => {
    const statusBadge = p.paid > 0
      ? `<span class="badge badge-warning">Parcial</span>`
      : `<span class="badge badge-danger">Pendente</span>`;
    return `
      <div class="compact-row clickable" data-open-person="${p.person.id}">
        <div>
          <strong>${escapeHtml(p.person.nome)}</strong>
          <div class="launch-sub">${p.items.length} item(ns) • ${p.paid > 0 ? 'Já pagou ' + formatMoney(p.paid) : 'Aguardando Pix'}</div>
        </div>
        <div style="text-align:right">
          <div class="launch-amount">${formatMoney(p.balance)}</div>
          ${statusBadge}
        </div>
      </div>
    `;
  }).join('');
}

function renderMonthLaunches(items) {
  const listEl = document.getElementById('monthLaunchesList');
  const q = (document.getElementById('searchLaunch').value || '').trim().toLowerCase();
  const cardFilter = document.getElementById('filterCard').value;
  const personFilter = document.getElementById('filterPerson').value;

  const filtered = items.filter((item) => {
    if (cardFilter && item.cartao_id !== cardFilter) return false;
    if (personFilter && item.pessoa_id !== personFilter) return false;
    if (q && !item.descricao.toLowerCase().includes(q) && !(item.categoria || '').toLowerCase().includes(q)) return false;
    return true;
  });

  if (!filtered.length) {
    listEl.innerHTML = `<div class="empty-state">Nenhum lançamento encontrado para os filtros atuais.</div>`;
    return;
  }

  listEl.innerHTML = filtered.map((item) => renderLaunchRowHtml(item)).join('');
}

function renderLaunchRowHtml(item) {
  const card = getCardById(item.cartao_id);
  const person = getPersonById(item.pessoa_id);
  const color = card ? card.cor : '#64748b';
  const cardName = card ? card.nome : 'Sem cartão';
  const personName = person ? person.nome : 'Desconhecido';
  const parcelaBadge = item.is_recorrencia
    ? `<span class="badge badge-primary">Fixo mensal</span>`
    : item.total_parcelas > 1
      ? `<span class="badge badge-neutral">${item.parcela_atual}/${item.total_parcelas}</span>`
      : '';
  const splitBadge = item.rateio_total_pessoas > 1
    ? `<span class="badge badge-neutral">Rateio ${item.rateio_total_pessoas}x</span>`
    : '';
  const deleteBtn = item.is_recorrencia
    ? `<span class="badge badge-neutral" title="Edite na aba Ajustes > Recorrências">Recorrência</span>`
    : `<button type="button" class="icon-btn icon-btn-danger" data-delete-entry="${item.id}" title="Excluir lançamento">🗑️</button>`;

  return `
    <div class="launch-item">
      <div class="launch-left">
        <span class="launch-color" style="background:${color}"></span>
        <div class="launch-info">
          <div class="launch-title">
            <span>${escapeHtml(item.descricao)}</span>
            ${parcelaBadge}
            ${splitBadge}
          </div>
          <div class="launch-sub">
            <strong>${escapeHtml(personName)}</strong> • ${escapeHtml(cardName)} • ${escapeHtml(item.categoria || 'Outros')}
          </div>
        </div>
      </div>
      <div class="launch-right">
        <span class="launch-amount ${item.valor_centavos < 0 ? 'negative' : ''}">${formatMoney(item.valor_centavos)}</span>
        ${deleteBtn}
      </div>
    </div>
  `;
}

// ---------- ABA 2: CARTÕES & CONFERÊNCIA ----------
function renderCardsTab(summary) {
  const grid = document.getElementById('cardsGrid');
  grid.innerHTML = state.cards.map((card) => {
    const info = summary.byCard[card.id] || { total: 0, meu: 0, terceiros: 0, count: 0 };
    const isSelected = selectedCardId === card.id;
    return `
      <article class="credit-card-tile ${isSelected ? 'selected' : ''}" data-select-card="${card.id}"
        style="background: linear-gradient(135deg, ${card.cor}, #0f172a);">
        <div class="cc-top">
          <span class="cc-name">${escapeHtml(card.nome)}</span>
          <span class="cc-tag">${card.tipo === 'terceiro' ? 'Terceiro' : 'Próprio'}</span>
        </div>
        <div class="cc-total">${formatMoney(info.total)}</div>
        <div class="cc-bottom">
          <span>Fecha dia ${card.dia_fechamento} • Vence dia ${card.dia_vencimento}</span>
          <span>Você: ${formatMoney(info.meu)} | 3ºs: ${formatMoney(info.terceiros)}</span>
        </div>
      </article>
    `;
  }).join('');

  renderCardDetailPanel(summary);
}

function renderCardDetailPanel(summary) {
  const panel = document.getElementById('cardDetailPanel');
  if (!selectedCardId) {
    panel.classList.add('hidden');
    return;
  }
  const card = getCardById(selectedCardId);
  if (!card) {
    panel.classList.add('hidden');
    return;
  }

  panel.classList.remove('hidden');
  const info = summary.byCard[card.id] || { total: 0, meu: 0, terceiros: 0, count: 0 };
  const cardItems = summary.items.filter((i) => i.cartao_id === card.id);

  document.getElementById('detailCardDot').style.background = card.cor;
  document.getElementById('detailCardTitle').textContent = `${card.nome} — ${formatCompFull(currentComp)}`;
  document.getElementById('detailCardMeta').textContent =
    `Fecha dia ${card.dia_fechamento} • Vence dia ${card.dia_vencimento} • ${cardItems.length} item(ns)`;

  document.getElementById('recAppTotal').textContent = formatMoney(info.total);
  updateReconcileDiff(info.total);

  const listEl = document.getElementById('detailCardLaunches');
  listEl.innerHTML = cardItems.length
    ? cardItems.map((i) => renderLaunchRowHtml(i)).join('')
    : `<div class="empty-state">Nenhum lançamento neste cartão em ${formatCompShort(currentComp)}.</div>`;
}

function updateReconcileDiff(appTotalCents) {
  const raw = document.getElementById('inputOfficialTotal').value;
  const btn = document.getElementById('btnLaunchDiff');
  const diffEl = document.getElementById('recDiffTotal');

  if (!raw.trim()) {
    diffEl.textContent = 'R$ 0,00';
    btn.disabled = true;
    btn.textContent = 'Lançar diferença como Meus Gastos Variáveis';
    return;
  }

  const officialCents = parseMoneyToCents(raw);
  const diff = officialCents - appTotalCents;
  diffEl.textContent = formatMoney(diff);

  if (diff === 0) {
    btn.disabled = true;
    btn.textContent = 'Fatura conferida! Diferença zerada ✓';
  } else if (diff > 0) {
    btn.disabled = false;
    btn.textContent = `Lançar diferença (${formatMoney(diff)}) como Meus Gastos Variáveis`;
  } else {
    btn.disabled = false;
    btn.textContent = `Lançar ajuste/crédito (${formatMoney(diff)}) na fatura`;
  }
}

// ---------- ABA 3: PESSOAS & COBRANÇA ----------
function renderPeopleTab(summary) {
  const grid = document.getElementById('peopleGrid');
  const holder = getHolderPerson();

  let rows = Object.values(summary.byPerson).filter((r) => r.person);

  if (peopleStatusFilter === 'pending') {
    rows = rows.filter((r) => r.person.id !== (holder && holder.id) && r.balance > 0);
  } else if (peopleStatusFilter === 'paid') {
    rows = rows.filter((r) => r.person.id !== (holder && holder.id) && r.balance <= 0 && r.total > 0);
  }

  rows.sort((a, b) => {
    const aHolder = holder && a.person.id === holder.id ? 1 : 0;
    const bHolder = holder && b.person.id === holder.id ? 1 : 0;
    if (aHolder !== bHolder) return aHolder - bHolder;
    return b.balance - a.balance;
  });

  if (!rows.length) {
    grid.innerHTML = `<div class="empty-state full-span">Nenhuma pessoa encontrada neste filtro em ${formatCompShort(currentComp)}.</div>`;
    return;
  }

  grid.innerHTML = rows.map((r) => {
    const isHolder = holder && r.person.id === holder.id;
    let badge = `<span class="badge badge-primary">Titular</span>`;
    if (!isHolder) {
      if (r.balance <= 0) badge = `<span class="badge badge-success">Quitado ✓</span>`;
      else if (r.paid > 0) badge = `<span class="badge badge-warning">Parcial</span>`;
      else badge = `<span class="badge badge-danger">Pendente</span>`;
    }

    const initials = r.person.nome.slice(0, 2).toUpperCase();
    return `
      <article class="person-card" data-open-person="${r.person.id}">
        <div class="person-card-top">
          <div class="person-avatar-row">
            <div class="avatar">${escapeHtml(initials)}</div>
            <div>
              <div class="person-name">${escapeHtml(r.person.nome)}</div>
              <div class="person-count">${r.items.length} item(ns) no mês</div>
            </div>
          </div>
          ${badge}
        </div>
        <div class="person-numbers">
          <div>
            <span>Total do mês</span>
            <strong>${formatMoney(r.total)}</strong>
          </div>
          <div>
            <span>${isHolder ? 'Seu custo' : 'Falta pagar'}</span>
            <strong class="${!isHolder && r.balance > 0 ? 'text-primary' : 'text-success'}">${formatMoney(isHolder ? r.total : Math.max(0, r.balance))}</strong>
          </div>
        </div>
        <div class="person-card-footer">
          <span>${r.paid > 0 ? `Já pago: ${formatMoney(r.paid)}` : 'Ver extrato detalhado'}</span>
          <span>Cobrar / Dar baixa →</span>
        </div>
      </article>
    `;
  }).join('');
}

// ---------- MODAL DE EXTRATO DA PESSOA & WHATSAPP ----------
function openPersonDetailModal(personId) {
  activePersonModalId = personId;
  const summary = getMonthSummary(currentComp);
  const person = getPersonById(personId);
  if (!person) return;

  const data = summary.byPerson[personId] || { person, items: [], total: 0, paid: 0, balance: 0, payments: [] };

  document.getElementById('personDetailName').textContent = person.nome;
  document.getElementById('personDetailComp').textContent = `Competência: ${formatCompFull(currentComp)}`;
  document.getElementById('pdTotal').textContent = formatMoney(data.total);
  document.getElementById('pdPaid').textContent = formatMoney(data.paid);
  document.getElementById('pdBalance').textContent = formatMoney(Math.max(0, data.balance));

  document.getElementById('formPayment').classList.add('hidden');
  document.getElementById('payDate').value = getTodayISO();
  document.getElementById('payAmount').value = data.balance > 0 ? formatMoneyPlain(data.balance) : '';
  document.getElementById('payNote').value = '';

  const parcelados = data.items.filter((i) => !i.is_recorrencia && i.total_parcelas > 1);
  const avulsos = data.items.filter((i) => !i.is_recorrencia && i.total_parcelas <= 1);
  const fixos = data.items.filter((i) => i.is_recorrencia);

  const groupsHtml = [];
  if (parcelados.length) groupsHtml.push(renderStatementGroup('Parcelados', parcelados));
  if (avulsos.length) groupsHtml.push(renderStatementGroup('Avulsos e Rateios', avulsos));
  if (fixos.length) groupsHtml.push(renderStatementGroup('Fixos / Assinaturas', fixos));
  if (data.payments.length) {
    groupsHtml.push(`
      <div class="statement-group">
        <h4>Pagamentos / Antecipações Recebidos</h4>
        ${data.payments.map((pay) => `
          <div class="statement-row">
            <div>
              <strong>${escapeHtml(pay.observacao || 'Pix recebido')}</strong>
              <span class="text-muted"> • ${formatDateBR(pay.data)}</span>
            </div>
            <div style="display:flex;align-items:center;gap:8px">
              <strong class="text-success">-${formatMoney(pay.valor_centavos)}</strong>
              <button type="button" class="icon-btn icon-btn-danger" data-delete-payment="${pay.id}" title="Estornar pagamento">✕</button>
            </div>
          </div>
        `).join('')}
      </div>
    `);
  }

  document.getElementById('personStatementContent').innerHTML = groupsHtml.length
    ? groupsHtml.join('')
    : `<div class="empty-state">Sem lançamentos nesta competência.</div>`;

  const waText = buildWhatsappMessage(person, data, parcelados, avulsos, fixos);
  document.getElementById('whatsappTextPreview').textContent = waText;

  openModal('modalPersonDetail');
}

function renderStatementGroup(title, items) {
  return `
    <div class="statement-group">
      <h4>${title}</h4>
      ${items.map((item) => {
        const card = getCardById(item.cartao_id);
        const extra = item.total_parcelas > 1 ? ` (${item.parcela_atual}/${item.total_parcelas})` : '';
        const split = item.rateio_total_pessoas > 1 && !item.is_recorrencia ? ` • Rateio` : '';
        return `
          <div class="statement-row">
            <div>
              <strong>${escapeHtml(item.descricao)}${extra}</strong>
              <span class="text-muted"> • ${escapeHtml(card ? card.nome : '')}${split}</span>
            </div>
            <strong>${formatMoney(item.valor_centavos)}</strong>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

function buildWhatsappMessage(person, data, parcelados, avulsos, fixos) {
  const lines = [`*Resumo de ${formatCompFull(currentComp)} — ${person.nome}*`, ''];

  if (parcelados.length) {
    lines.push('*Parcelados:*');
    parcelados.forEach((i) => {
      lines.push(`• ${i.descricao} (${i.parcela_atual}/${i.total_parcelas}): ${formatMoney(i.valor_centavos)}`);
    });
    lines.push('');
  }

  if (avulsos.length) {
    lines.push('*Avulsos e Rateios:*');
    avulsos.forEach((i) => {
      const splitInfo = i.rateio_total_pessoas > 1 ? ` (1/${i.rateio_total_pessoas})` : '';
      lines.push(`• ${i.descricao}${splitInfo}: ${formatMoney(i.valor_centavos)}`);
    });
    lines.push('');
  }

  if (fixos.length) {
    lines.push('*Fixos / Assinaturas:*');
    fixos.forEach((i) => {
      lines.push(`• ${i.descricao}: ${formatMoney(i.valor_centavos)}`);
    });
    lines.push('');
  }

  lines.push(`*Total:* ${formatMoney(data.total)}`);
  if (data.paid > 0) {
    lines.push(`*Já pago / Adiantado:* -${formatMoney(data.paid)}`);
  }
  lines.push(`*Saldo a pagar:* ${formatMoney(Math.max(0, data.balance))}`);

  return lines.join('\n');
}

// ---------- ABA 4: RECORRÊNCIAS & AJUSTES ----------
function renderSettingsTab() {
  const recList = document.getElementById('recurrencesList');
  if (!state.recurrences.length) {
    recList.innerHTML = `<div class="empty-state full-span">Nenhuma recorrência cadastrada.</div>`;
  } else {
    recList.innerHTML = state.recurrences.map((rec) => {
      const card = getCardById(rec.cartao_id);
      const total = rec.shares.reduce((acc, s) => acc + s.valor_centavos, 0);
      return `
        <div class="rec-card ${rec.ativa ? '' : 'inactive'}">
          <div class="card-header" style="margin-bottom:0">
            <div>
              <strong>${escapeHtml(rec.descricao)}</strong>
              <div class="launch-sub">${escapeHtml(card ? card.nome : 'Sem cartão')} • Dia ${rec.dia} • Total ${formatMoney(total)}</div>
            </div>
            <div style="display:flex;gap:4px">
              <button type="button" class="btn btn-secondary btn-sm" data-toggle-rec="${rec.id}">${rec.ativa ? 'Pausar' : 'Ativar'}</button>
              <button type="button" class="icon-btn" data-edit-rec="${rec.id}" title="Editar">✏️</button>
              <button type="button" class="icon-btn icon-btn-danger" data-delete-rec="${rec.id}" title="Excluir">🗑️</button>
            </div>
          </div>
          <div class="rec-shares-tags">
            ${rec.shares.map((s) => {
              const p = getPersonById(s.pessoa_id);
              return `<span class="badge badge-neutral">${escapeHtml(p ? p.nome : '?')}: ${formatMoney(s.valor_centavos)}</span>`;
            }).join('')}
          </div>
        </div>
      `;
    }).join('');
  }

  const cardsList = document.getElementById('settingsCardsList');
  cardsList.innerHTML = state.cards.map((c) => `
    <div class="compact-row">
      <div style="display:flex;align-items:center;gap:10px">
        <span class="chip-dot" style="background:${c.cor};width:12px;height:12px"></span>
        <div>
          <strong>${escapeHtml(c.nome)}</strong>
          <div class="launch-sub">${c.tipo === 'terceiro' ? 'Cartão de terceiro' : 'Próprio'} • Fecha ${c.dia_fechamento} / Vence ${c.dia_vencimento}</div>
        </div>
      </div>
      <div style="display:flex;gap:4px">
        <button type="button" class="icon-btn" data-edit-card="${c.id}" title="Editar">✏️</button>
        <button type="button" class="icon-btn icon-btn-danger" data-delete-card="${c.id}" title="Excluir">🗑️</button>
      </div>
    </div>
  `).join('');

  const peopleList = document.getElementById('settingsPeopleList');
  peopleList.innerHTML = state.people.map((p) => `
    <div class="compact-row">
      <div>
        <strong>${escapeHtml(p.nome)}</strong> ${p.eh_titular ? '<span class="badge badge-primary">Titular</span>' : ''}
        <div class="launch-sub">${p.whatsapp ? 'WhatsApp: ' + escapeHtml(p.whatsapp) : 'Sem WhatsApp cadastrado'}</div>
      </div>
      <div style="display:flex;gap:4px">
        <button type="button" class="icon-btn" data-edit-person="${p.id}" title="Editar">✏️</button>
        ${p.eh_titular ? '' : `<button type="button" class="icon-btn icon-btn-danger" data-delete-person="${p.id}" title="Excluir">🗑️</button>`}
      </div>
    </div>
  `).join('');
}

// ---------- MODAL DE NOVO LANÇAMENTO INTELIGENTE ----------
function openLaunchModal() {
  if (!state.cards.length || !state.people.length) {
    showToast('Cadastre ao menos um cartão e uma pessoa em Ajustes.');
    return;
  }

  document.getElementById('formLaunch').reset();
  document.getElementById('launchDate').value = getTodayISO();
  document.getElementById('launchInstallments').value = 1;

  launchSelectedCardId = selectedCardId || state.cards[0].id;
  const holder = getHolderPerson();
  launchSelectedPeopleIds = holder ? [holder.id] : [state.people[0].id];
  launchSplitMode = 'equal';
  launchCustomValues = {};

  const card = getCardById(launchSelectedCardId);
  document.getElementById('launchFirstComp').value = suggestCompetence(
    document.getElementById('launchDate').value,
    card ? card.dia_fechamento : 10
  );

  renderLaunchCardChips();
  renderLaunchPeopleChips();
  updateLaunchPreviews();
  openModal('modalLaunch');
  setTimeout(() => document.getElementById('launchAmount').focus(), 60);
}

function renderLaunchCardChips() {
  const wrap = document.getElementById('launchCardChips');
  wrap.innerHTML = state.cards.map((c) => `
    <button type="button" class="chip ${c.id === launchSelectedCardId ? 'selected' : ''}" data-launch-card="${c.id}">
      <span class="chip-dot" style="background:${c.cor}"></span>
      ${escapeHtml(c.nome)}
    </button>
  `).join('');
}

function renderLaunchPeopleChips() {
  const wrap = document.getElementById('launchPeopleChips');
  wrap.innerHTML = state.people.map((p) => `
    <button type="button" class="chip ${launchSelectedPeopleIds.includes(p.id) ? 'selected' : ''}" data-launch-person="${p.id}">
      ${escapeHtml(p.nome)}
    </button>
  `).join('');

  const toggle = document.getElementById('splitModeToggle');
  if (launchSelectedPeopleIds.length > 1) {
    toggle.classList.remove('hidden');
    toggle.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.split === launchSplitMode);
    });
  } else {
    toggle.classList.add('hidden');
    launchSplitMode = 'equal';
  }

  renderCustomSplitInputs();
}

function renderCustomSplitInputs() {
  const box = document.getElementById('customSplitContainer');
  if (launchSelectedPeopleIds.length <= 1 || launchSplitMode !== 'custom') {
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }

  const totalCents = parseMoneyToCents(document.getElementById('launchAmount').value);
  const equalParts = splitEquallyCents(totalCents, launchSelectedPeopleIds.length);

  box.classList.remove('hidden');
  box.innerHTML = launchSelectedPeopleIds.map((pid, idx) => {
    const p = getPersonById(pid);
    const val = launchCustomValues[pid] !== undefined
      ? launchCustomValues[pid]
      : (totalCents > 0 ? formatMoneyPlain(equalParts[idx]) : '');
    launchCustomValues[pid] = val;
    return `
      <div class="custom-split-row">
        <span>${escapeHtml(p ? p.nome : '?')}</span>
        <input type="text" class="input input-sm" inputmode="decimal" data-custom-share="${pid}" value="${escapeHtml(val)}" placeholder="0,00">
      </div>
    `;
  }).join('');
}

function updateLaunchPreviews() {
  const totalCents = parseMoneyToCents(document.getElementById('launchAmount').value);
  const parcelas = Math.max(1, Math.min(36, Number(document.getElementById('launchInstallments').value) || 1));
  const firstComp = document.getElementById('launchFirstComp').value || currentComp;
  const lastComp = addMonths(firstComp, parcelas - 1);

  const instEl = document.getElementById('installmentPreview');
  if (totalCents > 0) {
    const parcCents = Math.round(totalCents / parcelas);
    if (parcelas > 1) {
      instEl.textContent = `${parcelas}x de ${formatMoney(parcCents)} (${formatCompShort(firstComp)} a ${formatCompShort(lastComp)})`;
    } else {
      instEl.textContent = `1x à vista de ${formatMoney(totalCents)} na fatura de ${formatCompShort(firstComp)}.`;
    }
  } else {
    instEl.textContent = parcelas > 1
      ? `${parcelas} parcelas de ${formatCompShort(firstComp)} a ${formatCompShort(lastComp)}.`
      : `1x à vista na fatura de ${formatCompShort(firstComp)}.`;
  }

  const splitEl = document.getElementById('splitPreview');
  if (!launchSelectedPeopleIds.length) {
    splitEl.innerHTML = `<span class="text-danger">Selecione ao menos 1 pessoa.</span>`;
    return;
  }

  if (launchSelectedPeopleIds.length === 1) {
    const p = getPersonById(launchSelectedPeopleIds[0]);
    splitEl.textContent = `100% atribuído a ${p ? p.nome : ''}.`;
    return;
  }

  if (launchSplitMode === 'equal') {
    const parts = splitEquallyCents(totalCents, launchSelectedPeopleIds.length);
    const summaryText = launchSelectedPeopleIds.map((pid, idx) => {
      const p = getPersonById(pid);
      return `${p ? p.nome : '?'}: ${formatMoney(parts[idx])}`;
    }).join(' • ');
    splitEl.textContent = `Rateio igual: ${summaryText}`;
  } else {
    const sumCustom = launchSelectedPeopleIds.reduce((acc, pid) => acc + parseMoneyToCents(launchCustomValues[pid]), 0);
    const diff = totalCents - sumCustom;
    if (diff === 0 && totalCents > 0) {
      splitEl.innerHTML = `<span class="text-success">Soma personalizada bate exatamente com o total (${formatMoney(totalCents)}) ✓</span>`;
    } else {
      splitEl.innerHTML = `<span class="text-danger">Soma personalizada: ${formatMoney(sumCustom)} • Diferença para o total: ${formatMoney(diff)}</span>`;
    }
  }
}

// ---------- Modais de Cadastro (Cartão, Pessoa, Recorrência) ----------
function openCardModal(editId = null) {
  const form = document.getElementById('formCard');
  form.reset();
  document.getElementById('cardEditId').value = editId || '';
  document.getElementById('modalCardTitle').textContent = editId ? 'Editar Cartão' : 'Novo Cartão';

  if (editId) {
    const c = getCardById(editId);
    if (c) {
      document.getElementById('cardName').value = c.nome;
      document.getElementById('cardType').value = c.tipo;
      document.getElementById('cardColor').value = c.cor;
      document.getElementById('cardClosingDay').value = c.dia_fechamento;
      document.getElementById('cardDueDay').value = c.dia_vencimento;
    }
  }
  openModal('modalCard');
}

function openPersonModal(editId = null) {
  const form = document.getElementById('formPerson');
  form.reset();
  document.getElementById('personEditId').value = editId || '';
  document.getElementById('modalPersonTitle').textContent = editId ? 'Editar Pessoa' : 'Nova Pessoa';

  if (editId) {
    const p = getPersonById(editId);
    if (p) {
      document.getElementById('personName').value = p.nome;
      document.getElementById('personPhone').value = p.whatsapp || '';
    }
  }
  openModal('modalPerson');
}

function openRecurrenceModal(editId = null) {
  const form = document.getElementById('formRecurrence');
  form.reset();
  document.getElementById('recEditId').value = editId || '';
  document.getElementById('modalRecTitle').textContent = editId ? 'Editar Recorrência' : 'Nova Recorrência / Assinatura';

  const recCardSelect = document.getElementById('recCard');
  recCardSelect.innerHTML = `<option value="">Sem cartão (Pix / Boleto)</option>` +
    state.cards.map((c) => `<option value="${c.id}">${escapeHtml(c.nome)}</option>`).join('');

  const container = document.getElementById('recSharesContainer');
  container.innerHTML = '';

  if (editId) {
    const rec = state.recurrences.find((r) => r.id === editId);
    if (rec) {
      document.getElementById('recDesc').value = rec.descricao;
      recCardSelect.value = rec.cartao_id || '';
      document.getElementById('recStartComp').value = rec.inicio_comp || currentComp;
      document.getElementById('recDay').value = rec.dia || 15;
      rec.shares.forEach((s) => addRecShareRow(s.pessoa_id, formatMoneyPlain(s.valor_centavos)));
    }
  } else {
    document.getElementById('recStartComp').value = currentComp;
    document.getElementById('recDay').value = 15;
    const holder = getHolderPerson();
    addRecShareRow(holder ? holder.id : state.people[0]?.id, '');
  }

  openModal('modalRecurrence');
}

function addRecShareRow(selectedPersonId = '', amountPlain = '') {
  const container = document.getElementById('recSharesContainer');
  const row = document.createElement('div');
  row.className = 'rec-share-row';
  row.innerHTML = `
    <select class="input rec-share-person">
      ${state.people.map((p) => `<option value="${p.id}" ${p.id === selectedPersonId ? 'selected' : ''}>${escapeHtml(p.nome)}</option>`).join('')}
    </select>
    <input type="text" class="input rec-share-val" inputmode="decimal" placeholder="0,00" value="${escapeHtml(amountPlain)}" required>
    <button type="button" class="icon-btn icon-btn-danger rec-remove-row" title="Remover">✕</button>
  `;
  container.appendChild(row);
}

// ---------- Modal Utils & Navegação ----------
function openModal(id) {
  document.getElementById(id).classList.remove('hidden');
}

function closeModal(id) {
  document.getElementById(id).classList.add('hidden');
}

function switchTab(tabName) {
  activeTab = tabName;
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabName}`));
  document.querySelectorAll('.nav-item').forEach((n) => n.classList.toggle('active', n.dataset.tab === tabName));
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ---------- Exportações (JSON / CSV Excel) ----------
function exportBackupJson() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  downloadBlob(blob, `backup-cartoes-${getTodayISO()}.json`);
  showToast('Backup JSON exportado!');
}

function exportMonthCsv() {
  const summary = getMonthSummary(currentComp);
  const headers = ['Competencia', 'Devedor', 'Descricao', 'Parcela', 'Valor_BRL', 'Cartao', 'Categoria', 'Tipo'];
  const lines = [headers.join(';')];

  summary.items.forEach((i) => {
    const person = getPersonById(i.pessoa_id);
    const card = getCardById(i.cartao_id);
    const parcela = i.is_recorrencia ? 'Fixo' : (i.total_parcelas > 1 ? `${i.parcela_atual}/${i.total_parcelas}` : '1/1');
    const cols = [
      formatCompShort(i.competencia),
      person ? person.nome : '',
      i.descricao,
      parcela,
      formatMoneyPlain(i.valor_centavos),
      card ? card.nome : '',
      i.categoria || '',
      i.tipo || ''
    ].map((v) => `"${String(v).replace(/"/g, '""')}"`);
    lines.push(cols.join(';'));
  });

  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  downloadBlob(blob, `faturas-${currentComp}.csv`);
  showToast(`CSV de ${formatCompShort(currentComp)} exportado!`);
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// ---------- Event Listeners ----------
function bindEvents() {
  // Autenticação Firebase
  document.getElementById('btnGoogleLogin').addEventListener('click', async () => {
    if (!auth) return;
    showAuthError('');
    const provider = new GoogleAuthProvider();
    try {
      await signInWithPopup(auth, provider);
    } catch (err) {
      if (err?.code === 'auth/popup-blocked') {
        showAuthError('Pop-up bloqueado. Redirecionando para o Google...');
        await signInWithRedirect(auth, provider);
      } else {
        showAuthError(translateFirebaseError(err));
      }
    }
  });

  document.getElementById('btnToggleAuthMode').addEventListener('click', () => {
    isRegisterMode = !isRegisterMode;
    showAuthError('');
    document.getElementById('btnEmailSubmit').textContent = isRegisterMode ? 'Criar conta' : 'Entrar';
    document.getElementById('btnToggleAuthMode').textContent = isRegisterMode
      ? 'Já tem conta? Voltar para o login'
      : 'Primeiro acesso? Criar conta com e-mail';
  });

  document.getElementById('formEmailAuth').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!auth) return;
    showAuthError('');
    const email = document.getElementById('authEmail').value.trim();
    const password = document.getElementById('authPassword').value;
    const btn = document.getElementById('btnEmailSubmit');
    btn.disabled = true;

    try {
      if (isRegisterMode) {
        await createUserWithEmailAndPassword(auth, email, password);
        showToast('Conta criada com sucesso!');
      } else {
        await signInWithEmailAndPassword(auth, email, password);
      }
    } catch (err) {
      showAuthError(translateFirebaseError(err));
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('btnContinueLocal').addEventListener('click', () => {
    useLocalMode = true;
    document.getElementById('authOverlay').classList.add('hidden');
    setSyncStatus('local', '💾 Local');
    renderCloudSettingsCard();
    showToast('Rodando no Modo Local (dados salvos neste navegador).');
  });

  document.getElementById('syncBadge').addEventListener('click', () => {
    switchTab('ajustes');
  });

  // Tema
  const savedTheme = localStorage.getItem(THEME_KEY);
  if (savedTheme === 'dark') {
    document.body.classList.add('dark');
    document.getElementById('btnThemeToggle').textContent = '☀️';
  }
  document.getElementById('btnThemeToggle').addEventListener('click', () => {
    const isDark = document.body.classList.toggle('dark');
    localStorage.setItem(THEME_KEY, isDark ? 'dark' : 'light');
    document.getElementById('btnThemeToggle').textContent = isDark ? '☀️' : '🌙';
  });

  // Troca de mês
  document.getElementById('btnPrevMonth').addEventListener('click', () => {
    currentComp = addMonths(currentComp, -1);
    renderAll();
  });
  document.getElementById('btnNextMonth').addEventListener('click', () => {
    currentComp = addMonths(currentComp, 1);
    renderAll();
  });
  document.getElementById('btnCurrentMonth').addEventListener('click', () => {
    currentComp = getCurrentComp();
    renderAll();
  });

  // Navegação inferior e links internos
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  document.querySelectorAll('[data-goto]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.goto));
  });

  // Abrir modal de novo lançamento
  document.getElementById('btnFab').addEventListener('click', openLaunchModal);
  document.getElementById('btnNewDesktop').addEventListener('click', openLaunchModal);

  // Fechar modais
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });
  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.classList.add('hidden');
    });
  });

  // Filtros da aba Dashboard
  ['searchLaunch', 'filterCard', 'filterPerson'].forEach((id) => {
    document.getElementById(id).addEventListener('input', () => {
      renderMonthLaunches(getMonthSummary(currentComp).items);
    });
  });

  // Filtros de status na aba Pessoas
  document.getElementById('peopleStatusFilters').addEventListener('click', (e) => {
    const pill = e.target.closest('.pill');
    if (!pill) return;
    peopleStatusFilter = pill.dataset.status;
    document.querySelectorAll('#peopleStatusFilters .pill').forEach((p) => p.classList.toggle('active', p === pill));
    renderPeopleTab(getMonthSummary(currentComp));
  });

  // Conferência de Fatura (Modo Diferença)
  document.getElementById('btnCloseCardDetail').addEventListener('click', () => {
    selectedCardId = null;
    document.getElementById('inputOfficialTotal').value = '';
    renderCardsTab(getMonthSummary(currentComp));
  });

  document.getElementById('inputOfficialTotal').addEventListener('input', () => {
    if (!selectedCardId) return;
    const summary = getMonthSummary(currentComp);
    const info = summary.byCard[selectedCardId] || { total: 0 };
    updateReconcileDiff(info.total);
  });

  document.getElementById('btnLaunchDiff').addEventListener('click', () => {
    if (!selectedCardId) return;
    const holder = getHolderPerson();
    if (!holder) return;

    const summary = getMonthSummary(currentComp);
    const info = summary.byCard[selectedCardId] || { total: 0 };
    const officialCents = parseMoneyToCents(document.getElementById('inputOfficialTotal').value);
    const diff = officialCents - info.total;
    if (diff === 0) return;

    createPurchaseInState(state, {
      cartao_id: selectedCardId,
      descricao: diff > 0 ? 'Gastos Variáveis (Conferência Fatura)' : 'Ajuste / Crédito Fatura',
      categoria: 'Outros',
      data_compra: getTodayISO(),
      primeira_comp: currentComp,
      valor_total: Math.abs(diff),
      total_parcelas: 1,
      tipo: diff < 0 ? 'estorno' : 'compra',
      shares: [{ pessoa_id: holder.id, valor_total: Math.abs(diff) }]
    });

    saveState();
    document.getElementById('inputOfficialTotal').value = '';
    renderAll();
    showToast('Diferença lançada! Fatura fechada no centavo.');
  });

  // Interações do Modal de Novo Lançamento
  document.getElementById('launchCardChips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-launch-card]');
    if (!chip) return;
    launchSelectedCardId = chip.dataset.launchCard;
    const card = getCardById(launchSelectedCardId);
    document.getElementById('launchFirstComp').value = suggestCompetence(
      document.getElementById('launchDate').value,
      card ? card.dia_fechamento : 10
    );
    renderLaunchCardChips();
    updateLaunchPreviews();
  });

  document.getElementById('launchDate').addEventListener('change', (e) => {
    const card = getCardById(launchSelectedCardId);
    document.getElementById('launchFirstComp').value = suggestCompetence(
      e.target.value,
      card ? card.dia_fechamento : 10
    );
    updateLaunchPreviews();
  });

  ['launchAmount', 'launchInstallments', 'launchFirstComp'].forEach((id) => {
    document.getElementById(id).addEventListener('input', () => {
      if (launchSplitMode === 'custom') renderCustomSplitInputs();
      updateLaunchPreviews();
    });
  });

  document.getElementById('launchPeopleChips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-launch-person]');
    if (!chip) return;
    const pid = chip.dataset.launchPerson;
    if (launchSelectedPeopleIds.includes(pid)) {
      launchSelectedPeopleIds = launchSelectedPeopleIds.filter((id) => id !== pid);
      delete launchCustomValues[pid];
    } else {
      launchSelectedPeopleIds.push(pid);
    }
    renderLaunchPeopleChips();
    updateLaunchPreviews();
  });

  document.getElementById('splitModeToggle').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    launchSplitMode = btn.dataset.split;
    launchCustomValues = {};
    renderLaunchPeopleChips();
    updateLaunchPreviews();
  });

  document.getElementById('customSplitContainer').addEventListener('input', (e) => {
    const inp = e.target.closest('[data-custom-share]');
    if (!inp) return;
    launchCustomValues[inp.dataset.customShare] = inp.value;
    updateLaunchPreviews();
  });

  // Salvar Novo Lançamento
  document.getElementById('formLaunch').addEventListener('submit', (e) => {
    e.preventDefault();
    const totalCents = parseMoneyToCents(document.getElementById('launchAmount').value);
    const desc = document.getElementById('launchDesc').value.trim();
    const categoria = document.getElementById('launchCategory').value;
    const tipo = document.getElementById('launchType').value;
    const dataCompra = document.getElementById('launchDate').value;
    const firstComp = document.getElementById('launchFirstComp').value;
    const parcelas = Math.max(1, Math.min(36, Number(document.getElementById('launchInstallments').value) || 1));

    if (totalCents <= 0) {
      showToast('Informe um valor maior que zero.');
      return;
    }
    if (!launchSelectedCardId) {
      showToast('Selecione um cartão.');
      return;
    }
    if (!launchSelectedPeopleIds.length) {
      showToast('Selecione ao menos uma pessoa.');
      return;
    }

    let shares = [];
    if (launchSelectedPeopleIds.length === 1) {
      shares = [{ pessoa_id: launchSelectedPeopleIds[0], valor_total: totalCents }];
    } else if (launchSplitMode === 'equal') {
      const parts = splitEquallyCents(totalCents, launchSelectedPeopleIds.length);
      shares = launchSelectedPeopleIds.map((pid, idx) => ({ pessoa_id: pid, valor_total: parts[idx] }));
    } else {
      let sumCustom = 0;
      shares = launchSelectedPeopleIds.map((pid) => {
        const c = parseMoneyToCents(launchCustomValues[pid]);
        sumCustom += c;
        return { pessoa_id: pid, valor_total: c };
      }).filter((s) => s.valor_total > 0);

      if (sumCustom !== totalCents) {
        showToast('A soma do rateio personalizado precisa bater com o valor total.');
        return;
      }
    }

    createPurchaseInState(state, {
      cartao_id: launchSelectedCardId,
      descricao: desc,
      categoria,
      data_compra: dataCompra,
      primeira_comp: firstComp,
      valor_total: totalCents,
      total_parcelas: parcelas,
      tipo,
      shares
    });

    saveState();
    currentComp = firstComp;
    closeModal('modalLaunch');
    renderAll();
    showToast(parcelas > 1 ? `Lançamento salvo em ${parcelas} parcelas!` : 'Lançamento salvo!');
  });

  // Ações no Modal da Pessoa (WhatsApp e Pagamento)
  document.getElementById('btnCopyWhatsapp').addEventListener('click', async () => {
    const text = document.getElementById('whatsappTextPreview').textContent;
    try {
      await navigator.clipboard.writeText(text);
      showToast('Texto de cobrança copiado para a área de transferência!');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast('Texto copiado!');
    }
  });

  document.getElementById('btnSendWhatsapp').addEventListener('click', () => {
    const person = getPersonById(activePersonModalId);
    const text = encodeURIComponent(document.getElementById('whatsappTextPreview').textContent);
    const digits = (person && person.whatsapp ? person.whatsapp : '').replace(/\D/g, '');
    const phone = digits ? (digits.startsWith('55') ? digits : `55${digits}`) : '';
    const url = phone ? `https://wa.me/${phone}?text=${text}` : `https://wa.me/?text=${text}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  });

  document.getElementById('btnTogglePayForm').addEventListener('click', () => {
    document.getElementById('formPayment').classList.toggle('hidden');
  });

  document.getElementById('btnFillFullBalance').addEventListener('click', () => {
    const summary = getMonthSummary(currentComp);
    const data = summary.byPerson[activePersonModalId];
    if (data && data.balance > 0) {
      document.getElementById('payAmount').value = formatMoneyPlain(data.balance);
    }
  });

  document.getElementById('formPayment').addEventListener('submit', (e) => {
    e.preventDefault();
    const cents = parseMoneyToCents(document.getElementById('payAmount').value);
    if (cents <= 0 || !activePersonModalId) {
      showToast('Informe um valor válido para o pagamento.');
      return;
    }

    state.payments.push({
      id: uid('pay'),
      pessoa_id: activePersonModalId,
      competencia: currentComp,
      data: document.getElementById('payDate').value || getTodayISO(),
      valor_centavos: cents,
      observacao: document.getElementById('payNote').value.trim() || 'Pix recebido'
    });

    saveState();
    renderAll();
    openPersonDetailModal(activePersonModalId);
    showToast('Pagamento registrado!');
  });

  // Botões de Ajustes
  document.getElementById('btnOpenCardModal').addEventListener('click', () => openCardModal());
  document.getElementById('btnOpenPersonModal').addEventListener('click', () => openPersonModal());
  document.getElementById('btnOpenRecModal').addEventListener('click', () => openRecurrenceModal());

  document.getElementById('formCard').addEventListener('submit', (e) => {
    e.preventDefault();
    const editId = document.getElementById('cardEditId').value;
    const payload = {
      nome: document.getElementById('cardName').value.trim(),
      tipo: document.getElementById('cardType').value,
      cor: document.getElementById('cardColor').value,
      dia_fechamento: Number(document.getElementById('cardClosingDay').value) || 10,
      dia_vencimento: Number(document.getElementById('cardDueDay').value) || 15
    };

    if (editId) {
      const idx = state.cards.findIndex((c) => c.id === editId);
      if (idx >= 0) state.cards[idx] = { ...state.cards[idx], ...payload };
    } else {
      state.cards.push({ id: uid('card'), ...payload });
    }
    saveState();
    closeModal('modalCard');
    renderAll();
    showToast('Cartão salvo!');
  });

  document.getElementById('formPerson').addEventListener('submit', (e) => {
    e.preventDefault();
    const editId = document.getElementById('personEditId').value;
    const nome = document.getElementById('personName').value.trim();
    const whatsapp = document.getElementById('personPhone').value.trim();

    if (editId) {
      const idx = state.people.findIndex((p) => p.id === editId);
      if (idx >= 0) {
        state.people[idx].nome = nome;
        state.people[idx].whatsapp = whatsapp;
      }
    } else {
      state.people.push({ id: uid('per'), nome, eh_titular: false, whatsapp });
    }
    saveState();
    closeModal('modalPerson');
    renderAll();
    showToast('Pessoa salva!');
  });

  document.getElementById('btnAddRecShare').addEventListener('click', () => addRecShareRow());
  document.getElementById('recSharesContainer').addEventListener('click', (e) => {
    if (e.target.closest('.rec-remove-row')) {
      const rows = document.querySelectorAll('#recSharesContainer .rec-share-row');
      if (rows.length > 1) e.target.closest('.rec-share-row').remove();
    }
  });

  document.getElementById('formRecurrence').addEventListener('submit', (e) => {
    e.preventDefault();
    const editId = document.getElementById('recEditId').value;
    const rows = Array.from(document.querySelectorAll('#recSharesContainer .rec-share-row'));
    const shares = rows.map((row) => ({
      pessoa_id: row.querySelector('.rec-share-person').value,
      valor_centavos: parseMoneyToCents(row.querySelector('.rec-share-val').value)
    })).filter((s) => s.valor_centavos > 0);

    if (!shares.length) {
      showToast('Informe ao menos uma pessoa com valor maior que zero.');
      return;
    }

    const payload = {
      descricao: document.getElementById('recDesc').value.trim(),
      cartao_id: document.getElementById('recCard').value || null,
      inicio_comp: document.getElementById('recStartComp').value || currentComp,
      dia: Number(document.getElementById('recDay').value) || 15,
      ativa: true,
      shares
    };

    if (editId) {
      const idx = state.recurrences.findIndex((r) => r.id === editId);
      if (idx >= 0) state.recurrences[idx] = { ...state.recurrences[idx], ...payload };
    } else {
      state.recurrences.push({ id: uid('rec'), ...payload });
    }

    saveState();
    closeModal('modalRecurrence');
    renderAll();
    showToast('Recorrência salva!');
  });

  // Backup / Import / Reset
  document.getElementById('btnExportJson').addEventListener('click', exportBackupJson);
  document.getElementById('btnExportCsv').addEventListener('click', exportMonthCsv);

  document.getElementById('inputImportJson').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const imported = JSON.parse(reader.result);
        if (!Array.isArray(imported.cards) || !Array.isArray(imported.people)) {
          throw new Error('Estrutura inválida');
        }
        state = sanitizeStateForCloud(imported);
        saveState();
        renderAll();
        showToast('Backup importado e sincronizado!');
      } catch {
        showToast('Arquivo JSON inválido.');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  });

  document.getElementById('btnRestoreDemo').addEventListener('click', () => {
    if (!confirm('Substituir os dados atuais pelos dados de exemplo?')) return;
    state = buildDemoState();
    saveState();
    selectedCardId = null;
    renderAll();
    showToast('Dados de exemplo restaurados!');
  });

  document.getElementById('btnClearLaunches').addEventListener('click', () => {
    if (!confirm('Limpar todos os lançamentos e pagamentos, mantendo seus cartões, pessoas e recorrências?')) return;
    state.purchases = [];
    state.entries = [];
    state.payments = [];
    saveState();
    renderAll();
    showToast('Lançamentos limpos! Pronto para começar do zero.');
  });

  // Delegação global para cliques dinâmicos
  document.addEventListener('click', async (e) => {
    if (e.target.closest('#btnShowAuthModal')) {
      document.getElementById('authOverlay').classList.remove('hidden');
      return;
    }

    if (e.target.closest('#btnForceSync')) {
      saveState();
      showToast('Sincronização enviada para o Firebase!');
      return;
    }

    if (e.target.closest('#btnLogoutFirebase')) {
      if (!auth) return;
      if (!confirm('Sair da sua conta Firebase neste dispositivo?')) return;
      await signOut(auth);
      useLocalMode = false;
      showToast('Você saiu da conta.');
      return;
    }

    const jumpCol = e.target.closest('[data-jump-comp]');
    if (jumpCol) {
      currentComp = jumpCol.dataset.jumpComp;
      renderAll();
      return;
    }

    const cardTile = e.target.closest('[data-select-card]');
    if (cardTile) {
      selectedCardId = cardTile.dataset.selectCard;
      document.getElementById('inputOfficialTotal').value = '';
      renderCardsTab(getMonthSummary(currentComp));
      return;
    }

    const personEl = e.target.closest('[data-open-person]');
    if (personEl) {
      openPersonDetailModal(personEl.dataset.openPerson);
      return;
    }

    const delEntryBtn = e.target.closest('[data-delete-entry]');
    if (delEntryBtn) {
      const entryId = delEntryBtn.dataset.deleteEntry;
      const entry = state.entries.find((x) => x.id === entryId);
      if (!entry) return;

      if (entry.total_parcelas > 1 || entry.rateio_total_pessoas > 1) {
        const delAll = confirm(
          `Este item faz parte de uma compra (${entry.descricao}) com parcelamento/rateio.\n\n` +
          `Clique em OK para excluir TODAS as parcelas/rateios desta compra, ou Cancelar para cancelar.`
        );
        if (!delAll) return;
        state.entries = state.entries.filter((x) => x.compra_id !== entry.compra_id);
        state.purchases = state.purchases.filter((x) => x.id !== entry.compra_id);
      } else {
        if (!confirm(`Excluir "${entry.descricao}" (${formatMoney(entry.valor_centavos)})?`)) return;
        state.entries = state.entries.filter((x) => x.id !== entryId);
      }
      saveState();
      renderAll();
      showToast('Lançamento excluído.');
      return;
    }

    const delPayBtn = e.target.closest('[data-delete-payment]');
    if (delPayBtn) {
      if (!confirm('Remover este registro de pagamento?')) return;
      state.payments = state.payments.filter((p) => p.id !== delPayBtn.dataset.deletePayment);
      saveState();
      renderAll();
      if (activePersonModalId) openPersonDetailModal(activePersonModalId);
      showToast('Pagamento removido.');
      return;
    }

    const editCardBtn = e.target.closest('[data-edit-card]');
    if (editCardBtn) {
      openCardModal(editCardBtn.dataset.editCard);
      return;
    }

    const delCardBtn = e.target.closest('[data-delete-card]');
    if (delCardBtn) {
      const id = delCardBtn.dataset.deleteCard;
      if (!confirm('Excluir este cartão?')) return;
      state.cards = state.cards.filter((c) => c.id !== id);
      if (selectedCardId === id) selectedCardId = null;
      saveState();
      renderAll();
      showToast('Cartão excluído.');
      return;
    }

    const editPersonBtn = e.target.closest('[data-edit-person]');
    if (editPersonBtn) {
      openPersonModal(editPersonBtn.dataset.editPerson);
      return;
    }

    const delPersonBtn = e.target.closest('[data-delete-person]');
    if (delPersonBtn) {
      const id = delPersonBtn.dataset.deletePerson;
      if (!confirm('Excluir esta pessoa do cadastro?')) return;
      state.people = state.people.filter((p) => p.id !== id);
      saveState();
      renderAll();
      showToast('Pessoa removida.');
      return;
    }

    const toggleRecBtn = e.target.closest('[data-toggle-rec]');
    if (toggleRecBtn) {
      const rec = state.recurrences.find((r) => r.id === toggleRecBtn.dataset.toggleRec);
      if (rec) {
        rec.ativa = !rec.ativa;
        saveState();
        renderAll();
        showToast(rec.ativa ? 'Recorrência ativada.' : 'Recorrência pausada.');
      }
      return;
    }

    const editRecBtn = e.target.closest('[data-edit-rec]');
    if (editRecBtn) {
      openRecurrenceModal(editRecBtn.dataset.editRec);
      return;
    }

    const delRecBtn = e.target.closest('[data-delete-rec]');
    if (delRecBtn) {
      if (!confirm('Excluir esta recorrência?')) return;
      state.recurrences = state.recurrences.filter((r) => r.id !== delRecBtn.dataset.deleteRec);
      saveState();
      renderAll();
      showToast('Recorrência excluída.');
    }
  });
}

// ---------- Service Worker (PWA) ----------
function registerPWA() {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.warn('Service Worker não registrado:', err);
    });
  }
}

// ---------- Inicialização ----------
document.addEventListener('DOMContentLoaded', () => {
  bindEvents();
  renderAll();
  registerPWA();
  initFirebaseLayer();
});
