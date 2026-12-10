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
  const purchaseId = opts.purchase_id || uid('pur');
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
const NO_CARD_KEY = '__none__';

let selectedCardId = null;
let peopleStatusFilter = 'all';
let peopleCardFilter = ''; // '' = Todos os cartões, ou card.id / NO_CARD_KEY
let activePersonModalId = null;
let personModalSelectedCardIds = null; // null = Todos os cartões; Array = seleção específica
let personModalGroupByCard = true;     // true = agrupa por cartão; false = por categoria
let personModalIncludeGeneralPayments = false;

// Modal de Novo / Editar Lançamento
let launchEditEntryId = null;     // null = novo lançamento; string = editando lançamento existente
let launchEditCompraId = null;    // compra_id do lançamento em edição (se houver)
let launchEditScope = 'purchase'; // 'purchase' (compra inteira) | 'single' (apenas este item)
let launchEditHasSiblings = false;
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

function getItemCardKey(item) {
  return item.cartao_id || NO_CARD_KEY;
}

function getCardLabelByKey(key) {
  if (!key || key === NO_CARD_KEY) return 'Sem cartão / Fixos';
  const c = getCardById(key);
  return c ? c.nome : 'Cartão removido';
}

function getCardColorByKey(key) {
  if (!key || key === NO_CARD_KEY) return '#64748b';
  const c = getCardById(key);
  return c ? c.cor : '#64748b';
}

function getPersonCardBreakdown(personData) {
  const map = new Map();
  (personData.items || []).forEach((item) => {
    const key = getItemCardKey(item);
    if (!map.has(key)) {
      const card = key === NO_CARD_KEY ? null : getCardById(key);
      map.set(key, {
        key,
        card,
        label: getCardLabelByKey(key),
        color: getCardColorByKey(key),
        total: 0,
        items: []
      });
    }
    const group = map.get(key);
    group.items.push(item);
    group.total += item.valor_centavos;
  });

  const orderIndex = (key) => {
    if (key === NO_CARD_KEY) return 9999;
    const idx = state.cards.findIndex((c) => c.id === key);
    return idx >= 0 ? idx : 9998;
  };

  return Array.from(map.values()).sort((a, b) => orderIndex(a.key) - orderIndex(b.key));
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
  if (activePersonModalId && !document.getElementById('modalPersonDetail').classList.contains('hidden')) {
    renderPersonDetailModal(false);
  }
}

function populateFilterDropdowns() {
  const selCard = document.getElementById('filterCard');
  const selPerson = document.getElementById('filterPerson');
  const selPeopleCard = document.getElementById('peopleCardFilter');
  const prevCard = selCard.value;
  const prevPerson = selPerson.value;
  const prevPeopleCard = peopleCardFilter;

  const cardOptions = `<option value="">Todos os cartões</option>` +
    state.cards.map((c) => `<option value="${c.id}">${escapeHtml(c.nome)}</option>`).join('');

  selCard.innerHTML = cardOptions;
  selPerson.innerHTML = `<option value="">Todas as pessoas</option>` +
    state.people.map((p) => `<option value="${p.id}">${escapeHtml(p.nome)}</option>`).join('');
  if (selPeopleCard) {
    selPeopleCard.innerHTML = cardOptions + `<option value="${NO_CARD_KEY}">Sem cartão / Fixos</option>`;
    selPeopleCard.value = prevPeopleCard;
  }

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
  const actionBtns = item.is_recorrencia
    ? `<div class="launch-actions">
        <button type="button" class="icon-btn" data-edit-rec="${item.recorrencia_id}" title="Editar recorrência">✏️</button>
      </div>`
    : `<div class="launch-actions">
        <button type="button" class="icon-btn" data-edit-entry="${item.id}" title="Alterar lançamento">✏️</button>
        <button type="button" class="icon-btn icon-btn-danger" data-delete-entry="${item.id}" title="Excluir lançamento">🗑️</button>
      </div>`;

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
        ${actionBtns}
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

  // Bloco de cobrança rápida por devedor deste cartão
  const debtorsBox = document.getElementById('detailCardDebtorsBox');
  const debtorsList = document.getElementById('detailCardDebtors');
  const holder = getHolderPerson();
  const holderId = holder ? holder.id : null;

  const debtorsMap = new Map();
  cardItems.forEach((item) => {
    if (item.pessoa_id === holderId) return;
    if (!debtorsMap.has(item.pessoa_id)) {
      debtorsMap.set(item.pessoa_id, { person: getPersonById(item.pessoa_id), total: 0, count: 0 });
    }
    const entry = debtorsMap.get(item.pessoa_id);
    entry.total += item.valor_centavos;
    entry.count += 1;
  });

  const debtors = Array.from(debtorsMap.values())
    .filter((d) => d.person && d.total !== 0)
    .sort((a, b) => b.total - a.total);

  if (debtors.length) {
    debtorsBox.classList.remove('hidden');
    debtorsList.innerHTML = debtors.map((d) => {
      const cardPaid = state.payments
        .filter((p) => p.pessoa_id === d.person.id && p.competencia === currentComp && p.cartao_id === card.id)
        .reduce((acc, p) => acc + p.valor_centavos, 0);
      const cardBal = Math.max(0, d.total - cardPaid);
      const statusText = cardPaid > 0
        ? (cardBal <= 0 ? 'Quitado neste cartão ✓' : `Falta ${formatMoney(cardBal)}`)
        : `${d.count} item(ns) • ${formatMoney(d.total)}`;
      return `
        <div class="card-debtor-pill">
          <div>
            <strong>${escapeHtml(d.person.nome)}</strong>
            <small>${statusText}</small>
          </div>
          <button type="button" class="btn btn-primary btn-sm" data-open-person-card="${d.person.id}|${card.id}">
            💬 Cobrar
          </button>
        </div>
      `;
    }).join('');
  } else {
    debtorsBox.classList.add('hidden');
    debtorsList.innerHTML = '';
  }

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
  const isCardFiltered = Boolean(peopleCardFilter);

  let rows = Object.values(summary.byPerson)
    .filter((r) => r.person)
    .map((r) => {
      const cardGroups = getPersonCardBreakdown(r);
      if (!isCardFiltered) {
        return {
          ...r,
          cardGroups,
          displayItems: r.items,
          displayTotal: r.total,
          displayPaid: r.paid,
          displayBalance: r.balance,
          generalPaidNote: 0
        };
      }

      const filteredItems = r.items.filter((i) => getItemCardKey(i) === peopleCardFilter);
      const filteredTotal = filteredItems.reduce((acc, i) => acc + i.valor_centavos, 0);
      const cardPaid = r.payments
        .filter((p) => (p.cartao_id || NO_CARD_KEY) === peopleCardFilter && p.cartao_id)
        .reduce((acc, p) => acc + p.valor_centavos, 0);
      const generalPaid = r.payments
        .filter((p) => !p.cartao_id)
        .reduce((acc, p) => acc + p.valor_centavos, 0);

      return {
        ...r,
        cardGroups,
        displayItems: filteredItems,
        displayTotal: filteredTotal,
        displayPaid: cardPaid,
        displayBalance: filteredTotal - cardPaid,
        generalPaidNote: generalPaid
      };
    });

  if (isCardFiltered) {
    rows = rows.filter((r) => r.displayItems.length > 0);
  }

  if (peopleStatusFilter === 'pending') {
    rows = rows.filter((r) => r.person.id !== (holder && holder.id) && r.displayBalance > 0);
  } else if (peopleStatusFilter === 'paid') {
    rows = rows.filter((r) => r.person.id !== (holder && holder.id) && r.displayBalance <= 0 && r.displayTotal > 0);
  }

  rows.sort((a, b) => {
    const aHolder = holder && a.person.id === holder.id ? 1 : 0;
    const bHolder = holder && b.person.id === holder.id ? 1 : 0;
    if (aHolder !== bHolder) return aHolder - bHolder;
    return b.displayBalance - a.displayBalance;
  });

  if (!rows.length) {
    const cardLabel = isCardFiltered ? ` no cartão ${getCardLabelByKey(peopleCardFilter)}` : '';
    grid.innerHTML = `<div class="empty-state full-span">Nenhuma pessoa encontrada${escapeHtml(cardLabel)} em ${formatCompShort(currentComp)}.</div>`;
    return;
  }

  grid.innerHTML = rows.map((r) => {
    const isHolder = holder && r.person.id === holder.id;
    let badge = `<span class="badge badge-primary">Titular</span>`;
    if (!isHolder) {
      if (r.displayBalance <= 0) badge = `<span class="badge badge-success">Quitado ✓</span>`;
      else if (r.displayPaid > 0) badge = `<span class="badge badge-warning">Parcial</span>`;
      else badge = `<span class="badge badge-danger">Pendente</span>`;
    }

    const initials = r.person.nome.slice(0, 2).toUpperCase();
    const clickAttr = isCardFiltered
      ? `data-open-person-card="${r.person.id}|${peopleCardFilter}"`
      : `data-open-person="${r.person.id}"`;

    // Quando estiver vendo "Todos os cartões" e a pessoa tiver mais de 1 cartão, mostra atalhos clicáveis de cada cartão
    const miniCardChipsHtml = (!isCardFiltered && r.cardGroups.length > 1)
      ? `<div class="person-card-chips-mini">
          ${r.cardGroups.map((g) => `
            <button type="button" class="mini-card-btn" data-open-person-card="${r.person.id}|${g.key}" title="Cobrar apenas ${escapeHtml(g.label)}">
              <span class="chip-dot" style="background:${g.color}"></span>
              ${escapeHtml(g.label)}: ${formatMoney(g.total)}
            </button>
          `).join('')}
        </div>`
      : '';

    let footerLeft = 'Ver extrato detalhado';
    if (r.displayPaid > 0) {
      footerLeft = `Já pago: ${formatMoney(r.displayPaid)}`;
    } else if (isCardFiltered && r.generalPaidNote > 0) {
      footerLeft = `Pix geral no mês: ${formatMoney(r.generalPaidNote)}`;
    }

    return `
      <article class="person-card" ${clickAttr}>
        <div class="person-card-top">
          <div class="person-avatar-row">
            <div class="avatar">${escapeHtml(initials)}</div>
            <div>
              <div class="person-name">${escapeHtml(r.person.nome)}</div>
              <div class="person-count">${r.displayItems.length} item(ns)${isCardFiltered ? ' • ' + escapeHtml(getCardLabelByKey(peopleCardFilter)) : ' no mês'}</div>
            </div>
          </div>
          ${badge}
        </div>
        <div class="person-numbers">
          <div>
            <span>${isCardFiltered ? 'Total no cartão' : 'Total do mês'}</span>
            <strong>${formatMoney(r.displayTotal)}</strong>
          </div>
          <div>
            <span>${isHolder ? 'Seu custo' : 'Falta pagar'}</span>
            <strong class="${!isHolder && r.displayBalance > 0 ? 'text-primary' : 'text-success'}">${formatMoney(isHolder ? r.displayTotal : Math.max(0, r.displayBalance))}</strong>
          </div>
        </div>
        ${miniCardChipsHtml}
        <div class="person-card-footer">
          <span>${footerLeft}</span>
          <span>${isCardFiltered ? 'Cobrar cartão →' : 'Cobrar / Dar baixa →'}</span>
        </div>
      </article>
    `;
  }).join('');
}

// ---------- MODAL DE EXTRATO DA PESSOA & WHATSAPP ----------
function openPersonDetailModal(personId, initialCardKeys = null) {
  activePersonModalId = personId;
  personModalSelectedCardIds = Array.isArray(initialCardKeys) && initialCardKeys.length
    ? [...initialCardKeys]
    : null;
  personModalIncludeGeneralPayments = false;

  document.getElementById('formPayment').classList.add('hidden');
  document.getElementById('payDate').value = getTodayISO();
  document.getElementById('payNote').value = '';

  renderPersonDetailModal(true);
  openModal('modalPersonDetail');
}

function getPersonModalComputedData() {
  const summary = getMonthSummary(currentComp);
  const person = getPersonById(activePersonModalId);
  if (!person) return null;

  const data = summary.byPerson[activePersonModalId] || {
    person,
    items: [],
    total: 0,
    paid: 0,
    balance: 0,
    payments: []
  };

  const cardGroups = getPersonCardBreakdown(data);
  const allKeys = cardGroups.map((g) => g.key);

  let isAllMode = personModalSelectedCardIds === null;
  let activeKeys = allKeys;

  if (!isAllMode) {
    const valid = personModalSelectedCardIds.filter((k) => allKeys.includes(k));
    if (!valid.length || (allKeys.length > 0 && valid.length === allKeys.length)) {
      isAllMode = true;
      personModalSelectedCardIds = null;
      activeKeys = allKeys;
    } else {
      activeKeys = valid;
    }
  }

  const filteredItems = data.items.filter((i) => activeKeys.includes(getItemCardKey(i)));
  const filteredTotal = filteredItems.reduce((acc, i) => acc + i.valor_centavos, 0);

  const generalPayments = data.payments.filter((p) => !p.cartao_id);
  const generalPaid = generalPayments.reduce((acc, p) => acc + p.valor_centavos, 0);
  const cardSpecificPayments = data.payments.filter((p) => p.cartao_id && activeKeys.includes(p.cartao_id));
  const otherCardPayments = data.payments.filter((p) => p.cartao_id && !activeKeys.includes(p.cartao_id));

  let applicablePayments = [];
  if (isAllMode) {
    applicablePayments = data.payments;
  } else {
    applicablePayments = personModalIncludeGeneralPayments
      ? [...cardSpecificPayments, ...generalPayments]
      : cardSpecificPayments;
  }

  const filteredPaid = applicablePayments.reduce((acc, p) => acc + p.valor_centavos, 0);
  const filteredBalance = filteredTotal - filteredPaid;

  return {
    person,
    data,
    cardGroups,
    allKeys,
    isAllMode,
    activeKeys,
    filteredItems,
    filteredTotal,
    generalPayments,
    generalPaid,
    otherCardPayments,
    applicablePayments,
    filteredPaid,
    filteredBalance
  };
}

function renderPersonDetailModal(syncPayInputs = false) {
  const ctx = getPersonModalComputedData();
  if (!ctx) return;

  const {
    person,
    data,
    cardGroups,
    isAllMode,
    activeKeys,
    filteredItems,
    filteredTotal,
    generalPayments,
    generalPaid,
    otherCardPayments,
    applicablePayments,
    filteredPaid,
    filteredBalance
  } = ctx;

  document.getElementById('personDetailName').textContent = person.nome;

  // Subtítulo dinâmico no cabeçalho
  if (activeKeys.length === 1) {
    document.getElementById('personDetailComp').textContent =
      `${formatCompFull(currentComp)} • Cartão: ${getCardLabelByKey(activeKeys[0])}`;
  } else if (!isAllMode && activeKeys.length > 1) {
    document.getElementById('personDetailComp').textContent =
      `${formatCompFull(currentComp)} • ${activeKeys.length} cartões selecionados`;
  } else {
    document.getElementById('personDetailComp').textContent = `Competência: ${formatCompFull(currentComp)}`;
  }

  // Renderiza barra de seleção de cartões
  const filterSection = document.getElementById('personCardFilterSection');
  const chipsEl = document.getElementById('personCardChips');
  const hintEl = document.getElementById('personCardFilterHint');
  const genPayOpt = document.getElementById('personGeneralPayOption');

  if (cardGroups.length > 0) {
    filterSection.classList.remove('hidden');

    if (cardGroups.length > 1) {
      const allChip = `
        <button type="button" class="chip ${isAllMode ? 'selected' : ''}" data-person-card-chip="__all__">
          Todos <span class="chip-amount">${formatMoney(data.total)}</span>
        </button>
      `;
      const cardChips = cardGroups.map((g) => {
        const isSel = !isAllMode && activeKeys.includes(g.key);
        return `
          <button type="button" class="chip ${isSel ? 'selected' : ''}" data-person-card-chip="${g.key}">
            <span class="chip-dot" style="background:${g.color}"></span>
            ${escapeHtml(g.label)} <span class="chip-amount">${formatMoney(g.total)}</span>
          </button>
        `;
      }).join('');
      chipsEl.innerHTML = allChip + cardChips;
      hintEl.textContent = isAllMode
        ? 'Todos selecionados • Toque em um cartão para cobrar só ele'
        : `${activeKeys.length} de ${cardGroups.length} selecionado(s) • Toque em outros para combinar ou em "Todos"`;
    } else {
      const only = cardGroups[0];
      chipsEl.innerHTML = `
        <span class="chip selected" style="cursor:default">
          <span class="chip-dot" style="background:${only.color}"></span>
          ${escapeHtml(only.label)} <span class="chip-amount">${formatMoney(only.total)}</span>
        </span>
      `;
      hintEl.textContent = 'Todos os lançamentos deste mês estão neste cartão';
    }

    if (!isAllMode && generalPayments.length > 0) {
      genPayOpt.classList.remove('hidden');
      document.getElementById('chkIncludeGeneralPay').checked = personModalIncludeGeneralPayments;
      document.getElementById('lblIncludeGeneralPay').textContent =
        `Abater ${formatMoney(generalPaid)} de pagamento geral (sem cartão) nesta cobrança`;
    } else {
      genPayOpt.classList.add('hidden');
    }
  } else {
    filterSection.classList.add('hidden');
    genPayOpt.classList.add('hidden');
  }

  // Resumo financeiro dinâmico conforme os cartões selecionados
  const pdLabel = document.getElementById('pdTotalLabel');
  if (activeKeys.length === 1) {
    pdLabel.textContent = `Total (${getCardLabelByKey(activeKeys[0])})`;
  } else if (!isAllMode) {
    pdLabel.textContent = `Total selecionado (${activeKeys.length})`;
  } else {
    pdLabel.textContent = 'Total devido';
  }

  document.getElementById('pdTotal').textContent = formatMoney(filteredTotal);
  document.getElementById('pdPaid').textContent = formatMoney(filteredPaid);
  document.getElementById('pdBalance').textContent = formatMoney(Math.max(0, filteredBalance));

  // Preenche o dropdown de cartão no formulário de pagamento
  const payCardSel = document.getElementById('payCardId');
  const currentPayCardVal = payCardSel.value;
  payCardSel.innerHTML = `<option value="">Geral (todos os cartões)</option>` +
    state.cards.map((c) => `<option value="${c.id}">${escapeHtml(c.nome)}</option>`).join('');

  if (syncPayInputs || document.getElementById('formPayment').classList.contains('hidden')) {
    if (activeKeys.length === 1 && activeKeys[0] !== NO_CARD_KEY) {
      payCardSel.value = activeKeys[0];
    } else {
      payCardSel.value = '';
    }
    document.getElementById('payAmount').value = filteredBalance > 0 ? formatMoneyPlain(filteredBalance) : '';
  } else {
    payCardSel.value = currentPayCardVal;
  }

  // Toggle de agrupamento do extrato/texto (quando há 2+ cartões selecionados)
  const groupWrap = document.getElementById('waGroupModeWrap');
  if (activeKeys.length > 1) {
    groupWrap.classList.remove('hidden');
    document.querySelectorAll('#waGroupModeToggle .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', (btn.dataset.waGroup === 'card') === personModalGroupByCard);
    });
  } else {
    groupWrap.classList.add('hidden');
  }

  // Agrupa e renderiza itens na tela
  const parcelados = filteredItems.filter((i) => !i.is_recorrencia && i.total_parcelas > 1);
  const avulsos = filteredItems.filter((i) => !i.is_recorrencia && i.total_parcelas <= 1);
  const fixos = filteredItems.filter((i) => i.is_recorrencia);
  const selectedGroups = cardGroups.filter((g) => activeKeys.includes(g.key));

  const groupsHtml = [];
  if (activeKeys.length > 1 && personModalGroupByCard) {
    selectedGroups.forEach((g) => {
      const dueTxt = g.card ? ` • Venc. dia ${g.card.dia_vencimento}` : '';
      groupsHtml.push(`
        <div class="statement-group">
          <div class="statement-card-header">
            <span class="statement-card-title">
              <span class="chip-dot" style="background:${g.color};width:10px;height:10px"></span>
              ${escapeHtml(g.label)}<span class="text-muted" style="font-weight:500">${dueTxt}</span>
            </span>
            <span class="statement-card-sub">${formatMoney(g.total)}</span>
          </div>
          ${g.items.map((item) => {
            const extra = item.is_recorrencia
              ? ' (Fixo)'
              : (item.total_parcelas > 1 ? ` (${item.parcela_atual}/${item.total_parcelas})` : '');
            const split = item.rateio_total_pessoas > 1 && !item.is_recorrencia ? ' • Rateio' : '';
            const editAttr = item.is_recorrencia
              ? `data-edit-rec="${item.recorrencia_id}" title="Editar recorrência"`
              : `data-edit-entry="${item.id}" title="Alterar lançamento"`;
            return `
              <div class="statement-row">
                <div>
                  <strong>${escapeHtml(item.descricao)}${extra}</strong>
                  <span class="text-muted">${split}</span>
                </div>
                <div class="statement-row-right">
                  <strong>${formatMoney(item.valor_centavos)}</strong>
                  <button type="button" class="icon-btn icon-btn-xs" ${editAttr}>✏️</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `);
    });
  } else {
    if (parcelados.length) groupsHtml.push(renderStatementGroup('Parcelados', parcelados, activeKeys.length > 1));
    if (avulsos.length) groupsHtml.push(renderStatementGroup('Avulsos e Rateios', avulsos, activeKeys.length > 1));
    if (fixos.length) groupsHtml.push(renderStatementGroup('Fixos / Assinaturas', fixos, activeKeys.length > 1));
  }

  if (applicablePayments.length) {
    groupsHtml.push(`
      <div class="statement-group">
        <h4>Pagamentos / Antecipações Aplicados</h4>
        ${applicablePayments.map((pay) => {
          const payCardLabel = pay.cartao_id ? getCardLabelByKey(pay.cartao_id) : 'Geral';
          return `
            <div class="statement-row">
              <div>
                <strong>${escapeHtml(pay.observacao || 'Pix recebido')}</strong>
                <span class="text-muted"> • ${formatDateBR(pay.data)} • ${escapeHtml(payCardLabel)}</span>
              </div>
              <div style="display:flex;align-items:center;gap:8px">
                <strong class="text-success">-${formatMoney(pay.valor_centavos)}</strong>
                <button type="button" class="icon-btn icon-btn-danger" data-delete-payment="${pay.id}" title="Estornar pagamento">✕</button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `);
  }

  if (!isAllMode && otherCardPayments.length > 0) {
    const otherSum = otherCardPayments.reduce((acc, p) => acc + p.valor_centavos, 0);
    groupsHtml.push(`
      <div class="statement-note">
        Esta pessoa também possui ${formatMoney(otherSum)} em pagamento(s) vinculado(s) a outro(s) cartão(ões) neste mês.
      </div>
    `);
  }

  document.getElementById('personStatementContent').innerHTML = groupsHtml.length
    ? groupsHtml.join('')
    : `<div class="empty-state">Sem lançamentos para os cartões selecionados nesta competência.</div>`;

  const waText = buildWhatsappMessage(ctx, selectedGroups, parcelados, avulsos, fixos);
  document.getElementById('whatsappTextPreview').textContent = waText;
}

function renderStatementGroup(title, items, showCardName = true) {
  return `
    <div class="statement-group">
      <h4>${title}</h4>
      ${items.map((item) => {
        const card = getCardById(item.cartao_id);
        const extra = item.total_parcelas > 1 ? ` (${item.parcela_atual}/${item.total_parcelas})` : '';
        const split = item.rateio_total_pessoas > 1 && !item.is_recorrencia ? ' • Rateio' : '';
        const cardPart = showCardName && card ? ` • ${escapeHtml(card.nome)}` : '';
        const editAttr = item.is_recorrencia
          ? `data-edit-rec="${item.recorrencia_id}" title="Editar recorrência"`
          : `data-edit-entry="${item.id}" title="Alterar lançamento"`;
        return `
          <div class="statement-row">
            <div>
              <strong>${escapeHtml(item.descricao)}${extra}</strong>
              <span class="text-muted">${cardPart}${split}</span>
            </div>
            <div class="statement-row-right">
              <strong>${formatMoney(item.valor_centavos)}</strong>
              <button type="button" class="icon-btn icon-btn-xs" ${editAttr}>✏️</button>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

function buildWhatsappMessage(ctx, selectedGroups, parcelados, avulsos, fixos) {
  const { person, activeKeys, isAllMode, filteredTotal, filteredPaid, filteredBalance } = ctx;
  const lines = [`*Resumo de ${formatCompFull(currentComp)} — ${person.nome}*`];

  if (activeKeys.length === 1) {
    const only = selectedGroups[0];
    if (only && only.card) {
      lines.push(`*Cartão:* ${only.card.nome} (venc. dia ${only.card.dia_vencimento})`);
    } else if (only) {
      lines.push(`*Referência:* ${only.label}`);
    }
  } else if (!isAllMode && selectedGroups.length > 1) {
    lines.push(`*Cartões:* ${selectedGroups.map((g) => g.label).join(', ')}`);
  }
  lines.push('');

  if (activeKeys.length > 1 && personModalGroupByCard) {
    selectedGroups.forEach((g) => {
      const dueTxt = g.card ? ` (venc. dia ${g.card.dia_vencimento})` : '';
      lines.push(`*💳 ${g.label}${dueTxt}*`);
      g.items.forEach((i) => {
        const parc = i.is_recorrencia
          ? ' (Fixo)'
          : (i.total_parcelas > 1 ? ` (${i.parcela_atual}/${i.total_parcelas})` : '');
        const splitInfo = !i.is_recorrencia && i.rateio_total_pessoas > 1 ? ` (1/${i.rateio_total_pessoas})` : '';
        lines.push(`• ${i.descricao}${parc}${splitInfo}: ${formatMoney(i.valor_centavos)}`);
      });
      lines.push(`_Subtotal ${g.label}: ${formatMoney(g.total)}_`);
      lines.push('');
    });
  } else {
    const showCardTag = activeKeys.length > 1;
    const tagOf = (item) => {
      if (!showCardTag) return '';
      const c = getCardById(item.cartao_id);
      return c ? ` [${c.nome}]` : '';
    };

    if (parcelados.length) {
      lines.push('*Parcelados:*');
      parcelados.forEach((i) => {
        lines.push(`• ${i.descricao} (${i.parcela_atual}/${i.total_parcelas})${tagOf(i)}: ${formatMoney(i.valor_centavos)}`);
      });
      lines.push('');
    }

    if (avulsos.length) {
      lines.push('*Avulsos e Rateios:*');
      avulsos.forEach((i) => {
        const splitInfo = i.rateio_total_pessoas > 1 ? ` (1/${i.rateio_total_pessoas})` : '';
        lines.push(`• ${i.descricao}${splitInfo}${tagOf(i)}: ${formatMoney(i.valor_centavos)}`);
      });
      lines.push('');
    }

    if (fixos.length) {
      lines.push('*Fixos / Assinaturas:*');
      fixos.forEach((i) => {
        lines.push(`• ${i.descricao}${tagOf(i)}: ${formatMoney(i.valor_centavos)}`);
      });
      lines.push('');
    }
  }

  const totalLabel = activeKeys.length === 1 && selectedGroups[0]
    ? `*Total (${selectedGroups[0].label}):*`
    : '*Total:*';

  lines.push(`${totalLabel} ${formatMoney(filteredTotal)}`);
  if (filteredPaid > 0) {
    lines.push(`*Já pago / Adiantado:* -${formatMoney(filteredPaid)}`);
  }
  lines.push(`*Saldo a pagar:* ${formatMoney(Math.max(0, filteredBalance))}`);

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

// ---------- MODAL DE NOVO / EDITAR LANÇAMENTO INTELIGENTE ----------
function syncLaunchModalModeUI() {
  const isEditing = Boolean(launchEditEntryId);
  const isSingleEdit = isEditing && launchEditScope === 'single';

  document.getElementById('modalLaunchTitle').textContent = isEditing ? 'Alterar Lançamento' : 'Novo Lançamento';
  document.getElementById('btnSubmitLaunch').textContent = isEditing ? 'Salvar alterações' : 'Salvar lançamento';

  const scopeBox = document.getElementById('launchEditScopeBox');
  if (isEditing && launchEditHasSiblings) {
    scopeBox.classList.remove('hidden');
    document.querySelectorAll('#launchEditScopeToggle .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.editScope === launchEditScope);
    });
  } else {
    scopeBox.classList.add('hidden');
  }

  document.getElementById('lblLaunchAmount').textContent = isSingleEdit ? 'Valor deste item (R$)' : 'Valor Total (R$)';
  document.getElementById('lblLaunchFirstComp').textContent = isSingleEdit ? 'Fatura (Competência)' : '1ª Fatura (Competência)';
  document.getElementById('lblLaunchPeople').textContent = isSingleEdit
    ? 'Quem paga este item? (selecione 1 pessoa)'
    : 'Quem paga? (selecione 1 ou mais para rateio)';

  const instField = document.getElementById('launchInstallmentsField');
  const instInput = document.getElementById('launchInstallments');
  if (isSingleEdit) {
    instField.classList.add('hidden');
    instInput.required = false;
  } else {
    instField.classList.remove('hidden');
    instInput.required = true;
  }
}

function openLaunchModal() {
  if (!state.cards.length || !state.people.length) {
    showToast('Cadastre ao menos um cartão e uma pessoa em Ajustes.');
    return;
  }

  launchEditEntryId = null;
  launchEditCompraId = null;
  launchEditScope = 'purchase';
  launchEditHasSiblings = false;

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

  syncLaunchModalModeUI();
  renderLaunchCardChips();
  renderLaunchPeopleChips();
  updateLaunchPreviews();
  openModal('modalLaunch');
  setTimeout(() => document.getElementById('launchAmount').focus(), 60);
}

function populateLaunchFormForEdit(entry, scope) {
  const siblings = entry.compra_id
    ? state.entries.filter((e) => e.compra_id === entry.compra_id)
    : [entry];
  const purchase = entry.compra_id
    ? state.purchases.find((p) => p.id === entry.compra_id)
    : null;

  launchEditScope = scope;

  // Garante que a categoria exista no select (caso contrário usa Outros)
  const catSel = document.getElementById('launchCategory');
  const catVal = (scope === 'purchase' && purchase ? purchase.categoria : entry.categoria) || 'Outros';
  const hasCat = Array.from(catSel.options).some((o) => o.value === catVal);
  catSel.value = hasCat ? catVal : 'Outros';

  if (scope === 'single') {
    const tipo = entry.tipo === 'estorno' || entry.valor_centavos < 0
      ? 'estorno'
      : (entry.tipo || 'compra');

    document.getElementById('launchAmount').value = formatMoneyPlain(Math.abs(entry.valor_centavos));
    document.getElementById('launchType').value = tipo;
    document.getElementById('launchDesc').value = entry.descricao || '';
    document.getElementById('launchDate').value = entry.data_compra || getTodayISO();
    document.getElementById('launchFirstComp').value = entry.competencia || currentComp;
    document.getElementById('launchInstallments').value = 1;

    launchSelectedCardId = entry.cartao_id || (state.cards[0] ? state.cards[0].id : null);
    launchSelectedPeopleIds = entry.pessoa_id ? [entry.pessoa_id] : [];
    launchSplitMode = 'equal';
    launchCustomValues = {};
  } else {
    // Reconstroi dados completos da compra (somando parcelas e cotas por pessoa)
    const totalsByPerson = new Map();
    let earliestComp = entry.competencia || currentComp;
    let maxParcelas = entry.total_parcelas || 1;

    siblings.forEach((s) => {
      const pid = s.pessoa_id;
      totalsByPerson.set(pid, (totalsByPerson.get(pid) || 0) + Math.abs(s.valor_centavos));
      if (s.competencia && s.competencia < earliestComp) earliestComp = s.competencia;
      if ((s.total_parcelas || 1) > maxParcelas) maxParcelas = s.total_parcelas;
    });

    const totalAbs = Array.from(totalsByPerson.values()).reduce((acc, v) => acc + v, 0);
    const tipo = (purchase && purchase.tipo)
      || (entry.tipo === 'estorno' || entry.valor_centavos < 0 ? 'estorno' : (entry.tipo || 'compra'));

    document.getElementById('launchAmount').value = formatMoneyPlain(totalAbs);
    document.getElementById('launchType').value = tipo;
    document.getElementById('launchDesc').value = (purchase && purchase.descricao) || entry.descricao || '';
    document.getElementById('launchDate').value = (purchase && purchase.data_compra) || entry.data_compra || getTodayISO();
    document.getElementById('launchFirstComp').value = (purchase && purchase.primeira_comp) || earliestComp;
    document.getElementById('launchInstallments').value = (purchase && purchase.total_parcelas) || maxParcelas;

    launchSelectedCardId = (purchase && purchase.cartao_id) || entry.cartao_id || (state.cards[0] ? state.cards[0].id : null);
    launchSelectedPeopleIds = Array.from(totalsByPerson.keys()).filter((pid) => Boolean(getPersonById(pid)));

    // Detecta se o rateio original era igual ou personalizado
    if (launchSelectedPeopleIds.length > 1) {
      const equalRef = splitEquallyCents(totalAbs, launchSelectedPeopleIds.length);
      const actualVals = launchSelectedPeopleIds.map((pid) => totalsByPerson.get(pid) || 0);
      const isEqual = actualVals.every((v, idx) => Math.abs(v - equalRef[idx]) <= 1);
      if (isEqual) {
        launchSplitMode = 'equal';
        launchCustomValues = {};
      } else {
        launchSplitMode = 'custom';
        launchCustomValues = {};
        launchSelectedPeopleIds.forEach((pid) => {
          launchCustomValues[pid] = formatMoneyPlain(totalsByPerson.get(pid) || 0);
        });
      }
    } else {
      launchSplitMode = 'equal';
      launchCustomValues = {};
    }
  }

  syncLaunchModalModeUI();
  renderLaunchCardChips();
  renderLaunchPeopleChips();
  updateLaunchPreviews();
}

function openEditLaunchModal(entryId) {
  const entry = state.entries.find((e) => e.id === entryId);
  if (!entry) {
    showToast('Lançamento não encontrado.');
    return;
  }

  const siblings = entry.compra_id
    ? state.entries.filter((e) => e.compra_id === entry.compra_id)
    : [entry];

  launchEditEntryId = entry.id;
  launchEditCompraId = entry.compra_id || null;
  launchEditHasSiblings = siblings.length > 1 || entry.total_parcelas > 1 || entry.rateio_total_pessoas > 1;

  const hintEl = document.getElementById('launchEditScopeHint');
  if (launchEditHasSiblings) {
    const parcInfo = entry.total_parcelas > 1 ? `Parcela ${entry.parcela_atual}/${entry.total_parcelas}` : 'Item único';
    const person = getPersonById(entry.pessoa_id);
    const personTxt = person ? ` (${person.nome})` : '';
    hintEl.textContent = `${parcInfo}${personTxt} • Escolha alterar toda a compra ou apenas este item.`;
  }

  document.getElementById('formLaunch').reset();
  populateLaunchFormForEdit(entry, 'purchase');
  openModal('modalLaunch');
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
  const isSingleEdit = Boolean(launchEditEntryId) && launchEditScope === 'single';
  const wrap = document.getElementById('launchPeopleChips');
  wrap.innerHTML = state.people.map((p) => `
    <button type="button" class="chip ${launchSelectedPeopleIds.includes(p.id) ? 'selected' : ''}" data-launch-person="${p.id}">
      ${escapeHtml(p.nome)}
    </button>
  `).join('');

  const toggle = document.getElementById('splitModeToggle');
  if (!isSingleEdit && launchSelectedPeopleIds.length > 1) {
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
  const isSingleEdit = Boolean(launchEditEntryId) && launchEditScope === 'single';
  const box = document.getElementById('customSplitContainer');
  if (isSingleEdit || launchSelectedPeopleIds.length <= 1 || launchSplitMode !== 'custom') {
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
  const isSingleEdit = Boolean(launchEditEntryId) && launchEditScope === 'single';
  const totalCents = parseMoneyToCents(document.getElementById('launchAmount').value);
  const firstComp = document.getElementById('launchFirstComp').value || currentComp;
  const instEl = document.getElementById('installmentPreview');

  if (isSingleEdit) {
    const entry = state.entries.find((e) => e.id === launchEditEntryId);
    const parcLabel = entry && entry.total_parcelas > 1
      ? `Parcela ${entry.parcela_atual}/${entry.total_parcelas}`
      : 'Item individual';
    instEl.textContent = `${parcLabel}: somente este lançamento será alterado na fatura de ${formatCompShort(firstComp)} (${formatMoney(totalCents)}).`;
  } else {
    const parcelas = Math.max(1, Math.min(36, Number(document.getElementById('launchInstallments').value) || 1));
    const lastComp = addMonths(firstComp, parcelas - 1);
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
  }

  const splitEl = document.getElementById('splitPreview');
  if (!launchSelectedPeopleIds.length) {
    splitEl.innerHTML = `<span class="text-danger">Selecione ao menos 1 pessoa.</span>`;
    return;
  }

  if (isSingleEdit || launchSelectedPeopleIds.length === 1) {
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

  // Tema (segue automaticamente o modo escuro do dispositivo, com opção de troca manual)
  const themeBtn = document.getElementById('btnThemeToggle');
  const themeColorMeta = document.querySelector('meta[name="theme-color"]');
  const systemDarkQuery = window.matchMedia('(prefers-color-scheme: dark)');

  function applyTheme(isDark) {
    document.body.classList.toggle('dark', isDark);
    themeBtn.textContent = isDark ? '☀️' : '🌙';
    if (themeColorMeta) {
      themeColorMeta.setAttribute('content', isDark ? '#111827' : '#4f46e5');
    }
  }

  const savedTheme = localStorage.getItem(THEME_KEY);
  applyTheme(savedTheme ? savedTheme === 'dark' : systemDarkQuery.matches);

  systemDarkQuery.addEventListener('change', (e) => {
    if (!localStorage.getItem(THEME_KEY)) {
      applyTheme(e.matches);
    }
  });

  themeBtn.addEventListener('click', () => {
    const nextIsDark = !document.body.classList.contains('dark');
    applyTheme(nextIsDark);
    if (nextIsDark === systemDarkQuery.matches) {
      localStorage.removeItem(THEME_KEY);
    } else {
      localStorage.setItem(THEME_KEY, nextIsDark ? 'dark' : 'light');
    }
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

  // Filtros de status e cartão na aba Pessoas
  document.getElementById('peopleStatusFilters').addEventListener('click', (e) => {
    const pill = e.target.closest('.pill');
    if (!pill) return;
    peopleStatusFilter = pill.dataset.status;
    document.querySelectorAll('#peopleStatusFilters .pill').forEach((p) => p.classList.toggle('active', p === pill));
    renderPeopleTab(getMonthSummary(currentComp));
  });

  document.getElementById('peopleCardFilter').addEventListener('change', (e) => {
    peopleCardFilter = e.target.value;
    renderPeopleTab(getMonthSummary(currentComp));
  });

  // Seletor de cartões dentro do Modal da Pessoa (Todos / 1 específico / combinação de alguns)
  document.getElementById('personCardChips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-person-card-chip]');
    if (!chip) return;
    const key = chip.dataset.personCardChip;
    const ctx = getPersonModalComputedData();
    if (!ctx) return;

    if (key === '__all__') {
      personModalSelectedCardIds = null;
    } else if (personModalSelectedCardIds === null) {
      // Estava em "Todos": clicar em um cartão isola apenas esse cartão
      personModalSelectedCardIds = [key];
    } else if (personModalSelectedCardIds.includes(key)) {
      const next = personModalSelectedCardIds.filter((k) => k !== key);
      personModalSelectedCardIds = next.length ? next : null;
    } else {
      const next = [...personModalSelectedCardIds, key];
      personModalSelectedCardIds = next.length >= ctx.allKeys.length ? null : next;
    }

    renderPersonDetailModal(true);
  });

  document.getElementById('chkIncludeGeneralPay').addEventListener('change', (e) => {
    personModalIncludeGeneralPayments = e.target.checked;
    renderPersonDetailModal(true);
  });

  document.getElementById('waGroupModeToggle').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    personModalGroupByCard = btn.dataset.waGroup === 'card';
    renderPersonDetailModal(false);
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

  // Interações do Modal de Novo / Editar Lançamento
  document.getElementById('launchEditScopeToggle').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn || !launchEditEntryId) return;
    const nextScope = btn.dataset.editScope;
    if (nextScope === launchEditScope) return;
    const entry = state.entries.find((x) => x.id === launchEditEntryId);
    if (!entry) return;
    populateLaunchFormForEdit(entry, nextScope);
  });

  document.getElementById('launchCardChips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-launch-card]');
    if (!chip) return;
    launchSelectedCardId = chip.dataset.launchCard;
    // Só recalcula competência automaticamente ao criar novo lançamento (evita mover mês acidentalmente na edição)
    if (!launchEditEntryId) {
      const card = getCardById(launchSelectedCardId);
      document.getElementById('launchFirstComp').value = suggestCompetence(
        document.getElementById('launchDate').value,
        card ? card.dia_fechamento : 10
      );
    }
    renderLaunchCardChips();
    updateLaunchPreviews();
  });

  document.getElementById('launchDate').addEventListener('change', (e) => {
    if (!launchEditEntryId) {
      const card = getCardById(launchSelectedCardId);
      document.getElementById('launchFirstComp').value = suggestCompetence(
        e.target.value,
        card ? card.dia_fechamento : 10
      );
    }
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
    const isSingleEdit = Boolean(launchEditEntryId) && launchEditScope === 'single';

    if (isSingleEdit) {
      // No modo "Apenas este item", seleciona exatamente 1 pessoa
      launchSelectedPeopleIds = [pid];
    } else if (launchSelectedPeopleIds.includes(pid)) {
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

  // Salvar Novo Lançamento ou Alterações
  document.getElementById('formLaunch').addEventListener('submit', (e) => {
    e.preventDefault();
    const totalCents = parseMoneyToCents(document.getElementById('launchAmount').value);
    const desc = document.getElementById('launchDesc').value.trim();
    const categoria = document.getElementById('launchCategory').value;
    const tipo = document.getElementById('launchType').value;
    const dataCompra = document.getElementById('launchDate').value;
    const firstComp = document.getElementById('launchFirstComp').value;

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

    // MODO 1: Editando apenas 1 item individual
    if (launchEditEntryId && launchEditScope === 'single') {
      const idx = state.entries.findIndex((x) => x.id === launchEditEntryId);
      if (idx < 0) {
        showToast('Lançamento não encontrado.');
        return;
      }
      const sign = tipo === 'estorno' ? -1 : 1;
      state.entries[idx] = {
        ...state.entries[idx],
        cartao_id: launchSelectedCardId,
        pessoa_id: launchSelectedPeopleIds[0],
        descricao: desc,
        categoria,
        tipo,
        data_compra: dataCompra,
        competencia: firstComp,
        valor_centavos: sign * Math.abs(totalCents)
      };

      // Atualiza valor_total da compra-mãe se ela existir
      const compraId = state.entries[idx].compra_id;
      if (compraId) {
        const pIdx = state.purchases.findIndex((p) => p.id === compraId);
        if (pIdx >= 0) {
          const sumEntries = state.entries
            .filter((x) => x.compra_id === compraId)
            .reduce((acc, x) => acc + x.valor_centavos, 0);
          state.purchases[pIdx].valor_total = sumEntries;
        }
      }

      launchEditEntryId = null;
      launchEditCompraId = null;
      saveState();
      closeModal('modalLaunch');
      renderAll();
      showToast('Lançamento atualizado!');
      return;
    }

    // MODO 2: Novo lançamento OU Edição da compra inteira
    const parcelas = Math.max(1, Math.min(36, Number(document.getElementById('launchInstallments').value) || 1));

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

    const wasEditing = Boolean(launchEditEntryId);
    const preservedCompraId = launchEditCompraId;

    if (wasEditing) {
      if (preservedCompraId) {
        state.entries = state.entries.filter((x) => x.compra_id !== preservedCompraId);
        state.purchases = state.purchases.filter((x) => x.id !== preservedCompraId);
      } else {
        state.entries = state.entries.filter((x) => x.id !== launchEditEntryId);
      }
    }

    createPurchaseInState(state, {
      purchase_id: preservedCompraId || undefined,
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

    launchEditEntryId = null;
    launchEditCompraId = null;
    saveState();
    if (!wasEditing) {
      currentComp = firstComp;
    }
    closeModal('modalLaunch');
    renderAll();

    if (wasEditing) {
      showToast(parcelas > 1 ? `Compra atualizada (${parcelas} parcelas)!` : 'Lançamento atualizado!');
    } else {
      showToast(parcelas > 1 ? `Lançamento salvo em ${parcelas} parcelas!` : 'Lançamento salvo!');
    }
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
    const ctx = getPersonModalComputedData();
    if (ctx && ctx.filteredBalance > 0) {
      document.getElementById('payAmount').value = formatMoneyPlain(ctx.filteredBalance);
    }
  });

  document.getElementById('formPayment').addEventListener('submit', (e) => {
    e.preventDefault();
    const cents = parseMoneyToCents(document.getElementById('payAmount').value);
    if (cents <= 0 || !activePersonModalId) {
      showToast('Informe um valor válido para o pagamento.');
      return;
    }

    const payCardId = document.getElementById('payCardId').value || null;
    const noteRaw = document.getElementById('payNote').value.trim();
    const defaultNote = payCardId ? `Pix (${getCardLabelByKey(payCardId)})` : 'Pix recebido';

    state.payments.push({
      id: uid('pay'),
      pessoa_id: activePersonModalId,
      competencia: currentComp,
      cartao_id: payCardId,
      data: document.getElementById('payDate').value || getTodayISO(),
      valor_centavos: cents,
      observacao: noteRaw || defaultNote
    });

    saveState();
    renderAll();
    document.getElementById('formPayment').classList.add('hidden');
    document.getElementById('payNote').value = '';
    renderPersonDetailModal(true);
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

    const personCardEl = e.target.closest('[data-open-person-card]');
    if (personCardEl) {
      const [pid, ckey] = personCardEl.dataset.openPersonCard.split('|');
      openPersonDetailModal(pid, ckey ? [ckey] : null);
      return;
    }

    const personEl = e.target.closest('[data-open-person]');
    if (personEl) {
      openPersonDetailModal(personEl.dataset.openPerson, null);
      return;
    }

    const editEntryBtn = e.target.closest('[data-edit-entry]');
    if (editEntryBtn) {
      openEditLaunchModal(editEntryBtn.dataset.editEntry);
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
      if (activePersonModalId) renderPersonDetailModal(true);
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
