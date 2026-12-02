const ACCOUNT_TYPES = {
  "1": "普通預金",
  "2": "定期預金",
  "3": "当座預金",
  "4": "外貨預金",
};

const yen = new Intl.NumberFormat("ja-JP", { style: "currency", currency: "JPY", maximumFractionDigits: 0 });
const usd = new Intl.NumberFormat("ja-JP", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const shortDate = new Intl.DateTimeFormat("ja-JP", { month: "numeric", day: "numeric" });
const accountList = document.querySelector("#account-list");
const transactionList = document.querySelector("#transaction-list");
const accountFilter = document.querySelector("#account-filter");
const transactionAccount = document.querySelector("#transaction-account");
const transferTarget = document.querySelector("#transfer-target");
const transferTargetGroup = document.querySelector("#transfer-target-group");
const transactionDialog = document.querySelector("#transaction-dialog");
const transactionForm = document.querySelector("#transaction-form");
const amountInput = document.querySelector("#transaction-amount");
const transactionMemo = document.querySelector("#transaction-memo");
const errorMessage = document.querySelector("#form-error");
const accountDialog = document.querySelector("#account-dialog");
const accountForm = document.querySelector("#account-form");
let dashboard;
let activeAccountId = null;
let transactionType = "deposit";
let pendingTransactionKey = null;
let toastTimer;

function formatMoney(amount, currency) {
  return (currency === "USD" ? usd : yen).format(amount);
}

async function api(url, options = {}) {
  let response;
  try {
    response = await fetch(url, {
      ...options,
      headers: { "Content-Type": "application/json", ...options.headers },
    });
  } catch (error) {
    throw new Error("デモサーバーに接続できません。node server.js を起動して再読み込みしてください。", { cause: error });
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `リクエストに失敗しました（${response.status}）。`);
  return result;
}

async function loadDashboard() {
  dashboard = await api("/api/dashboard");
  if (!activeAccountId || !dashboard.accounts.some((account) => account.id === activeAccountId)) {
    activeAccountId = dashboard.accounts[0]?.id ?? null;
  }
  render();
}

function escapeHtml(value) {
  const element = document.createElement("span");
  element.textContent = String(value ?? "");
  return element.innerHTML;
}

function renderSummary() {
  const yenAccounts = dashboard.accounts.filter((account) => account.currency === "JPY");
  const yenTotal = yenAccounts.reduce((sum, account) => sum + account.balance, 0);
  const usdTotal = dashboard.accounts
    .filter((account) => account.currency === "USD")
    .reduce((sum, account) => sum + account.balance, 0);
  document.querySelector("#total-balance").textContent = yen.format(yenTotal);
  document.querySelector("#account-count").innerHTML = `${dashboard.accounts.length}<small> 口座</small>`;
  document.querySelector("#monthly-deposits").textContent = yen.format(dashboard.monthlyDepositsJPY);
  document.querySelector("#foreign-balance").textContent = usd.format(usdTotal);
}

function renderCustomer() {
  const { customer } = dashboard;
  const surname = customer.fullName.split(/\s+/)[0];
  document.querySelector("#welcome-name").textContent = surname;
  document.querySelector("#profile-name").textContent = customer.fullName;
  document.querySelector(".avatar").textContent = customer.fullName.charAt(0);
  document.querySelector("#customer-number").textContent = customer.customerNo;
  document.querySelector("#customer-full-name").textContent = customer.fullName;
  document.querySelector("#customer-kana").textContent = customer.kanaName;
  document.querySelector("#customer-birth").textContent = customer.birthDate;
  document.querySelector("#customer-postal").textContent = customer.postalCode;
  document.querySelector("#customer-address").textContent = customer.address;
  document.querySelector("#customer-phone").textContent = customer.phoneNumber;
  document.querySelector("#customer-email").textContent = customer.emailAddress;
}

function fillAccountSelect(select, selectedValue, compatibleCurrency) {
  select.replaceChildren();
  const accounts = dashboard.accounts.filter((account) => !compatibleCurrency || account.currency === compatibleCurrency);
  for (const account of accounts) {
    const option = document.createElement("option");
    option.value = account.id;
    option.textContent = `${account.typeName}（${account.branchNo}・${account.accountNo}）`;
    select.append(option);
  }
  if (accounts.some((account) => account.id === selectedValue)) select.value = selectedValue;
  else if (accounts[0]) select.value = accounts[0].id;
}

function renderAccounts() {
  accountList.replaceChildren();
  for (const account of dashboard.accounts) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = `account-card${account.id === activeAccountId ? " selected" : ""}`;
    card.setAttribute("aria-pressed", String(account.id === activeAccountId));
    card.setAttribute("aria-label", `${account.typeName}、残高 ${formatMoney(account.balance, account.currency)}。クリックして取引履歴を絞り込む`);
    const rate = `${(account.annualRate * 100).toFixed(2)}%`;
    const icon = account.currency === "USD" ? "$" : account.accountType === "2" ? "◷" : "¥";
    card.innerHTML = `
      <div class="account-top">
        <div class="account-kind">
          <span class="account-icon${account.accountType === "2" ? " term" : ""}" aria-hidden="true">${icon}</span>
          <div><p class="account-type">${escapeHtml(account.typeName)}</p><p class="account-branch">${escapeHtml(account.branchNo)} 支店・${escapeHtml(account.currency)}</p></div>
        </div>
        <span class="account-status">${account.status === "active" ? "有効" : escapeHtml(account.status)}</span>
      </div>
      <p class="account-balance">${formatMoney(account.balance, account.currency)}</p>
      <div class="account-bottom"><span class="account-number">${escapeHtml(account.accountNo)} ・科目 ${escapeHtml(account.accountType)}</span><span>年 ${rate}</span></div>`;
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
  const selectedFilter = accountFilter.value;
  accountFilter.replaceChildren();
  const allOption = document.createElement("option");
  allOption.value = "all";
  allOption.textContent = "すべての口座";
  accountFilter.append(allOption);
  for (const account of dashboard.accounts) {
    const option = document.createElement("option");
    option.value = account.id;
    option.textContent = `${account.typeName}（${account.branchNo}・${account.accountNo}）`;
    accountFilter.append(option);
  }
  accountFilter.value = dashboard.accounts.some((account) => account.id === selectedFilter)
    ? selectedFilter
    : "all";
  fillAccountSelect(transactionAccount, transactionAccount.value, null);
}

function renderTransactions() {
  const selectedId = accountFilter.value;
  const transactions = dashboard.transactions
    .filter((item) => selectedId === "all" || item.accountId === selectedId)
    .sort((a, b) => new Date(b.date) - new Date(a.date));
  transactionList.replaceChildren();
  document.querySelector("#empty-state").hidden = transactions.length > 0;

  for (const item of transactions) {
    const account = dashboard.accounts.find((entry) => entry.id === item.accountId);
    if (!account) continue;
    const row = document.createElement("div");
    row.className = "transaction-row";
    const time = new Intl.DateTimeFormat("ja-JP", { hour: "2-digit", minute: "2-digit" }).format(new Date(item.date));
    const sign = item.direction === "deposit" ? "+" : "−";
    const symbol = item.direction === "deposit" ? "↓" : "↗";
    const typeLabels = {
      opening: "開始残高",
      deposit: "入金",
      withdrawal: "出金",
      transfer: "口座間振替",
      interest: "利息",
    };
    const title = item.transactionType === "transfer" ? `口座間振替：${item.memo}` : item.memo;
    row.innerHTML = `
      <div class="transaction-description">
        <span class="transaction-symbol ${item.direction}" aria-hidden="true">${symbol}</span>
        <div><div class="transaction-title">${escapeHtml(title)}</div><div class="transaction-subtitle">${typeLabels[item.transactionType] || "取引"} ・ ${escapeHtml(item.typeName)}</div></div>
      </div>
      <span class="transaction-account">${escapeHtml(item.typeName)}・${escapeHtml(item.branchNo)}</span>
      <span class="transaction-date">${shortDate.format(new Date(item.date))} <span class="transaction-time">${time}</span></span>
      <span class="transaction-amount ${item.direction}">${sign}${formatMoney(item.amount, account.currency)}</span>
      <span class="transaction-balance">${formatMoney(item.balanceAfter, account.currency)}</span>`;
    transactionList.append(row);
  }
}

function render() {
  renderCustomer();
  renderSummary();
  renderAccountOptions();
  renderAccounts();
  renderTransactions();
}

function showToast(message) {
  const toast = document.querySelector("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove("show"), 3200);
}

function openTransaction(type) {
  transactionType = type;
  pendingTransactionKey = crypto.randomUUID();
  const isDeposit = type === "deposit";
  const isTransfer = type === "transfer";
  document.querySelector("#dialog-title").textContent = isDeposit ? "入金する" : isTransfer ? "口座間振替" : "出金する";
  document.querySelector("#source-account-label").textContent = isTransfer ? "振替元の口座" : "入出金する口座";
  document.querySelector("#dialog-description").textContent = isTransfer
    ? "同一通貨のご本人名義口座間で振替します。"
    : "デモデータベースの口座残高と取引明細を更新します。";
  document.querySelector("#dialog-icon").textContent = isDeposit ? "＋" : isTransfer ? "⇄" : "−";
  document.querySelector("#submit-transaction").textContent = isDeposit ? "入金を確定する" : isTransfer ? "振替を確定する" : "出金を確定する";
  transactionAccount.value = activeAccountId ?? dashboard.accounts[0]?.id ?? "";
  transactionMemo.value = "";
  errorMessage.textContent = "";
  transferTargetGroup.hidden = !isTransfer;
  updateTransferTargets();
  transactionDialog.showModal();
  amountInput.focus();
}

function updateTransferTargets() {
  const source = dashboard.accounts.find((account) => account.id === transactionAccount.value);
  const compatible = dashboard.accounts.filter((account) => source && account.currency === source.currency && account.id !== source.id);
  fillAccountSelect(transferTarget, transferTarget.value, source?.currency);
  for (const option of [...transferTarget.options]) {
    if (option.value === source?.id) option.remove();
  }
  if (compatible.length) transferTarget.value = compatible.some((account) => account.id === transferTarget.value)
    ? transferTarget.value
    : compatible[0].id;
}

function invalidatePendingKey() {
  pendingTransactionKey = crypto.randomUUID();
}

document.querySelector("#open-deposit").addEventListener("click", () => openTransaction("deposit"));
document.querySelector("#open-withdrawal").addEventListener("click", () => openTransaction("withdrawal"));
document.querySelector("#open-transfer").addEventListener("click", () => openTransaction("transfer"));
document.querySelector("#close-dialog").addEventListener("click", () => transactionDialog.close());
transactionDialog.addEventListener("click", (event) => {
  if (event.target === transactionDialog) transactionDialog.close();
});
transactionAccount.addEventListener("change", () => {
  pendingTransactionKey = crypto.randomUUID();
  updateTransferTargets();
});
accountFilter.addEventListener("change", () => {
  activeAccountId = accountFilter.value === "all" ? null : accountFilter.value;
  renderAccounts();
  renderTransactions();
});
for (const input of [amountInput, transferTarget, transactionMemo]) {
  input.addEventListener("input", invalidatePendingKey);
  input.addEventListener("change", invalidatePendingKey);
}

transactionForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  errorMessage.textContent = "";
  const request = {
    type: transactionType,
    fromAccountId: transactionAccount.value,
    toAccountId: transactionType === "transfer" ? transferTarget.value : undefined,
    amount: Number(amountInput.value),
    memo: transactionMemo.value.trim(),
    idempotencyKey: pendingTransactionKey,
  };
  try {
    await api("/api/transactions", { method: "POST", body: JSON.stringify(request) });
    const sourceAccount = dashboard.accounts.find((account) => account.id === request.fromAccountId);
    await loadDashboard();
    transactionDialog.close();
    showToast(request.type === "transfer" ? "口座間振替を記録しました。" : `${formatMoney(request.amount, sourceAccount.currency)}の取引を記録しました。`);
  } catch (error) {
    errorMessage.textContent = error.message;
  }
});

document.querySelector("#open-account").addEventListener("click", () => {
  document.querySelector("#account-form-error").textContent = "";
  accountDialog.showModal();
});
document.querySelector("#close-account-dialog").addEventListener("click", () => accountDialog.close());
accountDialog.addEventListener("click", (event) => {
  if (event.target === accountDialog) accountDialog.close();
});
accountForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const error = document.querySelector("#account-form-error");
  error.textContent = "";
  try {
    const result = await api("/api/accounts", {
      method: "POST",
      body: JSON.stringify({ accountType: document.querySelector("#new-account-type").value }),
    });
    await loadDashboard();
    activeAccountId = result.id;
    render();
    accountDialog.close();
    showToast(`口座番号 ${result.accountNo} を開設しました。`);
  } catch (requestError) {
    error.textContent = requestError.message;
  }
});

document.querySelector("#run-batch").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const result = await api("/api/batch/close", {
      method: "POST",
      body: JSON.stringify({}),
    });
    await loadDashboard();
    showToast(`${result.businessDate} の日次締めを完了しました（${result.processedAccounts}口座）。`);
  } catch (error) {
    showToast(error.message);
  } finally {
    button.disabled = false;
  }
});

document.querySelector("#view-accounts").addEventListener("click", () => {
  document.querySelector("#accounts").scrollIntoView({ behavior: "smooth" });
});
document.querySelectorAll(".nav-link").forEach((link) => {
  link.addEventListener("click", () => {
    document.querySelectorAll(".nav-link").forEach((item) => item.classList.remove("active"));
    link.classList.add("active");
  });
});

loadDashboard().catch((error) => {
  document.querySelector("#total-balance").textContent = "—";
  showToast(error.message);
});
