PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS customer_master (
  customer_no CHAR(8) PRIMARY KEY CHECK (length(customer_no) = 8),
  full_name VARCHAR(60) NOT NULL,
  kana_name VARCHAR(60) NOT NULL,
  gender CHAR(1) NOT NULL CHECK (gender IN ('1', '2', '3')),
  birth_date TEXT NOT NULL,
  postal_code VARCHAR(7) NOT NULL,
  address VARCHAR(80) NOT NULL,
  phone_number VARCHAR(20) NOT NULL,
  email_address VARCHAR(40) NOT NULL,
  identity_verified INTEGER NOT NULL DEFAULT 0 CHECK (identity_verified IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS product_interest_rate (
  account_type CHAR(1) NOT NULL CHECK (account_type IN ('1', '2', '3', '4')),
  effective_from TEXT NOT NULL,
  effective_to TEXT,
  annual_rate REAL NOT NULL CHECK (annual_rate >= 0),
  currency CHAR(3) NOT NULL CHECK (currency IN ('JPY', 'USD')),
  fee INTEGER NOT NULL DEFAULT 0 CHECK (fee >= 0),
  PRIMARY KEY (account_type, effective_from),
  CHECK (effective_to IS NULL OR effective_to > effective_from)
);

CREATE TABLE IF NOT EXISTS account_master (
  branch_no CHAR(3) NOT NULL CHECK (length(branch_no) = 3),
  account_type CHAR(1) NOT NULL CHECK (account_type IN ('1', '2', '3', '4')),
  account_no CHAR(7) NOT NULL CHECK (length(account_no) = 7),
  customer_no CHAR(8) NOT NULL REFERENCES customer_master(customer_no),
  product_effective_from TEXT NOT NULL,
  balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
  currency CHAR(3) NOT NULL CHECK (currency IN ('JPY', 'USD')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen', 'closed')),
  opened_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
  PRIMARY KEY (branch_no, account_type, account_no),
  FOREIGN KEY (account_type, product_effective_from)
    REFERENCES product_interest_rate(account_type, effective_from)
);

CREATE TABLE IF NOT EXISTS transaction_header (
  transaction_id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  request_fingerprint TEXT NOT NULL,
  transaction_type TEXT NOT NULL CHECK (transaction_type IN ('opening', 'deposit', 'withdrawal', 'transfer', 'interest')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  memo VARCHAR(80) NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS transaction_detail (
  detail_id INTEGER PRIMARY KEY AUTOINCREMENT,
  transaction_id TEXT NOT NULL REFERENCES transaction_header(transaction_id),
  branch_no CHAR(3) NOT NULL,
  account_type CHAR(1) NOT NULL,
  account_no CHAR(7) NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('deposit', 'withdrawal')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
  created_at TEXT NOT NULL,
  FOREIGN KEY (branch_no, account_type, account_no)
    REFERENCES account_master(branch_no, account_type, account_no)
);

CREATE TABLE IF NOT EXISTS daily_closing (
  business_date TEXT PRIMARY KEY,
  closed_at TEXT NOT NULL,
  processed_accounts INTEGER NOT NULL CHECK (processed_accounts >= 0)
);

CREATE INDEX IF NOT EXISTS idx_account_customer
  ON account_master(customer_no, status);
CREATE INDEX IF NOT EXISTS idx_transaction_detail_account_date
  ON transaction_detail(branch_no, account_type, account_no, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transaction_header_date
  ON transaction_header(created_at DESC);
