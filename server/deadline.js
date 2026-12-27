export function operationBudget(deadlineAt, operationTimeoutMs, now = performance.now()) {
  const remainingMs = deadlineAt - now;
  if (remainingMs <= 0) {
    const error = new Error('Document processing deadline exceeded.');
    error.code = 'PROCESSING_DEADLINE';
    throw error;
  }
  const timeoutMs = Math.min(operationTimeoutMs, remainingMs);
  return { timeoutMs, deadlineWins: remainingMs <= operationTimeoutMs };
}

export async function runWithDeadline(operation, { deadlineAt, timeoutMs, label, cancel, now = () => performance.now() }) {
  const startedAt = now();
  const budget = operationBudget(deadlineAt, timeoutMs, startedAt);
  let timer;
  let settled = false;
  let cancellation;
  const timed = new Promise((_, reject) => {
    timer = setTimeout(async () => {
      if (settled) return;
      const error = budget.deadlineWins
        ? new Error(`${label} stopped at the document processing deadline.`)
        : new Error(`${label} exceeded its ${timeoutMs} ms operation timeout.`);
      error.code = budget.deadlineWins ? 'PROCESSING_DEADLINE' : 'OPERATION_TIMEOUT';
      reject(error);
      cancellation = Promise.resolve().then(() => cancel?.()).catch(() => {});
    }, budget.timeoutMs);
  });
  try {
    const result = await Promise.race([Promise.resolve().then(() => operation(budget.timeoutMs)), timed]);
    if (now() - startedAt >= budget.timeoutMs) {
      const error = budget.deadlineWins
        ? new Error(`${label} stopped at the document processing deadline.`)
        : new Error(`${label} exceeded its ${timeoutMs} ms operation timeout.`);
      error.code = budget.deadlineWins ? 'PROCESSING_DEADLINE' : 'OPERATION_TIMEOUT';
      throw error;
    }
    return result;
  } finally {
    settled = true;
    clearTimeout(timer);
    if (cancellation) await cancellation;
  }
}
