/**
 * `growcodes workflow wait` over the event stream: returns every claimable
 * lease of the project as one batch, a moment after the first one appears.
 */
import type { TokenProvider } from '../http.js';
import type {
  HarnessNodeLease,
  HarnessStreamLeaseEvent,
} from '../wire-types.js';
import type { ConnectionMonitor } from './connection.js';
import { HarnessEventStream, abortableSleep } from './sse.js';

/** Time to collect more leases after the first one (one burst = one batch). */
export const WAIT_SETTLE_MS = 1000;

/**
 * A lease from a stream event, in the shape of a listed lease.
 *
 * @param event - Lease event.
 */
export function leaseFromEvent(
  event: HarnessStreamLeaseEvent,
): HarnessNodeLease {
  const { mine: _mine, ...lease } = event.lease;
  return {
    ...lease,
    projectId: event.projectId,
    userId: '',
    status: 'claimable',
    holder: null,
    claimedAt: null,
    lastHeartbeatAt: null,
    updatedAt: event.at,
    lastErrors: null,
  };
}

/**
 * Waits on the stream for claimable leases of one project.
 *
 * @param options - Connection and timing.
 * @returns The batch (empty after the deadline), or null when the stream is
 *   not available (the caller long-polls instead).
 */
export async function waitForLeasesOnStream(options: {
  apiUrl: string;
  fetch: typeof fetch;
  tokens: TokenProvider;
  projectId: string;
  /** Give up after this long (null = never). */
  timeoutMs: number | null;
  settleMs?: number;
  /** See {@link HarnessEventStream}: a lost connection does not end the wait. */
  monitor?: ConnectionMonitor;
  probe?: () => Promise<boolean>;
}): Promise<HarnessNodeLease[] | null> {
  const found = new Map<string, HarnessNodeLease>();
  const controller = new AbortController();
  let settling = false;
  const settle = (): void => {
    if (settling || found.size === 0) return;
    settling = true;
    void abortableSleep(
      options.settleMs ?? WAIT_SETTLE_MS,
      controller.signal,
    ).then(() => controller.abort());
  };
  const deadline =
    options.timeoutMs === null
      ? null
      : setTimeout(() => controller.abort(), options.timeoutMs);
  const stream = new HarnessEventStream({
    apiUrl: options.apiUrl,
    fetch: options.fetch,
    tokens: options.tokens,
    projectIds: [options.projectId],
    monitor: options.monitor,
    probe: options.probe,
  });
  try {
    const end = await stream.run(
      {
        onSnapshot: (snapshot) => {
          for (const lease of snapshot.leases ?? [])
            if (lease.status === 'claimable') found.set(lease.leaseId, lease);
          settle();
        },
        onLease: (event) => {
          if (event.projectId !== options.projectId) return;
          if (event.type === 'lease.claimable')
            found.set(event.lease.leaseId, leaseFromEvent(event));
          else found.delete(event.lease.leaseId);
          settle();
        },
      },
      controller.signal,
    );
    if (end === 'unsupported' && found.size === 0) return null;
  } finally {
    if (deadline) clearTimeout(deadline);
    controller.abort();
  }
  return [...found.values()].sort(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
  );
}
