const STORAGE_KEY = "mizu-bank-demo-v1";

const initialState = {
  accounts: [
    { id: "ordinary", type: "普通預金", branch: "青山支店", number: "1048291", balance: 1284500, rate: "年 0.10%" },
    { id: "savings", type: "定期預金", branch: "青山支店", number: "2093716", balance: 800000, rate: "年 0.30%" },
  ],
  transactions: [
    { id: "seed-1", accountId: "ordinary", title: "給与振込", detail: "お給料", type: "deposit", amount: 320000, date: offsetDate(-1, 9, 12) },
    { id: "seed-2", accountId: "ordinary", title: "スーパーマーケット", detail: "Visaデビット", type: "withdrawal", amount: 6480, date: offsetDate(-1, 16, 42) },
    { id: "seed-3", accountId: "ordinary", title: "電気料金", detail: "口座振替", type: "withdrawal", amount: 8240, date: offsetDate(-3, 10, 5) },
    { id: "seed-4", accountId: "savings", title: "定期預金預入", detail: "口座振替", type: "deposit", amount: 100000, date: offsetDate(-5, 14, 20) },
  ],
};

function offsetDate(days, hours, minutes) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  date.setHours(hours, minutes, 0, 0);
  return date.toISOString();
}

function loadState() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (!saved) return structuredClone(initialState);
    const state = JSON.parse(saved);
    if (!Array.isArray(state.accounts) || !Array.isArray(state.transactions)) throw new Error("保存データの形式が正しくありません");
    return state;
  } catch (error) {
    console.error("口座データを読み込めませんでした:", error);
    return structuredClone(initialState);
  }
}

let state = loadState();
let activeAccountId = state.accounts[0]?.id ?? null;
let transactionType = "deposit";
let toastTimer;

const yen = new Intl.NumberFormat("ja-JP", { style: "currency", currency: "JPY", maximumFractionDigits: 0 });
const shortDate = new Intl.DateTimeFormat("ja-JP", { month: "numeric", day: "numeric" });
const accountList = document.querySelector("#account-list");
const transactionList = document.querySelector("#transaction-list");
const accountFilter = document.querySelector("#account-filter");
const transactionAccount = document.querySelector("#transaction-account");
const dialog = document.querySelector("#transaction-dialog");
const form = document.querySelector("#transaction-form");
const amountInput = document.querySelector("#transaction-amount");
const errorMessage = document.querySelector("#form-error");

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function getAccount(accountId) {
  return state.accounts.find((account) => account.id === accountId);
}

function renderSummary() {
  const total = state.accounts.reduce((sum, account) => sum + account.balance, 0);
  const now = new Date();
  const monthlyDeposits = state.transactions
    .filter((item) => item.type === "deposit")
    .filter((item) => {
      const date = new Date(item.date);
      return date.getMonth() === now.getMonth() && date.getFullYear() === now.getFullYear();
    })
    .reduce((sum, item) => sum + item.amount, 0);

  document.querySelector("#total-balance").textContent = yen.format(total);
  document.querySelector("#account-count").innerHTML = `${state.accounts.length}<small> 口座</small>`;
  document.querySelector("#monthly-deposits").textContent = yen.format(monthlyDeposits);
}

function renderAccounts() {
  accountList.replaceChildren();
  for (const account of state.accounts) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = `account-card${account.id === activeAccountId ? " selected" : ""}`;
    card.setAttribute("aria-pressed", String(account.id === activeAccountId));
    card.setAttribute("aria-label", `${account.type}、残高 ${yen.format(account.balance)}。クリックして取引履歴を絞り込む`);
    const iconClass = account.type === "定期預金" ? "account-icon term" : "account-icon";
    card.innerHTML = `
      <div class="account-top">
        <div class="account-kind">
          <span class="${iconClass}" aria-hidden="true">${account.type === "定期預金" ? "◷" : "¥"}</span>
          <div><p class="account-type">${account.type}</p><p class="account-branch">${account.branch}</p></div>
        </div>
        <span class="account-status">有効</span>
      </div>
      <p class="account-balance">${yen.format(account.balance)}</p>
      <div class="account-bottom"><span class="account-number">•••• ${account.number.slice(-4)}</span><span>${account.rate}</span></div>`;
    card.addEventListener("click", () => {
      activeAccountId = activeAccountId === account.id ? null : account.id;
      accountFilter.value = activeAccountId ?? "all";
      renderAccounts();
      renderTransactions();
    });
    accountList.append(card);
  }
}

function renderAccountOptions() {
  for (const account of state.accounts) {
    const option = document.createElement("option");
    option.value = account.id;
    option.textContent = `${account.type}（${account.branch}・${account.number}）`;
    transactionAccount.append(option);

    const filterOption = option.cloneNode(true);
    accountFilter.append(filterOption);
  }
}

function renderTransactions() {
  const selectedId = accountFilter.value;
  const transactions = [...state.transactions]
    .filter((item) => selectedId === "all" || item.accountId === selectedId)
    .sort((a, b) => new Date(b.date) - new Date(a.date));
  transactionList.replaceChildren();
  document.querySelector("#empty-state").hidden = transactions.length > 0;

  for (const item of transactions) {
    const account = getAccount(item.accountId);
    if (!account) continue;
    const row = document.createElement("div");
    row.className = "transaction-row";
    const time = new Intl.DateTimeFormat("ja-JP", { hour: "2-digit", minute: "2-digit" }).format(new Date(item.date));
    const sign = item.type === "deposit" ? "+" : "−";
    const symbol = item.type === "deposit" ? "↓" : "↗";
    row.innerHTML = `
      <div class="transaction-description">
        <span class="transaction-symbol ${item.type}" aria-hidden="true">${symbol}</span>
        <div><div class="transaction-title">${escapeHtml(item.title)}</div><div class="transaction-subtitle">${escapeHtml(item.detail)}</div></div>
      </div>
      <span class="transaction-account">${escapeHtml(account.type)}・${escapeHtml(account.branch)}</span>
      <span class="transaction-date">${shortDate.format(new Date(item.date))} <span class="transaction-time">${time}</span></span>
      <span class="transaction-amount ${item.type}">${sign}${yen.format(item.amount)}</span>`;
    transactionList.append(row);
  }
}

function escapeHtml(value) {
  const element = document.createElement("span");
  element.textContent = String(value);
  return element.innerHTML;
}

function render() {
  renderSummary();
  renderAccounts();
  renderTransactions();
}

function openTransaction(type) {
  transactionType = type;
  const isDeposit = type === "deposit";
  document.querySelector("#dialog-title").textContent = isDeposit ? "入金する" : "出金する";
  document.querySelector("#dialog-description").textContent = isDeposit
    ? "デモ口座に入金を記録します。"
    : "デモ口座から出金を記録します。";
  document.querySelector("#dialog-icon").textContent = isDeposit ? "＋" : "−";
  document.querySelector("#submit-transaction").textContent = isDeposit ? "入金を確定する" : "出金を確定する";
  transactionAccount.value = activeAccountId ?? state.accounts[0]?.id ?? "";
  amountInput.value = "";
  errorMessage.textContent = "";
  dialog.showModal();
  amountInput.focus();
}

document.querySelector("#open-deposit").addEventListener("click", () => openTransaction("deposit"));
document.querySelector("#open-withdrawal").addEventListener("click", () => openTransaction("withdrawal"));
document.querySelector("#close-dialog").addEventListener("click", () => dialog.close());
dialog.addEventListener("click", (event) => {
  if (event.target === dialog) dialog.close();
});
accountFilter.addEventListener("change", () => {
  activeAccountId = accountFilter.value === "all" ? null : accountFilter.value;
  renderAccounts();
  renderTransactions();
});
document.querySelector("#view-accounts").addEventListener("click", () => {
  document.querySelector("#accounts").scrollIntoView({ behavior: "smooth" });
});
document.querySelectorAll('.nav-link[href="#overview"], .nav-link[href="#accounts"], .nav-link[href="#transactions"]').forEach((link) => {
  link.addEventListener("click", () => {
    document.querySelectorAll(".nav-link").forEach((item) => item.classList.remove("active"));
    link.classList.add("active");
  });
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const account = getAccount(transactionAccount.value);
  const amount = Number(amountInput.value);
  if (!account) {
    errorMessage.textContent = "口座を選択してください。";
    return;
  }
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    errorMessage.textContent = "1円以上の金額を入力してください。";
    return;
  }
  if (transactionType === "withdrawal" && amount > account.balance) {
    errorMessage.textContent = "残高が不足しています。金額を確認してください。";
    return;
  }

  account.balance += transactionType === "deposit" ? amount : -amount;
  state.transactions.push({
    id: crypto.randomUUID(),
    accountId: account.id,
    title: transactionType === "deposit" ? "デモ入金" : "デモ出金",
    detail: "アプリ内の操作",
    type: transactionType,
    amount,
    date: new Date().toISOString(),
  });
  saveState();
  activeAccountId = account.id;
  accountFilter.value = account.id;
  render();
  dialog.close();
  showToast(`${yen.format(amount)}を${transactionType === "deposit" ? "入金" : "出金"}しました`);
});

function showToast(message) {
  const toast = document.querySelector("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove("show"), 2800);
}

renderAccountOptions();
render();
