const test = require("node:test");
const assert = require("node:assert/strict");
const {
  DatabaseSync,
  closeBusinessDay,
  createServer,
  getDashboard,
  initializeDatabase,
  openAccount,
  postTransaction,
} = require("./server");

function createTestDatabase() {
  const db = new DatabaseSync(":memory:");
  initializeDatabase(db);
  return db;
}

test("seeds all four account types with balanced opening and activity ledgers", () => {
  const db = createTestDatabase();
  try {
    const dashboard = getDashboard(db);
    assert.deepEqual(dashboard.accounts.map((account) => account.accountType), ["1", "2", "3", "4"]);
    for (const account of dashboard.accounts) {
      const lastEntry = dashboard.transactions.find((entry) => entry.accountId === account.id);
      assert.equal(lastEntry.balanceAfter, account.balance);
    }
    assert.equal(dashboard.customer.customerNo, "C0000001");
  } finally {
    db.close();
  }
});

test("records deposits and withdrawals with the post-transaction balance", () => {
  const db = createTestDatabase();
  try {
    const request = {
      type: "deposit",
      fromAccountId: "001-1-1048291",
      amount: 5000,
      idempotencyKey: "test-deposit-0001",
    };
    postTransaction(db, request);
    const dashboard = getDashboard(db);
    const account = dashboard.accounts.find((item) => item.id === request.fromAccountId);
    const entry = dashboard.transactions.find((item) => item.transactionType === "deposit" && item.amount === 5000);
    assert.equal(account.balance, 1289500);
    assert.equal(entry.balanceAfter, account.balance);

    postTransaction(db, {
      type: "withdrawal",
      fromAccountId: request.fromAccountId,
      amount: 2500,
      idempotencyKey: "test-withdraw-0001",
    });
    const afterWithdrawal = getDashboard(db);
    assert.equal(afterWithdrawal.accounts.find((item) => item.id === request.fromAccountId).balance, 1287000);
  } finally {
    db.close();
  }
});

test("rejects overdrafts without changing account or ledger", () => {
  const db = createTestDatabase();
  try {
    const before = getDashboard(db);
    assert.throws(() => postTransaction(db, {
      type: "withdrawal",
      fromAccountId: "001-1-1048291",
      amount: 2000000,
      idempotencyKey: "test-overdraft-0001",
    }), { status: 409 });
    const after = getDashboard(db);
    assert.equal(after.accounts[0].balance, before.accounts[0].balance);
    assert.equal(after.transactions.length, before.transactions.length);
  } finally {
    db.close();
  }
});

test("transfers both ledger legs atomically and prevents idempotent duplicates", () => {
  const db = createTestDatabase();
  try {
    const request = {
      type: "transfer",
      fromAccountId: "001-1-1048291",
      toAccountId: "001-3-3142058",
      amount: 25000,
      idempotencyKey: "test-transfer-0001",
    };
    const result = postTransaction(db, request);
    assert.equal(postTransaction(db, request).duplicate, true);
    const dashboard = getDashboard(db);
    assert.equal(dashboard.accounts.find((item) => item.id === request.fromAccountId).balance, 1259500);
    assert.equal(dashboard.accounts.find((item) => item.id === request.toAccountId).balance, 325000);
    assert.equal(dashboard.transactions.filter((item) => item.transactionId === result.transactionId).length, 2);
    assert.throws(() => postTransaction(db, { ...request, amount: 26000 }), { status: 409 });
  } finally {
    db.close();
  }
});

test("opens an account using the selected product and currency", () => {
  const db = createTestDatabase();
  try {
    const created = openAccount(db, { accountType: "4" });
    const dashboard = getDashboard(db);
    const account = dashboard.accounts.find((item) => item.id === created.id);
    assert.equal(account.currency, "USD");
    assert.equal(account.balance, 0);
    assert.equal(dashboard.accounts.length, 5);
  } finally {
    db.close();
  }
});

test("daily close calculates interest once per business date", () => {
  const db = createTestDatabase();
  try {
    const result = closeBusinessDay(db, "2099-12-30");
    assert.equal(result.processedAccounts, 4);
    assert.throws(() => closeBusinessDay(db, "2099-12-30"), { status: 409 });
    const dashboard = getDashboard(db);
    const ordinary = dashboard.accounts.find((item) => item.accountType === "1");
    assert.equal(ordinary.balance, 1284503);
    assert.ok(dashboard.transactions.some((item) => item.transactionType === "interest"));
  } finally {
    db.close();
  }
});

test("HTTP API returns the dashboard and commits transaction requests", async () => {
  const db = createTestDatabase();
  const server = createServer(db);
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const initialResponse = await fetch(`${baseUrl}/api/dashboard`);
    assert.equal(initialResponse.status, 200);
    const initial = await initialResponse.json();
    assert.equal(initial.accounts.length, 4);

    const transactionResponse = await fetch(`${baseUrl}/api/transactions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "deposit",
        fromAccountId: "001-1-1048291",
        amount: 1000,
        idempotencyKey: "http-test-deposit-01",
      }),
    });
    assert.equal(transactionResponse.status, 201);
    const updated = await (await fetch(`${baseUrl}/api/dashboard`)).json();
    assert.equal(updated.accounts.find((account) => account.id === "001-1-1048291").balance, 1285500);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    db.close();
  }
});
