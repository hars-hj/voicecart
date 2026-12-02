export class RequestAbortedError extends Error {
  constructor(message = 'Request aborted') {
    super(message);
    this.name = 'AbortError';
  }
}

export function isAbortError(err: unknown): boolean {
  return Boolean(
    err &&
    typeof err === 'object' &&
    ((err as any).name === 'AbortError' || (err as any).code === 'ABORT_ERR')
  );
}

export function throwIfAborted(signal?: AbortSignal, message = 'Request aborted'): void {
  if (signal?.aborted) {
    throw new RequestAbortedError(
      typeof signal.reason === 'string'
        ? signal.reason
        : signal.reason instanceof Error
          ? signal.reason.message
          : message
    );
  }
}

export function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new RequestAbortedError('Request aborted'));
  }

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new RequestAbortedError('Request aborted'));
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface LinkedAbortSignal {
  signal: AbortSignal;
  didTimeout: () => boolean;
  cleanup: () => void;
}

/**
 * Links an optional caller AbortSignal with an adapter timeout so either cancellation
 * aborts the underlying request without leaking event listeners.
 */
export function createLinkedAbortSignal(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number
): LinkedAbortSignal {
  const controller = new AbortController();
  let timedOut = false;

  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason ?? new RequestAbortedError('Client disconnected'));
  };

  if (callerSignal) {
    if (callerSignal.aborted) {
      onCallerAbort();
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new RequestAbortedError(`Timed out after ${timeoutMs / 1000}s`));
  }, timeoutMs);

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    }
  };
}
