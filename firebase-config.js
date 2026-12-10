/* =========================================================
   Configuração do Firebase — Cartões & Rateio - mal
   ---------------------------------------------------------
   1. Acesse https://console.firebase.google.com/
   2. Crie um projeto gratuito (plano Spark)
   3. Vá em "Configurações do projeto" > "Seus aplicativos" > Web (</>)
   4. Copie o objeto firebaseConfig e cole os valores abaixo.
   ========================================================= */

export const firebaseConfig = {
  apiKey: "AIzaSyBHV8mmQl08q7E5LRAFV4clsAdMJGztkto",
  authDomain: "meus-cartoes-5fc58.firebaseapp.com",
  projectId: "meus-cartoes-5fc58",
  storageBucket: "meus-cartoes-5fc58.firebasestorage.app",
  messagingSenderId: "813027319605",
  appId: "1:813027319605:web:099d09fdc19d9a9f50f67c",
  measurementId: "G-MHPM12E2E5"
};


/**
 * (Opcional) Lista de e-mails permitidos no front-end.
 * Exemplo: ["seu.email@gmail.com"]
 * Deixe vazio [] para permitir qualquer conta autenticada no seu Firebase.
 * IMPORTANTE: a segurança real no servidor fica no arquivo firestore.rules!
 */

export const ALLOWED_EMAILS = [
  "viniciusamado7@gmail.com",
  "igorlukas2004@gmail.com",
  "igluanne13@gmail.com"
];


export function isFirebaseConfigured() {
  return Boolean(
    firebaseConfig.apiKey &&
    firebaseConfig.projectId &&
    !firebaseConfig.apiKey.includes("COLE_SUA_API_KEY") &&
    !firebaseConfig.projectId.includes("SEU_PROJETO")
  );
}
