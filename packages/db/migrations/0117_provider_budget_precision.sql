-- Match provider budget accounting to the six-decimal usage ledger. Four-decimal
-- counters silently rounded small LLM charges and could undercount hard-stop use.
ALTER TABLE provider_budgets
  ALTER COLUMN limit_amount SET DATA TYPE numeric(12, 6),
  ALTER COLUMN used_amount SET DATA TYPE numeric(12, 6),
  ALTER COLUMN reserved_amount SET DATA TYPE numeric(12, 6);
