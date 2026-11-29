import type { EvaluatorRequest, EvaluatorResponse } from './evaluator.worker';

type ResponseByKind<K extends EvaluatorResponse['kind']> = Extract<EvaluatorResponse, { kind: K }>;

type ListenerEntry<K extends EvaluatorResponse['kind']> = {
  kind: K;
  onMessage: (data: ResponseByKind<K>) => void;
  onError?: () => void;
};

let sharedWorker: Worker | null = null;
const listeners = new Set<ListenerEntry<EvaluatorResponse['kind']>>();

function ensureWorker(): Worker {
  if (!sharedWorker) {
    const worker = new Worker(new URL('./evaluator.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (event: MessageEvent<EvaluatorResponse>) => {
      const data = event.data;
      for (const entry of listeners) {
        if (entry.kind === data.kind) {
          (entry.onMessage as (msg: EvaluatorResponse) => void)(data);
        }
      }
    };
    worker.onerror = () => {
      for (const entry of listeners) {
        entry.onError?.();
      }
    };
    sharedWorker = worker;
  }
  return sharedWorker;
}

export function subscribeEvaluator<K extends EvaluatorResponse['kind']>(
  kind: K,
  onMessage: (data: ResponseByKind<K>) => void,
  onError?: () => void,
): () => void {
  const entry = { kind, onMessage, onError } as ListenerEntry<EvaluatorResponse['kind']>;
  listeners.add(entry);
  ensureWorker();
  return () => {
    listeners.delete(entry);
  };
}

export function postEvaluator(request: EvaluatorRequest): void {
  ensureWorker().postMessage(request);
}
