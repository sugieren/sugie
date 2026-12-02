const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const ROOT = __dirname;
const DB_PATH = process.env.BANK_DEMO_DB || path.join(ROOT, "bank_demo.sqlite");
const PORT = Number(process.env.PORT || 8000);
const ACCOUNT_TYPES = {
  "1": { name: "普通預金", currency: "JPY" },
  "2": { name: "定期預金", currency: "JPY" },
  "3": { name: "当座預金", currency: "JPY" },
  "4": { name: "外貨預金", currency: "USD" },
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function isoDaysAgo(days, hour, minute) {
  const date = new Date();
  date.setDate(date.getDate() - days);
  date.setHours(hour, minute, 0, 0);
  return date.toISOString();
}

function initializeDatabase(db) {
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(fs.readFileSync(path.join(ROOT, "schema.sql"), "utf8"));
  const customerExists = db.prepare("SELECT 1 FROM customer_master LIMIT 1").get();
  if (customerExists) return;

  db.exec("BEGIN IMMEDIATE");
  try {
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO customer_master
        (customer_no, full_name, kana_name, gender, birth_date, postal_code, address,
         phone_number, email_address, identity_verified, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("C0000001", "佐藤 美咲", "サトウ ミサキ", "2", "1995-06-15", "1070062",
      "東京都港区南青山1-2-3", "03-0000-0000", "misaki@example.invalid", 1, now);

    const addRate = db.prepare(`
      INSERT INTO product_interest_rate
        (account_type, effective_from, effective_to, annual_rate, currency, fee)
      VALUES (?, ?, NULL, ?, ?, 0)
    `);
    addRate.run("1", "2020-01-01", 0.001, "JPY");
    addRate.run("2", "2020-01-01", 0.003, "JPY");
    addRate.run("3", "2020-01-01", 0, "JPY");
    addRate.run("4", "2020-01-01", 0.005, "USD");

    const addAccount = db.prepare(`
      INSERT INTO account_master
        (branch_no, account_type, account_no, customer_no, product_effective_from,
         balance, currency, status, opened_at, version)
      VALUES ('001', ?, ?, 'C0000001', '2020-01-01', ?, ?, 'active', ?, 0)
    `);
    const accounts = [
      { type: "1", number: "1048291", balance: 979220, currency: "JPY", opening: 979220 },
      { type: "2", number: "2093716", balance: 700000, currency: "JPY", opening: 700000 },
      { type: "3", number: "3142058", balance: 300000, currency: "JPY", opening: 300000 },
      { type: "4", number: "4286710", balance: 1200, currency: "USD", opening: 1200 },
    ];

    const insertHeader = db.prepare(`
      INSERT INTO transaction_header
        (transaction_id, idempotency_key, request_fingerprint, transaction_type, amount, memo, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const insertDetail = db.prepare(`
      INSERT INTO transaction_detail
        (transaction_id, branch_no, account_type, account_no, direction, amount, balance_after, created_at)
      VALUES (?, '001', ?, ?, ?, ?, ?, ?)
    `);
    const setBalance = db.prepare(`
      UPDATE account_master SET balance = ?, version = version + 1
      WHERE branch_no = '001' AND account_type = ? AND account_no = ?
    `);

    for (const account of accounts) {
      addAccount.run(account.type, account.number, account.balance, account.currency, now);
      insertHeader.run(randomUUID(), `seed-opening-${account.type}`, "seed", "opening", account.opening,
        "初期残高", isoDaysAgo(30, 8, 0));
      insertDetail.run(db.prepare("SELECT transaction_id FROM transaction_header WHERE idempotency_key = ?")
        .get(`seed-opening-${account.type}`).transaction_id,
      account.type, account.number, "deposit", account.opening, account.opening, isoDaysAgo(30, 8, 0));
    }

    function seedMovement(accountType, accountNo, direction, amount, memo, idempotencyKey, daysAgo, hour, minute) {
      const current = db.prepare(`
        SELECT balance FROM account_master WHERE branch_no = '001' AND account_type = ? AND account_no = ?
      `).get(accountType, accountNo).balance;
      const balanceAfter = current + (direction === "deposit" ? amount : -amount);
      const createdAt = isoDaysAgo(daysAgo, hour, minute);
      const transactionId = randomUUID();
      insertHeader.run(transactionId, idempotencyKey, "seed", direction, amount, memo, createdAt);
      setBalance.run(balanceAfter, accountType, accountNo);
      insertDetail.run(transactionId, accountType, accountNo, direction, amount, balanceAfter, createdAt);
    }

    seedMovement("1", "1048291", "withdrawal", 8240, "電気料金", "seed-power", 3, 10, 5);
    seedMovement("1", "1048291", "deposit", 320000, "給与振込", "seed-salary", 1, 9, 12);
    seedMovement("1", "1048291", "withdrawal", 6480, "スーパーマーケット", "seed-market", 1, 16, 42);
    seedMovement("2", "2093716", "deposit", 100000, "定期預金預入", "seed-term-deposit", 5, 14, 20);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function accountId(account) {
  return `${account.branch_no}-${account.account_type}-${account.account_no}`;
}

function parseAccountId(id) {
  const parts = String(id || "").split("-");
  if (parts.length !== 3 || !/^\d{3}$/.test(parts[0]) || !/^[1-4]$/.test(parts[1]) || !/^\d{7}$/.test(parts[2])) {
    throw new HttpError(400, "口座を正しく選択してください。");
  }
  return parts;
}

function getAccount(db, id) {
  const [branchNo, type, number] = parseAccountId(id);
  const account = db.prepare(`
    SELECT a.*, p.annual_rate, p.fee
    FROM account_master a
    JOIN product_interest_rate p
      ON p.account_type = a.account_type AND p.effective_from = a.product_effective_from
    WHERE a.branch_no = ? AND a.account_type = ? AND a.account_no = ?
  `).get(branchNo, type, number);
  if (!account) throw new HttpError(404, "口座が見つかりません。");
  if (account.status !== "active") throw new HttpError(409, "この口座は現在利用できません。");
  return account;
}

function getDashboard(db) {
  const customer = db.prepare(`
    SELECT customer_no AS customerNo, full_name AS fullName, kana_name AS kanaName,
      gender, birth_date AS birthDate, postal_code AS postalCode, address,
      phone_number AS phoneNumber, email_address AS emailAddress, identity_verified AS identityVerified
    FROM customer_master LIMIT 1
  `).get();
  const accounts = db.prepare(`
    SELECT a.branch_no AS branchNo, a.account_type AS accountType, a.account_no AS accountNo,
      a.customer_no AS customerNo, a.balance, a.currency, a.status, a.opened_at AS openedAt,
      a.version, p.annual_rate AS annualRate, p.fee
    FROM account_master a
    JOIN product_interest_rate p
      ON p.account_type = a.account_type AND p.effective_from = a.product_effective_from
    WHERE a.customer_no = ?
    ORDER BY a.account_type, a.account_no
  `).all(customer.customerNo).map((account) => ({
    ...account,
    id: accountId({ branch_no: account.branchNo, account_type: account.accountType, account_no: account.accountNo }),
    typeName: ACCOUNT_TYPES[account.accountType].name,
  }));
  const transactions = db.prepare(`
    SELECT h.transaction_id AS transactionId, h.transaction_type AS transactionType,
      h.memo, h.created_at AS date, d.branch_no AS branchNo, d.account_type AS accountType,
      d.account_no AS accountNo, d.direction, d.amount, d.balance_after AS balanceAfter
    FROM transaction_detail d
    JOIN transaction_header h ON h.transaction_id = d.transaction_id
    ORDER BY h.created_at DESC, d.detail_id DESC
    LIMIT 100
  `).all().map((item) => ({
    ...item,
    accountId: `${item.branchNo}-${item.accountType}-${item.accountNo}`,
    typeName: ACCOUNT_TYPES[item.accountType].name,
  }));
  const monthPrefix = new Date().toISOString().slice(0, 7);
  const monthlyDepositsJPY = db.prepare(`
    SELECT COALESCE(SUM(d.amount), 0) AS total
    FROM transaction_detail d
    JOIN transaction_header h ON h.transaction_id = d.transaction_id
    JOIN account_master a
      ON a.branch_no = d.branch_no AND a.account_type = d.account_type AND a.account_no = d.account_no
    WHERE d.direction = 'deposit' AND h.transaction_type != 'opening' AND a.currency = 'JPY'
      AND substr(h.created_at, 1, 7) = ?
  `).get(monthPrefix).total;
  return { customer, accounts, transactions, monthlyDepositsJPY };
}

function fingerprint(request) {
  const normalized = JSON.stringify({
    type: request.type,
    fromAccountId: request.fromAccountId,
    toAccountId: request.toAccountId || "",
    amount: request.amount,
    memo: request.memo || "",
  });
  return createHash("sha256").update(normalized).digest("hex");
}

function postTransaction(db, request) {
  const type = request.type;
  const amount = request.amount;
  const idempotencyKey = String(request.idempotencyKey || "");
  if (!["deposit", "withdrawal", "transfer"].includes(type)) throw new HttpError(400, "取引種別が正しくありません。");
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new HttpError(400, "1以上の整数を入力してください。");
  if (!/^[\w-]{8,100}$/.test(idempotencyKey)) throw new HttpError(400, "取引IDを正しく生成できませんでした。");
  const memo = String(request.memo || (type === "transfer" ? "口座間振替" : type === "deposit" ? "デモ入金" : "デモ出金"));
  if (memo.length > 80) throw new HttpError(400, "摘要は80文字以内で入力してください。");
  const requestFingerprint = fingerprint({ ...request, memo });

  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = db.prepare(`
      SELECT transaction_id AS transactionId, request_fingerprint AS requestFingerprint
      FROM transaction_header WHERE idempotency_key = ?
    `).get(idempotencyKey);
    if (existing) {
      if (existing.requestFingerprint !== requestFingerprint) {
        throw new HttpError(409, "同じ取引IDで異なる内容の取引は登録できません。");
      }
      db.exec("COMMIT");
      return { transactionId: existing.transactionId, duplicate: true };
    }

    const from = getAccount(db, request.fromAccountId);
    if (type === "withdrawal" && amount > from.balance) throw new HttpError(409, "残高が不足しています。");
    let to = null;
    if (type === "transfer") {
      to = getAccount(db, request.toAccountId);
      if (from.branch_no === to.branch_no && from.account_type === to.account_type && from.account_no === to.account_no) {
        throw new HttpError(400, "振替元と振替先に同じ口座は選べません。");
      }
      if (from.customer_no !== to.customer_no) throw new HttpError(403, "このデモでは本人名義の口座間のみ振替できます。");
      if (from.currency !== to.currency) throw new HttpError(400, "異なる通貨間の振替には対応していません。");
      if (amount > from.balance) throw new HttpError(409, "残高が不足しています。");
    }

    const transactionId = randomUUID();
    const createdAt = new Date().toISOString();
    db.prepare(`
      INSERT INTO transaction_header
        (transaction_id, idempotency_key, request_fingerprint, transaction_type, amount, memo, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(transactionId, idempotencyKey, requestFingerprint, type, amount, memo, createdAt);

    function postLeg(account, direction) {
      const delta = direction === "deposit" ? amount : -amount;
      const update = db.prepare(`
        UPDATE account_master SET balance = balance + ?, version = version + 1
        WHERE branch_no = ? AND account_type = ? AND account_no = ? AND status = 'active'
          AND version = ? AND balance + ? >= 0
      `).run(delta, account.branch_no, account.account_type, account.account_no, account.version, delta);
      if (update.changes !== 1) throw new HttpError(409, "口座残高が更新されました。画面を再読み込みして再度お試しください。");
      const balanceAfter = account.balance + delta;
      db.prepare(`
        INSERT INTO transaction_detail
          (transaction_id, branch_no, account_type, account_no, direction, amount, balance_after, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(transactionId, account.branch_no, account.account_type, account.account_no,
        direction, amount, balanceAfter, createdAt);
    }

    postLeg(from, type === "deposit" ? "deposit" : "withdrawal");
    if (to) postLeg(to, "deposit");
    db.exec("COMMIT");
    return { transactionId, duplicate: false };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function openAccount(db, request) {
  const type = String(request.accountType || "");
  if (!ACCOUNT_TYPES[type]) throw new HttpError(400, "口座種別を選択してください。");
  const customer = db.prepare("SELECT customer_no FROM customer_master LIMIT 1").get();
  if (!customer) throw new HttpError(404, "顧客情報が見つかりません。");
  const product = db.prepare(`
    SELECT effective_from, currency FROM product_interest_rate
    WHERE account_type = ? AND (effective_to IS NULL OR effective_to >= date('now'))
    ORDER BY effective_from DESC LIMIT 1
  `).get(type);
  if (!product) throw new HttpError(409, "利用できる預金商品がありません。");

  db.exec("BEGIN IMMEDIATE");
  try {
    let number;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      number = String(Math.floor(1000000 + Math.random() * 9000000));
      const exists = db.prepare(`
        SELECT 1 FROM account_master WHERE branch_no = '001' AND account_type = ? AND account_no = ?
      `).get(type, number);
      if (!exists) break;
      number = null;
    }
    if (!number) throw new HttpError(503, "口座番号を発行できませんでした。もう一度お試しください。");
    db.prepare(`
      INSERT INTO account_master
        (branch_no, account_type, account_no, customer_no, product_effective_from,
         balance, currency, status, opened_at, version)
      VALUES ('001', ?, ?, ?, ?, 0, ?, 'active', ?, 0)
    `).run(type, number, customer.customer_no, product.effective_from, product.currency, new Date().toISOString());
    db.exec("COMMIT");
    return { id: `001-${type}-${number}`, accountNo: number };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function closeBusinessDay(db, businessDate = new Date().toISOString().slice(0, 10)) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate) || Number.isNaN(Date.parse(`${businessDate}T00:00:00Z`))) {
    throw new HttpError(400, "営業日を YYYY-MM-DD 形式で指定してください。");
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    if (db.prepare("SELECT 1 FROM daily_closing WHERE business_date = ?").get(businessDate)) {
      throw new HttpError(409, "この営業日はすでに締め処理済みです。");
    }
    const accounts = db.prepare(`
      SELECT a.*, p.annual_rate FROM account_master a
      JOIN product_interest_rate p
        ON p.account_type = a.account_type AND p.effective_from = a.product_effective_from
      WHERE a.status = 'active'
    `).all();
    const createdAt = new Date().toISOString();
    let processed = 0;
    for (const account of accounts) {
      const interest = Math.floor(account.balance * account.annual_rate / 365);
      if (interest > 0) {
        const transactionId = randomUUID();
        const idempotencyKey = `daily-close-${businessDate}-${account.account_type}-${account.account_no}`;
        const fingerprintValue = createHash("sha256").update(idempotencyKey).digest("hex");
        const balanceAfter = account.balance + interest;
        db.prepare(`
          INSERT INTO transaction_header
            (transaction_id, idempotency_key, request_fingerprint, transaction_type, amount, memo, created_at)
          VALUES (?, ?, ?, 'interest', ?, 'デモ日次利息', ?)
        `).run(transactionId, idempotencyKey, fingerprintValue, interest, createdAt);
        db.prepare(`
          UPDATE account_master SET balance = ?, version = version + 1
          WHERE branch_no = ? AND account_type = ? AND account_no = ? AND version = ?
        `).run(balanceAfter, account.branch_no, account.account_type, account.account_no, account.version);
        db.prepare(`
          INSERT INTO transaction_detail
            (transaction_id, branch_no, account_type, account_no, direction, amount, balance_after, created_at)
          VALUES (?, ?, ?, ?, 'deposit', ?, ?, ?)
        `).run(transactionId, account.branch_no, account.account_type, account.account_no,
          interest, balanceAfter, createdAt);
      }
      processed += 1;
    }
    db.prepare(`
      INSERT INTO daily_closing (business_date, closed_at, processed_accounts) VALUES (?, ?, ?)
    `).run(businessDate, createdAt, processed);
    db.exec("COMMIT");
    return { businessDate, processedAccounts: processed };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1024 * 1024) {
        reject(new HttpError(413, "リクエストが大きすぎます。"));
        request.destroy();
      }
    });
    request.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new HttpError(400, "JSON形式のリクエストを送信してください。"));
      }
    });
    request.on("error", reject);
  });
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(payload));
}

function createServer(db) {
  return http.createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    try {
      if (request.method === "GET" && url.pathname === "/api/dashboard") {
        sendJson(response, 200, getDashboard(db));
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/transactions") {
        const result = postTransaction(db, await readBody(request));
        sendJson(response, result.duplicate ? 200 : 201, result);
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/accounts") {
        sendJson(response, 201, openAccount(db, await readBody(request)));
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/batch/close") {
        const body = await readBody(request);
        sendJson(response, 200, closeBusinessDay(db, body.businessDate));
        return;
      }
      if (request.method === "GET" && ["/", "/index.html", "/app.js", "/styles.css", "/schema.sql"].includes(url.pathname)) {
        const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
        const contentTypes = {
          "index.html": "text/html; charset=utf-8",
          "app.js": "text/javascript; charset=utf-8",
          "styles.css": "text/css; charset=utf-8",
          "schema.sql": "text/plain; charset=utf-8",
        };
        response.writeHead(200, {
          "Content-Type": contentTypes[file],
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        response.end(fs.readFileSync(path.join(ROOT, file)));
        return;
      }
      sendJson(response, 404, { error: "指定されたページが見つかりません。" });
    } catch (error) {
      if (error instanceof HttpError) {
        sendJson(response, error.status, { error: error.message });
      } else {
        console.error("リクエスト処理に失敗しました:", error);
        sendJson(response, 500, { error: "内部処理でエラーが発生しました。" });
      }
    }
  });
}

if (require.main === module) {
  const db = new DatabaseSync(DB_PATH);
  initializeDatabase(db);
  const server = createServer(db);
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`Banking demo ready at http://127.0.0.1:${PORT}`);
    console.log(`SQLite database: ${DB_PATH}`);
  });
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => server.close(() => {
      db.close();
      process.exit(0);
    }));
  }
}

module.exports = {
  ACCOUNT_TYPES,
  DatabaseSync,
  closeBusinessDay,
  createServer,
  getDashboard,
  initializeDatabase,
  openAccount,
  postTransaction,
};
